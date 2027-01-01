import assert from "node:assert/strict";
import { test } from "node:test";
import { emptySessionView, foldEvents, type ReceivedEvent } from "eve/events";
import {
  BRIEF,
  isBehindStop,
  isLateAnswer,
  lastReply,
  REMINDER,
  STOPPED,
  stoppedNotes,
  TAKEN_BACK,
  UNREAD,
  viewOf,
} from "#lib/session-view.ts";

test("a session read only in part is an error, not a session where nothing waits", async () => {
  const cut = new AbortController();
  const session = {
    // As a stream that ends quietly when it is cut off.
    async *stream() {
      cut.abort();
      yield* [];
    },
  } as unknown as Parameters<typeof viewOf>[0];
  await assert.rejects(viewOf(session, cut.signal), { name: "AbortError" });
  assert.ok(await viewOf(session));
});

const numbered = (facts: [string, object][]) =>
  facts.map(([type, data], line) => ({
    ...{ type, data },
    // What a hook saves is its turn's, the one that began last.
    ...(type === "data.emitted" && {
      scope: facts
        .slice(0, line)
        .filter(([was]) => was === "turn.started")
        .at(-1)?.[1],
    }),
    meta: { at: "2026-12-27T20:03:48.555Z", endOfLine: true, position: { line, index: 0 } },
  }));

/** How a turn begins, by what each of its deliveries brought. */
const beginning = (turnId: string, brought: Record<string, object[]>, more = {}) => {
  const principal = { id: "p1", type: "user" };
  const ids = Object.keys(brought);
  return [
    ...ids.map((deliveryId) => [
      "delivery.admitted",
      { deliveryId, principal, source: {}, ...more },
    ]),
    ["turn.started", { turnId, cause: { deliveryId: ids[0] }, follows: null }],
    ...ids.map((deliveryId) => [
      "delivery.consumed",
      { deliveryId, turnId, parts: brought[deliveryId] },
    ]),
  ] as [string, object][];
};

test("a turn is dropped only when it began with nothing but late answers", () => {
  const said = [{ kind: "text", text: "Hello" }];
  const file = [{ kind: "file", mediaType: "text/csv" }];
  const late = (brought: Record<string, object[]>, more = {}) => {
    const facts = numbered(beginning("turn_0", brought, more)) as unknown as ReceivedEvent[];
    return isLateAnswer(foldEvents(emptySessionView(), facts), "turn_0");
  };
  assert.equal(late({ d0: [] }), true);
  assert.equal(late({ d0: [], d1: [] }), true, "from the chat and the Inbox both");
  assert.equal(late({ d0: said }), false);
  assert.equal(late({ d0: file }), false);
  // eve lets what waits behind a stop begin one turn together, whichever came first.
  assert.equal(late({ d0: said, d1: [] }), false);
  assert.equal(late({ d0: [], d1: said }), false);
  // The rest of a paused reply says nothing either, and is not for this to judge (mac-rest.ts).
  assert.equal(late({ d0: [] }, { reply: true }), false);
  assert.equal(late({}), false, "begun by nothing that was sent");
});

/**
 * A session with these turns, each by its outcome, and how often it was read from its start. A "late"
 * one began with an answer that nothing waited for, and was dropped (agent/hooks/late-answer.ts), and a
 * "back" one with what the person had sent before the stop (agent/hooks/taken-back.ts), and a "rest" one
 * with the rest of a paused reply that the conversation went on without (agent/hooks/mac-rest.ts). A
 * "reminder" and "brief" were said by the hub itself.
 */
function sessionOf(...outcomes: (string | undefined)[]) {
  let read = 0;
  const facts: [string, object][] = outcomes.flatMap((outcome, n): [string, object][] => {
    const [turnId, deliveryId] = [`turn_${n}`, `d${n}`];
    if (outcome === "late" || outcome === "rest")
      return [
        ...beginning(turnId, { [deliveryId]: [] }, outcome === "rest" ? { reply: true } : {}),
        ["turn.settled", { turnId, outcome: "cancelled" }],
      ];
    if (outcome === "reminder" || outcome === "brief") {
      const value = outcome === "brief" ? `- All is well${BRIEF}` : `${REMINDER} Call Mia`;
      return [
        ...beginning(turnId, { [deliveryId]: [] }, { reply: true }),
        ["content.completed", { partId: `r${n}`, kind: "text", phase: "reply", value }],
        ["turn.settled", { turnId, outcome: "completed", reply: [`r${n}`] }],
      ];
    }
    if (outcome === "back")
      return [
        ...beginning(turnId, { [deliveryId]: [{ kind: "text", text: "And this" }] }),
        ["data.emitted", { kind: TAKEN_BACK, value: true }],
        ["turn.settled", { turnId, outcome: "cancelled" }],
      ];
    const run = (runId: string, ended: string | undefined, ...said: [string, string][]) =>
      [
        ["model.requested", { runId, owner: { turnId } }],
        ["model.started", { runId, attempt: 0, modelId: "mac/claude" }],
        ...said.map(([kind, value], i) => [
          "content.completed",
          { runId, partId: `${runId}.${i}`, kind, phase: "narration", value },
        ]),
        ...(ended ? [["model.settled", { runId, outcome: ended }]] : []),
      ] as [string, object][];
    const cut = outcome === "cancelled" ? "interrupted" : outcome;
    return [
      ["delivery.admitted", { deliveryId, principal: { id: "p1", type: "user" }, source: {} }],
      ["turn.started", { turnId, cause: { deliveryId }, follows: n ? `turn_${n - 1}` : null }],
      ["delivery.consumed", { deliveryId, turnId, parts: [{ kind: "text", text: "Go on" }] }],
      ...run(`a${n}`, "completed", ["text", `Kept ${n}.`]),
      ...run(`b${n}`, cut, ["reasoning", "Hm."], ["text", `Found ${n}.`], ["text", "Which on"]),
      ...(outcome ? [["turn.settled", { turnId, outcome }] as [string, object]] : []),
    ];
  });
  const events = numbered(facts);
  const session = {
    async *stream({ startIndex = 0 }) {
      if (!startIndex) read++;
      yield* events.slice(startIndex);
    },
  } as unknown as Parameters<typeof viewOf>[0];
  return { session, read: () => read };
}

