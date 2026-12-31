// How the row of a job moves by what eve says of its turns (ORY-432), in the orders that a running hub
// seldom has: a hook that runs twice, or late, or a look in the middle. The rest is in test/job.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import { type Person, personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import {
  checkJobs,
  endJob,
  handOver,
  jobBegan,
  moveOn,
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

  test("one that only joined another turn, or was dropped, is sent anew", () =>
    online(async () => {
      await endJob(ada, session, "turn_0", { state: "done" });
      for (const how of ["joined", "dropped"]) {
        eve.sent = [];
        const batch = await send();
        const [came] = begins("d", { [HANDS_OVER]: batch });
        assert.ok(came);
        const end =
          how === "joined"
            ? (["delivery.consumed", { deliveryId: "d_d", turnId: "turn_1", parts: [] }] as const)
            : (["delivery.settled", { deliveryId: "d_d", outcome: "ignored" }] as const);
        says(...begins("turn_1", {}), came, [...end], ...ends("turn_1", "All right."));
        await handOver(ada, main.id);
        assert.equal(told().length, 1, how);
        assert.notEqual(told()[0]?.options.idempotencyKey, batch);
      }
    }));

  test("a reminder is not the rest of a reply that paused as it told them", () =>
    online(async () => {
      // A hub that has been up for a while, with a Mac that has been there for as long.
      const now = performance.now();
      mock.method(process, "uptime", () => 1_000);
      mock.method(performance, "now", () => now + 10 * 60_000);
      try {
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
      } finally {
        mock.restoreAll();
      }
    }));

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
