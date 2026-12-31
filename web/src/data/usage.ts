// What the person themself has used of the hub: never anybody else's.

import { NotAvailable } from "../ui.tsx";
import { HubError } from "./auth.ts";
import { hub } from "./hub.ts";

export type MyUsage = {
  /** Replies of our cloud's model since the first of this month, in the person's own time zone. */
  cloudReplies: number;
  /** For each agent, whether it worked on each of the last seven days, the oldest first and today last. */
  agents: Readonly<Record<string, readonly boolean[]>>;
};

/** Throws NotAvailable on an older hub. */
export async function loadMyUsage(): Promise<MyUsage> {
  try {
    return await hub<MyUsage>("GET", "usage");
  } catch (error) {
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  }
}
