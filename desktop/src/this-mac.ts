// What the app uses on this Mac, and the answers to the web app's pages (mac-preload.ts). Every answer
// is safe for a page from the network to ask for: it reads the state of the person's Claude and Codex,
// their models and how much of the plan is used, opens what they would open themselves, and changes the
// workspace only to a folder they picked in the Mac's own dialog. Of the app's own Browser it learns the address
// of the page and never what is on it.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  type WebContents,
  type WebFrameMain,
} from "electron";
import type { MenuBar } from "./bar.ts";
import type { BrowserAct, MacBrowser } from "./browser.ts";
import { claude } from "./local/claude.ts";
import { codex } from "./local/codex.ts";
import { forAMinute, shellPath, shellValues } from "./local/common.ts";
import type { App, Driver } from "./local/driver.ts";
import { ownServers } from "./local/own-servers.ts";
import { ownTools } from "./local/own-tools.ts";
import { readClaudeUserMcp } from "./local/user-mcp.ts";
import { menuPoint, pageMenu } from "./menus.ts";
import { lightsAt, shownPath, validateWorkspacePath } from "./rules.ts";
import { isLook, loadSettings, type Settings, saveSettings, themeOf } from "./settings.ts";
import { isShortcut, listen, shortcutNow } from "./tray.ts";

/** The person's AI apps. One each for the app, so it knows everywhere when a plan is used up. */
export const drivers: Record<App, Driver> = {
  claude: claude(),
  codex: codex(join(app.getPath("userData"), "codex")),
};

/** The longest side of a picture that a model still sees all of. */
const PICTURE = 1_568;

/** What the person set up for themselves in Claude Code, for whichever agent answers. */
export const theirTools = ownTools({
  found: () =>
    Object.fromEntries(
      Object.entries(readClaudeUserMcp()).map(([name, server]) => [
        name,
        { server, from: "Claude Code" },
      ]),
    ),
  // ponytail: always, until This Mac in Settings has the choice (ORY-445, step 4).
  allows: () => "ask",
  servers: ownServers({
    folder: () => workspace(),
    path: () => shellPath(process.env, homedir()),
    valuesOf: (names) => shellValues(process.env, names),
    toJpeg(data) {
      const picture = nativeImage.createFromBuffer(data);
      if (picture.isEmpty()) return undefined;
      const { width, height } = picture.getSize();
      const part = Math.min(1, PICTURE / Math.max(width, height));
      return picture.resize({ width: Math.max(1, Math.round(width * part)) }).toJPEG(75);
    },
  }),
});

/** The one a page named, which could be anything. */
function appOf(name: unknown): App {
  if (name !== "claude" && name !== "codex") throw new Error("no such app");
  return name;
}

/**
 * What each says of its models and its plan. Asking starts the app, so a real answer holds for a
 * minute; empty or missing answers are not kept so transient startup failures recover immediately.
 */
const models = forAMinute(
  async (app: App) => (await drivers[app].models?.()) ?? [],
  (list) => list.length > 0,
);
const usage = forAMinute(
  async (app: App) => (await drivers[app].usage?.()) ?? null,
  (used) => used !== null,
);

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

/** The window's own look, and that of the Mac's controls and menus in it, as last picked. */
export const wearLook = () => {
  nativeTheme.themeSource = themeOf(settings.look);
};

/** The Mac's own menu, for a page that asked for one. The id of the line that was picked, or null. */
function showMenu(from: WebContents, items: unknown, at: unknown) {
  const window = BrowserWindow.fromWebContents(from);
  if (!window) return null;
  return new Promise<string | null>((done) => {
    let picked: string | null = null;
    const menu = Menu.buildFromTemplate(
      pageMenu(items, (id) => {
        picked = id;
      }),
    );
    // Closed first and picked after, or the other way round: both are over by then.
    const place = menuPoint(at, from.getZoomFactor());
    menu.popup({ window, ...place, callback: () => setImmediate(() => done(picked)) });
  });
}

/** Listens for the shortcut the person picked, in any app. */
export const listenForShortcut = (act: () => void) =>
  listen(globalShortcut, settings.shortcut, act);

