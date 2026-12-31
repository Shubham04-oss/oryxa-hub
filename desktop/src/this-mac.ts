// What the app uses on this Mac, and the answers to the web app's Settings → This Mac
// (mac-preload.ts). Every answer is safe for a page from the network to ask for: it reads the state
// of the person's Claude and Codex, opens what they would open themselves, and changes the workspace
// only to a folder they picked in the Mac's own dialog. Of the app's own Browser it learns the address
// of the page and never what is on it.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  app,
  type BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  shell,
  type WebFrameMain,
} from "electron";
import type { BrowserAct, MacBrowser } from "./browser.ts";
import { opencode } from "./local/acp.ts";
import { claude } from "./local/claude.ts";
import { codex } from "./local/codex.ts";
import type { App, Driver } from "./local/driver.ts";
import { shownPath, validateWorkspacePath } from "./rules.ts";
import { loadSettings, type Settings, saveSettings } from "./settings.ts";
import { isShortcut, listen, shortcutNow } from "./tray.ts";

/** The person's AI apps. One each for the app, so it knows everywhere when a plan is used up. */
export const drivers: Record<App, Driver> = {
  claude: claude(),
  codex: codex(join(app.getPath("userData"), "codex")),
  opencode: opencode(join(app.getPath("userData"), "opencode")),
};

/** The one a page named, which could be anything. */
function driverOf(name: unknown): Driver {
  if (typeof name !== "string" || !Object.hasOwn(drivers, name)) throw new Error("no such app");
  return drivers[name as App];
}

const settingsFile = join(app.getPath("userData"), "settings.json");
let settings = loadSettings(settingsFile, homedir());
/** Saved first: one that can't be kept is not taken up either. */
function change(some: Partial<Settings>) {
  const next = { ...settings, ...some };
  saveSettings(settingsFile, next);
  settings = next;
}

/** Everything the local agent makes goes here, until the person picks another folder. */
export const workspace = () => settings.workspace;

export async function openWorkspace() {
  await mkdir(settings.workspace, { recursive: true });
  await shell.openPath(settings.workspace);
}

/** Listens for the shortcut the person picked, in any app. */
export const listenForShortcut = (act: () => void) =>
  listen(globalShortcut, settings.shortcut, act);

export function serveThisMac({
  isWebApp,
  window,
  onWorkspace,
  onShortcut,
  browser,
}: {
  /** Whether a frame is the web app's own page, in its own window. */
  isWebApp: (frame: WebFrameMain | null) => boolean;
  /** That window, while it is open. */
  window: () => BrowserWindow | undefined;
  onWorkspace: (folder: string) => void;
  /** What the shortcut does. */
  onShortcut: () => void;
  browser: MacBrowser;
}) {
  const handle = (channel: string, act: (...args: unknown[]) => unknown) =>
    ipcMain.handle(`mac:${channel}`, (event, ...args: unknown[]) => {
      if (!isWebApp(event.senderFrame)) throw new Error("not the web app's page");
      return act(...args);
    });
  handle("version", () => app.getVersion());
  handle("check", (name) => driverOf(name).check());
  handle("sign-in", async (name) => {
    const driver = driverOf(name);
    await driver.signIn();
    return driver.check();
  });
  handle("workspace", () => shownPath(settings.workspace, homedir()));
  handle("open-workspace", openWorkspace);
  /** The windows with the dialog on them: a page that asks twice, or was reloaded, gets no second. */
  const choosing = new WeakSet<BrowserWindow>();
  handle("choose-workspace", async () => {
    const win = window();
    if (!win || win.isDestroyed() || choosing.has(win)) return null;
    choosing.add(win);
    const { filePaths } = await dialog
      .showOpenDialog(win, {
        properties: ["openDirectory", "createDirectory"],
        defaultPath: settings.workspace,
      })
      .finally(() => choosing.delete(win));
    const [picked] = filePaths;
    if (!picked) return null;
    const folder = validateWorkspacePath(picked, homedir());
    if ("error" in folder) return folder;
    change({ workspace: folder.path });
    onWorkspace(folder.path);
    return { path: shownPath(folder.path, homedir()) };
  });
  handle("shortcut", () => shortcutNow(globalShortcut, settings.shortcut));
  handle("set-shortcut", (value) => {
    if (!isShortcut(value)) throw new Error("no such shortcut");
    change({ shortcut: value });
    listenForShortcut(onShortcut);
    return shortcutNow(globalShortcut, value);
  });
  handle("opens-at-login", () => app.getLoginItemSettings().openAtLogin);
  handle("browser-now", browser.now);
  handle("browser-open", browser.open);
  handle("browser-go", browser.go);
  handle("browser-act", (what) => browser.act(what as BrowserAct));
  handle("browser-place", browser.place);
  handle("browser-show", browser.show);
  handle("open-at-login", (on) => app.setLoginItemSettings({ openAtLogin: on === true }));
}
