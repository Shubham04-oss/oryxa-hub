// What the Mac app needs from an AI app installed on this Mac. One driver per AI app: the window
// and the conversation know only this: claude.ts, codex.ts.

import type { PictureType } from "../../../agent/lib/mac-link.ts";
import type {
  MacPrompt,
  MacPromptOutcome,
  MacStatus,
} from "../../../agent/lib/mac-prompt-schema.ts";

/** The AI apps the agent can run on. The person picks one for each message. */
export type App = "claude" | "codex";

/** Whether the AI app can answer, found out without sending it a prompt. */
export type Status = "ready" | "not_installed" | "too_old" | "signed_out" | "limit";

/** `plan` is the person's own, such as "Max". `until` is when a used-up one comes back. */
export type Check = { status: Status; plan?: string; until?: string };

/** A model the AI app can answer with, by the app's own name for it. */
export type Model = {
  id: string;
  name: string;
  /** How long it may think, from the least to the most; empty where that can't be picked. */
  efforts: string[];
};

/** `used` from 0 to 100, and when it starts again. */
export type PlanPart = { used: number; until?: string };
export type PlanUse = {
  session?: PlanPart;
  week?: PlanPart;
  /** The week of one model alone, where the plan counts it apart. */
  models?: (PlanPart & { name: string })[];
  /** When the app said so. */
  at: string;
};

/** What the person picked for one message. What is left out is the app's own default. */
export type Pick = { model?: string; effort?: string };

/** One that the person sent, for the model to see. The AI app makes it as small as its model needs. */
export type Picture = { type: PictureType; data: Uint8Array };

/** Why a turn ended. `limit` is the person's own plan used up; `off`, that it never began. */
export type End = "done" | "stopped" | "limit" | "signed_out" | "failed" | "off";

/**
 * What the agent did, for the row under its reply. `search` and `read` are of the workspace, and
 * `tool` is any other tool.
 */
export type Call = {
  id: string;
  kind: "command" | "read" | "write" | "search" | "web" | "page" | "tool";
  text: string;
};

/** Something the agent may do only with the person's yes, shown in full, and how long a yes lasts. */
export type Question = {
  what: string;
  detail: string;
  lasts: "once" | "conversation";
  /** Tool name when known, for the waiting banner and approval sheet header. */
  tool?: string;
  /** File path outside allowed directories that triggered the ask, if any. */
  blockedPath?: string;
  /** Why the SDK escalated this call (sanitized plain text). */
  reason?: string;
  /** Extra warning (e.g. symlink escape or protected file). */
  warning?: string;
  /** Must not be approvable with a single accidental keypress. */
  defaultToNo?: boolean;
  /** Must not offer any persistent "always allow" affordance. */
  suppressAlwaysAllow?: boolean;
  /** Subagent id when a child agent initiated the request. */
  agentId?: string;
};

/** Something the agent wants the person to decide. They may also answer in their own words. */
export type Choice = {
  question: string;
  header?: string;
  options: { label: string; description: string; preview?: string }[];
  /** More than one may be picked. */
  many: boolean;
};

/** The person's answer to each question, by the question's own words. */
export type Answers = Record<string, string>;

/** The agent as its person set it up on the hub. */
export type Agent = {
  /** Its name, job and instructions, and who the person is, in the words its model reads. */
  about: string;
  permission: "ask" | "do_anything";
  /** Off: it takes no new message. */
  paused: boolean;
};

export type TurnEvent =
  | { type: "text"; text: string }
  | { type: "call"; call: Call }
  | { type: "called"; id: string; outcome: "done" | "failed" | "refused" }
  | { type: "status"; status: MacStatus }
  /** The reply is over. `until` is when a used-up plan comes back; `reason`/`detail` explain failures. */
  | { type: "end"; end: End; until?: string; reason?: string; detail?: string };

/** What a hub tool answered, in words for the model. `picture` is of a screen, as base64 JPEG. */
export type Answer = { output: string; isError: boolean; picture?: string };

/**
 * One of the hub's own tools. It runs there, with the hub's approvals and the person's connections:
 * the AI app gets its name, what it takes and what it answers, and nothing to sign in with.
 */
export type HubTool = {
  name: string;
  description: string;
  /** A JSON Schema, passed on as it is. */
  inputSchema: Record<string, unknown>;
  /** Never rejects. Once `signal` is aborted, nobody waits for the answer. */
  run: (input: unknown, signal: AbortSignal) => Promise<Answer>;
};

export type Opening = {
  /** The workspace: the one folder the agent may read and change without asking. */
  folder: string;
  emit: (event: TurnEvent) => void;
  /** Asks the person on this Mac (trusted local UI). No answer or abort is a no. */
  ask: (question: Question, signal?: AbortSignal) => Promise<boolean>;
  /** Lets the person decide (legacy / Codex). Undefined when they would rather not. */
  choose: (choices: Choice[]) => Promise<Answers | undefined>;
  /**
   * Live-parked interactive prompt (AskUserQuestion, ExitPlanMode, MCP Elicitation, CLI User Dialog).
   * Resolves when the person answers on the hub/web app, or when `signal` aborts.
   */
  prompt?: (
    prompt: MacPrompt,
    text: string,
    signal?: AbortSignal,
  ) => Promise<MacPromptOutcome | undefined>;
  /** Whether a plan shown now would find someone to approve it. Without it: whenever `prompt` is there. */
  takesPlans?: () => boolean;
  /** The hub's tools, as they are at this message. None in the app's own window. */
  tools?: () => readonly HubTool[];
  /** Its commands and files are the cloud computer's, by the hub's tools: it gets none of this Mac's. */
  cloud?: boolean;
};

export type { MacPrompt, MacPromptOutcome, MacStatus };

/**
 * One conversation. What the agent does arrives as events, and it may speak unasked: when something
 * it left running finishes, say.
 */
export type Session = {
  /**
   * May come while a reply is still being written: the agent reads it and carries on from there.
   * `before` goes ahead of the text and is not the person's own words. A pick is for this message: one
   * the app does not have is its default, and it says so. `pictures` come after the text, in its order.
   */
  send: (
    text: string,
    agent: Agent,
    before?: string,
    pick?: Pick,
    pictures?: readonly Picture[],
  ) => void;
  /** Cuts the reply short. What it left running on purpose, such as a server, goes on. */
  stop: () => void;
  /** Ends the conversation and everything it left running. Nothing is emitted after. */
  close: () => void;
};

/** A short question for a small model. The answer is JSON by this schema, which has no `$schema`. */
export type SmallAsk = {
  /** What the person set; without it, or once it is gone, the app's own small one. */
  model?: string;
  system: string;
  /** JSON, in which nothing stands for a file or a skill (link.ts). */
  text: string;
  schema: Record<string, unknown>;
};

export type Driver = {
  check: () => Promise<Check>;
  /** Opens the AI app's own sign-in. Its login stays its own: we never read, copy or send it. */
  signIn: () => Promise<void>;
  /** What it can answer with, its default first; none while it can't say. Uses nothing of the plan. */
  models?: () => Promise<Model[]>;
  /** What is used of the person's plan, as the app itself says it. */
  usage?: () => Promise<PlanUse | null>;
  /**
   * Asks a small model on the person's plan, with no tool and kept nowhere. Never rejects: undefined when
   * nothing came. Never a dearer model than the one set.
   */
  small?: (ask: SmallAsk) => Promise<unknown>;
  /** Its conversations keep the hub tools they began with: others need a new conversation. */
  keepsTools?: true;
  open: (opening: Opening) => Session;
};
