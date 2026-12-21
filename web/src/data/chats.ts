// The person's list of conversations, kept by the hub, and what each needs to reopen: eve's session,
// which replays it. This browser keeps nothing about a conversation, so the list follows the person
// to any browser or the Mac app, and signing out leaves none of it behind.
import type { ClientSessionState, SessionStreamEvent } from "eve/client";
import { isCode } from "./auth.ts";
import { hub } from "./hub.ts";

export type ChatSummary = { id: string; title: string; lastActive: string };
export type SavedChat = { session?: ClientSessionState; events?: readonly SessionStreamEvent[] };

export const chatsAreStandIn = false;

const listeners = new Set<() => void>();

/** Calls back whenever this browser changes the list; returns the way to stop listening. */
export function onChatsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const changed = () => {
  for (const listener of listeners) listener();
};

const path = (id: string) => `conversations/${encodeURIComponent(id)}`;

/** Newest first. */
export async function listChats(): Promise<ChatSummary[]> {
  return (await hub<{ conversations: ChatSummary[] }>("GET", "conversations")).conversations;
}

export function newChatId(): string {
  return crypto.randomUUID();
}

/** Only a conversation in this person's own list; anything else starts empty. */
export async function loadChat(id: string): Promise<SavedChat> {
  try {
    const { conversation } = await hub<{ conversation: { session: string | null } }>(
      "GET",
      path(id),
    );
    // From the start: eve replays the whole conversation.
    return conversation.session
      ? { session: { sessionId: conversation.session, streamIndex: 0 } }
      : {};
  } catch (error) {
    if (isCode(error, "conversation_not_found")) return {};
    throw error;
  }
}

// Runs of spaces and control characters, which a title holds as one space, as the hub takes it.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
const SPACING = /[\s\u0000-\u001f\u007f]+/g;

/** Before each message: creates the list entry or marks it active; the title stays the first line. */
export async function touchChat(id: string, firstLine: string): Promise<void> {
  const title = firstLine.split("\n")[0].replace(SPACING, " ").trim().slice(0, 80).trim();
  await hub("PUT", path(id), { title: title || "New conversation" });
  changed();
}

/** Records eve's session for the conversation, once its first message is accepted. */
export async function saveChat(id: string, chat: SavedChat): Promise<void> {
  if (chat.session) await hub("PATCH", path(id), { session: chat.session.sessionId });
}

/**
 * Called on sign-out. Removes the copy of the list and its conversations that earlier versions of
 * this app kept in the browser, for every person, so none outlives a sign-out.
 */
export function forgetChats(): void {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  for (const key of keys) if (key?.startsWith("oryxa.chats:")) localStorage.removeItem(key);
}
