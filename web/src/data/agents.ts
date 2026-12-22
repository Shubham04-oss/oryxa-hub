// The person's agents, as the hub keeps them. The app shows the main one (main-agent.tsx).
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

/** The main agent first, then the specialists. */
export const loadRoster = () => hub<{ agents: Agent[] }>("GET", "agents");

export type AgentChange = Partial<
  Pick<Agent, "name" | "job" | "instructions" | "permission" | "state">
>;

/**
 * Saved by the hub. ponytail: the agent's turns read only its permission, so its name, job,
 * instructions and being off are kept but not acted on until they do.
 */
export async function saveAgent(id: string, change: AgentChange): Promise<Agent> {
  const { agent } = await hub<{ agent: Agent }>(
    "PATCH",
    `agents/${encodeURIComponent(id)}`,
    change,
  );
  frameChanged();
  return agent;
}
