import assert from "node:assert/strict";
import { test } from "node:test";
import { chatSummary } from "#lib/brief.ts";

const text = (value: string) => ({ partId: "p", kind: "text", phase: "final", value }) as never;

test("a chat's summary is the last it said, on one line that fits its column", () => {
  const reply = "## Done\n\n- **All three** are `paid`; see [the list](https://example.com/a).";
  assert.equal(
    chatSummary([text("Let me look."), text(reply)]),
    "Done All three are paid; see the list.",
  );
  assert.equal(chatSummary([]), "");
  assert.equal(chatSummary([text("ee of them.")], true), "…ee of them.");
  assert.equal(chatSummary([text("snake_case and 2 * 3 stay")]), "snake_case and 2 * 3 stay");
  for (const midway of [true, false])
    assert.equal(chatSummary([text("x".repeat(999))], midway).length, 240);
});

test("a reply made of brackets is no way to hold the hub up", () => {
  const began = performance.now();
  chatSummary([text("[".repeat(1_000_000))]);
  assert.ok(performance.now() - began < 200);
});