export function serveThisMac({
  isWebApp,
  isBar,
  window,
  windowNow,
  onButtons,
  onWorkspace,
  onShortcut,
  browser,
  bar,
}: {
  /** Whether a frame is the web app's own page, in its own window. */
  isWebApp: (frame: WebFrameMain | null) => boolean;
  /** Whether it is the web app's page in the small window under the menu bar's icon. */
  isBar: (frame: WebFrameMain | null) => boolean;
  /** That window, while it is open. */
  window: () => BrowserWindow | undefined;
  /** How that window stands, for its page's own styles. */
  windowNow: () => { full: boolean; front: boolean };
  /** Stands its three buttons at this place, from its corner. */
  onButtons: (at: { x: number; y: number }) => void;
  onWorkspace: (folder: string) => void;
  /** What the shortcut does. */
  onShortcut: () => void;
  browser: MacBrowser;
  bar: MenuBar;
}) {
  const answer = (
    channel: string,
    mayAsk: (frame: WebFrameMain | null) => boolean,
    act: (from: WebContents, args: unknown[]) => unknown,
  ) =>
    ipcMain.handle(`mac:${channel}`, (event, ...args: unknown[]) => {
      if (!mayAsk(event.senderFrame)) throw new Error("not the web app's page");
      return act(event.sender, args);
    });
  /** For the small window under the menu bar's icon too, which has no settings and no Browser. */
  const either = (frame: WebFrameMain | null) => isWebApp(frame) || isBar(frame);
  /** For the app's own window alone. */
  const handle = (channel: string, act: (...args: unknown[]) => unknown) =>
    answer(channel, isWebApp, (_from, args) => act(...args));
  const both = (channel: string, act: (...args: unknown[]) => unknown) =>
    answer(channel, either, (_from, args) => act(...args));
  both("version", () => app.getVersion());
  const seenFingerprint = new Map<App, string | undefined>();
  const syncFingerprint = (own: App) => {
    const current = drivers[own].fingerprint?.();
    if (seenFingerprint.has(own) && seenFingerprint.get(own) !== current) {
      models.forget(own);
      usage.forget(own);
    }
    seenFingerprint.set(own, current);
  };
  both("check", async (name) => {
    const own = appOf(name);
    const result = await drivers[own].check();
    syncFingerprint(own);
    // Clear cached models and plan usage when the binary stops being ready.
    if (result.status !== "ready") {
      models.forget(own);
      usage.forget(own);
    }
    return result;
  });
  both("models", (name) => {
    const own = appOf(name);
    syncFingerprint(own);
    return models(own);
  });
  both("usage", (name) => {
    const own = appOf(name);
    syncFingerprint(own);
    return usage(own);
  });
  answer("menu", either, (from, [items, at]) => showMenu(from, items, at));
  both("set-look", (look) => {
    if (!isLook(look)) throw new Error("no such look");
    // A page says it at every start, and most often nothing changed.
    if (look !== settings.look) change({ look });
    wearLook();
  });
  // The small one is in front whenever it shows.
  answer("window", either, (from) =>
    from === window()?.webContents ? windowNow() : { full: false, front: true },
  );
  answer("place-buttons", isWebApp, (from, [at]) => {
    const place = lightsAt(at, from.getZoomFactor());
    if (!place) throw new Error("not a place for the window's buttons");
    onButtons(place);
  });
  answer("menu-bar-fit", isBar, (_from, [height]) => bar.fit(height));
  answer("menu-bar-open", isBar, (_from, [path]) => bar.open(path));
  answer("menu-bar-quit", isBar, () => app.quit());
  handle("sign-in", async (name) => {
    const own = appOf(name);
    await drivers[own].signIn();
    // Someone else's plan may be in the place of the last one.
    models.forget(own);
    usage.forget(own);
    return drivers[own].check();
  });
  both("workspace", () => shownPath(settings.workspace, homedir()));
  both("open-workspace", openWorkspace);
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
  both("shortcut", () => shortcutNow(globalShortcut, settings.shortcut));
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
  handle("browser-picture", browser.picture);
  handle("open-at-login", (on) => app.setLoginItemSettings({ openAtLogin: on === true }));
}
