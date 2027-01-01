// Shared schemas and pure helpers for live-parked interactive prompts and live status from the
// person's own Claude Code (via Claude Agent SDK) or Codex. Zero Node built-in imports so eve's
// workflow bundler, the hub, the Mac app and the web app can all share one contract.
import * as z from "zod";
import { ticketIn, ticketSchema } from "#lib/ticket.ts";

/** Internal workflow tool that bridges live-parked Mac prompts through eve's interaction system. */
export const MAC_PROMPT_TOOL = "mac_prompt";
/** Session-scoped data part emitted while a Mac turn runs (compacting, retrying, waiting on Mac). */
export const MAC_STATUS_DATA = "mac-status";
/** Marker distinguishing structured JSON prompt answers from plain-text chat replies. */
export const MAC_PROMPT_WIRE_TAG = "__oryxa_prompt__";

const id = z.string().min(1).max(200);

export const macQuestionOptionSchema = z.strictObject({
  label: z.string().max(1_000),
  description: z.string().max(4_000),
  preview: z.string().max(20_000).optional(),
  /** Read out of the preview by the hub (`withTickets`): no app sends one apart. */
  ticket: ticketSchema.optional(),
});
export type MacQuestionOption = z.infer<typeof macQuestionOptionSchema>;

export const macQuestionSchema = z.strictObject({
  question: z.string().max(40_000),
  header: z.string().max(100).optional(),
  options: z.array(macQuestionOptionSchema).max(20),
  many: z.boolean(),
});
export type MacQuestion = z.infer<typeof macQuestionSchema>;

export const macPromptSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("question"),
    questions: z.array(macQuestionSchema).min(1).max(10),
    previewFormat: z.enum(["markdown", "html"]).optional(),
    tracksUnanswered: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("plan"),
    plan: z.string().max(40_000).optional(),
    allowedPrompts: z
      .array(
        z.strictObject({
          tool: z.string().max(100),
          prompt: z.string().max(2_000),
        }),
      )
      .max(50)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("elicitation"),
    serverName: z.string().max(200),
    message: z.string().max(10_000),
    mode: z.enum(["form", "url"]),
    url: z.string().max(4_000).optional(),
    elicitationId: z.string().max(200).optional(),
    title: z.string().max(500).optional(),
    displayName: z.string().max(200).optional(),
    description: z.string().max(4_000).optional(),
    requestedSchema: z.record(z.string(), z.json()).optional(),
    propertyOrder: z.array(z.string().max(200)).max(100).optional(),
  }),
  z.strictObject({
    kind: z.literal("dialog"),
    dialogKind: z.string().min(1).max(128),
    title: z.string().max(500),
    message: z.string().max(10_000),
    payload: z.record(z.string(), z.json()),
    options: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(128),
          label: z.string().min(1).max(300),
          description: z.string().max(1_000).optional(),
        }),
      )
      .max(20),
  }),
]);
export type MacPrompt = z.infer<typeof macPromptSchema>;

export const macPromptInputSchema = z.strictObject({
  call: id,
  text: z.string().min(1).max(40_000),
  prompt: macPromptSchema,
});
export type MacPromptInput = z.infer<typeof macPromptInputSchema>;

/** What the Mac sends back when a parked prompt closes on the Mac before the person answered it. */
export type MacPromptCancel = {
  reason: "cancelled" | "completed";
};

