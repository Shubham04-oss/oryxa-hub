// The person's list of conversations, kept by the hub, and what each needs to reopen: eve's session,
// which replays it. This browser keeps only what has not been sent, so the list follows the person
// to any browser or the Mac app, and signing out leaves none of it behind.
import type { ClientSessionState, SessionStreamEvent } from "eve/client";
import { NotAvailable } from "../ui.tsx";
import { HubError, hubFetch, isCode } from "./auth.ts";
import { frameChanged } from "./frame.ts";
import { hub, signedIn } from "./hub.ts";
import type { OwnJob } from "./jobs.ts";
import type { To } from "./this-mac.ts";

/** What was said last in a chat: the first line of that message. */
export type NewestLine = { who: "you" | "agent"; text: string };
/** The same in one line, which says so where it was the person. */
export const sayingWho = ({ who, text }: NewestLine) => (who === "you" ? `You: ${text}` : text);

export type ChatSummary = {
  id: string;
  title: string;
  lastActive: string;
  /** Whom it is with; unset for one that waits here with no agent said, which is the main one's. */
  agent?: string;
  /** The one that is always there. An older hub has none. */
  main?: true;
  /** None in the main one, or where nothing was said. An older hub does not say. */
  line?: NewestLine;
};
export type SavedChat = {
  session?: ClientSessionState;
  events?: readonly SessionStreamEvent[];
  /** Whom it is with; unset for one the hub does not have. */
  agent?: string;
  /** The one that is always there. */
  main?: true;
  /**
   * eve's sessions before this one, oldest first. Only where the chat goes on in a new one when eve takes nothing
   * more in it: the main chat, and one in which their agent works for a shared chat.
   */
  earlier?: readonly string[];
  /** What it is called, as the list has not all of them; the main one is called nothing. */
  title?: string;
  /** Of a job's own chat, which is on no list: the chat that asked for it. */
  askedIn?: string;
  /** That job. */
  job?: OwnJob;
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

/** The chats of one person as far as they are read. */
export type ChatList = {
  person: string;
  /** Newest first: the hub's, and the new ones it has not heard of, whose first message waits in this tab. */
  chats: readonly ChatSummary[];
  /** The hub's alone. */
  read: readonly ChatSummary[];
  /** Where the older ones go on; unset when these are all. */
  next?: string;
  /** Some older ones are read, so what falls off the hub's newest page stays. */
  isLong?: boolean;
};
export type ChatPage = { conversations: readonly ChatSummary[]; next?: string };

/** Reads older chats until there is one that `counts`. */
export type ReadOlder = (counts: (chat: ChatSummary) => boolean) => Promise<void>;

/** The hub's newest, or those that come after `before`. */
export async function listChats(before?: string): Promise<ChatPage> {
  const after = before ? `?before=${encodeURIComponent(before)}` : "";
  const page = await hub<ChatPage>("GET", `conversations${after}`);
  // It goes on for good, so its first line says nothing of it.
  const named = (chat: ChatSummary) => (chat.main ? { ...chat, title: "Main chat" } : chat);
  return { ...page, conversations: page.conversations.map(named) };
}

const activeAt = ({ lastActive }: ChatSummary) => Date.parse(lastActive);
// Two of the same moment stay as they came, which is the hub's order.
const newestFirst = (chats: readonly ChatSummary[]) =>
  [...chats].sort((a, b) => activeAt(b) - activeAt(a));

/** `list` with a page more: the newest ones again, or some `older` ones. */
export function withPage(
  person: string,
  list: ChatList | undefined,
  page: ChatPage,
  older = false,
): ChatList {
  // Another person's is never carried over.
  const now = list?.person === person ? list : undefined;
  const isLong = older || !!now?.isLong;
  const had = isLong ? (now?.read ?? []) : [];
  // One that was written in since is in both: the newest page has it as it is now.
  const [first, then] = older ? [had, page.conversations] : [page.conversations, had];
  const ids = new Set(first.map(({ id }) => id));
  const read = newestFirst([...first, ...then.filter(({ id }) => !ids.has(id))]);
  const next = older || !isLong ? page.next : now?.next;
  const listed = new Set(read.map(({ id }) => id));
  const waiting = heldChats(person).filter(({ id }) => !listed.has(id));
  const chats = waiting.length ? newestFirst([...waiting, ...read]) : read;
  return { person, chats, read, next, isLong };
}

/**
 * What goes with each request about a chat: which one it is, and the blocks that this page draws
 * (src/markdown.tsx, src/parts/ticket.tsx). The hub tells an agent of no others, as an older page shows what is in
 * them as it is written (agent/lib/about.ts).
 */
export const chatHeaders = (id?: string | null): Record<string, string> => ({
  ...(id && { "x-oryxa-chat": id }),
  "x-oryxa-draws": "mail, ticket",
});

export function newChatId(): string {
  return crypto.randomUUID();
}

/** The new chats of this page that nothing was said in: the hub knows nothing of them, so it is not asked. */
const unsaid = new Set<string>();
/** The id of one, which opens at once. */
export function beginChat(): string {
  const id = newChatId();
  unsaid.add(id);
  return id;
}

type OneChat = {
  id: string;
  title: string;
  askedIn?: string;
  job?: OwnJob;
  session: string | null;
  agent?: string;
  main?: true;
  earlier?: readonly string[];
  /** The same of one that works for a shared chat: an older page takes any with `earlier` for the main one. */
  past?: readonly string[];
};

const savedOf = ({
  session,
  agent,
  main,
  past,
  earlier = main ? [] : past,
  title,
  askedIn,
  job,
}: OneChat): SavedChat => ({
  agent,
  ...(!main && title && { title }),
  ...(askedIn && { askedIn, job }),
  // From the start: eve replays the whole conversation.
  ...(session && { session: { sessionId: session, streamIndex: 0 } }),
  ...(main && { main }),
  ...(earlier && { earlier }),
});

/**
 * The main chat, which the hub begins if there is none yet. `over` is its session when eve takes nothing
 * more in that: then it is in the next one. Undefined where there is none, as with an older hub.
 */
export async function mainChat(over?: string): Promise<(SavedChat & { id: string }) | undefined> {
  try {
    const { conversation } = await hub<{ conversation: OneChat }>("POST", "main", { over });
    // It may have begun just now, so the list that was read may not have it.
    chatsChanged();
    return { ...savedOf(conversation), id: conversation.id };
  } catch (error) {
    // Someone who was removed is told so by the chat that opens instead.
    const has = !(error instanceof HubError && error.status === 404);
    if (has && !isCode(error, "person_removed")) return unlisted(undefined)(error);
  }
}

const TABS = "oryxa.tabs:";
/** A chat that is open as a tab: only which one, never what it is called. */
export type OpenTab = { id: string; shared?: true };
const isTab = (one: unknown): one is OpenTab =>
  typeof (one as OpenTab | null)?.id === "string" && (one as OpenTab).id !== "";

/** Those that this person had open here, but for the main chat, which always is. */
export function keptTabs(person: string): OpenTab[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(TABS + person) ?? "[]");
    return Array.isArray(kept) ? kept.filter(isTab) : [];
  } catch {
    return [];
  }
}
export function keepTabs(person: string, tabs: readonly OpenTab[]): void {
  try {
    localStorage.setItem(TABS + person, JSON.stringify(tabs));
  } catch {
    // a browser that keeps nothing
  }
}

