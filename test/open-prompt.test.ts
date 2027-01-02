// What the person's own app asks, as a message comes: it has to close first, where it still can.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAC_PROMPT_TOOL } from "#lib/mac-prompt-schema.ts";
import { closePrompts } from "#lib/open-prompt.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";

test("a card in a session that an upgrade ended keeps no message waiting: eve itself refuses that", async () => {
  const eve = new ChannelStandIn();
  const input = { call: "call-0001", text: "The plan", prompt: { kind: "plan", plan: "Do it." } };
  const facts: [string, object][] = [
    ["delivery.admitted", { deliveryId: "d0", principal: { id: "p1", type: "user" }, source: {} }],
    ["turn.started", { turnId: "turn_0", cause: { deliveryId: "d0" }, follows: null }],
    ["model.requested", { runId: "run_0", owner: { turnId: "turn_0" } }],
    [
      "call.requested",
      {
        ...{ callId: "q0", capability: { name: MAC_PROMPT_TOOL, kind: "tool" } },
        ...{ owner: { runId: "run_0" }, input },
      },
    ],
    [
      "interaction.opened",
      {
        ...{ interactionId: "i0", subject: { callId: "q0" } },
        request: { kind: "question", prompt: "Run it?" },
      },
    ],
  ];
  eve.lines.set(
    "session_old",
    facts.map(([type, data], line) => ({
      ...{ type, data },
      meta: { at: "2027-01-02T00:00:00.000Z", endOfLine: true, position: { line, index: 0 } },
    })),
  );
  eve.states.set("session_old", "paused");
  eve.stranded.add("session_old");
  const began = Date.now();
  await closePrompts(eve.session("session_old") as never);
  assert.ok(Date.now() - began < 1_000);
});
