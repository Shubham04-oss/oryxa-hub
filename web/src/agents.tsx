// The person's agents, loaded once and shared by the sidebar, the panel and the chat, and which of
// them the open conversation is with.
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
import {
  type Agent,
  type AgentChange,
  createAgent,
  loadRoster,
  type Permission,
  removeAgent,
  saveAgent,
  UNNAMED,
} from "./data/agents.ts";
import { HubError } from "./data/auth.ts";
import type { ChatSummary } from "./data/chats.ts";
import { frameChanges } from "./data/frame.ts";
import { NotAvailable } from "./ui.tsx";

export type AgentView = {
  /** Unset until the hub has answered. */
  id?: string;
  main: boolean;
  /** "Your agent" while the hub's main one is still "Main", the name it makes it with. */
  name: string;
  /** The person has given it a name. */
  named: boolean;
  /** The colour of its planet, as a CSS filter. */
  tint: string;
  job: string;
  instructions: string;
  permission: Permission;
  state: "working" | "idle" | "paused" | "unreachable";
  /** Off, by what the hub last said: one that can't be reached now may still be. */
  off: boolean;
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
  /** The open conversation, which stays that while a page or Settings is in front of it. */
  chatId?: string;
  /** Whose a conversation is: the main one goes on with those of an agent that is gone. */
  owner(agent?: string): string | undefined;
  /** Makes one with no name yet, and gives its id. */
  add(): Promise<string>;
  remove(id: string): Promise<void>;
};

const isMain = (agent: Agent) => agent.kind === "main";

// The canvas gives the first three; the rest keep apart from them and from each other.
// ponytail: by place in the list, so removing one moves the colours after it up. A colour kept by the
// hub would stay.
const hues = [0, 130, 285, 60, 215, 330];

const tintOf = (agent: Agent, index: number, named: boolean) => {
  if (!isMain(agent) && !named) return "grayscale(1)";
  const hue = hues[index % hues.length];
  return hue ? `hue-rotate(${hue}deg)` : "none";
};

const AgentsContext = createContext<Agents | undefined>(undefined);

export function useAgents(): Agents {
  const agents = useContext(AgentsContext);
  if (!agents) throw new Error("useAgents outside AgentsProvider");
  return agents;
}

/** The agent of the open conversation. */
export const useAgent = (): AgentView => useAgents().open;

/** The conversation in the address, or the last one that was, and the agent it was opened with. */
function useOpenChat() {
  const { pathname, search } = useLocation();
  const { agent } = search as { agent?: unknown };
  const id = pathname.startsWith("/chat/") ? pathname.slice("/chat/".length) : undefined;
  const here = { id, agent: typeof agent === "string" ? agent : undefined };
  const [open, setOpen] = useState(here);
  if (id && (id !== open.id || here.agent !== open.agent)) setOpen(here);
  return open;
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
  const add = useCallback(
    () =>
      inTurn(async () => {
        latest.current += 1;
        const made = await createAgent();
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

  const chat = useOpenChat();
  const wanted = chats?.find(({ id }) => id === chat.id)?.agent ?? chat.agent;
  // ponytail: the hub lists the newest 100, so an older one of another agent's shows as the main one's
  // until something is said in it. The hub itself still gives it to its own agent.
  const unsure = chat.id !== undefined && !wanted && !chats;
  const value = useMemo<Agents>(() => {
    const view = (agent: Agent, index: number): AgentView => {
      const main = isMain(agent);
      const named = agent.name !== UNNAMED[agent.kind];
      return {
        id: agent.id,
        main,
        name: main && !named ? "Your agent" : agent.name,
        named,
        tint: tintOf(agent, index, named),
        job: agent.job,
        instructions: agent.instructions,
        permission: agent.permission,
        state: unreachable ? "unreachable" : agent.state,
        off: agent.state === "paused",
        ready: true,
        change: (next) => change(agent.id, next),
      };
    };
    const all = rows?.map(view);
    const owner = (agent?: string) =>
      all ? (all.find(({ id }) => id === agent) ?? all.find(({ main }) => main))?.id : agent;
    const open = !unsure && all?.find(({ id }) => id === owner(wanted));
    return {
      all,
      open: open || {
        id: wanted,
        main: true,
        name: "Your agent",
        named: false,
        tint: "none",
        job: "",
        instructions: "",
        permission: "ask",
        state: unreachable ? "unreachable" : "idle",
        off: false,
        ready: false,
        // Not known whose the conversation is: a change must not go to another agent.
        change: (next) => (unsure ? Promise.reject(new NotAvailable()) : change(wanted, next)),
      },
      chatId: chat.id,
      owner,
      add,
      remove,
    };
  }, [rows, unreachable, unsure, wanted, chat.id, change, add, remove]);
  return <AgentsContext.Provider value={value}>{props.children}</AgentsContext.Provider>;
}
