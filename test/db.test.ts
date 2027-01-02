import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { hubQuery, type Scope, transaction } from "#lib/db.ts";
import { migrate } from "../scripts/db-migrate.ts";
import { as, freshHubDatabase, type HubDatabase, needsDatabase, rebootstrap } from "./hub-db.ts";

const nobody: Scope = { orgId: null, personId: null };
const TABLES = [
  "agent",
  "audit_log",
  "brief",
  "connection",
  "conversation",
  "document",
  "document_version",
  "hub_lease",
  "hub_process",
  "identity",
  "inbox_item",
  "job",
  "mail_sent",
  "open_window",
  "org",
  "org_invitation",
  "person",
  "profile",
  "rate_limit",
  "said",
  "schedule",
  "schedule_occurrence",
  "shared_chat",
  "shared_chat_agent",
  "shared_chat_member",
  "shared_chat_message",
  "skill",
  "slack_install",
  "usage_ledger",
  "working",
  "workos_org",
];

/** Everything a migration could change, as sorted lines. */
async function catalog(db: HubDatabase): Promise<string[]> {
  const { rows } = await db.migrator.query<{ line: string }>(`
    select format('column %s.%s %s %s %s', table_name, column_name, data_type, is_nullable, column_default) as line
      from information_schema.columns where table_schema = 'public'
    union all select format('policy %s.%s %s %s %s %s', tablename, policyname, roles, cmd, qual, with_check)
      from pg_policies
    union all select format('index %s', indexdef) from pg_indexes where schemaname = 'public'
    union all select format('grant %s %s %s', table_name, grantee, privilege_type)
      from information_schema.role_table_grants where table_schema = 'public'
    union all select format('constraint %s %s', conrelid::regclass, pg_get_constraintdef(oid))
      from pg_constraint where connamespace = 'public'::regnamespace
    union all select format('rls %s %s %s', relname, relrowsecurity, relforcerowsecurity)
      from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
    order by line`);
  return rows.map((row) => row.line);
}

async function uuids(count: number): Promise<string[]> {
  const rows = await transaction(nobody, (query) =>
    query<{ id: string }>("select uuidv7() as id from generate_series(1, $1)", [count]),
  );
  return rows.map((row) => row.id);
}

