// The app's menu bar, and the menus that the web app's page asks for. Free of Electron at run time, so
// both are tested without it; main.ts and this-mac.ts put them on the Mac.
import type { MenuItemConstructorOptions } from "electron";
import type { Allows } from "./local/own-tools.ts";

/** What the web app's page can hear from the menu, each as an event of its own ("oryxa-hub:search"). */
export type Told = "toggle-sidebar" | "address" | "search" | "close-tab" | "tab";
/** Which tab: the first to the ninth, the one beside the open one, or one with a chat that begins. */
export type Tab = number | "previous" | "next" | "new";

export type MenuActs = {
  newChat: () => void;
  home: () => void;
  inbox: () => void;
  settings: () => void;
  search: () => void;
  address: () => void;
  sidebar: () => void;
  tab: (which: Tab) => void;
  /** Closes the tab in front, or the window when it has none. */
  closeTab: () => void;
  closeWindow: () => void;
  reload: () => void;
};

/** Every page item opens a route the web app has, and every other tells it what was pressed. */
export function appMenu(name: string, act: MenuActs, inside = false): MenuItemConstructorOptions[] {
  const line = { type: "separator" } as const;
  const tabs = Array.from({ length: 9 }, (_, i) => ({
    label: `Tab ${i + 1}`,
    accelerator: `Cmd+${i + 1}`,
    click: () => act.tab(i + 1),
    // Nine lines that say nothing: the keys are what people know them by.
    visible: false,
  }));
  return [
    {
      label: name,
      submenu: [
        { role: "about" },
        line,
        { label: "Settings…", accelerator: "Cmd+,", click: act.settings },
        line,
        { role: "services" },
        line,
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        line,
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "Main Chat", accelerator: "Cmd+N", click: act.newChat },
        // Also the way out of the Browser's page for someone without a mouse.
        { label: "Open Location…", accelerator: "Cmd+L", click: act.address },
        line,
        // The web app says ⌘T for it, and hears that itself but while the Browser's page has the keys.
        {
          label: "New Tab",
          accelerator: "Cmd+T",
          click: () => act.tab("new"),
          visible: false,
        },
        { label: "Close Tab", accelerator: "Cmd+W", click: act.closeTab },
        { label: "Close Window", accelerator: "Shift+Cmd+W", click: act.closeWindow },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Show or Hide Sidebar", accelerator: "Ctrl+Cmd+S", click: act.sidebar },
        line,
        { label: "Reload", accelerator: "Cmd+R", click: act.reload },
        // the page's code is the web app's; inspecting it is for building the app
        ...(inside ? [{ role: "toggleDevTools" } as const] : []),
        line,
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        line,
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Go",
      submenu: [
        { label: "Home", accelerator: "Shift+Cmd+H", click: act.home },
        { label: "Inbox", accelerator: "Shift+Cmd+I", click: act.inbox },
        { label: "Search…", accelerator: "Cmd+K", click: act.search },
        line,
        {
          label: "Show Previous Tab",
          accelerator: "Shift+Cmd+[",
          click: () => act.tab("previous"),
        },
        { label: "Show Next Tab", accelerator: "Shift+Cmd+]", click: () => act.tab("next") },
        // The other keys for these two.
        {
          label: "Previous Tab",
          accelerator: "Ctrl+Shift+Tab",
          click: () => act.tab("previous"),
          visible: false,
        },
        {
          label: "Next Tab",
          accelerator: "Ctrl+Tab",
          click: () => act.tab("next"),
          visible: false,
        },
        ...tabs,
      ],
    },
    // macOS adds the open windows, and its own ways to place them.
    { role: "window", submenu: [{ role: "minimize" }, { role: "zoom" }, line, { role: "front" }] },
    // Help keeps only the search field macOS adds to it. Left empty, or with one line alone, Electron
    // writes "(empty)" under that.
    { role: "help", submenu: [{ label: "", visible: false }, line, { label: "", visible: false }] },
  ];
}

/** One line of a menu that the web app's page asks for (`MacMenuItem` in web/src/data/this-mac.ts). */
export type PageItem =
  { id: string; label: string; off?: boolean; danger?: boolean } | { separator: true };

const words = (value: unknown, most: number): value is string =>
  typeof value === "string" &&
  value.trim() !== "" &&
  value.length <= most &&
  !/\p{Cc}/u.test(value);

/**
 * What the page asked for, as a menu of the Mac's. The page is from the network, so an item is a line of
 * words and nothing else: never a role, a shortcut or a picture. `danger` is passed over, as the Mac's own
 * menus have no red. Throws at anything that is not a menu.
 */
export function pageMenu(items: unknown, pick: (id: string) => void): MenuItemConstructorOptions[] {
  if (!Array.isArray(items) || items.length === 0 || items.length > 60)
    throw new Error("not a menu");
  return items.map((item: unknown) => {
    const { id, label, off, separator } = Object(item) as Record<string, unknown>;
    if (separator === true) return { type: "separator" };
    if (!words(id, 200) || !words(label, 200)) throw new Error("not a menu's item");
    // One "&" alone would only mark the letter after it, and not show.
    return { label: label.replaceAll("&", "&&"), enabled: off !== true, click: () => pick(id) };
  });
}

/** What all of the person's own tools may do without a question (local/own-tools.ts), as it is called here. */
const allows: Record<Allows, string> = {
  ask: "Ask every time",
  read: "Allow read-only",
  all: "Allow all",
};
export const nameOfAllows = (one: Allows) => allows[one];
export const isAllows = (value: unknown): value is Allows =>
  typeof value === "string" && Object.hasOwn(allows, value);

/** The menu to pick one of them, which the app opens itself: a page from the network may allow nothing here. */
export const allowsMenu = (
  now: Allows,
  pick: (one: Allows) => void,
): MenuItemConstructorOptions[] =>
  Object.keys(allows)
    .filter(isAllows)
    .map((one) => ({
      type: "radio",
      label: allows[one],
      checked: one === now,
      click: () => pick(one),
    }));

/**
 * Where the page wants it, in its own pixels, which View → Zoom In makes larger; at the pointer when it does
 * not say.
 */
export function menuPoint(at: unknown, zoom = 1): { x: number; y: number } | undefined {
  const { x, y } = Object(at) as Record<string, unknown>;
  const isIn = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 20_000;
  return isIn(x) && isIn(y) ? { x: Math.round(x * zoom), y: Math.round(y * zoom) } : undefined;
}

/**
 * Whether a right click in a page has the Mac's menu for text: on words that are selected, in a field, or
 * on a link to somewhere else. Not on plain page, nor on a link inside the web app, which is a button of its.
 */
export const hasTextMenu = (
  {
    isEditable,
    selectionText,
    linkURL,
  }: { isEditable: boolean; selectionText: string; linkURL: string },
  origin: string,
): boolean =>
  isEditable ||
  selectionText.trim() !== "" ||
  (/^https?:/.test(linkURL) && !linkURL.startsWith(`${origin}/`));
