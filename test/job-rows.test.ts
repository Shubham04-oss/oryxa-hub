// How the row of a job moves by what eve says of its turns (ORY-432), in the orders that a running hub
// seldom has: a hook that runs twice, or late, or a look in the middle. The rest is in test/job.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import { emptySessionView, foldEvents, type ReceivedEvent } from "eve/events";
import { SessionNotActiveError } from "eve/sessions";
import pg from "pg";
import hook from "#hooks/job.ts";
import { callerOf } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { editDocument, writeDocument } from "#lib/document.ts";
import { eventId } from "#lib/events.ts";
import {
  atJobsSeat,
  checkJobs,
  endJob,
  handOver,
  JOB,
  jobBegan,
  jobIn,
  jobsOf,
  moveOn,
  restCame,
  saysHowFar,
  settleHandOver,
  standingOf,
  startJob,
  stopJobs,
  taskBegins,
  tellJob,
} from "#lib/job.ts";
import { openLink } from "#lib/mac-link.ts";
import { HANDS_OVER, oneBrowser } from "#lib/permission.ts";
import { keepChannel } from "#lib/scheduler.ts";
import { GO_ON, HAND_OVER, REMINDER } from "#lib/session-view.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

describe("the row of a job", needsDatabase, () => {
  let db: HubDatabase;
  let dir: string;
  const cwd = process.cwd();
  let ada: Person;
  let people = 0;
  /** eve's name of its chat, and the chat that asked for it. */
  let session: string;
  let main: { id: string; session: string };
  let eve: ChannelStandIn;

  before(async () => {
    db = await freshHubDatabase();
    // The local event log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "job-rows-"));
    process.chdir(dir);
  });
  after(async () => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
    await db.drop();
  });
  beforeEach(async () => {
    ada = await personFor("org_01JOBS", `user_${++people}`);
    session = `s_job_${people}`;
    main = { id: randomUUID(), session: `s_main_${people}` };
    const own = randomUUID();
    eve = new ChannelStandIn();
    keepChannel(eve.channel);
    await transaction(ada, async (query) => {
      for (const [id, name] of [
        [main.id, main.session],
        [own, session],
      ])
        await query(
          "insert into conversation (org_id, person_id, id, session_id, title) values ($1, $2, $3, $4, 'x')",
          [ada.orgId, ada.personId, id, name],
        );
    });
    await taskBegins(ada, { id: own, askedIn: main.id, seat: "claude" });
  });
  // The hub counts all that are at work, also what a test leaves behind.
  afterEach(() => stopJobs(ada, {}));

  const row = async () =>
    (
      await db.superuser(
        `select state, why, ended_turn, handed_turn, batch from job where person_id = '${ada.personId}'`,
      )
    )[0];
  const send = async () => {
    const batch = randomUUID();
    await db.superuser(`update job set batch = '${batch}' where person_id = '${ada.personId}'`);
    return batch;
  };

  /** One more job of theirs, as it stands; `ago` is for how many minutes. Gives its chat's id. */
  const add = (
    who: Person,
    title: string,
    how: {
      state?: string;
      why?: string;
      at?: string;
      ended?: string;
      browser?: true;
      ago?: number;
    },
  ) =>
    transaction(who, async (query) => {
      const { state = "in_line", why, at, ended, browser = false, ago = 0 } = how;
      const [own, asked] = [randomUUID(), randomUUID()];
      for (const [id, name] of [
        [own, at],
        [asked, undefined],
      ])
        await query(
          "insert into conversation (org_id, person_id, id, session_id, title) values ($1, $2, $3, $4, $5)",
          [who.orgId, who.personId, id, name ?? null, title],
        );
      const brief = state === "in_line" ? { brief: title, said: "", cut: false } : null;
      await query(
        `insert into job (org_id, person_id, conversation_id, asked_in, seat, work, state, why, ended_turn,
                          browser, brief, heard_at)
         values ($1, $2, $3, $4, 'claude', 'mac', $5, $6, $7, $8, $9, now() - $10 * interval '1 minute')`,
        [
          ...[who.orgId, who.personId, own, asked, state, why ?? null, ended ?? null, browser],
          ...[brief && JSON.stringify(brief), ago],
        ],
      );
      return own;
    });
  /** The work that jobs were sent, by its last line, in the order it was sent. */
  const begun = () => eve.sent.map(({ text }) => text.split("\n").at(-1));
  const stands = async (id: string) =>
    (
      await db.superuser<{
        state: string;
        why: string | null;
        ended_turn: string | null;
        brief: string | null;
      }>(`select state, why, ended_turn, brief from job where conversation_id = '${id}'`)
    )[0];

  test("five are at work for everyone, tasks included, and whoever waits for a place has the next", async () => {
    const bea = await personFor("org_01JOBS", "user_bea");
    const lines = [ada, bea].map((who) => openLink(who, "a1".repeat(32)).getReader());
    const inLine = async (who: Person, titles: string[]) => {
      for (const title of titles) await add(who, title, {});
    };
    try {
      // Her task is one of the three that one person has.
      await jobBegan(ada, session, true);
      await inLine(ada, ["A1", "A2", "A3"]);
      await inLine(bea, ["B1", "B2", "B3"]);
      await moveOn(ada);
      assert.deepEqual(begun(), ["A1", "A2"]);
      await moveOn(bea);
      assert.deepEqual(begun(), ["A1", "A2", "B1", "B2"]);
      await moveOn(ada);
      assert.equal(begun().length, 4);
      await endJob(ada, session, "turn_0", { state: "done" });
      await moveOn(ada);
      assert.deepEqual(begun(), ["A1", "A2", "B1", "B2", "B3"]);
      // One whose end the hub never heard of holds its place for an hour, and no longer.
      await moveOn(ada);
      assert.equal(begun().length, 5);
      const now = Date.now();
      mock.method(Date, "now", () => now + 61 * 60_000);
      await moveOn(ada);
      assert.equal(begun().at(-1), "A3");
    } finally {
      mock.restoreAll();
      for (const line of lines) await line.cancel();
      await stopJobs(bea, {});
    }
  });

  const plan = { seat: "claude", cloud: false } as const;
  const start = (who: Person, from: string, title: string) =>
    startJob(who, { session: from, turn: "turn_0", call: title, said: "" }, plan, {
      ...{ title, brief: title, browser: false, agent: null },
    });

  test("one who starts another as a place comes free does not pass whoever waits for it", async () => {
    const bea = await personFor("org_01JOBS", "user_bea");
    const lines = [ada, bea].map((who) => openLink(who, "a1".repeat(32)).getReader());
    try {
      await jobBegan(ada, session, true);
      await add(ada, "A1", {});
      await moveOn(ada);
      for (const title of ["B1", "B2", "B3"]) await add(bea, title, { at: `s_${title}_${people}` });
      await moveOn(bea);
      await add(ada, "A2", {});
      await moveOn(ada);
      assert.deepEqual(begun(), ["A1", "B1", "B2", "B3"]);
      // One of hers ends, and she starts another before the line has moved.
      await endJob(bea, `s_B1_${people}`, "turn_0", { state: "done" });
      const { state } = await start(bea, `s_B2_${people}`, "B4");
      assert.deepEqual([begun().at(-1), state], ["A2", "in_line"]);
    } finally {
      for (const line of lines) await line.cancel();
      await stopJobs(bea, {});
    }
  });

  test("a job begins in no chat that was there before it", async () => {
    await transaction(ada, (query) =>
      query(
        "insert into conversation (org_id, person_id, id, session_id, title) values ($1, $2, $3, $4, 'x')",
        [ada.orgId, ada.personId, eventId("job", main.session, "T"), `s_other_${people}`],
      ),
    );
    await assert.rejects(start(ada, main.session, "T"), /no job can begin/);
  });

  test("a job has the documents that it wrote, and a task those of its last run", async () => {
    const bea = await personFor("org_01JOBS", "user_bea");
    const write = async (who: Person, title: string, by = session) =>
      (await writeDocument(who, { title, body: "x", session: by })).id;
    const listed = async () => (await jobsOf(ada, main.id))[0]?.documents;
    assert.deepEqual(await listed(), []);
    const [plan, report] = [await write(ada, "Plan"), await write(ada, "Report")];
    await write(ada, "Another", main.session);
    await write(bea, "Hers");
    await editDocument(ada, plan, { body: "y" });
    assert.deepEqual(await listed(), [
      { id: plan, title: "Plan", version: 2 },
      { id: report, title: "Report", version: 1 },
    ]);
    const { id } = (await jobsOf(ada, main.id))[0] ?? assert.fail("no job");
    // And how far it says it is.
    const howFar = async () => (await jobsOf(ada, main.id))[0]?.progress;
    assert.equal(await saysHowFar(ada, session, { done: 2, of: 9 }), true);
    assert.deepEqual(await howFar(), { done: 2, of: 9 });
    await taskBegins(ada, { id, askedIn: main.id, seat: "claude" });
    assert.deepEqual(await listed(), []);
    assert.equal(await howFar(), undefined);
    await stopJobs(ada, { id });
    assert.equal(await saysHowFar(ada, session, { done: 3, of: 9 }), false, "it is over");
    await editDocument(ada, report, { body: "z" });
    assert.deepEqual(await listed(), [{ id: report, title: "Report", version: 2 }]);
  });

  test("an end that comes twice counts once, also while it is being told", async () => {
    await endJob(ada, session, "turn_0", { state: "done" });
    const batch = await send();
    await endJob(ada, session, "turn_0", { state: "done" });
    assert.partialDeepStrictEqual(await row(), { ended_turn: "turn_0", batch });
    await settleHandOver(ada, batch, { state: "done" });
    const told = await row();
    assert.partialDeepStrictEqual(told, { handed_turn: "turn_0", batch: null });
    await endJob(ada, session, "turn_0", { state: "failed", why: "error" });
    assert.deepEqual(await row(), told);
  });

  /** The asking chat, as eve tells of it: each fact with its data. */
  const says = (...facts: [string, object][]) => eve.lines.set(main.session, linesOf(facts));
  const linesOf = (facts: [string, object][]) =>
    facts.map(([type, data], line) => ({
      ...{ type, data },
      meta: { at: "2026-12-25T07:28:00.000Z", endOfLine: true, position: { line, index: 0 } },
    }));
  /** A message that begins a turn there, or joins the one that `cause` began, and how that ended. */
  const begins = (
    turnId: string,
    metadata: object,
    more = {},
    parts: object[] = [],
  ): [string, object][] => [
    ["delivery.admitted", { deliveryId: `d_${turnId}`, metadata, ...more }],
    ["turn.started", { turnId, follows: null, cause: { deliveryId: `d_${turnId}` }, metadata }],
    ["delivery.consumed", { deliveryId: `d_${turnId}`, turnId, parts }],
  ];
  const ends = (turnId: string, value: string): [string, object][] => [
    ["content.completed", { kind: "text", partId: `p_${turnId}`, phase: "reply", value }],
    ["turn.settled", { turnId, outcome: "completed", reply: [`p_${turnId}`] }],
  ];
  /** Their Mac is there for this. */
  const online = async (work: () => Promise<void>) => {
    const line = openLink(ada, "a1".repeat(32)).getReader();
    try {
      await work();
    } finally {
      await line.cancel();
    }
  };
  const told = () => eve.sent.filter(({ to, text }) => to === main.session && text === HAND_OVER);

  test("one that was just sent is not sent again, whether its turn has begun or is about to", () =>
    online(async () => {
      await endJob(ada, session, "turn_0", { state: "done" });
      const batch = await send();
      const begun = begins("turn_1", { [HANDS_OVER]: batch });
      for (const facts of [begun.slice(0, 1), begun]) {
        says(...facts);
        await handOver(ada, main.id);
        assert.deepEqual(told(), []);
        assert.partialDeepStrictEqual(await row(), { handed_turn: null, batch });
      }
    }));

  test("one that eve dropped is sent anew, and a second try that it dropped is not that", () =>
    online(async () => {
      await endJob(ada, session, "turn_0", { state: "done" });
      const batch = await send();
      const dropped: [string, object][] = [
        ["delivery.admitted", { deliveryId: "d_d", metadata: { [HANDS_OVER]: batch } }],
        ["delivery.settled", { deliveryId: "d_d", outcome: "ignored" }],
      ];
      // eve notes it at once, and takes the first try up later: once their own turn is over.
      const theirs = [...begins("turn_1", {}), ...ends("turn_1", "All right.")];
      const first = begins("turn_2", { [HANDS_OVER]: batch });
      says(...dropped, ...theirs, ...first);
      await handOver(ada, main.id);
      assert.deepEqual(told(), []);
      assert.partialDeepStrictEqual(await row(), { handed_turn: null, batch });
      says(...dropped, ...theirs, ...first, ...ends("turn_2", "Your notes are sorted.\n\nDone."));
      await handOver(ada, main.id);
      assert.deepEqual(told(), []);
      assert.partialDeepStrictEqual(await row(), { handed_turn: "turn_0", batch: null });

      await endJob(ada, session, "turn_3", { state: "done" });
      const next = await send();
      says(
        ["delivery.admitted", { deliveryId: "d_e", metadata: { [HANDS_OVER]: next } }],
        [...(["delivery.settled", { deliveryId: "d_e", outcome: "ignored" }] as const)],
      );
      await handOver(ada, main.id);
      assert.equal(told().length, 1);
      assert.notEqual(told()[0]?.options.idempotencyKey, next);
    }));

  test("a chat that works for a shared one is told after an upgrade too, in its next session", () =>
    online(async () => {
      const chat = randomUUID();
      await db.superuser(`insert into shared_chat (org_id, id, title, started_by)
        values ('${ada.orgId}', '${chat}', 'Launch', '${ada.personId}')`);
      await db.superuser(`insert into shared_chat_member (org_id, chat_id, person_id)
        values ('${ada.orgId}', '${chat}', '${ada.personId}')`);
      await db.superuser(`insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
        values ('${ada.orgId}', '${chat}', '${ada.personId}', '${main.id}')`);
      await endJob(ada, session, "turn_0", { state: "done" });
      eve.stranded.add(main.session);
      await handOver(ada, main.id);
      assert.deepEqual(
        eve.sent.map(({ to, text }) => [to, text]),
        [["session_1", HAND_OVER]],
      );
      const [asked] = await db.superuser(
        `select c.id, c.session_id, c.past_sessions, c.main from job j
           join conversation c on c.person_id = j.person_id and c.id = j.asked_in
          where j.person_id = '${ada.personId}'`,
      );
      assert.deepEqual(asked, {
        ...{ id: main.id, session_id: "session_1", past_sessions: [main.session], main: false },
      });
    }));

  const pickedOf = (attributes: object | undefined) => {
    const { mac_seat, mac_model, mac_effort } = attributes as Record<string, unknown>;
    return [mac_seat, mac_model, mac_effort];
  };

  test("it is told on the plan of what ended last, and after a turn of theirs on that one's", () =>
    online(async () => {
      const seats = () => told().map(({ options }) => pickedOf(options.auth?.attributes));
      // Older, and it ended later than the one that could not be told on its plan.
      await jobBegan(ada, session, true);
      const other = { id: randomUUID(), session: `${session}_b` };
      await transaction(ada, (query) =>
        query(
          "insert into conversation (org_id, person_id, id, session_id, title) values ($1, $2, $3, $4, 'y')",
          [ada.orgId, ada.personId, other.id, other.session],
        ),
      );
      const codex = ["codex", "o9", "high"];
      const plan = { seat: "codex", model: "o9", effort: "high" } as const;
      await taskBegins(ada, { id: other.id, askedIn: main.id, ...plan });
      await endJob(ada, other.session, "turn_0", { state: "done" });
      // Also when a turn of theirs has just ended there: nothing was tried on that one's plan yet.
      await handOver(ada, main.id, { seat: "claude" });
      assert.deepEqual(seats(), [codex]);
      const tried = async () =>
        settleHandOver(ada, String(told().at(-1)?.options.idempotencyKey), {
          ...{ state: "failed", why: "signed_out" },
        });
      await tried();
      await handOver(ada, main.id);
      assert.equal(told().length, 1);
      await endJob(ada, session, "turn_0", { state: "done" });
      await handOver(ada, main.id);
      const claude = ["claude", undefined, undefined];
      assert.deepEqual(seats(), [codex, claude]);
      // With what they picked for that turn, and with its app's default if that was nothing.
      await tried();
      await handOver(ada, main.id, { seat: "codex", model: "o9-mini" });
      assert.deepEqual(seats(), [codex, claude, ["codex", "o9-mini", undefined]]);
      await tried();
      await handOver(ada, main.id, { seat: "codex" });
      assert.deepEqual(seats().at(-1), ["codex", undefined, undefined]);
    }));

  test("a message in its chat is for the app the job has, with what was picked for that one alone", async () => {
    const caller = (seat?: string, picked = {}) => {
      const mine = callerOf(ada);
      const here = { ...(seat && { mac_seat: seat }), mac_work: "cloud", mac_files: "yes" };
      return { ...mine, attributes: { ...mine.attributes, ...here, ...picked } };
    };
    const big = { mac_model: "big", mac_effort: "high" };
    const at = async (from: ReturnType<typeof caller>, fromMac = true) => {
      const { attributes } = await atJobsSeat(from, { session, chat: null }, fromMac);
      // A file sent with it reaches that app as well.
      assert.equal(attributes.mac_files, "yes");
      return pickedOf(attributes);
    };
    const nothing = ["claude", undefined, undefined];
    assert.deepEqual(await at(caller("claude", big)), ["claude", "big", "high"]);
    assert.deepEqual(await at(caller("codex", big)), nothing);
    assert.deepEqual(await at(caller("claude", big), false), [undefined, undefined, undefined]);
    // What was picked for the work holds where that window has another app, or our cloud.
    const plan = { seat: "claude", model: "small", effort: "low" } as const;
    const { id } = await transaction(ada, async (query) => {
      const sql = "select id from conversation where session_id = $1";
      return (await query<{ id: string }>(sql, [session]))[0] ?? assert.fail();
    });
    await taskBegins(ada, { id, askedIn: main.id, ...plan });
    assert.deepEqual(await at(caller("claude", big)), ["claude", "big", "high"]);
    assert.deepEqual(await at(caller("claude")), nothing, "their window has that one's default");
    for (const seat of ["codex", undefined])
      assert.deepEqual(await at(caller(seat, seat && big)), ["claude", "small", "low"]);
    // A task that runs again has what it was set with by then.
    await taskBegins(ada, { id, askedIn: main.id, seat: "claude" });
    assert.deepEqual(await at(caller("codex", big)), nothing);
  });

  test("one that is given up after its last end was tried has that told, as an end of its own", async () => {
    await endJob(ada, session, "turn_0", { state: "done" });
    await settleHandOver(ada, await send(), { state: "stopped" });
    // It went on, and eve knows of no turn there.
    await jobBegan(ada, session, false);
    await db.superuser(
      "update job set heard_at = now() - interval '1 hour' where state = 'working'",
    );
    await longUp(() => checkJobs(ada, 0));
    const given = await row();
    assert.partialDeepStrictEqual(given, { state: "failed", why: "error" });
    assert.match(String(given?.ended_turn), /^none-/);
  });

  test("a rest that broke off too changes nothing for one that was given up before", async () => {
    await endJob(ada, session, "turn_0", { state: "failed", why: "mac_closed" });
    await settleHandOver(ada, await send(), { state: "done" });
    const before = await row();
    const words =
      "Your Mac app was restarted, or another Mac took over, so I had to stop here. Ask again to go on.";
    await restCame(ada, session, "turn_0", words);
    assert.deepEqual(await row(), before);
  });

  test("nor does a rest that came after they had written there, which is dropped", async () => {
    await endJob(ada, session, "turn_0", { state: "failed", why: "mac_closed" });
    const before = await row();
    const facts = [
      ...begins("turn_0", { [JOB]: "x" }),
      ...ends("turn_0", "Half\n\nYour Mac is asleep."),
      ...begins("turn_1", {}),
      ...ends("turn_1", "Never mind, then."),
      ...begins("turn_2", {}, { reply: true }),
      ["turn.settled", { turnId: "turn_2", outcome: "cancelled" }] as [string, object],
    ];
    says(...facts);
    const view = foldEvents(emptySessionView(), eve.lines.get(main.session) as ReceivedEvent[]);
    const caller = callerOf(ada);
    const current = { ...caller, attributes: { ...caller.attributes, mac_rest_for: "turn_0" } };
    const ctx = { view, session: { id: session, auth: { current } } };
    await hook.events?.["turn.settled"]?.({ data: { turnId: "turn_2" } } as never, ctx as never);
    assert.deepEqual(await row(), before);
    assert.deepEqual(eve.sent, []);
  });

  test("a paused one keeps its place and its browser, and a stop passes both on", () =>
    online(async () => {
      await endJob(ada, session, "turn_0", { state: "paused" });
      const table = await add(ada, "Table", { state: "paused", browser: true });
      await add(ada, "Taxi", { browser: true, ago: 3 });
      await add(ada, "Room", { ago: 2 });
      await add(ada, "Boat", { ago: 1 });
      await moveOn(ada);
      await moveOn(ada);
      assert.deepEqual(begun(), ["Room"]);
      const looks = { session: { id: main.session, auth: { current: callerOf(ada) } } };
      const no = await oneBrowser({ ...looks, toolName: "browser_look" } as never);
      assert.match(JSON.stringify(no), /denied.+Table/);
      await stopJobs(ada, { id: table });
      await until("the next to begin", () => begun().length === 2);
      assert.deepEqual(begun(), ["Room", "Taxi"]);
    }));

  test("one that comes back to a browser which another has goes on once it is free, before the rest", () =>
    online(async () => {
      const on = () => eve.sent.map(({ to, text }) => [to, text]);
      const back = { state: "failed", why: "mac_closed", browser: true, ended: "turn_0" } as const;
      const [at, other] = [`${session}_table`, `${session}_taxi`];
      const table = await add(ada, "Table", { ...back, at });
      await add(ada, "Taxi", { state: "working", browser: true, at: other });
      const boat = await add(ada, "Boat", { browser: true, ago: 5 });
      await restCame(ada, at, "turn_0", "and the rest.");
      await moveOn(ada);
      assert.deepEqual(on(), []);
      assert.equal((await stands(table))?.state, "in_line");
      await endJob(ada, other, "turn_0", { state: "done" });
      await moveOn(ada);
      assert.deepEqual(on(), [[at, GO_ON]]);
      assert.equal(eve.sent[0]?.options.auth?.attributes.mac_seat, "claude");
      assert.equal((await stands(table))?.state, "working");

      // What they correct meanwhile it has in place of that.
      await stopJobs(ada, { id: boat });
      await endJob(ada, at, "turn_1", { state: "paused" });
      await add(ada, "Train", { state: "working", browser: true, at: other.concat("_2") });
      await db.superuser(
        `update job set state = 'failed', why = 'mac_closed' where conversation_id = '${table}'`,
      );
      await restCame(ada, at, "turn_1", "and the rest.");
      const asked = { session: main.session, turn: "turn_9", call: "c1", said: "No, Porto" };
      await db.superuser(
        `update job set asked_in = '${main.id}' where conversation_id = '${table}'`,
      );
      assert.equal((await tellJob(ada, asked, table, "In Porto.")).state, "in_line");
      await endJob(ada, `${other}_2`, "turn_0", { state: "done" });
      eve.sent = [];
      await moveOn(ada);
      assert.deepEqual([eve.sent[0]?.to, begun()], [at, ["In Porto."]]);
    }));

  test("its own chat shows what it is to do while it waits in line, and no longer", async () => {
    const shown = async (id: string) =>
      (await transaction(ada, (query) => jobIn(query, id)))?.job as Record<string, unknown>;
    const [room, taxi] = [await add(ada, "Room", { browser: true }), await add(ada, "Taxi", {})];
    assert.partialDeepStrictEqual(await shown(room), {
      ...{ state: "in_line", brief: "Room", browses: true },
    });
    assert.equal((await shown(taxi)).brief, "Taxi");
    assert.ok(!("browses" in (await shown(taxi))));
    // One that comes back to its chat has nothing new to show.
    await db.superuser(`update job set brief = 'null' where conversation_id = '${taxi}'`);
    assert.ok(!("brief" in (await shown(taxi))));
    const works = await add(ada, "Boat", { state: "working", at: session });
    assert.ok(!("brief" in (await shown(works))));
    assert.equal(await transaction(ada, (query) => jobIn(query, main.id)), undefined);
  });

  test("one that asks passes its place on, and a look at them has the line move too", () =>
    online(async () => {
      const own = [session, `${session}_b`, `${session}_c`];
      for (const at of own.slice(1)) await add(ada, "At work", { state: "working", at });
      await add(ada, "Room", { ago: 2 });
      await add(ada, "Boat", { ago: 1 });
      await moveOn(ada);
      assert.deepEqual(begun(), []);
      const request = { kind: "approval", prompt: "Send it?" };
      const asks: [string, object][] = [
        ...begins("turn_0", { [JOB]: "x" }),
        ["interaction.opened", { interactionId: "i0", subject: { turnId: "turn_0" }, request }],
      ];
      says(...asks);
      const view = foldEvents(emptySessionView(), eve.lines.get(main.session) as ReceivedEvent[]);
      const ctx = { view, session: { id: session, auth: { current: callerOf(ada) } } };
      await hook.events?.["interaction.opened"]?.(
        { data: asks.at(-1)?.[1] } as never,
        ctx as never,
      );
      await until("the first in line", () => begun().length === 1);
      assert.deepEqual(begun(), ["Room"]);
      // A hub that has just started has nothing else that would begin them.
      await db.superuser(
        `update job set state = 'done' where state = 'working' and person_id = '${ada.personId}'`,
      );
      await longUp(() => checkJobs(ada, 0));
      assert.deepEqual(begun(), ["Room", "Boat"]);
    }));

  const asking = () => ({ session: main.session, turn: "turn_9", call: "c1", said: "No, Porto" });
  const ownId = async () => (await jobsOf(ada, main.id))[0]?.id ?? assert.fail("no job");

  test("a correction waits for what was just sent to begin, and cuts that short", async () => {
    const id = await ownId();
    const told = tellJob(ada, asking(), id, "In Porto.");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(eve.sent, []);
    eve.turns.set(session, "turn_4");
    assert.equal((await told).state, "working");
    assert.deepEqual(eve.cancelled, [{ to: session, turnId: "turn_4" }]);
    assert.deepEqual(begun(), ["In Porto."]);
    // That turn's end is not the job's.
    await endJob(ada, session, "turn_4", { state: "stopped" });
    assert.partialDeepStrictEqual(await row(), { state: "working", ended_turn: "turn_4" });
  });

  test("a stop that comes in the middle of a correction holds", async () => {
    const id = await ownId();
    const told = tellJob(ada, asking(), id, "In Porto.");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await stopJobs(ada, { id })).length, 1);
    assert.equal((await told).state, "stopped");
    assert.deepEqual(eve.sent, []);
  });

  test("a correction to one that ends meanwhile waits in line, and takes nothing from the next", () =>
    online(async () => {
      const id = await ownId();
      await db.superuser(`update job set browser = true where conversation_id = '${id}'`);
      const next = await add(ada, "Table", { browser: true, ago: 1 });
      const told = tellJob(ada, asking(), id, "In Porto.");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await endJob(ada, session, "turn_0", { state: "done" });
      await moveOn(ada);
      assert.deepEqual(begun(), ["Table"]);
      assert.equal((await told).state, "in_line");
      assert.equal((await stands(next))?.state, "working");
      assert.deepEqual(begun(), ["Table"]);
      await stopJobs(ada, { id: next });
      await until("it to go on", () => begun().length === 2);
      assert.equal(begun().at(-1), "In Porto.");
      await until("it to work", async () => (await stands(id))?.state === "working");
    }));

  test("one whose chat eve has ended is given up, and one whose chat is not ready waits", () =>
    online(async () => {
      const [over, soon] = [`${session}_a`, `${session}_b`];
      eve.refuses.set(over, new SessionNotActiveError());
      eve.refuses.set(soon, new SessionNotActiveError({ retryable: true }));
      const [first, second] = [
        await add(ada, "A month old", { at: over }),
        await add(ada, "Room", { at: soon }),
      ];
      await moveOn(ada);
      assert.partialDeepStrictEqual(await stands(first), { state: "failed", why: "error" });
      assert.equal((await stands(second))?.state, "in_line");
      eve.refuses.clear();
      await moveOn(ada);
      assert.deepEqual(begun(), ["Room"]);
    }));

  test("stopped and told to go on in one breath, it goes on: the stop cuts short only what ran", () =>
    online(async () => {
      const id = await ownId();
      let letGo = () => {};
      eve.hold = new Promise<void>((resolve) => {
        letGo = resolve;
      });
      eve.turns.set(session, "turn_0");
      const stopped = stopJobs(ada, { id });
      await until("the row to say so", async () => (await row())?.state === "stopped");
      const told = tellJob(ada, asking(), id, "Go on after all.");
      await Promise.race([told, new Promise((resolve) => setTimeout(resolve, 500))]);
      // Where that did not wait for the stop, its own turn runs by now.
      if (eve.sent.length) eve.turns.set(session, "turn_1");
      letGo();
      await Promise.all([stopped, told]);
      assert.deepEqual(eve.cancelled, [{ to: session, turnId: "turn_0" }]);
      assert.deepEqual(begun(), ["Go on after all."]);
      await endJob(ada, session, "turn_0", { state: "stopped" });
      assert.partialDeepStrictEqual(await row(), { state: "working", ended_turn: "turn_0" });
    }));

  test("work is sent under a key of its own each time, and again under the same after a crash", () =>
    online(async () => {
      const id = await add(ada, "Room", { at: `${session}_room` });
      const keys = () => eve.sent.map(({ options }) => options.idempotencyKey);
      const line = `select heard_at::text as heard, brief from job where conversation_id = '${id}'`;
      const [was] = await db.superuser<{ heard: string; brief: string }>(line);
      await moveOn(ada);
      await db.superuser(
        `update job set state = 'in_line', brief = '${was?.brief}', heard_at = '${was?.heard}'
          where conversation_id = '${id}'`,
      );
      await moveOn(ada);
      // Stopped before its turn had any end, and begun again.
      await stopJobs(ada, { id });
      await db.superuser(`update job set asked_in = '${main.id}' where conversation_id = '${id}'`);
      await tellJob(ada, asking(), id, "Go on after all.");
      const [first, again, next] = keys();
      assert.equal(first, again);
      assert.ok(next);
      assert.notEqual(next, first);
    }));

  /** As another process of the hub, whose lease took over, has told one that waits in line more. */
  const MORE = { brief: "Room\n\nAdded since:\nWith a view", said: "", cut: false };
  const addMore = (id: string) =>
    db.superuser(
      `update job set state = 'in_line', brief = '${JSON.stringify(MORE)}' where conversation_id = '${id}'`,
    );

  test("what it is told in another process while eve takes its work is sent too", () =>
    online(async () => {
      const id = await add(ada, "Room", { at: `${session}_room` });
      eve.meanwhile = () => addMore(id);
      await moveOn(ada);
      assert.deepEqual(begun(), ["Room", "With a view"]);
      const [first, second] = eve.sent.map(({ options }) => options.idempotencyKey);
      // Under the same key eve would drop it as a second try.
      assert.notEqual(first, second);
      assert.partialDeepStrictEqual(await stands(id), { state: "working", brief: null });
    }));

  test("a turn that begins takes no words along which it was not given", () =>
    online(async () => {
      const at = `${session}_room`;
      const id = await add(ada, "Room", { at });
      await moveOn(ada);
      await addMore(id);
      const turnOf = async (turnId: string) => {
        const { metadata = {} } = eve.sent.at(-1)?.options ?? {};
        const facts = begins(turnId, metadata, {}, [{ kind: "text", value: "Room" }]);
        const view = foldEvents(emptySessionView(), linesOf(facts) as ReceivedEvent[]);
        const ctx = { session: { id: at, auth: { current: callerOf(ada) } }, view };
        await hook.events?.["turn.started"]?.({ data: { turnId } } as never, ctx as never);
      };
      await turnOf("turn_1");
      assert.partialDeepStrictEqual(await stands(id), { state: "in_line" });
      await moveOn(ada);
      assert.deepEqual(begun(), ["Room", "With a view"]);
      // It begins before the hub has heard that eve took it.
      await addMore(id);
      await turnOf("turn_2");
      assert.partialDeepStrictEqual(await stands(id), { state: "working", brief: null });
    }));

  test("what two processes tell it at once is all there, and one that began meanwhile is told", async () => {
    const id = await add(ada, "Room", { at: `${session}_room` });
    await db.superuser(`update job set asked_in = '${main.id}' where conversation_id = '${id}'`);
    /** Tells it, and between the look at its row and the change of that the other process does this. */
    const toldAfter = async (theirs: string) => {
      const other = new pg.Client(db.url("hub_app"));
      await other.connect();
      try {
        await other.query("begin");
        await other.query(
          "select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true)",
          [ada.orgId, ada.personId],
        );
        await other.query(`update job set ${theirs} where conversation_id = '${id}'`);
        const told = tellJob(ada, asking(), id, "By the sea");
        await until("it to wait for the other", async () => {
          const waits = `select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock' and query like 'update job%'`;
          return (await db.superuser(waits)).length > 0;
        });
        await other.query("commit");
        return await told;
      } finally {
        await other.end();
      }
    };
    await toldAfter(`brief = '${JSON.stringify(MORE)}'`);
    const { brief } = JSON.parse((await stands(id))?.brief ?? "null");
    assert.equal(brief, `${MORE.brief}\n\nAdded since:\nBy the sea`);

    eve.turns.set(`${session}_room`, "turn_1");
    assert.equal((await toldAfter("state = 'working', brief = null")).state, "working");
    assert.deepEqual(begun(), ["By the sea"]);

    // Both put it in line again, once it has ended.
    await endJob(ada, `${session}_room`, "turn_2", { state: "done" });
    await toldAfter(`state = 'in_line', brief = '${JSON.stringify(MORE)}'`);
    const both = JSON.parse((await stands(id))?.brief ?? "null");
    assert.equal(both.brief, `${MORE.brief}\n\nAdded since:\nBy the sea`);
  });

  test("a stop closes what the job asks with it, or does not happen", async () => {
    const id = await ownId();
    await transaction(ada, (query) =>
      query(
        `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind)
         values ($1, $2, $3, 'i0', 'approval')`,
        [ada.orgId, ada.personId, session],
      ),
    );
    // As a hub that goes down between the two.
    await db.superuser(
      "create function no_close() returns trigger language plpgsql as $$ begin raise 'down'; end $$",
    );
    await db.superuser(
      "create trigger no_close before update on inbox_item for each row execute function no_close()",
    );
    try {
      await assert.rejects(stopJobs(ada, { id }));
    } finally {
      await db.superuser("drop trigger no_close on inbox_item");
    }
    assert.partialDeepStrictEqual(await row(), { state: "working" });
    await stopJobs(ada, { id });
    assert.partialDeepStrictEqual(await row(), { state: "stopped" });
    const items = await db.superuser(
      `select status, outcome from inbox_item where session_id = '${session}'`,
    );
    assert.deepEqual(items, [{ status: "settled", outcome: "abandoned" }]);
  });

  test("one that is open is listed however many are newer, and a long reminder is told short", async () => {
    const id = await ownId();
    await db.superuser(
      `with own as (select org_id, person_id from conversation where id = '${main.id}'),
            chats as (insert into conversation (org_id, person_id, id, title, kind)
                      select org_id, person_id, gen_random_uuid(), 'Newer ' || n, 'job'
                        from own, generate_series(1, 60) n returning org_id, person_id, id),
            jobs as (insert into job (org_id, person_id, conversation_id, asked_in, state, seat, work, created_at)
                     select org_id, person_id, id, '${main.id}', 'done', 'claude', 'mac',
                            now() + interval '1 minute' from chats),
            one as (insert into schedule (org_id, person_id, collection, namespace, name, expression, time_zone,
                                          enabled, payload, creator, clock_name)
                    select org_id, person_id, 'reminder', 'reminder', 'reminder--water', '0 * * * *', 'UTC', true,
                           jsonb_build_object('envelope', jsonb_build_object('payload',
                             jsonb_build_object('text', repeat('Drink. ', 100)))), '{}', 'clock-water'
                      from own returning id, org_id, person_id)
       insert into schedule_occurrence (schedule_id, execution_id, org_id, person_id, scheduled_at, status)
       select id, 'w' || n, org_id, person_id, now() - n * interval '1 hour', 'dispatched'
         from one, generate_series(1, 23) n`,
    );
    const listed = await jobsOf(ada, main.id);
    assert.deepEqual([listed.length, listed[0]?.id], [50, id]);
    await db.superuser(`update conversation set main = true where id = '${main.id}'`);
    const note = (await standingOf(ada, main.session)) ?? "";
    const lines = note.split("\n").slice(1);
    const told = lines.map((line) => JSON.parse(line) as { job?: string; words?: string });
    assert.equal(told[0]?.job, id);
    const words = told.flatMap((one) => one.words ?? []);
    assert.equal(words.length, 20);
    for (const one of words) assert.match(one, /^Drink\. .{100,200} … \(cut short\)$/);
  });

  test("the main chat's agent knows of the brief that could not be said there", async () => {
    const made = randomUUID();
    await db.superuser(`update conversation set main = true where id = '${main.id}'`);
    await db.superuser(
      `with own as (select org_id, person_id from conversation where id = '${main.id}'),
            chat as (insert into conversation (org_id, person_id, id, title, kind)
                     select org_id, person_id, '${made}', 'Brief', 'brief' from own)
       insert into brief (org_id, person_id, brief_date, conversation_id, items)
       select org_id, person_id, current_date, '${made}',
              jsonb_build_array(jsonb_build_object('text', 'Two invoices are due'),
                                jsonb_build_object('text', repeat('Long. ', 300)))
         from own`,
    );
    const told = async () => {
      const lines = ((await standingOf(ada, main.session)) ?? "").split("\n").slice(1);
      return lines.flatMap((line) => (JSON.parse(line) as { brief?: string }).brief ?? []);
    };
    const [brief, ...more] = await told();
    assert.match(brief ?? "", /^Two invoices are due\nLong\. .{900,1000} … \(cut short\)$/);
    assert.deepEqual(more, []);
    // Said there it is in the chat itself, and an old one is no news.
    await db.superuser(`update brief set conversation_id = '${main.id}'`);
    assert.deepEqual(await told(), []);
    await db.superuser(
      `update brief set conversation_id = '${made}', updated_at = now() - interval '25 hours'`,
    );
    assert.deepEqual(await told(), []);
  });

  test("what a job is given fits in its row, however it is written, and the end of their words is there", async () => {
    const long = (n: number) => `${'"\n'.repeat(n)}`;
    const asked = { ...asking(), said: `${long(9_000)} the end` };
    const caller = { seat: "claude", cloud: false } as const;
    const start = { title: "Letter", browser: false, agent: null };
    const { id } = await startJob(ada, asked, caller, { ...start, brief: long(2_000) });
    await tellJob(ada, asked, id, long(900));
    const brief = (await stands(id))?.brief ?? "";
    const kept = JSON.parse(brief) as { brief: string; said: string; cut: boolean };
    assert.deepEqual(kept.brief.split("\n\nAdded since:\n"), [long(2_000), long(900)]);
    assert.equal(kept.cut, true);
    assert.ok(kept.said.endsWith(" the end") && kept.said.length > 3_000);
    // One that no more fits with is refused, before anything of it is there.
    await assert.rejects(tellJob(ada, asked, id, long(900)), /No more fits/);
    assert.equal((await stands(id))?.brief, brief);
    // Words that hold no space are cut anywhere, and not left out whole.
    const kana = { ...asking(), call: "c3", said: `${"\u3042".repeat(9_000)}\n` };
    const { id: three } = await startJob(ada, kana, caller, { ...start, brief: "Write it." });
    const { said } = JSON.parse((await stands(three))?.brief ?? "") as { said: string };
    assert.ok(said.length > 7_000, String(said.length));
    // Told more in the same reply, it has the message that asked for both once.
    const again = { ...asking(), call: "c2" };
    const { id: two } = await startJob(ada, again, caller, { ...start, brief: "Write it." });
    await tellJob(ada, again, two, "By noon.");
    assert.partialDeepStrictEqual(JSON.parse((await stands(two))?.brief ?? ""), {
      ...{ brief: "Write it.\n\nAdded since:\nBy noon.", said: "No, Porto" },
    });
  });

  test("telling them takes the mark off its own chat, unless something newer ended there", async () => {
    await endJob(ada, session, "turn_0", { state: "done" });
    const at = new Date("2026-12-31T10:00:00Z");
    for (const [turnId, seen] of [
      ["turn_1", null],
      ["turn_0", at],
    ] as const) {
      await db.superuser(
        `update conversation set ended_turn = '${turnId}', ended_at = '${at.toISOString()}'
          where session_id = '${session}'`,
      );
      await settleHandOver(ada, await send(), { state: "done" });
      const [chat] = await db.superuser<{ seen: Date | null }>(
        `select seen_at as seen from conversation where session_id = '${session}'`,
      );
      assert.deepEqual(chat?.seen, seen, turnId);
    }
  });

  const until = async (what: string, done: () => boolean | Promise<boolean>) => {
    for (const end = performance.now() + 5_000; performance.now() < end; ) {
      if (await done()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(`never: ${what}`);
  };

  /** As a hub that has been up for a while, with a Mac that has been there for as long. */
  const longUp = async (work: () => Promise<void>) => {
    const now = performance.now();
    mock.method(process, "uptime", () => 1_000);
    mock.method(performance, "now", () => now + 10 * 60_000);
    try {
      await work();
    } finally {
      mock.restoreAll();
    }
  };

  test("a reminder is not the rest of a reply that paused as it told them", () =>
    online(() =>
      longUp(async () => {
        for (const rest of [`${REMINDER} Call Mia`, "are sorted."]) {
          eve.sent = [];
          await endJob(ada, session, `turn_${rest.length}`, { state: "done" });
          const batch = await send();
          await settleHandOver(ada, batch, { state: "paused" });
          says(
            ...begins("turn_1", { [HANDS_OVER]: batch }),
            ...ends("turn_1", "Your notes\n\nYour Mac is asleep."),
            ...begins("turn_2", {}, { reply: true }),
            ...ends("turn_2", rest),
          );
          await checkJobs(ada, 0);
          assert.equal(told().length, rest === "are sorted." ? 0 : 1, rest);
        }
      }),
    ));

  test("a turn that had paused may still end, as after a hub that went down", async () => {
    await endJob(ada, session, "turn_0", { state: "paused" });
    await endJob(ada, session, "turn_0", { state: "done" });
    assert.partialDeepStrictEqual(await row(), { state: "done", ended_turn: "turn_0" });
  });

  test("one that they stopped stays so, whatever of the hub's begins or ends there", async () => {
    await endJob(ada, session, "turn_0", { state: "stopped" });
    await jobBegan(ada, session, false);
    assert.partialDeepStrictEqual(await row(), { state: "stopped" });
    await endJob(ada, session, "turn_1", { state: "failed", why: "error" });
    assert.partialDeepStrictEqual(await row(), { state: "stopped", why: null });
    // Its clock begins it anew.
    await jobBegan(ada, session, true);
    assert.partialDeepStrictEqual(await row(), { state: "working" });
  });
});
