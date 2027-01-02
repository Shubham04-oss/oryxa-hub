// When the hub writes down that a turn runs (agent/lib/working.ts): at each change, and otherwise now and then.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { type Person, personFor } from "#lib/auth-person.ts";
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

  /** What eve says so many seconds after it began, and the last second that the database has then. */
  async function says(
    session: string,
    second: number,
    how: { works: boolean; turn?: string; onScreen?: boolean },
  ) {
    await noteWork(ada, session, null, how, new Date(began + second * 1_000));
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

  test("one that a process had goes with that process, whoever finds it dead", async () => {
    const [session, other] = [`ses_${randomUUID()}`, randomUUID()];
    await says(session, 0, { works: true, turn: "turn_1" });
    await db.superuser(`insert into hub_process (id) values ('${other}')`);
    await db.superuser(`update working set hub_id = '${other}' where session_id = '${session}'`);
    const runs = async () =>
      (await transaction(ada, workingOf)).some((turn) => turn.session === session);
    assert.ok(await runs());
    await hubQuery("delete from hub_process where id = $1", [other]);
    assert.ok(!(await runs()));
    // eve goes on with it here.
    await says(session, 6, { works: true, turn: "turn_1" });
    assert.ok(await runs());
  });

  test("teammates learn who has a turn running and which agent's it is, and nobody else does", async () => {
    await db.superuser("delete from working");
    const [ben, cy] = [
      await personFor("org_01WORK", "user_ben"),
      await personFor("org_01ELSE", "user_cy"),
    ];
    const agent = randomUUID();
    const now = new Date();
    for (const [session, who] of [
      ["ses_a", agent],
      ["ses_b", agent],
      ["ses_c", null],
    ] as const)
      await noteWork(ada, session, who, { works: true }, now);
    await noteWork(ben, "ses_d", null, { works: true }, new Date(now.getTime() - SILENT_MS));
    const seen = async (by: Person) =>
      (await transaction(by, whoWorks)).sort((one) => (one.agent ? -1 : 1));
    const adas = { person: ada.personId };
    const all = [
      { ...adas, agent },
      { ...adas, agent: null },
    ];
    assert.deepEqual(await seen(ben), all, "once each, and not what eve is silent on");
    assert.deepEqual(await seen(ada), all);
    assert.deepEqual(await transaction(ben, workingOf), [], "never in which chat");
    assert.deepEqual(await seen(cy), []);
    await db.superuser(`update person set removed_at = now() where id = '${ben.personId}'`);
    assert.deepEqual(await seen(ben), [], "nor once they are off the team");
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
