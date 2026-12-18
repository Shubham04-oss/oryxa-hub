// The list of conversations and what each needs to resume, kept in this browser until the hub
// can list them. ponytail: localStorage holds every event of every conversation; trim or move to
// the hub when conversations grow long.
import type { ClientSessionState, SessionStreamEvent } from "eve/client";

export type ChatSummary = { id: string; title: string; lastActive: string };
export type SavedChat = { session?: ClientSessionState; events?: readonly SessionStreamEvent[] };

export const chatsAreStandIn = true;

const indexKey = "oryxa.chats";
const chatKey = (id: string) => `oryxa.chat.${id}`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Newest first. */
export function listChats(): ChatSummary[] {
  return read<ChatSummary[]>(indexKey, []).sort((a, b) => b.lastActive.localeCompare(a.lastActive));
}

export function newChatId(): string {
  return crypto.randomUUID();
}

export function loadChat(id: string): SavedChat {
  return read<SavedChat>(chatKey(id), {});
}

/** Creates or refreshes the list entry; the title stays the conversation's first line. */
export function touchChat(id: string, firstLine: string): void {
  const chats = listChats();
  const existing = chats.find((c) => c.id === id);
  const entry = {
    id,
    title: existing?.title || firstLine.split("\n")[0].slice(0, 80),
    lastActive: new Date().toISOString(),
  };
  localStorage.setItem(indexKey, JSON.stringify([entry, ...chats.filter((c) => c.id !== id)]));
}

export function saveChat(id: string, chat: SavedChat): void {
  localStorage.setItem(chatKey(id), JSON.stringify(chat));
}

export function isKnownChat(id: string): boolean {
  return listChats().some((c) => c.id === id);
}
