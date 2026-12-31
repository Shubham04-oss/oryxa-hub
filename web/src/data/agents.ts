// The person's agents, as the hub keeps them (agents.tsx shares them with the whole app).
import { isCode } from "./auth.ts";
import { chatsChanged } from "./chats.ts";
import { frameChanged } from "./frame.ts";
import { hub } from "./hub.ts";

export type Permission = "ask" | "do_anything";

export type Agent = {
  id: string;
  name: string;
  kind: "main" | "specialist";
  job: string;
  instructions: string;
  permission: Permission;
  state: "working" | "idle" | "paused";
  /** Which of the six characters the person picked for it; null where nobody has. An older hub keeps none. */
  look?: number | null;
};

/** What each kind is called until the person names it: the hub makes the main one, this app the rest. */
export const UNNAMED = { main: "Main", specialist: "New agent" } as const;

const path = (id: string) => `agents/${encodeURIComponent(id)}`;

/** The main agent first, then the specialists. */
export const loadRoster = () => hub<{ agents: Agent[] }>("GET", "agents");

/** A specialist. The hub takes no more than its name: the rest is saved after. */
export async function createAgent(name: string = UNNAMED.specialist): Promise<Agent> {
  const { agent } = await hub<{ agent: Agent }>("POST", "agents", { name });
  frameChanged();
  return agent;
}

/** Its conversations go to the main agent. */
export async function removeAgent(id: string): Promise<void> {
  try {
    await hub("DELETE", path(id));
  } catch (error) {
    // Gone already, from another window.
    if (!isCode(error, "agent_not_found")) throw error;
  }
  frameChanged();
  chatsChanged();
}

export type AgentChange = Partial<
  Pick<Agent, "name" | "job" | "instructions" | "permission" | "state"> & { look: number }
>;

/**
 * Saved by the hub, and read by the agent's next turn. ponytail: being off is kept there, and only
 * this page holds messages back.
 */
export async function saveAgent(id: string, change: AgentChange): Promise<Agent> {
  const { agent } = await hub<{ agent: Agent }>("PATCH", path(id), change);
  frameChanged();
  return agent;
}
