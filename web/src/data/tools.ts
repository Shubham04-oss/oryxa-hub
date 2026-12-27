// What the agent can use on this hub, by the names the hub gives its tools (agent/lib/tools.ts).
import { NotAvailable } from "../ui.tsx";
import { HubError } from "./auth.ts";
import { hub } from "./hub.ts";
import type { Seat, Work } from "./this-mac.ts";

/** For who answers, and where that one works. Throws NotAvailable on a hub too old to say. */
export async function listTools(seat: Seat, work: Work): Promise<readonly string[]> {
  const who = new URLSearchParams({ seat, work });
  if (window.thisMac?.browser) who.set("can", "browse");
  try {
    return (await hub<{ tools: readonly string[] }>("GET", `tools?${who}`)).tools;
  } catch (error) {
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  }
}
