// The person's main agent, loaded once and shared by the panel and the chat.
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
  loadRoster,
  type Permission,
  saveAgent,
} from "./data/agents.ts";
import { frameChanges } from "./data/frame.ts";
import { NotAvailable, type SaveState, useSave } from "./ui.tsx";

export type MainAgent = {
  /** "Your agent" while the hub's is still "Main", the one it creates (agent/lib/auth-person.ts). */
  name: string;
  job: string;
  instructions: string;
  permission: Permission;
  state: "working" | "idle" | "paused" | "unreachable";
  /** False until the hub has answered: what is above is then only a place to start from. */
  ready: boolean;
  saveState: SaveState;
  /** Saves with the hub, one change after another. Rejects when it did not save. */
  change(change: AgentChange): Promise<void>;
};

// The hub knows it by its own id, which only the roster gives.
const loadMain = async () => (await loadRoster()).agents.find((agent) => agent.kind === "main");

const MainAgentContext = createContext<MainAgent | undefined>(undefined);

export function useMainAgent(): MainAgent {
  const agent = useContext(MainAgentContext);
  if (!agent) throw new Error("useMainAgent outside MainAgentProvider");
  return agent;
}

export function MainAgentProvider({ children }: { children: ReactNode }) {
  const [agent, setAgent] = useState<Agent>();
  const [unreachable, setUnreachable] = useState(false);
  const [saveState, save] = useSave();
  // Counts reads and saves, so a read that a save overtook never puts the old agent back.
  const latest = useRef(0);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const id = useRef<string>(undefined);

  const read = useCallback(() => {
    latest.current += 1;
    const mine = latest.current;
    loadMain().then(
      (loaded) => {
        if (mine !== latest.current) return;
        setUnreachable(false);
        id.current = loaded?.id;
        setAgent(loaded);
      },
      // Under `eve dev` without WorkOS the hub keeps no agents, which is not "unreachable".
      (error) => mine === latest.current && setUnreachable(!(error instanceof NotAvailable)),
    );
  }, []);

  useEffect(() => {
    read();
    // Another window may have turned it off, or renamed it, since this one was last looked at.
    addEventListener("focus", read);
    frameChanges.addEventListener("change", read);
    return () => {
      latest.current += 1;
      removeEventListener("focus", read);
      frameChanges.removeEventListener("change", read);
    };
  }, [read]);

  const change = useCallback(
    (next: AgentChange) => {
      const saved = saving.current
        .catch(() => {})
        .then(async () => {
          id.current ??= (await loadMain())?.id;
          if (!id.current) throw new NotAvailable();
          latest.current += 1;
          setAgent(await saveAgent(id.current, next));
          setUnreachable(false);
        });
      saving.current = saved;
      void save(() => saved);
      return saved;
    },
    [save],
  );

  const value = useMemo<MainAgent>(
    () => ({
      name: !agent || agent.name === "Main" ? "Your agent" : agent.name,
      job: agent?.job ?? "",
      instructions: agent?.instructions ?? "",
      permission: agent?.permission ?? "ask",
      state: unreachable ? "unreachable" : (agent?.state ?? "idle"),
      ready: agent !== undefined,
      saveState,
      change,
    }),
    [agent, unreachable, saveState, change],
  );
  return <MainAgentContext.Provider value={value}>{children}</MainAgentContext.Provider>;
}
