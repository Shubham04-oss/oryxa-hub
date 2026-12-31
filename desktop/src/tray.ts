// The menu bar's item and the shortcut that works from any app. Free of Electron at run time, so both
// are tested without it; main.ts puts them on the Mac.
import type { MenuItemConstructorOptions } from "electron";
import type { LinkState } from "./local/link.ts";

/** How the app is doing, in the words of the menu bar's item. */
export const statusOf: Record<LinkState, string> = {
  ready: "Oryxa Hub — Ready",
  working: "Oryxa Hub — Working",
  waiting: "Oryxa Hub — Needs your answer",
  connecting: "Oryxa Hub — Reconnecting",
  signed_out: "Oryxa Hub — Signed out",
};

export type TrayActions = Record<"open" | "newChat" | "workspace" | "settings", () => void>;

export const trayMenu = (state: LinkState, act: TrayActions): MenuItemConstructorOptions[] => [
  { label: statusOf[state], enabled: false },
  { type: "separator" },
  { label: "Open Oryxa Hub", click: act.open },
  { label: "New chat", click: act.newChat },
  { label: "Open workspace", click: act.workspace },
  { label: "Settings", click: act.settings },
  { type: "separator" },
  { label: "Quit Oryxa Hub", role: "quit" },
];

/** What a notification says. Anyone near the screen can read one, so never what the chat is about. */
export const noticeOf = {
  done: "Your agent finished.",
  question: "Your agent needs your answer.",
  attention: "Your agent needs your answer.",
  reminder: "You have a reminder.",
} as const;

/**
 * Whether the app itself tells them. While its window is open, what happens in the chat is the web
 * app's to tell, by the person's own switches and quiet hours. It knows nothing of the app's own sheet.
 */
export const tells = (
  kind: keyof typeof noticeOf,
  window: { open: boolean; focused: boolean },
): boolean => (kind === "attention" ? !window.focused : !window.open);

/**
 * The shortcuts the person can pick from, as Electron names them and as a Mac shows them. None is one
 * that macOS or Raycast has by default: ⌘Space and ⌥⌘Space are Spotlight's, ⌥Space is Raycast's, and
 * ⌃Space and ⌃⌥Space change the keyboard's language.
 */
export const shortcuts = {
  "Alt+Shift+Space": "⌥⇧Space",
  "Control+Shift+Space": "⌃⇧Space",
  "CommandOrControl+Shift+O": "⇧⌘O",
  Off: "Off",
} as const;
export type Shortcut = keyof typeof shortcuts;
export const defaultShortcut: Shortcut = "Alt+Shift+Space";

export const isShortcut = (value: unknown): value is Shortcut =>
  typeof value === "string" && Object.hasOwn(shortcuts, value);

/** Electron's `globalShortcut`, which tests stand in for. */
type Keys = {
  register: (keys: string, act: () => void) => boolean;
  unregisterAll: () => void;
  isRegistered: (keys: string) => boolean;
};

/** Puts one shortcut in place of the last. One that another app holds does nothing here. */
export function listen(keys: Keys, shortcut: Shortcut, act: () => void) {
  keys.unregisterAll();
  if (shortcut !== "Off") keys.register(shortcut, act);
}

/** The shortcut for Settings → This Mac. `taken` is that another app holds it, so it does nothing. */
export const shortcutNow = (keys: Pick<Keys, "isRegistered">, value: Shortcut) => ({
  value,
  taken: value !== "Off" && !keys.isRegistered(value),
  choices: Object.entries(shortcuts).map(([value, name]) => ({ value, name })),
});
export type ShortcutNow = ReturnType<typeof shortcutNow>;

/**
 * Runs in the web app's page: puts the cursor in the message box of a new chat, and opens one unless
 * an empty one is there. In a window just `opened`, that is what the page is about to show.
 * ponytail: it finds the box by the web app's own markup, which tray.test.ts holds to its source.
 */
export const newChatScript = (origin: string, opened: boolean) => `(() => {
  if (location.origin !== ${JSON.stringify(origin)}) throw new Error("not the web app");
  const box = () => location.pathname.startsWith("/chat/") &&
    document.querySelector(".chat[data-new] .composer textarea:enabled");
  if (!${opened} && !box()) dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: "/" }));
  let tries = 0;
  const focus = () => {
    if (box()) box().focus();
    else if (tries++ < 100) setTimeout(focus, 50);
  };
  focus();
})()`;
