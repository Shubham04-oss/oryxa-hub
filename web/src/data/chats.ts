// The person's list of conversations, kept by the hub, and what each needs to reopen: eve's session,
// which replays it. This browser keeps only what has not been sent, so the list follows the person
// to any browser or the Mac app, and signing out leaves none of it behind.
import type { ClientSessionState, SessionStreamEvent } from "eve/client";
import { NotAvailable } from "../ui.tsx";
import { isCode } from "./auth.ts";
import { hub } from "./hub.ts";
import type { Seat, Work } from "./this-mac.ts";

export type ChatSummary = {
  id: string;
  title: string;
  lastActive: string;
  /** Whom it is with; unset for one that waits here with no agent said, which is the main one's. */
  agent?: string;
};
export type SavedChat = {
  session?: ClientSessionState;
  events?: readonly SessionStreamEvent[];
  /** Whom it is with; unset for one the hub does not have. */
  agent?: string;
};

const listeners = new Set<() => void>();

/** Calls back whenever this browser changes the list; returns the way to stop listening. */
export function onChatsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const chatsChanged = () => {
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

/** Newest first: the hub's, and the new ones it has not heard of, whose first message waits in this tab. */
export async function listChats(person: string): Promise<ChatSummary[]> {
  const { conversations } = await hub<{ conversations: ChatSummary[] }>("GET", "conversations");
  const listed = new Set(conversations.map(({ id }) => id));
  const waiting = heldChats(person).filter(({ id }) => !listed.has(id));
  if (!waiting.length) return conversations;
  return [...waiting, ...conversations].sort(
    (a, b) => Date.parse(b.lastActive) - Date.parse(a.lastActive),
  );
}

export function newChatId(): string {
  return crypto.randomUUID();
}

/** Only a conversation in this person's own list; anything else starts empty. */
export async function loadChat(id: string): Promise<SavedChat> {
  try {
    const { conversation } = await hub<{
      conversation: { session: string | null; agent?: string };
    }>("GET", path(id));
    const { session, agent } = conversation;
    // From the start: eve replays the whole conversation.
    return { agent, ...(session && { session: { sessionId: session, streamIndex: 0 } }) };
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

/**
 * Before each message: creates the list entry or marks it active. The title stays the first line, and
 * `agent` the one it began with.
 */
export async function touchChat(id: string, firstLine: string, agent?: string): Promise<void> {
  await hub("PUT", path(id), { title: titleOf(firstLine), agent }).catch(unlisted(undefined));
  chatsChanged();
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
/** What the person wrote, as it goes to the agent. */
export type Message = { text: string; files: FilePart[] };
/** Who answers a message, and where that one works, as picked when Send was pressed. */
export type To = { seat: Seat; work: Work };
/** One sent while its agent was off, and when. One kept by an earlier version has no `To`. */
export type Held = Message & Partial<To> & { id: string; at: string; agent?: string };

/** The line a message gives its conversation's title. */
export const firstLineOf = ({ text, files }: Message) => text || files[0]?.filename || "Attachment";

// Held messages wait in this tab alone, so a reload keeps them and closing the tab leaves nothing.
// Each under whose it is: the next person to sign in in this tab is not who wrote it.
const HELD = "oryxa.held:";
const heldBy = (person: string) => `${HELD}${encodeURIComponent(person)}:`;

export function heldIn(person: string, id: string): Held[] {
  try {
    const held = JSON.parse(sessionStorage.getItem(heldBy(person) + id) ?? "[]");
    return Array.isArray(held) ? held : [];
  } catch {
    return [];
  }
}

export function keepHeld(person: string, id: string, held: readonly Held[]): void {
  const key = heldBy(person) + id;
  sessionStorage.removeItem(key);
  // ponytail: a tab keeps about 5 MB. Files past that are kept by name alone, so the person can be
  // told which to attach again; IndexedDB would hold them when someone needs that.
  const named = held.map((m) => ({ ...m, files: m.files.map((f) => ({ ...f, data: "" })) }));
  for (const what of [held, named]) {
    try {
      if (what.length) sessionStorage.setItem(key, JSON.stringify(what));
      break;
    } catch {}
  }
  chatsChanged();
}

/** This person's conversations in which something waits in this tab. */
const heldChats = (person: string): ChatSummary[] =>
  Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i) ?? "")
    .filter((key) => key.startsWith(heldBy(person)))
    .flatMap((key) => {
      const id = key.slice(heldBy(person).length);
      const held = heldIn(person, id);
      const last = held.at(-1);
      const [first] = held;
      if (!last) return [];
      const { agent } = first;
      return [
        { id, title: titleOf(firstLineOf(first)), lastActive: last.at, ...(agent && { agent }) },
      ];
    });

// The ids of the held messages that left this browser. A tab made as a copy of another holds the same
// ones, and a reload cannot tell whether the hub had the one that was on its way.
const GONE = "oryxa.gone";

const gone = (): string[] => {
  try {
    const ids = JSON.parse(localStorage.getItem(GONE) ?? "[]");
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
};

export const hasGone = ({ id }: Held) => gone().includes(id);

/** Called as it goes. */
export const markGone = ({ id }: Held) =>
  localStorage.setItem(GONE, JSON.stringify([...gone(), id].slice(-50)));

/**
 * Called on sign-out. Removes what waits to be sent, and the copy of the list and its conversations
 * that earlier versions of this app kept in the browser, for every person, so none outlives a
 * sign-out.
 */
export function forgetChats(): void {
  const all = [() => removeOld(OLD), () => removeOld(GONE), () => removeOld(HELD, sessionStorage)];
  // Each on its own: a browser that will not remove one must not stop the rest, or the sign-out.
  for (const forget of all)
    try {
      forget();
    } catch {}
}
