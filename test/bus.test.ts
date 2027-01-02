// A word from one process of the hub to all, and which of them are alive (agent/lib/bus.ts).
import assert from "node:assert/strict";
import { after, before, describe, mock, test } from "node:test";
import { HUB, join, leave, onWord, tellAll } from "#lib/bus.ts";
import { hubQuery } from "#lib/db.ts";
import { until } from "./eve-hub.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { secondProcess } from "./second-process.ts";

test("without a database a word is heard here alone", async () => {
  const had = process.env.HUB_DATABASE_URL;
  delete process.env.HUB_DATABASE_URL;
  const heard: unknown[] = [];
  onWord("alone", (body) => heard.push(body));
  await join();
  await tellAll("alone", 1);
  assert.deepEqual(heard, [1]);
  if (had) process.env.HUB_DATABASE_URL = had;
});

describe("the word between the hub's processes", needsDatabase, () => {
  let db: HubDatabase;
  let second: Awaited<ReturnType<typeof secondProcess>>;
  const errors = mock.method(console, "error", () => {});
  /** Cuts the connection that this process hears by. */
  const cut = () =>
    db.superuser(
      `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and query like '%hub_process%' and pid <> pg_backend_pid()`,
    );

  before(async () => {
    db = await freshHubDatabase();
    await join();
    second = await secondProcess();
  });
  after(async () => {
    await second?.kill();
    await leave();
    errors.mock.restore();
    await db?.drop();
  });

  test("is heard once in each of them, the one that says it too, and by those alone that hear its kind", async () => {
    const heard: unknown[] = [];
    onWord("here", (body) => heard.push(body));
    onWord("other", () => assert.fail("another kind"));
    second.ask({ do: "hear", kind: "here" });
    await until("it to listen", () => second.said.includes("done"));
    await tellAll("here", { n: 1 });
    second.ask({ do: "tell", kind: "here", body: { n: 2 } });
    await until("both words there", () => second.said.filter(isHeard).length === 2);
    await until("both words here", () => heard.length === 2);
    assert.deepEqual(heard, [{ n: 1 }, { n: 2 }]);
    assert.deepEqual(second.said.filter(isHeard), [{ heard: { n: 1 } }, { heard: { n: 2 } }]);
  });
  const isHeard = (said: unknown) => typeof said === "object";

  test("one that is too long for Postgres is refused before it is sent", async () => {
    await tellAll("long", "x".repeat(7_900));
    await assert.rejects(tellAll("long", "x".repeat(8_000)), /too long/);
    await assert.rejects(tellAll("long", "é".repeat(4_000)), /too long/, "it counts bytes");
  });

  test("one that fails to hear a word keeps nobody else from it", async () => {
    const heard: unknown[] = [];
    onWord("broken", () => {
      throw new TypeError("a secret");
    });
    onWord("broken", (body) => heard.push(body));
    await tellAll("broken", 1);
    await until("the word", () => heard.length);
    assert.deepEqual(errors.mock.calls.at(-1)?.arguments, [
      ...["word not heard", { type: "broken", error: "TypeError" }],
    ]);
  });

  test("after its connection is cut it comes back by itself, says what may be missed, and is heard meanwhile", async () => {
    const heard: unknown[] = [];
    let missed = 0;
    onWord(
      "cut",
      (body) => heard.push(body),
      () => missed++,
    );
    const lost = () =>
      errors.mock.calls.some(({ arguments: [line] }) => line === "other hubs not heard");
    await cut();
    await until("it to notice", lost);
    assert.equal(missed, 0);
    await tellAll("cut", "while it is down");
    assert.deepEqual(heard, ["while it is down"]);
    await until("it to come back", () => missed === 1, 5_000);
    await tellAll("cut", "and after");
    await until("a word again", () => heard.length === 2);
    assert.equal(heard[1], "and after");
  });

  test("the row of a killed process is taken away, and all are told to look again", async () => {
    const there = async () => (await hubQuery("select id from hub_process")).map(({ id }) => id);
    assert.equal((await there()).length, 2);
    await second.kill();
    let missed = 0;
    onWord(
      "dead",
      () => {},
      () => missed++,
    );
    await db.superuser(
      `update hub_process set seen_at = now() - interval '1 minute' where id <> '${HUB}'`,
    );
    // The next beat of this one finds it.
    await until("its row gone", async () => (await there()).length === 1, 12_000);
    assert.deepEqual(await there(), [HUB]);
    await until("the word of it", () => missed === 1, 7_000);
  });
});
