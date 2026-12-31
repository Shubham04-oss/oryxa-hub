// What the frame knows of this moment, for the pages inside it: whose turns run, what waits for the person,
// how each agent stands, and their chats.
import { createContext, useContext } from "react";
import type { AgentView } from "./agents.tsx";
import type { ChatSummary } from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import type { AgentState } from "./ui.tsx";

export type Now = {
  /** Unset until the hub has answered. */
  frame?: Frame;
  /** Their conversations, newest first; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  stateOf(agent: AgentView): AgentState;
  /** False when the hub did not answer. The frame says so over the page, and asks again by itself. */
  reachable: boolean;
};

const NowContext = createContext<Now>({ stateOf: () => "Idle", reachable: true });
export const NowProvider = NowContext.Provider;
export const useNow = () => useContext(NowContext);
