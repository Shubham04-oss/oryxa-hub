// The person's roster: the main agent first, then specialists.
import type { Permission, RunMode } from "../ui.tsx";
import { hoursAgo, pause } from "./stand-in.ts";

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

export const agentsAreStandIn = true;

let agents: Agent[] = [
  {
    id: "main",
    name: "Your agent",
    kind: "main",
    job: "Handles your messages, your brief and anything you ask.",
    instructions: "",
    permission: "ask",
    runMode: "cloud",
    state: "idle",
    uses: [],
    timers: [{ what: "Morning brief", next: "Tomorrow, 09:00" }],
    lately: [{ what: "Summarised yesterday's notes.", at: hoursAgo(3) }],
  },
];

export async function loadRoster(): Promise<Roster> {
  await pause();
  return { agents: [...agents], laptopPaired: false };
}

export async function loadAgent(
  id: string,
): Promise<{ agent: Agent | null; laptopPaired: boolean }> {
  await pause();
  return { agent: agents.find((a) => a.id === id) ?? null, laptopPaired: false };
}

export type AgentChange = Partial<
  Pick<Agent, "name" | "job" | "instructions" | "permission" | "runMode" | "state">
>;

/** A change applies from the agent's next turn; the hub enforces that. */
export async function saveAgent(id: string, change: AgentChange): Promise<Agent> {
  await pause();
  const current = agents.find((a) => a.id === id);
  if (!current) throw new Error("not found");
  const next = { ...current, ...change };
  agents = agents.map((a) => (a.id === id ? next : a));
  return next;
}

export async function removeAgent(id: string): Promise<void> {
  await pause();
  agents = agents.filter((a) => a.id !== id || a.kind === "main");
}
