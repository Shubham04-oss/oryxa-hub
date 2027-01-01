// What a chat asked for that runs in a hidden chat of its own: how each stands, what it asks, and Stop.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isLooking } from "../notify.ts";
import { type Answer, type AnswerState, NotAvailable } from "../ui.tsx";
import { HubError, isCode } from "./auth.ts";
import type { NewestLine } from "./chats.ts";
import type { Kept } from "./documents.ts";
import { frameChanged, frameChanges } from "./frame.ts";
import { hub } from "./hub.ts";
import { loadInbox, type OpenItem, useAnswers } from "./inbox.ts";

export type Job = {
  /** Its own chat's. */
  id: string;
  title: string;
  agent: string;
  state: "in_line" | "working" | "paused" | "asking" | "done" | "failed" | "stopped";
  why?: "limit" | "signed_out" | "mac_closed" | "mac_away" | "updated" | "error";
  /** eve's, whose stream says what it does now. */
  session: string | null;
  /** The session of the chat in which it was asked for, and the turn there: eve numbers each one's anew. */
  askedSession: string | null;
  askedTurn: string | null;
  /** When it was asked for. */
  since: string;
  ended?: string;
  /** Nothing was heard of it for an hour while it works. */
  quiet?: true;
  documents: readonly Kept[];
  /** How far it last said it is: 31 of 37. An older hub does not say, nor does a job that counts nothing. */
  progress?: { done: number; of: number };
  /** What one that is done came to. An older hub does not say. */
  line?: NewestLine;
};

/** One as its own chat has it: while it waits to begin, with what it is to do. An older hub does not say. */
export type OwnJob = Job & Pick<Told, "brief" | "browses">;

export const isOpen = ({ state }: Job) =>
  state !== "done" && state !== "failed" && state !== "stopped";

/** What this page knows of a job beyond the hub's list, for every place that shows it. */
export type Told = {
  /** What it does now, as its own stream says it. */
  does?: string;
  /** What it is to do, in the words of the agent that gave it. */
  brief?: string;
  /** It needs the browser, which only one has at a time. */
  browses?: boolean;
  /** Its card is in sight. */
  inSight?: boolean;
  /** How far its hand-over in front of the person is, from 1 to 3, by which agent and to which; 0 once over. */
  stage?: 0 | 1 | 2 | 3;
  by?: string;
  to?: string;
};
type Here = {
  told: ReadonlyMap<string, Told>;
  /** The jobs of each chat, as they were read last. */
  lists: ReadonlyMap<string, readonly Job[]>;
};
let here: Here = { told: new Map(), lists: new Map() };
const listeners = new Set<() => void>();
const listen = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
const change = (next: Partial<Here>) => {
  here = { ...here, ...next };
  for (const tell of listeners) tell();
};
/** What this page saw of the jobs is the person's who was signed in. */
export const forgetJobs = () => change({ told: new Map(), lists: new Map() });
const NOTHING: Told = {};

export function tell(id: string, more: Told): void {
  const was = here.told.get(id) ?? NOTHING;
  if (Object.entries(more).every(([key, value]) => was[key as keyof Told] === value)) return;
  change({ told: new Map([...here.told, [id, { ...was, ...more }]]) });
}
export const toldNow = () => here.told;
export const useTold = () => useSyncExternalStore(listen, toldNow, toldNow);
const listsNow = () => here.lists;
const listed = (chat: string, list: readonly Job[]) => {
  // The same again draws nothing anew.
  if (JSON.stringify(here.lists.get(chat)) === JSON.stringify(list)) return;
  change({ lists: new Map([...here.lists, [chat, list]]) });
};
/** The agent that wrote a document, where a job here did. */
export const useWriter = (document: string) =>
  [...useSyncExternalStore(listen, listsNow, listsNow).values()]
    .flat()
    .find(({ documents }) => documents.some(({ id }) => id === document))?.agent;
/** The jobs of a chat, as whoever reads them (`useJobs`) had them last. */
export const useListed = (chat = "") => useSyncExternalStore(listen, listsNow, listsNow).get(chat);

/** What a chat's page shows of its jobs, and does with them. */
export type Jobs = {
  /** The newest first. */
  list: readonly Job[];
  /** What they ask, the oldest first, with what was answered elsewhere as the person answered here. */
  asks: readonly OpenItem[];
  states: Readonly<Record<string, AnswerState>>;
  answer(item: OpenItem, given: Answer): void;
  stops: Readonly<Record<string, "stopping" | "failed" | undefined>>;
  stop(id: string): Promise<void>;
  /** Those that this page has shown while they were open. */
  known: ReadonlySet<string>;
  /** Those that began while the person was looking. */
  fresh: ReadonlySet<string>;
};

type Read = {
  list: readonly Job[];
  /** What they ask, the oldest first. Unset where that could not be read. */
  asks?: readonly OpenItem[];
};

/** Undefined with a hub that has no jobs. */
async function readJobs(chat: string): Promise<Read | undefined> {
  try {
    const path = `conversations/${encodeURIComponent(chat)}/jobs`;
    const { jobs } = await hub<{ jobs?: Job[] }>("GET", path);
    // One that lacks a field is no reason to show none of the chat.
    const list = (jobs ?? []).map((job) => ({
      ...job,
      title: job.title ?? "Job",
      documents: job.documents ?? [],
    }));
    const asking = new Set(list.flatMap(({ id, state }) => (state === "asking" ? id : [])));
    const inbox = asking.size ? await loadInbox().catch(() => undefined) : { open: [] };
    const asks = inbox?.open.filter(({ job }) => job && asking.has(job.id)).toReversed();
    return { list, asks };
  } catch (error) {
    // A new chat, before its first message.
    if (isCode(error, "conversation_not_found")) return { list: [], asks: [] };
    if (error instanceof NotAvailable) return;
    if (error instanceof HubError && error.status === 404) return;
    throw error;
  }
}

