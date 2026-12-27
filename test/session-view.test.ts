import assert from "node:assert/strict";
import { test } from "node:test";
import { STOPPED, stoppedNote, viewOf } from "#lib/session-view.ts";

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

/** A session with these turns, each by its outcome, and how often it was read from its start. */
function sessionOf(...outcomes: (string | undefined)[]) {
  let read = 0;
  const facts: [string, object][] = outcomes.flatMap((outcome, n): [string, object][] => {
    const [turnId, deliveryId] = [`turn_${n}`, `d${n}`];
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
  const events = facts.map(([type, data], line) => ({
    ...{ type, data },
    meta: { at: "2026-12-27T20:03:48.555Z", endOfLine: true, position: { line, index: 0 } },
  }));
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
  // Not of one before, nor to one that joins a reply still being written.
  for (const outcomes of [["cancelled", "completed"], ["cancelled", undefined], [undefined], []])
    assert.equal(await stoppedNote(sessionOf(...outcomes).session), undefined, `${outcomes}`);
});

test("after a whole reply only the end of the session is read", async () => {
  const { session, read } = sessionOf(...Array(20).fill("completed"));
  assert.deepEqual([await stoppedNote(session), read()], [undefined, 0]);
});
