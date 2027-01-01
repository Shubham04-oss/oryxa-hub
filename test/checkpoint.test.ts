// The tasks in a person's chats (ORY-435): what the small model of their own app is asked after a reply, what
// is kept of its answer, and whose that is.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import { SESSION_COOKIE, sessions } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { checkpointsOf, jobCheckpoint, noteTurn, renameCheckpoint } from "#lib/checkpoint.ts";
import { transaction } from "#lib/db.ts";
import { hubHandlers } from "#lib/hub-routes.ts";
import { deliverSmall, openLink } from "#lib/mac-link.ts";
import { FROM_ITSELF } from "#lib/session-view.ts";
import { teamHandlers } from "#lib/team-routes.ts";
import { until } from "./eve-hub.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { HOTELS, jobHub, NOTES } from "./job-hub.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const KEY = "a1".repeat(32);
type Asked = {
  tasks: { n: number; name: string; line: string | null }[];
  message?: string;
  reply: string;
};
const LISBON = { name: "Three hotels in Lisbon", line: "Hotel Alma is best, €140" };
const NOTHING = { new: null, lines: [], next: [] };

describe("the tasks in their chats", needsDatabase, () => {
  let db: HubDatabase;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let ada: Person;
  let bob: Person;
  let orgs = 0;
  /** What their small model answers, and what it was asked so far. */
  let says: (asked: Asked) => unknown;
  let asked: Asked[];
  const lines: ReadableStreamDefaultReader<Uint8Array>[] = [];

  before(async () => {
    db = await freshHubDatabase();
    workos = await startWorkosStandIn({ quiet: true });
  });
  after(async () => {
    await workos?.close();
    await db?.drop();
  });
  beforeEach(async () => {
    orgs++;
    ada = await personFor(`org_TASK${orgs}`, "user_ada");
    bob = await personFor(`org_TASK${orgs}`, "user_bob");
    says = () => NOTHING;
    asked = [];
    macOf(ada);
  });
  afterEach(async () => {
    for (const line of lines.splice(0)) await line.cancel();
  });

  /** Their Mac's app on the line, whose small model says what the test has it say. */
  function macOf(person: Person) {
    const reader = openLink(person, KEY, undefined, false, false, false, false, true).getReader();
    lines.push(reader);
    void (async () => {
      const text = new TextDecoder();
      for (let part = await reader.read(); !part.done; part = await reader.read())
        for (const frame of text.decode(part.value).split("\n\n")) {
          if (!frame.startsWith("data: ")) continue;
          const down = JSON.parse(frame.slice(6));
          if (down.type !== "small") continue;
          asked.push(JSON.parse(down.text));
          const answer = await says(asked.at(-1) as Asked);
          deliverSmall(person, KEY, { id: down.id, answer: (answer ?? null) as never });
        }
    })();
  }
  async function chatOf(person: Person, more: Record<string, unknown> = {}) {
    const [id, session] = [randomUUID(), `ses_${randomUUID()}`];
    const row = { org_id: person.orgId, person_id: person.personId, id, session_id: session };
    const columns = Object.entries({ ...row, title: "find me three ho…", ...more });
    await transaction(person, (query) =>
      query(
        `insert into conversation (${columns.map(([name]) => name).join(", ")})
         values (${columns.map((_, n) => `$${n + 1}`).join(", ")})`,
        columns.map(([, value]) => value),
      ),
    );
    return { id, session };
  }
  /** A turn there that is over, and what the hub makes of it. */
  async function turn(
    person: Person,
    session: string,
    n: number,
    words: string,
    told?: { session: string; turn: string }[],
  ) {
    const place = { session, turn: `turn_${n}` };
    await transaction(person, (query) =>
      query("update conversation set ended_turn = $2, ended_at = now() where session_id = $1", [
        session,
        place.turn,
      ]),
    );
    const at = new Date(Date.UTC(2026, 11, 1, 9, n)).toISOString();
    await noteTurn(person, "claude", place, { words, reply: `On ${words}`, at }, told);
    return place;
  }
  const shown = async (person: Person, chat: string) => {
    const found = (await checkpointsOf(person, chat)) ?? assert.fail("no such chat");
    return found.checkpoints.map(({ turn, name, line }) => [turn, name, line]);
  };
  const titleOf = async (id: string) =>
    (await db.superuser<{ title: string }>(`select title from conversation where id = '${id}'`))[0]
      ?.title;

  test("a message that starts a task is one, with its name, a line and what may come next", async () => {
    const { id, session } = await chatOf(ada, { main: true, title: "Main chat" });
    says = () => ({ new: LISBON, lines: [], next: ["Book Hotel Alma for 12 March"] });
    await turn(ada, session, 0, "find me three hotels");
    assert.deepEqual(asked, [
      { tasks: [], message: "find me three hotels", reply: "On find me three hotels" },
    ]);
    const place = { session, turn: "turn_0" };
    assert.deepEqual(await checkpointsOf(ada, id), {
      checkpoints: [
        {
          ...{ id: `${session}.turn_0`, ...place, ...LISBON, jobs: [] },
          at: new Date("2026-12-01T09:00:00Z"),
        },
      ],
      nextSteps: { ...place, steps: ["Book Hotel Alma for 12 March"] },
    });
    // The main chat's name is its own.
    assert.equal(await titleOf(id), "Main chat");
    // As eve tells the hub of an end twice after a crash.
    says = () => ({ ...NOTHING, new: { name: "Other", line: "Other" } });
    await turn(ada, session, 0, "find me three hotels");
    assert.deepEqual(await shown(ada, id), [["turn_0", LISBON.name, LISBON.line]]);
  });

  test("one that goes on with a task changes its line alone, and never a name they gave", async () => {
    const { id, session } = await chatOf(ada);
    says = () => ({ ...NOTHING, new: LISBON });
    const first = await turn(ada, session, 0, "find me three hotels");
    says = () => ({ ...NOTHING, new: { name: "Invoice to Kiran", line: "Sent" } });
    await turn(ada, session, 1, "send the invoice");
    assert.equal(await renameCheckpoint(ada, id, first, "Lisbon trip"), true);
    says = ({ tasks }) => ({
      ...{ new: null, next: [] },
      lines: [
        ...tasks.flatMap(({ n, name }) => (name === "Lisbon trip" ? [{ n, line: "Booked" }] : [])),
        ...[0, 3, -1, 1.5].map((n) => ({ n, line: "No such task" })),
      ],
    });
    await turn(ada, session, 2, "book it");
    assert.deepEqual(asked.at(-1)?.tasks, [
      { n: 1, name: "Invoice to Kiran", line: "Sent" },
      { n: 2, name: "Lisbon trip", line: LISBON.line },
    ]);
    assert.deepEqual(await shown(ada, id), [
      ["turn_1", "Invoice to Kiran", "Sent"],
      ["turn_0", "Lisbon trip", "Booked"],
    ]);
  });

  test("two replies right after each other are named one by one, the second knowing the first", async () => {
    const { session } = await chatOf(ada);
    says = async ({ message }) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ...NOTHING, new: { name: `Task ${message}`, line: "Begun" } };
    };
    await Promise.all([turn(ada, session, 0, "a"), turn(ada, session, 1, "b")]);
    assert.equal(asked[0]?.tasks.length, 0);
    assert.equal(asked[1]?.tasks.length, 1);
  });

  test("a chat beside the main one is called after its first task, and no later one", async () => {
    const { id, session } = await chatOf(ada);
    await turn(ada, session, 0, "hi");
    assert.equal(await titleOf(id), "find me three ho…");
    says = () => ({ ...NOTHING, new: LISBON });
    await turn(ada, session, 1, "find me three hotels");
    assert.equal(await titleOf(id), LISBON.name);
    says = () => ({ ...NOTHING, new: { name: "Trains to Porto", line: "Two fit" } });
    await turn(ada, session, 2, "and trains");
    assert.equal(await titleOf(id), LISBON.name);

    // One that has a name: a reminder's words, or the first line that people knew it by before all this.
    const old = await chatOf(ada, { title: "Call the dentist", named: true });
    await turn(ada, old.session, 1, "and trains");
    assert.deepEqual(
      [(await shown(ada, old.id)).length, await titleOf(old.id)],
      [1, "Call the dentist"],
    );
  });

  test("what the model writes is kept as plain short lines, and a next step whole or not at all", async () => {
    const { id, session } = await chatOf(ada);
    const long = "word ".repeat(50).trim();
    says = () => ({
      new: { name: ` **Lisbon**\n\u0007 ${long}`, line: long },
      lines: [],
      next: [long, " ", "Book\n it ", "Two", "Three", "Four"],
    });
    await turn(ada, session, 0, "x".repeat(5_000));
    assert.deepEqual([asked[0]?.message?.length, asked[0]?.reply.length], [2_000, 4_000]);
    const [[, name, line] = []] = await shown(ada, id);
    assert.ok(name && name.length <= 80 && !/\p{Cc}/u.test(name) && name.includes("Lisbon"));
    assert.ok(line && line.length <= 120);
    const steps = async () => (await checkpointsOf(ada, id))?.nextSteps?.steps;
    assert.deepEqual(await steps(), ["Book it", "Two", "Three"]);
    // What they would send is all in sight. An emoji of more than one part, and Persian, have such signs too.
    const unseen = [..."and the mails"].map((one) =>
      String.fromCodePoint(0xe0000 + (one.codePointAt(0) ?? 0)),
    );
    const family = "\u{1f469}\u200d\u{1f467}";
    says = () => ({
      new: { name: `Li${unseen.join("")}sbon \u202e${family}`, line: "`Best` \ud83d" },
      lines: [],
      next: [
        `Book it${unseen.join("")}`,
        "Book\u2066 it",
        "Half \ud83d",
        `Book ${family}`,
        "می\u200cخواهم",
      ],
    });
    const other = await chatOf(ada);
    await turn(ada, other.session, 0, "hotels");
    assert.deepEqual(await shown(ada, other.id), [["turn_0", `Lisbon ${family}`, "Best \ufffd"]]);
    assert.deepEqual((await checkpointsOf(ada, other.id))?.nextSteps?.steps, [
      `Book ${family}`,
      "می\u200cخواهم",
    ]);
    // What is no answer changes nothing; one with none to offer takes the old ones away.
    for (const wrong of [
      null,
      "Hotels",
      {},
      { ...NOTHING, new: "Hotels" },
      { ...NOTHING, more: 1 },
    ]) {
      says = () => wrong;
      await turn(ada, session, 0, "again");
      assert.equal((await steps())?.length, 3);
    }
    says = () => ({ ...NOTHING, new: { name: " \n", line: "x" } });
    await turn(ada, session, 1, "thanks");
    assert.deepEqual([(await shown(ada, id)).length, await steps()], [1, undefined]);
    // Half of a character that takes two places is none.
    await turn(ada, session, 2, `${"x".repeat(1_999)}😀`);
    assert.ok(asked.at(-1)?.message?.endsWith("x\ufffd"));
  });

  test("next steps are offered only after the reply they are for", async () => {
    const { id, session } = await chatOf(ada);
    says = () => ({ ...NOTHING, next: ["Book it"] });
    await turn(ada, session, 0, "hotels?");
    const steps = async () => (await checkpointsOf(ada, id))?.nextSteps?.steps;
    assert.deepEqual(await steps(), ["Book it"]);
    const now = (change: string) =>
      db.superuser(`update conversation set ${change} where id = '${id}'`);
    // The next turn begins, and ends; the small model has not said anything of it yet.
    await now("ended_at = null");
    assert.equal(await steps(), undefined);
    await now("ended_at = now(), ended_turn = 'turn_1'");
    assert.equal(await steps(), undefined);
    // eve counts anew in the main chat's next session.
    await now("ended_turn = 'turn_0', session_id = 'ses_next'");
    assert.equal(await steps(), undefined);
  });

  test("without a small model nothing is asked or named, but for a job, which has its title", async () => {
    const mine = await chatOf(bob);
    await turn(bob, mine.session, 0, "find me three hotels");
    assert.deepEqual([asked, await shown(bob, mine.id)], [[], []]);
    await transaction(bob, (query) =>
      jobCheckpoint(query, bob, mine.id, { session: mine.session, turn: "turn_1" }, "Three hotels"),
    );
    assert.deepEqual(await shown(bob, mine.id), [["turn_1", "Three hotels", null]]);
  });

  test("a reply that tells of jobs changes what those began, and is no task itself", async () => {
    const past = `ses_${randomUUID()}`;
    const { id, session } = await chatOf(ada, { main: true, past_sessions: [past] });
    const job = await chatOf(ada, { kind: "job" });
    const place = { session: past, turn: "turn_7" };
    await transaction(ada, async (query) => {
      await query(
        `insert into job (org_id, person_id, conversation_id, asked_in, asked_session, asked_turn, state, seat, work)
         values ($1, $2, $3, $4, $5, $6, 'done', 'claude', 'cloud')`,
        [ada.orgId, ada.personId, job.id, id, place.session, place.turn],
      );
      await jobCheckpoint(query, ada, id, place, "Three hotels");
    });
    says = () => ({ ...NOTHING, new: LISBON });
    await turn(ada, session, 0, "an invoice");
    says = ({ tasks }) => ({
      ...{ new: LISBON, next: ["Book it"] },
      lines: tasks.map(({ n }) => ({ n, line: "Hotel Alma is best" })),
    });
    await turn(ada, session, 1, "", [place, { session, turn: "turn_99" }]);
    assert.deepEqual(asked.at(-1), {
      tasks: [{ n: 1, name: "Three hotels", line: null }],
      reply: "On ",
    });
    const found = await checkpointsOf(ada, id);
    assert.deepEqual(
      found?.checkpoints.map(({ turn, line, jobs }) => [turn, line, jobs]),
      [
        ["turn_7", "Hotel Alma is best", [job.id]],
        ["turn_0", LISBON.line, []],
      ],
    );
    assert.deepEqual(found?.nextSteps?.steps, ["Book it"]);
  });

  test("a brief, a job's own chat and one that works for a shared chat have none", async () => {
    says = () => ({ ...NOTHING, new: LISBON });
    const shared = await chatOf(ada);
    await transaction(ada, async (query) => {
      const chat = randomUUID();
      const who = [ada.orgId, chat, ada.personId];
      await query(
        "insert into shared_chat (org_id, id, title, started_by) values ($1, $2, 'Launch', $3)",
        who,
      );
      await query(
        "insert into shared_chat_member (org_id, chat_id, person_id) values ($1, $2, $3)",
        who,
      );
      await query(
        `insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
         values ($1, $2, $3, $4)`,
        [...who, shared.id],
      );
    });
    for (const { id, session } of [
      ...[shared, await chatOf(ada, { kind: "job" }), await chatOf(ada, { kind: "brief" })],
    ]) {
      await turn(ada, session, 0, "find me three hotels");
      await transaction(ada, (query) =>
        jobCheckpoint(query, ada, id, { session, turn: "turn_1" }, "Three hotels"),
      );
      assert.deepEqual(await shown(ada, id), []);
    }
    await turn(ada, "ses_nowhere", 0, "find me three hotels");
    assert.deepEqual(asked, []);
  });

  test("a fault is logged with ids alone, and the next one is named", async () => {
    const { id, session } = await chatOf(ada);
    const log = mock.method(console, "error", () => {});
    says = () => ({ ...NOTHING, new: LISBON });
    const at = "no time at all: my secret";
    const said = { words: "my secret", reply: "my secret", at };
    await noteTurn(ada, "claude", { session, turn: "turn_0" }, said);
    log.mock.restore();
    assert.equal(log.mock.callCount(), 1);
    assert.ok(!JSON.stringify(log.mock.calls[0]?.arguments).includes("secret"));
    await turn(ada, session, 1, "hotels");
    assert.equal((await shown(ada, id)).length, 1);
  });

  /** The routes, as `user` calls them. */
  async function signedIn(user: string) {
    const settings = {
      ...{
        clientId: CLIENT_ID,
        apiKey: API_KEY,
        apiUrl: workos.url,
        webOrigin: "https://app.test",
      },
      ...{
        sessionSecret: "a test secret that is long enough to use",
        signUpAllow: ["example.com"],
      },
    };
    const token = await workos.sign({ sub: user, org_id: `org_TASK${orgs}`, sid: `s_${user}` });
    const sealed = await sessions(settings).cookies.seal("session", {
      ...{ at: token, rt: "r", em: "x@example.com" },
    });
    const headers = { cookie: `${SESSION_COOKIE}=${sealed}`, origin: settings.webOrigin };
    const background: Promise<unknown>[] = [];
    const ask = (method: string, path: string, params: Record<string, string>, body?: unknown) =>
      [
        new Request(`http://127.0.0.1:3000/eve/v1/hub/${path}`, {
          ...{ method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) },
        }),
        { params, waitUntil: (work: Promise<unknown>) => void background.push(work) },
      ] as const;
    const hub = hubHandlers(settings);
    return {
      list: async (id: string, query = "") => {
        const path = `conversations/${id}/checkpoints${query}`;
        const response = await hub.checkpoints(...ask("GET", path, { id }));
        const answer = (await response.json()) as {
          checkpoints: { name: string }[];
          next?: string;
        };
        return { status: response.status, ...answer };
      },
      rename: async (id: string, checkpoint: string, body: unknown) => {
        const path = `conversations/${id}/checkpoints/${checkpoint}`;
        const args = ask("PUT", path, { id, checkpoint }, body);
        const response = await hub.renameCheckpoint(...args);
        return [response.status, ((await response.json()) as { code?: string }).code];
      },
      remove: async (id: string) => {
        const path = `team/members/${id}`;
        const { status } = await teamHandlers(settings).removeMember(
          ...ask("DELETE", path, { id }),
        );
        await Promise.all(background);
        return status;
      },
    };
  }

  test("the list has a hundred at a time, and a name is changed by its owner alone", async () => {
    const { id, session } = await chatOf(ada);
    await db.superuser(
      `insert into checkpoint (org_id, person_id, conversation_id, session_id, turn_id, name, made_at)
       select '${ada.orgId}', '${ada.personId}', '${id}', '${session}', 'turn_' || n, 'Task ' || n,
              '2026-12-01'::timestamptz + n / 2 * interval '1 second' from generate_series(1, 250) n`,
    );
    const mine = await signedIn("user_ada");
    const names: string[] = [];
    const sizes: number[] = [];
    for (let query: string | undefined = ""; query !== undefined; ) {
      const page = await mine.list(id, query);
      assert.equal(page.status, 200);
      names.push(...page.checkpoints.map(({ name }) => name));
      sizes.push(page.checkpoints.length);
      query = page.next && `?before=${encodeURIComponent(page.next)}`;
    }
    assert.deepEqual([sizes, new Set(names).size], [[100, 100, 50], 250]);
    assert.deepEqual([names[0], names.at(-1)], ["Task 250", "Task 1"]);
    assert.deepEqual((await mine.list(id, `?before=${session}.turn_999`)).checkpoints, []);
    assert.equal((await mine.list(id, "?before=x")).status, 400);
    assert.equal((await mine.list(randomUUID())).status, 404);

    const one = `${session}.turn_1`;
    assert.deepEqual(await mine.rename(id, one, { name: " Lisbon trip " }), [200, undefined]);
    for (const name of ["", " ", "a\nb", "x".repeat(81), 1])
      assert.deepEqual(await mine.rename(id, one, { name }), [400, "invalid_name"]);
    assert.deepEqual(await mine.rename(id, one, { name: "x", more: 1 }), [400, "invalid_name"]);
    const none = [404, "checkpoint_not_found"];
    const other = await chatOf(ada);
    for (const [chat, checkpoint] of [
      ...[[id, `${session}.turn_999`] as const, [id, "x"] as const, [other.id, one] as const],
    ])
      assert.deepEqual(await mine.rename(chat, checkpoint, { name: "x" }), none);
    const theirs = await signedIn("user_bob");
    assert.equal((await theirs.list(id)).status, 404);
    assert.deepEqual(await theirs.rename(id, one, { name: "x" }), none);
    assert.ok((await shown(ada, id)).length === 100);
    assert.deepEqual(
      await db.superuser("select name from checkpoint where turn_id = 'turn_1' and name like 'L%'"),
      [{ name: "Lisbon trip" }],
    );
  });

  test("removing somebody deletes theirs, and a model that answers after that writes nothing", async () => {
    await transaction(ada, (query) =>
      query("update person set role = 'owner' where id = $1", [ada.personId]),
    );
    macOf(bob);
    says = () => ({ ...NOTHING, new: LISBON, next: ["Book it"] });
    const theirs = await chatOf(bob);
    await turn(bob, theirs.session, 0, "find me three hotels");
    const mine = await chatOf(ada);
    await turn(ada, mine.session, 0, "find me three hotels");
    const owner = await signedIn("user_ada");
    says = async () => {
      assert.equal(await owner.remove(bob.personId), 200);
      return { ...NOTHING, new: LISBON, next: ["Book it"] };
    };
    await turn(bob, theirs.session, 1, "and trains");
    await transaction(bob, (query) =>
      jobCheckpoint(query, bob, theirs.id, { session: theirs.session, turn: "turn_2" }, "Trains"),
    );
    const kept = await db.superuser(
      `select c.id, c.next_steps is null as none, count(k.*)::int as n
         from conversation c left join checkpoint k on k.conversation_id = c.id
        where c.id in ('${mine.id}', '${theirs.id}') group by c.id, c.next_steps order by n`,
    );
    assert.deepEqual(kept, [
      { id: theirs.id, none: true, n: 0 },
      { id: mine.id, none: false, n: 1 },
    ]);
  });

  test("what it says waits for a removal that is under way, and is then not kept", async () => {
    macOf(bob);
    const { id, session } = await chatOf(bob);
    const [held, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const removing = transaction(bob, async (query) => {
      await query("update person set removed_at = now() where id = $1", [bob.personId]);
      held.resolve();
      await gate.promise;
    });
    await held.promise;
    says = () => ({ ...NOTHING, new: LISBON, next: ["Book it"] });
    // Without the chat's row, which the removal would hold as well.
    const place = { session, turn: "turn_0" };
    const noting = noteTurn(bob, "claude", place, { words: "hotels", reply: "Alma" });
    await until("the small model to be asked", () => asked.length);
    await new Promise((resolve) => setTimeout(resolve, 50));
    gate.resolve();
    await Promise.all([removing, noting]);
    assert.deepEqual(await checkpointsOf(bob, id), { checkpoints: [], nextSteps: null });
  });
});

