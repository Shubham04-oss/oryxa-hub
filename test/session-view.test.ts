import assert from "node:assert/strict";
import { test } from "node:test";
import { emptySessionView, foldEvents, type ReceivedEvent } from "eve/events";
import { isLateAnswer, STOPPED, stoppedNote, viewOf } from "#lib/session-view.ts";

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
 * one began with an answer that nothing waited for, and was dropped (agent/hooks/late-answer.ts).
 */
function sessionOf(...outcomes: (string | undefined)[]) {
  let read = 0;
  const facts: [string, object][] = outcomes.flatMap((outcome, n): [string, object][] => {
    const [turnId, deliveryId] = [`turn_${n}`, `d${n}`];
    if (outcome === "late")
      return [
        ...beginning(turnId, { [deliveryId]: [] }),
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
  assert.equal(await stoppedNote(session), `${STOPPED}\n\nFound 1.\n\nWhich on`);
  // An answer to its card that came too late stands in between, and was never a reply.
  const after = sessionOf("completed", "cancelled", "late").session;
  assert.equal(await stoppedNote(after), await stoppedNote(session));
  assert.equal(await stoppedNote(sessionOf("completed", "late").session), undefined);
  // Not of one before, nor to one that joins a reply still being written.
  for (const outcomes of [["cancelled", "completed"], ["cancelled", undefined], [undefined], []])
    assert.equal(await stoppedNote(sessionOf(...outcomes).session), undefined, `${outcomes}`);
});

test("after a whole reply only the end of the session is read", async () => {
  const { session, read } = sessionOf(...Array(20).fill("completed"));
  assert.deepEqual([await stoppedNote(session), read()], [undefined, 0]);
});
