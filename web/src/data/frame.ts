// What the app frame shows around every page.
import { open } from "./inbox.ts";
import { chosenName } from "./settings.ts";
import { pause } from "./stand-in.ts";

export type Frame = {
  /** The name the person chose; null until they choose one, and the frame shows their email. */
  displayName: string | null;
  organizationName: string;
  inboxCount: number;
  agentState: "working" | "idle";
};

export const frameIsStandIn = true;

export async function loadFrame(): Promise<Frame> {
  await pause();
  return {
    displayName: chosenName(),
    organizationName: "Stand-in organization",
    inboxCount: open().length,
    agentState: "idle",
  };
}

/** Real: the agent's own health route, through the same origin as every other agent call. */
export async function hubReachable(): Promise<boolean> {
  try {
    return (await fetch("/eve/v1/health")).ok;
  } catch {
    return false;
  }
}
