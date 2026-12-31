// The chats that people share (ORY-430): each has only what was said. What each one's own agent does
// for it stays in a conversation of that person's, as any other.
import { hub } from "./hub.ts";

export type SharedChat = {
  id: string;
  title: string;
  lastActive: string;
  /** The person's own conversation where their agent works for it, if there is one yet. */
  agent: string | null;
};
export type SharedMessage = {
  /** Its place in the chat, from 1. */
  n: number;
  /** Who wrote it, or whose agent did. */
  person: string;
  name: string;
  byAgent: boolean;
  text: string;
  /** What this person's own page called it as it was sent; null for all others. */
  key: string | null;
  at: string;
};
/** One as the person sees it now: who is in it, `here` with the app open, and all that was said. */
export type OpenShared = {
  chat: { id: string; title: string; startedBy: string; last: number; agent: string | null };
  people: readonly { id: string; name: string; here: boolean }[];
  messages: readonly SharedMessage[];
};

/** Held open by each window: the id of a chat of theirs, whenever something in it changed. */
export const LIVE = "/eve/v1/hub/live";

const at = (id: string, rest = "") => `shared/${encodeURIComponent(id)}${rest}`;

export const listShared = async () => (await hub<{ chats: SharedChat[] }>("GET", "shared")).chats;

/** One with all that was said in it, read on from what this page `had`. */
export async function readShared(id: string, had?: OpenShared): Promise<OpenShared> {
  const messages = [...(had?.messages ?? [])];
  for (;;) {
    const page = await hub<OpenShared>("GET", at(id, `?after=${messages.at(-1)?.n ?? 0}`));
    messages.push(...page.messages);
    if (!page.messages.length || (messages.at(-1)?.n ?? 0) >= page.chat.last)
      return { ...page, messages };
  }
}

/** Shares a conversation of the person's. `id` is the page's, so one tried again is the same chat. */
export const beginShared = (id: string, conversation: string) =>
  hub("POST", "shared", { id, conversation });

/** Says something in it, and gives its place. `key` is the page's, so one sent twice is one message. */
export const sayShared = async (id: string, message: { key: string; text: string }) =>
  (await hub<{ n: number }>("POST", at(id, "/messages"), message)).n;

export const letIn = (id: string, person: string) =>
  hub("PUT", at(id, `/people/${encodeURIComponent(person)}`));

/** Takes a teammate out, or the person themselves. */
export const takeOut = (id: string, person: string) =>
  hub("DELETE", at(id, `/people/${encodeURIComponent(person)}`));
