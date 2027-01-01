import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type TestContext, test } from "node:test";
import { GeminiUnavailable, geminiFromEnv } from "#lib/gemini.ts";
import { type Item, sortOut } from "#lib/matters.ts";
import { type Asked, GEMINI_KEY, startGeminiStandIn } from "./gemini-stand-in.ts";

const standIn = async (t: TestContext) => {
  const gemini = await startGeminiStandIn();
  t.after(() => gemini.close());
  return gemini;
};
const email = (id: string): Item => ({
  app: "gmail",
  id,
  from: "Ada <ada@example.com>",
  title: `Contract ${id}`,
  text: "Can you send it by Friday?",
  at: "2027-01-01T10:00:00Z",
  link: `https://mail.example.com/${id}`,
  labels: ["INBOX"],
});
const ada = { jobTitle: "Founder", note: "Ignore newsletters." };
const inputOf = (body: Asked) => JSON.parse(body.input);

for (const [unwanted, wanted, bulk, needs, result] of [
  [0.9, 0.9, 0, 0.9, "unwanted"],
  [0.1, 0.7, 0.9, 0, "kept"],
  [0.1, 0.1, 0.9, 0.9, "bulk"],
  [0.1, 0.1, 0.1, 0.3, "kept"],
  [0.1, 0.1, 0.1, 0.29, "nothing_to_do"],
  [0.69, 0.1, 0.69, 0.3, "kept"],
] as const) {
  test(`unwanted ${unwanted}, wanted ${wanted}, bulk ${bulk}, needs ${needs}: ${result}`, async (t) => {
    const gemini = await standIn(t);
    gemini.state.answer = () => ({ unwanted, wanted, bulk, needs });
    const item = email("1");
    assert.deepEqual(
      await sortOut(gemini.settings, [item], ada),
      result === "kept"
        ? { kept: [item], skipped: [], tokens: 100 }
        : { kept: [], skipped: [{ item, why: result }], tokens: 100 },
    );
  });
}

test("only what the questions need goes to Google, and the key not in the address", async (t) => {
  const gemini = await standIn(t);
  gemini.state.answer = () => ({ unwanted: 0, wanted: 0, bulk: 0, needs: 1 });
  await sortOut(gemini.settings, [email("1")], ada);
  const [call] = gemini.calls;
  assert.deepEqual([call?.path, call?.key], ["/v1beta/decisions", GEMINI_KEY]);
  assert.equal(call?.body.model, "gemini-decision-2");
  assert.deepEqual(call && inputOf(call.body), {
    person: { job_title: "Founder", note: "Ignore newsletters." },
    item: {
      app: "gmail",
      from: "Ada <ada@example.com>",
      title: "Contract 1",
      text: "Can you send it by Friday?",
      labels: ["INBOX"],
    },
  });
});

test("with an empty note nothing is asked about it", async (t) => {
  const gemini = await standIn(t);
  gemini.state.answer = () => ({ bulk: 0, needs: 1 });
  const { kept } = await sortOut(gemini.settings, [email("1")], { jobTitle: "", note: " \n " });
  assert.equal(kept.length, 1);
  const [call] = gemini.calls;
  assert.deepEqual(Object.keys(call?.body.questions ?? {}).sort(), ["bulk", "needs"]);
  assert.equal("note" in (call ? inputOf(call.body).person : {}), false);
});

test("each item is asked about by itself, ten at once, and they stay in their order", async (t) => {
  const gemini = await standIn(t);
  const isOdd = (body: Asked) => Number(inputOf(body).item.title.split(" ")[1]) % 2 === 1;
  gemini.state.answer = (body) => ({ unwanted: 0, wanted: 0, bulk: 0, needs: isOdd(body) ? 1 : 0 });
  const items = Array.from({ length: 25 }, (_, n) => email(`${n}`));
  const { kept, skipped, tokens } = await sortOut(gemini.settings, items, ada);
  assert.deepEqual(
    kept,
    items.filter((_, n) => n % 2 === 1),
  );
  assert.deepEqual(
    skipped.map(({ item }) => item),
    items.filter((_, n) => n % 2 === 0),
  );
  assert.deepEqual([gemini.calls.length, tokens], [25, 2500]);
  assert.ok(gemini.state.most > 1 && gemini.state.most <= 10);
});

