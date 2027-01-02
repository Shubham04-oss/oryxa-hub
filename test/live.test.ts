// The open windows of the web app, over all processes of the hub (agent/lib/live.ts). Its routes are in
// shared-chat-routes.test.ts, and two real processes in two-hubs.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, mock, test } from "node:test";
import { type Person, personFor } from "#lib/auth-person.ts";
import { HUB, leave } from "#lib/bus.ts";
import { transaction } from "#lib/db.ts";
import { isHere, MOST_WINDOWS, openWindow } from "#lib/live.ts";
import { until } from "./eve-hub.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

describe("the open windows", needsDatabase, () => {
  let db: HubDatabase;
  let ada: Person;
  /** Windows as another process has them: a copy of the module, with its own. */
  let elsewhere: { openWindow: typeof openWindow };
  /** How often somebody waited for the time in which a page that reloads is back. Here it is short. */
  let waits = 0;
  const { setTimeout: real } = globalThis;
  const timers = mock.method(globalThis, "setTimeout", ((act: () => void, ms?: number) => {
    if (ms === 5_000) waits++;
    return real(act, ms === 5_000 ? 50 : ms);
  }) as typeof setTimeout);
  const errors = mock.method(console, "error", () => {});

  before(async () => {
    db = await freshHubDatabase();
    ada = await personFor("org_01LIVE", "user_ada");
    elsewhere = await import(new URL("../agent/lib/live.ts?elsewhere", import.meta.url).href);
  });
  after(async () => {
    await leave();
    timers.mock.restore();
    errors.mock.restore();
    await db?.drop();
  });

  const rows = async () => (await db.superuser("select closed from open_window")).length;
  const open = new Set<{ close: () => Promise<void> }>();
  async function windowOf(turned = () => {}, { openWindow: opens } = { openWindow }) {
    const lines = await opens(ada, turned);
    assert.ok(lines instanceof ReadableStream, `no window: ${lines}`);
    const reader = lines.getReader();
    const window = {
      said: "",
      isOver: false,
      close: async () => {
        open.delete(window);
        await reader.cancel();
      },
    };
    open.add(window);
    void (async () => {
      const text = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        window.said += text.decode(value);
      }
      window.isOver = true;
    })();
    return window;
  }
  afterEach(async () => {
    for (const window of open) await window.close();
    await until("all gone", async () => (await rows()) === 0);
  });
  /** Each of these takes a while in the database, so that two at once overlap. */
  async function slowly(what: "insert" | "delete", work: () => Promise<void>) {
    await db.superuser(
      `create function slow() returns trigger language plpgsql
         as $$ begin perform pg_sleep(0.3); return null; end $$;
       create trigger slow after ${what} on open_window for each row execute function slow()`,
    );
    await work().finally(() => db.superuser("drop function slow cascade"));
  }

  test("of two that open at once, only as many come as there is room for", async () => {
    for (let n = 1; n < MOST_WINDOWS; n++) await windowOf();
    await slowly("insert", async () => {
      const both = await Promise.allSettled([windowOf(), windowOf(() => {}, elsewhere)]);
      assert.deepEqual(both.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
    });
    assert.equal(await rows(), MOST_WINDOWS);
  });

  test("of two last ones that close at once in two processes, one says that they are gone", async () => {
    const turned = mock.fn();
    const [here, there] = [await windowOf(), await windowOf(turned, elsewhere)];
    const also = await windowOf(turned);
    await here.close();
    await slowly("delete", async () => {
      await Promise.all([also.close(), there.close()]);
      await until("both gone", async () => (await rows()) === 0);
    });
    await until("the word of it", () => turned.mock.callCount() === 1);
  });

  test("one that closes while another of theirs is open here is gone at once", async () => {
    const turned = mock.fn();
    const [one, two] = [await windowOf(turned), await windowOf(turned)];
    const before = waits;
    assert.equal(turned.mock.callCount(), 1, "they came once");
    await one.close();
    await until("it gone", async () => (await rows()) === 1);
    assert.equal(waits, before);
    await two.close();
    assert.equal(waits, before + 1, "a page that reloads is no leaving");
    await until("they are gone", () => turned.mock.callCount() === 2);
  });

  test("a window at a process that is dead makes nobody be here", async () => {
    const [other, id] = [randomUUID(), randomUUID()];
    await db.superuser(`insert into hub_process (id) values ('${other}')`);
    await db.superuser(
      `insert into open_window (id, org_id, person_id, hub_id)
       values ('${id}', '${ada.orgId}', '${ada.personId}', '${other}')`,
    );
    const here = async () => {
      const ask = `select ${isHere("$1")} as here`;
      const [row] = await transaction(ada, (query) => query(ask, [ada.personId]));
      return row?.here;
    };
    assert.equal(await here(), true);
    await db.superuser(
      `update hub_process set seen_at = now() - interval '31 seconds' where id = '${other}'`,
    );
    assert.equal(await here(), false);
    await db.superuser(`delete from hub_process where id = '${other}'`);
  });

  test("where words may have been missed each line ends, and the pages come back one after another", async () => {
    const windows: Awaited<ReturnType<typeof windowOf>>[] = [];
    for (let n = 0; n < 10; n++) windows.push(await windowOf());
    // The first one's response went without a word: it takes nothing any more.
    const { enqueue } = ReadableStreamDefaultController.prototype;
    let isFirst = true;
    const dead = mock.method(
      ReadableStreamDefaultController.prototype,
      "enqueue",
      function (this: ReadableStreamDefaultController, chunk: Uint8Array) {
        if (isFirst && new TextDecoder().decode(chunk).startsWith("retry")) {
          isFirst = false;
          throw new TypeError("Invalid state: Controller is already closed");
        }
        enqueue.call(this, chunk);
      },
    );
    await db.superuser(
      `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and query like '%with dead as%' and pid <> pg_backend_pid()`,
    );
    const over = () => windows.filter(({ isOver }) => isOver);
    await until("the nine others to end", () => over().length === 9, 5_000);
    dead.mock.restore();
    const waits = over().map(({ said }) => Number(/retry: (\d+)\n\n$/.exec(said)?.[1]));
    for (const ms of waits) assert.ok(ms >= 500 && ms <= 3_000, `${ms} ms`);
    assert.ok(new Set(waits).size > 1, "not all at once");
  });

  test("none opens at a process that is not on the list, or stops", async () => {
    await db.superuser(`delete from hub_process where id = '${HUB}'`);
    assert.equal(await openWindow(ada, () => {}), "not_there");
    await db.superuser(`insert into hub_process (id) values ('${HUB}')`);
    await (await windowOf()).close();
    await until("it gone", async () => (await rows()) === 0);
    await leave();
    assert.equal(await openWindow(ada, () => {}), "not_there");
  });
});
