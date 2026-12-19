// The list of conversations and what each needs to resume, kept in this browser until the hub
// can list them. Everything is keyed by the signed-in person, and removed when they sign out, so
// the next person on the same browser sees none of it.
// ponytail: localStorage holds every event of every conversation; trim or move to the hub when
// conversations grow long.
import type { ClientSessionState, SessionStreamEvent } from "eve/client";

export type ChatSummary = { id: string; title: string; lastActive: string };
export type SavedChat = { session?: ClientSessionState; events?: readonly SessionStreamEvent[] };

export const chatsAreStandIn = true;

const listeners = new Set<() => void>();

/** Calls back whenever this browser's list changes; returns the way to stop listening. */
export function onChatsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const changed = () => {
  for (const listener of listeners) listener();
};

// Encoded, so no person's id can be the start of another's ("a" and "a:b" stay apart).
const prefix = (person: string) => `oryxa.chats:${encodeURIComponent(person)}:`;
const indexKey = (person: string) => `${prefix(person)}index`;
const chatKey = (person: string, id: string) => `${prefix(person)}chat:${id}`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Newest first. */
export function listChats(person: string): ChatSummary[] {
  return read<ChatSummary[]>(indexKey(person), []).sort((a, b) =>
    b.lastActive.localeCompare(a.lastActive),
  );
}

export function newChatId(): string {
  return crypto.randomUUID();
}

/** Only a conversation in this person's own list; anything else starts empty. */
export function loadChat(person: string, id: string): SavedChat {
  return isKnownChat(person, id) ? read<SavedChat>(chatKey(person, id), {}) : {};
}

/** Creates or refreshes the list entry; the title stays the conversation's first line. */
export function touchChat(person: string, id: string, firstLine: string): void {
  const chats = listChats(person);
  const existing = chats.find((c) => c.id === id);
  const entry = {
    id,
    title: existing?.title || firstLine.split("\n")[0].slice(0, 80),
    lastActive: new Date().toISOString(),
  };
  const rest = chats.filter((c) => c.id !== id);
  localStorage.setItem(indexKey(person), JSON.stringify([entry, ...rest]));
  changed();
}

export function saveChat(person: string, id: string, chat: SavedChat): void {
  localStorage.setItem(chatKey(person, id), JSON.stringify(chat));
}

export function isKnownChat(person: string, id: string): boolean {
  return listChats(person).some((c) => c.id === id);
}

/** Removes everything this browser holds for the person. Called on sign-out. */
export function forgetChats(person: string): void {
  const mine = prefix(person);
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  for (const key of keys) if (key?.startsWith(mine)) localStorage.removeItem(key);
  changed();
}
