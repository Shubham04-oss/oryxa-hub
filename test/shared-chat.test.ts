// Who may see a shared chat (ORY-430). Each test acts as a person the hub has verified, and tries to
// get past the database's own rules in the hub's role: no code of ours stands in the way.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { transaction } from "#lib/db.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

describe("who may see a shared chat", needsDatabase, () => {
  let db: HubDatabase;
  const org = randomUUID();
  const other = randomUUID();
  // Ada, Ben and Cy are in one organization, Dee in another.
  const [ada, ben, cy, dee] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  let chat: string;
  /** Ada's private conversation, where her agent works for the chat. */
  let adas: string;

  const by = (person: string | null, sql: string, values: unknown[] = [], orgId = org) =>
    transaction({ orgId, personId: person }, (query) => query(sql, values));
  const begin = (person: string, id: string, as = person) =>
    by(
      person,
      "insert into shared_chat (org_id, id, title, started_by) values ($1, $2, 'Launch', $3)",
      [org, id, as],
    );
  const letIn = (person: string, who: string, into = chat) =>
    by(person, "insert into shared_chat_member (org_id, chat_id, person_id) values ($1, $2, $3)", [
      org,
      into,
      who,
    ]);
  /** Sets when `who` left, and says how many rows that changed. */
  const left = async (person: string, who: string, at: "now()" | "null", from = chat) =>
    (
      await by(
        person,
        `update shared_chat_member set left_at = ${at} where chat_id = $1 and person_id = $2 returning 1`,
        [from, who],
      )
    ).length;
  const say = (person: string, n: number, as = person) =>
    by(
      person,
      `insert into shared_chat_message (org_id, chat_id, n, key, person_id, by_agent, text)
       values ($1, $2, $3, $4, $5, false, 'Hi')`,
      [org, chat, n, randomUUID(), as],
    );
  const converse = async (person: string) => {
    const id = randomUUID();
    await by(
      person,
      "insert into conversation (org_id, person_id, id, title) values ($1, $2, $3, 'Private')",
      [org, person, id],
    );
    return id;
  };
  const answerIn = (person: string, conversation: string, as = person, of = chat) =>
    by(
      person,
      `insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
       values ($1, $2, $3, $4)`,
      [org, of, as, conversation],
    );
  const sees = async (person: string | null, orgId = org) => {
    const count = async (table: string) =>
      (
        await by(
          person,
          `select 1 from ${table} where ${table === "shared_chat" ? "id" : "chat_id"} = $1`,
          [chat],
          orgId,
        )
      ).length;
    return {
      chats: await count("shared_chat"),
      members: await count("shared_chat_member"),
      agents: await count("shared_chat_agent"),
      messages: await count("shared_chat_message"),
    };
  };
  /** Until this is over, or waits in the database for another transaction. */
  const overOrWaiting = async (work: Promise<unknown>) => {
    let over = false;
    const end = () => {
      over = true;
    };
    work.then(end, end);
    const sql = `select 1 from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`;
    for (let tries = 0; !over && (await db.superuser(sql)).length === 0; tries++) {
      assert.ok(tries < 100, "nothing waits");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const NOTHING = { chats: 0, members: 0, agents: 0, messages: 0 };
  const refused = (work: Promise<unknown>) => assert.rejects(work, /row-level security/);
  const denied = (work: Promise<unknown>) => assert.rejects(work, /permission denied/);

  const ask = (person: string, asks: string, byAgent = false) =>
    by(
      person,
      `insert into shared_chat_message (org_id, chat_id, n, key, person_id, by_agent, text, asks)
       values ($1, $2, $3, $4, $5, $6, 'When?', $7)`,
      [org, chat, 2, randomUUID(), person, byAgent, asks],
    );

  before(async () => {
    db = await freshHubDatabase();
    await db.superuser(`insert into org (id, name) values ('${org}', ''), ('${other}', '')`);
    await db.superuser(`insert into person (id, org_id) values
      ('${ada}', '${org}'), ('${ben}', '${org}'), ('${cy}', '${org}'), ('${dee}', '${other}')`);
  });
  after(() => db?.drop());

  // Ada begins a chat from a conversation of hers, lets Ben in and says one thing.
  beforeEach(async () => {
    chat = randomUUID();
    adas = await converse(ada);
    await begin(ada, chat);
    await letIn(ada, ada);
    await letIn(ada, ben);
    await answerIn(ada, adas);
    await say(ada, 1);
  });

  test("its members see it, and nobody else does", async () => {
    assert.deepEqual(await sees(ada), { chats: 1, members: 2, agents: 1, messages: 1 });
    assert.deepEqual(await sees(ben), { chats: 1, members: 2, agents: 0, messages: 1 });
    assert.deepEqual(await sees(cy), NOTHING);
    assert.deepEqual(await sees(dee, other), NOTHING);
    assert.deepEqual(await sees(dee), NOTHING, "nor under the chat's organization");
    assert.deepEqual(await sees(ada, other), NOTHING, "nor a member under another one");
    assert.deepEqual(await sees(null), NOTHING);
  });

  test("a member does not learn where another's agent works, nor put theirs there", async () => {
    assert.deepEqual(await by(ben, "select 1 from conversation where id = $1", [adas]), []);
    await assert.rejects(answerIn(ben, adas), /foreign key/);
    await refused(answerIn(ben, adas, ada));
    await refused(answerIn(cy, await converse(cy)));
  });

  test("a private conversation serves one chat, so nothing crosses from one to the next", async () => {
    const second = randomUUID();
    await begin(ada, second);
    await letIn(ada, ada, second);
    await assert.rejects(answerIn(ada, adas, ada, second), /duplicate key/);
  });

  test("only a private conversation that works for a chat goes on in a second session", async () => {
    const goesOn = (person: string, id: string, more = "") =>
      by(
        person,
        `update conversation set session_id = 's2', past_sessions = '{s1}'${more} where id = $1 returning 1`,
        [id],
      );
    const never = (work: Promise<unknown>) => assert.rejects(work, { code: "23514" });
    assert.equal((await goesOn(ada, adas)).length, 1);
    assert.equal((await goesOn(ben, adas)).length, 0);
    const own = await converse(ada);
    await never(goesOn(ada, own));
    assert.equal((await goesOn(ada, own, ", main = true")).length, 1);
    await never(by(ada, "update conversation set main = false where id = $1", [own]));
    // Another person's conversation under the same id is another one.
    const made = (session: string) =>
      by(
        ben,
        `insert into conversation (org_id, person_id, id, title, past_sessions)
         values ($1, $2, $3, 'Private', $4)`,
        [org, ben, adas, session],
      );
    await never(made("{s1}"));
    await made("{}");
    await never(goesOn(ben, adas));
  });

  test("only who began it lets others in, only from their own organization, and nobody outside changes it", async () => {
    await refused(letIn(cy, cy));
    await refused(letIn(ben, cy));
    await refused(say(cy, 2));
    await by(cy, "update shared_chat set last_n = 99");
    assert.deepEqual(await by(ada, "select last_n from shared_chat where id = $1", [chat]), [
      { last_n: 0 },
    ]);
    await assert.rejects(letIn(ada, dee), /foreign key/);
    // Nor by beginning a chat over it, or in the name of who did.
    await assert.rejects(begin(cy, chat), /duplicate key/);
    await refused(begin(cy, randomUUID(), ada));
  });

  test("nobody speaks as another, and what was said stays as it was", async () => {
    await refused(say(ben, 2, ada));
    await assert.rejects(say(ben, 0), /check constraint/, "nor ahead of the first message");
    for (const change of [
      "update shared_chat_message set text = 'Changed'",
      "delete from shared_chat_message",
      "delete from shared_chat_member",
      "delete from shared_chat_agent",
      "delete from shared_chat",
      "update shared_chat set started_by = app_person()",
      // Nor is it said to be from another day.
      "insert into shared_chat_message (sent_at) values ('2020-01-01')",
      "update shared_chat_member set person_id = app_person()",
      "update shared_chat_agent set conversation_id = uuidv7()",
      // One that stands in for the list of members.
      "create temp table shared_chat_member (chat_id uuid)",
    ])
      await denied(by(ben, change));
  });

  test("a message asks only the agent of somebody else who is in the chat", async () => {
    await refused(ask(ada, cy));
    await refused(ask(ada, dee));
    await assert.rejects(ask(ada, ada), /check constraint/);
    await assert.rejects(ask(ada, ben, true), /check constraint/, "an agent asks no other one");
    await left(ben, ben, "now()");
    await refused(ask(ada, ben));
    await left(ada, ben, "null");
    await ask(ada, ben);
    await denied(by(ben, "update shared_chat_message set asks = null"));
  });

  test("taken out, a person sees nothing of it and cannot come back alone", async () => {
    assert.equal(await left(ben, ada, "now()"), 0, "only who began it takes others out");
    assert.equal(await left(ada, ben, "now()"), 1);
    assert.deepEqual(await sees(ben), NOTHING);
    await refused(say(ben, 2));
    assert.equal(await left(ben, ben, "null"), 0);
    // Reading no row, it meets only the rule on changing one.
    await refused(by(ben, "update shared_chat_member set left_at = null"));
    assert.deepEqual(await sees(ben), NOTHING);
    await refused(letIn(ben, ben));
    assert.equal(await left(ada, ben, "null"), 1, "who began it lets them back in");
    assert.equal((await sees(ben)).messages, 1);
  });

  test("nobody undoes being taken out at the moment that it happens", async () => {
    let undone: Promise<unknown> | undefined;
    await transaction({ orgId: org, personId: ada }, async (query) => {
      await query(
        "update shared_chat_member set left_at = now() where chat_id = $1 and person_id = $2",
        [chat, ben],
      );
      // Begun while Ben is still in it. Were it let through, it would wait for Ada's change here and
      // then go on from it.
      undone = refused(
        by(ben, "update shared_chat_member set left_at = null where chat_id = $1", [chat]),
      );
      await overOrWaiting(undone);
    });
    await undone;
    assert.deepEqual(await sees(ben), NOTHING);
  });

  test("whoever began it and left is out like anyone", async () => {
    assert.equal(await left(ada, ada, "now()"), 1);
    assert.deepEqual({ ...(await sees(ada)), agents: 0 }, NOTHING);
    assert.equal(await left(ada, ada, "null"), 0);
    await assert.rejects(letIn(ada, ada), /duplicate key/);
    await refused(letIn(ada, cy));
    assert.equal((await sees(ben)).messages, 1, "it goes on for the others");
  });

  test("out of it, a person still knows which private chat was for it, and that is all", async () => {
    const bens = await converse(ben);
    await answerIn(ben, bens);
    await left(ada, ben, "now()");
    // What teammates said is in that chat for good, so their agent goes on asking there.
    assert.deepEqual(await sees(ben), { ...NOTHING, agents: 1 });
    assert.deepEqual(await by(ben, "update shared_chat_agent set read_to = 9 returning 1"), []);
    await refused(answerIn(cy, await converse(cy)));
    assert.equal((await sees(ada)).agents, 1, "and nobody learns of another's");
  });

  test("whoever is removed from the team is out of its chats", async () => {
    await db.superuser(`update person set removed_at = now() where id = '${ben}'`);
    try {
      assert.deepEqual(await sees(ben), NOTHING);
      await refused(say(ben, 2));
      await refused(ask(ada, ben));
    } finally {
      await db.superuser(`update person set removed_at = null where id = '${ben}'`);
    }
  });
});
