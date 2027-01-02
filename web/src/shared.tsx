import { useLocation } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { pickedLook } from "./agents.tsx";
import { LIVE, listShared, type OpenShared, readShared, type SharedChat } from "./data/shared.ts";
import type { TeamMember } from "./data/team.ts";
import { memberDisplayName, tones } from "./pages/team.tsx";
import { agentOf, Face as Person } from "./parts/people.tsx";
import { useAgain } from "./ui.tsx";

export type Shared = {
  /** Whether the person's organization has them. */
  on: boolean;
  /** The person's own id. */
  person: string;
  /** Unset until the hub answers. */
  chats?: readonly SharedChat[];
  /** Everyone in the organization, the person included; unset until the hub answers. */
  team?: readonly TeamMember[];
  /** What each of them is called, coloured and (when picked) how their agent looks everywhere, by id. */
  faces: ReadonlyMap<string, { name: string; tone?: number; look?: number | null }>;
  /** Whether a conversation of the person's own is on their list, so that there is one to share. */
  isListed(conversation: string): boolean;
  /** Reads the list again. */
  refresh(): void;
  /** Calls back when that chat changed, or may have; returns the way to stop listening. */
  listen(chat: string, changed: () => void): () => void;
  /** Notes one as its page has read it. */
  know(open: OpenShared): void;
  /** One as it was read last; unset until it was. */
  openOf(chat: string): OpenShared | undefined;
  /** Who is in one, as far as this page knows. */
  peopleIn(chat: string): readonly Mate[];
  /** The chat in which this teammate asks the person's agent. */
  askedBy(person: string): string | undefined;
  /** What somebody asks the person's agent in that chat, as long as it waits. */
  asksIn(chat: string): (Mate & { text: string }) | undefined;
  /** Those with something new since the person was last in them here. */
  fresh: ReadonlySet<string>;
};
type Mate = { id: string; name: string; tone?: number };

const SharedContext = createContext<Shared>({
  on: false,
  person: "",
  faces: new Map(),
  isListed: () => false,
  refresh: () => {},
  listen: () => () => {},
  know: () => {},
  openOf: () => undefined,
  peopleIn: () => [],
  askedBy: () => undefined,
  asksIn: () => undefined,
  fresh: new Set(),
});
export const useShared = () => useContext(SharedContext);

/** `read`, one at a time: asked for again meanwhile, it runs once more after. */
export function oneAtATime(read: () => Promise<unknown>): () => void {
  let [busy, again] = [false, false];
  const run = async () => {
    again = true;
    if (busy) return;
    busy = true;
    while (again) {
      again = false;
      await read().catch(() => undefined);
    }
    busy = false;
  };
  return () => void run();
}

/** The shared chat in the address, if that is the page. */
export const sharedAt = (pathname: string) => /^\/shared\/([^/]+)/.exec(pathname)?.[1];

