// Conversations as eve writes them down, from a short list of what was said and done, so that the stand's
// chats are drawn by the app's own code from the same events a hub sends.
import type { CommitLine, Fact, InteractionRequest, JsonValue } from "eve/events";

/** A file that the person sent. */
export type SentFile = { name: string; type: string; size?: number };

/** A tool as the agent called it. Its name, input and output are those of `agent/tools/`. */
export type Tool = {
  tool: string;
  /** What eve says of it, begun and ended. Ours are the drawings' own words. */
  label: string;
  input?: JsonValue;
  output?: JsonValue;
  /** `running` goes on; the others have ended. Without one it went well. */
  is?: "running" | "failed" | "rejected";
  /** Why it failed. */
  why?: string;
  /** No row says it. */
  hidden?: true;
  /** The person's yes or no to it, by the words of the question. */
  asked?: InteractionRequest;
  at?: string;
};

export type Step =
  /** What the person wrote: it begins a turn. `null` begins one of the hub's own, as a brief does. */
  | { you: string | null; files?: readonly SentFile[]; at?: string }
  | { says: string; at?: string }
  | Tool
  /** What waits for the person: a yes to the tool it is about, or the question of one. It ends the list. */
  | { asks: InteractionRequest; about: Pick<Tool, "tool" | "label" | "input">; id: string };

export type Line = CommitLine<Fact>;

/** The two answers that eve gives a yes. */
export const YES_NO = [
  { id: "approve", label: "Approve" },
  { id: "deny", label: "Deny" },
];
export const approval = (prompt: string): InteractionRequest => ({
  kind: "approval",
  prompt,
  options: YES_NO,
  display: "confirmation",
});

/** What the hub begins a reminder with (`REMINDER`, agent/lib/session-view.ts). */
export const REMINDER = "\u2063Reminder:";

/** "09:12" on that day in India, where the drawings are. A whole moment stays as it is. */
export const at = (time: string, day = "2026-12-31") =>
  time.includes("T") ? time : new Date(`${day}T${time}:00+05:30`).toISOString();

/**
 * The lines of a session. `day` and `from` say when it began; a step without its own time comes with the
 * one before it. `goesOn` leaves the last turn at work. `model` is who writes (`mac/claude` is their own).
 */
