// What the web app's pages may ask of this Mac, for Settings, the message box, the app's own Browser and
// the small window under the menu bar's icon. They are pages from the network, so this never carries a
// command or a message to the agent, and no file but a skill that the person said yes to: see this-mac.ts.
import { contextBridge, ipcRenderer, webFrame } from "electron";
import type { BrowserAct, PageNow, Whose } from "./browser.ts";
import type { App, Check, Model, PlanUse } from "./local/driver.ts";
import type { PageItem } from "./menus.ts";
import type { Rect } from "./rules.ts";
import type { Look } from "./settings.ts";
import type { ShortcutNow } from "./tray.ts";

/** `allows` is as the menu calls it. */
type OwnTools = { allows: string; found: { name: string; from: string }[] };
type MacSkill = { name: string; description: string; from: string; hash?: string };

const thisMac = {
  /** The app's own version. */
  version: (): Promise<string> => ipcRenderer.invoke("mac:version"),
  /** The person's own Claude or Codex, looked at again. */
  check: (app: App): Promise<Check> => ipcRenderer.invoke("mac:check", app),
  /** Opens that app's own sign-in in the browser. Resolves when it is over, with the result. */
  signIn: (app: App): Promise<Check> => ipcRenderer.invoke("mac:sign-in", app),
  /** What it can answer with, its default first; none while it does not say. */
  models: (app: App): Promise<readonly Model[]> => ipcRenderer.invoke("mac:models", app),
  /** What is used of the person's own plan; null when it does not say. */
  usage: (app: App): Promise<PlanUse | null> => ipcRenderer.invoke("mac:usage", app),
  /** Light, dark, or the Mac's own: the frost, the controls and the menus. Kept for the next start. */
  setLook: (look: Look): Promise<void> => ipcRenderer.invoke("mac:set-look", look),
  /** Where the page draws the window's three buttons, from its corner. */
  placeButtons: (at: { x: number; y: number }): Promise<void> =>
    ipcRenderer.invoke("mac:place-buttons", at),
  /** The Mac's own menu, at the pointer or at a place in this page. The id that was picked, or null. */
  menu: (items: readonly PageItem[], at?: { x: number; y: number }): Promise<string | null> =>
    ipcRenderer.invoke("mac:menu", items, at),
  /** For the page in the small window under the menu bar's icon, and for no other. */
  menuBar: {
    /** So high is the page. It shows once this was said. */
    fit: (height: number): Promise<void> => ipcRenderer.invoke("mac:menu-bar-fit", height),
    /** Opens one of the web app's pages in the app's own window, or that as it was left, and closes this one. */
    open: (path?: string): Promise<void> => ipcRenderer.invoke("mac:menu-bar-open", path),
    quit: (): Promise<void> => ipcRenderer.invoke("mac:menu-bar-quit"),
  },
  /** The workspace folder, to show: "~" stands for the person's home. */
  workspace: (): Promise<string> => ipcRenderer.invoke("mac:workspace"),
  /** Shows the workspace folder in Finder. */
  openWorkspace: (): Promise<void> => ipcRenderer.invoke("mac:open-workspace"),
  /** Has the person pick another in the Mac's own dialog. Null when they cancel; the page picks none. */
  chooseWorkspace: (): Promise<{ path: string } | { error: string } | null> =>
    ipcRenderer.invoke("mac:choose-workspace"),
  /** The servers that the person set up in their own AI apps, and what all of these may do unasked. */
  ownTools: (): Promise<OwnTools> => ipcRenderer.invoke("mac:own-tools"),
  /** Has the person pick that in a menu of the Mac's own. The page says nothing of what. */
  chooseOwnTools: (): Promise<OwnTools> => ipcRenderer.invoke("mac:choose-own-tools"),
  /** The skills that the person has in their own AI apps; with its `hash` each of those in `names`. */
  skills: (names: readonly string[]): Promise<MacSkill[]> =>
    ipcRenderer.invoke("mac:skills", names),
  /** The texts of one, once the person said yes to that in the Mac's own dialog; null when they did not. */
  copySkill: (name: string): Promise<{ path: string; text: string }[] | null> =>
    ipcRenderer.invoke("mac:copy-skill", name),
  /** The shortcut that opens the small window under the menu bar's icon from any app. */
  shortcut: (): Promise<ShortcutNow> => ipcRenderer.invoke("mac:shortcut"),
  /** Takes only one of `choices`. */
  setShortcut: (value: string): Promise<ShortcutNow> =>
    ipcRenderer.invoke("mac:set-shortcut", value),
  /** Whether the app opens at login. */
  opensAtLogin: (): Promise<boolean> => ipcRenderer.invoke("mac:opens-at-login"),
  openAtLogin: (on: boolean): Promise<void> => ipcRenderer.invoke("mac:open-at-login", on),
  /** The app's own Browser (browser.ts), whose page is drawn over this one. */
  browser: {
    /** Tells of the page that is open, now and at every change; null when none is. */
    watch(tell: (now: PageNow | null) => void): () => void {
      const listen = (_event: unknown, now: PageNow | null) => tell(now);
      ipcRenderer.on("mac:browser", listen);
      void ipcRenderer.invoke("mac:browser-now").then(tell);
      return () => void ipcRenderer.off("mac:browser", listen);
    },
    /** Opens a link: true when it is here, false when it went to the person's own browser. */
    open: (link: string): Promise<boolean> => ipcRenderer.invoke("mac:browser-open", link),
    /** Opens what the person typed, or a search for it. False when it is nothing to open. */
    go: (typed: string): Promise<boolean> => ipcRenderer.invoke("mac:browser-go", typed),
    act: (what: BrowserAct): Promise<void> => ipcRenderer.invoke("mac:browser-act", what),
    /** Where this page has room for it; null puts it out of sight. */
    place: (at: Rect | null): Promise<void> => ipcRenderer.invoke("mac:browser-place", at),
    /** Shows the person's own page, or their agent's. */
    show: (whose: Whose): Promise<void> => ipcRenderer.invoke("mac:browser-show", whose),
    /** How the agent's page looks now, as the address of a small picture; null without one. */
    picture: (): Promise<string | null> => ipcRenderer.invoke("mac:browser-picture"),
  },
};
export type ThisMac = typeof thisMac;

contextBridge.exposeInMainWorld("thisMac", thisMac);

/**
 * Two marks on the page's root, for its styles: `data-full` in full screen, where there are no window
 * buttons to leave room for, and `data-behind` while another window is in front.
 */
function mark({ full, front }: { full: boolean; front: boolean }) {
  document.documentElement.toggleAttribute("data-full", full);
  document.documentElement.toggleAttribute("data-behind", !front);
}
ipcRenderer.on("mac:window", (_event, now) => mark(now));
// Asked for before the page is there, so that most often its first frame has them.
void ipcRenderer.invoke("mac:window").then((now) => {
  if (document.documentElement) mark(now);
  else addEventListener("DOMContentLoaded", () => mark(now), { once: true });
});

/**
 * And `--zoom` there, while View → Zoom makes the page larger or smaller: the window's buttons don't change
 * with it, so they take more or less of the page's own pixels.
 */
function markZoom() {
  const { style } = document.documentElement;
  const zoom = webFrame.getZoomFactor();
  if (zoom === 1) style.removeProperty("--zoom");
  else style.setProperty("--zoom", String(zoom));
}
addEventListener("DOMContentLoaded", markZoom);
// Before the page's own listeners, which draw by it.
addEventListener("resize", markZoom);
