import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  app,
  autoUpdater,
  BrowserWindow,
  type Event,
  globalShortcut,
  Menu,
  type NativeImage,
  Notification,
  nativeImage,
  powerMonitor,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
  type WebFrameMain,
} from "electron";
import { showApprovalSheet } from "./approval-sheet.ts";
import { menuBar } from "./bar.ts";
import { macBrowser } from "./browser.ts";
import { within } from "./local/common.ts";
import type { Question } from "./local/driver.ts";
import { type LinkState, macLink } from "./local/link.ts";
import { skillTools } from "./local/their-skills.ts";
import { appMenu, type Tab, type Told } from "./menus.ts";
import { comesBack } from "./no-answer.ts";
import {
  type DeepLink,
  deepLink,
  isBarPage,
  isSession,
  lights,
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
import { giveTextMenu } from "./text-menu.ts";
import {
  drivers,
  listenForShortcut,
  openWorkspace,
  serveThisMac,
  skillsNow,
  theirTools,
  wearLook,
  workspace,
} from "./this-mac.ts";
import {
  isPicture,
  type NoticeKind,
  newChatScript,
  noticeOf,
  pictureOf,
  pictureScript,
  statusOf,
  TURN_MS,
  TURNS,
  tells,
  trayMenu,
} from "./tray.ts";

// A built app shows the origin `dist:mac` wrote into its package.json; HUB_WEB_ORIGIN is for
// `pnpm start` only, so nothing in the environment can point a built app elsewhere. The release
// workflow adds `updateFeed` to Developer ID builds only.
const built: { hubWebOrigin?: string; updateFeed?: string } = JSON.parse(
  readFileSync(join(app.getAppPath(), "package.json"), "utf8"),
);
const origin = webOrigin(
  app.isPackaged ? built.hubWebOrigin : process.env.HUB_WEB_ORIGIN,
  app.isPackaged,
);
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

/** The window as it was last: where, and whether it was in full screen. */
function saved(): { place?: Rect; full: boolean } {
  try {
    const kept = Object(JSON.parse(readFileSync(placeFile, "utf8")));
    return { place: restoreBounds(kept, screens()), full: kept.full === true };
  } catch {
    // none saved yet, or unreadable: the default size, centred
    return { full: false };
  }
}

/** The web app's window, the app's only one. */
let hub: BrowserWindow | undefined;
/** What has its page come back, where the web app did not come. */
let noAnswer: ReturnType<typeof comesBack> | undefined;
/** Whether the web app's address answers: not without a network, and not while what is before it is alone. */
const isThere = () =>
  session.defaultSession
    .fetch(origin, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(10_000) })
    .then(
      ({ status }) => status < 500,
      () => false,
    );

/** Where its buttons stand, as its page last said. */
let buttons: { x: number; y: number } = lights;
/** In full screen macOS has them in a bar of its own, so there they wait until the window is back. */
function standButtons() {
  // Only a Mac has them.
  if (hub && !hub.isFullScreen()) hub.setWindowButtonPosition?.(buttons);
}

/** Whether a frame is the web app's own page in that window: not a frame in it, or a page elsewhere. */
const isWebApp = (frame: WebFrameMain | null | undefined) =>
  !!frame && frame === hub?.webContents.mainFrame && route(frame.url, origin) === "window";

/** The small window under the menu bar's icon. */
const bar = menuBar({
  origin,
  icon: () => tray?.getBounds(),
  open: (path) => (path === undefined ? void raise() : visit(path)),
});
/** Whether a frame is the web app's own page in that one. */
const isBar = (frame: WebFrameMain | null | undefined) =>
  !!frame && frame === bar.page()?.mainFrame && isBarPage(frame.url, origin);

const browser = macBrowser({
  hub: origin,
  window: () => hub,
  onChange(now) {
    if (isWebApp(hub?.webContents.mainFrame)) hub?.webContents.send("mac:browser", now);
  },
});