export function chat(
  steps: readonly Step[],
  { from = "09:12", day = "2026-12-31", goesOn = false, model = "mac/claude", first = 0 } = {},
): Line[] {
  const lines: Line[] = [];
  let now = at(from, day);
  const write = (...facts: Fact[]) => void lines.push({ at: now, facts });
  let n = first - 1;
  let run = 0;
  let part = 0;
  let calls = 0;
  /** The parts of the open turn that answer it, and whether the model is at it. */
  let replies: string[] = [];
  let isRunning = false;
  let didCall = false;
  const turnId = () => `turn_${n}`;
  const runId = () => `run_${n}_${run}`;
  const ofTurn = () => ({ turnId: turnId() });
  const ofRun = () => ({ turnId: turnId(), runId: runId() });

  const beginRun = () => {
    if (isRunning) return;
    isRunning = true;
    didCall = false;
    part = 0;
    write(
      { type: "model.requested", data: { runId: runId(), owner: ofTurn() }, scope: ofRun() },
      {
        type: "model.started",
        data: { runId: runId(), attempt: 0, modelId: model },
        scope: ofRun(),
      },
    );
  };
  const endRun = () => {
    if (!isRunning) return;
    const finishReason = didCall ? "tool-calls" : "stop";
    write({
      type: "model.settled",
      data: { runId: runId(), outcome: "completed", finishReason },
      scope: ofRun(),
    });
    isRunning = false;
    run += 1;
  };
  const endTurn = () => {
    if (n < first) return;
    endRun();
    const deliveryId = `d${n}`;
    write(
      {
        type: "turn.settled",
        data: { ...ofTurn(), outcome: "completed", reply: replies.slice(-1) },
        scope: ofTurn(),
      },
      { type: "delivery.settled", data: { deliveryId, ...ofTurn(), outcome: "handled" } },
    );
  };
  const callTool = (one: Pick<Tool, "tool" | "label" | "input" | "hidden">) => {
    beginRun();
    const callId = `call_${n}_${calls++}`;
    didCall = true;
    write({
      type: "call.requested",
      data: {
        callId,
        owner: { runId: runId() },
        capability: {
          ...{ kind: "tool", name: one.tool, label: one.label },
          ...(one.hidden && { hidden: true }),
        },
        input: one.input ?? {},
      },
      scope: ofRun(),
    });
    return callId;
  };

  if (!first) write({ type: "session.started", data: {} });
  for (const step of steps) {
    if ("at" in step && step.at) now = at(step.at, day);
    if ("you" in step) {
      endTurn();
      n += 1;
      [run, calls, replies] = [0, 0, []];
      const deliveryId = `d${n}`;
      const isHubs = step.you === null;
      write({
        type: "delivery.admitted",
        data: {
          deliveryId,
          ...(!isHubs && { principal: { id: "p1", type: "user" } }),
          source: { channel: "channel:eve" },
        },
      });
      write(
        {
          type: "turn.started",
          data: { ...ofTurn(), cause: { deliveryId }, follows: n ? `turn_${n - 1}` : null },
          scope: ofTurn(),
        },
        {
          type: "delivery.consumed",
          data: {
            deliveryId,
            ...ofTurn(),
            parts: [
              ...(step.files ?? []).map(({ name, type, size }) => ({
                kind: "file" as const,
                mediaType: type,
                filename: name,
                size,
                unavailable: true as const,
              })),
              ...(step.you ? [{ kind: "text" as const, text: step.you }] : []),
            ],
          },
          scope: ofTurn(),
        },
      );
    } else if ("says" in step) {
      // What it says after its tools have answered is another run of the model.
      if (didCall) endRun();
      beginRun();
      const partId = `${runId()}.${part++}`;
      replies.push(partId);
      write({
        type: "content.completed",
        data: { runId: runId(), partId, kind: "text", phase: "reply", value: step.says },
        scope: ofRun(),
      });
    } else if ("asks" in step) {
      const callId = callTool(step.about);
      endRun();
      const interactionId = step.id;
      // The tool that asks runs until it is answered; any other begins with the yes.
      if (step.asks.kind === "question")
        write({ type: "call.started", data: { callId }, scope: ofTurn() });
      write(
        {
          type: "interaction.opened",
          data: { interactionId, subject: { callId }, request: step.asks },
          scope: ofTurn(),
        },
        {
          type: "turn.paused",
          data: { ...ofTurn(), awaiting: [{ interactionId }] },
          scope: ofTurn(),
        },
      );
      return lines;
    } else {
      const callId = callTool(step);
      const interactionId = step.asked && `i_${callId}`;
      const isQuestion = step.asked?.kind === "question";
      if (isQuestion) write({ type: "call.started", data: { callId }, scope: ofRun() });
      if (step.asked && interactionId) {
        write({
          type: "interaction.opened",
          data: { interactionId, subject: { callId }, request: step.asked },
          scope: ofTurn(),
        });
        const outcome = step.is === "rejected" ? "declined" : "accepted";
        write({
          type: "interaction.settled",
          data: { interactionId, outcome },
          scope: ofTurn(),
        });
      }
      if (step.is !== "rejected" && !isQuestion)
        write({
          type: "call.started",
          data: { callId, ...(interactionId && { clearedBy: { interactionId } }) },
          scope: ofRun(),
        });
      if (step.is === "running") return lines;
      write({
        type: "call.settled",
        data: {
          callId,
          outcome: step.is ?? "completed",
          ...(step.is === "rejected" && interactionId && { cause: { interactionId } }),
          ...(step.is === "failed"
            ? { error: { code: "tool", message: step.why ?? "It did not work." } }
            : { output: step.output ?? { ok: true } }),
          label: step.label,
        },
        scope: ofRun(),
      });
    }
  }
  if (!goesOn) endTurn();
  return lines;
}
