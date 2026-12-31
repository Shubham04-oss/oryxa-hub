// Preload for the trusted Electron approval sheet (desktop/src/approval-sheet.ts). Sandboxed and
// isolated to one local modal window; only reads the question for this sheet and sends the yes/no.
import { contextBridge, ipcRenderer } from "electron";

export type ApprovalSheetPayload = {
  what: string;
  detail: string;
  lastsLabel: string;
  tool?: string;
  blockedPath?: string;
  reason?: string;
  warning?: string;
  agentId?: string;
  defaultToNo: boolean;
  tooLarge: boolean;
  stats: string;
};

contextBridge.exposeInMainWorld("approvalSheet", {
  load: (): Promise<ApprovalSheetPayload> => ipcRenderer.invoke("approval:load"),
  /** Once it has been up long enough for a click on Allow to be meant for it (`ARM_MS`). */
  onArmed: (then: () => void): void => void ipcRenderer.once("approval:armed", () => then()),
  decide: (allow: boolean): void => ipcRenderer.send("approval:decide", Boolean(allow)),
});
