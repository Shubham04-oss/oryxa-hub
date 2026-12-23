// What the web app's window may ask of this Mac, for Settings → This Mac. It is a page from the
// network, so this never carries a command, a file or a message to the agent: see this-mac.ts.
import { contextBridge, ipcRenderer } from "electron";
import type { App, Check } from "./local/driver.ts";

const thisMac = {
  /** The app's own version. */
  version: (): Promise<string> => ipcRenderer.invoke("mac:version"),
  /** The person's own Claude or Codex, looked at again. */
  check: (app: App): Promise<Check> => ipcRenderer.invoke("mac:check", app),
  /** Opens that app's own sign-in in the browser. Resolves when it is over, with the result. */
  signIn: (app: App): Promise<Check> => ipcRenderer.invoke("mac:sign-in", app),
  /** Shows the workspace folder in Finder. */
  openWorkspace: (): Promise<void> => ipcRenderer.invoke("mac:open-workspace"),
  /** Whether the app opens at login. */
  opensAtLogin: (): Promise<boolean> => ipcRenderer.invoke("mac:opens-at-login"),
  openAtLogin: (on: boolean): Promise<void> => ipcRenderer.invoke("mac:open-at-login", on),
};
export type ThisMac = typeof thisMac;

contextBridge.exposeInMainWorld("thisMac", thisMac);