/** A person with every kind of row the hub keeps for them, written as hub_app. */
async function addPerson(orgId: string, personId: string, newOrg: boolean): Promise<void> {
  await transaction({ orgId, personId }, async (query) => {
    if (newOrg) await query("insert into org (id, name) values ($1, '')", [orgId]);
    await query("insert into person (id, org_id) values ($1, $2)", [personId, orgId]);
    await query(
      "insert into identity (org_id, person_id, provider, issuer, subject) values ($1, $2, 'workos', $3, $4)",
      [orgId, personId, `workos:${orgId}`, `user_${personId}`],
    );
    await query("insert into profile (person_id, org_id) values ($1, $2)", [personId, orgId]);
    await query(
      "insert into agent (org_id, person_id, kind, name) values ($1, $2, 'main', 'Main')",
      [orgId, personId],
    );
    const [sched] = await query<{ id: string }>(
      `insert into schedule (org_id, person_id, collection, namespace, name, expression, time_zone,
         payload, creator, clock_name)
       values ($1, $2, 'brief', 'brief', 'morning', '0 9 * * *', 'Asia/Kolkata', '{}', '{}', $3)
       returning id`,
      [orgId, personId, `clock-${personId}`],
    );
    await query(
      `insert into schedule_occurrence (schedule_id, execution_id, org_id, person_id, scheduled_at, status)
       values ($1, 'tick:2026-12-26T03:30:00Z', $2, $3, '2026-12-26T03:30:00Z', 'dispatched')`,
      [sched?.id, orgId, personId],
    );
    const [conv] = await query<{ id: string }>(
      "insert into conversation (org_id, person_id, id, title) values ($1, $2, uuidv7(), 'Plans') returning id",
      [orgId, personId],
    );
    await query(
      `insert into brief (org_id, person_id, brief_date, conversation_id, session_id, items)
       values ($1, $2, '2026-12-26', $3, 'ses_brief', '[]'::jsonb)`,
      [orgId, personId, conv?.id],
    );
    await query(
      `insert into inbox_item (org_id, person_id, conversation_id, session_id, interaction_id, kind, title)
       values ($1, $2, $3, 'ses_inbox', 'int_1', 'approval', 'Approve action')`,
      [orgId, personId, conv?.id],
    );
    await query(
      `insert into connection (org_id, person_id, app, account_id, session_id, mcp_url, connected_at)
       values ($1, $2, 'gmail', $3, 'trs_1', 'https://backend.composio.dev/mcp', now())`,
      [orgId, personId, `ca_${personId}`],
    );
    const [work] = await query<{ id: string }>(
      `insert into conversation (org_id, person_id, id, title, kind)
       values ($1, $2, uuidv7(), 'Three hotels', 'job') returning id`,
      [orgId, personId],
    );
    await query(
      `insert into job (org_id, person_id, conversation_id, asked_in, seat, work, brief)
       values ($1, $2, $3, $4, 'claude', 'cloud', 'Compare them')`,
      [orgId, personId, work?.id, conv?.id],
    );
    const [doc] = await query<{ id: string }>(
      "insert into document (org_id, person_id, title) values ($1, $2, 'Hotels') returning id",
      [orgId, personId],
    );
    await query(
      `insert into document_version (org_id, person_id, document_id, n, body)
       values ($1, $2, $3, 1, '# Hotels')`,
      [orgId, personId, doc?.id],
    );
    await query(
      `insert into said (org_id, person_id, session_id, id, by_agent, text, folded, said_at)
       values ($1, $2, 'ses_1', 'd1', false, 'Hello', 'hello', now())`,
      [orgId, personId],
    );
    await query("insert into skill (org_id, person_id, name) values ($1, $2, 'weekly-report')", [
      orgId,
      personId,
    ]);
    await query("insert into mail_sent (event_id, org_id, person_id) values ($2, $1, $2)", [
      orgId,
      personId,
    ]);
    // A process of the hub's own for each, by the person's id.
    await query("insert into hub_process (id) values ($1)", [personId]);
    await query("insert into open_window (id, org_id, person_id, hub_id) values ($2, $1, $2, $2)", [
      orgId,
      personId,
    ]);
    await query(
      "insert into working (org_id, person_id, session_id, hub_id, main, heard_at) values ($1, $2, 'ses_1', $2, true, now())",
      [orgId, personId],
    );
  });
}

