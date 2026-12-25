// What the web app's window may ask of this Mac, for Settings → This Mac. It is a page from the
// network, so this never carries a command, a file or a message to the agent: see this-mac.ts.
import { contextBridge, ipcRenderer } from "electron";
import type { App, Check } from "./local/driver.ts";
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
};
export type ThisMac = typeof thisMac;

contextBridge.exposeInMainWorld("thisMac", thisMac);
