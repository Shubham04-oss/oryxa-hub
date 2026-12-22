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
  | { type: "called"; id: string; outcome: "done" | "failed" | "refused" };

/** `until` is when a used-up plan comes back; `conversation` is what the next turn carries on. */
export type Result = { end: End; until?: string; conversation?: string };

export type Turn = {
  text: string;
  /** The workspace: the one folder the agent may read and change without asking. */
  folder: string;
  /** The conversation to carry on, from an earlier turn's result. */
  conversation?: string;
  signal: AbortSignal;
  emit: (event: TurnEvent) => void;
  /** Asks the person. No answer is a no. */
  ask: (question: Question) => Promise<boolean>;
};

export type Driver = {
  check: () => Promise<Status>;
  /** Opens the AI app's own sign-in. Its login stays its own: we never read, copy or send it. */
  signIn: () => Promise<void>;
  /** Runs one turn. It resolves only once the AI app has stopped working. */
  run: (turn: Turn) => Promise<Result>;
};