/**
 * What the row of tabs was like, so that the next start has it as it stays before the hub has answered:
 * which is the main chat, and how wide its name and what stands at the row's end are.
 */
type Row = { main?: string; wide: number; end: number };
export function keptRow(person: string): Row {
  try {
    const { main, wide, end } = JSON.parse(localStorage.getItem(`${TABS}row:${person}`) ?? "{}");
    return {
      main: typeof main === "string" ? main : undefined,
      wide: Number(wide) || 0,
      end: Number(end) || 0,
    };
  } catch {
    return { wide: 0, end: 0 };
  }
}
export function keepRow(person: string, change: Partial<Row>): void {
  try {
    const row = { ...keptRow(person), ...change };
    localStorage.setItem(`${TABS}row:${person}`, JSON.stringify(row));
  } catch {
    // a browser that keeps nothing
  }
}

/** Only a conversation in this person's own list; anything else starts empty. */
export async function loadChat(id: string): Promise<SavedChat> {
  if (unsaid.has(id)) return {};
  try {
    const { conversation } = await hub<{ conversation: OneChat }>("GET", path(id));
    return savedOf(conversation);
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
  firstLine.split("\n")[0].replace(SPACING, " ").trim().slice(0, 80).trim() || "New chat";

/**
 * Before each message: creates the list entry or marks it active. The title stays the first line, and
 * `agent` the one it began with.
 */
export async function touchChat(id: string, firstLine: string, agent?: string): Promise<void> {
  unsaid.delete(id);
  await hub("PUT", path(id), { title: titleOf(firstLine), agent }).catch(unlisted(undefined));
  chatsChanged();
}

/** Stops what its agent does there now, as Stop in the chat itself does. */
export async function stopChat(id: string): Promise<void> {
  const { session } = await loadChat(id);
  if (!session) return;
  const path = `/eve/v1/session/${encodeURIComponent(session.sessionId)}/cancel`;
  await signedIn(() => hubFetch("POST", path, {}));
  frameChanged();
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
        // One that the hub will not take must not keep the rest from coming over.
        await hub("PATCH", path(chat.id), { session }).catch((error) => {
          if (!(error instanceof HubError && error.status === 409)) throw error;
        });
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
export type Message = { text: string; files: readonly FilePart[] };
/** One sent while its agent was off, and when. One kept by an earlier version has no `To`. */
export type Held = Message & Partial<To> & { id: string; at: string; agent?: string };

/** The line a message gives its conversation's title. */
export const firstLineOf = ({ text, files }: Message) => text || files[0]?.filename || "Attachment";

/** Sent as the person left, so nobody knows whether the hub has it: how many like it there were, and when. */
type Unsure = {
  message: Message & { id?: string };
  seen: number;
  left: number;
  /** The hub did not take it, as the conversation had begun: it is there already, or not sent. */
  refused?: boolean;
};
/** One from the press of Send until the agent has heard it. */
export type Out = {
  /** Its own id where it waited in this tab. */
  key: string;
  message: Message & { id?: string };
  /** How many like it there were before. */
  seen: number;
  to: To;
  /** The page that gave it to eve, which shows it there and nowhere else. */
  by?: object;
  /** As eve took it, once it has. */
  deliveryId?: string;
};
/** What is in a conversation's box; `lost` names the files that have to be attached again. */
export type InBox = {
  draft: string;
  files: readonly FilePart[];
  lost: readonly string[];
  unsure: readonly Unsure[];
  out: readonly Out[];
  /** What is in it was put back though the hub may have it, and nothing here can tell. */
  maybeSent: boolean;
};
/** One for a shared chat that the hub has not been seen to have yet: it takes each once, by its `key`. */
export type Going = {
  key: string;
  text: string;
  /** Whose agent it asks. */
  asks?: string;
};
/** The box of one conversation, which outlives the page it is drawn on. */
export type Box = {
  now(): InBox;
  put(change: (now: InBox) => Partial<InBox>): void;
  /** Calls back whenever it changes; returns the way to stop listening. */
  listen(listener: () => void): () => void;
  /** The held messages, and the turns the hub dropped, that were put in it, so none is put there twice. */
  given: Set<string>;
  /** The turns that were stopped from this browser: what the hub drops behind them comes back to it. */
  stopped: Set<string>;
  /** eve's session, as soon as this browser knows it. */
  session?: string;
  /** Over once the last message sent is on its way: the next one goes after it. */
  line?: Promise<unknown>;
  /** Written elsewhere (`giveTo`), and not taken by the chat's page yet. */
  said?: Message[];
  /** What is on its way to a shared chat (`putGoing`). */
  going?: readonly Going[];
  /** The last one that did not go to a shared chat, whose words are in the box again, why, and whose agent it asks. */
  unsent?: { key: string; text: string; why: string; asks?: string };
  /** Whose agent the words for a shared chat are for; unset, they are for everyone. */
  to?: string;
  /** The answer of the person's own agent that the words in it were made of, and whether they typed there. */
  answer?: { conversation: string; turn: string; text: string; isTouched?: boolean };
  /** The last message of a shared chat that "Let it answer" was pressed for, in the private one's box. */
  letUpTo?: number;
};

// ponytail: in this page's memory, where a file of any size fits, so a reload empties them. What was
// sent is kept through one, below, until the hub has it.
const boxes = new Map<string, Box>();
// Under whose it is, as the held messages are. Those that have not begun share one, under no id: they
// are on no list, so the next new one is the only way back to what was typed.
const boxKey = (person: string, id = "") => `${encodeURIComponent(person)}:${id}`;

export function boxOf(person: string, id: string, isNew: boolean): Box {
  const own = boxKey(person, id);
  const before = boxes.has(own) || ending.has(SENT + own) ? [] : readKept<OnWay>(SENT + own);
  const going = before.flatMap(({ key, text, asks }) => (key ? [{ key, text, asks }] : []));
  const key = isNew && !before.length ? boxKey(person) : own;
  const kept = boxes.get(own) ?? boxes.get(key);
  if (kept) return kept;
  // A reload dropped the requests of these, so they are as those of a page that was left just now.
  const unsure = before.flatMap(({ seen, ...message }) =>
    seen === undefined ? [] : [{ message, seen, left: Date.now() }],
  );
  const said = before.flatMap(({ seen, ...message }) =>
    seen === undefined && !message.key ? [message] : [],
  );
  let now: InBox = { draft: "", files: [], lost: [], unsure, out: [], maybeSent: false };
  const listening = new Set<() => void>();
  const box: Box = {
    now: () => now,
    put(change) {
      const was = now;
      now = { ...now, ...change(now) };
      // Not for every letter that is typed.
      if (was.out !== now.out || was.unsure !== now.unsure) keepOnWay(box);
      for (const listener of listening) listener();
    },
    listen(listener) {
      listening.add(listener);
      return () => listening.delete(listener);
    },
    given: new Set(unsure.flatMap(({ message: { id } }) => id ?? [])),
    stopped: new Set(),
    ...(said.length && { said }),
    ...(going.length && { going }),
  };
  boxes.set(key, box);
  return box;
}

/** Whether it is still this person's: signing out takes it away. */
export const isKept = (person: string, id: string, box: Box) =>
  boxes.get(boxKey(person, id)) === box;

/** The session of a conversation that began in this browser, which the hub may not have noted yet. */
export const sessionIn = (person: string, id: string) => boxes.get(boxKey(person, id))?.session;

/** The conversation begins, so its box is its own and the next new one gets another. */
export function beginBox(person: string, id: string, box: Box): void {
  if (boxes.get(boxKey(person)) === box) boxes.delete(boxKey(person));
  boxes.set(boxKey(person, id), box);
}

/** The main chat goes on in another of eve's sessions, whose turns are numbered from the start again. */
export function moveBox(box: Box, session: string): void {
  box.session = session;
  box.stopped.clear();
  for (const id of box.given) if (!UUID.test(id)) box.given.delete(id);
}

/** It did not begin after all. Gives the box that new ones share, with what this one has in it. */
export function unbeginBox(person: string, id: string, box: Box): Box {
  // Signing out took it away.
  if (boxes.get(boxKey(person, id)) !== box) return box;
  boxes.delete(boxKey(person, id));
  keepSent(SENT + boxKey(person, id), []);
  const next = boxes.get(boxKey(person));
  if (!next) {
    boxes.set(boxKey(person), box);
    return box;
  }
  // New chat was pressed since, and nothing leads back to this one.
  const { draft, files, lost } = box.now();
  putBack(next, [{ text: draft, files }]);
  next.put((now) => ({ lost: [...lost, ...now.lost] }));
  return next;
}

const wordsIn = (messages: readonly Message[]) =>
  messages
    .map((m) => m.text)
    .filter(Boolean)
    .join("\n\n");

/** Several messages as one. */
export const joined = (messages: readonly Message[]): Message => ({
  text: wordsIn(messages),
  files: messages.flatMap((m) => m.files),
});

/** Whether one message has all that another says. */
export const isIn = ({ text, files }: Message, all: Message) =>
  (!text || `\n\n${all.text}\n\n`.includes(`\n\n${text}\n\n`)) &&
  files.every((f) => all.files.some((had) => had.filename === f.filename));

/** Puts messages back in the box, before what is there. A file without its data is only named. */
export function putBack(box: Box, messages: readonly (Message & { id?: string })[]): void {
  const back = messages.filter(({ id }) => !id || !box.given.has(id));
  if (!back.length) return;
  for (const { id } of back) if (id) box.given.add(id);
  const files = back.flatMap((m) => m.files);
  box.put((now) => ({
    draft: [wordsIn(back), now.draft].filter(Boolean).join("\n\n"),
    files: [...files.filter((f) => f.data), ...now.files],
    lost: [...now.lost, ...files.filter((f) => !f.data).map((f) => f.filename)],
  }));
}

/** `putBack`, but for what the person has there from an earlier time. */
export function putBackOnce(box: Box, { text, files }: Message): void {
  const now = box.now();
  const has = `\n\n${now.draft}\n\n`.includes(`\n\n${text}\n\n`);
  const names = new Set([...now.files.map((f) => f.filename), ...now.lost]);
  putBack(box, [{ text: has ? "" : text, files: files.filter((f) => !names.has(f.filename)) }]);
}

// Held messages wait in this tab alone, so a reload keeps them and closing the tab leaves nothing.
// Each under whose it is: the next person to sign in in this tab is not who wrote it.
const HELD = "oryxa.held:";
const heldBy = (person: string) => `${HELD}${encodeURIComponent(person)}:`;
/** What is on its way, by its box: a reload drops the request, and nothing else here knows of it. */
const SENT = "oryxa.sent:";
/** `seen` as in `Out`; unset for one that its chat has not taken to send yet, and for a shared chat's. */
type OnWay = Message & Partial<Going> & { id?: string; seen?: number; refused?: boolean };

function readKept<Kept extends Message>(key: string): Kept[] {
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept : [];
  } catch {
    return [];
  }
}

function keepMessages(key: string, all: readonly Message[]): void {
  // ponytail: a tab keeps about 5 MB. Files past that are kept by name alone, so the person can be
  // told which to attach again; IndexedDB would hold them when someone needs that.
  const named = all.map((m) => ({ ...m, files: m.files.map((f) => ({ ...f, data: "" })) }));
  for (const what of [all, named]) {
    // Also where a browser keeps nothing: the message goes all the same.
    try {
      sessionStorage.removeItem(key);
      if (what.length) sessionStorage.setItem(key, JSON.stringify(what));
      break;
    } catch {}
  }
}

/** Those that are soon to be kept with less, or not at all. */
const ending = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Keeps that under `key`, and one less only a moment later: as a page goes its requests fail before it hears that
 * it does, which is no word of the hub's. Whatever it still takes away then is for the next one.
 */
function keepSent(key: string, all: readonly OnWay[]): void {
  clearTimeout(ending.get(key));
  const put = () => {
    ending.delete(key);
    keepMessages(key, all);
  };
  if (all.length < readKept(key).length) ending.set(key, setTimeout(put, 1000));
  else put();
}

/** Keeps what of a box is sent and not known to be at the hub, through a reload of this tab. */
function keepOnWay(box: Box): void {
  const key = [...boxes].find(([, one]) => one === box)?.[0];
  if (key === undefined) return;
  const { out, unsure } = box.now();
  keepSent(SENT + key, [
    ...unsure.map(({ message, seen, refused }): OnWay => ({ ...message, seen, refused })),
    ...out.flatMap(({ message, seen, deliveryId }) => (deliveryId ? [] : [{ ...message, seen }])),
    ...(box.said ?? []),
    ...(box.going ?? []).map((one) => ({ ...one, files: [] })),
  ]);
}

/** Changes what is on its way to a shared chat. */
export function putGoing(box: Box, change: (now: readonly Going[]) => readonly Going[]): void {
  box.going = change(box.going ?? []);
  keepOnWay(box);
  // Whoever draws it does so anew.
  box.put(() => ({}));
}

export const heldIn = (person: string, id: string) => readKept<Held>(heldBy(person) + id);

export function keepHeld(person: string, id: string, held: readonly Held[]): void {
  keepMessages(heldBy(person) + id, held);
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

/** Only the person can say whether to send it: the hub may have it, or a file of it was too big to keep. */
export const isTheirs = (one: Held) => hasGone(one) || one.files.some((file) => !file.data);

const gifts = new EventTarget();
/** A message for a chat that was written elsewhere in the app: it goes as that opens, or at once where it is open. */
export function giveTo(person: string, id: string, message: Message): void {
  const box = boxOf(person, id, false);
  box.said = [...(box.said ?? []), message];
  keepOnWay(box);
  gifts.dispatchEvent(new Event(id));
}
/** What `giveTo` left in it, for its chat to send now. */
export function takeSaid(box: Box): readonly Message[] {
  const { said = [] } = box;
  box.said = undefined;
  if (said.length) keepOnWay(box);
  return said;
}
/** Calls back when this chat was given one; returns the way to stop listening. */
export function onGiven(id: string, hear: () => void): () => void {
  gifts.addEventListener(id, hear);
  return () => gifts.removeEventListener(id, hear);
}

/** Called as it goes. */
export const markGone = ({ id }: Held) =>
  localStorage.setItem(GONE, JSON.stringify([...gone(), id].slice(-50)));

/**
 * Called on sign-out. Removes what is typed and what waits to be sent, and the copy of the list and its conversations
 * that earlier versions of this app kept in the browser, for every person, so none outlives a
 * sign-out.
 */
export function forgetChats(): void {
  // A page still open keeps only its own hold of one, which nothing finds again.
  boxes.clear();
  for (const one of ending.values()) clearTimeout(one);
  ending.clear();
  const all = [
    ...[OLD, GONE, TABS].map((prefix) => () => removeOld(prefix)),
    ...[HELD, SENT].map((prefix) => () => removeOld(prefix, sessionStorage)),
  ];
  // Each on its own: a browser that will not remove one must not stop the rest, or the sign-out.
  for (const forget of all)
    try {
      forget();
    } catch {}
}
