import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  type Event,
  globalShortcut,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  type WebFrameMain,
} from "electron";
import { macBrowser } from "./browser.ts";
import type { Question } from "./local/driver.ts";
import { type LinkState, macLink } from "./local/link.ts";
import {
  type DeepLink,
  deepLink,
  isSession,
  macHeader,
  minSize,
  oneByOne,
  onScreen,
  pages,
  pendingDeepLink,
  permits,
  popup,
  type Rect,
  restoreBounds,
  route,
  userAgent,
  webOrigin,
  windowMode,
  withMacKey,
} from "./rules.ts";
import { drivers, listenForShortcut, openWorkspace, serveThisMac, workspace } from "./this-mac.ts";
import { newChatScript, noticeOf, statusOf, tells, trayMenu } from "./tray.ts";

// A built app shows the origin `dist:mac` wrote into its package.json; HUB_WEB_ORIGIN is for
// `pnpm start` only, so nothing in the environment can point a built app elsewhere. The release
// workflow adds `updateFeed` to Developer ID builds only.
const built: { hubWebOrigin?: string; updateFeed?: string } = JSON.parse(
  readFileSync(join(app.getAppPath(), "package.json"), "utf8"),
);
const origin = webOrigin(app.isPackaged ? built.hubWebOrigin : process.env.HUB_WEB_ORIGIN);
// Electron warns with the whole address of a page that didn't load, which may hold a link's one-time
// token. Node's own listener is what prints warnings.
if (app.isPackaged) process.removeAllListeners("warning");
// Where the window was last, so it opens there again.
const placeFile = join(app.getPath("userData"), "window.json");

/** Follows `route`: the web app's pages load here, other web pages open in the default browser. */
function open(event: Event, url: string) {
  const to = route(url, origin);
  if (to === "window") return;
  event.preventDefault();
  // route lets only http and https reach the browser
  if (to === "browser") void shell.openExternal(url);
}

/** Every screen's usable area, the main screen first. */
function screens() {
  const main = screen.getPrimaryDisplay();
  return [main, ...screen.getAllDisplays().filter((d) => d.id !== main.id)].map((d) => d.workArea);
}

function savedPlace() {
  try {
    return restoreBounds(JSON.parse(readFileSync(placeFile, "utf8")), screens());
  } catch {
    // none saved yet, or unreadable: the default size, centred
    return undefined;
  }
}

/** The web app's window, the app's only one. */
let hub: BrowserWindow | undefined;

/** Whether a frame is the web app's own page in that window: not a frame in it, or a page elsewhere. */
const isWebApp = (frame: WebFrameMain | null | undefined) =>
  !!frame && frame === hub?.webContents.mainFrame && route(frame.url, origin) === "window";

const browser = macBrowser({
  hub: origin,
  window: () => hub,
  onChange(now) {
    if (isWebApp(hub?.webContents.mainFrame)) hub?.webContents.send("mac:browser", now);
  },
});

function createWindow(url = origin) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...savedPlace(),
    minWidth: minSize.width,
    minHeight: minSize.height,
    show: false,
    title: "Oryxa Hub",
    // The window buttons in the web app's 40px header, as the design places them: 16px in and
    // centred on it (14px circles, 13px down). The header leaves them 86px when it sees
    // OryxaHubMac/ in the user agent (rules.ts).
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 13 },
    // The Mac's own translucent material, showing where the web app's Mac mode leaves the page
    // see-through: the panel and the header, never the page itself.
    vibrancy: "sidebar",
    visualEffectState: "followWindow",
    backgroundColor: "#00000000",
    // The preload serves Settings → This Mac and nothing more (mac-preload.ts). The Dock badge is
    // the web's own Badging API.
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(app.getAppPath(), "dist", "mac-preload.cjs"),
    },
  });
  hub = win;
  win.on("closed", () => {
    hub = undefined;
    // Nobody is left to hear the Browser's page.
    browser.place(undefined);
  });
  const page = win.webContents;

  page.setWindowOpenHandler(({ url }) => {
    const to = route(url, origin);
    if (to === "window") void page.loadURL(url);
    if (to === "browser") void shell.openExternal(url);
    return { action: "deny" };
  });
  page.on("will-navigate", (event) => open(event, event.url));
  // A server's redirect away from the web app leaves the window as a link would.
  page.on("will-redirect", (event) => {
    if (event.isMainFrame) open(event, event.url);
  });

  // Sign in and sign up show as the design's pop-up; once in, the window becomes the app again,
  // where it was. `appPlace` is the app's place, kept while the pop-up shows.
  let mode: "popup" | "app" = "app";
  let appPlace: Rect | undefined = savedPlace();
  const fit = (url: string) => {
    const next = windowMode(url, origin);
    if (next === mode) return;
    mode = next;
    if (mode === "popup") {
      if (win.isFullScreen()) win.setFullScreen(false);
      appPlace = win.getNormalBounds();
      win.setMinimumSize(popup.width, popup.height);
      win.setResizable(false);
      win.setMaximizable(false);
      win.setFullScreenable(false);
      win.setSize(popup.width, popup.height, true);
      win.center();
    } else {
      win.setResizable(true);
      win.setMaximizable(true);
      win.setFullScreenable(true);
      win.setMinimumSize(minSize.width, minSize.height);
      if (appPlace) win.setBounds(appPlace, true);
      else {
        win.setSize(1280, 820, true);
        win.center();
      }
    }
  };
  page.on("did-navigate", (_event, url) => {
    fit(url);
    // The page that made room for the Browser's is gone.
    browser.place(undefined);
  });
  page.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (isMainFrame) fit(url);
  });

  win.on("close", () => {
    try {
      // the pop-up's size is not the app's place
      const place = mode === "app" ? win.getNormalBounds() : appPlace;
      if (place) writeFileSync(placeFile, JSON.stringify(place));
    } catch {
      // a window that can't remember its place still closes
    }
  });
  win.once("ready-to-show", () => win.show());
  void win.loadURL(url);
  return win;
}

