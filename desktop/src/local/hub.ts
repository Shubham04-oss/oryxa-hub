// The agent as its person set it up on the hub, so the one on this Mac is the same agent.
import { agentText, type MainAgent, type Profile, profileText } from "../../../agent/lib/about.ts";
import type { Agent } from "./driver.ts";

/** Before the hub has answered, or for someone not signed in to it: no name, and it asks. */
export const unknown: Agent = { about: "", permission: "ask" };

type Row = MainAgent & { kind: string; permission: string };

/** `get` reads one of the hub's data routes, as the signed-in person. */
export async function agentOnHub(get: (route: string) => Promise<unknown>): Promise<Agent> {
  const [{ agents }, { profile }] = (await Promise.all([get("agents"), get("profile")])) as [
    { agents: Row[] },
    { profile: Profile },
  ];
  const main = agents.find(({ kind }) => kind === "main");
  if (!main) return unknown;
  return {
    about: [agentText(main), profileText(profile)].filter(Boolean).join("\n\n"),
    // Anything but the hub's own word for it means asking.
    permission: main.permission === "do_anything" ? "do_anything" : "ask",
  };
}
