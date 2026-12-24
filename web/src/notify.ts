// Telling the person their agent needs them, or is done, through the browser's own notifications.
// What each person turned on is kept in this browser, and goes with them on sign-out.
import { authApi } from "./data/auth.ts";
import { isQuiet, loadSettings } from "./data/settings.ts";

export type Notification = {
  kind: "needs-yes" | "finished";
  title: string;
  body: string;
  chatId: string;
  /** What it is about: the question that waits, or the turn that ended. */
  id: string;
};
type Kind = Notification["kind"];

const KEY = "oryxa.notifications";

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

/** Shows it if the person wants it now: turned on, not in their quiet hours, and not already seen. */
export function notify(notification: Notification): void {
  const looking = document.visibilityState === "visible" && document.hasFocus();
  if (notification.kind === "finished" && looking) return;
  // Without an answer from the hub nobody knows whose hours these are, so it stays silent.
  void show(notification).catch(() => {});
}

async function show({ kind, title, body, chatId, id }: Notification) {
  // Before asking the hub anything: most people have nothing turned on.
  if (globalThis.Notification?.permission !== "granted") return;
  // The profile first: it renews the session when that is due, once for everyone who asks (hub.ts).
  const { profile } = await loadSettings();
  const person = await authApi.me();
  if (!person || !turnedOn(person.id).includes(kind) || isQuiet(profile)) return;
  // ponytail: Chrome on Android shows only a service worker's notifications, so it throws here and
  // stays silent. Add a worker when someone needs them there.
  // Tagged, so two tabs with the same chat open show one: the second takes the place of the first.
  const shown = new globalThis.Notification(title, { body, tag: id });
  shown.onclick = () => {
    window.focus();
    // main.tsx opens it through the router, as it does for the Mac app's menu.
    dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: `/chat/${chatId}` }));
  };
}

/** Called on sign-out, which nothing here may stop. */
export function forgetNotifications(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
