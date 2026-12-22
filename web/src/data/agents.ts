// The person's roster: the main agent first, then specialists.
import { isCode } from "./auth.ts";
import { frameChanged } from "./frame.ts";
import { hub } from "./hub.ts";

export type Permission = "ask" | "do_anything";
export type RunMode = "cloud" | "hybrid" | "local";

export type Agent = {
  id: string;
  name: string;
  kind: "main" | "specialist";
  job: string;
  instructions: string;
  permission: Permission;
  runMode: RunMode;
  state: "working" | "idle" | "paused";
  uses: string[];
  timers: { what: string; next: string }[];
  lately: { what: string; at: string }[];
};

export type Roster = { agents: Agent[]; laptopPaired: boolean };

export const agentsAreStandIn = false;

/** An agent row as the hub serves it. */
type Row = Omit<Agent, "uses" | "timers" | "lately">;

// ponytail: the hub has none of these per agent yet. Tools arrive with specialists (milestone 4),
// timers with run-time schedules (ORY-364), and what it did lately with the audit log's consumer.
const withNothingYet = (row: Row): Agent => ({ ...row, uses: [], timers: [], lately: [] });

const path = (id: string) => `agents/${encodeURIComponent(id)}`;

export async function loadRoster(): Promise<Roster> {
  const roster = await hub<{ agents: Row[]; laptopPaired: boolean }>("GET", "agents");
  return { agents: roster.agents.map(withNothingYet), laptopPaired: roster.laptopPaired };
}

export async function loadAgent(
  id: string,
): Promise<{ agent: Agent | null; laptopPaired: boolean }> {
  try {
    const { agent, laptopPaired } = await hub<{ agent: Row; laptopPaired: boolean }>(
      "GET",
      path(id),
    );
    return { agent: withNothingYet(agent), laptopPaired };
  } catch (error) {
    if (isCode(error, "agent_not_found")) return { agent: null, laptopPaired: false };
    throw error;
  }
}

export type AgentChange = Partial<
  Pick<Agent, "name" | "job" | "instructions" | "permission" | "runMode" | "state">
>;

/**
 * Saved by the hub. ponytail: the agent's turns do not read its row yet, so a change, a pause
 * included, is kept but not acted on until they do.
 */
export async function saveAgent(id: string, change: AgentChange): Promise<Agent> {
  const { agent } = await hub<{ agent: Row }>("PATCH", path(id), change);
  frameChanged();
  return withNothingYet(agent);
}

/** Specialists only: the hub refuses to remove the main agent. */
export async function removeAgent(id: string): Promise<void> {
  await hub("DELETE", path(id));
  frameChanged();
}