/** Transient, non-blocking status emitted during a Mac turn so the web UI stays accurate. */
export const macStatusSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("waiting_on_mac"),
    what: z.string().min(1).max(500),
    tool: z.string().max(128).optional(),
  }),
  z.strictObject({ kind: z.literal("compacting") }),
  z.strictObject({
    kind: z.literal("retrying"),
    attempt: z.int().min(1).max(100),
    maxRetries: z.int().min(1).max(100),
    delayMs: z.number().min(0).max(86_400_000).optional(),
  }),
  z.strictObject({
    kind: z.literal("tool_progress"),
    step: id,
    tool: z.string().min(1).max(128),
    elapsedSeconds: z.number().min(0).max(86_400),
    description: z.string().max(500).optional(),
  }),
  z.strictObject({
    kind: z.literal("rate_limit_warning"),
    resetsAt: z.iso.datetime().optional(),
  }),
  z.strictObject({
    kind: z.literal("permission_denied"),
    tool: z.string().min(1).max(128),
    reason: z.string().max(1_000),
  }),
  z.strictObject({
    kind: z.literal("notice"),
    level: z.enum(["info", "notice", "suggestion", "warning"]),
    text: z.string().min(1).max(2_000),
  }),
  z.strictObject({
    kind: z.literal("mode"),
    permissionMode: z.string().min(1).max(64),
  }),
  z.strictObject({
    kind: z.literal("tasks"),
    tasks: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(200),
          description: z.string().max(500),
          status: z.string().min(1).max(64),
          taskType: z.string().max(64).optional(),
        }),
      )
      .max(50),
  }),
  z.strictObject({ kind: z.literal("clear") }),
]);
export type MacStatus = z.infer<typeof macStatusSchema>;

/** Structured outcome returned from `mac_prompt` back to the parked Claude Code SDK callback. */
export type MacPromptOutcome =
  | {
      kind: "question";
      status: "answered" | "skipped" | "replied_in_chat" | "cancelled";
      answers?: Record<string, string>;
      annotations?: Record<
        string,
        {
          preview?: string;
          notes?: string;
          unanswered?: "skipped" | "replied_in_chat" | "dismissed";
        }
      >;
      text?: string;
    }
  | {
      kind: "plan";
      status: "approved" | "rejected" | "cancelled";
      mode?: "acceptEdits" | "default";
      feedback?: string;
    }
  | {
      kind: "elicitation";
      action: "accept" | "decline" | "cancel";
      content?: Record<string, unknown>;
    }
  | {
      kind: "dialog";
      behavior: "completed" | "cancelled";
      result?: unknown;
    };

const elicitationValueSchema = z.union([
  z.string().max(10_000),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(2_000)).max(200),
]);

/** Strict wire schema for structured answers sent by the web app or Inbox inside `{ text }`. */
export const macPromptWireAnswerSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    [MAC_PROMPT_WIRE_TAG]: z.literal(1),
    kind: z.literal("question"),
    skipped: z.literal(true).optional(),
    answers: z.record(z.string().max(40_000), z.string().max(10_000)).optional(),
    annotations: z
      .record(
        z.string().max(40_000),
        z.strictObject({
          notes: z.string().max(4_000).optional(),
        }),
      )
      .optional(),
  }),
  z.strictObject({
    [MAC_PROMPT_WIRE_TAG]: z.literal(1),
    kind: z.literal("plan"),
    decision: z.enum(["approve", "reject"]),
    mode: z.enum(["acceptEdits", "default"]).optional(),
    feedback: z.string().max(8_000).optional(),
  }),
  z.strictObject({
    [MAC_PROMPT_WIRE_TAG]: z.literal(1),
    kind: z.literal("elicitation"),
    action: z.enum(["accept", "decline", "cancel"]),
    content: z.record(z.string().max(200), elicitationValueSchema).optional(),
  }),
  z.strictObject({
    [MAC_PROMPT_WIRE_TAG]: z.literal(1),
    kind: z.literal("dialog"),
    behavior: z.enum(["completed", "cancelled"]),
    optionId: z.string().min(1).max(128).optional(),
    optionLabel: z.string().max(300).optional(),
  }),
]);
/** Structured answer sent by the web app (or Inbox) inside `{ text }` for a `mac_prompt` interaction. */
export type MacPromptWireAnswer = z.infer<typeof macPromptWireAnswerSchema>;

/** Workflow hook token for cancelling a parked `mac_prompt` from the Mac (never starts with `eve:`). */
export const macPromptToken = (sessionId: string, callId: string) =>
  `mac-prompt:${sessionId}:${callId}`;

export const encodeMacPromptAnswer = (answer: MacPromptWireAnswer): string =>
  JSON.stringify(answer);

