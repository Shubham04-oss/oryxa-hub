// How the row of a job moves by what eve says of its turns (ORY-432), in the orders that a running hub
// seldom has: a hook that runs twice, or late, or a look in the middle. The rest is in test/job.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import { emptySessionView, foldEvents, type ReceivedEvent } from "eve/events";
import hook from "#hooks/job.ts";
import { callerOf } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { editDocument, writeDocument } from "#lib/document.ts";
import {
  checkJobs,
  endJob,
  handOver,
  JOB,
  jobBegan,
  jobsOf,
  moveOn,
  restCame,
  settleHandOver,
  stopJobs,
  taskBegins,
} from "#lib/job.ts";
import { openLink } from "#lib/mac-link.ts";
import { HANDS_OVER } from "#lib/permission.ts";
import { keepChannel } from "#lib/scheduler.ts";
import { HAND_OVER, REMINDER } from "#lib/session-view.ts";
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

  // The first, as the hub counts all that are at work, also what a test leaves behind.
  test("five are at work for everyone, tasks included, and whoever waits for a place has the next", async () => {
    const bea = await personFor("org_01JOBS", "user_bea");
    const lines = [ada, bea].map((who) => openLink(who, "a1".repeat(32)).getReader());
    const inLine = async (who: Person, titles: string[]) => {
      for (const title of titles)
        await transaction(who, async (query) => {
          const [own, asked] = [randomUUID(), randomUUID()];
          for (const id of [own, asked])
            await query(
              "insert into conversation (org_id, person_id, id, title) values ($1, $2, $3, $4)",
              [who.orgId, who.personId, id, title],
            );
          await query(
            `insert into job (org_id, person_id, conversation_id, asked_in, state, seat, work, brief)
             values ($1, $2, $3, $4, 'in_line', 'claude', 'mac', $5)`,
            [who.orgId, who.personId, own, asked, `${title}\u001e`],
          );
        });
    };
    const begun = () => eve.sent.map(({ text }) => text.split("\n").at(-1));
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
    } finally {
      for (const line of lines) await line.cancel();
      for (const who of [ada, bea]) await stopJobs(who, {});
    }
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
    await taskBegins(ada, { id, askedIn: main.id, seat: "claude" });
    assert.deepEqual(await listed(), []);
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
  const says = (...facts: [string, object][]) =>
    eve.lines.set(
      main.session,
      facts.map(([type, data], line) => ({
        ...{ type, data },
        meta: { at: "2026-12-25T07:28:00.000Z", endOfLine: true, position: { line, index: 0 } },
      })),
    );
  /** A message that begins a turn there, or joins the one that `cause` began, and how that ended. */
  const begins = (turnId: string, metadata: object, more = {}): [string, object][] => [
    ["delivery.admitted", { deliveryId: `d_${turnId}`, metadata, ...more }],
    ["turn.started", { turnId, follows: null, cause: { deliveryId: `d_${turnId}` }, metadata }],
    ["delivery.consumed", { deliveryId: `d_${turnId}`, turnId, parts: [] }],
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

  test("it is told on the plan of what ended last, and after a turn of theirs on that one's", () =>
    online(async () => {
      const seats = () => told().map(({ options }) => options.auth?.attributes.mac_seat);
      // Older, and it ended later than the one that could not be told on its plan.
      await jobBegan(ada, session, true);
      const other = { id: randomUUID(), session: `${session}_b` };
      await transaction(ada, (query) =>
        query(
          "insert into conversation (org_id, person_id, id, session_id, title) values ($1, $2, $3, $4, 'y')",
          [ada.orgId, ada.personId, other.id, other.session],
        ),
      );
      await taskBegins(ada, { id: other.id, askedIn: main.id, seat: "codex" });
      await endJob(ada, other.session, "turn_0", { state: "done" });
      await handOver(ada, main.id);
      assert.deepEqual(seats(), ["codex"]);
      const tried = async () =>
        settleHandOver(ada, String(told().at(-1)?.options.idempotencyKey), {
          ...{ state: "failed", why: "signed_out" },
        });
      await tried();
      await handOver(ada, main.id);
      assert.equal(told().length, 1);
      await endJob(ada, session, "turn_0", { state: "done" });
      await handOver(ada, main.id);
      assert.deepEqual(seats(), ["codex", "claude"]);
      await tried();
      await handOver(ada, main.id, "codex");
      assert.deepEqual(seats(), ["codex", "claude", "codex"]);
    }));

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
