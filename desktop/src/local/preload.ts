// The local agent page's only door to the Mac. Its page is the app's own file, never the web app's
// (window.ts), and main checks every call again.
import { contextBridge, ipcRenderer } from "electron";
import type { AgentEvent, Attached } from "./agent.ts";
import type { Answers, App, Check } from "./driver.ts";

const bridge = {
  check: (app: App): Promise<Check> => ipcRenderer.invoke("local:check", app),
  signIn: (app: App): Promise<void> => ipcRenderer.invoke("local:sign-in", app),
  /** `to` answers this message. Both stay open, so it can change at any message. */
  send: (to: App, text: string, files: Attached[]): Promise<void> =>
    ipcRenderer.invoke("local:send", to, text, files),
  /** Yes or no to a question, or the answers to a choice; false to a choice is "rather not say". */
  answer: (id: string, answer: boolean | Answers): Promise<void> =>
    ipcRenderer.invoke("local:answer", id, answer),
  stop: (): Promise<void> => ipcRenderer.invoke("local:stop"),
  reset: (): Promise<void> => ipcRenderer.invoke("local:reset"),
  openFolder: (): Promise<void> => ipcRenderer.invoke("local:open-folder"),
  onEvent: (listener: (event: AgentEvent) => void) => {
    const heard = (_: unknown, event: AgentEvent) => listener(event);
    ipcRenderer.on("local:event", heard);
    return () => {
      ipcRenderer.removeListener("local:event", heard);
    };
  },
};
export type Bridge = typeof bridge;

contextBridge.exposeInMainWorld("localAgent", bridge);