test("a message after a stopped reply tells the words that eve does not keep, and no others", async () => {
  const { session } = sessionOf("completed", "cancelled");
  const words = `${STOPPED}\n\nFound 1.\n\nWhich on`;
  assert.deepEqual(await stoppedNotes(session), [words]);
  // An answer to its card that came too late stands in between, and was never a reply.
  const after = sessionOf("completed", "cancelled", "late").session;
  assert.deepEqual(await stoppedNotes(after), [words]);
  assert.deepEqual(await stoppedNotes(sessionOf("completed", "late").session), []);
  // Nor were messages that the stop gave back, which nobody is to act on.
  const back = sessionOf("completed", "cancelled", "back", "late", "back").session;
  assert.deepEqual(await stoppedNotes(back), [`${UNREAD} 2`, words]);
  // Nor were reminders and briefs, which the hub said there meanwhile. After a whole reply they change nothing.
  const reminded = ["reminder", "brief", "brief", "reminder"];
  assert.deepEqual(await stoppedNotes(sessionOf("cancelled", ...reminded).session), [
    `${STOPPED}\n\nFound 0.\n\nWhich on`,
  ]);
  assert.deepEqual(await stoppedNotes(sessionOf("completed", ...reminded).session), []);
  // Nor was the rest of a paused reply that came too late, which nobody stopped.
  assert.deepEqual(await stoppedNotes(sessionOf("completed", "rest").session), []);
  // Not of one before, nor to one that joins a reply still being written.
  for (const outcomes of [["cancelled", "completed"], ["cancelled", undefined], [undefined], []])
    assert.deepEqual(await stoppedNotes(sessionOf(...outcomes).session), [], `${outcomes}`);
});

test("what the hub dropped is no reply, so it does not hide the answer before it", async () => {
  for (const dropped of ["late", "back", "rest", "brief"]) {
    const { last } = lastReply(await viewOf(sessionOf("completed", dropped).session));
    assert.equal(last?.turnId, "turn_0", dropped);
  }
});

test("after a whole reply only the end of the session is read", async () => {
  const { session, read } = sessionOf(...Array(20).fill("completed"));
  assert.deepEqual([await stoppedNotes(session), read()], [[], 0]);
});

test("only what was sent before a stop, all of it, is taken back as its turn begins", () => {
  const at = (second: number) => `2026-12-27T20:00:${String(second).padStart(2, "0")}.000Z`;
  const words = [{ kind: "text", text: "Hello" }];
  type Turn = { outcome: string; brought?: object[]; reply?: true; back?: true };
  /** A turn from second 10 to 20, and then one of messages sent at these. */
  const behind = (sent: (number | undefined)[], turn: Turn = { outcome: "cancelled" }) => {
    const { outcome, brought = words, reply, back } = turn;
    const taken = { kind: TAKEN_BACK, value: true };
    const saved: [number, string, object, object] = [
      ...([10, "data.emitted", taken, { turnId: "turn_0" }] as const),
    ];
    const facts: [number, string, object, object?][] = [
      ...beginning("turn_0", { d: brought }, reply && { reply }).map(
        ([type, data]): [number, string, object] => [10, type, data],
      ),
      ...(back ? [saved] : []),
      [20, "turn.settled", { turnId: "turn_0", outcome }],
      ...sent.map((second, n): [number, string, object] => [
        21,
        "delivery.admitted",
        {
          ...{ deliveryId: `s${n}`, principal: { id: "p1", type: "user" }, source: {} },
          ...(second !== undefined && { metadata: { sent: at(second) } }),
        },
      ]),
      [21, "turn.started", { turnId: "turn_1", cause: { deliveryId: "s0" }, follows: "turn_0" }],
      ...sent.map((_, n): [number, string, object] => [
        21,
        "delivery.consumed",
        { deliveryId: `s${n}`, turnId: "turn_1", parts: words },
      ]),
    ];
    const events = facts.map(([second, type, data, scope], line) => ({
      ...{ type, data, ...(scope && { scope }) },
      meta: { at: at(second), endOfLine: true, position: { line, index: 0 } },
    })) as unknown as ReceivedEvent[];
    return isBehindStop(foldEvents(emptySessionView(), events), "turn_1", "turn_0");
  };
  assert.equal(behind([15]), true);
  assert.equal(behind([15, 16]), true);
  assert.equal(behind([21]), false, "sent after the stop");
  assert.equal(behind([15, 21]), false, "with one sent after it");
  assert.equal(behind([undefined]), false, "from Slack, or a schedule");
  assert.equal(behind([15], { outcome: "completed" }), false);
  // A turn that the hub dropped is no stop of the person's.
  assert.equal(behind([15], { outcome: "cancelled", brought: [] }), false, "a late answer");
  assert.equal(behind([15], { outcome: "cancelled", brought: [], reply: true }), false);
  // Behind another one that was taken back, by the same stop.
  assert.equal(behind([9], { outcome: "cancelled", back: true }), true);
  assert.equal(behind([15], { outcome: "cancelled", back: true }), false);
});
