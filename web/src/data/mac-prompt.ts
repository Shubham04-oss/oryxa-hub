// Zero-dependency web wire types and helpers for live-parked interactive prompts and live turn
// status from the person's Mac (matching agent/lib/mac-prompt-schema.ts without importing zod).
import type { Ticket } from "./inbox.ts";

/** Internal workflow tool that bridges live-parked Mac prompts through eve's interaction system. */
export const MAC_PROMPT_TOOL = "mac_prompt";
/** Session-scoped data part emitted while a Mac turn runs (compacting, retrying, waiting on Mac). */
export const MAC_STATUS_DATA = "mac-status";
/** Marker distinguishing structured JSON prompt answers from plain-text chat replies. */
export const MAC_PROMPT_WIRE_TAG = "__oryxa_prompt__";
/** The most characters the hub takes in one answer or field, and in what they want changed in a plan. */
export const MOST_ANSWER = 10_000;
export const MOST_FEEDBACK = 8_000;

export type MacQuestionOption = {
  label: string;
  description: string;
  preview?: string;
  /** Read out of the preview by the hub, which has checked it. */
  ticket?: Ticket;
};

export type MacQuestion = {
  question: string;
  header?: string;
  options: readonly MacQuestionOption[];
  many: boolean;
};

export type MacPrompt =
  | {
      kind: "question";
      questions: readonly MacQuestion[];
      previewFormat?: "markdown" | "html";
      tracksUnanswered?: boolean;
    }
  | {
      kind: "plan";
      plan?: string;
      allowedPrompts?: readonly { tool: string; prompt: string }[];
    }
  | {
      kind: "elicitation";
      serverName: string;
      message: string;
      mode: "form" | "url";
      url?: string;
      elicitationId?: string;
      title?: string;
      displayName?: string;
      description?: string;
      requestedSchema?: Record<string, unknown>;
      propertyOrder?: readonly string[];
    }
  | {
      kind: "dialog";
      dialogKind: string;
      title: string;
      message: string;
      payload: Record<string, unknown>;
      options: readonly { id: string; label: string; description?: string }[];
    };

export type MacStatus =
  | { kind: "waiting_on_mac"; what: string; tool?: string }
  | { kind: "compacting" }
  | { kind: "retrying"; attempt: number; maxRetries: number; delayMs?: number }
  | {
      kind: "tool_progress";
      step: string;
      tool: string;
      elapsedSeconds: number;
      description?: string;
    }
  | { kind: "rate_limit_warning"; resetsAt?: string }
  | { kind: "permission_denied"; tool: string; reason: string }
  | { kind: "notice"; level: "info" | "notice" | "suggestion" | "warning"; text: string }
  | { kind: "mode"; permissionMode: string }
  | {
      kind: "tasks";
      tasks: readonly { id: string; description: string; status: string; taskType?: string }[];
    }
  | { kind: "clear" };

export type MacPromptWireAnswer =
  | {
      [MAC_PROMPT_WIRE_TAG]: 1;
      kind: "question";
      skipped?: true;
      answers?: Record<string, string>;
      annotations?: Record<string, { notes?: string }>;
    }
  | {
      [MAC_PROMPT_WIRE_TAG]: 1;
      kind: "plan";
      decision: "approve" | "reject";
      mode?: "acceptEdits" | "default";
      feedback?: string;
    }
  | {
      [MAC_PROMPT_WIRE_TAG]: 1;
      kind: "elicitation";
      action: "accept" | "decline" | "cancel";
      content?: Record<string, string | number | boolean | string[]>;
    }
  | {
      [MAC_PROMPT_WIRE_TAG]: 1;
      kind: "dialog";
      behavior: "completed" | "cancelled";
      optionId?: string;
      optionLabel?: string;
    };

export const encodeMacPromptAnswer = (answer: MacPromptWireAnswer): string =>
  JSON.stringify(answer);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isQuestionOption = (value: unknown): value is MacQuestionOption =>
  isRecord(value) &&
  typeof value.label === "string" &&
  typeof value.description === "string" &&
  (value.preview === undefined || typeof value.preview === "string");

const isQuestion = (value: unknown): value is MacQuestion =>
  isRecord(value) &&
  typeof value.question === "string" &&
  (value.header === undefined || typeof value.header === "string") &&
  typeof value.many === "boolean" &&
  Array.isArray(value.options) &&
  value.options.every(isQuestionOption);

