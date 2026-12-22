// The person's list of conversations, kept by the hub, and what each needs to reopen: eve's session,
// which replays it. This browser keeps only what has not been sent, so the list follows the person
// to any browser or the Mac app, and signing out leaves none of it behind.
import type { ClientSessionState, SessionStreamEvent } from "eve/client";
import { NotAvailable } from "../ui.tsx";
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

/** Under `eve dev` without WorkOS the hub keeps no list: conversations still work, unlisted. */
const unlisted =
  <T>(value: T) =>
  (error: unknown): T => {
    if (error instanceof NotAvailable) return value;
    throw error;
  };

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
    return unlisted({})(error);
  }
}

// Runs of spaces and control characters, which a title holds as one space, as the hub takes it.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
const SPACING = /[\s\u0000-\u001f\u007f]+/g;

/** A title as the hub takes it: the first line, on one line, at most 80 characters. */
export const titleOf = (firstLine: string) =>
  firstLine.split("\n")[0].replace(SPACING, " ").trim().slice(0, 80).trim() || "New conversation";

/** Before each message: creates the list entry or marks it active; the title stays the first line. */
export async function touchChat(id: string, firstLine: string): Promise<void> {
  await hub("PUT", path(id), { title: titleOf(firstLine) }).catch(unlisted(undefined));
  changed();
}

/** Records eve's session for the conversation, once its first message is accepted. */
export async function saveChat(id: string, chat: SavedChat): Promise<void> {
  if (!chat.session) return;
  await hub("PATCH", path(id), { session: chat.session.sessionId }).catch(unlisted(undefined));
}

// What earlier versions of this app kept in the browser: `oryxa.chats:<person>:index`, the list,
// and `oryxa.chats:<person>:chat:<id>`, each conversation's session and events.
const OLD = "oryxa.chats:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVE_ID = /^[\w-]{1,128}$/;

function readOld(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

const removeOld = (prefix: string, from: Storage = localStorage) => {
  const keys = Array.from({ length: from.length }, (_, i) => from.key(i));
  for (const key of keys) if (key?.startsWith(prefix)) from.removeItem(key);
};

let importing: Promise<void> | undefined;

/**
 * Once, on the first load after the list moved to the hub: lists on the hub, through the same
 * routes as a new message, the conversations an earlier version kept in this browser for this
 * person, oldest first so their order holds, then removes that copy. Another person's copy is never
 * read; sign-out removes it. A failure keeps the copy, to try again on the next load.
 */
export function importOldChats(person: string): Promise<void> {
  importing ??= (async () => {
    // Encoded as the earlier version keyed it, so one person's prefix is never the start of another's.
    const mine = `${OLD}${encodeURIComponent(person)}:`;
    const index = readOld(`${mine}index`);
    const chats = (Array.isArray(index) ? index : [])
      .filter(
        (chat): chat is ChatSummary =>
          typeof chat?.id === "string" &&
          UUID.test(chat.id) &&
          typeof chat.title === "string" &&
          typeof chat.lastActive === "string",
      )
      .sort((a, b) => a.lastActive.localeCompare(b.lastActive));
    for (const chat of chats) {
      // Signed out meanwhile: sign-out removed the copy, and the next request would be someone else's.
      if (localStorage.getItem(`${mine}index`) === null) return;
      await hub("PUT", path(chat.id), { title: titleOf(chat.title) });
      const session = (readOld(`${mine}chat:${chat.id}`) as SavedChat | null)?.session?.sessionId;
      if (typeof session === "string" && EVE_ID.test(session)) {
        await hub("PATCH", path(chat.id), { session });
      }
    }
    removeOld(mine);
  })().finally(() => {
    importing = undefined;
  });
  return importing;
}

export type FilePart = { type: "file"; data: string; mediaType: string; filename: string };
/** A message sent while the agent was off. */
export type Held = { text: string; files: FilePart[] };

// Held messages wait in this tab alone, so a reload keeps them, no other window sends them too, and
// closing the tab leaves nothing.
const HELD = "oryxa.held:";

export function heldIn(id: string): Held[] {
  try {
    const held = JSON.parse(sessionStorage.getItem(HELD + id) ?? "[]");
    return Array.isArray(held) ? held : [];
  } catch {
    return [];
  }
}

export function keepHeld(id: string, held: readonly Held[]): void {
  sessionStorage.removeItem(HELD + id);
  // ponytail: a tab keeps about 5 MB, so a reload loses files past that; the words are kept.
  for (const what of [held, held.map(({ text }) => ({ text, files: [] }))]) {
    try {
      if (what.length) sessionStorage.setItem(HELD + id, JSON.stringify(what));
      return;
    } catch {}
  }
}

/**
 * Called on sign-out. Removes what waits to be sent, and the copy of the list and its conversations
 * that earlier versions of this app kept in the browser, for every person, so none outlives a
 * sign-out.
 */
export function forgetChats(): void {
  removeOld(OLD);
  removeOld(HELD, sessionStorage);
}
