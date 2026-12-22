// The local agent's window. Its page is bundled with the app and talks to main through a preload.
// The web app's window gets neither: a page from the network must never reach a shell on this Mac.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, type IpcMainInvokeEvent, ipcMain, shell } from "electron";
import { minSize, route } from "../rules.ts";
import { type LocalAgent, localAgent } from "./agent.ts";
import { claude } from "./claude.ts";

/** Everything the local agent makes. A folder of the person's own, so it outlives the app. */
export const workspace = join(homedir(), "Oryxa", "Workspace");

let win: BrowserWindow | undefined;
let agent: LocalAgent | undefined;

export function openLocalAgent() {
  if (win) return win.show();
  const opened = new BrowserWindow({
    width: 820,
    height: 760,
    minWidth: 480,
    minHeight: minSize.height,
    show: false,
    title: "Agent on This Mac",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 15 },
    vibrancy: "sidebar",
    visualEffectState: "followWindow",
    backgroundColor: "#00000000",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(app.getAppPath(), "dist", "preload.cjs"),
      // Its own, in memory: nothing here needs the web app's cookies, or to be kept.
      partition: "local-agent",
    },
  });
  win = opened;
  const page = opened.webContents;
  const mine = localAgent(claude(), workspace, (event) => {
    if (!page.isDestroyed()) page.send("local:event", event);
  });
  agent = mine;

  // Links in a reply open in the browser; the window itself never leaves its page.
  page.setWindowOpenHandler(({ url }) => {
    if (route(url, "") === "browser") void shell.openExternal(url);
    return { action: "deny" };
  });
  page.on("will-navigate", (event) => event.preventDefault());
  page.session.setPermissionRequestHandler((_page, _permission, grant) => grant(false));
  page.session.setPermissionCheckHandler(() => false);
  // A page that loads again starts empty, so its conversation does too.
  page.on("did-finish-load", () => mine.reset());
  opened.once("ready-to-show", () => opened.show());
  opened.on("closed", () => {
    // Nobody is left to answer it or to see what it does.
    mine.reset();
    win = undefined;
    agent = undefined;
  });
  void opened.loadFile(join(app.getAppPath(), "dist", "page", "index.html"));
}

/** Answers the page's calls, and only its page's: any other sender is refused. */
export function serveLocalAgent() {
  const handle = (channel: string, act: (agent: LocalAgent, ...args: unknown[]) => unknown) =>
    ipcMain.handle(`local:${channel}`, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!win || !agent || event.senderFrame !== win.webContents.mainFrame)
        throw new Error("not the local agent's page");
      return act(agent, ...args);
    });
  handle("status", (a) => a.status());
  handle("sign-in", (a) => a.signIn());
  handle("send", (a, text) => {
    if (typeof text === "string" && text.trim()) return a.send(text);
  });
  handle("answer", (a, id, yes) => {
    if (typeof id === "string") a.answer(id, yes === true);
  });
  handle("stop", (a) => a.stop());
  handle("reset", (a) => a.reset());
  handle("open-folder", async () => {
    await mkdir(workspace, { recursive: true });
    await shell.openPath(workspace);
  });
}
