// A word from one process of the hub to all, and which of them are alive (agent/lib/bus.ts).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, describe, mock, test } from "node:test";
import { promisify } from "node:util";
import { HUB, join, leave, onWord, soonQuery, tellAll } from "#lib/bus.ts";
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
  /** The next beat of this process is due. */
  const beat = () => mock.timers.tick(10_000);
  const there = async () => (await hubQuery("select id from hub_process")).map(({ id }) => id);
  /** The connections that the processes hear by, or what is done to them. */
  const lines = (what = "pid") =>
    db.superuser(
      `select ${what} from pg_stat_activity
        where datname = current_database() and query like '%with dead as%' and pid <> pg_backend_pid()`,
    );

  before(async () => {
    db = await freshHubDatabase();
    mock.timers.enable({ apis: ["setInterval"] });
    await join();
    second = await secondProcess();
  });
  after(async () => {
    await second?.kill();
    await leave();
    mock.timers.reset();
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

  test("a word that is none is one line in the log, and the next one is heard", async () => {
    const heard: unknown[] = [];
    onWord("after", (body) => heard.push(body));
    for (const word of ["no json", "null"]) await hubQuery("select pg_notify('hub', $1)", [word]);
    await tellAll("after", 1);
    await until("the word after them", () => heard.length);
    assert.deepEqual(
      errors.mock.calls.slice(-2).map(({ arguments: line }) => line),
      [
        ["word not heard", { type: undefined, error: "SyntaxError" }],
        ["word not heard", { type: undefined, error: "TypeError" }],
      ],
    );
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
    await lines("pg_terminate_backend(pid)");
    assert.deepEqual(await soonQuery("select 1 as n"), [{ n: 1 }], "and before it is noticed");
    await until("it to notice", lost);
    assert.equal(missed, 0);
    assert.deepEqual(await soonQuery("select 1 as n"), [{ n: 1 }], "over the pool meanwhile");
    await tellAll("cut", "while it is down");
    assert.deepEqual(heard, ["while it is down"]);
    await until("it to come back", () => missed === 1, 5_000);
    await tellAll("cut", "and after");
    await until("a word again", () => heard.length === 2);
    assert.equal(heard[1], "and after");
  });

  /** The two things that the second process hears once the database takes connections of the pool again. */
  async function whileRefused(work: () => Promise<void>) {
    const before = second.said.length;
    await db.superuser(`alter database ${db.name} connection limit 0`);
    try {
      await db.superuser(
        `select pg_terminate_backend(pid) from pg_stat_activity
          where datname = current_database() and usename = 'hub_app' and query not like '%with dead as%'`,
      );
      await work();
      assert.deepEqual(second.said.slice(before), []);
    } finally {
      await db.superuser(`alter database ${db.name} connection limit -1`);
    }
    await until("the second to hear both", () => second.said.length > before + 1, 5_000);
    return second.said.slice(before);
  }

  test("a word that the others could not be sent comes to them once it can", async () => {
    const missed = (one: unknown) => typeof one === "object" && one !== null && "missed" in one;
    await until("the second to be back too", () => second.said.some(missed), 5_000);
    const listens = () => second.said.filter((one) => one === "done").length;
    const before = listens();
    second.ask({ do: "hear", kind: "late" });
    await until("it to listen", () => listens() > before);
    const heard: unknown[] = [];
    onWord("late", (body) => heard.push(body));
    const said = await whileRefused(async () => {
      for (const n of [1, 2]) await tellAll("late", n);
      assert.deepEqual(heard, [1, 2], "here at once");
    });
    assert.deepEqual(said, [{ heard: 1 }, { heard: 2 }]);
  });

  test("after a minute of that they hear that they may have missed one, and look again", async () => {
    let missed = 0;
    onWord(
      "late",
      () => {},
      () => missed++,
    );
    const said = await whileRefused(async () => {
      await tellAll("late", 3);
      const { now } = Date;
      const later = mock.method(Date, "now", () => now() + 61_000);
      // It is tried again after a second.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      later.mock.restore();
    });
    // All that it hears of, it looks at again.
    assert.deepEqual(said, [{ missed: "here" }, { missed: "late" }]);
    assert.equal(missed, 0, "this one heard it");
  });

  test("the row of a killed process is taken away, and all are told to look again, on the list themselves", async () => {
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
    beat();
    await until("its row gone", async () => (await there()).length === 1);
    assert.deepEqual(await there(), [HUB]);
    // As one that was taken for dead itself, being too busy to say that it is there.
    await db.superuser("delete from hub_process");
    await until("the word of it", () => missed === 1, 7_000);
    assert.deepEqual(await there(), [HUB]);
  });

  test("one that stops in order is off the list at once, also while it is only coming", async () => {
    const script = `import { join, leave } from "#lib/bus.ts";
      const coming = join();
      await leave();
      await coming;`;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script]);
    assert.deepEqual(await there(), [HUB]);
  });

  test("a beat that falls due as it stops does not put it back", async () => {
    const left = leave();
    // By now it has asked to be taken off.
    await null;
    beat();
    await left;
    // Only then is all done that it asked for.
    await until("its line closed", async () => (await lines()).length === 0);
    assert.deepEqual(await there(), []);
  });
});
