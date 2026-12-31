// The one chat a person always has (ORY-432): how the hub begins it, goes on with it in a new session of
// eve's, and tells whether something may be said there now.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { callerOf } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { askMac } from "#lib/mac-link.ts";
import { isFree, mainChat, renewMain, sendToChat } from "#lib/main-chat.ts";
import { keepChannel } from "#lib/scheduler.ts";
import { REMINDER } from "#lib/session-view.ts";
import { unseenOf } from "#lib/unseen.ts";
import reminder from "#schedules/reminder.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

describe("the main chat", needsDatabase, () => {
  let db: HubDatabase;
  let dir: string;
  const cwd = process.cwd();
  let ada: Person;
  let eve: ChannelStandIn;
  let people = 0;

  before(async () => {
    db = await freshHubDatabase();
    // The local event log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "main-chat-"));
    process.chdir(dir);
  });
  after(async () => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
    await db.drop();
  });
  beforeEach(async () => {
    ada = await personFor("org_01MAIN", `user_${++people}`);
    eve = new ChannelStandIn();
    keepChannel(eve.channel);
  });
  afterEach(() => rmSync(join(dir, LOCAL_LOG), { force: true }));

  const address = () => `main:${ada.personId}`;
  const rows = () =>
    db.superuser<{ id: string; session_id: string; past_sessions: string[]; agent_id: null }>(
      `select id, session_id, past_sessions, agent_id from conversation
        where person_id = '${ada.personId}' and main`,
    );
  const published = (type: string) =>
    readFileSync(join(dir, LOCAL_LOG), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as HubEvent)
      .filter((event) => event.type === type);
  /** eve was upgraded: what its session at that address was, takes nothing more. */
  const upgrade = () => eve.stranded.add(eve.at.get(address()) ?? assert.fail());

  test("two that ask for it at once get the same one, which is the main agent's", async () => {
    const [one, other] = await Promise.all([mainChat(ada), mainChat(ada)]);
    assert.deepEqual(one, other);
    assert.deepEqual(await mainChat(ada), one);
    assert.deepEqual(await rows(), [
      { id: one.id, session_id: one.session, past_sessions: [], agent_id: null },
    ]);
    assert.equal(eve.begun, 1);
    assert.equal(published("conversation.started").length, 1);
  });

  test("it is found again when the hub stopped after eve began it and before it was kept", async () => {
    eve.at.set(address(), "session_before");
    assert.equal((await mainChat(ada)).session, "session_before");
  });

  test("each person has their own", async () => {
    const grace = await personFor("org_01MAIN", "user_grace");
    const [hers, theirs] = await Promise.all([mainChat(ada), mainChat(grace)]);
    assert.notEqual(hers.session, theirs.session);
    assert.notEqual(hers.id, theirs.id);
  });

  test("a renewal asked for twice at once, and again, begins one next session", async () => {
    const { id, session } = await mainChat(ada);
    upgrade();
    const [one, other] = await Promise.all([renewMain(ada, session), renewMain(ada, session)]);
    assert.deepEqual(one, { id, session: "session_2" });
    assert.deepEqual(other, one);
    assert.deepEqual(await renewMain(ada, session), one);
    assert.equal(eve.begun, 2);
    const [row] = await rows();
    assert.deepEqual([row?.session_id, row?.past_sessions], ["session_2", [session]]);
    assert.deepEqual(
      published("conversation.changed").map((event) => event.session),
      ["session_2"],
    );

    // The next upgrade: the oldest stays first. One that eve ended, it has let go of by itself.
    eve.at.delete(address());
    await renewMain(ada, "session_2");
    assert.deepEqual((await rows())[0]?.past_sessions, [session, "session_2"]);
  });

  test("a renewal changes nothing for a session that works or is not the chat's", async () => {
    const chat = await mainChat(ada);
    assert.deepEqual(await renewMain(ada, chat.session), chat);
    upgrade();
    assert.deepEqual(await renewMain(ada, "session_of_another"), chat);
    assert.deepEqual((await rows())[0]?.past_sessions, []);
    assert.equal(eve.begun, 1);
  });

  test("a renewal is kept by the next call when the hub stopped in the middle of it", async () => {
    const { session } = await mainChat(ada);
    eve.at.set(address(), "session_new");
    assert.equal((await renewMain(ada, session)).session, "session_new");
    assert.deepEqual((await rows())[0]?.past_sessions, [session]);
  });

  test("a renewal before there is a main chat begins it", async () => {
    assert.equal((await renewMain(ada, "session_x")).session, "session_1");
    assert.deepEqual((await rows())[0]?.past_sessions, []);
  });

  /** Another chat of theirs, as the web app begins one. */
  const another = async (session: string | null) => {
    const id = randomUUID();
    await db.superuser(
      `insert into conversation (org_id, person_id, id, title, session_id)
       values ('${ada.orgId}', '${ada.personId}', '${id}', 'Trip', ${session ? `'${session}'` : "null"})`,
    );
    return id;
  };

  test("a message goes to the main chat by its address and to any other by its session", async () => {
    const { id, session } = await mainChat(ada);
    const options = { auth: callerOf(ada), idempotencyKey: "one" };
    await sendToChat(ada, id, "Hello", options);
    const trip = await another("session_trip");
    await sendToChat(ada, trip, "Hi", options);
    assert.deepEqual(eve.sent, [
      { to: address(), text: "Hello", options },
      { to: "session_trip", text: "Hi", options },
    ]);

    // Kept before the turn begins, which is told what was said in the one before.
    upgrade();
    await sendToChat(ada, id, "Again", options);
    const [row] = await rows();
    assert.deepEqual([row?.session_id, row?.past_sessions], ["session_2", [session]]);

    const grace = await personFor("org_01MAIN", "user_grace");
    await assert.rejects(sendToChat(grace, trip, "Hi", options));
    await assert.rejects(sendToChat(ada, await another(null), "Hi", options));
    assert.equal(eve.sent.length, 3);
  });

  /** A question of theirs that is open in the Inbox. */
  const asks = (session: string, tool: string | null) =>
    db.superuser(
      `insert into inbox_item (org_id, person_id, session_id, turn_id, interaction_id, kind, prompt,
                               tool_name, allow_freeform)
       values ('${ada.orgId}', '${ada.personId}', '${session}', 'turn_1', '${randomUUID()}', 'question',
               'Which one?', ${tool ? `'${tool}'` : "null"}, true)`,
    );
  const settled = () =>
    db.superuser("update inbox_item set status = 'settled', settled_at = now()");

  test("a chat is not free while a turn runs there or waits", async () => {
    const { id, session } = await mainChat(ada);
    assert.equal(await isFree(ada, id), true);
    for (const status of ["running", "paused"] as const) {
      eve.states.set(session, status);
      assert.equal(await isFree(ada, id), false, status);
    }
  });

  test("a chat is not free while eve's question there is open", async () => {
    const { id, session } = await mainChat(ada);
    await asks(session, null);
    assert.equal(await isFree(ada, id), false);
    await settled();
    assert.equal(await isFree(ada, id), true);
  });

  test("a chat is not free while a question of the Mac's agent there is open, though its turn is over", async () => {
    const id = await another("session_mac");
    await asks("session_mac", "mac_ask");
    assert.equal(await isFree(ada, id), false);
    await settled();
    assert.equal(await isFree(ada, id), true);
  });

  test("a chat is not free while the rest of a paused reply may still come there", async () => {
    const { id, session } = await mainChat(ada);
    const last = { type: "result", at: 1, call: "none", output: "", isError: true } as const;
    const rest = askMac(ada, { ...last, turn: `${session}.turn_1` }, () => {}, true);
    assert.equal(await isFree(ada, id), false);
    rest.done();
    assert.equal(await isFree(ada, id), true);

    // The hub was restarted since, and only the chat itself says so.
    const says = (value: string, ago = 0) => {
      const meta = {
        position: { line: 1, index: 0 },
        at: new Date(Date.now() - ago).toISOString(),
      };
      const data = { partId: "p", kind: "text", phase: "reply", value };
      eve.lines.set(session, [
        { type: "content.completed", data, meta },
        { type: "turn.settled", data: { turnId: "turn_1", outcome: "completed" }, meta },
      ]);
    };
    says("Half of it.\n\nYour Mac is asleep. The rest comes when it is back.");
    assert.equal(await isFree(ada, id), false);
    says("Your Mac is asleep. The rest comes when it is back.", 25 * 60 * 60_000);
    assert.equal(await isFree(ada, id), true, "a day later nobody waits for it");
    says("All of it.");
    assert.equal(await isFree(ada, id), true);
  });

  test("the main chat is asked in its next session when eve was upgraded", async () => {
    const { id, session } = await mainChat(ada);
    eve.states.set(session, "running");
    upgrade();
    assert.equal(await isFree(ada, id), true);
    assert.equal((await rows())[0]?.session_id, "session_2");
  });

  test("a chat that has no session, or is not theirs, is not free", async () => {
    assert.equal(await isFree(ada, await another(null)), false);
    assert.equal(await isFree(ada, randomUUID()), false);
  });

  /** A reminder of theirs, and what the hub does as one of its times comes, again and again. */
  const aReminder = async (text: string) => {
    const [row] = await db.superuser<{ id: string }>(
      `insert into schedule (org_id, person_id, collection, namespace, name, expression, time_zone,
                             enabled, payload, creator, clock_name)
       values ('${ada.orgId}', '${ada.personId}', 'reminder', 'reminder', 'reminder--${randomUUID()}',
               '0 9 * * *', 'UTC', true, '{}', '{}', 'clock-${randomUUID()}')
       returning id`,
    );
    const scheduleId = row?.id ?? assert.fail();
    const { orgId, personId } = ada;
    return async (executionId: string) => {
      await db.superuser(
        `insert into schedule_occurrence
           (schedule_id, execution_id, org_id, person_id, scheduled_at, status)
         values ('${scheduleId}', '${executionId}', '${orgId}', '${personId}', now(), 'claimed')
         on conflict do nothing`,
      );
      await reminder.run({
        payload: { orgId, personId, text, agent: null },
        occurrence: { scheduleId, executionId, scheduledAt: new Date().toISOString() },
        auth: callerOf(ada),
      } as never);
    };
  };
  const said = () => eve.sent.map(({ to, text }) => [to, text]);
  const listed = async () =>
    (
      await db.superuser<{ title: string }>(
        `select title from conversation where person_id = '${ada.personId}' order by created_at`,
      )
    ).map(({ title }) => title);

  test("a reminder comes into the main chat when it is free, and once when it is tried again", async () => {
    const { session } = await mainChat(ada);
    const tea = await aReminder("Tea");
    await tea("one");
    await tea("one");
    assert.deepEqual(said(), [[session, `${REMINDER} Tea`]]);
    // Tried again while they write there: a second one elsewhere would tell them twice.
    eve.states.set(session, "running");
    await tea("one");
    assert.equal(eve.sent.length, 1);
    assert.deepEqual(await listed(), ["Main chat"]);
  });

  test("a reminder has a chat of its own while the main chat is busy or asks, and goes there again", async () => {
    const { session } = await mainChat(ada);
    const tea = await aReminder("Tea");
    eve.states.set(session, "running");
    await tea("one");
    eve.states.set(session, "idle");
    await tea("one");
    assert.deepEqual(said(), [["session_2", `${REMINDER} Tea`]]);
    await asks(session, "mac_ask");
    await tea("two");
    await settled();
    await tea("three");
    assert.deepEqual(
      said().map(([to]) => to),
      ["session_2", "session_2", session],
    );
    assert.deepEqual(await listed(), ["Main chat", "Tea"]);
  });

  test("a reminder that comes as the web app begins the main chat comes into that one", async () => {
    const tea = await aReminder("Tea");
    const [{ session }] = await Promise.all([mainChat(ada), tea("one")]);
    assert.deepEqual(said(), [[session, `${REMINDER} Tea`]]);
    assert.deepEqual(await listed(), ["Main chat"]);
    assert.equal(eve.begun, 1);
  });

  test("a reminder after an upgrade comes into the main chat's next session", async () => {
    const { session } = await mainChat(ada);
    const tea = await aReminder("Tea");
    await tea("one");
    upgrade();
    await tea("two");
    // Tried again, it is still the main chat's, though it went into the session before.
    await tea("one");
    assert.deepEqual(
      said().map(([to]) => to),
      [session, "session_2", "session_2"],
    );
    assert.deepEqual((await rows())[0]?.past_sessions, [session]);
    assert.deepEqual(await listed(), ["Main chat"]);
  });

  test("a turn that ends in the next session is told of, though eve counts its turns anew", async () => {
    const { session } = await mainChat(ada);
    const ends = () =>
      db.superuser(
        `update conversation set ended_at = now(), ended_turn = 'turn_0', ended_failed = false,
                                 ended_long = true
          where person_id = '${ada.personId}'`,
      );
    const told = async () => (await transaction(ada, unseenOf)).map(({ turn }) => turn);
    await ends();
    assert.deepEqual(await told(), ["turn_0"]);
    upgrade();
    await renewMain(ada, session);
    await ends();
    assert.deepEqual(await told(), ["turn_0.1"]);
  });
});
