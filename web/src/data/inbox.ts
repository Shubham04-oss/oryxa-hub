// Everything waiting for the person's yes, no or answer. One answer settles an item everywhere.
import type { Answer } from "../ui.tsx";
import { hub } from "./hub.ts";

/** What a conversation asks, as eve holds it: the same words its own card in the chat shows. */
export type OpenItem = {
  id: string;
  kind: "approval" | "question";
  /** Empty when the prompt says it all. */
  title: string;
  prompt: string;
  /** The tool it asks about. */
  tool: string | null;
  options: readonly { id: string; label: string; description?: string }[];
  /** Whether the person may answer in their own words. */
  freeform: boolean;
  since: string;
  conversationId: string | null;
};

export type DecidedItem = { id: string; title: string; choice: string; at: string };

/** Both newest first. */
export type Inbox = { open: OpenItem[]; decided: DecidedItem[] };

export const loadInbox = () => hub<Inbox>("GET", "inbox");

export async function answer(id: string, given: Answer): Promise<"ok" | "already"> {
  return (await hub<{ status: "ok" | "already" }>("POST", `inbox/${id}`, given)).status;
}
