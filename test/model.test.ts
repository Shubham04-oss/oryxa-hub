import assert from "node:assert/strict";
import { test } from "node:test";
import { contextTokens, gatewayModel, personFirst } from "#lib/model.ts";

test("the model's context size is a whole number of tokens", () => {
  assert.equal(contextTokens("200000"), 200000);
});

test("anything else is refused, so a typo cannot silently break compaction", () => {
  for (const value of ["", "0", "-1", "200k", "1e5", "200_000", " 200000", "200000.5"]) {
    assert.throws(() => contextTokens(value), /HUB_MODEL_CONTEXT_TOKENS/, value);
  }
});

test("every model choice carries its context size: eve cannot look up a gateway route", () => {
  process.env.HUB_MODEL = "dynamic/any-route";
  process.env.HUB_MODEL_CONTEXT_TOKENS = "128000";
  process.env.HUB_AI_GATEWAY_URL = "https://gateway.invalid/compat";
  process.env.HUB_AI_GATEWAY_KEY = "not-a-real-key";
  const choice = gatewayModel("ses_abc");
  assert.equal(choice.modelContextWindowTokens, 128000);
  assert.equal(choice.model.modelId, "dynamic/any-route");
});

test("a chat that a reminder began has a message of the person's first: some models need one", () => {
  const says = (role: "user" | "assistant", text: string) => ({
    ...{ role, content: [{ type: "text" as const, text }] },
  });
  const system = { role: "system" as const, content: "You are Atlas." };
  const usual = [system, says("user", "Hi"), says("assistant", "Hello")];
  assert.deepEqual(personFirst(usual), usual);
  const [first, second, ...more] = personFirst([system, says("assistant", "Reminder: Tea")]);
  assert.deepEqual(
    [first, second?.role, more],
    [system, "user", [says("assistant", "Reminder: Tea")]],
  );
});