/** Extracts a validated `MacPrompt` from a `mac_prompt` tool call's input (or a bare prompt). */
export function macPromptIn(input: unknown): MacPrompt | undefined {
  if (!isRecord(input)) return undefined;
  const raw = isRecord(input.prompt) ? input.prompt : input;
  switch (raw.kind) {
    case "question": {
      if (!Array.isArray(raw.questions) || !raw.questions.length) return undefined;
      if (!raw.questions.every(isQuestion)) return undefined;
      const previewFormat =
        raw.previewFormat === "markdown" || raw.previewFormat === "html"
          ? raw.previewFormat
          : undefined;
      return {
        kind: "question",
        questions: raw.questions,
        ...(previewFormat && { previewFormat }),
        ...(typeof raw.tracksUnanswered === "boolean" && {
          tracksUnanswered: raw.tracksUnanswered,
        }),
      };
    }
    case "plan": {
      const plan = typeof raw.plan === "string" ? raw.plan : undefined;
      const allowedPrompts = Array.isArray(raw.allowedPrompts)
        ? raw.allowedPrompts.filter(
            (item): item is { tool: string; prompt: string } =>
              isRecord(item) && typeof item.tool === "string" && typeof item.prompt === "string",
          )
        : undefined;
      return {
        kind: "plan",
        ...(plan !== undefined && { plan }),
        ...(allowedPrompts?.length ? { allowedPrompts } : {}),
      };
    }
    case "elicitation": {
      if (
        typeof raw.serverName !== "string" ||
        typeof raw.message !== "string" ||
        (raw.mode !== "form" && raw.mode !== "url")
      )
        return undefined;
      return {
        kind: "elicitation",
        serverName: raw.serverName,
        message: raw.message,
        mode: raw.mode,
        ...(typeof raw.url === "string" && { url: raw.url }),
        ...(typeof raw.elicitationId === "string" && { elicitationId: raw.elicitationId }),
        ...(typeof raw.title === "string" && { title: raw.title }),
        ...(typeof raw.displayName === "string" && { displayName: raw.displayName }),
        ...(typeof raw.description === "string" && { description: raw.description }),
        ...(isRecord(raw.requestedSchema) && { requestedSchema: raw.requestedSchema }),
        ...(Array.isArray(raw.propertyOrder) &&
          raw.propertyOrder.every((k): k is string => typeof k === "string") && {
            propertyOrder: raw.propertyOrder,
          }),
      };
    }
    case "dialog": {
      if (
        typeof raw.dialogKind !== "string" ||
        typeof raw.title !== "string" ||
        typeof raw.message !== "string" ||
        !Array.isArray(raw.options)
      )
        return undefined;
      const options = raw.options.filter(
        (opt): opt is { id: string; label: string; description?: string } =>
          isRecord(opt) &&
          typeof opt.id === "string" &&
          typeof opt.label === "string" &&
          (opt.description === undefined || typeof opt.description === "string"),
      );
      return {
        kind: "dialog",
        dialogKind: raw.dialogKind,
        title: raw.title,
        message: raw.message,
        payload: isRecord(raw.payload) ? raw.payload : {},
        options,
      };
    }
    default:
      return undefined;
  }
}

/** Validates one `mac-status` data value, returning undefined for null/clear/unknown shapes. */
export function macStatusIn(value: unknown): MacStatus | undefined {
  if (!isRecord(value) || typeof value.kind !== "string") return undefined;
  switch (value.kind) {
    case "waiting_on_mac":
      return typeof value.what === "string" && value.what
        ? {
            kind: "waiting_on_mac",
            what: value.what,
            ...(typeof value.tool === "string" && { tool: value.tool }),
          }
        : undefined;
    case "compacting":
      return { kind: "compacting" };
    case "retrying":
      return typeof value.attempt === "number" && typeof value.maxRetries === "number"
        ? {
            kind: "retrying",
            attempt: value.attempt,
            maxRetries: value.maxRetries,
            ...(typeof value.delayMs === "number" && { delayMs: value.delayMs }),
          }
        : undefined;
    case "tool_progress":
      return typeof value.step === "string" &&
        typeof value.tool === "string" &&
        typeof value.elapsedSeconds === "number"
        ? {
            kind: "tool_progress",
            step: value.step,
            tool: value.tool,
            elapsedSeconds: value.elapsedSeconds,
            ...(typeof value.description === "string" && { description: value.description }),
          }
        : undefined;
    case "rate_limit_warning":
      return {
        kind: "rate_limit_warning",
        ...(typeof value.resetsAt === "string" && { resetsAt: value.resetsAt }),
      };
    case "permission_denied":
      return typeof value.tool === "string" && typeof value.reason === "string"
        ? { kind: "permission_denied", tool: value.tool, reason: value.reason }
        : undefined;
    case "notice":
      return typeof value.text === "string" &&
        value.text &&
        (value.level === "info" ||
          value.level === "notice" ||
          value.level === "suggestion" ||
          value.level === "warning")
        ? { kind: "notice", level: value.level, text: value.text }
        : undefined;
    case "mode":
      return typeof value.permissionMode === "string"
        ? { kind: "mode", permissionMode: value.permissionMode }
        : undefined;
    case "tasks":
      return Array.isArray(value.tasks)
        ? {
            kind: "tasks",
            tasks: value.tasks.filter(
              (t): t is { id: string; description: string; status: string; taskType?: string } =>
                isRecord(t) &&
                typeof t.id === "string" &&
                typeof t.description === "string" &&
                typeof t.status === "string" &&
                (t.taskType === undefined || typeof t.taskType === "string"),
            ),
          }
        : undefined;
    case "clear":
      return undefined;
    default:
      return undefined;
  }
}

/** Reads the latest active `mac-status` from eve's `data(view, { kind: MAC_STATUS_DATA })` list. */
export function latestMacStatus(
  entries: readonly { kind?: unknown; value?: unknown }[],
): MacStatus | undefined {
  const statusEntries = entries.filter((entry) => entry.kind === MAC_STATUS_DATA);
  const last = statusEntries.at(-1);
  return last ? macStatusIn(last.value) : undefined;
}
