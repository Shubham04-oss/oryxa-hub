// Everything waiting for the person's yes, no or answer. One answer settles an item everywhere.
import type { Answer, Option } from "../ui.tsx";
import { hoursAgo, pause } from "./stand-in.ts";

export type OpenItem = {
  id: string;
  who: string;
  /** What it wants to do, in one plain sentence. */
  what: string;
  why: string;
  /** The exact action and what it will touch, shown before Approve. */
  action: string;
  touches: string;
  since: string;
  options: readonly Option[];
  freeform: boolean;
  conversationId?: string;
};

export type DecidedItem = { id: string; what: string; choice: string; at: string };

export type Inbox = { open: OpenItem[]; decided: DecidedItem[] };

export const inboxIsStandIn = true;

const approve: Option[] = [
  { id: "approve", label: "Approve" },
  { id: "deny", label: "Deny" },
];

let openItems: OpenItem[] = [
  {
    id: "i2",
    who: "Your agent",
    what: "Send the weekly update to the team channel.",
    why: "You asked for it every Friday.",
    action: "Post one message to #team.",
    touches: "The #team channel.",
    since: hoursAgo(1),
    options: approve,
    freeform: false,
  },
  {
    id: "i1",
    who: "Your agent",
    what: "Which project should the brief cover first?",
    why: "Two projects changed overnight.",
    action: "Nothing changes; this is a question.",
    touches: "Nothing.",
    since: hoursAgo(5),
    options: [
      { id: "hub", label: "Oryxa Hub" },
      { id: "site", label: "Website" },
    ],
    freeform: true,
  },
];
let decided: DecidedItem[] = [];

/** Open items, newest first. */
export const open = () => [...openItems].sort((a, b) => b.since.localeCompare(a.since));

export async function loadInbox(): Promise<Inbox> {
  await pause();
  return { open: open(), decided: [...decided] };
}

export async function answer(id: string, given: Answer): Promise<"ok" | "already"> {
  await pause();
  const item = openItems.find((i) => i.id === id);
  if (!item) return "already";
  const choice =
    "text" in given ? given.text : (item.options.find((o) => o.id === given.optionId)?.label ?? "");
  openItems = openItems.filter((i) => i.id !== id);
  decided = [{ id, what: item.what, choice, at: new Date().toISOString() }, ...decided];
  return "ok";
}
