import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type pg from "pg";
import { SESSION_COOKIE, sessions, type WorkosSettings } from "#lib/auth.ts";
import { eventId, type HubEvent } from "#lib/events.ts";
import { teamHandlers } from "#lib/team-routes.ts";
import { handle } from "../scripts/subscribers.ts";
import { eventsPool, freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";

type UsageMetrics = {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
};

type UsageAnswer = {
  ok?: boolean;
  code?: string;
  from?: string;
  to?: string;
  totals?: UsageMetrics;
  byPerson?: (UsageMetrics & { personId: string; displayName: string })[];
  byModel?: (UsageMetrics & { model: string })[];
  byDay?: (UsageMetrics & { day: string })[];
};

type AuditEventRow = {
  id: string;
  occurredAt: string;
  personId: string | null;
  agentId: string | null;
  turnId: string | null;
  type: string;
  data: Record<string, unknown>;
};

type AuditAnswer = {
  ok?: boolean;
  code?: string;
  events?: AuditEventRow[];
  nextCursor?: string | null;
};

describe("admin usage and audit log observability routes", needsDatabase, () => {
  let db: HubDatabase;
  let eventsDb: pg.Pool;
  let standIn: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let settings: WorkosSettings;
  let team: ReturnType<typeof teamHandlers>;

  before(async () => {
    db = await freshHubDatabase();
    eventsDb = eventsPool(db);
    standIn = await startWorkosStandIn({ quiet: true });
    settings = {
      clientId: CLIENT_ID,
      apiKey: API_KEY,
      apiUrl: standIn.url,
      sessionSecret: "a test secret that is long enough to use",
      webOrigin: WEB,
      signUpAllow: ["example.com"],
    };
    team = teamHandlers(settings);
  });
  after(async () => {
    await eventsDb?.end();
    await standIn?.close();
    await db?.drop();
  });

  async function call<T>(cookie: string, route: "usage" | "audit", query = "") {
    const response = await team[route](
      new Request(`http://127.0.0.1:3000/eve/v1/hub/org/${route}${query}`, {
        method: "GET",
        headers: { cookie },
      }),
      { params: {}, waitUntil: () => {} },
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: (await response.json()) as T };
  }

  async function createCaller(email: string, workosOrgId: string) {
    const { userId } = standIn.joinOrg(email, workosOrgId);
    const sess = standIn.addSession(userId, workosOrgId);
    const cookies = sessions(settings).cookies;
    const at = await standIn.sign({ sub: userId, org_id: workosOrgId, sid: sess.id });
    const cookie = `${SESSION_COOKIE}=${await cookies.seal("session", { at, rt: "rt_x", em: email })}`;
    const res = await team.members(
      new Request("http://127.0.0.1:3000/eve/v1/hub/team/members", {
        method: "GET",
        headers: { cookie },
      }),
      { params: {}, waitUntil: () => {} },
    );
    assert.equal(res.status, 200);
    const [row] = await db.superuser<{ person_id: string; org_id: string }>(
      `select person_id, org_id from identity where issuer = 'workos:${workosOrgId}' and subject = '${userId}'`,
    );
    return {
      cookie,
      personId: row?.person_id as string,
      orgId: row?.org_id as string,
    };
  }

  test("GET /eve/v1/hub/org/usage: aggregates totals, byPerson, byModel, byDay; enforces RBAC, org isolation, and 90d cap", async () => {
    const wOrgA = standIn.addOrg("Usage A");
    const wOrgB = standIn.addOrg("Usage B");
    const ownerA = await createCaller("usage-owner-a@example.com", wOrgA.id);
    const adminA = await createCaller("usage-admin-a@example.com", wOrgA.id);
    const memberA = await createCaller("usage-member-a@example.com", wOrgA.id);
    const ownerB = await createCaller("usage-owner-b@example.com", wOrgB.id);

    await db.superuser(
      `update person set role = 'admin', display_name = 'Grace' where id = '${adminA.personId}'`,
    );
    await db.superuser(`update person set display_name = 'Ada' where id = '${ownerA.personId}'`);
    await db.superuser(`update person set display_name = 'Alan' where id = '${memberA.personId}'`);

    const turns: HubEvent[] = [
      {
        id: eventId("turn.completed", "ses_u1", "turn_1"),
        type: "turn.completed",
        version: 1,
        time: "2026-12-10T10:00:00.000Z",
        org: ownerA.orgId,
        person: ownerA.personId,
        session: "ses_u1",
        turn: "turn_1",
        data: {
          body: "cloud",
          model: "anthropic/claude-sonnet",
          input_tokens: 1000,
          output_tokens: 200,
          cached_tokens: 500,
          cache_write_tokens: 50,
          duration_ms: 1200,
        },
      },
      {
        id: eventId("turn.completed", "ses_u2", "turn_2"),
        type: "turn.completed",
        version: 1,
        time: "2026-12-10T15:00:00.000Z",
        org: ownerA.orgId,
        person: memberA.personId,
        session: "ses_u2",
        turn: "turn_2",
        data: {
          body: "cloud",
          model: "openai/gpt-5",
          input_tokens: 400,
          output_tokens: 100,
          cached_tokens: 0,
          cache_write_tokens: 0,
          duration_ms: 800,
        },
      },
      {
        id: eventId("turn.completed", "ses_u3", "turn_3"),
        type: "turn.completed",
        version: 1,
        time: "2026-12-12T08:30:00.000Z",
        org: ownerA.orgId,
        person: ownerA.personId,
        session: "ses_u3",
        turn: "turn_3",
        data: {
          body: "cloud",
          model: "anthropic/claude-sonnet",
          input_tokens: 2000,
          output_tokens: 300,
          cached_tokens: 1000,
          cache_write_tokens: 100,
          duration_ms: 1800,
        },
      },
      // Org B turn: must NEVER appear in Org A's usage!
      {
        id: eventId("turn.completed", "ses_b1", "turn_1"),
        type: "turn.completed",
        version: 1,
        time: "2026-12-10T11:00:00.000Z",
        org: ownerB.orgId,
        person: ownerB.personId,
        session: "ses_b1",
        turn: "turn_1",
        data: {
          body: "cloud",
          model: "anthropic/claude-sonnet",
          input_tokens: 99_999,
          output_tokens: 99_999,
          cached_tokens: 0,
          cache_write_tokens: 0,
          duration_ms: 500,
        },
      },
    ];
    for (const ev of turns) assert.equal(await handle("usage", eventsDb, ev), "written");

    // Member is forbidden (403).
    assert.equal((await call<UsageAnswer>(memberA.cookie, "usage")).status, 403);

    // Owner & admin both see Org A usage only.
    for (const actor of [ownerA, adminA]) {
      const res = await call<UsageAnswer>(actor.cookie, "usage", "?from=2026-12-01&to=2026-12-20");
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.totals, {
        turns: 3,
        inputTokens: 3400,
        outputTokens: 600,
        cachedTokens: 1500,
        cacheWriteTokens: 150,
      });
      assert.deepEqual(res.body.byPerson, [
        {
          personId: ownerA.personId,
          displayName: "Ada",
          turns: 2,
          inputTokens: 3000,
          outputTokens: 500,
          cachedTokens: 1500,
          cacheWriteTokens: 150,
        },
        {
          personId: memberA.personId,
          displayName: "Alan",
          turns: 1,
          inputTokens: 400,
          outputTokens: 100,
          cachedTokens: 0,
          cacheWriteTokens: 0,
        },
      ]);
      assert.deepEqual(res.body.byModel, [
        {
          model: "anthropic/claude-sonnet",
          turns: 2,
          inputTokens: 3000,
          outputTokens: 500,
          cachedTokens: 1500,
          cacheWriteTokens: 150,
        },
        {
          model: "openai/gpt-5",
          turns: 1,
          inputTokens: 400,
          outputTokens: 100,
          cachedTokens: 0,
          cacheWriteTokens: 0,
        },
      ]);
      assert.deepEqual(res.body.byDay, [
        {
          day: "2026-12-10",
          turns: 2,
          inputTokens: 1400,
          outputTokens: 300,
          cachedTokens: 500,
          cacheWriteTokens: 50,
        },
        {
          day: "2026-12-12",
          turns: 1,
          inputTokens: 2000,
          outputTokens: 300,
          cachedTokens: 1000,
          cacheWriteTokens: 100,
        },
      ]);
    }

    // Org B owner sees ONLY Org B usage.
    const resB = await call<UsageAnswer>(ownerB.cookie, "usage", "?from=2026-12-01&to=2026-12-20");
    assert.equal(resB.body.totals?.turns, 1);
    assert.equal(resB.body.totals?.inputTokens, 99_999);

    // Date range validation: > 90 days, reversed, invalid calendar date.
    for (const bad of [
      "?from=2026-01-01&to=2026-06-01",
      "?from=2026-12-20&to=2026-12-10",
      "?from=2026-02-31&to=2026-03-01",
      "?from=2026-02-30T10:00:00Z&to=2026-03-01T10:00:00Z",
      "?from=not-a-date",
      "?to=not-a-date",
    ]) {
      const refused = await call<UsageAnswer>(ownerA.cookie, "usage", bad);
      assert.deepEqual([refused.status, refused.body.code], [400, "invalid_range"], bad);
    }
  });

  test("GET /eve/v1/hub/org/audit: keyset pagination with microsecond precision, filters, RBAC, and org isolation", async () => {
    const wOrgA = standIn.addOrg("Audit A");
    const wOrgB = standIn.addOrg("Audit B");
    const ownerA = await createCaller("audit-owner-a@example.com", wOrgA.id);
    const adminA = await createCaller("audit-admin-a@example.com", wOrgA.id);
    const memberA = await createCaller("audit-member-a@example.com", wOrgA.id);
    const ownerB = await createCaller("audit-owner-b@example.com", wOrgB.id);
    await db.superuser(`update person set role = 'admin' where id = '${adminA.personId}'`);

    const auditEvents: HubEvent[] = [
      {
        id: eventId("org.changed", ownerA.orgId, "1"),
        version: 1,
        time: "2026-12-15T10:00:00.000Z",
        org: ownerA.orgId,
        person: ownerA.personId,
        type: "org.changed",
        data: { fields: ["name"] },
      },
      {
        id: eventId("member.role_changed", memberA.personId, "1"),
        version: 1,
        time: "2026-12-15T10:00:01.000Z",
        org: ownerA.orgId,
        person: ownerA.personId,
        type: "member.role_changed",
        data: { target: memberA.personId, from: "member", to: "admin" },
      },
      {
        id: eventId("profile.changed", memberA.personId, "1"),
        version: 1,
        time: "2026-12-15T10:00:02.000Z",
        org: ownerA.orgId,
        person: memberA.personId,
        type: "profile.changed",
        data: { fields: ["title"] },
      },
      {
        id: eventId("org.changed", ownerA.orgId, "2"),
        version: 1,
        time: "2026-12-15T10:00:03.000Z",
        org: ownerA.orgId,
        person: adminA.personId,
        type: "org.changed",
        data: { fields: ["name"] },
      },
      {
        id: eventId("member.removed", memberA.personId, "2"),
        version: 1,
        time: "2026-12-15T10:00:04.000Z",
        org: ownerA.orgId,
        person: ownerA.personId,
        type: "member.removed",
        data: { target: memberA.personId },
      },
      // Org B event: must never leak to Org A.
      {
        id: eventId("org.changed", ownerB.orgId, "1"),
        version: 1,
        time: "2026-12-15T10:00:05.000Z",
        org: ownerB.orgId,
        person: ownerB.personId,
        type: "org.changed",
        data: { fields: ["name"] },
      },
    ];
    for (const ev of auditEvents) assert.equal(await handle("audit", eventsDb, ev), "written");

    // Set two events to differ only in microseconds to prove lossless keyset pagination!
    await db.superuser(
      `update audit_log set occurred_at = '2026-12-15T10:00:03.123456Z' where event_id = '${auditEvents[3]?.id}'`,
    );
    await db.superuser(
      `update audit_log set occurred_at = '2026-12-15T10:00:03.123100Z' where event_id = '${auditEvents[2]?.id}'`,
    );

    // Member gets 403 forbidden.
    assert.equal((await call<AuditAnswer>(memberA.cookie, "audit")).status, 403);

    // Keyset pagination with limit=2 traverses all 5 Org A events in exact descending order with zero skips/dups!
    const collected: AuditEventRow[] = [];
    let cursor: string | null = null;
    for (let pageNum = 0; pageNum < 10; pageNum++) {
      const q: string = cursor ? `?limit=2&before=${encodeURIComponent(cursor)}` : "?limit=2";
      const page = await call<AuditAnswer>(adminA.cookie, "audit", q);
      assert.equal(page.status, 200);
      collected.push(...(page.body.events ?? []));
      cursor = page.body.nextCursor ?? null;
      if (!cursor) break;
    }
    assert.equal(cursor, null);
    // Other routes take eve's name of a session, and nobody reads it here.
    assert.ok(collected.every((event) => !("sessionId" in event)));
    assert.deepEqual(
      collected.map((e) => e.id),
      [
        auditEvents[4]?.id,
        auditEvents[3]?.id,
        auditEvents[2]?.id,
        auditEvents[1]?.id,
        auditEvents[0]?.id,
      ],
    );

    // Filter by type.
    const byType = await call<AuditAnswer>(ownerA.cookie, "audit", "?type=org.changed");
    assert.equal(byType.status, 200);
    assert.deepEqual(
      byType.body.events?.map((e) => e.id),
      [auditEvents[3]?.id, auditEvents[0]?.id],
    );

    // Filter by personId.
    const byPerson = await call<AuditAnswer>(
      ownerA.cookie,
      "audit",
      `?personId=${memberA.personId}`,
    );
    assert.deepEqual(
      byPerson.body.events?.map((e) => e.id),
      [auditEvents[2]?.id],
    );

    // Org B sees ONLY Org B's audit event.
    const orgBAudit = await call<AuditAnswer>(ownerB.cookie, "audit");
    assert.deepEqual(
      orgBAudit.body.events?.map((e) => e.id),
      [auditEvents[5]?.id],
    );

    // Bad query parameters and cursors refused with 400 (including impossible calendar dates like Feb 30).
    const feb30Cursor = Buffer.from(
      `2026-02-30T10:00:00.000000Z|${auditEvents[0]?.id}`,
      "utf8",
    ).toString("base64url");
    const badHourCursor = Buffer.from(
      `2026-02-20T25:00:00.000000Z|${auditEvents[0]?.id}`,
      "utf8",
    ).toString("base64url");
    for (const [q, code] of [
      ["?type=unknown.event", "invalid_query"],
      ["?personId=not-a-uuid", "invalid_query"],
      ["?limit=0", "invalid_query"],
      ["?limit=101", "invalid_query"],
      ["?limit=abc", "invalid_query"],
      ["?before=!!!bad!!!", "invalid_cursor"],
      ["?before=bm90LWEtY3Vyc29y", "invalid_cursor"],
      [`?before=${feb30Cursor}`, "invalid_cursor"],
      [`?before=${badHourCursor}`, "invalid_cursor"],
    ] as const) {
      const bad = await call<AuditAnswer>(ownerA.cookie, "audit", q);
      assert.deepEqual([bad.status, bad.body.code], [400, code], q);
    }
  });
});
