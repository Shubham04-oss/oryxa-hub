// Telling the person their agent needs them, or is done, through the browser's own notifications.
// What each person turned on is kept in this browser, and goes with them on sign-out.
import { authApi } from "./data/auth.ts";
import type { Frame } from "./data/frame.ts";
import { isQuiet, loadSettings } from "./data/settings.ts";

/** Anyone near the screen can read one, and the Mac keeps it: never a word of what it is about. */
export type Notification = {
  kind: "needs-yes" | "brief" | "finished";
  /** Whose agent it is about, by name, and what kind of thing it is. */
  title: string;
  /** Where a click goes: the chat it is about. */
  path: string;
  /** What it is about: the thing that waits, the chat a brief was made in, or the turn that ended. */
  id: string;
  /** Whose stamp is on it: the agent's id, or its name where the hub says no more. */
  agent?: string;
  /** The turn that ended was a reminder of theirs. */
  reminder?: true;
};
type Kind = Notification["kind"];

/** What to do with one, under its title. */
const BODY: Record<Kind, string> = {
  "needs-yes": "Open it to answer.",
  brief: "Open it to read.",
  finished: "Open it to see.",
};

/** What a picture is of: an agent that needs them or is done, and nobody's own drawing for the others. */
export type Pictured = { kind: "needs" | "done" | "brief" | "reminder"; agent?: string };
type Draw = (what: Pictured) => Promise<string | undefined>;
let draw: Draw | undefined;
/** Who draws them (notice-picture.tsx), while a page that knows the agents is there. */
export const drawWith = (next: Draw | undefined) => {
  draw = next;
};
/** A notification does not wait longer for its picture. */
const PICTURE_MS = 1000;
function pictureOf({ kind, agent, reminder }: Notification): Promise<string | undefined> {
  const what = { "needs-yes": "needs", brief: "brief", finished: "done" } as const;
  const late = new Promise<undefined>((done) => setTimeout(done, PICTURE_MS));
  const drawn = draw?.({ kind: reminder ? "reminder" : what[kind], agent }).catch(() => undefined);
  return Promise.race([drawn, drawn && late]);
}

const KEY = "oryxa.notifications";
/** What this browser has told of, whichever window did, and what this window has heard of. */
const TOLD = "oryxa.told";
const SEEN = "oryxa.seen";
/** More than one read of the frame lists, so none of those is forgotten and told of again. */
const KEPT = 300;
/** How long a window that is not in front leaves it to the one that is, which reads the frame at once. */
export const ELSEWHERE_MS = 5000;

/** What this person turned on here; nothing while the browser does not allow notifications. */
export function turnedOn(person: string): readonly Kind[] {
  if (globalThis.Notification?.permission !== "granted") return [];
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return kept?.person === person && Array.isArray(kept.kinds) ? kept.kinds : [];
  } catch {
    return [];
  }
}

/** False when the browser does not allow it. Asks the person the first time, so only a switch calls it. */
export async function turn(person: string, kind: Kind, on: boolean): Promise<boolean> {
  if (on && (await globalThis.Notification?.requestPermission()) !== "granted") return false;
  const others = turnedOn(person).filter((was) => was !== kind);
  localStorage.setItem(KEY, JSON.stringify({ person, kinds: on ? [...others, kind] : others }));
  return true;
}

const idsIn = (store: Storage, key: string, person: string): readonly string[] | undefined => {
  try {
    const kept = JSON.parse(store.getItem(key) ?? "null");
    return kept?.person === person && Array.isArray(kept.ids) ? kept.ids : undefined;
  } catch {
    return undefined;
  }
};
/** The newest last, so it is the oldest that go. */
const keepIds = (store: Storage, key: string, person: string, ids: readonly string[]) => {
  const before = (idsIn(store, key, person) ?? []).filter((id) => !ids.includes(id));
  store.setItem(key, JSON.stringify({ person, ids: [...before, ...ids].slice(-KEPT) }));
};

