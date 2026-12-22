// What the Mac app needs from an AI app installed on this Mac. One driver per AI app: the window
// and the conversation know only this, so the next app (Codex) is one more file beside claude.ts.

/** Whether the AI app can answer, found out without sending it a prompt. */
export type Status = "ready" | "not_installed" | "too_old" | "signed_out";

/** Why a turn ended. `limit` is the person's own plan used up. */
export type End = "done" | "stopped" | "limit" | "signed_out" | "failed";

/** What the agent did, for the row under its reply. */
export type Call = { id: string; kind: "command" | "read" | "write" | "search"; text: string };

/** Something the agent may do only with the person's yes, shown in full. */
export type Question = { what: string; detail: string };

export type TurnEvent =
  | { type: "text"; text: string }
  | { type: "call"; call: Call }
  | { type: "called"; id: string; outcome: "done" | "failed" | "refused" }
  /** The reply is over. `until` is when a used-up plan comes back. */
  | { type: "end"; end: End; until?: string };

export type Opening = {
  /** The workspace: the one folder the agent may read and change without asking. */
  folder: string;
  emit: (event: TurnEvent) => void;
  /** Asks the person. No answer is a no. */
  ask: (question: Question) => Promise<boolean>;
};

/**
 * One conversation. What the agent does arrives as events, and it may speak unasked: when something
 * it left running finishes, say.
 */
export type Session = {
  send: (text: string) => void;
  /** Cuts the reply short. What it left running on purpose, such as a server, goes on. */
  stop: () => void;
  /** Ends the conversation and everything it left running. Nothing is emitted after. */
  close: () => void;
};

export type Driver = {
  check: () => Promise<Status>;
  /** Opens the AI app's own sign-in. Its login stays its own: we never read, copy or send it. */
  signIn: () => Promise<void>;
  open: (opening: Opening) => Session;
};
