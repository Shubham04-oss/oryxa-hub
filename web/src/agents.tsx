// The person's agents, loaded once and shared by the sidebar, the panel and the chat, and which of
// them the open conversation is with.
import { useLocation } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Agent,
  type AgentChange,
  createAgent,
  loadRoster,
  type Permission,
  removeAgent,
  saveAgent,
  shownName,
  UNKNOWN,
  UNNAMED,
} from "./data/agents.ts";
import { HubError } from "./data/auth.ts";
import type { ChatSummary } from "./data/chats.ts";
import { frameChanges } from "./data/frame.ts";
import { say } from "./parts/toast.tsx";
import { NotAvailable } from "./ui.tsx";

export type AgentView = {
  /** Unset until the hub has answered. */
  id?: string;
  main: boolean;
  /** As it is shown (`shownName`). */
  name: string;
  /** The person has given it a name. */
  named: boolean;
  /** Which of the six it looks like (`Mascot` in ui.tsx). */
  character: number;
  job: string;
  instructions: string;
  permission: Permission;
  state: "working" | "idle" | "paused" | "unreachable";
  /** Off, by what the hub last said: one that can't be reached now may still be. */
  off: boolean;
  /** When it was made, if the hub says so. */
  made?: string;
  /** False until the hub has answered: what is above is then only a place to start from. */
  ready: boolean;
  /** Saves with the hub, one change after another. Rejects when it did not save. */
  change(change: AgentChange): Promise<void>;
};

export type Agents = {
  /** The main one first. Unset until the hub has answered. */
  all?: readonly AgentView[];
  /** The one the open conversation is with. */
  open: AgentView;
  /** The one a conversation is with, and not `ready` until that is known. */
  of(chatId?: string): AgentView;
  /** Notes whom a conversation is with, for one the list does not have, and what it is called. */
  learn(chatId: string, agent?: string, title?: string, isJob?: boolean): void;
  /** What a conversation is called that the list does not have, once it was open. */
  titleOf(chatId: string): string | undefined;
  /** The hub has said what it has of a conversation that is not on the list, or that one began here. */
  knows(chatId: string): boolean;
  /** It is a job's or a routine's, which is opened from the chat that asked for it. */
  isJob(chatId: string): boolean;
  /** The open conversation, which stays that while a page or Settings is in front of it. */
  chatId?: string;
  /** It is the main chat, and shows the start page: nothing that was said in it. */
  isStart: boolean;
  /** Whose a conversation is: the main one goes on with those of an agent that is gone. */
  owner(agent?: string): string | undefined;
  /** Makes one, with no name yet unless it is said, and gives its id. */
  add(as?: AgentChange): Promise<string>;
  /** The hub keeps which character is whose. */
  keepsLooks: boolean;
  /** The one just made, until it has been asked for its name. */
  justMade: RefObject<string | undefined>;
  remove(id: string): Promise<void>;
};

const isMain = (agent: Pick<Agent, "kind">) => agent.kind === "main";

/** A main agent's character as the app draws it: their picked look, else 0. */
export const mainCharacter = (look?: number | null): number =>
  typeof look === "number" && Number.isInteger(look) && look >= 0 && look <= 5 ? look : 0;

/**
 * Each agent's character, for the list with the oldest first: the one that the person picked, or else one by
 * its id, where 0 is the main one's alone. The hub's own is `looksOf` (agent/lib/agents.ts), for its emails.
 */
