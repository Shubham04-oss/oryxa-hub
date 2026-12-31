// Trusted scrollable modal approval sheet for Mac sandbox-escape prompts (Bash outside sandbox,
// Write/Edit outside workspace, SandboxNetworkAccess). Runs exclusively in Electron's main process
// so the remote web app can neither open nor answer it (docs/auth.md §3.10).
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { app, BrowserWindow, nativeTheme } from "electron";
import { ARM_MS, approvalSheetHtml, approvalViewModel } from "./approval-view.ts";
import type { Question } from "./local/driver.ts";

/**
 * Displays a trusted, scrollable modal approval sheet attached to `parent` and resolves `true` ONLY
 * when the person explicitly clicks Allow inside this sheet. Closing, Escape, crash, parent close,
 * or `closed` aborting resolves `false` immediately.
 */
export function showApprovalSheet(
  parent: BrowserWindow,
  question: Question,
  closed: AbortSignal,
): Promise<boolean> {
  if (closed.aborted || parent.isDestroyed()) return Promise.resolve(false);
  const view = approvalViewModel(question);
  const nonce = randomBytes(16).toString("base64");
  const html = approvalSheetHtml(nonce);

  return new Promise<boolean>((resolve) => {
    const sheet = new BrowserWindow({
      parent,
      modal: true,
      show: false,
      width: 580,
      height: 460,
      minWidth: 420,
      minHeight: 300,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: "Approval Required",
      // The page's own, so that nothing else shows before it.
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1e" : "#f5f5f6",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        // Ephemeral in-memory partition isolated from session.defaultSession cookies/storage.
        partition: "approval-sheet",
        preload: join(app.getAppPath(), "dist", "approval-preload.cjs"),
      },
    });
    const wc = sheet.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (event) => event.preventDefault());
    wc.on("will-redirect", (event) => event.preventDefault());

    let done = false;
    let armed = false;
    const finish = (allow: boolean) => {
      if (done) return;
      done = true;
      closed.removeEventListener("abort", onAbort);
      if (!parent.isDestroyed()) parent.removeListener("closed", onAbort);
      if (!sheet.isDestroyed()) sheet.destroy();
      resolve(!view.tooLarge && allow);
    };
    const onAbort = () => finish(false);

    // Scoped strictly to this sheet's own webContents IPC (unreachable by any other window/view).
    wc.ipc.handle("approval:load", () => view);
    wc.ipc.on("approval:decide", (_event, allow: unknown) => {
      if (allow === true && !armed) return;
      finish(allow === true);
    });
    // Fail-closed main-process Escape fallback so a wedged/failed renderer can never trap the modal.
    wc.on("before-input-event", (_event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") finish(false);
    });
    wc.on("render-process-gone", onAbort);
    wc.on("did-fail-load", onAbort);
    sheet.on("unresponsive", onAbort);
    parent.once("closed", onAbort);
    closed.addEventListener("abort", onAbort, { once: true });
    sheet.on("closed", () => finish(false));
    sheet.once("ready-to-show", () => {
      if (done || sheet.isDestroyed() || parent.isDestroyed()) return finish(false);
      sheet.show();
      setTimeout(() => {
        if (done || sheet.isDestroyed()) return;
        armed = true;
        wc.send("approval:armed");
      }, ARM_MS);
    });

    void sheet
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch(() => finish(false));
  });
}