export function SharedProvider(props: {
  on: boolean;
  person: string;
  /** What the sidebar calls them, which hears of a new name before the team is read again. */
  name?: string;
  team?: readonly TeamMember[];
  /** The person's own conversations. */
  chats?: readonly { id: string; main?: true }[];
  children: ReactNode;
}) {
  const { on, person, name, team, chats: own } = props;
  const [chats, setChats] = useState<readonly SharedChat[]>();
  const refresh = useMemo(
    () => (on ? oneAtATime(() => listShared().then(setChats)) : () => {}),
    [on],
  );
  useEffect(refresh, [refresh]);

  const listeners = useRef(new Set<{ chat: string; changed: () => void }>());
  const listen = useCallback((chat: string, changed: () => void) => {
    const one = { chat, changed };
    listeners.current.add(one);
    return () => void listeners.current.delete(one);
  }, []);
  const [line, setLine] = useState(0);
  const [down, setDown] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens another once per `line` too.
  useEffect(() => {
    if (!on) return;
    /** Without its id, anything may have: nobody said what changed while there was no line. */
    const changed = (chat?: string) => {
      refresh();
      for (const one of listeners.current) if (!chat || one.chat === chat) one.changed();
    };
    const source = new EventSource(LIVE);
    source.onopen = () => {
      setDown(false);
      changed();
    };
    source.onmessage = ({ data }) => changed(String(data));
    // The browser opens one that broke off again by itself, but not one that the hub refused.
    source.onerror = () => source.readyState === EventSource.CLOSED && setDown(true);
    // One can also die with no word of it, as when the Mac slept.
    const back = () => changed();
    addEventListener("focus", back);
    return () => {
      source.close();
      removeEventListener("focus", back);
    };
  }, [on, line, refresh]);
  // Any call has the session renewed, which is what the hub may have refused it for.
  const again = useCallback(
    () =>
      void listShared().then(
        () => setLine((n) => n + 1),
        () => undefined,
      ),
    [],
  );
  useEffect(() => {
    if (down) again();
  }, [down, again]);
  useAgain(down, again);

  const faces = useMemo(() => {
    const tone = tones(team ?? []);
    const all = new Map(
      team?.map((one) => [
        one.id,
        { name: memberDisplayName(one), tone: tone.get(one.id), look: one.agent?.look },
      ]),
    );
    return name
      ? all.set(person, { name, tone: tone.get(person), look: all.get(person)?.look })
      : all;
  }, [team, person, name]);
  const [known, setKnown] = useState<ReadonlyMap<string, OpenShared>>(new Map());
  const know = useCallback(
    (open: OpenShared) => setKnown((now) => new Map([...now, [open.chat.id, open]])),
    [],
  );
  // The list says that someone asks, and only the chat itself says who.
  const asking = chats
    ?.filter(({ asked }) => asked)
    .map(({ id, lastActive }) => `${id} ${lastActive}`);
  const askingNow = asking?.join("\n") ?? "";
  useEffect(() => {
    let live = true;
    for (const line of askingNow.split("\n").filter(Boolean))
      readShared(line.split(" ")[0]).then(
        (open) => live && know(open),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [askingNow, know]);
  // Here, where it goes on whatever page or tool is open: what came while nobody looked counts too.
  const fresh = useNew(chats, useLocation({ select: ({ pathname }) => sharedAt(pathname) }));
  const value = useMemo<Shared>(() => {
    const last = (chat: string) =>
      known.get(chat)?.messages.findLast(({ asks }) => asks?.id === person);
    return {
      ...{ on, person, chats, team, faces, refresh, listen, fresh },
      // Never the main chat: it is theirs alone.
      isListed: (conversation) => !!own?.some(({ id, main }) => id === conversation && !main),
      know,
      openOf: (chat) => known.get(chat),
      peopleIn: (chat) =>
        // The list is the newer one: it is read again with every change.
        (chats?.find(({ id }) => id === chat)?.people ?? known.get(chat)?.people ?? []).map(
          ({ id, name }) => ({ id, name, ...faces.get(id) }),
        ),
      askedBy: (mate) => chats?.find(({ id, asked }) => asked && last(id)?.person === mate)?.id,
      asksIn: (chat) => {
        const asks = chats?.some(({ id, asked }) => asked && id === chat) && last(chat);
        if (!asks) return;
        const { person: id, name, text } = asks;
        return { id, name, ...faces.get(id), text };
      },
    };
  }, [on, person, chats, team, faces, own, refresh, listen, know, known, fresh]);
  return <SharedContext.Provider value={value}>{props.children}</SharedContext.Provider>;
}

/** Someone's face, in the colour that they have everywhere. */
export function Face({ id, name, size = 20 }: { id: string; name: string; size?: number }) {
  return <Person name={name} tone={useShared().faces.get(id)?.tone} size={size} />;
}

/**
 * How somebody's agent looks here: the character they picked (`agent.look`), or else by when that one
 * joined (as their own colour is) so a teammate's is never taken for one's own, which defaults to 0.
 */
export function agentLook(faces: Shared["faces"], id: string, person: string): number {
  const picked = pickedLook(faces.get(id)?.look);
  if (picked !== undefined) return picked;
  return id === person ? 0 : agentOf(faces.get(id)?.tone).character;
}

/** Which have something new since the person last had them open. */
// ponytail: in this page's memory, so a reload marks none; the hub would have to keep what was read.
function useNew(chats: readonly SharedChat[] | undefined, open?: string): ReadonlySet<string> {
  const seen = useRef<Map<string, string>>(undefined);
  return useMemo(() => {
    const fresh = new Set<string>();
    if (!chats) return fresh;
    // One that comes after the first look is one that they were let into.
    const isFirst = !seen.current;
    seen.current ??= new Map();
    for (const { id, lastActive } of chats) {
      const known = seen.current.get(id);
      if (isFirst || id === open) seen.current.set(id, lastActive);
      else if (!known || known < lastActive) fresh.add(id);
    }
    return fresh;
  }, [chats, open]);
}