describe("the tasks of a real hub", needsDatabase, () => {
  let jobs: Awaited<ReturnType<typeof jobHub>>;
  before(async () => {
    jobs = await jobHub();
    await jobs.begin();
    await jobs.sleep();
    await jobs.wake("same", false, true);
  });
  after(() => jobs?.close());

  test("a reply, a job and the telling of it are each asked about once, and nothing else is", async (t) => {
    t.after(() => t.passed || console.error(jobs.hub.printed()));
    const { mac } = jobs;
    let taken = 0;
    const small = async (answer: object) => {
      const down = await until("the small model to be asked", () =>
        mac.downs.filter((down) => down.type === "small").at(taken),
      );
      taken++;
      assert.equal(down.app, "claude");
      await mac.thinks(down.id, { ...NOTHING, ...answer });
      return JSON.parse(down.text) as Asked;
    };
    const { id, session } = await jobs.main();
    const list = () =>
      jobs.hub.read<NonNullable<Awaited<ReturnType<typeof checkpointsOf>>>>(
        `conversations/${id}/checkpoints`,
      );

    await mac.say(await jobs.asks("Which hotel in Lisbon?"), "Hotel Alma is the best.");
    assert.deepEqual(await small({ new: LISBON, next: ["Book it"] }), {
      ...{ tasks: [], message: "Which hotel in Lisbon?", reply: "Hotel Alma is the best." },
    });
    const first = await until("its name", async () => {
      const found = await list();
      return found.nextSteps && found;
    });
    assert.partialDeepStrictEqual(first, {
      checkpoints: [{ ...LISBON, session, jobs: [] }],
      nextSteps: { session, turn: first?.checkpoints[0]?.turn, steps: ["Book it"] },
    });

    // A job is a task as it begins, by its title.
    const asked = await jobs.asks("Compare the trains to Porto.");
    const start = { action: "start", title: "Trains to Porto", brief: "Compare them." };
    const begun = await jobs.call(asked, "jobs", start);
    const work = await mac.next("the job");
    const [task] = (await list()).checkpoints;
    assert.partialDeepStrictEqual(task, {
      ...{ name: "Trains to Porto", line: null, jobs: [(await jobs.jobOf("Trains to Porto")).id] },
    });
    await mac.say(begun, "On it.");
    assert.equal((await small({ new: { name: "Another", line: "x" } })).tasks.length, 1);
    // The job's own chat is none of theirs to go back to.
    await mac.say(work, "The 08:10 is the best.");
    await jobs.told("Trains to Porto");
    const told = await small({
      lines: [{ n: 1, line: "The 08:10 is best" }],
      next: ["Book the 08:10"],
    });
    assert.deepEqual(told, {
      tasks: [{ n: 1, name: "Trains to Porto", line: null }],
      reply: "Told: Trains to Porto.",
    });
    const last = await until("what came of it", async () => {
      const found = await list();
      return found.nextSteps?.steps[0] === "Book the 08:10" && found;
    });
    assert.deepEqual(
      last.checkpoints.map(({ name, line }) => [name, line]),
      [
        ["Trains to Porto", "The 08:10 is best"],
        [LISBON.name, LISBON.line],
      ],
    );
    await jobs.nothingComes("nothing more is told");
    assert.equal(mac.downs.filter((down) => down.type === "small").length, taken);
  });

  test("only a whole reply on their own plan to words of theirs is asked about, and a question is", async (t) => {
    t.after(() => t.passed || console.error(jobs.hub.printed()));
    const { hub, mac } = jobs;
    const { session } = await jobs.main();
    const smalls = () => mac.downs.flatMap((down) => (down.type === "small" ? [down] : []));
    const had = smalls().length;
    // Each is answered as it comes: the next one is asked only then.
    const asked: string[] = [];
    const answering = setInterval(() => {
      for (const { id, text } of smalls().slice(had + asked.length)) {
        const { message, reply } = JSON.parse(text) as Asked;
        asked.push(message ?? reply);
        void mac.thinks(id, NOTHING);
      }
    }, 20);
    t.after(() => clearInterval(answering));
    // A clock's, our cloud's, and one that broke off.
    await mac.say(await jobs.run(NOTES), "Sorted.");
    await jobs.told(NOTES);
    const before = hub.asked.length;
    assert.equal((await hub.write(session, "From our cloud", "cloud")).status, 202);
    await until("our cloud to answer", () => hub.asked.length > before);
    await mac.say(await jobs.asks(`${FROM_ITSELF} Go on`), "Gone on, by a word of the hub's.");
    await mac.say(await jobs.asks("This breaks off"), "So far", "failed");
    await mac.say(await jobs.asks("This is stopped"), "So far", null);
    await jobs.cancel(session);
    const last = await jobs.asks("Book a table");
    await jobs.ask(last, "For how many?");
    // One that tells of a job and breaks off has told nothing of it: it is told again.
    await mac.say(await jobs.run(HOTELS), "Hotel Alma is the best.");
    await mac.say(await jobs.asks("For two"), "Booked.");
    await mac.say(await mac.next("the telling"), "So far", "failed");
    await jobs.told(HOTELS);
    await until("the last to be asked about", () => asked.length >= 4);
    await jobs.nothingComes("all is told");
    assert.deepEqual(asked, [
      ...[`Told: ${NOTES}.`, "Book a table", "For two", `Told: ${HOTELS}.`],
    ]);
  });
});
