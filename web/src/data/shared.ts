// The chats that people share (ORY-430): each has only what was said. What each one's own agent does
// for it stays in a conversation of that person's, as any other.
import { isCode } from "./auth.ts";
import { touchChat } from "./chats.ts";
import { hub } from "./hub.ts";

export type SharedChat = {
  id: string;
  title: string;
  lastActive: string;
  /** The person's own conversation where their agent works for it, if there is one yet. */
  agent: string | null;
  /** Who is in it, the person included. An older hub does not say. */
  people?: readonly { id: string; name: string }[];
  /** Somebody there asks their agent, and neither has said anything since. */
  asked: boolean;
};
export type SharedMessage = {
  /** Its place in the chat, from 1. */
  n: number;
  /** Who wrote it, or whose agent did. */
  person: string;
  name: string;
  byAgent: boolean;
  /** Whose agent it asks. */
  asks: { id: string; name: string } | null;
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

/** How the person's own agent stands in its private chat for a shared one, which nobody else learns. */
export type Standing = {
  /** That private chat, if there is one yet. */
  conversation?: string;
  /** The last message of the shared one that it was told of. */
  heard: number;
} & (
  | {
      /** `asks` when it waits for the person, `stopped` when it ended before it had a whole answer. */
      state: "idle" | "working" | "asks" | "stopped";
    }
  /** A whole answer that they have not sent, by the hub's name of its turn. */
  | { state: "draft"; turn: string; text: string }
);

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

/**
 * Begins one with a teammate where nothing was said yet, called as the words that begin it. The ids are the
 * page's, so one tried again is the same chat: `conversation` is where the person's own agent works for it.
 */
export async function beginWith(
  mate: string,
  words: string,
  { id, conversation }: { id: string; conversation: string },
): Promise<void> {
  await touchChat(conversation, words);
  await hub("POST", "shared", { id, conversation, title: words }).catch((error) => {
    // An older hub takes no title, and calls it "Shared chat".
    if (!isCode(error, "invalid_shared_chat")) throw error;
    return beginShared(id, conversation);
  });
  await letIn(id, mate);
}

/**
 * Says something in it, and gives its place. `key` is the page's, so one sent twice is one message.
 * `asks` is whose agent it asks: that starts nothing until that one lets it.
 */
export const sayShared = async (
  id: string,
  message: { key: string; text: string; asks?: string },
) => (await hub<{ n: number }>("POST", at(id, "/messages"), message)).n;

export const letIn = (id: string, person: string) =>
  hub("PUT", at(id, `/people/${encodeURIComponent(person)}`));

/** Takes a teammate out, or the person themselves. */
export const takeOut = (id: string, person: string) =>
  hub("DELETE", at(id, `/people/${encodeURIComponent(person)}`));

/**
 * The person's private chat with their agent for this one. If there is none it is begun, with nothing in
 * it, as `conversation`: the page's, so one tried again is the same chat.
 */
export async function privateFor(chat: OpenShared["chat"], conversation: string): Promise<string> {
  if (chat.agent) return chat.agent;
  await touchChat(conversation, chat.title);
  // Another window may have been first: then it is that one's.
  return (await hub<{ conversation: string }>("PUT", at(chat.id, "/agent"), { conversation }))
    .conversation;
}

export const standingIn = async (id: string) =>
  (await hub<{ agent: Standing }>("GET", at(id, "/agent"))).agent;

/**
 * Puts what their agent answered there into the chat, `text` where the person changed it. `words` is the answer
 * as they read it: the hub sends no other.
 */
export const sendAnswer = (
  id: string,
  { words, ...answer }: { conversation: string; turn: string; words: string; text?: string },
) =>
  hub("POST", at(id, "/answers"), { ...answer, words }).catch((error) => {
    // An older hub does not take them.
    if (!isCode(error, "invalid_answer")) throw error;
    return hub("POST", at(id, "/answers"), answer);
  });
