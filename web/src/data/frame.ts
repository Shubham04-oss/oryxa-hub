// What the app frame shows around every page.
import { hub } from "./hub.ts";

/** Fires after a saved change the frame shows (an agent paused, a name chosen), so it reloads. */
export const frameChanges = new EventTarget();
export const frameChanged = () => frameChanges.dispatchEvent(new Event("change"));

export type Frame = {
  /** The name the person chose; null until they choose one, and the frame shows their email. */
  displayName: string | null;
  /** Always 0 until the hub serves the inbox. */
  inboxCount: number;
  /** The main agent's; "working" once the hub reads whether a turn is running. */
  agentState: "working" | "idle" | "paused";
};

export const frameIsStandIn = false;

/** The Dock badge for an open count: a whole number from 0 to 999; anything else sets none. */
export function dockBadge(count: unknown): number | undefined {
  return typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 999
    ? count
    : undefined;
}

export const loadFrame = () => hub<Frame>("GET", "frame");

/** Real: the agent's own health route, through the same origin as every other agent call. */
export async function hubReachable(): Promise<boolean> {
  try {
    return (await fetch("/eve/v1/health")).ok;
  } catch {
    return false;
  }
}