/**
 * Brings the window to the front, or opens it at `url`, over whatever app the person is in: only for
 * what they just did themselves.
 */
function raise(url?: string): BrowserWindow {
  app.focus({ steal: true });
  const win = hub;
  if (!win) return createWindow(url);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  // Else the keys would go on going to the Browser's page, if the person was last in it.
  win.webContents.focus();
  return win;
}

/** Opens one of the web app's pages, from the menu or a link, through the web app's own router. */
function go(path: string) {
  const url = new URL(path, origin).href;
  if (route(url, origin) !== "window") return;
  if (!hub) return void raise(url);
  const win = raise();
  // Through the web app's own router (web/src/router.tsx), as a link inside it moves: no reload,
  // and Back and closing Settings know the page the person came from. This waits for a page still
  // loading; Chromium's own error page, where the web app didn't load, loads the address instead.
  win.webContents
    .executeJavaScript(
      `if (location.origin !== ${JSON.stringify(origin)}) throw new Error("not the web app");
      dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: ${JSON.stringify(path)} }))`,
    )
    .catch(() => win.loadURL(url))
    // still out of reach: View → Reload tries the same address again
    .catch(() => undefined);
}

/** Quick ask: a new chat with the cursor in its box, from any app. */
function quickAsk() {
  const opened = !hub;
  const win = raise();
  const page = win.webContents;
  // Still signing in: another page would throw away the code they are typing.
  if (windowMode(page.getURL(), origin) === "popup") return;
  page
    .executeJavaScript(newChatScript(origin, opened))
    .catch(() => win.loadURL(origin))
    // still out of reach, or closed meanwhile
    .catch(() => undefined);
}

// The web app renews its own sign-in, one renewal at a time (web/src/data/hub.ts), and says whether
// it could. One that doesn't know the event says nothing.
const renew = `new Promise((done) => {
  dispatchEvent(new CustomEvent("oryxa-hub:renew", { detail: done }));
  setTimeout(done, 5000, false);
})`;

/** Whether the web app could renew its sign-in; no window, or no web app in it, can't. */
const renewed = async (): Promise<boolean> =>
  (await hub?.webContents.executeJavaScript(renew).catch(() => false)) === true;

/** Whether the web app's window is open, and in front of every other app's. */
const windowNow = () => {
  const open = !!hub && !hub.isDestroyed();
  return { open, focused: open && !!hub?.isFocused() };
};

/** Longer than this, a question would push its own buttons off the screen. */
const fits = (detail: string) => detail.length <= 2000 && detail.split("\n").length <= 30;

/**
 * Asks the person whether the agent may leave its workspace, in a sheet macOS draws on this app's
 * window: the web app's page can neither show it nor answer it. "Don't Allow" is what Return and
 * Escape press. One at a time, since a window holds one sheet.
 */
