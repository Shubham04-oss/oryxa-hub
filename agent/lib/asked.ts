// Work that the main agent gave to another of the person's agents (agent/tools/ask_agent.ts): which chat
// it is in, and how that chat's first turn finds the call that waits for it (agent/hooks/asked.ts).
import { eventId } from "#lib/events.ts";

/** On the caller who began that chat, which the hub alone sets, and on its first turn. */
export const ASKED_BY = "asked_by";

/** What the call that waits is told as that turn ends. */
export type AskedEnd = { answer: string } | { problem: string };

/** The chat for one call. The same on every try of it. */
export const askedChat = (token: string) => eventId("agent.asked", token);

/** Where `agent/channels/hub.ts` begins that chat, or stops what runs there. */
export type AskedTarget =
  { chat: string; agent: string; title: string } | { chat: string; stop: true };

/** What the other agent is told beside the work. */
export const PASSED_ON =
  "The person's main agent passed the work below on to you, for them. Do it now, by your own rules. The last thing you write goes back to the main agent, word for word: make it the whole answer, or say plainly what stopped you. Write it out there, not in a document.";
