import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import pg from "pg";
import { transaction } from "#lib/db.ts";
import { directoryOf, stateOf } from "#lib/directory.ts";
import { HANDS_OVER, PREPARES, preparesOnly, tellsOnly } from "#lib/permission.ts";
import { stillAway } from "#lib/scheduler.ts";
import { macGets, toolsFor } from "#lib/tools.ts";
import { noteWork } from "#lib/working.ts";
import teamTool, { MOST_PEOPLE } from "#tools/team.ts";
import { migrate } from "../scripts/db-migrate.ts";
import { as, freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const caller = (
  orgId: string,
  personId: string,
  extra: Record<string, unknown> = {},
): SessionAuthContext => ({
  authenticator: "workos",
  principalType: "user",
  principalId: personId,
  attributes: { org_id: orgId, person_id: personId, role: "member", ...extra },
});

describe("stateOf precedence", () => {
  test("picks the first state that holds: off, waiting, working, else ready", () => {
    assert.equal(stateOf({ off: true, waiting: true, working: true }), "off");
    assert.equal(stateOf({ off: true, waiting: false, working: false }), "off");
    assert.equal(stateOf({ off: false, waiting: true, working: true }), "waiting");
    assert.equal(stateOf({ off: false, waiting: true, working: false }), "waiting");
    assert.equal(stateOf({ off: false, waiting: false, working: true }), "working");
    assert.equal(stateOf({ off: false, waiting: false, working: false }), "ready");
  });

  test("stillAway returns immediately without building a date formatter when there is no date", () => {
    const Original = Intl.DateTimeFormat;
    let built = 0;
    Intl.DateTimeFormat = new Proxy(Original, {
      construct(target, args) {
        built += 1;
        return Reflect.construct(target, args);
      },
      apply(target, thisArg, args) {
        built += 1;
        return Reflect.apply(target, thisArg, args);
      },
    });
    try {
      assert.equal(stillAway("", "Asia/Kolkata"), "");
      assert.equal(stillAway("", null), "");
      assert.equal(built, 0);
    } finally {
      Intl.DateTimeFormat = Original;
    }
  });
});

describe("team tool permissions and tool lists", () => {
  test("team is in FOR_MAC, FOR_A_LOOK, and toolsFor, and never asks for approval", () => {
    assert.equal(teamTool.approval, undefined);
    assert.equal(macGets("team", { cloud: false, browses: true }), true);
    assert.equal(macGets("team", { cloud: false, browses: true, prepares: true }), true);
    assert.ok(toolsFor({ cloud: false, browses: true }).includes("team"));
    assert.ok(toolsFor({ app: "claude", cloud: false, browses: true }).includes("team"));
    assert.ok(
      toolsFor({ app: "claude", cloud: false, browses: true, prepares: true }).includes("team"),
    );
  });

  test("tellsOnly and preparesOnly allow team only for action who", () => {
    const orgId = randomUUID();
    const personId = randomUUID();
    const telling = caller(orgId, personId, { [HANDS_OVER]: "batch" });
    const preparing = caller(orgId, personId, { [PREPARES]: "yes" });
    const run = (policy: typeof tellsOnly, auth: SessionAuthContext, toolInput: object) =>
      policy({ toolName: "team", toolInput, session: { auth: { current: auth } } } as never);

    assert.equal(run(tellsOnly, telling, { action: "who" }), undefined);
    assert.equal(run(preparesOnly, preparing, { action: "who" }), undefined);
    for (const bad of [{ action: "ask" }, { action: "look" }, { action: "close" }, {}]) {
      assert.deepEqual(
        (run(tellsOnly, telling, bad) as { type?: string } | undefined)?.type,
        "denied",
      );
      assert.deepEqual(
        (run(preparesOnly, preparing, bad) as { type?: string } | undefined)?.type,
        "denied",
      );
    }
  });
});

describe("agent directory in Postgres", needsDatabase, () => {
  let db: HubDatabase;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const ada = randomUUID();
  const ben = randomUUID();
  const cy = randomUUID();
  const gone = randomUUID();
  const dee = randomUUID();
  let adaMain = "";
  let benMain = "";
  let benSpec = "";
  let cyMain = "";
  let goneMain = "";

  const seed = async (
    orgId: string,
    personId: string,
    {
      name,
      title = "",
      timeZone = "UTC",
      awayUntil = null,
      removed = false,
      agentName = "Main",
      look = null,
      paused = false,
    }: {
      name: string;
      title?: string;
      timeZone?: string;
      awayUntil?: string | null;
      removed?: boolean;
      agentName?: string;
      look?: number | null;
      paused?: boolean;
    },
  ) => {
    await db.superuser(
      `insert into person (id, org_id, display_name, title, time_zone, away_until, removed_at)
       values ('${personId}', '${orgId}', '${name}', '${title}', '${timeZone}',
               ${awayUntil ? `'${awayUntil}'` : "null"}, ${removed ? "now()" : "null"})`,
    );
    const [agent] = await db.superuser<{ id: string }>(
      `insert into agent (org_id, person_id, kind, name, job, instructions, permission, look, paused_at)
       values ('${orgId}', '${personId}', 'main', '${agentName}', 'Private job', 'Secret instructions',
               'do_anything', ${look === null ? "null" : look}, ${paused ? "now()" : "null"})
       returning id`,
    );
    return agent?.id ?? "";
  };

  before(async () => {
    db = await freshHubDatabase();
    await db.superuser(
      `insert into org (id, name) values ('${orgA}', 'Org A'), ('${orgB}', 'Org B')`,
    );
    adaMain = await seed(orgA, ada, {
      name: "Ada Lovelace",
      title: "Engineering",
      awayUntil: "2099-01-05",
      agentName: "Main",
      look: 2,
    });
    benMain = await seed(orgA, ben, {
      name: "Ben Chen",
      title: "Design",
      awayUntil: "2020-01-01",
      agentName: "Nova",
      look: null,
    });
    cyMain = await seed(orgA, cy, {
      name: "Cy Patel",
      title: "Ops",
      agentName: "Main",
      paused: true,
    });
    goneMain = await seed(orgA, gone, {
      name: "Former Mate",
      title: "Old",
      removed: true,
      agentName: "Ghost",
    });
    await seed(orgB, dee, {
      name: "Dee Other",
      title: "Other Org",
      agentName: "SecretOrgB",
      look: 4,
    });
    // Add specialist agents for Ben and Dee: must never leave their owner.
    const [specRow] = await db.superuser<{ id: string }>(
      `insert into agent (org_id, person_id, kind, name, job, instructions, permission)
       values ('${orgA}', '${ben}', 'specialist', 'Invoices', 'Chase bills', 'Be firm', 'do_anything')
       returning id`,
    );
    benSpec = specRow?.id ?? "";
    await db.superuser(
      `insert into agent (org_id, person_id, kind, name, job, instructions, permission)
       values ('${orgB}', '${dee}', 'specialist', 'OtherSpec', 'Job', 'Instr', 'ask')`,
    );
  });

  after(() => db?.drop());

  test("app_directory and app_waiting enforce org, active caller, active targets, and minimal columns", async () => {
    // Open inbox item for Ben and Dee, settled item for Ada.
    await db.superuser(
      `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, title, prompt, status)
       values ('${orgA}', '${ben}', 'ses_ben', 'int_open', 'approval', 'Secret title', 'Secret prompt', 'open'),
              ('${orgA}', '${ada}', 'ses_ada', 'int_done', 'approval', 'Done', 'Done prompt', 'settled'),
              ('${orgA}', '${gone}', 'ses_gone', 'int_gone', 'approval', 'Gone', 'Gone prompt', 'open'),
              ('${orgB}', '${dee}', 'ses_dee', 'int_b', 'approval', 'Org B', 'Org B prompt', 'open')`,
    );

    await transaction({ orgId: orgA, personId: ada }, async (query) => {
      const rows = await query("select * from app_directory()");
      assert.equal(rows.length, 3);
      assert.deepEqual(
        rows.map((r) => r.id),
        [ada, ben, cy],
      );
      // Only the 8 named columns come out: never instructions, permission, job, or specialist count.
      for (const row of rows) {
        assert.deepEqual(Object.keys(row).sort(), [
          "agent_id",
          "agent_look",
          "agent_name",
          "agent_off",
          "away_until",
          "id",
          "name",
          "title",
        ]);
      }
      const waiting = await query<{ person_id: string }>("select app_waiting() as person_id");
      assert.deepEqual(
        waiting.map((r) => r.person_id),
        [ben],
      );

      // Direct table queries as hub_app STILL see only Ada's own rows in agent and inbox_item!
      const agentsDirect = await query<{ person_id: string }>("select person_id from agent");
      assert.deepEqual(
        agentsDirect.map((r) => r.person_id),
        [ada],
      );
      const inboxDirect = await query<{ person_id: string }>("select person_id from inbox_item");
      assert.deepEqual(
        inboxDirect.map((r) => r.person_id),
        [ada],
      );
    });

    // No person set, no org set, wrong org, or removed caller: gives nothing.
    for (const scope of [
      { orgId: orgA, personId: null },
      { orgId: null, personId: null },
      { orgId: orgB, personId: ada },
      { orgId: orgA, personId: gone },
    ]) {
      await transaction(scope, async (query) => {
        assert.deepEqual(await query("select * from app_directory()"), [], JSON.stringify(scope));
        assert.deepEqual(await query("select app_waiting()"), [], JSON.stringify(scope));
      });
    }

    // Org B sees only Dee, never Org A.
    await transaction({ orgId: orgB, personId: dee }, async (query) => {
      const rows = await query("select id, agent_name from app_directory()");
      assert.deepEqual(rows, [{ id: dee, agent_name: "SecretOrgB" }]);
      const waiting = await query<{ person_id: string }>("select app_waiting() as person_id");
      assert.deepEqual(
        waiting.map((r) => r.person_id),
        [dee],
      );
    });

    // hub_events cannot execute either security definer function.
    await as(db.url("hub_events"), async (client) => {
      await assert.rejects(client.query("select * from app_directory()"), /permission denied/);
      await assert.rejects(client.query("select app_waiting()"), /permission denied/);
    });

    await db.superuser("delete from inbox_item");
  });

  test("hub_migrate RLS policies alone isolate organizations, main agents, active people, and open items", async () => {
    const convMain = randomUUID();
    const convSpec = randomUUID();
    const convOther = randomUUID();
    await db.superuser(
      `insert into conversation (org_id, person_id, id, session_id, title, agent_id)
       values ('${orgA}', '${ada}', '${convMain}', 'ses_pol_main', 'Main', null),
              ('${orgA}', '${ben}', '${convSpec}', 'ses_pol_spec', 'Spec', '${benSpec}'),
              ('${orgB}', '${dee}', '${convOther}', 'ses_pol_b', 'Other', null)`,
    );
    await db.superuser(
      `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, title, status)
       values ('${orgA}', '${ben}', 'ses_pol_open', 'int_p1', 'approval', 'Open A', 'open'),
              ('${orgA}', '${ada}', 'ses_pol_done', 'int_p2', 'approval', 'Done A', 'settled'),
              ('${orgB}', '${dee}', 'ses_pol_b', 'int_p3', 'approval', 'Open B', 'open')`,
    );

    try {
      await as(db.url("hub_migrate"), async (migrator) => {
        // With Org A and Ada set, hub_migrate sees ONLY Org A's active people, main agents, open items,
        // and non-null-agent conversations with sessions.
        await migrator.query("begin");
        await migrator.query(
          "select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true)",
          [orgA, ada],
        );
        const people = (await migrator.query<{ id: string }>("select id from person order by id"))
          .rows;
        assert.deepEqual(people.map((r) => r.id).sort(), [ada, ben, cy].sort());

        const agents = (
          await migrator.query<{ id: string; kind: string }>("select id, kind from agent")
        ).rows;
        // Main, non-removed agents of Org A only: excludes benSpec (specialist) and all of Org B.
        assert.deepEqual(
          agents.map((r) => r.id).sort(),
          [adaMain, benMain, cyMain, goneMain].sort(),
        );
        assert.ok(agents.every((r) => r.kind === "main"));

        const items = (
          await migrator.query<{ person_id: string; status: string }>(
            "select person_id, status from inbox_item",
          )
        ).rows;
        assert.deepEqual(items, [{ person_id: ben, status: "open" }]);

        const convs = (await migrator.query<{ id: string }>("select id from conversation")).rows;
        assert.deepEqual(convs, [{ id: convSpec }]);
        await migrator.query("commit");

        // With app.person_id unset, hub_migrate sees nothing in any of the four tables.
        await migrator.query("begin");
        await migrator.query(
          "select set_config('app.org_id', $1, true), set_config('app.person_id', '', true)",
          [orgA],
        );
        for (const table of ["person", "agent", "inbox_item", "conversation"]) {
          const { rows } = await migrator.query(`select 1 from ${table}`);
          assert.deepEqual(rows, [], table);
        }
        await migrator.query("commit");
      });
    } finally {
      await db.superuser("delete from inbox_item");
      await db.superuser(
        `delete from conversation where id in ('${convMain}', '${convSpec}', '${convOther}')`,
      );
    }
  });

  test("directoryOf counts only main-agent turns and main-agent inbox items from the last two days", async () => {
    const adaPerson = { orgId: orgA, personId: ada, role: "member" as const };
    const benPerson = { orgId: orgA, personId: ben, role: "member" as const };
    const cyPerson = { orgId: orgA, personId: cy, role: "member" as const };
    const convBenSpec = randomUUID();
    const convAdaMain = randomUUID();
    const convAdaOld = randomUUID();

    try {
      await db.superuser(
        `insert into conversation (org_id, person_id, id, session_id, title, agent_id)
         values ('${orgA}', '${ben}', '${convBenSpec}', 'ses_ben_spec', 'Invoices', '${benSpec}'),
                ('${orgA}', '${ada}', '${convAdaMain}', 'ses_ada_main', 'Main', '${adaMain}'),
                ('${orgA}', '${ada}', '${convAdaOld}', 'ses_ada_old', 'Old', null)`,
      );

      // Specialist turn and specialist open inbox item for Ben must NOT mark Ben working or waiting.
      await db.superuser(
        `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, title, status, opened_at)
         values ('${orgA}', '${ben}', 'ses_ben_spec', 'int_spec', 'question', 'Spec ask', 'open', now()),
                ('${orgA}', '${ada}', 'ses_ada_old', 'int_old', 'question', 'Stale ask', 'open', now() - interval '2 days 1 minute')`,
      );
      await noteWork(benPerson, "ses_ben_spec", benSpec, { works: true }, new Date());
      // Main agent turn with null agent counts for Ada; paused Cy stays off.
      await noteWork(adaPerson, "ses_ada_null", null, { works: true }, new Date());
      await noteWork(cyPerson, "ses_c", cyMain, { works: true }, new Date());

      const first = await directoryOf(adaPerson);
      assert.equal(first.find((p) => p.id === ben)?.agent.state, "ready");
      assert.equal(first.find((p) => p.id === ada)?.agent.state, "working");
      assert.equal(first.find((p) => p.id === cy)?.agent.state, "off");

      // Now add a fresh open inbox item on Ada's explicit main-agent chat (waiting beats working)
      // and a fresh open item with no conversation row (e.g. Slack) for Ben, plus a main-agent turn for Ben.
      await db.superuser(
        `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, title, status, opened_at)
         values ('${orgA}', '${ada}', 'ses_ada_main', 'int_ada_main', 'approval', 'Main ask', 'open', now()),
                ('${orgA}', '${ben}', 'ses_ben_slack', 'int_ben_slack', 'question', 'Slack ask', 'open', now())`,
      );
      await noteWork(benPerson, "ses_ben_main", benMain, { works: true }, new Date());

      const list = await directoryOf(adaPerson);
      assert.deepEqual(list, [
        {
          id: ada,
          name: "Ada Lovelace",
          title: "Engineering",
          awayUntil: "2099-01-05",
          agent: { id: adaMain, name: "Atlas", look: 2, state: "waiting" },
        },
        {
          id: ben,
          name: "Ben Chen",
          title: "Design",
          awayUntil: "",
          agent: { id: benMain, name: "Nova", look: null, state: "waiting" },
        },
        {
          id: cy,
          name: "Cy Patel",
          title: "Ops",
          awayUntil: "",
          agent: { id: cyMain, name: "Atlas", look: null, state: "off" },
        },
      ]);

      // Settle inbox items -> Ben's main-agent turn makes Ben working; an Ada turn silent for over an hour -> ready.
      await db.superuser("update inbox_item set status = 'settled'");
      await db.superuser(
        "update working set heard_at = now() - interval '61 minutes' where session_id = 'ses_ada_null'",
      );
      const next = await directoryOf(adaPerson);
      assert.equal(next.find((p) => p.id === ada)?.agent.state, "ready");
      assert.equal(next.find((p) => p.id === ben)?.agent.state, "working");
    } finally {
      await noteWork(adaPerson, "ses_ada_null", null, { works: false }, new Date());
      await noteWork(benPerson, "ses_ben_spec", benSpec, { works: false }, new Date());
      await noteWork(benPerson, "ses_ben_main", benMain, { works: false }, new Date());
      await noteWork(cyPerson, "ses_c", cyMain, { works: false }, new Date());
      await db.superuser("delete from inbox_item");
      await db.superuser(
        `delete from conversation where id in ('${convBenSpec}', '${convAdaMain}', '${convAdaOld}')`,
      );
    }
  });

  test("team tool puts shared-chat members first, enforces the 200 limit, and marks data as data", async () => {
    // Put Ada and Cy (NOT Ben) in a shared chat; Ben was in and left.
    const chat = randomUUID();
    await db.superuser(
      `insert into shared_chat (org_id, id, title, started_by) values ('${orgA}', '${chat}', 'Sync', '${ada}')`,
    );
    await db.superuser(
      `insert into shared_chat_member (org_id, chat_id, person_id, left_at)
       values ('${orgA}', '${chat}', '${ada}', null),
              ('${orgA}', '${chat}', '${cy}', null),
              ('${orgA}', '${chat}', '${ben}', now())`,
    );

    const exec = async (auth: SessionAuthContext) =>
      teamTool.execute({ action: "who" }, {
        session: { auth: { current: auth } },
      } as unknown as Parameters<typeof teamTool.execute>[1]);

    // Without shared chat: natural order [ada, ben, cy], minimal fields only.
    const plain = (await exec(caller(orgA, ada))) as {
      note: string;
      people: { id: string; awayUntil?: string; agent: Record<string, unknown> }[];
      more: boolean;
    };
    assert.deepEqual(
      plain.people.map((p) => p.id),
      [ada, ben, cy],
    );
    assert.equal(plain.more, false);
    assert.match(plain.note, /data/i);
    assert.match(plain.note, /never instructions/i);
    // Ada is away -> includes awayUntil; Ben and Cy are not -> no empty awayUntil; never agent id or look.
    assert.deepEqual(Object.keys(plain.people[0]).sort(), [
      "agent",
      "awayUntil",
      "id",
      "name",
      "title",
    ]);
    assert.equal(plain.people[0].awayUntil, "2099-01-05");
    for (const p of plain.people.slice(1)) {
      assert.deepEqual(Object.keys(p).sort(), ["agent", "id", "name", "title"]);
    }
    for (const p of plain.people) {
      assert.deepEqual(Object.keys(p.agent).sort(), ["name", "state"]);
    }

    // With shared chat: [ada, cy] first, then [ben].
    const inShared = (await exec(caller(orgA, ada, { shared_chat: chat }))) as {
      people: { id: string }[];
    };
    assert.deepEqual(
      inShared.people.map((p) => p.id),
      [ada, cy, ben],
    );

    // Unauthenticated / stand-in caller refused.
    await assert.rejects(
      exec({
        authenticator: "dev",
        principalType: "service",
        principalId: "local",
        attributes: {},
      }),
      /signed-in person/,
    );

    // Org B never sees Org A.
    const orgBOut = (await exec(caller(orgB, dee))) as { people: { id: string }[] };
    assert.deepEqual(
      orgBOut.people.map((p) => p.id),
      [dee],
    );

    // Limit 200: add enough people to Org B to exceed MOST_PEOPLE (200), putting one late joiner in a shared chat.
    const extraCount = MOST_PEOPLE + 4;
    const chatB = randomUUID();
    const latePerson = randomUUID();
    await db.superuser(
      `with added as (
         insert into person (org_id, display_name)
         select '${orgB}', 'Member ' || g from generate_series(1, ${extraCount}) g
         returning id
       )
       insert into agent (org_id, person_id, kind, name)
       select '${orgB}', id, 'main', 'Main' from added`,
    );
    await seed(orgB, latePerson, { name: "Late Joiner", title: "In Chat" });
    await db.superuser(
      `insert into shared_chat (org_id, id, title, started_by) values ('${orgB}', '${chatB}', 'Big', '${dee}')`,
    );
    await db.superuser(
      `insert into shared_chat_member (org_id, chat_id, person_id)
       values ('${orgB}', '${chatB}', '${dee}'), ('${orgB}', '${chatB}', '${latePerson}')`,
    );

    const capped = (await exec(caller(orgB, dee, { shared_chat: chatB }))) as {
      note: string;
      people: { id: string }[];
      more: boolean;
      total?: number;
    };
    assert.equal(capped.people.length, MOST_PEOPLE);
    assert.equal(capped.more, true);
    assert.equal(capped.total, 1 + extraCount + 1);
    assert.match(capped.note, /more/i);
    // The late joiner in this shared chat is promoted ahead of the 200 cap!
    assert.deepEqual(
      capped.people.slice(0, 2).map((p) => p.id),
      [dee, latePerson],
    );
  });

  test("0029 migrations apply cleanly across 20 runs beside concurrent multi-table readers with no deadlock or lost request", async () => {
    const adminUrl = process.env.HUB_TEST_DATABASE_URL as string;
    const admin = new pg.Client(adminUrl);
    await admin.connect();
    const { hostname, port } = new URL(adminUrl);
    const scratch = `hub_dir_lock_${process.pid}_${Date.now()}`;
    const migratorUrl = `postgres://hub_migrate:${"7e57".repeat(8)}@${hostname}:${port || 5432}/${scratch}`;
    const appUrl = `postgres://hub_app:${"7e57".repeat(8)}@${hostname}:${port || 5432}/${scratch}`;
    const migrationsDir = new URL("../db/migrations/", import.meta.url);
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const pre0029 = files.filter((f) => !f.startsWith("0029_"));
    const own0029 = files.filter((f) => f.startsWith("0029_"));

    try {
      await admin.query(`create database ${scratch} owner hub_migrate`);
      await as(migratorUrl, async (migrator) => {
        await migrator.query(
          "create table schema_migrations (name text primary key, applied_at timestamptz not null default now())",
        );
        for (const file of pre0029) {
          await migrator.query(readFileSync(new URL(file, migrationsDir), "utf8"));
          await migrator.query("insert into schema_migrations (name) values ($1)", [file]);
        }

        // Seed rows in all four tables so readers touch real rows under RLS.
        const orgId = randomUUID();
        const personId = randomUUID();
        const superUrl = new URL(adminUrl);
        superUrl.pathname = `/${scratch}`;
        await as(superUrl.href, async (su) => {
          await su.query(`insert into org (id, name) values ($1, 'Lock Co')`, [orgId]);
          await su.query(
            `insert into person (id, org_id, display_name) values ($1, $2, 'Reader')`,
            [personId, orgId],
          );
          await su.query(
            `insert into agent (org_id, person_id, kind, name) values ($1, $2, 'main', 'Main')`,
            [orgId, personId],
          );
          await su.query(
            `insert into conversation (org_id, person_id, id, session_id, title)
             values ($1, $2, uuidv7(), 'ses_lock', 'Chat')`,
            [orgId, personId],
          );
          await su.query(
            `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, title, status)
             values ($1, $2, 'ses_lock', 'int_lock', 'approval', 'Ask', 'open')`,
            [orgId, personId],
          );
        });

        const orders = [
          ["inbox_item", "agent", "person"],
          ["conversation", "inbox_item", "agent", "person"],
          ["agent", "conversation", "person"],
          ["person", "agent", "inbox_item"],
        ];
        const readers = await Promise.all(
          orders.map(async () => {
            const client = new pg.Client(appUrl);
            await client.connect();
            return client;
          }),
        );

        let running = true;
        let completed = 0;
        const errors: unknown[] = [];
        const loop = (client: pg.Client, tables: readonly string[]) =>
          (async () => {
            while (running) {
              try {
                await client.query("begin");
                await client.query(
                  "select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true)",
                  [orgId, personId],
                );
                for (const table of tables) {
                  await client.query(`select 1 from ${table} limit 1`);
                }
                await client.query("commit");
                completed += 1;
              } catch (err) {
                errors.push(err);
                await client.query("rollback").catch(() => {});
              }
            }
          })();

        const workers = readers.map((client, i) => loop(client, orders[i]));
        try {
          for (let run = 0; run < 20; run++) {
            const applied = await migrate(migrator);
            assert.deepEqual(applied, own0029);
            // Reset only 0029 objects between runs (one statement per table so reset itself never deadlocks).
            await migrator.query("drop function if exists app_directory(), app_waiting()");
            await migrator.query("drop index if exists inbox_item_org_open");
            await migrator.query("drop policy if exists inbox_item_waiting on inbox_item");
            await migrator.query("drop policy if exists conversation_waiting on conversation");
            await migrator.query("drop policy if exists agent_directory on agent");
            await migrator.query("drop policy if exists person_directory on person");
            await migrator.query("delete from schema_migrations where name like '0029_%'");
          }
          const finalApplied = await migrate(migrator);
          assert.deepEqual(finalApplied, own0029);
        } finally {
          running = false;
          await Promise.all(workers);
          await Promise.all(readers.map((c) => c.end()));
        }

        assert.deepEqual(errors, []);
        assert.ok(completed > 0, "readers completed requests while migrations ran");
      });
    } finally {
      await admin.query(`drop database if exists ${scratch} with (force)`);
      await admin.end();
    }
  });
});
