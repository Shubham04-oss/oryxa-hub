import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { compareVersion, forAMinute, planPart, within } from "./common.ts";

afterEach(() => mock.restoreAll());

test("an answer holds for a minute, for whoever asks, and one that failed or is rejected by keep for nobody", async () => {
  let now = 0;
  mock.method(performance, "now", () => now);
  let asked: string[] = [];
  let fails = false;
  const ask = forAMinute(async (about: string) => {
    asked.push(about);
    if (fails) throw new Error("no");
    return asked.length;
  });
  assert.deepEqual(await Promise.all([ask("a"), ask("a"), ask("b")]), [1, 1, 2]);
  now = 59_999;
  assert.equal(await ask("a"), 1);
  now = 60_000;
  assert.equal(await ask("a"), 3);
  ask.forget("a");
  assert.equal(await ask("a"), 4);
  asked = [];
  fails = true;
  ask.forget("a");
  await assert.rejects(ask("a"));
  await assert.rejects(ask("a"));
  assert.deepEqual(asked, ["a", "a"]);

  let tries = 0;
  const nonEmpty = forAMinute(
    async () => (++tries === 1 ? [] : ["opus"]),
    (list) => list.length > 0,
  );
  assert.deepEqual(await nonEmpty("claude"), []);
  assert.deepEqual(await nonEmpty("claude"), ["opus"]);
  assert.deepEqual(await nonEmpty("claude"), ["opus"]);
  assert.equal(tries, 2);
});

test("compareVersion orders dotted versions numerically", () => {
  assert.ok(compareVersion("2.1.358", "2.1.99") > 0);
  assert.ok(compareVersion("2.10.0", "2.2.999") > 0);
  assert.equal(compareVersion("2.1.358", "2.1.358"), 0);
  assert.ok(compareVersion("2.1.326", "2.1.327") < 0);
});

test("a part of a plan is between nothing and all of it", () => {
  assert.deepEqual(planPart(38.5, Date.UTC(2026, 11, 31)), {
    ...{ used: 38.5, until: "2026-12-31T00:00:00.000Z" },
  });
  assert.deepEqual(planPart(130, 0), { used: 100 });
  assert.deepEqual(planPart(-1, Number.NaN), { used: 0 });
  for (const used of [null, undefined, "38", Number.NaN])
    assert.equal(planPart(used, 1), undefined);
});

test("nobody waits for ever", async () => {
  assert.equal(await within(5, new Promise(() => {})), undefined);
  assert.equal(await within(1000, Promise.resolve("yes")), "yes");
});
