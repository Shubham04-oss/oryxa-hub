// The agent's own browser, as the hub shows it to the person whose agent opened it.
import { hub } from "./hub.ts";

export type Control = "agent" | "person";

export type LiveViewInfo = {
  /** WebSocket address (`wss://.../live/:vmId`); never carries the ticket in the query string. */
  url: string;
  /** Single-use 60-second `Sec-WebSocket-Protocol` subprotocol (`oryxa-live.<jws>`). */
  protocol: string;
  control: Control;
};

/** A short-lived single-use live-view ticket for the person's VM browser, and who has the page. */
export const loadBrowser = (id: string) =>
  hub<LiveViewInfo>("GET", `browser/${encodeURIComponent(id)}`);

/** Takes the page over, or gives it back to the agent. */
export const handBrowser = (id: string, control: Control) =>
  hub<{ ok: true }>("PUT", `browser/${encodeURIComponent(id)}`, { control });