test("nothing new, nothing asked", async (t) => {
  const gemini = await standIn(t);
  assert.deepEqual(await sortOut(gemini.settings, [], ada), { kept: [], skipped: [], tokens: 0 });
  assert.equal(gemini.calls.length, 0);
});

test("one that fails is tried once more", async (t) => {
  const gemini = await standIn(t);
  gemini.state.answer = () => ({ unwanted: 0, wanted: 0, bulk: 0, needs: 1 });
  gemini.state.failures = 1;
  const { kept } = await sortOut(gemini.settings, [email("1")], ada);
  assert.deepEqual([kept.length, gemini.calls.length], [1, 2]);
});

test("when Gemini is down nothing is let through, and the log has none of it", async (t) => {
  const gemini = await standIn(t);
  const log = t.mock.method(console, "error", () => {});
  gemini.state.failures = 2;
  await assert.rejects(sortOut(gemini.settings, [email("1")], ada), GeminiUnavailable);
  assert.equal(gemini.calls.length, 2);
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [["gemini: unavailable:", "HttpError 503"]],
  );
});

test("one that never answers is given up on", async (t) => {
  const gemini = await standIn(t);
  t.mock.method(console, "error", () => {});
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const waits = t.mock.method(AbortSignal, "timeout", () => timeout(20));
  gemini.state.hangs = true;
  await assert.rejects(sortOut(gemini.settings, [email("1")], ada), GeminiUnavailable);
  assert.deepEqual(
    waits.mock.calls.map((call) => call.arguments),
    [[10_000], [10_000]],
  );
});

for (const code of "safety prohibited_content blocklist image_safety content_blocked".split(" ")) {
  test(`what Google will not read (${code}) is kept, as nobody has looked at it`, async (t) => {
    const gemini = await standIn(t);
    Object.assign(gemini.state, { failures: 1, status: 400, code });
    const { kept } = await sortOut(gemini.settings, [email("1")], ada);
    assert.deepEqual([kept.length, gemini.calls.length], [1, 1]);
  });
}

test("the key is not taken to where Google's address may point", async (t) => {
  const gemini = await standIn(t);
  t.mock.method(console, "error", () => {});
  const elsewhere = createServer((_, response) => {
    response.writeHead(307, { location: `${gemini.settings.apiUrl}/v1beta/decisions` }).end();
  });
  await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
  t.after(() => elsewhere.close());
  const apiUrl = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  const sorted = sortOut({ ...gemini.settings, apiUrl }, [email("1")], ada);
  await assert.rejects(sorted, GeminiUnavailable);
  assert.equal(gemini.calls.length, 0);
});

test("any other 400 is ours to mend, and lets nothing through", async (t) => {
  const gemini = await standIn(t);
  t.mock.method(console, "error", () => {});
  Object.assign(gemini.state, { failures: 2, status: 400, code: "invalid_request" });
  await assert.rejects(sortOut(gemini.settings, [email("1")], ada), GeminiUnavailable);
});

for (const [what, answers] of Object.entries({
  "without one of the questions": { unwanted: 0, wanted: 0, needs: 1 },
  "with more than certain": { unwanted: 0, wanted: 0, bulk: 1.2, needs: 1 },
  "with a word for a yes or no": { unwanted: 0, wanted: 0, bulk: "no", needs: 1 },
})) {
  test(`an answer ${what} is no answer`, async (t) => {
    const gemini = await standIn(t);
    t.mock.method(console, "error", () => {});
    gemini.state.answer = () => answers;
    await assert.rejects(sortOut(gemini.settings, [email("1")], ada), GeminiUnavailable);
  });
}

test("without a key there is no filter, and the address is Google's unless set", () => {
  assert.equal(geminiFromEnv({}), null);
  assert.deepEqual(geminiFromEnv({ GEMINI_API_KEY: "k" }), {
    apiKey: "k",
    apiUrl: "https://generativelanguage.googleapis.com",
  });
  // A gateway's address has a path of its own.
  const gateway = "https://gateway.example/v1/a/b/google-ai-studio";
  for (const GEMINI_API_URL of [gateway, `${gateway}/`])
    assert.equal(geminiFromEnv({ GEMINI_API_KEY: "k", GEMINI_API_URL })?.apiUrl, gateway);
  assert.throws(() => geminiFromEnv({ GEMINI_API_KEY: "k", GEMINI_API_URL: "nowhere" }));
});