function createWindow(url = origin) {
  const before = saved();
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...before.place,
    minWidth: minSize.width,
    minHeight: minSize.height,
    show: false,
    title: "Oryxa Hub",
    // The window buttons in the web app's 48px strip. The strip leaves them room when it sees
    // OryxaHubMac/ in the user agent (rules.ts), but in full screen, where there are none.
    titleBarStyle: "hiddenInset",
    trafficLightPosition: lights,
    // The Mac's own frost, showing where the web app's Mac mode leaves the page see-through: around
    // the page, never the page itself. All of the Mac's materials blur alike, and this one shows much of
    // it: on "hud", which shows the most, a row that is picked can't be read over a white window. It is
    // light or dark by `nativeTheme`, and turns plain while the window is behind another, and where the
    // person asked for less transparency. look.test.tsx in web/ has what it makes of black and white.
    vibrancy: "popover",
    visualEffectState: "followWindow",
    // Before the first page, and between two, there is only frost: never a white flash.
    backgroundColor: "#00000000",
    // The Dock badge is the web's own Badging API, and no part of the preload's.
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(app.getAppPath(), "dist", "mac-preload.cjs"),
    },
  });
  hub = win;
  buttons = lights;
  noAnswer = comesBack(win, origin, isThere);
  win.on("closed", () => {
    hub = noAnswer = undefined;
    // Nobody is left to hear the Browser's page.
    browser.place(undefined);
  });
  const page = win.webContents;
  giveTextMenu(page, origin);
  // For the page's own styles (mac-preload.ts). Also when only the page itself loses the keys, to the
  // Browser's page over it: in its own eyes the window is behind then.
  const tellHow = () => {
    if (isWebApp(page.mainFrame)) page.send("mac:window", windowLooks());
  };
  win.on("focus", tellHow);
  win.on("blur", tellHow);
  page.on("focus", tellHow);
  page.on("blur", tellHow);
  win.on("enter-full-screen", tellHow);
  win.on("leave-full-screen", tellHow);
  win.on("leave-full-screen", standButtons);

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
  let appPlace = before.place;
  const shrink = () => {
    // In again already, before the window was out of full screen.
    if (mode !== "popup") return;
    win.setMinimumSize(popup.width, popup.height);
    win.setSize(popup.width, popup.height, win.isVisible());
    win.center();
    win.setResizable(false);
    win.setMaximizable(false);
    win.setFullScreenable(false);
  };
  const fit = (url: string) => {
    const next = windowMode(url, origin);
    if (next === mode) return;
    mode = next;
    if (mode === "popup") {
      // The next page has them where they always are, unless it says otherwise.
      buttons = lights;
      standButtons();
      appPlace = win.getNormalBounds();
      if (!win.isFullScreen()) return shrink();
      // It takes macOS a moment. Until then the window takes no size, and after it can be pulled again.
      win.once("leave-full-screen", shrink);
      win.setFullScreen(false);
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
  // Nobody is in: that is the window for them from the start, before the page knows it too.
  if (state === "signed_out" || windowMode(url, origin) === "popup") {
    mode = "popup";
    shrink();
  }
  /** Where a page was loaded for somebody who is not in. It goes on to Sign in once it has asked who is there. */
  let unsure: string | undefined;
  page.on("did-navigate", (_event, url) => {
    // The page that made room for the Browser's is gone.
    browser.place(undefined);
    // The app's own shows in whichever of the two is there.
    if (route(url, origin) !== "window") return;
    unsure = state === "signed_out" && windowMode(url, origin) === "app" ? url : undefined;
    if (!unsure) fit(url);
  });
  page.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    // The router says first where it is already.
    if (!isMainFrame || url === unsure) return;
    unsure = undefined;
    fit(url);
  });

  win.on("close", () => {
    try {
      const full = win.isFullScreen();
      // the pop-up's size is not the app's place, and neither is the whole screen
      const place = mode === "popup" ? appPlace : full ? win.getNormalBounds() : win.getBounds();
      if (place) writeFileSync(placeFile, JSON.stringify({ ...place, full }));
    } catch {
      // a window that can't remember its place still closes
    }
  });
  win.once("ready-to-show", () => {
    win.show();
    if (before.full && mode === "app") win.setFullScreen(true);
  });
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
  // loading; the app's own page, where the web app didn't load, loads the address instead.
  win.webContents
    .executeJavaScript(
      `if (location.origin !== ${JSON.stringify(origin)}) throw new Error("not the web app");
      dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: ${JSON.stringify(path)} }))`,
    )
    .catch(() => win.loadURL(url))
    // still out of reach: no-answer.ts goes on trying that address
    .catch(() => undefined);
}

