import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import { SESSION_COOKIE, sessions, type WorkosSettings } from "#lib/auth.ts";
import { completeConnect, startConnect } from "#lib/connections.ts";
import { type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { inviteLimiter, teamHandlers } from "#lib/team-routes.ts";
import { vmClient } from "#lib/vm.ts";
import { noteWork } from "#lib/working.ts";
import { API_KEY as COMPOSIO_KEY, startComposioStandIn } from "./composio-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { startVmStandIn } from "./vm-stand-in.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";

type MemberOut = {
  id: string;
  displayName: string;
  title: string;
  email: string | null;
  role: string;
  timeZone: string;
  awayUntil: string;
  agent?: { id: string; name: string; look: number | null; state: string };
  status: string;
  joinedAt: string;
  removedAt: string | null;
};

type InvitationOut = {
  id: string;
  email: string;
  role: string;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
};

type Answer = {
  ok?: boolean;
  failed?: string[];
  emailed?: boolean;
  code?: string;
  personId?: string;
  invitationId?: string;
  members?: MemberOut[];
  emailsUnavailable?: boolean;
  member?: { id: string; role: string; status?: string };
  invitations?: InvitationOut[];
  invitation?: InvitationOut;
  organization?: {
    id: string;
    name: string;
    activeMembers?: number;
    removedMembers?: number;
    pendingInvitations?: number;
  };
  owner?: string;
  selfRole?: string;
};

type Team = ReturnType<typeof teamHandlers>;

function handlerFor(team: Team, method: string, pathWithQuery: string) {
  const [path] = pathWithQuery.split("?") as [string];
  const routes: [string, RegExp, keyof Team][] = [
    ["GET", /^team\/members$/, "members"],
    ["PATCH", /^team\/members\/([^/]+)$/, "changeMemberRole"],
    ["DELETE", /^team\/members\/([^/]+)$/, "removeMember"],
    ["POST", /^team\/members\/([^/]+)\/erase$/, "eraseMember"],
    ["POST", /^team\/members\/([^/]+)\/reactivate$/, "reactivateMember"],
    ["GET", /^team\/invitations$/, "invitations"],
    ["POST", /^team\/invitations$/, "createInvitation"],
    ["POST", /^team\/invitations\/([^/]+)\/resend$/, "resendInvitation"],
    ["DELETE", /^team\/invitations\/([^/]+)$/, "revokeInvitation"],
    ["GET", /^org$/, "org"],
    ["PATCH", /^org$/, "updateOrg"],
    ["POST", /^org\/transfer-ownership$/, "transferOwnership"],
  ];
  for (const [m, re, name] of routes) {
    if (m !== method) continue;
    const match = re.exec(path);
    if (!match) continue;
    const params: Record<string, string> = match[1] ? { id: decodeURIComponent(match[1]) } : {};
    return { handler: team[name], params };
  }
  assert.fail(`no route for ${method} ${pathWithQuery}`);
}

describe("team directory, invitations, member lifecycle, and org settings", needsDatabase, () => {
  let db: HubDatabase;
  let standIn: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let settings: WorkosSettings;
  let team: Team;
  let dir: string;

  before(async () => {
    db = await freshHubDatabase();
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
    dir = mkdtempSync(join(tmpdir(), "hub-team-routes-"));
    process.chdir(dir);
  });
  after(async () => {
    await standIn?.close();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    standIn.failPaths.clear();
    standIn.hooks.beforeRoute = undefined;
    standIn.hooks.afterRoute = undefined;
    rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 });
  });

  const SIGN_IN_EVENTS = new Set(["org.created", "person.created", "agent.created"]);
  function published(): HubEvent[] {
    try {
      const lines = readFileSync(LOCAL_LOG, "utf8").trim().split("\n");
      rmSync(LOCAL_LOG);
      return lines
        .filter(Boolean)
        .map((line) => JSON.parse(line) as HubEvent)
        .filter(({ type }) => !SIGN_IN_EVENTS.has(type));
    } catch {
      return [];
    }
  }

  async function rawRequest(
    cookie: string,
    method: string,
    path: string,
    body?: object,
    origin: string | null = WEB,
  ) {
    const headers: Record<string, string> = { cookie };
    if (origin) headers.origin = origin;
    const { handler, params } = handlerFor(team, method, path);
    const background: Promise<unknown>[] = [];
    const response = await handler(
      new Request(`http://127.0.0.1:3000/eve/v1/hub/${path}`, {
        method,
        headers,
        body: body && method !== "GET" ? JSON.stringify(body) : undefined,
      }),
      { params, waitUntil: (task) => background.push(task) },
    );
    await Promise.all(background);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: (await response.json()) as Answer };
  }

  const superuser = <Row extends Record<string, unknown>>(sql: string) => db.superuser<Row>(sql);

  /** Creates a real WorkOS user + org membership and signs them in to our hub DB. */
  async function createCaller(email: string, workosOrgId: string) {
    const { userId, membershipId } = standIn.joinOrg(email, workosOrgId);
    const sess = standIn.addSession(userId, workosOrgId);
    const cookies = sessions(settings).cookies;
    const at = await standIn.sign({ sub: userId, org_id: workosOrgId, sid: sess.id });
    const cookie = `${SESSION_COOKIE}=${await cookies.seal("session", { at, rt: "rt_x", em: email })}`;
    const caller = {
      email,
      userId,
      workosOrgId,
      membershipId,
      sessionId: sess.id,
      cookie,
      personId: "",
      orgId: "",
      call: (method: string, path: string, body?: object, origin?: string | null) =>
        rawRequest(cookie, method, path, body, origin),
    };
    // First call triggers personFor (first user in org becomes owner, subsequent become member).
    const initial = await caller.call("GET", "team/members");
    assert.equal(initial.status, 200);
    const [row] = await superuser<{ person_id: string; org_id: string }>(
      `select person_id, org_id from identity where issuer = 'workos:${workosOrgId}' and subject = '${userId}'`,
    );
    caller.personId = row?.person_id ?? "";
    caller.orgId = row?.org_id ?? "";
    return caller;
  }

  test("GET team/members: active directory with WorkOS emails, status RBAC, and graceful degradation when WorkOS is down", async () => {
    const wOrg = standIn.addOrg("Directory Co");
    const owner = await createCaller("dir-owner@example.com", wOrg.id);
    const admin = await createCaller("dir-admin@example.com", wOrg.id);
    const member = await createCaller("dir-member@example.com", wOrg.id);
    await owner.call("PATCH", `team/members/${admin.personId}`, { role: "admin" });
    await superuser(
      `update person set display_name = 'Ada', title = 'CEO' where id = '${owner.personId}'`,
    );

    const asMember = await member.call("GET", "team/members");
    assert.equal(asMember.status, 200);
    assert.equal(asMember.body.emailsUnavailable, false);
    assert.equal(asMember.body.members?.length, 3);
    const ada = asMember.body.members?.find((m) => m.id === owner.personId);
    assert.equal(ada?.displayName, "Ada");
    assert.equal(ada?.title, "CEO");
    // Away for their teammates as long as that day has not begun where they are.
    const away = async (until: string) => {
      await superuser(`update person set away_until = ${until} where id = '${owner.personId}'`);
      const { members } = (await member.call("GET", "team/members")).body;
      return members?.find((m) => m.id === owner.personId)?.awayUntil;
    };
    assert.match((await away("current_date + 2")) ?? "", /^\d{4}-\d\d-\d\d$/);
    assert.equal(await away("current_date - 1"), "");
    assert.equal(await away("null"), "");
    assert.equal(ada?.email, "dir-owner@example.com");
    assert.equal(ada?.role, "owner");
    assert.equal(ada?.status, "active");

    // Member cannot list removed or all members; invalid status -> 400.
    assert.equal((await member.call("GET", "team/members?status=removed")).status, 403);
    assert.equal((await member.call("GET", "team/members?status=all")).status, 403);
    assert.equal((await owner.call("GET", "team/members?status=bogus")).status, 400);

    // Admin can list removed/all.
    assert.equal((await admin.call("GET", "team/members?status=removed")).status, 200);
    assert.equal((await admin.call("GET", "team/members?status=all")).status, 200);

    // WorkOS unreachable -> degrades gracefully with emailsUnavailable: true and email: null!
    standIn.failPaths.add("/user_management/organization_memberships");
    const degraded = await owner.call("GET", "team/members");
    assert.equal(degraded.status, 200);
    assert.equal(degraded.body.emailsUnavailable, true);
    assert.equal(degraded.body.members?.length, 3);
    for (const m of degraded.body.members ?? []) assert.equal(m.email, null);
  });

  test("GET team/members: each active member carries their main agent and live state, isolated per org, omitted when removed", async () => {
    const wOrgA = standIn.addOrg("Agents Dir A");
    const wOrgB = standIn.addOrg("Agents Dir B");
    const owner = await createCaller("ag-owner@example.com", wOrgA.id);
    const mate = await createCaller("ag-mate@example.com", wOrgA.id);
    const removedMate = await createCaller("ag-gone@example.com", wOrgA.id);
    const outsider = await createCaller("ag-other@example.com", wOrgB.id);

    await superuser(
      `update agent set name = 'Scout', look = 3, instructions = 'Private!', permission = 'do_anything', job = 'Secret'
        where person_id = '${mate.personId}' and kind = 'main'`,
    );
    await superuser(
      `insert into agent (org_id, person_id, kind, name)
       values ('${mate.orgId}', '${mate.personId}', 'specialist', 'HiddenSpec')`,
    );
    await owner.call("DELETE", `team/members/${removedMate.personId}`);

    await noteWork(
      { orgId: mate.orgId, personId: mate.personId, role: "member" },
      "ses_team_route",
      null,
      { works: true },
      new Date(),
    );
    try {
      const res = await mate.call("GET", "team/members");
      assert.equal(res.status, 200);
      const list = res.body.members ?? [];
      assert.deepEqual(list.map((m) => m.id).sort(), [owner.personId, mate.personId].sort());
      // Outsider from Org B and removedMate are absent.
      assert.equal(
        list.find((m) => m.id === outsider.personId),
        undefined,
      );
      assert.equal(
        list.find((m) => m.id === removedMate.personId),
        undefined,
      );

      const ownerEntry = list.find((m) => m.id === owner.personId);
      const mateEntry = list.find((m) => m.id === mate.personId);
      assert.ok(ownerEntry?.agent);
      assert.deepEqual(Object.keys(ownerEntry.agent).sort(), ["id", "look", "name", "state"]);
      assert.equal(ownerEntry.agent.name, "Atlas");
      assert.equal(ownerEntry.agent.look, null);
      assert.equal(ownerEntry.agent.state, "ready");

      assert.ok(mateEntry?.agent);
      assert.deepEqual(Object.keys(mateEntry.agent).sort(), ["id", "look", "name", "state"]);
      assert.equal(mateEntry.agent.name, "Scout");
      assert.equal(mateEntry.agent.look, 3);
      assert.equal(mateEntry.agent.state, "working");

      // Admin/owner viewing removed/all: removed member has no agent field.
      const removedRes = await owner.call("GET", "team/members?status=removed");
      assert.equal(removedRes.status, 200);
      const goneEntry = removedRes.body.members?.find((m) => m.id === removedMate.personId);
      assert.ok(goneEntry);
      assert.equal(goneEntry.agent, undefined);

      const allRes = await owner.call("GET", "team/members?status=all");
      assert.equal(allRes.status, 200);
      assert.equal(
        allRes.body.members?.find((m) => m.id === removedMate.personId)?.agent,
        undefined,
      );
      assert.equal(
        allRes.body.members?.find((m) => m.id === mate.personId)?.agent?.state,
        "working",
      );

      // Reading with ?emails=false never touches WorkOS (even when WorkOS is down) and still returns live agent states.
      standIn.failPaths.add("/user_management/organization_memberships");
      try {
        const noEmails = await mate.call("GET", "team/members?emails=false");
        assert.equal(noEmails.status, 200);
        assert.equal(noEmails.body.emailsUnavailable, false);
        assert.equal(noEmails.body.members?.length, 2);
        for (const m of noEmails.body.members ?? []) assert.equal(m.email, null);
        assert.equal(
          noEmails.body.members?.find((m) => m.id === mate.personId)?.agent?.state,
          "working",
        );
        assert.equal((await mate.call("GET", "team/members?emails=bogus")).status, 400);
      } finally {
        standIn.failPaths.delete("/user_management/organization_memberships");
      }
    } finally {
      await noteWork(
        { orgId: mate.orgId, personId: mate.personId, role: "member" },
        "ses_team_route",
        null,
        { works: false },
        new Date(),
      );
    }
  });

  test("PATCH team/members/:id: owner changes roles, publishes event, and prevents demoting last owner even under concurrency", async () => {
    const wOrg = standIn.addOrg("Roles Co");
    const owner1 = await createCaller("roles-o1@example.com", wOrg.id);
    const owner2 = await createCaller("roles-o2@example.com", wOrg.id);
    const member = await createCaller("roles-m@example.com", wOrg.id);
    published();

    // Non-owner cannot change roles.
    assert.equal(
      (await member.call("PATCH", `team/members/${owner2.personId}`, { role: "admin" })).status,
      403,
    );

    // Promote owner2 to admin, then promote to owner.
    const toAdmin = await owner1.call("PATCH", `team/members/${owner2.personId}`, {
      role: "admin",
    });
    assert.equal(toAdmin.status, 200);
    assert.deepEqual(toAdmin.body, { ok: true, member: { id: owner2.personId, role: "admin" } });

    // Admin still cannot change roles.
    assert.equal(
      (await owner2.call("PATCH", `team/members/${member.personId}`, { role: "admin" })).status,
      403,
    );

    // Last owner cannot demote themselves -> 409 last_owner.
    const lastOwner = await owner1.call("PATCH", `team/members/${owner1.personId}`, {
      role: "admin",
    });
    assert.deepEqual([lastOwner.status, lastOwner.body.code], [409, "last_owner"]);

    // No-op publishes nothing.
    published();
    const noop = await owner1.call("PATCH", `team/members/${owner2.personId}`, { role: "admin" });
    assert.equal(noop.status, 200);
    assert.deepEqual(published(), []);

    // Promote owner2 to owner, then RACE both owners trying to demote each other concurrently!
    assert.equal(
      (await owner1.call("PATCH", `team/members/${owner2.personId}`, { role: "owner" })).status,
      200,
    );
    const [r1, r2] = await Promise.all([
      owner1.call("PATCH", `team/members/${owner2.personId}`, { role: "admin" }),
      owner2.call("PATCH", `team/members/${owner1.personId}`, { role: "admin" }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    // Exactly one wins (200) and the second hits either 409 last_owner or 403 forbidden (demoted mid-flight)!
    assert.equal(statuses[0], 200);
    assert.ok(
      statuses[1] === 409 || statuses[1] === 403,
      `unexpected second status ${statuses[1]}`,
    );
    // Invariant: at least one active owner ALWAYS remains!
    const ownersLeft = await superuser<{ id: string }>(
      `select id from person where org_id = '${owner1.orgId}' and role = 'owner' and removed_at is null`,
    );
    assert.equal(ownersLeft.length, 1);

    const events = published();
    const roleChanges = events.filter((e) => e.type === "member.role_changed");
    assert.ok(roleChanges.length >= 2);
  });

  test("DELETE team/members/:id + POST reactivate: atomic pause/disable, scoped WorkOS session revocation, fail-closed reactivation", async () => {
    const wOrgA = standIn.addOrg("Lifecycle A");
    const wOrgB = standIn.addOrg("Lifecycle B");
    const owner = await createCaller("life-owner@example.com", wOrgA.id);
    const admin = await createCaller("life-admin@example.com", wOrgA.id);
    const target = await createCaller("life-target@example.com", wOrgA.id);
    // Give target a second organization membership & active session in Org B!
    const targetInB = await createCaller("life-target@example.com", wOrgB.id);
    await owner.call("PATCH", `team/members/${admin.personId}`, { role: "admin" });

    // Add a specialist agent and an enabled schedule for target in Org A.
    await superuser(
      `insert into agent (org_id, person_id, kind, name) values ('${target.orgId}', '${target.personId}', 'specialist', 'Helper')`,
    );
    await superuser(
      `insert into schedule (org_id, person_id, collection, namespace, name, expression, time_zone, enabled, payload, creator, clock_name)
       values ('${target.orgId}', '${target.personId}', 'brief', 'brief', 'daily', '0 9 * * *', 'UTC', true, '{}', '{}', 'clock-life-${target.personId}')`,
    );
    published();

    // Self-removal -> 409 cannot_remove_self.
    const selfDel = await owner.call("DELETE", `team/members/${owner.personId}`);
    assert.deepEqual([selfDel.status, selfDel.body.code], [409, "cannot_remove_self"]);

    // Admin cannot remove owner or another admin; member cannot remove anyone.
    assert.equal((await admin.call("DELETE", `team/members/${owner.personId}`)).status, 403);
    assert.equal((await target.call("DELETE", `team/members/${admin.personId}`)).status, 403);

    // Admin removes member target.
    const removed = await admin.call("DELETE", `team/members/${target.personId}`);
    assert.deepEqual([removed.status, removed.body], [200, { ok: true, failed: [] }]);

    // DB checks: person removed, ALL agents paused, ALL schedules disabled.
    const [pRow] = await superuser<{ removed_at: Date | null }>(
      `select removed_at from person where id = '${target.personId}'`,
    );
    assert.ok(pRow?.removed_at);
    const agentsAfterRemove = await superuser<{ kind: string; paused: boolean }>(
      `select kind, paused_at is not null as paused from agent where person_id = '${target.personId}' order by kind`,
    );
    assert.deepEqual(agentsAfterRemove, [
      { kind: "main", paused: true },
      { kind: "specialist", paused: true },
    ]);
    const [schedAfterRemove] = await superuser<{ enabled: boolean }>(
      `select enabled from schedule where person_id = '${target.personId}'`,
    );
    assert.equal(schedAfterRemove?.enabled, false);

    // WorkOS checks: Org A membership deactivated, Org A session revoked, Org B session STILL ACTIVE!
    assert.equal(standIn.memberships.get(target.membershipId)?.status, "inactive");
    assert.equal(standIn.sessions.get(target.sessionId)?.status, "revoked");
    assert.equal(standIn.memberships.get(targetInB.membershipId)?.status, "active");
    assert.equal(standIn.sessions.get(targetInB.sessionId)?.status, "active");

    // Target's hub session is immediately refused with 403 person_removed.
    assert.equal((await target.call("GET", "team/members")).status, 403);

    // One event, which names the admin: what followed for the removed person was not their doing.
    assert.deepEqual(
      published().map(({ type, person, data }) => ({ type, person, data })),
      [{ type: "member.removed", person: admin.personId, data: { target: target.personId } }],
    );

    // Removed list shows target for admin/owner.
    const removedList = await owner.call("GET", "team/members?status=removed");
    assert.deepEqual(
      removedList.body.members?.map((m) => [m.id, m.status]),
      [[target.personId, "removed"]],
    );

    // Reactivate role checks: admin cannot reactivate as admin; owner cannot reactivate as owner.
    assert.equal(
      (await admin.call("POST", `team/members/${target.personId}/reactivate`, { role: "admin" }))
        .status,
      403,
    );
    assert.equal(
      (await owner.call("POST", `team/members/${target.personId}/reactivate`, { role: "owner" }))
        .status,
      400,
    );

    // Fail-closed reactivation: if WorkOS is unreachable, DB MUST stay removed!
    standIn.failPaths.add("/user_management/organization_memberships");
    const failedReactivate = await owner.call(
      "POST",
      `team/members/${target.personId}/reactivate`,
      { role: "admin" },
    );
    assert.equal(failedReactivate.status, 503);
    const [stillRemoved] = await superuser<{ removed_at: Date | null }>(
      `select removed_at from person where id = '${target.personId}'`,
    );
    assert.ok(stillRemoved?.removed_at, "fail-closed: DB untouched when WorkOS fails");
    standIn.failPaths.clear();

    // Owner reactivates target as admin: WorkOS reactivated, DB cleared, both agents on again as they were, schedules stay disabled!
    const reactivated = await owner.call("POST", `team/members/${target.personId}/reactivate`, {
      role: "admin",
    });
    assert.equal(reactivated.status, 200);
    assert.deepEqual(reactivated.body, {
      ok: true,
      member: { id: target.personId, role: "admin", status: "active" },
    });
    assert.equal(standIn.memberships.get(target.membershipId)?.status, "active");

    const agentsAfterReactivate = await superuser<{ kind: string; paused: boolean }>(
      `select kind, paused_at is not null as paused from agent where person_id = '${target.personId}' order by kind`,
    );
    assert.deepEqual(agentsAfterReactivate, [
      { kind: "main", paused: false },
      { kind: "specialist", paused: false },
    ]);
    const [schedAfterReactivate] = await superuser<{ enabled: boolean }>(
      `select enabled from schedule where person_id = '${target.personId}'`,
    );
    assert.equal(schedAfterReactivate?.enabled, false, "schedules stay disabled on reactivation");

    assert.deepEqual(
      published().map(({ type, person, data }) => ({ type, person, data })),
      [
        {
          type: "member.reactivated",
          person: owner.personId,
          data: { target: target.personId, role: "admin" },
        },
      ],
    );

    // Reactivating an already-active member -> 409 member_already_active.
    const dup = await owner.call("POST", `team/members/${target.personId}/reactivate`, {});
    assert.deepEqual([dup.status, dup.body.code], [409, "member_already_active"]);
  });

  test("DELETE team/members/:id disconnects live & pending app connections, revokes Composio accounts, and tolerates Composio outages or unconfigured env", async () => {
    const composioStandIn = await startComposioStandIn();
    const prevComposioKey = process.env.COMPOSIO_API_KEY;
    const prevComposioUrl = process.env.COMPOSIO_API_URL;
    try {
      const wOrg = standIn.addOrg("Apps Disconnect Co");
      const owner = await createCaller("apps-owner@example.com", wOrg.id);
      const target = await createCaller("apps-target@example.com", wOrg.id);
      const targetDown = await createCaller("apps-down@example.com", wOrg.id);
      const targetUnconfigured = await createCaller("apps-unconf@example.com", wOrg.id);

      const connectLive = async (
        who: { orgId: string; personId: string },
        app: "gmail" | "linear",
      ) => {
        const person = { orgId: who.orgId, personId: who.personId, role: "member" as const };
        const { url } = await startConnect(person, app, composioStandIn.settings, WEB);
        const sessionUri = composioStandIn.finish(url);
        await completeConnect(person, sessionUri, composioStandIn.settings);
      };
      const connectPending = async (who: { orgId: string; personId: string }, app: "slack") => {
        const person = { orgId: who.orgId, personId: who.personId, role: "member" as const };
        await startConnect(person, app, composioStandIn.settings, WEB);
      };

      // Owner keeps their own live connection (must stay untouched when teammates are removed).
      await connectLive(owner, "gmail");

      // Scenario 1: Composio configured & healthy (via composioFromEnv).
      process.env.COMPOSIO_API_KEY = COMPOSIO_KEY;
      process.env.COMPOSIO_API_URL = composioStandIn.url;

      await connectLive(target, "gmail");
      await connectLive(target, "linear");
      await connectPending(target, "slack");
      // Also seed an already-disconnected row to verify it is NOT re-emitted or re-deleted.
      await superuser(
        `insert into connection (org_id, person_id, app, account_id, session_id, mcp_url, connected_at, removed_at)
         values ('${target.orgId}', '${target.personId}', 'notion', 'ca_already_gone', 'trs_old', '${composioStandIn.url}/tool_router/v3/trs_old/mcp', now(), now())`,
      );

      const targetRowsBefore = await superuser<{
        id: string;
        app: string;
        account_id: string;
        connected_at: Date | null;
        removed_at: Date | null;
      }>(
        `select id, app, account_id, connected_at, removed_at from connection
          where person_id = '${target.personId}' order by app`,
      );
      const activeBefore = targetRowsBefore.filter((r) => r.removed_at === null);
      assert.equal(activeBefore.length, 3);
      const liveBefore = activeBefore.filter((r) => r.connected_at !== null);
      assert.deepEqual(
        liveBefore.map((r) => r.app),
        ["gmail", "linear"],
      );
      const [ownerRow] = await superuser<{ id: string; account_id: string }>(
        `select id, account_id from connection where person_id = '${owner.personId}'`,
      );
      assert.ok(ownerRow);

      composioStandIn.calls.length = 0;
      published();

      const res1 = await owner.call("DELETE", `team/members/${target.personId}`);
      assert.deepEqual([res1.status, res1.body], [200, { ok: true, failed: [] }]);

      // All of target's live & pending rows are now marked removed_at is not null.
      const targetStillOpen = await superuser<{ id: string }>(
        `select id from connection where person_id = '${target.personId}' and removed_at is null`,
      );
      assert.deepEqual(targetStillOpen, []);

      // Owner's live connection row & Composio account remain untouched.
      const [ownerAfter] = await superuser<{ removed_at: Date | null }>(
        `select removed_at from connection where id = '${ownerRow.id}'`,
      );
      assert.equal(ownerAfter?.removed_at, null);
      assert.ok(composioStandIn.accounts.has(ownerRow.account_id));

      // Composio received DELETE /api/v3/connected_accounts/:id for all 3 removed accounts, and not for the already-removed or owner's account.
      const deletedPaths = composioStandIn.calls
        .filter((c) => c.method === "DELETE")
        .map((c) => c.path)
        .sort();
      assert.deepEqual(
        deletedPaths,
        activeBefore.map((r) => `/api/v3/connected_accounts/${r.account_id}`).sort(),
      );
      for (const row of activeBefore) {
        assert.equal(composioStandIn.accounts.has(row.account_id), false);
      }

      // Removing someone is the admin's one event; the apps it disconnected are part of it.
      assert.deepEqual(
        published().map(({ type, person }) => [type, person]),
        [["member.removed", owner.personId]],
      );

      // Scenario 2: Composio unreachable (503) — member removal still succeeds and says what it could not erase, DB updated, only sanitized error logged.
      await connectLive(targetDown, "gmail");
      await connectPending(targetDown, "slack");
      const downRows = await superuser<{ account_id: string }>(
        `select account_id from connection
          where person_id = '${targetDown.personId}' and removed_at is null`,
      );
      composioStandIn.state.down = true;
      composioStandIn.calls.length = 0;
      published();
      const errLog = mock.method(console, "error", () => {});
      try {
        const res2 = await owner.call("DELETE", `team/members/${targetDown.personId}`);
        assert.deepEqual([res2.status, res2.body], [200, { ok: true, failed: ["apps"] }]);
      } finally {
        composioStandIn.state.down = false;
      }
      const loggedErrors = errLog.mock.calls.map((c) => c.arguments);
      errLog.mock.restore();
      assert.deepEqual(loggedErrors, [
        ["composio: unavailable:", "HttpError 503"],
        ["composio: unavailable:", "HttpError 503"],
        [
          "composio: accounts not deleted:",
          { personId: targetDown.personId, error: "ComposioUnavailable" },
        ],
      ]);

      const downStillOpen = await superuser<{ id: string }>(
        `select id from connection where person_id = '${targetDown.personId}' and removed_at is null`,
      );
      assert.deepEqual(downStillOpen, []);

      // Tried again once Composio is back: only the accounts that the removal disconnected.
      await superuser(
        `insert into connection (org_id, person_id, app, account_id, session_id, mcp_url, connected_at, removed_at)
         values ('${targetDown.orgId}', '${targetDown.personId}', 'notion', 'ca_long_gone', 'trs_older', '${composioStandIn.url}/tool_router/v3/trs_older/mcp', now(), now() - interval '1 day')`,
      );
      composioStandIn.calls.length = 0;
      const again = await owner.call("POST", `team/members/${targetDown.personId}/erase`);
      assert.deepEqual([again.status, again.body], [200, { ok: true, failed: [] }]);
      assert.deepEqual(
        composioStandIn.calls.map((c) => `${c.method} ${c.path}`).sort(),
        downRows.map((r) => `DELETE /api/v3/connected_accounts/${r.account_id}`).sort(),
      );

      // Scenario 3: Composio unconfigured — member removal still succeeds with nothing to erase there, DB updated, zero Composio calls.
      await connectLive(targetUnconfigured, "gmail");
      await connectPending(targetUnconfigured, "slack");
      delete process.env.COMPOSIO_API_KEY;
      delete process.env.COMPOSIO_API_URL;
      composioStandIn.calls.length = 0;
      published();

      const res3 = await owner.call("DELETE", `team/members/${targetUnconfigured.personId}`);
      assert.deepEqual([res3.status, res3.body], [200, { ok: true, failed: [] }]);
      assert.deepEqual(composioStandIn.calls, []);

      const unconfStillOpen = await superuser<{ id: string }>(
        `select id from connection where person_id = '${targetUnconfigured.personId}' and removed_at is null`,
      );
      assert.deepEqual(unconfStillOpen, []);
    } finally {
      if (prevComposioKey === undefined) delete process.env.COMPOSIO_API_KEY;
      else process.env.COMPOSIO_API_KEY = prevComposioKey;
      if (prevComposioUrl === undefined) delete process.env.COMPOSIO_API_URL;
      else process.env.COMPOSIO_API_URL = prevComposioUrl;
      await composioStandIn.close();
    }
  });

  test("invitations CRUD: role rules, conflict codes, rotated ID on resend, cross-org check, and revoke", async () => {
    const wOrg = standIn.addOrg("Invites Co");
    const otherOrg = standIn.addOrg("Other Co");
    const owner = await createCaller("inv-owner@example.com", wOrg.id);
    const admin = await createCaller("inv-admin@example.com", wOrg.id);
    const member = await createCaller("inv-member@example.com", wOrg.id);
    const removedMember = await createCaller("inv-gone@example.com", wOrg.id);
    await owner.call("PATCH", `team/members/${admin.personId}`, { role: "admin" });
    await owner.call("DELETE", `team/members/${removedMember.personId}`);
    published();

    // Member is forbidden from all invitation endpoints.
    assert.equal((await member.call("GET", "team/invitations")).status, 403);
    assert.equal(
      (await member.call("POST", "team/invitations", { email: "x@example.com" })).status,
      403,
    );

    // Admin cannot invite as admin, and nobody can invite as owner.
    assert.equal(
      (await admin.call("POST", "team/invitations", { email: "x@example.com", role: "admin" }))
        .status,
      403,
    );
    assert.equal(
      (await owner.call("POST", "team/invitations", { email: "x@example.com", role: "owner" }))
        .status,
      400,
    );

    // Conflicts: already_member and member_removed (with personId for inline Reactivate button).
    const already = await owner.call("POST", "team/invitations", {
      email: "inv-member@example.com",
    });
    assert.deepEqual([already.status, already.body.code], [409, "already_member"]);
    const gone = await owner.call("POST", "team/invitations", { email: "inv-gone@example.com" });
    assert.deepEqual([gone.status, gone.body.code], [409, "member_removed"]);
    assert.equal(gone.body.personId, removedMember.personId);

    // Owner creates admin invite; admin creates member invite.
    const adminInv = await owner.call("POST", "team/invitations", {
      email: "new-admin@example.com",
      role: "admin",
    });
    assert.equal(adminInv.status, 201);
    const memberInv = await admin.call("POST", "team/invitations", {
      email: "new-member@example.com",
    });
    assert.equal(memberInv.status, 201);
    assert.equal(memberInv.body.invitation?.role, "member");

    // Duplicate pending invitation -> 409 invitation_exists (with invitationId for inline Resend).
    const dup = await admin.call("POST", "team/invitations", { email: "new-member@example.com" });
    assert.deepEqual([dup.status, dup.body.code], [409, "invitation_exists"]);
    assert.equal(dup.body.invitationId, memberInv.body.invitation?.id);

    // GET lists both pending invitations.
    const listed = await admin.call("GET", "team/invitations");
    assert.equal(listed.status, 200);
    assert.equal(listed.body.invitations?.length, 2);

    // Admin cannot resend or revoke an admin-role invitation -> 403.
    const adminInvId = adminInv.body.invitation?.id as string;
    const memberInvId = memberInv.body.invitation?.id as string;
    assert.equal((await admin.call("POST", `team/invitations/${adminInvId}/resend`)).status, 403);
    assert.equal((await admin.call("DELETE", `team/invitations/${adminInvId}`)).status, 403);

    // Resend rotates WorkOS invitation ID and updates org_invitation.workos_invitation_id!
    const [beforeResend] = await superuser<{ workos_invitation_id: string }>(
      `select workos_invitation_id from org_invitation where id = '${memberInvId}'`,
    );
    const resent = await admin.call("POST", `team/invitations/${memberInvId}/resend`);
    assert.equal(resent.status, 200);
    const [afterResend] = await superuser<{ workos_invitation_id: string }>(
      `select workos_invitation_id from org_invitation where id = '${memberInvId}'`,
    );
    assert.ok(afterResend?.workos_invitation_id);
    assert.notEqual(afterResend?.workos_invitation_id, beforeResend?.workos_invitation_id);

    // Cross-org verification: if WorkOS invitation's organizationId doesn't match, resend & revoke return 404!
    const workosRec = standIn.invitations.get(afterResend.workos_invitation_id);
    assert.ok(workosRec);
    workosRec.organizationId = otherOrg.id;
    assert.deepEqual(
      (await admin.call("POST", `team/invitations/${memberInvId}/resend`)).body.code,
      "invitation_not_found",
    );
    assert.deepEqual(
      (await admin.call("DELETE", `team/invitations/${memberInvId}`)).body.code,
      "invitation_not_found",
    );
    workosRec.organizationId = wOrg.id;

    // Revoke succeeds: WorkOS revoked, DB revoked_at/revoked_by set, disappears from GET list.
    const revoked = await admin.call("DELETE", `team/invitations/${memberInvId}`);
    assert.deepEqual([revoked.status, revoked.body], [200, { ok: true }]);
    assert.equal(workosRec.state, "revoked");
    const [dbRevoked] = await superuser<{ revoked_at: Date | null; revoked_by: string | null }>(
      `select revoked_at, revoked_by from org_invitation where id = '${memberInvId}'`,
    );
    assert.ok(dbRevoked?.revoked_at);
    assert.equal(dbRevoked?.revoked_by, admin.personId);

    const listedAfter = await owner.call("GET", "team/invitations");
    assert.deepEqual(
      listedAfter.body.invitations?.map((i) => i.id),
      [adminInvId],
    );

    const eventTypes = published().map((e) => e.type);
    assert.deepEqual(eventTypes, [
      "invitation.created",
      "invitation.created",
      "invitation.resent",
      "invitation.revoked",
    ]);
  });

  test("POST team/invitations compensates by revoking the WorkOS invitation if the admin is removed mid-request", async () => {
    const wOrg = standIn.addOrg("Compensate Co");
    const owner = await createCaller("comp-owner@example.com", wOrg.id);
    const admin = await createCaller("comp-admin@example.com", wOrg.id);
    await owner.call("PATCH", `team/members/${admin.personId}`, { role: "admin" });

    // Remove the admin right after WorkOS sendInvitation succeeds, before our DB insert runs.
    standIn.hooks.afterRoute = async ({ method, path, status }) => {
      if (method === "POST" && path === "/user_management/invitations" && status === 201) {
        standIn.hooks.afterRoute = undefined;
        await superuser(`update person set removed_at = now() where id = '${admin.personId}'`);
      }
    };

    const res = await admin.call("POST", "team/invitations", {
      email: "orphaned@example.com",
      role: "member",
    });
    assert.deepEqual([res.status, res.body.code], [403, "person_removed"]);

    // No hub row was inserted, and the WorkOS invitation was compensated (revoked, NOT pending).
    const dbRows = await superuser<{ id: string }>(
      `select id from org_invitation where org_id = '${owner.orgId}'`,
    );
    assert.equal(dbRows.length, 0);
    const workosInvites = [...standIn.invitations.values()].filter(
      (inv) => inv.organizationId === wOrg.id && inv.email === "orphaned@example.com",
    );
    assert.equal(workosInvites.length, 1);
    assert.equal(workosInvites[0]?.state, "revoked");
  });

  test("overlapping resend + revoke leaves zero pending invitations in WorkOS (CAS retry and resend compensation)", async () => {
    const wOrg = standIn.addOrg("Overlap Co");
    const owner = await createCaller("overlap-owner@example.com", wOrg.id);

    // Scenario 1: revoke reads oldId, then resend completes before revoke calls getInvitation(oldId).
    const inv1 = await owner.call("POST", "team/invitations", { email: "race1@example.com" });
    assert.equal(inv1.status, 201);
    const inv1Id = inv1.body.invitation?.id as string;
    const [row1] = await superuser<{ workos_invitation_id: string }>(
      `select workos_invitation_id from org_invitation where id = '${inv1Id}'`,
    );
    const oldId1 = row1?.workos_invitation_id as string;

    let resent1Status = 0;
    standIn.hooks.beforeRoute = async ({ method, path }) => {
      if (method === "GET" && path === `/user_management/invitations/${oldId1}`) {
        standIn.hooks.beforeRoute = undefined;
        const r = await owner.call("POST", `team/invitations/${inv1Id}/resend`);
        resent1Status = r.status;
      }
    };
    const revoke1 = await owner.call("DELETE", `team/invitations/${inv1Id}`);
    assert.equal(resent1Status, 200);
    assert.equal(revoke1.status, 200);
    const live1 = [...standIn.invitations.values()].filter(
      (inv) =>
        inv.organizationId === wOrg.id &&
        inv.email === "race1@example.com" &&
        inv.state === "pending",
    );
    assert.equal(live1.length, 0, "CAS retry revoked the rotated WorkOS invitation");

    // Scenario 2: revoke sees oldId pending, then resend rotates before revoke calls revokeInvitation(oldId).
    const inv2 = await owner.call("POST", "team/invitations", { email: "race2@example.com" });
    assert.equal(inv2.status, 201);
    const inv2Id = inv2.body.invitation?.id as string;
    const [row2] = await superuser<{ workos_invitation_id: string }>(
      `select workos_invitation_id from org_invitation where id = '${inv2Id}'`,
    );
    const oldId2 = row2?.workos_invitation_id as string;

    standIn.hooks.afterRoute = async ({ method, path, status }) => {
      if (method === "GET" && path === `/user_management/invitations/${oldId2}` && status === 200) {
        standIn.hooks.afterRoute = undefined;
        const r = await owner.call("POST", `team/invitations/${inv2Id}/resend`);
        assert.equal(r.status, 200);
      }
    };
    const revoke2 = await owner.call("DELETE", `team/invitations/${inv2Id}`);
    assert.equal(revoke2.status, 200);
    const live2 = [...standIn.invitations.values()].filter(
      (inv) =>
        inv.organizationId === wOrg.id &&
        inv.email === "race2@example.com" &&
        inv.state === "pending",
    );
    assert.equal(
      live2.length,
      0,
      "400-on-revoke + CAS retry revoked the rotated WorkOS invitation",
    );

    // Scenario 3: resend creates resent.id in WorkOS, then revoke commits in DB before resend's DB update.
    const inv3 = await owner.call("POST", "team/invitations", { email: "race3@example.com" });
    assert.equal(inv3.status, 201);
    const inv3Id = inv3.body.invitation?.id as string;
    const [row3] = await superuser<{ workos_invitation_id: string }>(
      `select workos_invitation_id from org_invitation where id = '${inv3Id}'`,
    );
    const oldId3 = row3?.workos_invitation_id as string;

    standIn.hooks.afterRoute = async ({ method, path, status }) => {
      if (
        method === "POST" &&
        path === `/user_management/invitations/${oldId3}/resend` &&
        status === 200
      ) {
        standIn.hooks.afterRoute = undefined;
        await superuser(
          `update org_invitation set revoked_at = now(), revoked_by = '${owner.personId}' where id = '${inv3Id}'`,
        );
      }
    };
    const resend3 = await owner.call("POST", `team/invitations/${inv3Id}/resend`);
    assert.deepEqual([resend3.status, resend3.body.code], [404, "invitation_not_found"]);
    const live3 = [...standIn.invitations.values()].filter(
      (inv) =>
        inv.organizationId === wOrg.id &&
        inv.email === "race3@example.com" &&
        inv.state === "pending",
    );
    assert.equal(live3.length, 0, "resend compensated by revoking the newly created WorkOS invite");
  });

  test("concurrent owner demotion, removal, and ownership transfer stress test has zero 40P01 deadlocks and keeps >= 1 owner", async () => {
    const wOrg = standIn.addOrg("Stress Co");
    const owners = [
      await createCaller("stress-o1@example.com", wOrg.id),
      await createCaller("stress-o2@example.com", wOrg.id),
      await createCaller("stress-o3@example.com", wOrg.id),
      await createCaller("stress-o4@example.com", wOrg.id),
    ];
    const member = await createCaller("stress-m@example.com", wOrg.id);
    for (const o of owners.slice(1)) {
      assert.equal(
        (await owners[0]?.call("PATCH", `team/members/${o.personId}`, { role: "owner" }))?.status,
        200,
      );
    }

    const [o1, o2, o3, o4] = owners as [
      (typeof owners)[0],
      (typeof owners)[0],
      (typeof owners)[0],
      (typeof owners)[0],
    ];
    const requests = [
      // Concurrent cross-demotions
      o1.call("PATCH", `team/members/${o2.personId}`, { role: "admin" }),
      o2.call("PATCH", `team/members/${o1.personId}`, { role: "admin" }),
      o3.call("PATCH", `team/members/${o4.personId}`, { role: "member" }),
      o4.call("PATCH", `team/members/${o3.personId}`, { role: "admin" }),
      o1.call("PATCH", `team/members/${o3.personId}`, { role: "admin" }),
      o2.call("PATCH", `team/members/${o4.personId}`, { role: "admin" }),
      // Concurrent owner removals
      o1.call("DELETE", `team/members/${o4.personId}`),
      o2.call("DELETE", `team/members/${o3.personId}`),
      o3.call("DELETE", `team/members/${o1.personId}`),
      o4.call("DELETE", `team/members/${o2.personId}`),
      // Double-clicked & competing ownership transfers
      o1.call("POST", "org/transfer-ownership", { targetPersonId: member.personId }),
      o1.call("POST", "org/transfer-ownership", { targetPersonId: member.personId }),
      o2.call("POST", "org/transfer-ownership", { targetPersonId: member.personId }),
      o2.call("POST", "org/transfer-ownership", { targetPersonId: o1.personId }),
      o3.call("POST", "org/transfer-ownership", { targetPersonId: member.personId }),
      o4.call("POST", "org/transfer-ownership", { targetPersonId: o3.personId }),
      // Concurrent org rename racing with membership mutations
      o1.call("PATCH", "org", { name: "Stress Renamed 1" }),
      o2.call("PATCH", "org", { name: "Stress Renamed 2" }),
    ];

    const results = await Promise.all(requests);
    const allowedStatuses = new Set([200, 403, 404, 409]);
    for (const [idx, r] of results.entries()) {
      assert.ok(
        allowedStatuses.has(r.status),
        `request ${idx} returned unexpected status ${r.status} (${r.body.code})`,
      );
    }

    const activeOwners = await superuser<{ id: string }>(
      `select id from person where org_id = '${o1.orgId}' and role = 'owner' and removed_at is null`,
    );
    assert.ok(activeOwners.length >= 1, "at least one active owner must always remain");
  });

  test("org settings (GET/PATCH /org) and ownership transfer (POST /org/transfer-ownership)", async () => {
    const wOrg = standIn.addOrg("Old Org Name");
    const owner = await createCaller("org-owner@example.com", wOrg.id);
    const admin = await createCaller("org-admin@example.com", wOrg.id);
    const member = await createCaller("org-member@example.com", wOrg.id);
    await owner.call("PATCH", `team/members/${admin.personId}`, { role: "admin" });
    await superuser(`update org set name = 'Old Org Name' where id = '${owner.orgId}'`);
    published();

    // Member is forbidden on GET/PATCH /org and transfer-ownership.
    assert.equal((await member.call("GET", "org")).status, 403);
    assert.equal((await member.call("PATCH", "org", { name: "Nope" })).status, 403);
    assert.equal(
      (await member.call("POST", "org/transfer-ownership", { targetPersonId: member.personId }))
        .status,
      403,
    );

    const got = await admin.call("GET", "org");
    assert.equal(got.status, 200);
    assert.equal(got.body.organization?.name, "Old Org Name");
    assert.equal(got.body.organization?.activeMembers, 3);
    assert.equal(got.body.organization?.removedMembers, 0);

    // Invalid names rejected.
    for (const bad of [{ name: "" }, { name: "x".repeat(101) }, { name: "a\nb" }, {}]) {
      assert.equal((await admin.call("PATCH", "org", bad)).status, 400);
    }

    // Fail-closed: if WorkOS fails, DB name stays unchanged!
    standIn.failPaths.add("/organizations/");
    assert.equal((await admin.call("PATCH", "org", { name: "New Name" })).status, 503);
    assert.equal((await admin.call("GET", "org")).body.organization?.name, "Old Org Name");
    standIn.failPaths.clear();

    // Rename succeeds: updates WorkOS FIRST, then DB, publishes org.changed (never containing org name!).
    const renamed = await admin.call("PATCH", "org", { name: "  New Secret Corp  " });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.organization?.name, "New Secret Corp");
    assert.equal(standIn.orgs.get(wOrg.id)?.name, "New Secret Corp");
    // No-op rename publishes nothing.
    await admin.call("PATCH", "org", { name: "New Secret Corp" });
    const orgEvents = published();
    assert.equal(orgEvents.length, 1);
    assert.equal(orgEvents[0]?.type, "org.changed");
    assert.deepEqual(orgEvents[0]?.data, { fields: ["name"] });
    assert.ok(!JSON.stringify(orgEvents).includes("Secret Corp"));

    // Ownership transfer: admin forbidden; self -> 409; valid target transfers atomically.
    assert.equal(
      (await admin.call("POST", "org/transfer-ownership", { targetPersonId: member.personId }))
        .status,
      403,
    );
    const selfTx = await owner.call("POST", "org/transfer-ownership", {
      targetPersonId: owner.personId,
    });
    assert.deepEqual([selfTx.status, selfTx.body.code], [409, "cannot_transfer_to_self"]);

    // Co-owner transfer (demoteSelfTo: "owner"): both are owners.
    const coOwner = await owner.call("POST", "org/transfer-ownership", {
      targetPersonId: admin.personId,
      demoteSelfTo: "owner",
    });
    assert.deepEqual(
      [coOwner.status, coOwner.body],
      [200, { ok: true, owner: admin.personId, selfRole: "owner" }],
    );

    // Full transfer (default demoteSelfTo: "admin"): admin demotes self to admin, promotes member to owner.
    const fullTx = await admin.call("POST", "org/transfer-ownership", {
      targetPersonId: member.personId,
    });
    assert.deepEqual(
      [fullTx.status, fullTx.body],
      [200, { ok: true, owner: member.personId, selfRole: "admin" }],
    );
    // Now admin is no longer an owner.
    assert.equal(
      (await admin.call("PATCH", `team/members/${owner.personId}`, { role: "member" })).status,
      403,
    );
    // Member is now owner.
    const txEvents = published().filter((e) => e.type === "ownership.transferred");
    assert.equal(txEvents.length, 2);
    assert.deepEqual(txEvents[1]?.data, {
      from: admin.personId,
      to: member.personId,
      self_role: "admin",
    });
  });

  test("POST team/members/:id/erase is for whoever may remove that person, in their own team", async () => {
    const wOrg = standIn.addOrg("Erase Co");
    const owner = await createCaller("erase-owner@example.com", wOrg.id);
    const admin = await createCaller("erase-admin@example.com", wOrg.id);
    const otherAdmin = await createCaller("erase-admin2@example.com", wOrg.id);
    const member = await createCaller("erase-member@example.com", wOrg.id);
    const gone = await createCaller("erase-gone@example.com", wOrg.id);
    const stranger = await createCaller("erase-other@example.com", standIn.addOrg("Elsewhere").id);
    for (const { personId } of [admin, otherAdmin])
      await owner.call("PATCH", `team/members/${personId}`, { role: "admin" });
    for (const { personId } of [otherAdmin, gone])
      await owner.call("DELETE", `team/members/${personId}`);

    const erase = async (who: typeof owner, whom: typeof owner) => {
      const { status, body } = await who.call("POST", `team/members/${whom.personId}/erase`);
      return [status, body.code];
    };
    assert.deepEqual(await erase(member, gone), [403, "forbidden"]);
    assert.deepEqual(await erase(admin, otherAdmin), [403, "forbidden"]);
    assert.deepEqual(await erase(stranger, gone), [404, "member_not_found"]);
    assert.deepEqual(await erase(gone, gone), [403, "person_removed"]);
    assert.deepEqual(await erase(admin, gone), [200, undefined]);
    assert.deepEqual(await erase(owner, otherAdmin), [200, undefined]);
  });

  test("reactivating someone turns on the agents that were on, and leaves off the one they had off", async () => {
    const wOrg = standIn.addOrg("Agents Back Co");
    const owner = await createCaller("back-owner@example.com", wOrg.id);
    const target = await createCaller("back-target@example.com", wOrg.id);
    await superuser(`update agent set paused_at = now() where person_id = '${target.personId}'`);
    await superuser(
      `insert into agent (org_id, person_id, kind, name) values ('${target.orgId}', '${target.personId}', 'specialist', 'Helper')`,
    );
    const isOn = () =>
      superuser(
        `select kind, paused_at is null as on from agent where person_id = '${target.personId}' order by kind`,
      );
    const before = await isOn();
    assert.deepEqual(before, [
      { kind: "main", on: false },
      { kind: "specialist", on: true },
    ]);
    // Twice, as what was on is kept for each removal alone.
    for (let n = 0; n < 2; n++) {
      await owner.call("DELETE", `team/members/${target.personId}`);
      assert.deepEqual(
        (await isOn()).map((agent) => agent.on),
        [false, false],
      );
      await owner.call("POST", `team/members/${target.personId}/reactivate`, {});
      assert.deepEqual(await isOn(), before);
    }
  });

  test("an invitation whose email did not go is kept, and the answer says so", async (t) => {
    let refuse = true;
    const sentTo: string[] = [];
    const ses = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      response.setHeader("content-type", "application/json");
      if (refuse) {
        response.writeHead(400, { "x-amzn-errortype": "MessageRejected" });
        return response.end(JSON.stringify({ message: "late@example.com is not verified" }));
      }
      sentTo.push(...JSON.parse(raw).Destination.ToAddresses);
      response.end(JSON.stringify({ MessageId: "1" }));
    });
    await new Promise<void>((resolve) => ses.listen(0, "127.0.0.1", resolve));
    const settingsForEmail = {
      AWS_ENDPOINT_URL_SESV2: `http://127.0.0.1:${(ses.address() as AddressInfo).port}`,
      AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
      HUB_EMAIL_FROM: "Oryxa <signin@example.com>",
      HUB_EMAIL_SET_ARN: "arn:aws:ses:ap-south-1:000000000000:configuration-set/oryxa-hub-dev",
    };
    Object.assign(process.env, settingsForEmail);
    t.after(() => {
      ses.close();
      for (const name of Object.keys(settingsForEmail)) delete process.env[name];
    });

    const owner = await createCaller("mail-owner@example.com", standIn.addOrg("Mail Co").id);
    const log = t.mock.method(console, "error", () => {});
    const invited = await owner.call("POST", "team/invitations", { email: "late@example.com" });
    assert.deepEqual([invited.status, invited.body.emailed], [201, false]);
    const id = invited.body.invitation?.id;
    const listed = await owner.call("GET", "team/invitations");
    assert.deepEqual(
      listed.body.invitations?.map((invitation) => invitation.id),
      [id],
    );
    const again = await owner.call("POST", `team/invitations/${id}/resend`);
    assert.deepEqual([again.status, again.body.emailed], [200, false]);
    // Never whose address it was.
    assert.equal(log.mock.callCount(), 2);
    assert.doesNotMatch(JSON.stringify(log.mock.calls.map((c) => c.arguments)), /late@/);

    refuse = false;
    const third = await owner.call("POST", `team/invitations/${id}/resend`);
    assert.deepEqual([third.status, third.body.emailed], [200, true]);
    assert.deepEqual(sentTo, ["late@example.com"]);
  });

  test("an invitation that has expired is no longer counted as open", async () => {
    const owner = await createCaller("count-owner@example.com", standIn.addOrg("Count Co").id);
    const invite = async (email: string) =>
      (await owner.call("POST", "team/invitations", { email })).body.invitation?.id as string;
    const old = await invite("old@example.com");
    const resent = await invite("resent@example.com");
    await invite("new@example.com");
    await superuser(
      `update org_invitation set created_at = now() - interval '8 days', updated_at = now() - interval '8 days'
        where id in ('${old}', '${resent}')`,
    );
    const open = async () => (await owner.call("GET", "org")).body.organization?.pendingInvitations;
    assert.equal(await open(), 1);
    // Sent again, it works for another seven days.
    await owner.call("POST", `team/invitations/${resent}/resend`);
    assert.equal(await open(), 2);
  });

  test("inviteLimiter enforces 20/org/hr, 3/emailHash/hr, and 300/global/hr when SES is enabled", async () => {
    await db.superuser("delete from rate_limit");
    let clock = 1_000_000;
    const allow = inviteLimiter(settings.sessionSecret, () => clock);
    delete process.env.HUB_EMAIL_FROM;

    // 3 per email per hour.
    for (let i = 0; i < 3; i++) assert.equal(await allow("org-1", "a@example.com"), true);
    assert.equal(await allow("org-1", "a@example.com"), false);
    assert.equal(await allow("org-2", "a@example.com"), false, "email hash limit is cross-org");

    // 20 per org per hour across distinct emails.
    for (let i = 0; i < 17; i++) assert.equal(await allow("org-1", `u${i}@example.com`), true);
    assert.equal(await allow("org-1", "u18@example.com"), false, "21st for org-1 blocked");
    assert.equal(await allow("org-2", "u18@example.com"), true, "org-2 unaffected");

    // Advance 1 hour -> resets!
    clock += 60 * 60_000;
    assert.equal(await allow("org-1", "a@example.com"), true);

    // 300 global/hr across all organizations when HUB_EMAIL_FROM is set.
    process.env.HUB_EMAIL_FROM = "Oryxa <signin@example.com>";
    try {
      const sesAllow = inviteLimiter(settings.sessionSecret, () => clock);
      for (let i = 0; i < 300; i++) {
        assert.equal(await sesAllow(`org-ses-${Math.floor(i / 20)}`, `g${i}@example.com`), true);
      }
      assert.equal(await sesAllow("org-ses-99", "g300@example.com"), false);
    } finally {
      delete process.env.HUB_EMAIL_FROM;
    }

    // Route-level 429 checks on POST team/invitations and POST team/invitations/:id/resend.
    const wOrg = standIn.addOrg("Invite Limit Co");
    const owner = await createCaller("rl-owner@example.com", wOrg.id);
    const created = await owner.call("POST", "team/invitations", {
      email: "rl-create@example.com",
    });
    assert.equal(created.status, 201);
    assert.equal(
      (await owner.call("POST", "team/invitations", { email: "rl-create@example.com" })).status,
      409,
    );
    assert.equal(
      (await owner.call("POST", "team/invitations", { email: "rl-create@example.com" })).status,
      409,
    );
    const fourthCreate = await owner.call("POST", "team/invitations", {
      email: "rl-create@example.com",
    });
    assert.equal(fourthCreate.status, 429);
    assert.equal(fourthCreate.body.code, "slow_down");

    const toResend = await owner.call("POST", "team/invitations", {
      email: "rl-resend@example.com",
    });
    assert.equal(toResend.status, 201);
    const invId = toResend.body.invitation?.id as string;
    assert.equal((await owner.call("POST", `team/invitations/${invId}/resend`)).status, 200);
    assert.equal((await owner.call("POST", `team/invitations/${invId}/resend`)).status, 200);
    const thirdResend = await owner.call("POST", `team/invitations/${invId}/resend`);
    assert.equal(thirdResend.status, 429);
    assert.equal(thirdResend.body.code, "slow_down");
  });

  test("DELETE team/members/:id hard-wipes the removed member's Cloudflare VM, publishes sandbox.wiped, and tolerates 503 outages", async () => {
    const vmStandIn = await startVmStandIn();
    const prevUrl = process.env.HUB_SANDBOX_URL;
    const prevSecret = process.env.HUB_SANDBOX_SECRET;
    try {
      const wOrg = standIn.addOrg("Sandbox Wipe Co");
      const owner = await createCaller("wipe-owner@example.com", wOrg.id);
      const target = await createCaller("wipe-target@example.com", wOrg.id);
      const targetDown = await createCaller("wipe-down@example.com", wOrg.id);
      const targetUnconf = await createCaller("wipe-unconf@example.com", wOrg.id);

      const client = vmClient(vmStandIn.settings);
      await client.writeFile(
        { orgId: owner.orgId, personId: owner.personId },
        "/workspace/keep.txt",
        "owner-ok",
      );
      await client.writeFile(
        { orgId: target.orgId, personId: target.personId },
        "/workspace/secret.txt",
        "gone",
      );

      // Scenario 1: VM Worker healthy -> DELETE /v1/vm wipes target only and publishes sandbox.wiped.
      process.env.HUB_SANDBOX_URL = vmStandIn.url;
      process.env.HUB_SANDBOX_SECRET = vmStandIn.secret;
      vmStandIn.calls.length = 0;
      published();

      const res1 = await owner.call("DELETE", `team/members/${target.personId}`);
      assert.deepEqual([res1.status, res1.body], [200, { ok: true, failed: [] }]);

      assert.deepEqual(
        vmStandIn.calls.filter((c) => c.method === "DELETE" && c.path === "/v1/vm"),
        [{ method: "DELETE", path: "/v1/vm", orgId: owner.orgId, personId: target.personId }],
      );
      assert.equal(
        await client.readFile(
          { orgId: target.orgId, personId: target.personId },
          "/workspace/secret.txt",
        ),
        null,
      );
      assert.equal(
        Buffer.from(
          (await client.readFile(
            { orgId: owner.orgId, personId: owner.personId },
            "/workspace/keep.txt",
          )) ?? [],
        ).toString("utf8"),
        "owner-ok",
      );

      const wipedEvents = published().filter((e) => e.type === "sandbox.wiped");
      assert.equal(wipedEvents.length, 1);
      assert.equal(wipedEvents[0]?.org, owner.orgId);
      assert.equal(wipedEvents[0]?.person, owner.personId);
      assert.deepEqual(wipedEvents[0]?.data, { target_person: target.personId });

      // Scenario 2: VM Worker returns 503 -> member removal still succeeds, logs sanitized error only, no sandbox.wiped.
      vmStandIn.state.down = true;
      vmStandIn.calls.length = 0;
      published();
      const errLog = mock.method(console, "error", () => {});
      try {
        const res2 = await owner.call("DELETE", `team/members/${targetDown.personId}`);
        assert.deepEqual([res2.status, res2.body], [200, { ok: true, failed: ["files"] }]);
      } finally {
        vmStandIn.state.down = false;
      }
      const loggedErrors = errLog.mock.calls.map((c) => c.arguments);
      errLog.mock.restore();
      assert.deepEqual(loggedErrors, [
        ["sandbox: wipe failed:", { personId: targetDown.personId, error: "VmUnavailable" }],
      ]);
      assert.deepEqual(
        published().map((e) => e.type),
        ["member.removed"],
      );

      // Trying again wipes it, and says only that: they were removed once. A third time is no new fact.
      const erase = () => owner.call("POST", `team/members/${targetDown.personId}/erase`);
      const again = await erase();
      assert.deepEqual([again.status, again.body], [200, { ok: true, failed: [] }]);
      const [wiped, ...more] = published();
      assert.deepEqual(more, []);
      assert.deepEqual(
        [wiped?.type, wiped?.person, wiped?.data],
        ["sandbox.wiped", owner.personId, { target_person: targetDown.personId }],
      );
      await erase();
      assert.deepEqual(
        published().map((e) => e.id),
        [wiped?.id],
      );

      // Someone who is back, or was never removed, keeps what is theirs.
      await owner.call("POST", `team/members/${targetDown.personId}/reactivate`, {});
      vmStandIn.calls.length = 0;
      published();
      const back = await erase();
      assert.deepEqual([back.status, back.body.code], [409, "member_already_active"]);
      assert.deepEqual([vmStandIn.calls, published()], [[], []]);

      // Scenario 3: HUB_SANDBOX_URL unset -> zero VM calls and no sandbox.wiped event.
      delete process.env.HUB_SANDBOX_URL;
      delete process.env.HUB_SANDBOX_SECRET;
      vmStandIn.calls.length = 0;
      published();
      const res3 = await owner.call("DELETE", `team/members/${targetUnconf.personId}`);
      assert.deepEqual([res3.status, res3.body], [200, { ok: true, failed: [] }]);
      assert.deepEqual(vmStandIn.calls, []);
      assert.deepEqual(
        published().filter((e) => e.type === "sandbox.wiped"),
        [],
      );
    } finally {
      if (prevUrl === undefined) delete process.env.HUB_SANDBOX_URL;
      else process.env.HUB_SANDBOX_URL = prevUrl;
      if (prevSecret === undefined) delete process.env.HUB_SANDBOX_SECRET;
      else process.env.HUB_SANDBOX_SECRET = prevSecret;
      await vmStandIn.close();
    }
  });

  test("cross-site origin checks and without-WorkOS behavior on team/org routes", async () => {
    const wOrg = standIn.addOrg("CSRF Co");
    const owner = await createCaller("csrf-owner@example.com", wOrg.id);
    for (const [method, path, payload] of [
      ["PATCH", `team/members/${owner.personId}`, { role: "admin" }],
      ["DELETE", `team/members/${owner.personId}`, {}],
      ["POST", `team/members/${owner.personId}/reactivate`, {}],
      ["POST", "team/invitations", { email: "a@example.com" }],
      ["PATCH", "org", { name: "Evil" }],
      ["POST", "org/transfer-ownership", { targetPersonId: owner.personId }],
    ] as const) {
      const refused = await owner.call(method, path, payload, "https://evil.test");
      assert.deepEqual([refused.status, refused.body.code], [403, "cross_site_request"], path);
    }

    const unconfigured = teamHandlers(null);
    for (const [name, handler] of Object.entries(unconfigured)) {
      const res = await handler(new Request("http://127.0.0.1:3000/eve/v1/hub/team/members"), {
        params: {},
        waitUntil: () => {},
      });
      assert.equal(res.status, 404, name);
    }
  });
});