describe("the hub's database", needsDatabase, () => {
  let db: HubDatabase;
  let orgA: string;
  let orgB: string;
  let a1: string;
  let a2: string;
  let b1: string;

  before(async () => {
    db = await freshHubDatabase();
    [orgA, orgB, a1, a2, b1] = await uuids(5);
    await addPerson(orgA, a1, true);
    await addPerson(orgA, a2, false);
    await addPerson(orgB, b1, true);
  });
  after(() => db?.drop());

  test("the schema applies to an empty database, and applying it again changes nothing", async () => {
    const tables = await db.migrator.query<{ name: string }>(
      "select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1",
    );
    assert.deepEqual(
      tables.rows.map((row) => row.name),
      [...TABLES, "schema_migrations"].sort(),
    );
    const before = await catalog(db);
    await rebootstrap();
    assert.deepEqual(await migrate(db.migrator), []);
    assert.deepEqual(await catalog(db), before);
  });

  test("every table the hub or the consumers reach forces row-level security", async () => {
    const { rows } = await db.migrator.query(
      "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> 'schema_migrations' and not (relrowsecurity and relforcerowsecurity)",
    );
    assert.deepEqual(rows, []);
  });

  test("no login role is a superuser or may bypass row-level security", async () => {
    const { rows } = await db.migrator.query(
      "select rolname from pg_roles where rolname in ('hub_eve', 'hub_app', 'hub_events') and not rolsuper and not rolbypassrls order by 1",
    );
    assert.deepEqual(
      rows.map((row) => row.rolname),
      ["hub_app", "hub_eve", "hub_events"],
    );
  });

  test("one organization sees and changes none of another's rows", async () => {
    await transaction({ orgId: orgA, personId: null }, async (query) => {
      assert.deepEqual(
        (await query("select id from org")).map((row) => row.id),
        [orgA],
      );
      assert.deepEqual(
        (await query("select id from person order by id")).map((row) => row.id),
        [a1, a2].sort(),
      );
      assert.deepEqual(
        (await query("select person_id from identity order by person_id")).map(
          (row) => row.person_id,
        ),
        [a1, a2].sort(),
      );
      assert.deepEqual(
        await query("update person set role = 'owner' where id = $1 returning id", [b1]),
        [],
      );
      assert.deepEqual(
        await query("update org set name = 'x' where id = $1 returning id", [orgB]),
        [],
      );
    });
    await assert.rejects(
      transaction({ orgId: orgA, personId: null }, (query) =>
        query("insert into person (org_id) values ($1)", [orgB]),
      ),
      /row-level security/,
    );
    await assert.rejects(
      transaction({ orgId: orgA, personId: null }, (query) =>
        query("update person set org_id = $1 where id = $2", [orgB, a1]),
      ),
      /row-level security/,
    );
  });

  test("one person sees and changes none of another person's profile, agents, schedules, occurrences, briefs, inbox items, jobs, documents, skills, words or connections", async () => {
    await transaction({ orgId: orgA, personId: a1 }, async (query) => {
      for (const table of [
        "profile",
        "agent",
        "schedule",
        "schedule_occurrence",
        "brief",
        "inbox_item",
        "connection",
        "job",
        "document",
        "document_version",
        "said",
        "mail_sent",
        "skill",
        "working",
      ]) {
        assert.deepEqual(
          (await query(`select person_id from ${table}`)).map((row) => row.person_id),
          [a1],
          table,
        );
      }
      // The chat and the job's own.
      assert.deepEqual(
        (await query("select person_id from conversation")).map((row) => row.person_id),
        [a1, a1],
      );
      for (const change of [
        "update job set state = 'stopped', brief = null where person_id = $1 returning person_id",
        "update document set title = 'x' where person_id = $1 returning person_id",
        "update skill set updated_at = now() where person_id = $1 returning person_id",
        "delete from document_version where person_id = $1 returning person_id",
        "delete from said where person_id = $1 returning person_id",
        "delete from mail_sent where person_id = $1 returning person_id",
        "delete from working where person_id = $1 returning person_id",
        "update open_window set closed = true where person_id = $1 returning person_id",
        "delete from open_window where person_id = $1 returning person_id",
      ])
        assert.deepEqual(await query(change, [a2]), [], change);
      assert.deepEqual(
        await query("update agent set name = 'x' where person_id = $1 returning id", [a2]),
        [],
      );
      assert.deepEqual(
        await query("update profile set content = 'x' where person_id = $1 returning person_id", [
          a2,
        ]),
        [],
      );
      assert.deepEqual(
        await query("update conversation set title = 'x' where person_id = $1 returning id", [a2]),
        [],
      );
      assert.deepEqual(
        await query("update connection set removed_at = now() where person_id = $1 returning id", [
          a2,
        ]),
        [],
      );
      assert.deepEqual(
        await query("update brief set items = '[]'::jsonb where person_id = $1 returning id", [a2]),
        [],
      );
      assert.deepEqual(
        await query("update inbox_item set status = 'settled' where person_id = $1 returning id", [
          a2,
        ]),
        [],
      );
      assert.deepEqual(
        await query(
          "update schedule_occurrence set status = 'failed' where person_id = $1 returning schedule_id",
          [a2],
        ),
        [],
      );
    });
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query(
          "insert into agent (org_id, person_id, kind, name) values ($1, $2, 'specialist', 'x')",
          [orgA, a2],
        ),
      ),
      /row-level security/,
    );
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query(
          "insert into conversation (org_id, person_id, id, title) values ($1, $2, uuidv7(), 'x')",
          [orgA, a2],
        ),
      ),
      /row-level security/,
    );
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query(
          `insert into connection (org_id, person_id, app, account_id, session_id, mcp_url)
           values ($1, $2, 'slack', 'ca_x', 'trs_x', 'https://x.test')`,
          [orgA, a2],
        ),
      ),
      /row-level security/,
    );
    // Right person, wrong organization: still nothing.
    await transaction({ orgId: orgB, personId: a1 }, async (query) => {
      assert.deepEqual(await query("select 1 from agent"), []);
      assert.deepEqual(await query("select 1 from connection"), []);
    });
  });

  test("teammates see who has the app open, nobody opens it for another, and it goes with its process", async () => {
    const seen = (orgId: string, personId: string) =>
      transaction({ orgId, personId }, async (query) =>
        (await query("select person_id from open_window")).map((row) => row.person_id).sort(),
      );
    assert.deepEqual(await seen(orgA, a1), [a1, a2].sort());
    assert.deepEqual(await seen(orgB, b1), [b1]);
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query(
          "insert into open_window (id, org_id, person_id, hub_id) values (uuidv7(), $1, $2, $3)",
          [orgA, a2, a1],
        ),
      ),
      /row-level security/,
    );
    // Whoever finds it dead, for nobody in particular, takes the windows of every organization with it.
    await hubQuery("delete from hub_process where id = $1", [b1]);
    assert.deepEqual(await seen(orgB, b1), []);
  });

  test("the turns of an organization, and of a process that is gone, are found by an index", async () => {
    const without = await db.superuser(
      `select attname from pg_attribute where attrelid = 'working'::regclass and attname in ('org_id', 'hub_id')
          and attnum not in (select indkey[0] from pg_index where indrelid = 'working'::regclass)`,
    );
    assert.deepEqual(without, []);
  });

  test("a person has one main chat, and it is an ordinary chat with their main agent", async () => {
    const begin = (main: string, kind = "'chat'", agent = "null") =>
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query(
          `insert into conversation (org_id, person_id, id, title, main, kind, agent_id)
           values ($1, $2, uuidv7(), 'Main', ${main}, ${kind}, ${agent})`,
          [orgA, a1],
        ),
      );
    const other = `(select id from agent where person_id = '${a1}' limit 1)`;
    await assert.rejects(begin("true", "'job'"), /conversation_main_check/);
    await assert.rejects(begin("true", "'chat'", other), /conversation_main_check/);
    await begin("true");
    await assert.rejects(begin("true"), /conversation_one_main/);
    await db.superuser("delete from conversation where main");
  });

  test("a job says why it failed and nothing else does, and only one in line keeps its brief", async () => {
    const set = (change: string) =>
      transaction({ orgId: orgA, personId: a1 }, (query) => query(`update job set ${change}`));
    await assert.rejects(set("state = 'working'"), /job_in_line_brief/);
    await assert.rejects(set("state = 'failed', brief = null"), /job_failed_why/);
    await assert.rejects(set("why = 'limit'"), /job_failed_why/);
    // eve numbers the turns of each session from the start, so one alone says nothing.
    await assert.rejects(set("asked_turn = 'turn_0'"), /job_asked_both/);
    await set("asked_session = 'wrun_1', asked_turn = 'turn_0'");
    await set("state = 'failed', why = 'limit', brief = null");
    await set("state = 'in_line', why = null, brief = 'Compare them'");
  });

  test("a job's chats and a document's versions are the same person's", async () => {
    const [theirs] = await db.superuser<{ id: string }>(
      `select id from conversation where person_id = '${a2}' and kind = 'chat'`,
    );
    const [doc] = await db.superuser<{ id: string }>(
      `select id from document where person_id = '${a2}'`,
    );
    const as1 = (sql: string, id?: string) =>
      transaction({ orgId: orgA, personId: a1 }, (query) => query(sql, [orgA, a1, id]));
    await assert.rejects(
      as1("update job set asked_in = $3 where org_id = $1 and person_id = $2", theirs?.id),
      /foreign key/,
    );
    await assert.rejects(
      as1(
        `insert into document_version (org_id, person_id, document_id, n, body)
         values ($1, $2, $3, 2, 'x')`,
        doc?.id,
      ),
      /foreign key/,
    );
  });

  test("one app has one live connection per person; unfinished and removed ones do not count", async () => {
    const add = (account: string, connected: string, removed = "null") =>
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query(
          `insert into connection
             (org_id, person_id, app, account_id, session_id, mcp_url, connected_at, removed_at)
           values ($1, $2, 'gmail', $3, 'trs_2', 'https://x.test', ${connected}, ${removed})`,
          [orgA, a1, account],
        ),
      );
    await add("ca_started", "null");
    await add("ca_removed", "now()", "now()");
    await assert.rejects(add("ca_second", "now()"), /connection_one_live/);
    // An account is one connection, whoever's it is.
    await assert.rejects(add(`ca_${b1}`, "null"), /connection_account_id_key/);
    await db.superuser("delete from connection where account_id in ('ca_started', 'ca_removed')");
  });

  test("the hourly look: what it keeps of an app begins empty, from now on, and stays small", async () => {
    await transaction({ orgId: orgA, personId: a1 }, async (query) => {
      const [fresh] = await query(
        `select looked_at > now() - interval '1 hour' as now, looking_to, watch, seen, seeing from connection`,
      );
      assert.deepEqual(fresh, {
        now: true,
        looking_to: null,
        watch: null,
        seen: null,
        seeing: null,
      });
      // `{}` is an app that has no list. None was found out yet is null.
      await query("update connection set watch = '{}', seen = '{}'");
      assert.deepEqual(await query("select looks, matters from profile"), [
        { looks: true, matters: null },
      ]);
      assert.deepEqual(await query("select look from job"), [{ look: false }]);
    });
    const marks = (count: number) => `array_fill('a'::text, array[${count}])`;
    for (const [sql, why] of [
      ["update connection set watch = '[]'", /connection_watch_check/],
      ["update connection set watch = 'null'", /connection_watch_check/],
      [`update connection set seen = ${marks(501)}`, /connection_seen_check/],
      [`update connection set seeing = ${marks(501)}`, /connection_seeing_check/],
      ["update profile set matters = repeat('a', 1001)", /profile_matters_check/],
    ] as const)
      await assert.rejects(
        transaction({ orgId: orgA, personId: a1 }, (query) => query(sql)),
        why,
        sql,
      );
    await transaction({ orgId: orgA, personId: a1 }, (query) =>
      query(`update connection set seen = ${marks(500)}, seeing = ${marks(500)}`),
    );
  });

  test("with nobody set, no organization's or person's rows are visible", async () => {
    await transaction(nobody, async (query) => {
      for (const table of [
        "org",
        "org_invitation",
        "person",
        "identity",
        "profile",
        "agent",
        "schedule",
        "schedule_occurrence",
        "brief",
        "inbox_item",
        "conversation",
        "connection",
        "document",
        "document_version",
        "job",
        "skill",
        "open_window",
        "usage_ledger",
        "audit_log",
        "working",
      ]) {
        assert.deepEqual(await query(`select 1 from ${table}`), [], table);
      }
    });
  });

  test("a row can never pair a person with another organization", async () => {
    await assert.rejects(
      transaction({ orgId: orgA, personId: null }, (query) =>
        query(
          "insert into identity (org_id, person_id, provider, issuer, subject) values ($1, $2, 'workos', 'x', 'y')",
          [orgA, b1],
        ),
      ),
      /foreign key/,
    );
  });

  test("a conversation can never be with another person's agent", async () => {
    const [theirs] = await transaction({ orgId: orgA, personId: a2 }, (query) =>
      query<{ id: string }>("select id from agent"),
    );
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query("update conversation set agent_id = $1", [theirs?.id]),
      ),
      /foreign key/,
    );
  });

  test("the hub cannot delete rows, nor write to the ledger and the audit log", async () => {
    for (const sql of [
      "delete from agent",
      "delete from person",
      "delete from conversation",
      "delete from connection",
      "delete from org_invitation",
      "delete from schedule",
      "delete from schedule_occurrence",
      "delete from brief",
      "delete from inbox_item",
      "delete from job",
      "delete from document",
      "delete from skill",
      "update document_version set body = 'x'",
      "update said set text = 'x'",
      "insert into usage_ledger (event_id, occurred_at, org_id, person_id, session_id, turn_id, body, input_tokens, output_tokens) values (uuidv7(), now(), uuidv7(), uuidv7(), 's', 't', 'cloud', 1, 1)",
      "update usage_ledger set input_tokens = 0",
      "delete from usage_ledger",
      "insert into audit_log (event_id, occurred_at, org_id, type) values (uuidv7(), now(), uuidv7(), 'x')",
      "update audit_log set type = 'x'",
      "delete from audit_log",
    ]) {
      await assert.rejects(
        transaction({ orgId: orgA, personId: a1 }, (query) => query(sql)),
        /permission denied/,
        sql,
      );
    }
  });

  test("org_invitation enforces org RLS and single-outcome constraint", async () => {
    const [invId] = await transaction({ orgId: orgA, personId: a1 }, (query) =>
      query<{ id: string }>(
        "insert into org_invitation (org_id, workos_invitation_id, role, invited_by) values ($1, 'inv_rls_1', 'admin', $2) returning id",
        [orgA, a1],
      ),
    );
    assert.ok(invId?.id);
    // Org B cannot see or update Org A's invitation.
    await transaction({ orgId: orgB, personId: b1 }, async (query) => {
      assert.deepEqual(await query("select id from org_invitation"), []);
      assert.deepEqual(
        await query("update org_invitation set revoked_at = now() where id = $1 returning id", [
          invId.id,
        ]),
        [],
      );
    });
    // Cannot set both accepted_at and revoked_at.
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, (query) =>
        query(
          "update org_invitation set accepted_at = now(), accepted_person_id = $2, revoked_at = now(), revoked_by = $2 where id = $1",
          [invId.id, a1],
        ),
      ),
      /org_invitation_one_outcome/,
    );
  });

  test("usage_ledger and audit_log RLS: members see only own usage & zero audit; admins/owners see only own org", async () => {
    // Promote a1 to owner, add an admin aAdmin and keep a2 as member in orgA; promote b1 to owner in orgB.
    const [aAdmin, evA1, evA2, evB1, audA, audB] = await uuids(6);
    await addPerson(orgA, aAdmin, false);
    await db.superuser(`update person set role = 'owner' where id in ('${a1}', '${b1}')`);
    await db.superuser(`update person set role = 'admin' where id = '${aAdmin}'`);

    await as(db.url("hub_events"), async (client) => {
      const insertUsage = `insert into usage_ledger (event_id, occurred_at, org_id, person_id,
          session_id, turn_id, body, model, input_tokens, output_tokens)
        values ($1, now(), $2, $3, 's', 't', 'cloud', 'm', 10, 5)`;
      await client.query(insertUsage, [evA1, orgA, a1]);
      await client.query(insertUsage, [evA2, orgA, a2]);
      await client.query(insertUsage, [evB1, orgB, b1]);
      const insertAudit = `insert into audit_log (event_id, occurred_at, org_id, person_id, type)
        values ($1, now(), $2, $3, 'org.changed')`;
      await client.query(insertAudit, [audA, orgA, a1]);
      await client.query(insertAudit, [audB, orgB, b1]);
    });

    // Member a2 sees ONLY their own usage_ledger row and ZERO audit_log rows.
    await transaction({ orgId: orgA, personId: a2 }, async (query) => {
      assert.deepEqual(
        (await query<{ event_id: string }>("select event_id from usage_ledger")).map(
          (r) => r.event_id,
        ),
        [evA2],
      );
      assert.deepEqual(await query("select event_id from audit_log"), []);
    });

    // Owner a1 and Admin aAdmin see ALL orgA rows and ZERO orgB rows.
    for (const actor of [a1, aAdmin]) {
      await transaction({ orgId: orgA, personId: actor }, async (query) => {
        const usageIds = (
          await query<{ event_id: string }>("select event_id from usage_ledger")
        ).map((r) => r.event_id);
        assert.ok(usageIds.includes(evA1));
        assert.ok(usageIds.includes(evA2));
        assert.ok(!usageIds.includes(evB1));
        const auditIds = (await query<{ event_id: string }>("select event_id from audit_log")).map(
          (r) => r.event_id,
        );
        assert.ok(auditIds.includes(audA));
        assert.ok(!auditIds.includes(audB));
      });
    }

    // Org B owner sees ZERO orgA rows.
    await transaction({ orgId: orgB, personId: b1 }, async (query) => {
      assert.deepEqual(
        (await query<{ event_id: string }>("select event_id from usage_ledger")).map(
          (r) => r.event_id,
        ),
        [evB1],
      );
      assert.deepEqual(
        (await query<{ event_id: string }>("select event_id from audit_log")).map(
          (r) => r.event_id,
        ),
        [audB],
      );
    });

    // Removed admin loses audit_log visibility and org-wide usage visibility immediately.
    await db.superuser(`update person set removed_at = now() where id = '${aAdmin}'`);
    await transaction({ orgId: orgA, personId: aAdmin }, async (query) => {
      assert.deepEqual(await query("select event_id from audit_log"), []);
      assert.deepEqual(await query("select event_id from usage_ledger"), []);
    });
    // Restore roles for any later tests in this suite.
    await db.superuser(`update person set removed_at = null where id = '${aAdmin}'`);
  });

  test("the event consumers may insert into the ledger and the audit log, and nothing else", async () => {
    await as(db.url("hub_events"), async (client) => {
      const ledger = `insert into usage_ledger (event_id, occurred_at, org_id, person_id, agent_id,
          session_id, turn_id, body, model, input_tokens, output_tokens)
        values ($1, now(), $2, $3, $3, 's', 't', 'cloud', 'm', 1, 1) on conflict do nothing`;
      const [event] = await uuids(1);
      assert.equal((await client.query(ledger, [event, orgA, a1])).rowCount, 1);
      // A repeated event is ignored.
      assert.equal((await client.query(ledger, [event, orgA, a1])).rowCount, 0);
      await client.query(
        "insert into audit_log (event_id, occurred_at, org_id, type) values (uuidv7(), now(), $1, 'person.created')",
        [orgA],
      );
      for (const sql of [
        "select 1 from person",
        "select 1 from profile",
        "select 1 from rate_limit",
        "select 1 from usage_ledger",
        "update audit_log set type = 'x'",
        "delete from usage_ledger",
      ]) {
        await assert.rejects(client.query(sql), /permission denied/, sql);
      }
    });
  });

  test("rate_limit accepts only 64-character lowercase hex hashes as keys", async () => {
    await assert.rejects(
      transaction(nobody, (query) =>
        query("insert into rate_limit (key, hits, expires_at) values ($1, array[now()], now())", [
          "ada@example.com",
        ]),
      ),
      /rate_limit_key_check/,
    );
  });

  test("a query runs only inside its transaction, and cannot change who it acts for", async () => {
    let leaked: ((text: string) => Promise<unknown>) | undefined;
    await transaction({ orgId: orgA, personId: a1 }, async (query) => {
      leaked = query;
    });
    await assert.rejects(leaked?.("select 1") ?? Promise.resolve(), /has ended/);

    for (const sql of [
      "commit",
      "  ROLLBACK",
      "/* a comment */ rollback",
      "-- a comment\nset role hub_migrate",
      "set local app.org_id = 'x'",
      "reset all",
      "select set_config('app.person_id', '', true)",
      "do $$ begin perform 1; end $$",
    ]) {
      await assert.rejects(
        transaction({ orgId: orgA, personId: a1 }, (query) => query(sql)),
        /may not end its transaction/,
        sql,
      );
    }
    // The server refuses a second statement in one query.
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, (query) => query("select 1; select 2")),
      /multiple commands/,
    );
    for (const scope of [
      { orgId: "not-a-uuid", personId: null },
      { orgId: orgA, personId: "' or true --" },
      { orgId: orgA.toUpperCase(), personId: null },
    ]) {
      await assert.rejects(
        transaction(scope, async () => {}),
        /must be a lowercase uuid/,
      );
    }
  });

  test("a failed transaction leaves nothing behind", async () => {
    await assert.rejects(
      transaction({ orgId: orgA, personId: a1 }, async (query) => {
        await query("update profile set content = 'half done' where person_id = $1", [a1]);
        throw new Error("boom");
      }),
      /boom/,
    );
    const rows = await transaction({ orgId: orgA, personId: a1 }, (query) =>
      query("select content from profile"),
    );
    assert.deepEqual(rows, [{ content: "" }]);
  });

  test("a connection that the server cuts off in the middle fails its transaction, not the hub", async () => {
    const cut = transaction({ orgId: orgA, personId: null }, async (query) => {
      const [own] = await query<{ pid: number }>("select pg_backend_pid() as pid");
      await db.superuser(`select pg_terminate_backend(${own?.pid})`);
      // It is told while nothing is asked of it.
      await new Promise((resolve) => setTimeout(resolve, 100));
      await query("select 1");
    });
    await assert.rejects(cut);
    const again = await transaction({ orgId: orgA, personId: null }, (query) =>
      query("select 1 as one"),
    );
    assert.deepEqual(again, [{ one: 1 }]);
  });

  test("0008 backfills person.display_name from profile.name as non-superuser hub_migrate and keeps force RLS", async () => {
    const adminUrl = process.env.HUB_TEST_DATABASE_URL as string;
    const admin = new pg.Client(adminUrl);
    await admin.connect();
    const { hostname, port } = new URL(adminUrl);
    const scratch = `hub_backfill_${process.pid}_${Date.now()}`;
    const migratorUrl = `postgres://hub_migrate:${"7e57".repeat(8)}@${hostname}:${port || 5432}/${scratch}`;
    const appUrl = `postgres://hub_app:${"7e57".repeat(8)}@${hostname}:${port || 5432}/${scratch}`;
    try {
      await admin.query(`create database ${scratch} owner hub_migrate`);
      await as(migratorUrl, async (migrator) => {
        await migrator.query(
          "create table schema_migrations (name text primary key, applied_at timestamptz not null default now())",
        );
        for (const file of [
          "0001_schema.sql",
          "0002_workos_org.sql",
          "0003_event_subscribers.sql",
          "0004_profile_fields.sql",
          "0005_conversations.sql",
          "0006_quiet_hours.sql",
        ]) {
          await migrator.query(
            readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8"),
          );
          await migrator.query("insert into schema_migrations (name) values ($1)", [file]);
        }
        // Seed an existing person + profile.name before applying 0008.
        const [seeded] = (
          await migrator.query<{ o: string; p: string }>("select uuidv7() as o, uuidv7() as p")
        ).rows;
        assert.ok(seeded);
        await as(appUrl, async (app) => {
          await app.query("begin");
          await app.query(
            "select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true)",
            [seeded.o, seeded.p],
          );
          await app.query("insert into org (id, name) values ($1, 'Pre0008')", [seeded.o]);
          await app.query("insert into person (id, org_id, role) values ($1, $2, 'owner')", [
            seeded.p,
            seeded.o,
          ]);
          await app.query("insert into profile (person_id, org_id, name) values ($1, $2, 'Ada')", [
            seeded.p,
            seeded.o,
          ]);
          await app.query("commit");
        });
        // Run migrate() to apply 0008 and 0009 (and any intermediate migrations) as non-superuser hub_migrate.
        const applied = await migrate(migrator);
        assert.ok(applied.includes("0008_team_and_invitations.sql"), String(applied));
        assert.ok(applied.includes("0009_admin_usage_audit_read.sql"), String(applied));
        // Backfill worked and force RLS is still enabled on every table!
        await as(appUrl, async (app) => {
          await app.query("begin");
          await app.query(
            "select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true)",
            [seeded.o, seeded.p],
          );
          const { rows } = await app.query<{ display_name: string }>(
            "select display_name from person where id = $1",
            [seeded.p],
          );
          await app.query("commit");
          assert.deepEqual(rows, [{ display_name: "Ada" }]);
        });
        const { rows: unforced } = await migrator.query(
          "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> 'schema_migrations' and not (relrowsecurity and relforcerowsecurity)",
        );
        assert.deepEqual(unforced, []);
      });
    } finally {
      await admin.query(`drop database if exists ${scratch} with (force)`);
      await admin.end();
    }
  });

  test("a migration keeps live requests from one table at most, or each could wait for the other", async () => {
    const url = new URL(process.env.HUB_TEST_DATABASE_URL as string);
    const scratch = `hub_locks_${process.pid}_${Date.now()}`;
    await as(url.href, (admin) => admin.query(`create database ${scratch} owner hub_migrate`));
    try {
      await as(Object.assign(new URL(url), { pathname: `/${scratch}` }).href, async (client) => {
        await client.query("set role hub_migrate");
        const files = readdirSync(new URL("../db/migrations/", import.meta.url));
        for (const file of files.filter((name) => name.endsWith(".sql")).sort()) {
          const { rows: had } = await client.query<{ oid: number }>(
            "select oid from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace",
          );
          await client.query("begin");
          await client.query(
            readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8"),
          );
          // Whatever keeps a row from being written: `alter table`, a trigger, a policy, an index, a reference.
          const { rows: kept } = await client.query<{ name: string }>(
            `select distinct relation::regclass::text as name from pg_locks
              where pid = pg_backend_pid() and relation = any($1)
                and mode in ('ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')`,
            [had.map(({ oid }) => oid)],
          );
          await client.query("commit");
          // Those before it are applied everywhere, and so is this one, from before the rule.
          if (file >= "0028" && file !== "0040_skills.sql")
            assert.ok(kept.length <= 1, `${file}: ${JSON.stringify(kept)}`);
        }
      });
    } finally {
      await as(url.href, (admin) => admin.query(`drop database ${scratch} with (force)`));
    }
  });
});
