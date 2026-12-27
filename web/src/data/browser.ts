// The person's own computer in the cloud: its live picture, who has it, and whether it is on.
import { hub } from "./hub.ts";

export type Control = "agent" | "person";

export type LiveViewInfo = {
  /** WebSocket address (`wss://.../live/:vmId`); never carries the ticket in the query string. */
  url: string;
  /** Single-use 60-second `Sec-WebSocket-Protocol` subprotocol (`oryxa-live.<jws>`). */
  protocol: string;
  control: Control;
};

// `current` is the person's own, whichever of their agents or conversations used it last.
/** A short-lived single-use ticket for its picture, and who has it; refused while it is asleep. */
export const loadBrowser = () => hub<LiveViewInfo>("GET", "browser/current");

/** Takes it over, or gives it back to the agent. */
export const handBrowser = (control: Control) =>
  hub<{ ok: true }>("PUT", "browser/current", { control });

/** Wakes it, or saves what is on it and stops it. */
export const turnComputer = (on: boolean) => hub<{ ok: true }>("PUT", "computer", { on });