/**
 * Tells of what the frame has that this window did not know of, and says whether a brief is among it.
 * What was there when the window opened is on its badge and on Home: that is only noted. A reload
 * keeps what is noted, so what came meanwhile is told of, and nothing twice.
 */
export function tellNews(person: string, frame: Frame): boolean {
  const { waiting = [], unseen = [], brief, briefIn } = frame;
  const things: Notification[] = waiting.map(({ id, kind, agent, conversationId, askedIn }) => {
    // A job's question is on its card in the chat that asked, unless they have its own chat open.
    const isOpen = location.pathname === `/chat/${conversationId}`;
    const chat = isOpen ? conversationId : (askedIn ?? conversationId);
    return {
      kind: "needs-yes",
      title: `${agent} ${kind === "question" ? "has a question" : "needs your yes"}`,
      path: chat ? `/chat/${chat}` : "/inbox",
      ...{ id, agent },
    };
  });
  if (brief) {
    const path = `/chat/${briefIn ?? brief}`;
    things.push({ kind: "brief", title: "Your brief is here", path, id: brief });
  }
  for (const { conversationId, agent, name, turn, failed, long, reminder } of unseen) {
    if (failed || !long) continue;
    const title = reminder ? "You have a reminder" : `${name} is done`;
    const path = `/chat/${conversationId}`;
    // The id that the chat's own page gives it (pages/chat.tsx).
    const id = `${conversationId} ${turn}`;
    things.push({ kind: "finished", title, path, id, agent, ...(reminder && { reminder }) });
  }
  const seen = idsIn(sessionStorage, SEEN, person);
  const ids = things.map(({ id }) => id);
  keepIds(sessionStorage, SEEN, person, ids);
  const news = seen ? things.filter(({ id }) => !seen.includes(id)) : [];
  news.forEach(notify);
  return news.some(({ kind }) => kind === "brief");
}

export const isLooking = () => document.visibilityState === "visible" && document.hasFocus();

/** Shows it if the person wants it now: turned on, not in their quiet hours, and not already seen. */
export function notify(notification: Notification): void {
  // Without an answer from the hub nobody knows whose hours these are, so it stays silent.
  void show(notification).catch(() => {});
}

async function show(notification: Notification) {
  const { kind, title, path, id } = notification;
  // Before asking the hub anything: most people have nothing turned on.
  if (globalThis.Notification?.permission !== "granted") return;
  // They may be looking at that very chat in another window, which then notes it as told.
  if (!isLooking()) await new Promise((done) => setTimeout(done, ELSEWHERE_MS));
  // The profile first: it renews the session when that is due, once for everyone who asks (hub.ts).
  const { profile } = await loadSettings();
  const person = await authApi.me();
  if (!person || !turnedOn(person.id).includes(kind) || isQuiet(profile)) return;
  if (idsIn(localStorage, TOLD, person.id)?.includes(id)) return;
  keepIds(localStorage, TOLD, person.id, [id]);
  if (isLooking() && (kind === "finished" || location.pathname === path)) return;
  // ponytail: Chrome on Android shows only a service worker's notifications, so it throws here and
  // stays silent. Add a worker when someone needs them there.
  // Tagged, so of two windows that tell at the same moment the second takes the place of the first.
  const icon = await pictureOf(notification);
  const shown = new globalThis.Notification(title, {
    ...{ tag: id, body: BODY[kind] },
    ...(icon && { icon }),
  });
  shown.onclick = () => {
    window.focus();
    // main.tsx opens it through the router, as it does for the Mac app's menu.
    dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: path }));
  };
}

/** Called on sign-out, which nothing here may stop. */
export function forgetNotifications(): void {
  try {
    for (const key of [KEY, TOLD]) localStorage.removeItem(key);
    sessionStorage.removeItem(SEEN);
  } catch {}
}
