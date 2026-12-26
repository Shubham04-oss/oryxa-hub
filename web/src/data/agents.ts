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
};

/** What each kind is called until the person names it: the hub makes the main one, this app the rest. */
export const UNNAMED = { main: "Main", specialist: "New agent" } as const;

const path = (id: string) => `agents/${encodeURIComponent(id)}`;

/** The main agent first, then the specialists. */
export const loadRoster = () => hub<{ agents: Agent[] }>("GET", "agents");

/** A specialist, which the person names afterwards. */
export async function createAgent(): Promise<Agent> {
  const { agent } = await hub<{ agent: Agent }>("POST", "agents", { name: UNNAMED.specialist });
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
  Pick<Agent, "name" | "job" | "instructions" | "permission" | "state">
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