/** What the jobs ask now, each where it was, so that no newer one takes its place under a click. */
function asksNow(
  { list, asks }: Read,
  was: readonly OpenItem[],
  states: Jobs["states"],
): readonly OpenItem[] {
  const isAsking = ({ job }: OpenItem) =>
    list.some(({ id, state }) => id === job?.id && state === "asking");
  if (!asks) return was.filter(isAsking);
  // One that the person answers here, and that waits no more, stays to say so until its job goes on.
  const stays = (item: OpenItem) =>
    (states[item.id] === "sending" || states[item.id] === "already") &&
    isAsking(item) &&
    !asks.some(({ job }) => job?.id === item.job?.id);
  return [
    ...was.flatMap((item) => asks.find(({ id }) => id === item.id) ?? (stays(item) ? item : [])),
    ...asks.filter(({ id }) => !was.some((item) => item.id === id)),
  ];
}

/** Fails when the hub did not stop it. */
export async function stopJob(id: string): Promise<void> {
  try {
    const { stopped } = await hub<{ stopped?: string[] }>("POST", "jobs/stop", { id });
    if (!stopped?.includes(id)) throw new Error("it goes on");
  } finally {
    // Also when it failed: it may have ended just before.
    frameChanged();
  }
}

const SOON_MS = 5000;
/** One that began longer ago was not begun in front of the person: the window was somewhere behind. */
const FRESH_MS = 60_000;

/**
 * The jobs of a chat, or of none: read again every 5 seconds while one is open and the window is in
 * front, and else as the frame is. Unset until they are read.
 */
export function useJobs(chat?: string): Jobs | undefined {
  const [read, setRead] = useState<Required<Read>>();
  const hasNone = useRef(false);
  const known = useRef(new Set<string>());
  /** Unset until the first look, which has only what was there before. */
  const all = useRef<Set<string>>(undefined);
  const fresh = useRef(new Set<string>());
  // `frameChanged`, which it calls, reads them again.
  const { states, respond } = useAnswers();
  const statesNow = useRef(states);
  statesNow.current = states;
  const [stops, setStops] = useState<Jobs["stops"]>({});
  /** The looks asked for since the one that is on its way began, that one included. */
  const looks = useRef(0);
  // ponytail: one that the hub never answers holds up the next until the browser gives it up.
  const refresh = useCallback(async () => {
    if (!chat) return;
    looks.current += 1;
    // One at a time, however slow the hub is, and one more for what that did not see.
    if (looks.current > 1) return;
    do {
      looks.current = 1;
      try {
        const next = hasNone.current ? undefined : await readJobs(chat);
        hasNone.current = !next;
        for (const job of next?.list ?? []) {
          if (isOpen(job)) known.current.add(job.id);
          else setStops((now) => (now[job.id] ? { ...now, [job.id]: undefined } : now));
          const isNew = all.current && !all.current.has(job.id) && isOpen(job) && isLooking();
          if (isNew && Math.abs(Date.now() - Date.parse(job.since)) < FRESH_MS)
            fresh.current.add(job.id);
        }
        all.current = new Set(next?.list.map(({ id }) => id));
        if (next) listed(chat, next.list);
        setRead((was) => {
          const asks = next && asksNow(next, was?.asks ?? [], statesNow.current);
          const now = asks && { list: next.list, asks };
          // The same again draws nothing anew.
          return JSON.stringify(was) === JSON.stringify(now) ? was : now;
        });
      } catch {
        // The cards stay as they are until the next look.
      }
    } while (looks.current > 1);
    looks.current = 0;
  }, [chat]);
  useEffect(() => {
    void refresh();
    addEventListener("focus", refresh);
    frameChanges.addEventListener("change", refresh);
    const tick = setInterval(refresh, 60_000);
    return () => {
      removeEventListener("focus", refresh);
      frameChanges.removeEventListener("change", refresh);
      clearInterval(tick);
    };
  }, [refresh]);
  const goesOn = !!read?.list.some(isOpen);
  useEffect(() => {
    if (!goesOn) return;
    const tick = setInterval(() => isLooking() && !looks.current && refresh(), SOON_MS);
    return () => clearInterval(tick);
  }, [goesOn, refresh]);
  // The frame counts what waits, which it would else say up to a minute later.
  const newest = read?.asks.at(-1)?.id;
  useEffect(() => void (newest && frameChanged()), [newest]);

  const stop = async (id: string) => {
    const set = (is: "stopping" | "failed") => setStops((now) => ({ ...now, [id]: is }));
    // Until a look shows that it has ended: the hub's row says so a moment later.
    set("stopping");
    await stopJob(id).catch(() => set("failed"));
  };
  if (!chat || !read) return;
  const asks = read.asks.filter(({ id }) => states[id] !== "sent");
  return {
    ...{ list: read.list, asks, states, answer: respond, stops, stop },
    ...{ known: known.current, fresh: fresh.current },
  };
}
