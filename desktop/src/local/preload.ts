// The local agent page's only door to the Mac. Its page is the app's own file, never the web app's
// (window.ts), and main checks every call again.
import { contextBridge, ipcRenderer } from "electron";
import type { AgentEvent } from "./agent.ts";
import type { Status } from "./driver.ts";

const bridge = {
  status: (): Promise<Status> => ipcRenderer.invoke("local:status"),
  signIn: (): Promise<void> => ipcRenderer.invoke("local:sign-in"),
  send: (text: string): Promise<void> => ipcRenderer.invoke("local:send", text),
  answer: (id: string, yes: boolean): Promise<void> => ipcRenderer.invoke("local:answer", id, yes),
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
