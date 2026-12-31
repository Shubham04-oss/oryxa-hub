// The chats that people share, for every page: the list, and the one line on which the hub says that
// something in one changed. Nothing of it is there for an organization that has none.
import { Link, useLocation } from "@tanstack/react-router";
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
import { LIVE, listShared, type SharedChat } from "./data/shared.ts";
import type { TeamMember } from "./data/team.ts";
import { memberDisplayName, tones } from "./pages/team.tsx";
import { initial } from "./parts/people.tsx";
import { Icon, useAgain } from "./ui.tsx";

export type Shared = {
  /** Whether the person's organization has them. */
  on: boolean;
  /** The person's own id. */
  person: string;
  /** Unset until the hub answers. */
  chats?: readonly SharedChat[];
  /** Everyone in the organization, the person included; unset until the hub answers. */
  team?: readonly TeamMember[];
  /** What each of them is called and coloured everywhere, by id. */
  faces: ReadonlyMap<string, { name: string; tone?: number }>;
  /** Whether a conversation of the person's own is on their list, so that there is one to share. */
  isListed(conversation: string): boolean;
  /** Reads the list again. */
  refresh(): void;
  /** Calls back when that chat changed, or may have; returns the way to stop listening. */
  listen(chat: string, changed: () => void): () => void;
};

const SharedContext = createContext<Shared>({
  on: false,
  person: "",
  faces: new Map(),
  isListed: () => false,
  refresh: () => {},
  listen: () => () => {},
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
  team?: readonly TeamMember[];
  /** The person's own conversations. */
  chats?: readonly { id: string; main?: true }[];
  children: ReactNode;
}) {
  const { on, person, team, chats: own } = props;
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
    return new Map(
      team?.map((one) => [one.id, { name: memberDisplayName(one), tone: tone.get(one.id) }]),
    );
  }, [team]);
  const value = useMemo<Shared>(
    () => ({
      ...{ on, person, chats, team, faces, refresh, listen },
      // Never the main chat: it is theirs alone.
      isListed: (conversation) => !!own?.some(({ id, main }) => id === conversation && !main),
    }),
    [on, person, chats, team, faces, own, refresh, listen],
  );
  return <SharedContext.Provider value={value}>{props.children}</SharedContext.Provider>;
}

/** Someone's face, in the colour that they have everywhere. */
export function Face({ id, name }: { id: string; name: string }) {
  const { faces } = useShared();
  return (
    <span className="side-face" data-tone={faces.get(id)?.tone} aria-hidden="true">
      {initial(name)}
    </span>
  );
}

/** Which have something new since they were last on this page. */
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

/** In the sidebar, between the person's agents and their teammates. */
export function SharedChats() {
  const { on, chats } = useShared();
  const open = sharedAt(useLocation().pathname);
  const fresh = useNew(chats, open);
  if (!on || !chats?.length) return null;
  return (
    <div className="side-shared">
      <h2 className="side-heading">Shared chats</h2>
      <ul className="side-list" aria-label="Shared chats">
        {chats.map(({ id, title, asked }) => (
          <li key={id}>
            <Link
              to="/shared/$id"
              params={{ id }}
              className="side-row"
              title={title}
              aria-current={id === open ? "page" : undefined}
            >
              <Icon name="chat" />
              <span className="side-name trunc">{title}</span>
              {(asked || fresh.has(id)) && (
                <span className="side-says"> {asked ? "Asks you" : "New"}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