// ponytail: two that nobody picked for, whose ids ask for the same one, are told apart by age, so removing
// the older gives the newer its look.
const charactersOf = (
  agents: readonly { id: string; kind: Agent["kind"]; look?: number | null }[],
) => {
  const taken: number[] = [];
  for (const agent of agents) {
    if (typeof agent.look === "number") {
      taken.push(agent.look);
      continue;
    }
    const own = [...agent.id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
    const wishes = [0, 1, 2, 3, 4].map((step) => 1 + ((own + step) % 5));
    const free = wishes.find((character) => !taken.includes(character));
    taken.push(isMain(agent) ? mainCharacter(agent.look) : (free ?? wishes[0]));
  }
  return taken;
};

const AgentsContext = createContext<Agents | undefined>(undefined);

export function useAgents(): Agents {
  const agents = useContext(AgentsContext);
  if (!agents) throw new Error("useAgents outside AgentsProvider");
  return agents;
}

/** All of the person's. Unset outside the provider too, as in a test of one page alone. */
export const useCrew = () => useContext(AgentsContext)?.all;

/** What an agent is for, in a line, and whether it is off: "Travel, off now". */
export const doesOf = ({ job, off }: AgentView): string =>
  off ? (job ? `${job}, off now` : "Off now") : job;

/** The agent of the open conversation. */
export const useAgent = (): AgentView => useAgents().open;

/** The conversation in the address, or the last one that was, and the agent the address opens it with. */
function useOpenChat() {
  const { pathname, search } = useLocation();
  const { agent, start } = search as { agent?: unknown; start?: unknown };
  const here = pathname.startsWith("/chat/") ? pathname.slice("/chat/".length) : undefined;
  const isHere = { id: here, isStart: start === true };
  const [last, setLast] = useState(isHere);
  if (here && (here !== last.id || isHere.isStart !== last.isStart)) setLast(isHere);
  return {
    ...(here ? isHere : last),
    agent: here && typeof agent === "string" ? agent : undefined,
  };
}

export function AgentsProvider(props: {
  /** The person's conversations, which say whom each is with; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  children: ReactNode;
}) {
  const { chats } = props;
  const [rows, setRows] = useState<readonly Agent[]>();
  const [unreachable, setUnreachable] = useState(false);
  // Counts reads and saves, so a read that a save overtook never puts the old agents back.
  const latest = useRef(0);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const known = useRef(rows);
  known.current = rows;
  const again = useRef<ReturnType<typeof setTimeout>>(undefined);

  const read = useCallback(() => {
    clearTimeout(again.current);
    latest.current += 1;
    const mine = latest.current;
    loadRoster().then(
      ({ agents }) => {
        if (mine !== latest.current) return;
        setUnreachable(false);
        setRows(agents);
      },
      (error) => {
        if (mine !== latest.current) return;
        // Under `eve dev` without WorkOS the hub keeps no agents, which is not "unreachable".
        setUnreachable(!(error instanceof NotAvailable));
        // Asked again until it answers: a laptop wakes before its network does. One that refuses
        // the person says the same every time.
        const refuses = error instanceof HubError && error.status < 500;
        if (!refuses && !(error instanceof NotAvailable)) again.current = setTimeout(read, 10_000);
      },
    );
  }, []);

  useEffect(() => {
    read();
    // Another window may have turned one off, or renamed it, since this one was last looked at.
    addEventListener("focus", read);
    frameChanges.addEventListener("change", read);
    return () => {
      latest.current += 1;
      clearTimeout(again.current);
      removeEventListener("focus", read);
      frameChanges.removeEventListener("change", read);
    };
  }, [read]);

  /** One write after another. */
  const inTurn = useCallback(<T,>(write: () => Promise<T>): Promise<T> => {
    const saved = saving.current.catch(() => {}).then(write);
    saving.current = saved;
    return saved;
  }, []);

  const change = useCallback(
    (id: string | undefined, next: AgentChange) =>
      inTurn(async () => {
        const list = known.current ?? (await loadRoster()).agents;
        const which = id ?? list.find(isMain)?.id;
        if (!which) throw new NotAvailable();
        latest.current += 1;
        const saved = await saveAgent(which, next);
        setRows((now = list) => now.map((row) => (row.id === saved.id ? saved : row)));
        setUnreachable(false);
      }),
    [inTurn],
  );
  const justMade = useRef<string>(undefined);
  const add = useCallback(
    (as?: AgentChange) =>
      inTurn(async () => {
        latest.current += 1;
        const { name, ...rest } = as ?? {};
        const bare = await createAgent(name);
        // One that takes no more than its name is there all the same.
        const made = Object.keys(rest).length
          ? await saveAgent(bare.id, rest).catch(() => {
              say("Only its name was saved. Set the rest once more.");
              return bare;
            })
          : bare;
        justMade.current = made.id;
        setRows((now) => now && [...now.filter((row) => row.id !== made.id), made]);
        return made.id;
      }),
    [inTurn],
  );
  const remove = useCallback(
    (id: string) =>
      inTurn(async () => {
        latest.current += 1;
        await removeAgent(id);
        setRows((now) => now?.filter((row) => row.id !== id));
      }),
    [inTurn],
  );

  // Kept for each: the address changes a moment before the page does, and what waits in the
  // conversation that is going must not be taken for the next one's.
  const [told, setTold] = useState<
    Readonly<Record<string, { agent?: string; title?: string; isJob?: boolean }>>
  >({});
  const learn = useCallback(
    (chatId: string, agent?: string, title?: string, isJob?: boolean) =>
      setTold((now) =>
        agent || !(chatId in now) ? { ...now, [chatId]: { agent, title, isJob } } : now,
      ),
    [],
  );
  const chat = useOpenChat();
  if (chat.id && chat.agent && !told[chat.id]?.agent) learn(chat.id, chat.agent);
  const { id: chatId, isStart } = chat;
  const value = useMemo<Agents>(() => {
    const characters = charactersOf(rows ?? []);
    const view = (agent: Agent, index: number): AgentView => {
      const main = isMain(agent);
      const named = agent.name !== UNNAMED[agent.kind];
      return {
        id: agent.id,
        main,
        name: shownName(agent),
        named,
        character: characters[index],
        job: agent.job,
        instructions: agent.instructions,
        permission: agent.permission,
        state: unreachable ? "unreachable" : agent.state,
        off: agent.state === "paused",
        made: agent.made,
        ready: true,
        change: (next) => change(agent.id, next),
      };
    };
    const all = rows?.map(view);
    const owner = (agent?: string) =>
      all ? (all.find(({ id }) => id === agent) ?? all.find(({ main }) => main))?.id : agent;
    const of = (chatId?: string): AgentView => {
      const wanted =
        chatId && (chats?.find(({ id }) => id === chatId)?.agent ?? told[chatId]?.agent);
      const unsure = chatId !== undefined && !wanted && !chats && !(chatId in told);
      const known = !unsure && all?.find(({ id }) => id === owner(wanted));
      return (
        known || {
          id: wanted,
          main: true,
          name: UNKNOWN,
          named: false,
          character: 0,
          job: "",
          instructions: "",
          permission: "ask",
          state: unreachable ? "unreachable" : "idle",
          off: false,
          ready: false,
          // Not known whose the conversation is: a change must not go to another agent.
          change: (next) => (unsure ? Promise.reject(new NotAvailable()) : change(wanted, next)),
        }
      );
    };
    const titleOf = (chatId: string) => told[chatId]?.title;
    const knows = (chatId: string) => chatId in told;
    const isJob = (chatId: string) => !!told[chatId]?.isJob;
    const open = of(chatId);
    const keepsLooks = rows?.[0]?.look !== undefined;
    return {
      ...{ all, open, of, learn, titleOf, knows, chatId, isStart, owner, add, justMade, remove },
      isJob,
      keepsLooks,
    };
  }, [rows, unreachable, chats, told, learn, chatId, isStart, change, add, remove]);
  return <AgentsContext.Provider value={value}>{props.children}</AgentsContext.Provider>;
}