const ask = oneByOne(async ({ what, detail }: Question, closed: AbortSignal) => {
  // First, since what follows may wait for them to come.
  if (!windowNow().focused) app.dock?.bounce("critical");
  // With no window to draw it on, macOS would stop this whole process until it is answered, and
  // `signal` could not take it back. So it waits for the person to open one, as `notify` asks them to.
  const win = await onScreen(app, () => hub, closed);
  const whole = fits(detail);
  const box = {
    type: "question" as const,
    message: what,
    // Never a yes to something not shown in full.
    detail: whole
      ? detail
      : `${detail.slice(0, 500)}…\n\nThis is too long to show here in full, so it is not allowed.`,
    buttons: whole ? ["Don’t Allow", "Allow"] : ["OK"],
    defaultId: 0,
    cancelId: 0,
    signal: closed,
  };
  const { response } = await dialog.showMessageBox(win, box);
  return whole && response === 1;
});

/** Those on screen, or macOS's list: one that is let go of no longer hears its click. */
const notices = new Set<Notification>();

/** Tells the person about their agent when nothing else will, and never what about. */
function notify(kind: keyof typeof noticeOf) {
  if (!tells(kind, windowNow()) || !Notification.isSupported()) return;
  const notice = new Notification({ title: "Oryxa Hub", body: noticeOf[kind] });
  const gone = () => notices.delete(notice);
  notice.on("close", gone);
  notice.on("failed", gone);
  notice.on("click", () => {
    gone();
    raise();
  });
  notices.add(notice);
  notice.show();
}

/** The person is here, so none of them is news. macOS doesn't say when it puts one away by itself. */
function clearNotices() {
  for (const notice of notices) notice.close();
  notices.clear();
}

let tray: Tray | undefined;
/** The menu bar's item, which says how the app is doing. */
function drawTray(state: LinkState) {
  if (!tray) {
    // With its @2x beside it. macOS colours it for a light or a dark menu bar.
    const icon = nativeImage.createFromPath(join(app.getAppPath(), "dist", "trayTemplate.png"));
    icon.setTemplateImage(true);
    tray = new Tray(icon);
  }
  tray.setToolTip(statusOf[state]);
  const act = {
    open: () => void raise(),
    newChat: quickAsk,
    workspace: () => void openWorkspace().catch(() => undefined),
    settings: () => go(pages.settings),
  };
  tray.setContextMenu(Menu.buildFromTemplate(trayMenu(state, act)));
}

// This run's own secret. The hub believes a message came from this Mac only with it, so it stays in
// this process: never in a page, a preload, a file or a log.
const macKey = randomBytes(32).toString("hex");
const link = macLink({
  request: (path, init) =>
    session.defaultSession.fetch(new URL(`/eve/v1/hub/mac/${path}`, origin).href, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        origin,
        [macHeader]: macKey,
        // Else the hub sends the agent's pages to the cloud computer, as it does for an older app.
        "x-oryxa-can": "browse",
        // Else it sends them one step at a time, and none that goes back or scrolls.
        "x-oryxa-browse": "steps",
        // Else it says nothing of a reminder: an older app would take that for a turn.
        "x-oryxa-reminder": "notice",
      },
      // The hub sends none, and one followed would take the key along.
      redirect: "manual",
    }),
  renew: renewed,
  drivers,
  folder: workspace(),
  ask,
  onState: drawTray,
  onNotify: notify,
  onPerson: browser.setPerson,
  browse: browser.step,
});

/** Keeps the line to the hub open while the app runs and someone is signed in. */
function serveHubChats() {
  const s = session.defaultSession;
  s.webRequest.onBeforeSendHeaders((details, send) => {
    const { url, method, frame, webContentsId, requestHeaders: headers } = details;
    const from = { page: webContentsId !== undefined, mainFrame: isWebApp(frame) };
    send({ requestHeaders: withMacKey({ url, method, ...from, headers }, origin, macKey) });
  });
  s.cookies.on("changed", (_event, cookie, cause, removed) => {
    if (!isSession(cookie, origin)) return;
    if (!removed) link.signedIn();
    else if (cause !== "overwrite") link.close();
  });
  // Asleep, nothing here answers: the hub is told at once, not when the network notices. What was
  // under way stays in memory, and goes on from there.
  powerMonitor.on("suspend", link.hangUp);
  powerMonitor.on("resume", link.resume);
  // Another Mac of theirs may have taken the line: it comes back with the person.
  app.on("browser-window-focus", link.wake);
  app.on("browser-window-focus", clearNotices);
  app.on("before-quit", link.close);
  // With a sign-in kept from the last run it is reconnecting; without one, or while nobody can tell,
  // signed out.
  void s.cookies
    .get({})
    .then(
      (kept) => (kept.some((cookie) => isSession(cookie, origin)) ? link.signedIn() : link.wake()),
      link.wake,
    );
}

