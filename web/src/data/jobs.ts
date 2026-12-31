// What a chat asked for that runs in a hidden chat of its own: how each stands, what it asks, and Stop.
import { useCallback, useEffect, useRef, useState } from "react";
import { isLooking } from "../notify.ts";
import { type Answer, type AnswerState, NotAvailable } from "../ui.tsx";
import { HubError, isCode } from "./auth.ts";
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
  /** The turn of the chat that asked, in the session it had then. */
  askedTurn: string | null;
  /** When it was asked for. */
  since: string;
  ended?: string;
  /** Nothing was heard of it for an hour while it works. */
  quiet?: true;
  documents: readonly { id: string; title: string; version: number }[];
};

export const isOpen = ({ state }: Job) =>
  state !== "done" && state !== "failed" && state !== "stopped";

/** What a chat's page shows of its jobs, and does with them. */
export type Jobs = {
  /** The newest first. */
  list: readonly Job[];
  /** What they ask and nobody has answered yet, the oldest first. */
  asks: readonly OpenItem[];
  states: Readonly<Record<string, AnswerState>>;
  answer(item: OpenItem, given: Answer): void;
  stops: Readonly<Record<string, "stopping" | "failed" | undefined>>;
  stop(id: string): Promise<void>;
  /** Those that this page has shown while they were open. */
  known: ReadonlySet<string>;
};

type Read = Pick<Jobs, "list" | "asks">;

/** Undefined with a hub that has no jobs. */
async function readJobs(chat: string): Promise<Read | undefined> {
  try {
    const path = `conversations/${encodeURIComponent(chat)}/jobs`;
    const { jobs: list = [] } = await hub<{ jobs?: Job[] }>("GET", path);
    const asking = new Set(list.flatMap(({ id, state }) => (state === "asking" ? id : [])));
    const { open } = asking.size ? await loadInbox() : { open: [] };
    return { list, asks: open.filter(({ job }) => job && asking.has(job.id)).toReversed() };
  } catch (error) {
    // A new chat, before its first message.
    if (isCode(error, "conversation_not_found")) return { list: [], asks: [] };
    if (error instanceof NotAvailable) return;
    if (error instanceof HubError && error.status === 404) return;
    throw error;
  }
}

const SOON_MS = 5000;

/**
 * The jobs of a chat, or of none: read again every 5 seconds while one is open and the window is in
 * front, and else as the frame is. Unset until they are read.
 */
export function useJobs(chat?: string): Jobs | undefined {
  const [read, setRead] = useState<Read>();
  const hasNone = useRef(false);
  const order = useRef({ asked: 0, shown: 0 });
  const known = useRef(new Set<string>());
  /** Those whose question has its answer, which the hub's row says only a moment later. */
  const answered = useRef(new Set<string>());
  const refresh = useCallback(async () => {
    if (!chat || hasNone.current) return;
    order.current.asked += 1;
    const mine = order.current.asked;
    try {
      const next = await readJobs(chat);
      // One asked for earlier can come later, with how it stood before.
      if (mine < order.current.shown) return;
      order.current.shown = mine;
      if (!next) hasNone.current = true;
      for (const job of next?.list ?? []) {
        if (isOpen(job)) known.current.add(job.id);
        if (job.state !== "asking") answered.current.delete(job.id);
      }
      // The same again draws nothing anew.
      setRead((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    } catch {
      // The cards stay as they are until the next look.
    }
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
    const tick = setInterval(() => isLooking() && refresh(), SOON_MS);
    return () => clearInterval(tick);
  }, [goesOn, refresh]);

  // `frameChanged`, which it calls too, reads them again.
  const { states, respond } = useAnswers(({ job }) => job && answered.current.add(job.id));
  const [stops, setStops] = useState<Jobs["stops"]>({});
  const stop = async (id: string) => {
    const set = (is?: "stopping" | "failed") => setStops((now) => ({ ...now, [id]: is }));
    set("stopping");
    try {
      await hub("POST", "jobs/stop", { id });
    } catch {
      return set("failed");
    }
    await refresh();
    set();
    frameChanged();
  };
  if (!chat || !read) return;
  const asks = read.asks.filter(({ id }) => states[id] !== "sent" && states[id] !== "already");
  const goesOnNow = ({ id, state }: Job) =>
    state === "asking" && answered.current.has(id) && !asks.some(({ job }) => job?.id === id);
  const list = read.list.map((job) =>
    goesOnNow(job) ? { ...job, state: "working" as const } : job,
  );
  return { list, asks, states, answer: respond, stops, stop, known: known.current };
}