/** Somebody is signing in there: another page would throw away the code that they are typing. */
const isSigningIn = () => !!hub && windowMode(hub.webContents.getURL(), origin) === "popup";

/** The same for a page of the app's own menus, which waits for that. A link's has a reason not to. */
function visit(path: string) {
  if (isSigningIn()) raise();
  else go(path);
}

/** Quick ask, from any app: the small window under the menu bar's icon, with the cursor in its box. */
function quickAsk() {
  // Only the app's own window has the way in, and Main Chat in it does what an older web app can't.
  if (state === "signed_out") raise();
  else if (!bar.toggle()) newChat();
}

/** What Main Chat opens, which is for the web app to say: the main chat, with the cursor in its box. */
function newChat() {
  const opened = !hub;
  const win = raise();
  if (isSigningIn()) return;
  win.webContents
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
  (await (hub?.webContents ?? bar.page())?.executeJavaScript(renew).catch(() => false)) === true;

/** Whether the web app's window is open, and in front of every other app's. */
const windowNow = () => {
  const open = !!hub && !hub.isDestroyed();
  return { open, focused: open && !!hub?.isFocused() };
};

/** How it looks, to its own page. */
const windowLooks = () => ({ full: !!hub?.isFullScreen(), front: !!hub?.isFocused() });

/**
 * Asks the person whether the agent may leave its workspace, in a trusted scrollable modal sheet
 * owned by Electron's main process: the web app's page can neither open nor answer it. "Don't
 * Allow" is focused by default and Escape / stray Enter deny. One at a time per window.
 */
const ask = oneByOne(async (question: Question, closed: AbortSignal) => {
  // First, since what follows may wait for them to come.
  if (!windowNow().focused) app.dock?.bounce("critical");
  // Wait for a visible window to attach the sheet to so `closed` can dismiss it at any moment.
  const win = await onScreen(app, () => hub, closed);
  return showApprovalSheet(win, question, closed);
});

/** Those on screen, or macOS's list: one that is let go of no longer hears its click. */
const notices = new Set<Notification>();

/** The picture that the web app draws for it, such as the agent's stamp, while there is a page to ask. */
async function pictureFor(kind: NoticeKind, agent?: string | null) {
  const page = hub?.webContents ?? bar.page();
  // The script gives up after a second; a page that hangs, or is still loading, never runs it.
  const drawing = page?.executeJavaScript(pictureScript(kind, agent)).catch(() => undefined);
  const drawn = await within(1_500, Promise.resolve(drawing));
  const picture = isPicture(drawn) ? nativeImage.createFromDataURL(drawn) : undefined;
  return picture && !picture.isEmpty() ? picture : undefined;
}

/** Tells the person about their agent when nothing else will: who, and never what about. */
async function notify(kind: NoticeKind, who?: { id: string | null; name: string }) {
  if (!tells(kind, windowNow()) || !Notification.isSupported()) return;
  const icon = await pictureFor(kind, who?.id);
  // They may have come meanwhile.
  if (!tells(kind, windowNow())) return;
  const notice = new Notification({ ...noticeOf(kind, who?.name), ...(icon && { icon }) });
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
/** How the app is doing, as the line to the hub says. */
let state: LinkState = "signed_out";

/** A picture of the menu bar's, with its @2x beside it. macOS colours it for a light or a dark one. */
function trayPicture(name: string): NativeImage {
  const file = join(app.getAppPath(), "dist", "tray", `tray${name}Template.png`);
  const picture = nativeImage.createFromPath(file);
  picture.setTemplateImage(true);
  return picture;
}

let turning: NodeJS.Timeout | undefined;
/** The menu bar's icon, which says how the app is doing, and turns while an agent works. */
function drawTray(now: LinkState) {
  state = now;
  clearInterval(turning);
  const works = now === "working";
  const pictures = works
    ? Array.from({ length: TURNS }, (_, n) => trayPicture(`${pictureOf.working}${n}`))
    : [trayPicture(pictureOf[now])];
  const [first = nativeImage.createEmpty()] = pictures;
  tray ??= newTray(first);
  tray.setImage(first);
  tray.setToolTip(statusOf[now]);
  if (works && !systemPreferences.getAnimationSettings().prefersReducedMotion) {
    let at = 0;
    turning = setInterval(() => tray?.setImage(pictures[++at % TURNS] ?? first), TURN_MS);
  }
  // Nobody's things stay in it once they are out, and it is there at once while somebody is in.
  if (now === "signed_out") return bar.close();
  if (now === "connecting") return;
  setTimeout(() => state !== "signed_out" && bar.load(), BAR_AFTER_MS);
  // The hub answers, so the web app does too.
  void noAnswer?.look();
}
/** So long after the app is on the line does the small window's page load: the app's own comes first. */
const BAR_AFTER_MS = 2_000;

function newTray(picture: NativeImage): Tray {
  const made = new Tray(picture);
  const showMenu = () => {
    const act = {
      open: () => void raise(),
      newChat,
      workspace: () => void openWorkspace().catch(() => undefined),
      settings: () => visit(pages.settings),
    };
    bar.hide();
    made.popUpContextMenu(Menu.buildFromTemplate(trayMenu(state, act)));
  };
  made.setIgnoreDoubleClickEvents(true);
  made.on("click", (event) => {
    if (event.ctrlKey) return showMenu();
    // Signed out, a click opens Sign in, which only the app's own window has.
    if (state === "signed_out") return void raise();
    if (!bar.toggle()) showMenu();
  });
  made.on("right-click", showMenu);
  return made;
}

// This run's own secret. The hub believes a message came from this Mac only with it, so it stays in
// this process: never in a page, a preload, a file or a log.
const macKey = randomBytes(32).toString("hex");
/** Who is signed in, as the hub last said. */
let person: string | undefined;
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
        // Else it tells the agent that the files of a message don't reach it.
        "x-oryxa-files": "sent",
        // Else it begins no hourly look at their apps: an older app would give what strangers wrote to an
        // agent with a shell.
        "x-oryxa-only": "hub",
      },
      // The hub sends none, and one followed would take the key along.
      redirect: "manual",
    }),
  // What the small window and the web app say of it too, which read the same.
  async frame() {
    const url = new URL("/eve/v1/hub/frame", origin).href;
    const answer = await session.defaultSession.fetch(url, { redirect: "manual" });
    return answer.ok ? answer.json() : undefined;
  },
  renew: renewed,
  drivers,
  folder: workspace(),
  ask,
  onState: drawTray,
  onNotify: (kind, who) => void notify(kind, who),
  onPerson(who) {
    // Another person's page.
    if (who !== person) bar.close();
    person = who;
    browser.setPerson(who);
  },
  browse: browser.step,
  ownTools: theirTools,
  skillTools: skillTools(skillsNow),
});

