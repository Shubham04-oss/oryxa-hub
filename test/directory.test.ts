import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import { transaction } from "#lib/db.ts";
import { directoryOf, stateOf } from "#lib/directory.ts";
import { HANDS_OVER, PREPARES, preparesOnly, tellsOnly } from "#lib/permission.ts";
import { macGets, toolsFor } from "#lib/tools.ts";
import { noteWork, SILENT_MS } from "#lib/working.ts";
import teamTool, { MOST_PEOPLE } from "#tools/team.ts";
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
  let cyMain = "";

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
    await seed(orgA, gone, {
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
    await db.superuser(
      `insert into agent (org_id, person_id, kind, name, job, instructions, permission)
       values ('${orgA}', '${ben}', 'specialist', 'Invoices', 'Chase bills', 'Be firm', 'do_anything'),
              ('${orgB}', '${dee}', 'specialist', 'OtherSpec', 'Job', 'Instr', 'ask')`,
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

  test("directoryOf resolves calledOf, awayUntil, and every state in exact precedence order without checking Mac online state", async () => {
    const adaPerson = { orgId: orgA, personId: ada, role: "member" as const };
    const benPerson = { orgId: orgA, personId: ben, role: "member" as const };
    const cyPerson = { orgId: orgA, personId: cy, role: "member" as const };

    try {
      // Nobody has a Mac on the line: agents are still reachable (never asleep).
      // Ben has a live turn and an open inbox item -> waiting beats working.
      await db.superuser(
        `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, title, status)
         values ('${orgA}', '${ben}', 'ses_b', 'int_b', 'question', 'Private question', 'open')`,
      );
      noteWork(benPerson, "ses_b", benMain, { works: true }, new Date());
      // Ada has a live turn -> working.
      noteWork(adaPerson, "ses_a", adaMain, { works: true }, new Date());
      // Cy is paused even though working -> off beats everything.
      noteWork(cyPerson, "ses_c", cyMain, { works: true }, new Date());

      const list = await directoryOf(adaPerson);
      assert.deepEqual(list, [
        {
          id: ada,
          name: "Ada Lovelace",
          title: "Engineering",
          awayUntil: "2099-01-05",
          agent: { id: adaMain, name: "Atlas", look: 2, state: "working" },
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

      // Settle Ben's inbox item -> now working. Stale turn > SILENT_MS for Ada -> ready.
      await db.superuser("update inbox_item set status = 'settled'");
      noteWork(
        adaPerson,
        "ses_a",
        adaMain,
        { works: true },
        new Date(Date.now() - SILENT_MS - 1000),
      );
      const next = await directoryOf(adaPerson);
      assert.equal(next.find((p) => p.id === ada)?.agent.state, "ready");
      assert.equal(next.find((p) => p.id === ben)?.agent.state, "working");
    } finally {
      noteWork(adaPerson, "ses_a", adaMain, { works: false }, new Date());
      noteWork(benPerson, "ses_b", benMain, { works: false }, new Date());
      noteWork(cyPerson, "ses_c", cyMain, { works: false }, new Date());
      await db.superuser("delete from inbox_item");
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

    // Without shared chat: natural order [ada, ben, cy].
    const plain = (await exec(caller(orgA, ada))) as {
      note: string;
      people: { id: string; agent: Record<string, unknown> }[];
      more: boolean;
    };
    assert.deepEqual(
      plain.people.map((p) => p.id),
      [ada, ben, cy],
    );
    assert.equal(plain.more, false);
    assert.match(plain.note, /data/i);
    assert.match(plain.note, /never instructions/i);
    for (const p of plain.people) {
      assert.deepEqual(Object.keys(p.agent).sort(), ["id", "look", "name", "state"]);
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
});
