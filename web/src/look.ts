// Light, dark, or as the Mac is: what the person picked, kept in this browser for them, and shown as
// <html data-look>, which tokens.css reads. An older Mac app can only make its window dark, so there it
// is always dark and there is nothing to pick. index.html does the same before anything is drawn.
import { useCallback, useSyncExternalStore } from "react";
import type { Appearance } from "./data/this-mac.ts";

const KEY = "oryxa.look";
export const LOOKS: readonly Appearance[] = ["light", "dark", "mac"];

type Kept = { person?: string; look: Appearance };
const nobody: Kept = { look: "mac" };

function read(): Kept {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return LOOKS.includes(kept?.look) ? kept : nobody;
  } catch {
    return nobody;
  }
}

let now = nobody;
const listeners = new Set<() => void>();
const macIsLight = () => matchMedia("(prefers-color-scheme: light)");

/** Whether this Mac app can follow a pick. */
export const canPickLook = () => window.thisMac?.setLook !== undefined;

/** What is on the screen, whichever way it was picked. */
export const shownLook = (): "light" | "dark" => {
  if (!canPickLook()) return "dark";
  if (now.look !== "mac") return now.look;
  return macIsLight().matches ? "light" : "dark";
};

/** The whole window in one frame: what eases its colours would stand there in the other look's until it is over. */
function turn(to: "light" | "dark") {
  const root = document.documentElement;
  if (root.dataset.look === to) return;
  root.toggleAttribute("data-turns", true);
  root.dataset.look = to;
  // Worked out here, so that it has happened before anything may ease again.
  void document.body?.offsetHeight;
  root.toggleAttribute("data-turns", false);
}

function show(next: Kept) {
  const other = next.look !== now.look;
  now = next;
  turn(shownLook());
  // The window's own frost, menus and pop-ups. Without an answer the page is still right.
  if (other) window.thisMac?.setLook?.(now.look).catch(() => undefined);
  for (const tell of listeners) tell();
}

/** Once, as the page starts: shows what was kept, and goes with the Mac and with the other windows. */
export function followLook(): () => void {
  const mac = macIsLight();
  const again = () => show(now);
  // `key` is null when everything was forgotten.
  const elsewhere = ({ key }: StorageEvent) => (key === KEY || key === null) && show(read());
  now = read();
  show(now);
  window.thisMac?.setLook?.(now.look).catch(() => undefined);
  mac.addEventListener("change", again);
  addEventListener("storage", elsewhere);
  return () => {
    mac.removeEventListener("change", again);
    removeEventListener("storage", elsewhere);
  };
}

/** A browser that keeps nothing forgets it with the page: it still counts until then. */
export function pickLook(person: string, look: Appearance): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ person, look }));
  } catch {}
  show({ person, look });
}

/** Someone signed in: what another person picked here is not theirs. */
export function lookOf(person: string): void {
  if (now.person !== undefined && now.person !== person) forgetLook();
}

/** Called on sign-out, which nothing here may stop. */
export function forgetLook(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {}
  show(nobody);
}

const listen = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
const picked = () => now.look;

/** For Settings: what they picked, and the way to pick, which is missing where there is no choice. */
export function useLook(person: string) {
  const look = useSyncExternalStore(listen, picked, picked);
  const pick = useCallback((next: Appearance) => pickLook(person, next), [person]);
  return { look, pick: canPickLook() ? pick : undefined };
}
