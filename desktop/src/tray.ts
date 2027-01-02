// The menu bar's item and the shortcut that works from any app. Free of Electron at run time, so both
// are tested without it; main.ts puts them on the Mac.
import type { MenuItemConstructorOptions } from "electron";
import { ATLAS } from "../../agent/lib/about.ts";
import type { LinkState } from "./local/link.ts";

/**
 * The picture of each state, by the name of its file (build/icon.mjs). macOS colours them itself, so what
 * waits for an answer has its dot in the menu bar's own colour, and not in coral.
 */
export const pictureOf: Record<LinkState, string> = {
  ready: "Ready",
  working: "Working",
  waiting: "Waiting",
  connecting: "Connecting",
  signed_out: "SignedOut",
};
/** The arc of the working one turns once in 2.4 seconds, as drawn, in so many pictures. */
export const TURNS = 12;
export const TURN_MS = 2_400 / TURNS;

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
  { label: "Main chat", click: act.newChat },
  { label: "Open workspace", click: act.workspace },
  { label: "Settings", click: act.settings },
  { type: "separator" },
  { label: "Quit Oryxa Hub", role: "quit" },
];

export type NoticeKind = "done" | "question" | "attention" | "reminder";

/**
 * What a notification says, in the web app's own words for the same (web/src/notify.ts). Anyone near the
 * screen can read one, so it says who, and never what about.
 */
export function noticeOf(kind: NoticeKind, name = ATLAS): { title: string; body: string } {
  const who = name.slice(0, 60);
  if (kind === "done") return { title: `${who} is done`, body: "Open it to see." };
  if (kind === "reminder") return { title: "You have a reminder", body: "Open it to see." };
  const title = `${who} ${kind === "question" ? "has a question" : "needs your yes"}`;
  return { title, body: "Open it to answer." };
}

/**
 * Runs in the web app's page, which draws the picture of a notification, such as the agent's stamp: a PNG
 * as a data URL. A page that doesn't know the event says nothing, and the notification goes without one.
 */
export const pictureScript = (kind: NoticeKind, agent?: string | null) => `new Promise((done) => {
  dispatchEvent(new CustomEvent("oryxa-hub:notice-picture", {
    detail: { kind: ${JSON.stringify(kind)}, agent: ${JSON.stringify(agent ?? null)}, done },
  }));
  setTimeout(done, 1000);
})`;

/** That picture, if it is one: the page is from the network. */
export const isPicture = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length < 500_000 &&
  /^data:image\/png;base64,[\w+/=]+$/.test(value);

/**
 * Whether the app itself tells them. While its window is open, what happens in the chat is the web
 * app's to tell, by the person's own switches and quiet hours. It knows nothing of the app's own sheet.
 */
export const tells = (kind: NoticeKind, window: { open: boolean; focused: boolean }): boolean =>
  kind === "attention" ? !window.focused : !window.open;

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
 * Runs in the web app's page: has it open a new chat, with the cursor in its box, once it says that it hears
 * of that (useTabKeys in web/src/tabs.tsx). One from before that has a new chat at "/": it is opened unless an
 * empty one is there, or the window was just `opened`, as that is then what the page is about to show.
 * ponytail: there it finds the box by the web app's own markup, which tray.test.ts holds to its source.
 */
export const newChatScript = (origin: string, opened: boolean) => `(() => {
  if (location.origin !== ${JSON.stringify(origin)}) throw new Error("not the web app");
  const box = () => location.pathname.startsWith("/chat/") &&
    document.querySelector(".chat[data-new] .composer textarea:enabled");
  let [went, tries] = [${opened}, 0];
  const look = () => {
    if (document.documentElement.dataset.newChat === "yes")
      return dispatchEvent(new CustomEvent("oryxa-hub:new-chat"));
    if (box()) return box().focus();
    if (!went) dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: "/" }));
    went = true;
    if (tries++ < 100) setTimeout(look, 50);
  };
  look();
})()`;
