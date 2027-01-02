// When the hub writes down that a turn runs (agent/lib/working.ts): at each change, and otherwise now and then.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { type Person, personFor } from "#lib/auth-person.ts";
import { HUB } from "#lib/bus.ts";
import { hubQuery, transaction } from "#lib/db.ts";
import { goingOn, noteWork, SILENT_MS, whoWorks, workingOf } from "#lib/working.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

describe("the turns that run", needsDatabase, () => {
  let db: HubDatabase;
  let ada: Person;
  const began = Date.now();
  before(async () => {
    db = await freshHubDatabase();
    ada = await personFor("org_01WORK", "user_ada");
  });
  after(() => db?.drop());

  /** Where eve's stream is: the next line of a session. */
  let line = 0;
  /** Another process heard the next line, and wrote this. */
  async function elsewhere(sql: string) {
    line++;
    await db.superuser(sql);
  }
  /** What eve says so many seconds after it began, and the last second that the database has then. */
  async function says(
    session: string,
    second: number,
    how: { works: boolean; turn?: string; onScreen?: boolean },
  ) {
    const at = new Date(began + second * 1_000);
    await noteWork(ada, session, null, { ...how, line: ++line }, at);
    const [row] = await db.superuser(
      `select heard_at, on_screen from working where session_id = '${session}'`,
    );
    const { heard_at, on_screen } = (row ?? {}) as { heard_at?: Date; on_screen?: boolean };
    return heard_at && [(heard_at.getTime() - began) / 1_000, on_screen];
  }

  test("is written at each change, and else every 5 seconds at most", async () => {
    const session = `ses_${randomUUID()}`;
    const one = { works: true, turn: "turn_1" };
    assert.deepEqual(await says(session, 0, { works: true }), [0, false]);
    assert.deepEqual(await says(session, 1, one), [0, false], "eve's first word has no turn yet");
    assert.deepEqual(await says(session, 2, { ...one, onScreen: true }), [2, true]);
    assert.deepEqual(await says(session, 4, one), [2, true], "it thinks in between");
    assert.deepEqual(await says(session, 7, one), [7, true]);
    assert.deepEqual(await says(session, 8, { ...one, onScreen: false }), [8, false]);
    // The end of it may have been heard in another process.
    assert.deepEqual(await says(session, 9, { works: true, turn: "turn_2" }), [9, false]);
    assert.equal(await says(session, 10, { works: false }), undefined);
    assert.deepEqual(await says(session, 11, { works: true, turn: "turn_3" }), [11, false]);
  });

  test("what another process wrote meanwhile is never taken for what this one knows", async () => {
    const session = `ses_${randomUUID()}`;
    const one = { works: true, turn: "turn_1" };
    const theirs = `where session_id = '${session}'`;
    await says(session, 0, one);
    await elsewhere(`delete from working ${theirs}`);
    assert.deepEqual(await says(session, 1, one), [1, false], "it paused there, and goes on here");
    await elsewhere(`update working set on_screen = true ${theirs}`);
    assert.deepEqual(await says(session, 2, { ...one, onScreen: false }), [2, false]);
    assert.equal(await says(session, 3, { works: false }), undefined);
    await elsewhere(
      `insert into working (org_id, person_id, session_id, turn_id, main, heard_at, hub_id)
       values ('${ada.orgId}', '${ada.personId}', '${session}', 'turn_2', true, now(), '${HUB}')`,
    );
    assert.equal(await says(session, 60, { works: false }), undefined, "one that began there");
  });

  test("the screen of one turn is not that of the next", async () => {
    const session = `ses_${randomUUID()}`;
    await says(session, 0, { works: true, turn: "turn_1", onScreen: true });
    await says(session, 1, { works: false });
    const two = { works: true, turn: "turn_2" };
    assert.deepEqual(await says(session, 2, two), [2, false]);
    assert.deepEqual(await says(session, 3, { ...two, onScreen: true }), [3, true]);
    // Of the end of that one nobody heard.
    assert.deepEqual(await says(session, 4, { works: true, turn: "turn_3" }), [4, false]);
  });

  test("counts as written once it was, and no sooner", async () => {
    const session = `ses_${randomUUID()}`;
    const one = { works: true, turn: "turn_1" };
    // Taken for dead, and not back on the list yet.
    await db.superuser(`delete from hub_process where id = '${HUB}'`);
    assert.equal(await says(session, 0, one), undefined);
    await db.superuser(`insert into hub_process (id) values ('${HUB}')`);
    assert.deepEqual(await says(session, 1, one), [1, false]);
  });

  test("an older word changes nothing of a newer one", async () => {
    const session = `ses_${randomUUID()}`;
    assert.deepEqual(await says(session, 9, { works: true, turn: "turn_2" }), [9, false]);
    const before = { works: true, turn: "turn_1", onScreen: true };
    assert.deepEqual(await says(session, 2, before), [9, false]);
    assert.deepEqual(await says(session, 3, { works: false }), [9, false]);
    assert.equal(await says(session, 9, { works: false }), undefined);
    // But the end of a turn is its last word, also by a clock that runs behind the one that wrote before.
    assert.deepEqual(await says(session, 20, { works: true, turn: "turn_3" }), [20, false]);
    assert.equal(await says(session, 19, { works: false, turn: "turn_3" }), undefined);
  });

  test("one that a process had goes with that process, whoever finds it dead", async () => {
    const [session, other] = [`ses_${randomUUID()}`, randomUUID()];
    await says(session, 0, { works: true, turn: "turn_1" });
    await db.superuser(`insert into hub_process (id) values ('${other}')`);
    await db.superuser(`update working set hub_id = '${other}' where session_id = '${session}'`);
    const runs = async () =>
      (await transaction(ada, workingOf)).some((turn) => turn.session === session);
    assert.ok(await runs());
    const silent = "update hub_process set seen_at = now() - interval '31 seconds' where id = $1";
    await hubQuery(silent, [other]);
    assert.ok(!(await runs()), "and is not at work until then");
    await hubQuery("delete from hub_process where id = $1", [other]);
    const [row] = await db.superuser(`select 1 from working where session_id = '${session}'`);
    assert.equal(row, undefined);
    // eve goes on with it here.
    await says(session, 6, { works: true, turn: "turn_1" });
    assert.ok(await runs());
  });

  test("teammates learn whose main agent works and nothing of any other, and nobody else does", async () => {
    await db.superuser("delete from working");
    const people = {
      ada,
      ben: await personFor("org_01WORK", "user_ben"),
      dee: await personFor("org_01WORK", "user_dee"),
      cy: await personFor("org_01ELSE", "user_cy"),
    };
    const { ben, dee, cy } = people;
    const agentOf = async (person: Person, kind: string) => {
      const [agent] = await db.superuser<{ id: string }>(
        `insert into agent (org_id, person_id, kind, name)
         values ('${person.orgId}', '${person.personId}', '${kind}', '${kind}')
         on conflict (person_id) where kind = 'main' and removed_at is null
           do update set name = 'Main' returning id`,
      );
      return agent?.id ?? assert.fail("no agent");
    };
    const works = (person: Person, session: string, agent: string | null, at = new Date()) =>
      noteWork(person, session, agent, { works: true }, at);
    /** Who each of them sees at work. */
    const seen = async (by: Person) =>
      (await transaction(by, whoWorks))
        .map(({ person }) => Object.entries(people).find(([, one]) => one.personId === person)?.[0])
        .sort();

    const [main, other] = [await agentOf(ada, "main"), await agentOf(ada, "specialist")];
    await works(ada, "ses_other", other);
    // Its turn began before its chat had a session, so nobody said which agent's it is.
    await db.superuser(
      `insert into conversation (org_id, person_id, id, session_id, agent_id, title)
       values ('${ada.orgId}', '${ada.personId}', '${randomUUID()}', 'ses_chat', '${other}', 'Plans')`,
    );
    await works(ada, "ses_chat", null);
    assert.deepEqual(await seen(ben), [], "of another agent of theirs not even that it is there");

    await works(ada, "ses_main", main);
    await works(ada, "ses_slack", null);
    await works(ben, "ses_ben", null, new Date(Date.now() - SILENT_MS));
    await works(dee, "ses_dee", null);
    for (const by of [ada, ben, dee])
      assert.deepEqual(await seen(by), ["ada", "dee"], "once each, and not what eve is silent on");
    assert.deepEqual(await transaction(ben, workingOf), [], "never in which chat");
    assert.deepEqual(await seen(cy), []);

    const off = (person: Person) =>
      db.superuser(`update person set removed_at = now() where id = '${person.personId}'`);
    await off(dee);
    assert.deepEqual(await seen(ben), ["ada"], "nor who is off the team");
    assert.deepEqual(await seen(dee), []);
    await db.superuser("update hub_process set seen_at = now() - interval '31 seconds'");
    assert.deepEqual(await seen(ben), [], "nor what a dead process was at");
    await db.superuser("update hub_process set seen_at = now()");
  });

  test("one that eve knows nothing of any more is forgotten, unless the next has begun meanwhile", async () => {
    const [dead, next] = [`ses_${randomUUID()}`, `ses_${randomUUID()}`];
    // Silent for a minute, as what a killed process was at.
    for (const session of [dead, next]) await says(session, -60, { works: true, turn: "turn_1" });
    const look = async () =>
      (await transaction(ada, workingOf)).filter(({ session }) => [dead, next].includes(session));
    const turns = await look();
    assert.deepEqual(
      turns.map(({ quiet }) => quiet),
      [true, true],
    );
    const going = await goingOn(ada, turns, async (session) => {
      if (session === next) await says(session, 0, { works: true, turn: "turn_2" });
      return false;
    });
    assert.deepEqual(
      going.map(({ session }) => session),
      [next],
    );
    assert.deepEqual(
      (await look()).map(({ session }) => session),
      [next],
    );
    const never = () => assert.fail("asked within the minute");
    assert.equal((await goingOn(ada, await look(), never)).length, 1);
  });
});
