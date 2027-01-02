// What runs in one place at a time, over all processes of the hub (agent/lib/one-at-a-time.ts).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { join } from "#lib/bus.ts";
import { hubQuery, transaction } from "#lib/db.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import { until } from "./eve-hub.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { hold, secondProcess } from "./second-process.ts";

/** As many connections as the hub's pool has (`max` in agent/lib/db.ts). */
const POOL = 10;

describe("one at a time", needsDatabase, () => {
  let db: HubDatabase;
  let second: Awaited<ReturnType<typeof secondProcess>>;
  const folder = mkdtempSync(path(tmpdir(), "one-at-a-time-"));
  const lines = (file: string) => readFileSync(file, "utf8").trim().split("\n");
  const leases = () => hubQuery<{ key: string }>("select key from hub_lease");

  before(async () => {
    db = await freshHubDatabase();
    await join();
    second = await secondProcess();
  });
  after(async () => {
    await second?.kill();
    await db?.drop();
    rmSync(folder, { recursive: true, force: true });
  });

  test("the same key never runs in two processes at once", async () => {
    const file = path(folder, "both");
    for (let n = 0; n < 10; n++)
      second.ask({ do: "hold", key: "test both", ms: 20, to: file, name: `b${n}` });
    await Promise.all(Array.from({ length: 10 }, (_, n) => hold("test both", 20, file, `a${n}`)));
    await until(
      "all of the other's",
      () => second.said.filter((one) => one === "done").length === 10,
    );
    const all = lines(file);
    assert.equal(all.length, 40);
    for (let n = 0; n < all.length; n += 2) assert.equal(all[n + 1], all[n]?.replace("+", "-"));
    assert.deepEqual(await leases(), []);
  });

  test("whoever waits for another process goes on as soon as that is done", async () => {
    const file = path(folder, "word");
    second.ask({ do: "hold", key: "test word", ms: 300, to: file, name: "b" });
    await until("the other to have it", async () => (await leases()).length);
    const began = Date.now();
    await hold("test word", 0, file, "a");
    assert.deepEqual(lines(file), ["+b", "-b", "+a", "-a"]);
    // By the word that it is free: by itself it tries again after two seconds.
    assert.ok(Date.now() - began < 1_500, `${Date.now() - began} ms`);
  });

  test("in one process they go in the order they came, also after one that failed", async () => {
    const order: number[] = [];
    const all = Array.from({ length: 8 }, (_, n) =>
      oneAtATime("test order", async () => {
        await sleep(n % 2 ? 1 : 10);
        order.push(n);
        if (n === 2) throw new Error("no");
        return n;
      }),
    );
    const ends = await Promise.allSettled(all);
    assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.equal(ends[2]?.status, "rejected");
    assert.deepEqual(ends[7], { status: "fulfilled", value: 7 });
  });

  test("other keys do not wait, and a key is not in the database as it is", async () => {
    await oneAtATime("test outer grace@example.com", async () => {
      assert.equal(await oneAtATime("test inner", async () => "in"), "in");
      const [one, ...more] = await leases();
      assert.match(one?.key ?? "", /^[0-9a-f]{64}$/);
      assert.deepEqual(more, []);
    });
  });

  test("one that takes longer than a lease keeps it with the pool at work, and says by kind alone when it has lost it", async () => {
    const errors = mock.method(console, "error", () => {});
    const until = async () =>
      (await db.superuser<{ until: Date }>("select until from hub_lease"))[0]?.until.getTime() ?? 0;
    await oneAtATime("test grace@example.com", async () => {
      const first = await until();
      const { promise: looked, resolve: letGo } = Promise.withResolvers<void>();
      const nobody = { orgId: null, personId: null };
      const busy = Array.from({ length: POOL }, () => transaction(nobody, () => looked));
      await sleep(5_500);
      const then = await until();
      letGo();
      await Promise.all(busy);
      assert.ok(then > first, "renewed");
      await hubQuery("update hub_lease set holder = gen_random_uuid()");
      await sleep(5_500);
    });
    errors.mock.restore();
    assert.deepEqual(
      errors.mock.calls.map(({ arguments: line }) => line),
      [["lease not renewed", { type: "test", error: "LeaseLost" }]],
    );
    assert.equal((await leases()).length, 1, "what is another's now is not taken from it");
    await hubQuery("delete from hub_lease");
  });

  test("a renewal on its way as the key is given back is no loss", async () => {
    const errors = mock.method(console, "error", () => {});
    const renews = async () =>
      (
        await db.superuser(
          "select 1 from pg_stat_activity where datname = current_database() and state = 'active' and query like 'update hub_lease%'",
        )
      ).length > 0;
    await oneAtATime("test given back", async () => {
      await db.superuser(
        `create function slow() returns trigger language plpgsql
           as $$ begin perform pg_sleep(0.5); return null; end $$;
         create trigger slow before update on hub_lease for each statement execute function slow()`,
      );
      await until("a renewal", renews, 7_000);
    });
    await until("its end", async () => !(await renews()));
    await db.superuser("drop function slow cascade");
    errors.mock.restore();
    assert.deepEqual(
      errors.mock.calls.map(({ arguments: line }) => line),
      [],
    );
  });

  test("what a killed process had is free within the lease, and not before", async () => {
    const file = path(folder, "killed");
    second.ask({ do: "hold", key: "test killed", ms: 60_000, to: file, name: "b" });
    await until("the other to have it", async () => (await leases()).length);
    await second.kill();
    const killed = Date.now();
    await hold("test killed", 0, file, "a");
    const took = Date.now() - killed;
    assert.deepEqual(lines(file), ["+b", "+a", "-a"]);
    assert.ok(took > 8_000 && took < 18_000, `${took} ms`);
  });

  test("while the database says nothing nobody gets a key, and whoever asks for one hears of it", async () => {
    const { promise: back, resolve: comeBack } = Promise.withResolvers<void>();
    const nobody = { orgId: null, personId: null };
    const keys = ["test silent", "test waits"];
    const silent = new pg.Client(db.url("hub_migrate"));
    await silent.connect();
    try {
      await silent.query("begin");
      await silent.query("lock table hub_lease");
      const hang = Array.from({ length: POOL - 1 }, () => transaction(nobody, () => back));
      await sleep(200);
      // The first has the last connection of the pool, and the second waits for one.
      const asked = keys.map((key) => oneAtATime(key, async () => "in"));
      const heard = asked.map((one) => Promise.race([one, sleep(7_000, "nothing")]));
      await Promise.all(heard.map((one) => assert.rejects(one, /timeout/)));
      comeBack();
      await Promise.all(hang);
    } finally {
      await silent.end();
    }
    // What nobody waits for any more is not asked later: it would keep the key from whoever comes next.
    const began = Date.now();
    for (const key of keys) {
      assert.equal(await oneAtATime(key, async () => "in"), "in");
      assert.ok(Date.now() - began < 1_000, `${key}: ${Date.now() - began} ms`);
    }
  });
});