/** Parses and strictly validates a structured wire answer string; returns undefined if plain text or invalid. */
export function decodeMacPromptAnswer(text: string | undefined): MacPromptWireAnswer | undefined {
  if (!text?.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    const checked = macPromptWireAnswerSchema.safeParse(parsed);
    if (checked.success) return checked.data;
  } catch {
    // Plain user text that happens to begin with "{".
  }
  return undefined;
}

/** Whether it is a card's answer that nobody can read, such as one that is too long, and no words of theirs. */
export const isUnreadable = (text: string | undefined): boolean =>
  !!text?.startsWith("{") &&
  text.includes(`"${MAC_PROMPT_WIRE_TAG}"`) &&
  !decodeMacPromptAnswer(text);

/** Human-readable title, prompt and fallback options for `ctx.ask()` (used in Inbox, notifications and Slack). */
export function describeMacPrompt(
  prompt: MacPrompt,
  fallbackText: string,
): {
  title: string;
  prompt: string;
  display: "confirmation" | "select" | "text";
  options?: {
    id: string;
    label: string;
    description?: string;
    style?: "primary" | "danger" | "default";
  }[];
  allowFreeform: boolean;
} {
  if (prompt.kind === "question") {
    const [first] = prompt.questions;
    const single = prompt.questions.length === 1 && first && !first.many;
    return {
      title: first?.question ?? "Your agent has a question",
      prompt: fallbackText,
      display: single && first.options.length > 0 ? "select" : "text",
      ...(single &&
        first.options.length > 0 && {
          options: first.options.map((opt, idx) => ({
            id: `opt_${idx}`,
            label: opt.label || `Choice ${idx + 1}`,
            ...(opt.description && { description: opt.description }),
          })),
        }),
      allowFreeform: true,
    };
  }
  if (prompt.kind === "plan") {
    const commands = prompt.allowedPrompts?.length
      ? `\n\nRequested commands:\n${prompt.allowedPrompts.map(({ tool, prompt: p }) => `- ${tool}: ${p}`).join("\n")}`
      : "";
    return {
      title: "Approve this plan?",
      prompt: `${prompt.plan?.trim() || fallbackText}${commands}`.slice(0, 39_000),
      display: "confirmation",
      options: [
        { id: "approve_edits", label: "Approve and apply edits", style: "primary" },
        { id: "approve_ask", label: "Approve (ask before edits)", style: "default" },
        { id: "reject", label: "Request changes", style: "default" },
      ],
      allowFreeform: true,
    };
  }
  if (prompt.kind === "elicitation") {
    const title = prompt.title || prompt.displayName || `${prompt.serverName} needs your input`;
    const body = [
      prompt.description,
      prompt.message,
      prompt.mode === "url" && prompt.url ? `Link: ${prompt.url}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      title,
      prompt: body || fallbackText,
      display: prompt.mode === "url" ? "confirmation" : "text",
      options:
        prompt.mode === "url"
          ? [
              { id: "accept", label: "Done", style: "primary" },
              { id: "decline", label: "Decline", style: "default" },
              { id: "cancel", label: "Cancel", style: "default" },
            ]
          : [
              { id: "decline", label: "Decline", style: "default" },
              { id: "cancel", label: "Cancel", style: "default" },
            ],
      allowFreeform: true,
    };
  }
  return {
    title: prompt.title,
    prompt: prompt.message || fallbackText,
    display: prompt.options.length > 0 ? "select" : "confirmation",
    options: [
      ...prompt.options.map((o, idx) => ({
        id: o.id,
        label: o.label,
        ...(o.description && { description: o.description }),
        style: idx === 0 ? ("primary" as const) : ("default" as const),
      })),
      { id: "cancel", label: "Cancel", style: "default" as const },
    ],
    allowFreeform: true,
  };
}

/** The same with the ticket that a choice's preview is in its place: Claude's own question has no other. */
export const withTickets = (prompt: MacPrompt): MacPrompt =>
  prompt.kind !== "question"
    ? prompt
    : {
        ...prompt,
        questions: prompt.questions.map((one) => ({
          ...one,
          options: one.options.map(({ preview, ...option }) => {
            const ticket = ticketIn(preview);
            return { ...option, ...(ticket ? { ticket } : preview !== undefined && { preview }) };
          }),
        })),
      };

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Finds the first matching option preview for a selected answer string on one question. */
function previewForAnswer(q: MacQuestion, selected: string): string | undefined {
  const parts = selected
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const match = q.options.find((opt) => opt.label.trim() === part && opt.preview);
    if (match?.preview) return match.preview;
  }
  const exact = q.options.find((opt) => opt.label.trim() === selected.trim() && opt.preview);
  return exact?.preview;
}

/** Converts a `ctx.ask()` answer (structured web UI JSON, optionId click, or typed chat text) into a `MacPromptOutcome`. */
export function parseMacPromptAnswer(
  prompt: MacPrompt,
  given: { optionId?: string; text?: string },
): MacPromptOutcome {
  const wire = decodeMacPromptAnswer(given.text);
  if (prompt.kind === "question") {
    if (wire?.kind === "question") {
      if (wire.skipped) {
        return { kind: "question", status: "skipped" };
      }
      const answerEntries: [string, string][] = [];
      const annotationEntries: [string, { preview?: string; notes?: string }][] = [];
      for (const q of prompt.questions) {
        const { question } = q;
        if (FORBIDDEN_KEYS.has(question)) continue;
        const raw =
          wire.answers && Object.hasOwn(wire.answers, question)
            ? wire.answers[question]
            : undefined;
        if (typeof raw !== "string" || !raw.trim()) continue;
        const value = raw.trim();
        answerEntries.push([question, value]);
        // Reconstruct any selected option's preview server-side so the web client never echoes 20KB previews.
        const preview = previewForAnswer(q, value);
        const notes =
          wire.annotations && Object.hasOwn(wire.annotations, question)
            ? wire.annotations[question]?.notes
            : undefined;
        if (preview || notes) {
          annotationEntries.push([
            question,
            { ...(preview && { preview }), ...(notes && { notes }) },
          ]);
        }
      }
      if (answerEntries.length === 0) return { kind: "question", status: "skipped" };
      const answers = Object.fromEntries(answerEntries);
      const annotations =
        annotationEntries.length > 0 ? Object.fromEntries(annotationEntries) : undefined;
      return {
        kind: "question",
        status: "answered",
        answers,
        ...(annotations && { annotations }),
      };
    }
    // Single-question optionId click (e.g. from Slack or fallback select)
    if (given.optionId?.startsWith("opt_") && prompt.questions.length === 1) {
      const idx = Number(given.optionId.slice(4));
      const [only] = prompt.questions;
      const opt = only?.options[idx];
      const picked = opt?.label;
      if (only && picked && !FORBIDDEN_KEYS.has(only.question)) {
        return {
          kind: "question",
          status: "answered",
          answers: Object.fromEntries([[only.question, picked]]),
          ...(opt.preview && {
            annotations: Object.fromEntries([[only.question, { preview: opt.preview }]]),
          }),
        };
      }
    }
    const text = given.text?.trim() ?? "";
    if (!text) return { kind: "question", status: "skipped" };
    if (/^you decide\.?$/i.test(text)) return { kind: "question", status: "skipped" };
    if (
      prompt.questions.length === 1 &&
      prompt.questions[0] &&
      !FORBIDDEN_KEYS.has(prompt.questions[0].question)
    ) {
      return {
        kind: "question",
        status: "answered",
        answers: Object.fromEntries([[prompt.questions[0].question, text]]),
        text,
      };
    }
    return {
      kind: "question",
      status: "replied_in_chat",
      answers: Object.fromEntries(
        prompt.questions
          .filter(({ question }) => !FORBIDDEN_KEYS.has(question))
          .map(({ question }) => [question, text]),
      ),
      text,
    };
  }

  if (prompt.kind === "plan") {
    if (wire?.kind === "plan") {
      if (wire.decision === "approve") {
        const mode = wire.mode === "default" ? "default" : "acceptEdits";
        return { kind: "plan", status: "approved", mode };
      }
      return {
        kind: "plan",
        status: "rejected",
        ...(wire.feedback?.trim() && { feedback: wire.feedback.trim() }),
      };
    }
    if (given.optionId === "approve_edits")
      return { kind: "plan", status: "approved", mode: "acceptEdits" };
    if (given.optionId === "approve_ask")
      return { kind: "plan", status: "approved", mode: "default" };
    if (given.optionId === "reject") return { kind: "plan", status: "rejected" };
    const text = given.text?.trim() ?? "";
    if (/^(yes|approve|approved|go ahead|looks good|lgtm)\.?$/i.test(text)) {
      return { kind: "plan", status: "approved", mode: "acceptEdits" };
    }
    return { kind: "plan", status: "rejected", ...(text && { feedback: text }) };
  }

  if (prompt.kind === "elicitation") {
    if (wire?.kind === "elicitation") {
      const content =
        wire.action === "accept" && wire.content
          ? Object.fromEntries(
              Object.entries(wire.content).filter(([key]) => !FORBIDDEN_KEYS.has(key)),
            )
          : undefined;
      return {
        kind: "elicitation",
        action: wire.action,
        ...(content && { content }),
      };
    }
    if (given.optionId === "accept") return { kind: "elicitation", action: "accept" };
    if (given.optionId === "decline") return { kind: "elicitation", action: "decline" };
    if (given.optionId === "cancel") return { kind: "elicitation", action: "cancel" };
    const text = given.text?.trim() ?? "";
    // Never accept an MCP elicitation from unvalidated freeform text (e.g. "what is this for?").
    if (!text || /^cancel$/i.test(text)) return { kind: "elicitation", action: "cancel" };
    return { kind: "elicitation", action: "decline" };
  }

  // kind === "dialog"
  if (wire?.kind === "dialog") {
    if (wire.behavior === "completed" && wire.optionId) {
      const matched = prompt.options.find((o) => o.id === wire.optionId);
      if (matched) {
        return { kind: "dialog", behavior: "completed", result: { action: matched.id } };
      }
    }
    return { kind: "dialog", behavior: "cancelled" };
  }
  if (given.optionId && given.optionId !== "cancel") {
    const matched = prompt.options.find((o) => o.id === given.optionId);
    if (matched) return { kind: "dialog", behavior: "completed", result: { action: matched.id } };
  }
  return { kind: "dialog", behavior: "cancelled" };
}

/** Short, plain-English summary for Inbox "Decided" & chat rows — never raw JSON or lone surrogates. */
export function summarizeMacPromptAnswer(
  text: string | undefined,
  optionLabel?: string,
  prompt?: MacPrompt,
): string | null {
  // Never bisect a UTF-16 surrogate pair at the 200-code-unit boundary (Postgres rejects lone surrogates).
  const safe = (value: string) => {
    const cut = value.slice(0, 200);
    const tail = cut.charCodeAt(cut.length - 1);
    return tail >= 0xd800 && tail <= 0xdbff ? cut.slice(0, -1) : cut;
  };
  const wire = decodeMacPromptAnswer(text);
  if (!wire) {
    if (prompt?.kind === "elicitation") {
      if (optionLabel) return safe(optionLabel);
      if (!text?.trim() || /^cancel$/i.test(text.trim())) return "Cancelled";
      return "Declined";
    }
    const fallback = optionLabel ?? text;
    return fallback ? safe(fallback) : null;
  }
  if (wire.kind === "question") {
    if (wire.skipped) return "You left it to your agent";
    const values = Object.values(wire.answers ?? {}).filter(
      (v) => typeof v === "string" && v.trim(),
    );
    return safe(values.join(", ") || "Answered");
  }
  if (wire.kind === "plan") {
    if (wire.decision === "approve") {
      return wire.mode === "default" ? "Approved plan (ask before edits)" : "Approved plan";
    }
    return wire.feedback?.trim()
      ? safe(`Requested changes: ${wire.feedback.trim()}`)
      : "Requested changes";
  }
  if (wire.kind === "elicitation") {
    if (wire.action === "accept") return "Submitted";
    return wire.action === "decline" ? "Declined" : "Cancelled";
  }
  if (wire.behavior === "completed") {
    return safe(wire.optionLabel?.trim() || wire.optionId || "Completed");
  }
  return "Cancelled";
}
