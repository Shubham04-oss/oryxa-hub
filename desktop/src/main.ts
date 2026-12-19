import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, type Event, Menu, session, shell } from "electron";
import { permits, route, userAgent, webOrigin } from "./rules.ts";

// A built app shows the origin `dist:mac` wrote into its package.json; HUB_WEB_ORIGIN is for
// `pnpm start` only, so nothing in the environment can point a built app elsewhere.
const built: { hubWebOrigin?: string } = JSON.parse(
  readFileSync(join(app.getAppPath(), "package.json"), "utf8"),
);
const origin = webOrigin(app.isPackaged ? built.hubWebOrigin : process.env.HUB_WEB_ORIGIN);

/** Follows `route`: the web app's pages load here, other web pages open in the default browser. */
function open(event: Event, url: string) {
  const to = route(url, origin);
  if (to === "window") return;
  event.preventDefault();
  // route lets only http and https reach the browser
  if (to === "browser") void shell.openExternal(url);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 800,
    minHeight: 600,
    show: false,
    title: "Oryxa Hub",
    // The window buttons sit over the web app's header; it makes room for them when it sees
    // OryxaHubMac/ in the user agent (rules.ts).
    titleBarStyle: "hiddenInset",
    // No preload: the page is the web app and needs nothing from the Mac.
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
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

  win.once("ready-to-show", () => win.show());
  void win.loadURL(origin);
}

// A Mac app stays open with its window closed; clicking it in the Dock opens a new one.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

void app.whenReady().then(() => {
  const s = session.defaultSession;
  s.setUserAgent(userAgent(s.getUserAgent(), app.getVersion()));
  s.setPermissionRequestHandler((_page, permission, grant, details) =>
    grant(permits(permission, details.requestingUrl, origin)),
  );
  s.setPermissionCheckHandler((_page, permission, requestingOrigin) =>
    permits(permission, requestingOrigin, origin),
  );
  // Help keeps only the search field macOS adds to it.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: "appMenu" },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
      { role: "help", submenu: [] },
    ]),
  );
  createWindow();
});
