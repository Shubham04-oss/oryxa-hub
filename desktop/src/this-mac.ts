// What the app uses on this Mac, and the answers to the web app's Settings → This Mac
// (mac-preload.ts). Every answer is safe for a page from the network to ask for: it reads the state
// of the person's Claude and Codex, and opens what they would open themselves.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, ipcMain, shell, type WebFrameMain } from "electron";
import { claude } from "./local/claude.ts";
import { codex } from "./local/codex.ts";
import type { App, Driver } from "./local/driver.ts";

/** The person's AI apps. One each for the app, so every window knows when a plan is used up. */
export const drivers: Record<App, Driver> = {
  claude: claude(),
  codex: codex(join(app.getPath("userData"), "codex")),
};

/** The one a page named, which could be anything. */
export function driverOf(name: unknown): Driver {
  if (name !== "claude" && name !== "codex") throw new Error("no such app");
  return drivers[name];
}

/** Everything the local agent makes. A folder of the person's own, so it outlives the app. */
export const workspace = join(homedir(), "Oryxa", "Workspace");

export async function openWorkspace() {
  await mkdir(workspace, { recursive: true });
  await shell.openPath(workspace);
}

/** `isWebApp` says whether a frame is the web app's own page, in its own window. */
export function serveThisMac(isWebApp: (frame: WebFrameMain | null) => boolean) {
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
  handle("open-workspace", openWorkspace);
  handle("opens-at-login", () => app.getLoginItemSettings().openAtLogin);
  handle("open-at-login", (on) => app.setLoginItemSettings({ openAtLogin: on === true }));
}
