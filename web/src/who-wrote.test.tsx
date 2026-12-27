// @vitest-environment happy-dom
// Who wrote each reply, told by eve itself from the events it keeps, as a conversation opened again is.
import { type EveMessage, useEveAgent } from "eve/react";
import { Fragment } from "react";
import { expect, it } from "vitest";
import { writersIn } from "./pages/chat.tsx";
import { inside } from "./test-kit.tsx";

type Options = NonNullable<Parameters<typeof useEveAgent>[0]>;

/** One turn as the hub's stream has it (test/mac-turn.test.ts), by the model that eve names. */
function turn(n: number, modelId: string, reply: string, outcome = "completed") {
  const [turnId, runId, deliveryId, partId] = [`turn_${n}`, `run_${n}`, `d${n}`, `run_${n}.0`];
  const scope = { turnId, runId };
  const facts: [string, object, object?][] = [
    ["delivery.admitted", { deliveryId, principal: { id: "p1", type: "user" }, source: {} }],
    ["turn.started", { turnId, cause: { deliveryId }, follows: n ? `turn_${n - 1}` : null }],
    ["delivery.consumed", { deliveryId, turnId, parts: [{ kind: "text", text: "Go on" }] }],
    ["model.requested", { runId, owner: { turnId } }, scope],
    ["model.started", { runId, attempt: 0, modelId }, scope],
    ["content.completed", { runId, partId, kind: "text", phase: "reply", value: reply }, scope],
    ["model.settled", { runId, outcome: "completed" }, scope],
    ["turn.settled", { turnId, outcome }],
    ["delivery.settled", { deliveryId, turnId, outcome: "handled" }],
  ];
  return facts.map(([type, data, scope = { turnId }], index) => ({
    ...{ type, data, scope },
    meta: {
      at: "2026-12-27T20:03:48.555Z",
      endOfLine: true,
      position: { line: n * 9 + index, index: 0 },
    },
  }));
}

it("names the one whose model wrote it, after a reload and a switch too", async () => {
  const initialEvents = [
    ...turn(0, "dynamic/any-route", "From our cloud."),
    ...turn(1, "mac/claude", "I found thr", "cancelled"),
    ...turn(2, "mac/codex", "Three."),
  ] as unknown as Options["initialEvents"];
  const { messages, view } = (await inside(Fragment, () => useEveAgent({ initialEvents })))();
  const writer = writersIn(view);
  const words = ({ parts }: EveMessage) => parts.map((p) => ("text" in p ? p.text : "")).join("");
  const replies = messages.filter(({ role }) => role !== "user");
  expect(replies.map((reply) => [words(reply), writer(reply)])).toEqual([
    ["From our cloud.", "cloud"],
    ["I found thr", "claude"],
    ["Three.", "codex"],
  ]);
});
