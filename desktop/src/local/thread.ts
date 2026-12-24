// What the page shows, worked out from the agent's events.
import type { Row, Step } from "../../../web/src/tool-row.tsx";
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
  web: (n: number) => (n === 1 ? "searched the web" : `searched the web ${n} times`),
  page: (n: number) => `read ${plural(n, "page")}`,
  command: (n: number) => `ran ${plural(n, "command")}`,
  write: (n: number) => `changed ${plural(n, "file")}`,
  read: (n: number) => `read ${plural(n, "file")}`,
  search: (n: number) => (n === 1 ? "searched the workspace" : `searched the workspace ${n} times`),
  tool: (n: number) => `used ${plural(n, "tool")}`,
};
const icons = {
  web: "search",
  page: "page",
  command: "terminal",
  write: "pencil",
  read: "page",
  search: "search",
  tool: "settings",
} as const;
const firstLine = (text: string) => text.split("\n")[0] ?? "";

/** The web app's tool row for a reply's calls: folded into one sentence, one line per call. */
export function rowOf({ calls, asks, end }: Message): Row | undefined {
  const last = calls.at(-1);
  if (!last) return undefined;
  const did = Object.entries(said).flatMap(([kind, words]) => {
    const n = calls.filter((c) => c.kind === kind && c.outcome === "done").length;
    return n ? [words(n)] : [];
  });
  const failed = calls.filter((c) => c.outcome === "failed").length;
  if (failed) did.push(`${failed} failed`);
  if (calls.some((c) => c.outcome === "refused")) did.push("you said no");
  const sentence = did.join(", ").replace(/^./, (first) => first.toUpperCase());

  const step = ({ id, kind, text, outcome }: Message["calls"][number]): Step => {
    if (outcome === "failed") return { id, icon: "cross", text, meta: "failed", tone: "bad" };
    if (outcome === "refused") return { id, icon: "cross", text, meta: "you said no", tone: "bad" };
    if (outcome === "done") return { id, icon: icons[kind], text };
    return end === "stopped"
      ? { id, icon: "stop", text, tone: "bad" }
      : { id, icon: icons[kind], text, ...(!end && { tone: "live" as const }) };
  };
  const row = (says: string, rest: Partial<Row> = {}): Row => ({
    says,
    live: false,
    stack: [...new Set(calls.map(({ kind }) => icons[kind]))],
    steps: calls.map(step),
    openable: true,
    ...rest,
  });
  if (asks.length) {
    const choosing = asks.every((ask) => "choices" in ask);
    return row(sentence || firstLine(last.text), {
      tail: `Waiting for your ${choosing ? "answer" : "yes"}`,
    });
  }
  const running = end ? undefined : calls.findLast((c) => c.outcome === "running");
  if (running)
    return row(firstLine(running.text), {
      live: true,
      ...(calls.length > 1 && { tail: `Step ${calls.length}` }),
    });
  if (end === "stopped") return row("You stopped it", sentence ? { tail: sentence } : {});
  return row(sentence || firstLine(last.text));
}
