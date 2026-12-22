// What the app uses on this Mac, and the answers to the web app's Settings → This Mac
// (mac-preload.ts). Every answer is safe for a page from the network to ask for: it reads the state
// of the person's Claude, and opens what they would open themselves.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, ipcMain, shell, type WebFrameMain } from "electron";
import { claude as claudeDriver } from "./local/claude.ts";

/** The person's Claude. One for the app, so every window knows when its plan is used up. */
export const claude = claudeDriver();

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
  handle("claude", () => claude.check());
  handle("sign-in", async () => {
    await claude.signIn();
    return claude.check();
  });
  handle("open-workspace", openWorkspace);
  handle("opens-at-login", () => app.getLoginItemSettings().openAtLogin);
  handle("open-at-login", (on) => app.setLoginItemSettings({ openAtLogin: on === true }));
}
