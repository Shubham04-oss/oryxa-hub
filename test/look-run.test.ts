// The run of an hourly look (ORY-443): a job of the main chat that only reads and prepares, what it does to
// "up to when was each app read", and what of it the main chat is told. Who may call what is in
// test/permission.test.ts, and a whole look through a running hub in test/looks-hub.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { callerOf } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import {
  atJobsSeat,
  beginLook,
  endJob,
  handOver,
  jobBegan,
  jobsOf,
  moveOn,
  restCame,
  settleHandOver,
  standingOf,
  stopJobs,
  tellJob,
} from "#lib/job.ts";
import { openLink } from "#lib/mac-link.ts";
import { mainChat } from "#lib/main-chat.ts";
import { HANDS_OVER, onlyPrepares } from "#lib/permission.ts";
import { keepChannel } from "#lib/scheduler.ts";
import { DO_LOOK, FROM_AGENT, GO_ON, HAND_OVER, TELLS_LOOK } from "#lib/session-view.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const KEY = "a1".repeat(32);
const CUT = new Date("2027-01-01T09:00:00.000Z");
const BEFORE = new Date("2027-01-01T08:00:00.000Z");

describe("the run of an hourly look", needsDatabase, () => {
  let db: HubDatabase;
  let dir: string;
  const cwd = process.cwd();
  let ada: Person;
  let people = 0;
  let eve: ChannelStandIn;
  let line: ReadableStreamDefaultReader<Uint8Array>;
  /** Their app is on the line, one that can take such a turn or an older one. */
  const online = (looks = true) => openLink(ada, KEY, undefined, false, false, false, false, looks);
  let main: { id: string; session: string };
  /** The rows of their two apps. */
  let apps: string[];

  before(async () => {
    db = await freshHubDatabase();
    // The local event log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "look-run-"));
    process.chdir(dir);
  });
  after(async () => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
    await db.drop();
  });
  beforeEach(async () => {
    ada = await personFor("org_01LOOKS", `user_look_${++people}`);
    eve = new ChannelStandIn();
    // Sessions are unique over everyone.
    eve.begun = people * 100;
    keepChannel(eve.channel);
    line = online().getReader();
    main = await mainChat(ada);
    apps = await transaction(ada, async (query) => {
      const ids: string[] = [];
      for (const app of ["gmail", "linear"]) {
        const [row] = await query<{ id: string }>(
          `insert into connection (org_id, person_id, app, account_id, session_id, mcp_url, connected_at,
                                   looked_at, seen)
           values ($1, $2, $3, $4, $4, 'https://x.test', now(), $5, '{old}') returning id`,
          [ada.orgId, ada.personId, app, `ca_${app}_${people}`, BEFORE],
        );
        ids.push(row?.id ?? "");
      }
      return ids;
    });
  });
  // The hub counts all that are at work, also what a test leaves behind.
  afterEach(async () => {
    await stopJobs(ada, {});
    await line.cancel();
  });

  const look = (brief = "What came") =>
    beginLook(
      ada,
      brief,
      apps.map((id, n) => ({ id, seen: [`new${n}`] })),
      CUT,
    );
  const job = async () => {
    const [row, ...more] = await db.superuser<{
      id: string;
      session: string;
      state: string;
      seat: string;
      browser: boolean;
      work: string;
      asked_in: string;
      ended_turn: string | null;
      handed_turn: string | null;
      kind: string;
    }>(
      `select c.id, c.session_id as session, c.kind, j.state, j.seat, j.browser, j.work, j.asked_in,
              j.ended_turn, j.handed_turn
         from job j join conversation c on c.id = j.conversation_id
        where j.look and j.person_id = '${ada.personId}'`,
    );
    assert.equal(more.length, 0, "one look");
    return row ?? assert.fail("no look");
  };
  /** Up to when each app was read, and what was on its list. */
  const read = async () =>
    (
      await db.superuser<{ at: Date; to: Date | null; seen: string[]; seeing: string[] | null }>(
        `select looked_at as at, looking_to as to, seen, seeing from connection
          where person_id = '${ada.personId}' order by app`,
      )
    ).map(({ at, to, seen, seeing }) => [at.toISOString(), to?.toISOString(), seen, seeing]);
  const [CUT_AT, BEFORE_AT] = [CUT.toISOString(), BEFORE.toISOString()];
  const OPEN = [
    [BEFORE_AT, CUT_AT, ["old"], ["new0"]],
    [BEFORE_AT, CUT_AT, ["old"], ["new1"]],
  ];
  const MOVED = [
    [CUT_AT, undefined, ["new0"], null],
    [CUT_AT, undefined, ["new1"], null],
  ];
  const AS_BEFORE = [
    [BEFORE_AT, undefined, ["old"], null],
    [BEFORE_AT, undefined, ["old"], null],
  ];
  const sentTo = (session: string) => eve.sent.filter(({ to }) => to === session);
  /** What the main chat was told, by its address, with what stood beside it. */
  const told = () =>
    eve.sent.filter(({ to, text }) => to === `main:${ada.personId}` && text === HAND_OVER);

  test("it is a job of the main chat, which the hub sends what came and holds to reading", async () => {
    assert.equal(await look("What came today"), true);
    const { id, session, ...row } = await job();
    assert.partialDeepStrictEqual(row, {
      ...{ state: "working", seat: "claude", browser: false, work: "mac", kind: "job" },
      asked_in: main.id,
    });
    assert.deepEqual(await read(), OPEN);
    const [sent, ...more] = sentTo(session);
    assert.equal(more.length, 0);
    assert.equal(sent?.text, `${FROM_AGENT}\n\nWhat came today`);
    // Not what the hub says to any other job, such as to ask when it must.
    assert.deepEqual(sent?.options.context, [DO_LOOK]);
    const auth = sent?.options.auth as Parameters<typeof onlyPrepares>[0];
    assert.equal(onlyPrepares(auth), true);
    assert.partialDeepStrictEqual(auth?.attributes, { in_job: id, no_browser: "yes" });
    // Another way in than the person's own, so eve never joins what they write there to this turn.
    assert.notEqual(auth?.authenticator, callerOf(ada).authenticator);
    assert.equal(auth?.principalId, ada.personId);
    // What they write there themselves is theirs, with their usual rights.
    const theirs = await atJobsSeat(callerOf(ada), { session, chat: id }, true);
    assert.equal(onlyPrepares(theirs), false);
  });

  test("it sits where their newest job that was done sat", async () => {
    const own = crypto.randomUUID();
    await db.superuser(
      `insert into conversation (org_id, person_id, id, title, kind)
         values ('${ada.orgId}', '${ada.personId}', '${own}', 'x', 'job')`,
    );
    await db.superuser(
      `insert into job (org_id, person_id, conversation_id, asked_in, seat, work, state)
         values ('${ada.orgId}', '${ada.personId}', '${own}', '${main.id}', 'codex', 'mac', 'done')`,
    );
    await look();
    assert.equal((await job()).seat, "codex");
  });

  test("while one is open no other begins, and nothing of the apps moves", async () => {
    await look();
    const had = await read();
    assert.equal(
      await beginLook(ada, "More", [{ id: apps[0] ?? "", seen: ["z"] }], new Date()),
      false,
    );
    await job();
    assert.deepEqual(await read(), had);
  });

  test("done: each app counts as read up to then, and the main chat is told of it once", async () => {
    await look();
    const { session } = await job();
    await endJob(ada, session, "turn_0", { state: "done" });
    assert.deepEqual(await read(), MOVED);
    await handOver(ada, main.id);
    const [one, ...more] = told();
    assert.equal(more.length, 0);
    assert.ok(one?.options.context?.includes(TELLS_LOOK));
    assert.match(
      one?.options.context?.[0] ?? "",
      /^[^\n]*\n<job title="[^"]*" look="yes" ended="done">/,
    );
    await settleHandOver(ada, String(one?.options.auth?.attributes[HANDS_OVER]), { state: "done" });
    const { ended_turn, handed_turn } = await job();
    assert.deepEqual([ended_turn, handed_turn], ["turn_0", "turn_0"]);
  });

  test("who tells of it has the hub's tools alone too, as it says what strangers wrote", async () => {
    await look();
    await endJob(ada, (await job()).session, "turn_0", { state: "done" });
    await line.cancel();
    line = online(false).getReader();
    await handOver(ada, main.id);
    assert.deepEqual(told(), [], "an app that cannot leave its own out waits for its update");
    await line.cancel();
    line = online().getReader();
    await handOver(ada, main.id);
    const auth = told()[0]?.options.auth as Parameters<typeof onlyPrepares>[0];
    assert.equal(onlyPrepares(auth), true);
  });

  test("a job is told all the same where a look has to wait, and with its usual tools", async () => {
    await look();
    await endJob(ada, (await job()).session, "turn_0", { state: "done" });
    const own = crypto.randomUUID();
    await db.superuser(
      `insert into conversation (org_id, person_id, id, title, kind)
         values ('${ada.orgId}', '${ada.personId}', '${own}', 'Their own', 'job')`,
    );
    await db.superuser(
      `insert into job (org_id, person_id, conversation_id, asked_in, seat, work, state, ended_turn)
         values ('${ada.orgId}', '${ada.personId}', '${own}', '${main.id}', 'claude', 'mac', 'done', 't')`,
    );
    await line.cancel();
    line = online(false).getReader();
    await handOver(ada, main.id);
    const [one] = told();
    assert.match(one?.options.context?.[0] ?? "", /Their own/);
    assert.doesNotMatch(one?.options.context?.[0] ?? "", /look="yes"/);
    assert.equal(onlyPrepares(one?.options.auth as Parameters<typeof onlyPrepares>[0]), false);
  });

  test("with their app gone none begins, and one that waited for an hour is given up", async () => {
    await line.cancel();
    assert.equal(await look(), false);
    assert.deepEqual(await read(), AS_BEFORE);
    line = online().getReader();
    await look();
    await db.superuser(
      `update job set state = 'in_line', brief = '{}', heard_at = now() - interval '61 minutes'
        where person_id = '${ada.personId}'`,
    );
    const sent = eve.sent.length;
    await moveOn(ada);
    assert.equal((await job()).state, "failed");
    assert.equal(eve.sent.length, sent);
    assert.deepEqual(await read(), AS_BEFORE);
  });

  test("nothing worth saying: read all the same, and no message comes", async () => {
    await look();
    await endJob(ada, (await job()).session, "turn_0", { state: "done", nothing: true });
    assert.deepEqual(await read(), MOVED);
    await handOver(ada, main.id);
    assert.deepEqual(told(), []);
  });

  test("the word for nothing has any other job told as ever", async () => {
    await look();
    await db.superuser(`update job set look = false where person_id = '${ada.personId}'`);
    const [{ session } = { session: "" }] = await db.superuser<{ session: string }>(
      `select session_id as session from conversation where kind = 'job' and person_id = '${ada.personId}'`,
    );
    await endJob(ada, session, "turn_0", { state: "done", nothing: true });
    await handOver(ada, main.id);
    assert.equal(told().length, 1);
    assert.ok(!told()[0]?.options.context?.includes(TELLS_LOOK));
  });

  test("broken off, for whatever reason: nobody hears of it, and the same is read again", async () => {
    for (const why of ["error", "mac_closed", "limit"] as const) {
      await look();
      await endJob(ada, (await job()).session, `turn_${why}`, { state: "failed", why });
      assert.deepEqual(await read(), AS_BEFORE, why);
      await handOver(ada, main.id);
      await handOver(ada, main.id, { seat: "claude" });
      assert.deepEqual(told(), [], why);
      await db.superuser(`delete from job where person_id = '${ada.personId}'`);
    }
  });

  test("stopped by the person: it is not read again", async () => {
    await look();
    await stopJobs(ada, { chat: main.id });
    assert.deepEqual(await read(), MOVED);
    await handOver(ada, main.id);
    assert.deepEqual(told(), []);
  });

  test("after a sleep it goes on, held to the same", async () => {
    await look();
    const { session } = await job();
    await endJob(ada, session, "turn_0", { state: "paused" });
    assert.deepEqual(await read(), OPEN);
    await restCame(ada, session, "turn_0", "And the rest.");
    await moveOn(ada);
    const [, on] = sentTo(session);
    assert.equal(on?.text, GO_ON);
    assert.equal(onlyPrepares(on?.options.auth as Parameters<typeof onlyPrepares>[0]), true);
  });

  test("one that was given up does not come back, as the same is read again by another", async () => {
    await look();
    const { session } = await job();
    await jobBegan(ada, session, false);
    await endJob(ada, session, "turn_0", { state: "failed", why: "mac_closed" });
    await restCame(ada, session, "turn_0", "And the rest.");
    assert.equal((await job()).state, "failed");
  });

  test("more that it is told to do is held to the same", async () => {
    await look();
    const { id, session } = await job();
    await endJob(ada, session, "turn_0", { state: "done" });
    await tellJob(ada, { session: main.session, turn: "t", call: "c", said: "" }, id, "Look again");
    const again = sentTo(session).at(-1);
    assert.match(again?.text ?? "", /Look again$/);
    assert.equal(onlyPrepares(again?.options.auth as Parameters<typeof onlyPrepares>[0]), true);
  });

  test("it is on no list of their jobs, open or over", async () => {
    await look();
    for (const end of [false, true]) {
      if (end) await endJob(ada, (await job()).session, "turn_0", { state: "done" });
      assert.deepEqual(await jobsOf(ada, main.id), []);
      assert.equal(await standingOf(ada, main.session), null);
    }
  });
});
