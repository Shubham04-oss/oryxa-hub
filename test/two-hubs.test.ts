// Two processes of the hub side by side on one database, as a real build on the Postgres store: what each has to
// know of the other. Only WorkOS, AWS, memory, the AI gateway and the Mac are stand-ins.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { type EveHub, eveHub, until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";

const ORG = randomUUID();

describe("two processes of the hub", needsDatabase, () => {
  let hub: EveHub;
  let two: Awaited<ReturnType<EveHub["beside"]>>;
  type Call = EveHub["call"];

  const json = async <Answer>(call: Call, path: string, method = "GET", input?: object) => {
    const response = await call(path, { method, ...(input && { body: JSON.stringify(input) }) });
    const answer = await response.text();
    assert.equal(response.status, 200, `${method} ${path}: ${answer}`);
    return JSON.parse(answer) as Answer;
  };
  /** A window of theirs at one of the two, and the chats that it was told of. */
  async function windowAt(call: Call) {
    const line = new AbortController();
    const { status, body } = await call("live", { signal: line.signal });
    assert.equal(status, 200);
    const told: string[] = [];
    void (async () => {
      const text = new TextDecoder();
      for await (const chunk of body ?? [])
        for (const frame of text.decode(chunk).split("\n\n"))
          if (frame.startsWith("data: ")) told.push(frame.slice(6));
    })().catch(() => undefined);
    return { told, close: () => line.abort() };
  }
  /** A shared chat of theirs alone. */
  async function shared() {
    const [id, conversation] = [randomUUID(), randomUUID()];
    await json(hub.call, `conversations/${conversation}`, "PUT", { title: "The launch" });
    await json(hub.call, "shared", "POST", { id, conversation, title: "The launch" });
    return id;
  }
  const isHere = async (call: Call, chat: string) =>
    (await json<{ people: { here: boolean }[] }>(call, `shared/${chat}`)).people[0]?.here;

  before(async () => {
    hub = await eveHub(
      [
        // Found dead sooner.
        ["agent/lib/bus.ts", "interval '30 seconds'", "interval '3 seconds'"],
        ["agent/lib/bus.ts", "BEAT_MS = 10_000", "BEAT_MS = 1_000"],
        // Whoever is refused the old session is held up, so that the other can have begun the next one by then.
        [
          "agent/lib/main-chat.ts",
          "from(address).create({ auth });",
          `from(address).create({ auth }).catch(async (error) => {
            await new Promise((done) => setTimeout(done, Math.random() * 500));
            throw error;
          });`,
        ],
      ],
      { lasts: true, more: { HUB_SHARED_CHAT_ORGS: ORG } },
    );
    await hub.db.superuser(`insert into org (id, name) values ('${ORG}', '')`);
    await hub.db.superuser(
      `insert into workos_org (org_id, workos_org_id) values ('${ORG}', 'org_01HUB')`,
    );
    await hub.start();
    two = await hub.beside();
    await two.start();
  });
  after(() => hub?.close());

  test("what is said through one reaches a window at the other, and at its own", async () => {
    const chat = await shared();
    const [here, there] = [await windowAt(hub.call), await windowAt(two.call)];
    const words = { key: randomUUID(), text: "On the 14th" };
    await json(hub.call, `shared/${chat}/messages`, "POST", words);
    for (const [which, { told }] of Object.entries({ here, there }))
      await until(`word ${which}`, () => told.includes(chat), 5_000);
    for (const window of [here, there]) window.close();
  });

  test("the limit of open windows holds over both", async () => {
    const windows = [];
    for (let n = 0; n < 25; n++) windows.push(await windowAt(hub.call), await windowAt(two.call));
    for (const call of [hub.call, two.call]) {
      const { status, body } = await call("live");
      await body?.cancel();
      assert.equal(status, 429);
    }
    for (const window of windows) window.close();
  });

  test("a turn that one of them runs is at work in both, until it is over", async () => {
    // Theirs is on the line and answers nothing, so the turn goes on until it is stopped.
    const mac = await hub.macOn();
    const began = await hub.write(null, "Look around");
    const { sessionId } = (await began.json()) as { sessionId: string };
    assert.ok(sessionId);
    const works = async (call: Call) =>
      (await json<{ working: object[] }>(call, "frame")).working.length;
    for (const call of [hub.call, two.call]) await until("it at work", () => works(call), 10_000);
    const path = `${hub.url}/eve/v1/session/${sessionId}/cancel`;
    const init = { method: "POST", headers: hub.headers, body: "{}" };
    assert.ok((await fetch(path, init)).ok);
    for (const call of [hub.call, two.call])
      await until("it over", async () => (await works(call)) === 0, 10_000);
    await mac.leave();
  });

  test("of two that renew the same main chat at once, one session is left", async () => {
    type Main = { conversation: { session: string } };
    /** It takes messages: nobody has ended it. */
    const answers = async (session: string) => {
      assert.equal((await hub.write(session, "Hello", "cloud")).status, 202);
      await until("its answer", async () =>
        (await hub.facts(session)).some(({ type }) => type === "turn.settled"),
      );
    };
    let { session } = (await json<Main>(hub.call, "main", "POST", {})).conversation;
    await answers(session);
    for (let round = 0; round < 3; round++) {
      // What an upgrade comes to: eve goes on with no session that another version of it began.
      await Promise.all([hub.stop(), two.stop()]);
      await hub.world(
        `update workflow.workflow_runs set attributes = attributes || '{"$eve.version":"1.0.0"}'`,
      );
      await Promise.all([hub.start(), two.start()]);
      const next = await Promise.all(
        [hub.call, two.call, hub.call, two.call].map(
          async (call) =>
            (await json<Main>(call, "main", "POST", { over: session })).conversation.session,
        ),
      );
      assert.ok(!next.includes(session));
      assert.equal(new Set(next).size, 1);
      [session = ""] = next;
      await answers(session);
    }
  });

  test("who is at one that stops in order, or is killed, is here no more, and whoever is at the other is", async () => {
    const chat = await shared();
    const processes = () => hub.db.superuser("select 1 from hub_process");
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      await until("nobody here", async () => !(await isHere(hub.call, chat)), 20_000);
      const there = await windowAt(two.call);
      for (const call of [hub.call, two.call]) assert.equal(await isHere(call, chat), true);
      // Those that the test before this killed are found dead first.
      await until("both alone", async () => (await processes()).length === 2, 10_000);
      await two.stop(signal);
      there.close();
      if (signal === "SIGTERM") assert.equal((await processes()).length, 1);
      await until("nobody here", async () => !(await isHere(hub.call, chat)), 10_000);
      await until("its row gone", async () => (await processes()).length === 1, 10_000);
      await two.start();
    }
    const here = await windowAt(hub.call);
    const there = await windowAt(two.call);
    await two.stop();
    await until("its row gone", async () => (await processes()).length === 1, 10_000);
    assert.equal(await isHere(hub.call, chat), true);
    for (const window of [here, there]) window.close();
  });
});
