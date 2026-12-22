// What the page shows, worked out from the agent's events.
import type { Row } from "../../../web/src/tool-row.tsx";
import type { AgentEvent } from "./agent.ts";
import type { App, Call, Choice, End, Question } from "./driver.ts";

type Outcome = "running" | "done" | "failed" | "refused";
export type Message = {
  id: number;
  from: "person" | "agent";
  /** The AI app that answers, or that the person asked. */
  by: App;
  text: string;
  calls: (Call & { outcome: Outcome })[];
  asks: ({ id: string; question: Question } | { id: string; choices: Choice[] })[];
  /** Names of the files that came with it. */
  files?: string[];
  /** Unset while the agent is still answering. */
  end?: End;
  until?: string;
};

/**
 * The person's message, and the agent's reply to it, still empty. Written while the agent was
 * answering, it closes that reply: what comes next answers both.
 */
export function sent(
  thread: readonly Message[],
  by: App,
  text: string,
  files: string[] = [],
): Message[] {
  const id = thread.length;
  return [
    ...thread.map((m) => (m.end ? m : { ...m, end: "done" as const })),
    { id, from: "person", by, text, files, calls: [], asks: [], end: "done" },
    { id: id + 1, from: "agent", by, text: "", calls: [], asks: [] },
  ];
}

/** Folds one event into the open reply. The agent may also speak unasked, which opens a new one. */
export function shown(thread: readonly Message[], event: AgentEvent): Message[] {
  // How a call or a question ended belongs where it began, which may be an earlier reply.
  if (event.type === "called" || event.type === "answered")
    return thread.map((m) => step(m, event));
  // By app: one the person switched away from may still be finishing.
  const open = thread.findLast((m) => m.from === "agent" && !m.end && m.by === event.by);
  if (open) return thread.map((m) => (m === open ? step(m, event) : m));
  if (event.type === "end") return [...thread];
  const reply: Message = {
    id: thread.length,
    from: "agent",
    by: event.by,
    text: "",
    calls: [],
    asks: [],
  };
  return [...thread, step(reply, event)];
}

function step(reply: Message, event: AgentEvent): Message {
  switch (event.type) {
    case "text":
      return { ...reply, text: reply.text + event.text };
    case "call":
      return { ...reply, calls: [...reply.calls, { ...event.call, outcome: "running" }] };
    case "called":
      return {
        ...reply,
        calls: reply.calls.map((c) => (c.id === event.id ? { ...c, outcome: event.outcome } : c)),
      };
    case "ask":
      return { ...reply, asks: [...reply.asks, { id: event.id, question: event.question }] };
    case "choose":
      return { ...reply, asks: [...reply.asks, { id: event.id, choices: event.choices }] };
    case "answered":
      return { ...reply, asks: reply.asks.filter((a) => a.id !== event.id) };
    case "end":
      // Codex goes on without an answer to its questions, so they may outlive its reply.
      return { ...reply, end: event.end, ...(event.until && { until: event.until }) };
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const said = {
  command: (n: number) => `Ran ${plural(n, "command")}`,
  write: (n: number) => `Changed ${plural(n, "file")}`,
  read: (n: number) => `Read ${plural(n, "file")}`,
  search: (n: number) => (n === 1 ? "Searched the workspace" : `Searched the workspace ${n} times`),
  web: (n: number) => (n === 1 ? "Searched the web" : `Searched the web ${n} times`),
  page: (n: number) => `Read ${plural(n, "page")}`,
};
const notes = { failed: "failed", refused: "you said no" } as const;

/** The web app's tool row (ORY-387) for a reply's calls: folded into counts, one line per call. */
export function rowOf({ calls, asks, end }: Message): Row | undefined {
  if (calls.length === 0) return undefined;
  const parts: Row["parts"] = [];
  for (const kind of ["web", "page", "command", "write", "read", "search"] as const) {
    const n = calls.filter((c) => c.kind === kind && c.outcome === "done").length;
    if (n) parts.push({ text: said[kind](n), tone: "plain" });
  }
  const failed = calls.filter((c) => c.outcome === "failed").length;
  if (failed) parts.push({ text: `${failed} failed`, tone: "plain" });
  const refused = calls.some((c) => c.outcome === "refused");
  if (refused) parts.push({ text: "You said no", tone: "plain" });

  const running = calls.findLast((c) => c.outcome === "running");
  let glyph: Row["glyph"] = refused ? "refused" : "done";
  if (asks.length) {
    const choosing = asks.every((ask) => "choices" in ask);
    parts.push({ text: `Waiting for your ${choosing ? "answer" : "yes"}`, tone: "gold" });
    glyph = "waiting";
  } else if (running && !end) {
    parts.push({ text: running.text.split("\n")[0] ?? "", tone: "live" });
    glyph = "running";
  } else if (end === "stopped") {
    parts.push({ text: "Stopped", tone: "plain" });
    glyph = "stopped";
  }
  return {
    glyph,
    parts,
    calls: calls.map(({ id, text, outcome }) => ({
      id,
      text,
      ...(outcome in notes && { meta: notes[outcome as keyof typeof notes] }),
    })),
    openable: true,
  };
}
