// The small window under the menu bar's icon. It shows the web app's own page for it (`barPage`), as the
// person signed in to the web app, on the Mac's frost; the page says how high it is, and what to open.
import { join } from "node:path";
import { app, BrowserWindow, nativeTheme, type Rectangle, screen, shell } from "electron";
import { within } from "./local/common.ts";
import { barPage, barPlace, isBarPage, pageAt, route } from "./rules.ts";

/** The click on the icon that hides the window, by taking its focus, is not one that opens it again. */
const SAME_CLICK_MS = 250;
/** Its page has drawn itself. One that hangs shows all the same. */
const drawn = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))";
const DRAWS_MS = 250;

export type MenuBar = ReturnType<typeof menuBar>;

export function menuBar({
  origin,
  icon,
  open,
}: {
  /** The web app's own. */
  origin: string;
  /** Where the icon is, while there is one. */
  icon: () => Rectangle | undefined;
  /** Shows one of the web app's pages in its own window, or without one that window as it was left. */
  open: (path?: string) => void;
}) {
  let win: BrowserWindow | undefined;
  /** As high as its page is, in that page's pixels; undefined until it said so, as an older one never does. */
  let height: number | undefined;
  let hiddenAt = Number.NEGATIVE_INFINITY;
  /** Out of sight it draws nothing, so what it would open with is empty, or in the look of before. */
  let isStale = true;
  nativeTheme.on("updated", () => {
    isStale = true;
  });

  function hide() {
    if (!win?.isVisible()) return;
    hiddenAt = performance.now();
    win.hide();
  }

  function show(made: BrowserWindow) {
    if (isStale) {
      made.setOpacity(0);
      void within(DRAWS_MS, made.webContents.executeJavaScript(drawn))
        .catch(() => undefined)
        .then(() => made.isDestroyed() || made.setOpacity(1));
    }
    isStale = false;
    made.show();
    made.webContents.focus();
  }

  function close() {
    const old = win;
    win = undefined;
    height = undefined;
    // Not from within one of its own events, which may be what called this.
    if (old) setImmediate(() => old.isDestroyed() || old.destroy());
  }

  /** Another page than its own is one for the app's window. */
  function leave(url: string) {
    // Nobody saw it, as when their sign-in ran out: only someone who is there is taken elsewhere.
    const isSeen = win?.isVisible();
    hide();
    close();
    if (!isSeen) return;
    go(url);
    load();
  }
  function go(url: string) {
    const to = route(url, origin);
    if (to === "window") open(url.slice(origin.length));
    if (to === "browser") void shell.openExternal(url);
  }

  /**
   * Has the page ready before it is asked for, so that it is there at once.
   * ponytail: it stays as it was loaded until the app ends or they sign out, as the app's own window does.
   */
  function load() {
    if (win) return;
    const made = new BrowserWindow({
      ...{ width: 372, height: 480, show: false, title: "Oryxa Hub" },
      // Else its page takes itself for one that is there to see until it was shown once, and asks the hub
      // for news every few seconds.
      paintWhenInitiallyHidden: false,
      ...{ frame: false, resizable: false, movable: false, minimizable: false, maximizable: false },
      ...{ fullscreenable: false, hiddenInMissionControl: true, alwaysOnTop: true },
      // Takes the keys and leaves the app that the person is in where it is, over full screen too.
      type: process.platform === "darwin" ? "panel" : undefined,
      vibrancy: "popover",
      // It is only there while it is in use.
      visualEffectState: "active",
      backgroundColor: "#00000000",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        preload: join(app.getAppPath(), "dist", "mac-preload.cjs"),
      },
    });
    win = made;
    isStale = true;
    made.setAlwaysOnTop(true, "pop-up-menu");
    made.on("blur", hide);
    made.on("closed", () => {
      if (win === made) close();
    });
    const page = made.webContents;
    page.setWindowOpenHandler(({ url }) => {
      hide();
      go(url);
      return { action: "deny" };
    });
    page.on("before-input-event", (event, { type, key, isComposing }) => {
      if (type !== "keyDown" || key !== "Escape" || isComposing) return;
      event.preventDefault();
      hide();
    });
    const stay = (event: { preventDefault: () => void }, url: string) => {
      if (isBarPage(url, origin)) return;
      event.preventDefault();
      leave(url);
    };
    page.on("will-navigate", (event) => stay(event, event.url));
    page.on("will-redirect", (event) => event.isMainFrame && stay(event, event.url));
    page.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame && !isBarPage(url, origin)) leave(url);
    });
    // Loaded anew, it says again how high it is.
    page.on("did-navigate", () => {
      height = undefined;
    });
    // The next click tries again.
    page.on("did-fail-load", (_event, _code, _why, _url, isMainFrame) => {
      if (isMainFrame) close();
    });
    page.on("render-process-gone", close);
    page.loadURL(origin + barPage).catch(() => undefined);
  }

  function place() {
    if (!win || height === undefined) return;
    const at = icon();
    const seen = at && at.width > 0 ? at : undefined;
    const on = screen.getDisplayNearestPoint(seen ?? screen.getCursorScreenPoint());
    win.setBounds(barPlace(seen, height, on.workArea, win.webContents.getZoomFactor()));
  }

  return {
    load,
    close,
    hide,
    /** Its window's own page, for whoever checks where a request came from. */
    page: () => win?.webContents,
    /** Opens or hides it. False when its page is not there to show: the caller does something else. */
    toggle(): boolean {
      if (!win || height === undefined) {
        load();
        return false;
      }
      if (win.isVisible()) hide();
      else if (performance.now() - hiddenAt > SAME_CLICK_MS) {
        place();
        show(win);
      }
      return true;
    },
    /** Its page is so high now. */
    fit(value: unknown) {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
        throw new Error("not a height");
      height = value;
      place();
    },
    /** Opens one of the web app's pages in the app's own window, or only that window. */
    open(path: unknown) {
      const url = path === undefined ? origin : pageAt(path, origin);
      if (!url) throw new Error("not a page of the web app");
      hide();
      if (path === undefined) open();
      else go(url);
    },
  };
}
