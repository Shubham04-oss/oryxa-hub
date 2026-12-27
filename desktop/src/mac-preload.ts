// What the web app's window may ask of this Mac, for Settings → This Mac and the app's own Browser. It
// is a page from the network, so this never carries a command, a file or a message to the agent: see this-mac.ts.
import { contextBridge, ipcRenderer } from "electron";
import type { BrowserAct, PageNow, Whose } from "./browser.ts";
import type { App, Check } from "./local/driver.ts";
import type { Rect } from "./rules.ts";
import type { ShortcutNow } from "./tray.ts";

const thisMac = {
  /** The app's own version. */
  version: (): Promise<string> => ipcRenderer.invoke("mac:version"),
  /** The person's own Claude or Codex, looked at again. */
  check: (app: App): Promise<Check> => ipcRenderer.invoke("mac:check", app),
  /** Opens that app's own sign-in in the browser. Resolves when it is over, with the result. */
  signIn: (app: App): Promise<Check> => ipcRenderer.invoke("mac:sign-in", app),
  /** The workspace folder, to show: "~" stands for the person's home. */
  workspace: (): Promise<string> => ipcRenderer.invoke("mac:workspace"),
  /** Shows the workspace folder in Finder. */
  openWorkspace: (): Promise<void> => ipcRenderer.invoke("mac:open-workspace"),
  /** Has the person pick another in the Mac's own dialog. Null when they cancel; the page picks none. */
  chooseWorkspace: (): Promise<{ path: string } | { error: string } | null> =>
    ipcRenderer.invoke("mac:choose-workspace"),
  /** The shortcut that opens a new chat from any app. */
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
  },
};
export type ThisMac = typeof thisMac;

contextBridge.exposeInMainWorld("thisMac", thisMac);