/** The panel's button, or the Browser's address box, from the menu: the web app listens for these. */
function tell(what: "toggle-sidebar" | "address") {
  hub?.webContents.focus();
  void hub?.webContents
    .executeJavaScript(`dispatchEvent(new Event("oryxa-hub:${what}"))`)
    // no web app in the window to hear it
    .catch(() => undefined);
}

/** The design's menu bar. Every page item opens a route the web app has; the rest are roles. */
function menu() {
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => go(pages.settings) },
        { type: "separator" },
        { role: "hide" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "New Chat", accelerator: "CmdOrCtrl+N", click: () => go(pages.newChat) },
        // Also the way out of the Browser's page for someone without a mouse.
        { label: "Open Location…", accelerator: "CmdOrCtrl+L", click: () => tell("address") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        {
          label: "Reload",
          accelerator: "CmdOrCtrl+R",
          // The page the person is in: the Browser's, or the web app's.
          click: () => browser.reloaded() || hub?.webContents.reload(),
        },
        // the page's code is the web app's; inspecting it is for building the app
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as const]),
        { type: "separator" },
        {
          label: "Show or Hide Panel",
          accelerator: "Ctrl+Cmd+S",
          click: () => tell("toggle-sidebar"),
        },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    // Help keeps only the search field macOS adds to it. Left empty, or with one line alone, Electron
    // writes "(empty)" under that.
    {
      role: "help",
      submenu: [
        { label: "", visible: false },
        { type: "separator" },
        { label: "", visible: false },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

/**
 * Self-update from the latest GitHub release (docs/mac-release.md), through Squirrel.Mac, which
 * installs only an update signed by the same Developer ID. It checks now and every 6 hours until an
 * update is downloaded; the update applies the next time the app starts.
 */
function selfUpdate(feed: string) {
  // an update that fails never stops the app; the next check tries again
  autoUpdater.on("error", (error) => console.error("update failed:", error.message));
  try {
    autoUpdater.setFeedURL({ url: feed, serverType: "json" });
  } catch (error) {
    return console.error("updates are off:", (error as Error).message);
  }
  const timer = setInterval(() => autoUpdater.checkForUpdates(), 6 * 60 * 60 * 1000);
  autoUpdater.once("update-downloaded", () => clearInterval(timer));
  autoUpdater.checkForUpdates();
}

// A Mac app stays open with its window closed; clicking it in the Dock opens a new one.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (!hub) createWindow();
});

// An oryxa:// link, from the browser or another app. macOS sends the one that starts the app before
// the app is ready, so this listens from the first line and the link waits for the first window. It
// carries a one-time token: a link that is refused is dropped without a word.
let started = false;
let waiting: DeepLink | undefined;
function handleDeepLink(action: DeepLink) {
  if (action.kind === "focus") raise();
  else go(action.path);
}
app.on("open-url", (event, url) => {
  event.preventDefault();
  const action = deepLink(url);
  if (!action) return;
  if (started) handleDeepLink(action);
  else waiting = pendingDeepLink(waiting, action);
});

void app.whenReady().then(() => {
  // The design is dark only.
  nativeTheme.themeSource = "dark";
  const s = session.defaultSession;
  s.setUserAgent(userAgent(s.getUserAgent(), app.getVersion()));
  s.setPermissionRequestHandler((_page, permission, grant, details) =>
    grant(permits(permission, details.requestingUrl, origin)),
  );
  s.setPermissionCheckHandler((_page, permission, requestingOrigin) =>
    permits(permission, requestingOrigin, origin),
  );
  Menu.setApplicationMenu(menu());
  serveThisMac({
    isWebApp,
    window: () => hub,
    onWorkspace: link.setFolder,
    onShortcut: quickAsk,
    browser,
  });
  listenForShortcut(quickAsk);
  app.on("will-quit", () => globalShortcut.unregisterAll());
  drawTray("signed_out");
  serveHubChats();
  // Only the built app: from `pnpm start` this would register Electron itself.
  if (app.isPackaged) app.setAsDefaultProtocolClient("oryxa");
  started = true;
  const first = waiting;
  waiting = undefined;
  createWindow(first?.kind === "navigate" ? new URL(first.path, origin).href : undefined);
  if (app.isPackaged && built.updateFeed) selfUpdate(built.updateFeed);
});
