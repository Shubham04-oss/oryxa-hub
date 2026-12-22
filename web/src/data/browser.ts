// The agent's own browser, as the hub shows it to the person whose agent opened it.
import { hub } from "./hub.ts";

export type Control = "agent" | "person";

/** An address the live picture can connect to for five minutes, and who has the page. */
export const loadBrowser = (id: string) =>
  hub<{ url: string; control: Control }>("GET", `browser/${encodeURIComponent(id)}`);

/** Takes the page over, or gives it back to the agent. */
export const handBrowser = (id: string, control: Control) =>
  hub<{ ok: true }>("PUT", `browser/${encodeURIComponent(id)}`, { control });
