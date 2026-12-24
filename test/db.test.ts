import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { type Scope, transaction } from "#lib/db.ts";
import { migrate } from "../scripts/db-migrate.ts";
import { as, freshHubDatabase, type HubDatabase, needsDatabase, rebootstrap } from "./hub-db.ts";

const nobody: Scope = { orgId: null, personId: null };
const TABLES = [
  "agent",
  "audit_log",
  "connection",
  "conversation",
  "identity",
  "org",
  "person",
  "profile",
  "schedule",
  "slack_install",
  "usage_ledger",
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
    await query(
      `insert into schedule (org_id, person_id, collection, namespace, name, expression, time_zone,
         payload, creator, clock_name)
       values ($1, $2, 'brief', 'brief', 'morning', '0 9 * * *', 'Asia/Kolkata', '{}', '{}', $3)`,
      [orgId, personId, `clock-${personId}`],
    );
    await query(
      "insert into conversation (org_id, person_id, id, title) values ($1, $2, uuidv7(), 'Plans')",
      [orgId, personId],
    );
    await query(
      `insert into connection (org_id, person_id, app, account_id, session_id, mcp_url, connected_at)
       values ($1, $2, 'gmail', $3, 'trs_1', 'https://backend.composio.dev/mcp', now())`,
      [orgId, personId, `ca_${personId}`],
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

  test("one person sees and changes none of another person's profile, agents, schedules, conversations or connections", async () => {
    await transaction({ orgId: orgA, personId: a1 }, async (query) => {
      for (const table of ["profile", "agent", "schedule", "conversation", "connection"]) {
        assert.deepEqual(
          (await query(`select person_id from ${table}`)).map((row) => row.person_id),
          [a1],
          table,
        );
      }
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

  test("with nobody set, no organization's or person's rows are visible", async () => {
    await transaction(nobody, async (query) => {
      for (const table of [
        "org",
        "person",
        "identity",
        "profile",
        "agent",
        "schedule",
        "conversation",
        "connection",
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

  test("the hub cannot delete rows, nor read or write the ledger and the audit log", async () => {
    for (const sql of [
      "delete from agent",
      "delete from person",
      "delete from conversation",
      "delete from connection",
      "select 1 from usage_ledger",
      "select 1 from audit_log",
      "insert into audit_log (event_id, occurred_at, org_id, type) values (uuidv7(), now(), uuidv7(), 'x')",
    ]) {
      await assert.rejects(
        transaction({ orgId: orgA, personId: a1 }, (query) => query(sql)),
        /permission denied/,
        sql,
      );
    }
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
        "select 1 from usage_ledger",
        "update audit_log set type = 'x'",
        "delete from usage_ledger",
      ]) {
        await assert.rejects(client.query(sql), /permission denied/, sql);
      }
    });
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
});