/** Keeps the line to the hub open while the app runs and someone is signed in. Done once it is known whether. */
function serveHubChats() {
  const s = session.defaultSession;
  s.webRequest.onBeforeSendHeaders((details, send) => {
    const { url, method, frame, webContentsId, requestHeaders: headers } = details;
    const from = {
      page: webContentsId !== undefined,
      mainFrame: isWebApp(frame) || isBar(frame),
    };
    send({ requestHeaders: withMacKey({ url, method, ...from, headers }, origin, macKey) });
  });
  // A page has just read how things stand, as it does after an answer: the icon says no other thing.
  s.webRequest.onCompleted({ urls: [`${origin}/eve/v1/hub/frame`] }, ({ webContentsId }) => {
    if (webContentsId !== undefined) link.look();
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
  return s.cookies
    .get({})
    .then(
      (kept) => (kept.some((cookie) => isSession(cookie, origin)) ? link.signedIn() : link.wake()),
      link.wake,
    );
}

/**
 * Tells the web app what was pressed in the menu, as an event of its own ("oryxa-hub:search"). True when
 * it took it, by `preventDefault`; one that doesn't know it says nothing.
 */
async function tell(what: Told, detail?: Tab): Promise<boolean> {
  const event = JSON.stringify(`oryxa-hub:${what}`);
  const options = JSON.stringify({ detail, cancelable: true });
  hub?.webContents.focus();
  const taken = await hub?.webContents
    .executeJavaScript(`!dispatchEvent(new CustomEvent(${event}, ${options}))`)
    // no web app in the window to hear it
    .catch(() => false);
  return taken === true;
}

/** A page that hangs may not keep its window open. */
const HUNG_MS = 500;
/** ⌘W: the tab in front, as the web app has it, or else the window. */
async function closeTab() {
  const win = BrowserWindow.getFocusedWindow();
  if (win !== hub || !win) return closeWindow(win);
  const taken = await within(HUNG_MS, tell("close-tab"));
  if (!taken && !win.isDestroyed()) win.close();
}
/** The small one only goes out of sight: its page stays ready. */
function closeWindow(win = BrowserWindow.getFocusedWindow()) {
  if (win && win.webContents === bar.page()) bar.hide();
  else win?.close();
}

const menu = () =>
  Menu.buildFromTemplate(
    appMenu(
      app.name,
      {
        newChat,
        home: () => visit(pages.home),
        inbox: () => visit(pages.inbox),
        settings: () => visit(pages.settings),
        search() {
          raise();
          void tell("search");
        },
        address: () => void tell("address"),
        sidebar: () => void tell("toggle-sidebar"),
        // Without a window there is no row to add one to.
        tab: (which) => (which === "new" && !hub ? newChat() : void tell("tab", which)),
        closeTab: () => void closeTab(),
        closeWindow: () => closeWindow(),
        // The page the person is in: the Browser's, or the web app's.
        reload: () => browser.reloaded() || noAnswer?.again() || hub?.webContents.reload(),
      },
      !app.isPackaged,
    ),
  );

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
  if (started && !hub) createWindow();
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

void app.whenReady().then(async () => {
  // Before the first window, so that its first frame is right.
  wearLook();
  const s = session.defaultSession;
  s.setUserAgent(userAgent(s.getUserAgent(), app.getVersion()));
  s.setPermissionRequestHandler((_page, permission, grant, details) =>
    grant(permits(permission, details.requestingUrl, origin)),
  );
  s.setPermissionCheckHandler((_page, permission, requestingOrigin) =>
    permits(permission, requestingOrigin, origin),
  );
  Menu.setApplicationMenu(menu());
  app.dock?.setMenu(Menu.buildFromTemplate([{ label: "Main Chat", click: newChat }]));
  serveThisMac({
    isWebApp,
    isBar,
    window: () => hub,
    windowNow: windowLooks,
    onButtons(at) {
      buttons = at;
      standButtons();
    },
    onWorkspace: link.setFolder,
    onShortcut: quickAsk,
    browser,
    bar,
  });
  listenForShortcut(quickAsk);
  app.on("will-quit", () => globalShortcut.unregisterAll());
  drawTray("signed_out");
  // The window that opens is the one for that. The keychain may ask the person something first.
  await within(1_000, serveHubChats());
  // Only the built app: from `pnpm start` this would register Electron itself.
  if (app.isPackaged) app.setAsDefaultProtocolClient("oryxa");
  started = true;
  if (waiting) handleDeepLink(waiting);
  // A click on the icon may have opened it already.
  else if (!hub) createWindow();
  if (app.isPackaged && built.updateFeed) selfUpdate(built.updateFeed);
});
