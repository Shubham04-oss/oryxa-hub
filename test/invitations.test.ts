import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { PENDING_COOKIE, SESSION_COOKIE, type WorkosSettings } from "#lib/auth.ts";
import { authHandlers, type Handler } from "#lib/auth-routes.ts";
import { type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { teamHandlers } from "#lib/team-routes.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";

type Answer = {
  ok?: boolean;
  code?: string;
  next?: string;
  state?: string;
  organizationName?: string;
  email?: string;
  expiresAt?: string;
  organizations?: { id: string; name: string }[];
  person?: string;
  organization?: { id: string; name: string };
  role?: string;
  invitation?: { id: string; email: string; role: string };
};

describe("invitation lookup, acceptance, and auth interop", needsDatabase, () => {
  let db: HubDatabase;
  let standIn: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let settings: WorkosSettings;
  let auth: Record<string, Handler>;
  let team: ReturnType<typeof teamHandlers>;
  let background: Promise<unknown>[] = [];
  let dir: string;
  let callers = 0;

  before(async () => {
    db = await freshHubDatabase();
    standIn = await startWorkosStandIn({ quiet: true });
    settings = {
      clientId: CLIENT_ID,
      apiKey: API_KEY,
      apiUrl: standIn.url,
      sessionSecret: "a test secret that is long enough to use",
      webOrigin: WEB,
      // Only example.com may create new teams; invited users from elsewhere.test must still join!
      signUpAllow: ["example.com"],
    };
    auth = authHandlers(settings);
    team = teamHandlers(settings);
    dir = mkdtempSync(join(tmpdir(), "hub-invitations-"));
    process.chdir(dir);
  });
  after(async () => {
    await standIn?.close();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 });
    background = [];
  });

  const settle = async () => {
    await Promise.all(background);
    background = [];
  };

  function published(): HubEvent[] {
    try {
      const lines = readFileSync(LOCAL_LOG, "utf8").trim().split("\n");
      rmSync(LOCAL_LOG);
      return lines.filter(Boolean).map((l) => JSON.parse(l) as HubEvent);
    } catch {
      return [];
    }
  }

  class Browser {
    cookies = new Map<string, string>();
    readonly ip = `198.51.100.${++callers}`;

    header() {
      return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }

    async authCall(route: string, body?: object, origin: string | null = WEB) {
      const headers: Record<string, string> = {
        cookie: this.header(),
        "cf-connecting-ip": this.ip,
      };
      if (origin) headers.origin = origin;
      const request = new Request(`http://127.0.0.1:3000/eve/v1/auth/${route}`, {
        method: route === "me" ? "GET" : "POST",
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      const key = route.replace(/[/-](\w)/g, (_, c: string) => c.toUpperCase());
      const handler = auth[key];
      assert.ok(handler, route);
      const response = await handler(request, {
        requestIp: "127.0.0.1",
        waitUntil: (task) => background.push(task),
      });
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const at = pair?.indexOf("=") ?? -1;
        const [name, value] = [pair?.slice(0, at) ?? "", pair?.slice(at + 1) ?? ""];
        if (/Max-Age=0/.test(line)) this.cookies.delete(name);
        else this.cookies.set(name, value);
      }
      return { status: response.status, body: (await response.json()) as Answer };
    }

    async teamCall(
      method: string,
      path: string,
      body?: object,
      params: Record<string, string> = {},
    ) {
      const headers: Record<string, string> = { cookie: this.header(), origin: WEB };
      const map: Record<string, keyof typeof team> = {
        "POST team/invitations": "createInvitation",
        "DELETE team/invitations/:id": "revokeInvitation",
        "DELETE team/members/:id": "removeMember",
        "POST team/members/:id/reactivate": "reactivateMember",
      };
      const handler = team[map[`${method} ${path}`] as keyof typeof team];
      assert.ok(handler, `${method} ${path}`);
      const response = await handler(
        new Request(`http://127.0.0.1:3000/eve/v1/hub/${path}`, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
        }),
        { params, waitUntil: (task) => background.push(task) },
      );
      return { status: response.status, body: (await response.json()) as Answer };
    }

    async signUp(email: string, teamName: string) {
      assert.equal((await this.authCall("code/start", { email })).status, 200);
      await settle();
      const code = standIn.codeFor(email);
      assert.ok(code);
      const verified = await this.authCall("code/verify", { email, code });
      assert.equal(verified.body.next, "name_team");
      const created = await this.authCall("team", { name: teamName });
      assert.equal(created.body.next, "done");
      return (await this.authCall("me")).body;
    }

    async signInWithCode(email: string, invitationToken?: string) {
      const start = await this.authCall("code/start", {
        email,
        ...(invitationToken ? { invitationToken } : {}),
      });
      assert.equal(start.status, 200);
      await settle();
      const code = standIn.codeFor(email);
      assert.ok(code);
      return this.authCall("code/verify", {
        email,
        code,
        ...(invitationToken ? { invitationToken } : {}),
      });
    }
  }

  /** Finds the WorkOS invitation token created for an email in an org. */
  const tokenFor = (email: string) => {
    const match = [...standIn.invitations.values()]
      .filter((i) => i.email === email.toLowerCase() && i.state === "pending")
      .at(-1);
    assert.ok(match, `no pending invitation for ${email}`);
    return match;
  };

  test("invite/lookup returns pending or accepted state, rejects revoked/expired/unknown, and rate-limits by IP", async () => {
    const owner = new Browser();
    await owner.signUp("founder1@example.com", "Lookup Co");

    const invited = await owner.teamCall("POST", "team/invitations", {
      email: "guest1@elsewhere.test",
      role: "member",
    });
    assert.equal(invited.status, 201);
    await settle();
    const inv = tokenFor("guest1@elsewhere.test");

    const anon = new Browser();
    const pending = await anon.authCall("invite/lookup", { token: inv.token });
    assert.equal(pending.status, 200);
    assert.equal(pending.body.ok, true);
    assert.equal(pending.body.state, "pending");
    assert.equal(pending.body.organizationName, "Lookup Co");
    assert.equal(pending.body.email, "guest1@elsewhere.test");
    assert.ok(pending.body.expiresAt);

    // Cross-site lookup refused.
    const xsite = await anon.authCall("invite/lookup", { token: inv.token }, "https://evil.test");
    assert.equal(xsite.status, 403);
    assert.equal(xsite.body.code, "cross_site_request");

    // Unknown or malformed token -> 404 invitation_invalid.
    for (const bad of ["", "does-not-exist", "../evil", 123]) {
      const res = await anon.authCall("invite/lookup", { token: bad });
      assert.equal(res.status, 404);
      assert.equal(res.body.code, "invitation_invalid");
    }

    // Expired invitation -> 404 invitation_invalid.
    const oldExpiry = inv.expiresAt;
    inv.expiresAt = new Date(Date.now() - 1000).toISOString();
    assert.equal((await anon.authCall("invite/lookup", { token: inv.token })).status, 404);
    inv.expiresAt = oldExpiry;

    // Accepted invitation -> 200 state "accepted" without leaking email.
    inv.state = "accepted";
    const accepted = await anon.authCall("invite/lookup", { token: inv.token });
    assert.deepEqual(accepted.body, {
      ok: true,
      state: "accepted",
      organizationName: "Lookup Co",
    });

    // Revoked invitation -> 404 invitation_invalid.
    inv.state = "revoked";
    assert.equal((await anon.authCall("invite/lookup", { token: inv.token })).status, 404);

    // IP rate limit: 30 lookups allowed per 10 minutes, 31st gets 429 slow_down.
    const flooder = new Browser();
    for (let i = 0; i < 30; i++) {
      const r = await flooder.authCall("invite/lookup", { token: "nope" });
      assert.equal(r.status, 404);
    }
    const limited = await flooder.authCall("invite/lookup", { token: "nope" });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, "slow_down");
  });

  test("Path A: code/start + code/verify with invitationToken joins with invited admin role even outside HUB_SIGNUP_ALLOW", async () => {
    const owner = new Browser();
    const ownerMe = await owner.signUp("owner-a@example.com", "Alpha Team");

    const invited = await owner.teamCall("POST", "team/invitations", {
      email: "newadmin@elsewhere.test",
      role: "admin",
    });
    assert.equal(invited.status, 201);
    await settle();
    const inv = tokenFor("newadmin@elsewhere.test");
    published();

    // Wrong email for this invitation token -> 403 email_mismatch on both code/start and code/verify.
    const wrongBrowser = new Browser();
    const wrongStart = await wrongBrowser.authCall("code/start", {
      email: "wrong@elsewhere.test",
      invitationToken: inv.token,
    });
    assert.equal(wrongStart.status, 403);
    assert.equal(wrongStart.body.code, "email_mismatch");

    // Invalid token on code/start -> 404 invitation_invalid.
    const badStart = await wrongBrowser.authCall("code/start", {
      email: "newadmin@elsewhere.test",
      invitationToken: "tok_nonexistent",
    });
    assert.equal(badStart.status, 404);
    assert.equal(badStart.body.code, "invitation_invalid");

    // Matching email completes Magic Auth with invitationToken and gets admin role!
    const invitee = new Browser();
    const verified = await invitee.signInWithCode("newadmin@elsewhere.test", inv.token);
    assert.deepEqual(verified.body, { ok: true, next: "done" });
    await settle();

    const me = await invitee.authCall("me");
    assert.equal(me.status, 200);
    assert.equal(me.body.role, "admin");
    assert.equal(me.body.organization?.id, ownerMe.organization?.id);
    assert.equal(me.body.organization?.name, "Alpha Team");

    // org_invitation row is marked accepted with accepted_person_id.
    const [row] = await db.superuser<{
      accepted_person_id: string | null;
      accepted_at: Date | null;
    }>(
      `select accepted_person_id, accepted_at from org_invitation where id = '${invited.body.invitation?.id}'`,
    );
    assert.equal(row?.accepted_person_id, me.body.person);
    assert.ok(row?.accepted_at);

    // invitation.accepted event published with invitation UUID and role (never email/token).
    const events = published();
    const acceptedEvent = events.find((e) => e.type === "invitation.accepted");
    assert.ok(acceptedEvent);
    assert.deepEqual(acceptedEvent.data, {
      invitation: invited.body.invitation?.id,
      role: "admin",
    });
    assert.ok(!JSON.stringify(events).includes("elsewhere.test"));
    assert.ok(!JSON.stringify(events).includes(inv.token));
  });

  test("Path B (1 pending invite): code/verify without invitationToken auto-accepts before HUB_SIGNUP_ALLOW", async () => {
    const owner = new Browser();
    const ownerMe = await owner.signUp("owner-b1@example.com", "Beta One");

    const invited = await owner.teamCall("POST", "team/invitations", {
      email: "autojoin@elsewhere.test",
      role: "admin",
    });
    assert.equal(invited.status, 201);
    await settle();
    published();

    // Invitee signs in directly on Sign In page (no invitationToken), outside HUB_SIGNUP_ALLOW.
    const invitee = new Browser();
    const verified = await invitee.signInWithCode("autojoin@elsewhere.test");
    assert.deepEqual(verified.body, { ok: true, next: "done" });
    await settle();

    const me = await invitee.authCall("me");
    assert.equal(me.body.role, "admin");
    assert.equal(me.body.organization?.id, ownerMe.organization?.id);
    assert.ok(published().some((e) => e.type === "invitation.accepted"));
  });

  test("Path B (2+ pending invites): offers choose_organization, blocks POST /team, and accepts chosen org", async () => {
    const owner1 = new Browser();
    const org1Me = await owner1.signUp("owner-b2a@example.com", "Gamma North");
    const owner2 = new Browser();
    const org2Me = await owner2.signUp("owner-b2b@example.com", "Gamma South");

    await owner1.teamCall("POST", "team/invitations", {
      email: "multi@elsewhere.test",
      role: "member",
    });
    const southInvite = await owner2.teamCall("POST", "team/invitations", {
      email: "multi@elsewhere.test",
      role: "admin",
    });
    await settle();
    published();

    const invitee = new Browser();
    const verified = await invitee.signInWithCode("multi@elsewhere.test");
    assert.equal(verified.status, 200);
    assert.equal(verified.body.next, "choose_organization");
    assert.ok(invitee.cookies.has(PENDING_COOKIE));
    assert.ok(!invitee.cookies.has(SESSION_COOKIE));
    const names = (verified.body.organizations ?? []).map((o) => o.name).sort();
    assert.deepEqual(names, ["Gamma North", "Gamma South"]);

    // That pending cookie must NEVER allow creating a new team via POST /team!
    const hijackTeam = await invitee.authCall("team", { name: "Unauthorized Team" });
    assert.equal(hijackTeam.status, 401);
    assert.equal(hijackTeam.body.code, "sign_in_required");

    // Choosing an unoffered organization -> 400 invalid_organization.
    const wrong = await invitee.authCall("organization", { organizationId: "org_01FAKE" });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, "invalid_organization");

    // Choosing Gamma South accepts that invitation and assigns its admin role!
    const south = verified.body.organizations?.find((o) => o.name === "Gamma South");
    assert.ok(south);
    const chosen = await invitee.authCall("organization", { organizationId: south.id });
    assert.deepEqual(chosen.body, { ok: true, next: "done" });
    await settle();

    const me = await invitee.authCall("me");
    assert.equal(me.body.role, "admin");
    assert.equal(me.body.organization?.id, org2Me.organization?.id);
    assert.notEqual(me.body.organization?.id, org1Me.organization?.id);
    const acceptedEvent = published().find((e) => e.type === "invitation.accepted");
    assert.deepEqual(acceptedEvent?.data, {
      invitation: southInvite.body.invitation?.id,
      role: "admin",
    });
  });

  test("Path B (0 pending invites): still enforces HUB_SIGNUP_ALLOW and never allows uninvited team creation", async () => {
    const stranger = new Browser();
    const res = await stranger.signInWithCode("uninvited@elsewhere.test");
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "sign_up_closed");
    assert.ok(!stranger.cookies.has(PENDING_COOKIE));
  });

  // On the list of who may start a team, and not.
  for (const domain of ["example.com", "elsewhere.test"]) {
    test(`someone removed who signs in again is told, and starts no team (${domain})`, async () => {
      const owner = new Browser();
      const team = (await owner.signUp(`owner-${domain}@example.com`, "Gone Co")).organization;
      const email = `gone@${domain}`;
      await owner.teamCall("POST", "team/invitations", { email });
      const first = new Browser();
      await first.signInWithCode(email);
      const { person } = (await first.authCall("me")).body;
      const params = { id: person as string };
      assert.equal(
        (await owner.teamCall("DELETE", "team/members/:id", undefined, params)).status,
        200,
      );
      await settle();
      const [orgs, revoked] = [standIn.orgs.size, standIn.revoked.size];

      const again = new Browser();
      const told = await again.signInWithCode(email);
      assert.deepEqual([told.status, told.body.code], [403, "person_removed"]);
      await settle();
      // No cookie of ours, no session left at WorkOS, and no way on to a new team.
      assert.equal(again.cookies.size, 0);
      assert.equal(standIn.revoked.size, revoked + 1);
      assert.equal((await again.authCall("team", { name: "By accident" })).status, 401);
      assert.equal(standIn.orgs.size, orgs);

      // Back in the team, they are let in to it, and asked nothing.
      await owner.teamCall("POST", "team/members/:id/reactivate", {}, params);
      const back = new Browser();
      assert.deepEqual((await back.signInWithCode(email)).body, { ok: true, next: "done" });
      const me = (await back.authCall("me")).body;
      assert.deepEqual([me.person, me.organization?.id], [person, team?.id]);
    });
  }

  test("someone removed from one team can still join another that invites them", async () => {
    const owner = new Browser();
    await owner.signUp("owner-was@example.com", "Was Co");
    await owner.teamCall("POST", "team/invitations", { email: "moves@elsewhere.test" });
    const first = new Browser();
    await first.signInWithCode("moves@elsewhere.test");
    const { person } = (await first.authCall("me")).body;
    await owner.teamCall("DELETE", "team/members/:id", undefined, { id: person as string });
    const other = new Browser();
    const next = await other.signUp("owner-next@example.com", "Next Co");
    await other.teamCall("POST", "team/invitations", { email: "moves@elsewhere.test" });

    const again = new Browser();
    assert.deepEqual((await again.signInWithCode("moves@elsewhere.test")).body, {
      ok: true,
      next: "done",
    });
    assert.equal((await again.authCall("me")).body.organization?.id, next.organization?.id);
  });

  test("POST /eve/v1/auth/invite/accept: checks session & email match, switches org, rotates session, publishes event", async () => {
    // Existing signed-in user in Org 1 gets invited to Org 2.
    const userOrg1 = new Browser();
    const firstMe = await userOrg1.signUp("crossorg@example.com", "Origin Co");

    const owner2 = new Browser();
    const secondOrgMe = await owner2.signUp("owner-org2@example.com", "Destination Co");
    const invited = await owner2.teamCall("POST", "team/invitations", {
      email: "crossorg@example.com",
      role: "admin",
    });
    assert.equal(invited.status, 201);
    await settle();
    const inv = tokenFor("crossorg@example.com");
    published();

    // Unauthenticated call -> 401 sign_in_required.
    const anon = new Browser();
    assert.equal((await anon.authCall("invite/accept", { token: inv.token })).status, 401);

    // Signed in as someone else -> 403 email_mismatch.
    const wrongEmail = await owner2.authCall("invite/accept", { token: inv.token });
    assert.equal(wrongEmail.status, 403);
    assert.equal(wrongEmail.body.code, "email_mismatch");

    // Signed in as the invitee -> accepts, rotates __Host-hub_session, enters Destination Co as admin.
    const oldSessionCookie = userOrg1.cookies.get(SESSION_COOKIE);
    const accepted = await userOrg1.authCall("invite/accept", { token: inv.token });
    assert.deepEqual(accepted.body, { ok: true, next: "done" });
    await settle();
    assert.notEqual(userOrg1.cookies.get(SESSION_COOKIE), oldSessionCookie);

    const me = await userOrg1.authCall("me");
    assert.equal(me.body.role, "admin");
    assert.equal(me.body.organization?.id, secondOrgMe.organization?.id);
    assert.notEqual(me.body.organization?.id, firstMe.organization?.id);

    const ev = published().find((e) => e.type === "invitation.accepted");
    assert.deepEqual(ev?.data, { invitation: invited.body.invitation?.id, role: "admin" });

    // Replaying the same token after acceptance -> 404 invitation_invalid.
    const replay = await userOrg1.authCall("invite/accept", { token: inv.token });
    assert.equal(replay.status, 404);
    assert.equal(replay.body.code, "invitation_invalid");
  });

  test("recovers invited admin role when invitation was accepted outside the hub before first sign-in", async () => {
    const owner = new Browser();
    const ownerMe = await owner.signUp("owner-ext@example.com", "External Accept Co");

    const invited = await owner.teamCall("POST", "team/invitations", {
      email: "extadmin@elsewhere.test",
      role: "admin",
    });
    assert.equal(invited.status, 201);
    await settle();
    const workosInv = tokenFor("extadmin@elsewhere.test");
    published();

    // Simulate the invitee accepting WorkOS's own email link outside the hub (no hub request yet).
    standIn.acceptInvitation(workosInv.id);

    // Invitee now signs in normally via Magic Auth without any invitationToken.
    const invitee = new Browser();
    const verified = await invitee.signInWithCode("extadmin@elsewhere.test");
    assert.deepEqual(verified.body, { ok: true, next: "done" });
    await settle();

    const me = await invitee.authCall("me");
    assert.equal(me.status, 200);
    assert.equal(me.body.role, "admin");
    assert.equal(me.body.organization?.id, ownerMe.organization?.id);

    // org_invitation row is marked accepted with accepted_person_id and accepted_at.
    const [row] = await db.superuser<{
      accepted_person_id: string | null;
      accepted_at: Date | null;
    }>(
      `select accepted_person_id, accepted_at from org_invitation where id = '${invited.body.invitation?.id}'`,
    );
    assert.equal(row?.accepted_person_id, me.body.person);
    assert.ok(row?.accepted_at);

    const acceptedEvent = published().find((e) => e.type === "invitation.accepted");
    assert.deepEqual(acceptedEvent?.data, {
      invitation: invited.body.invitation?.id,
      role: "admin",
    });
  });

  test("recovers invited admin role for multi-org user choosing an org whose invite was accepted outside the hub", async () => {
    const existingUser = new Browser();
    await existingUser.signUp("multi-ext@example.com", "First Home Co");

    const owner2 = new Browser();
    const org2Me = await owner2.signUp("owner-ext2@example.com", "Second Home Co");
    const invited = await owner2.teamCall("POST", "team/invitations", {
      email: "multi-ext@example.com",
      role: "admin",
    });
    assert.equal(invited.status, 201);
    await settle();
    const workosInv = tokenFor("multi-ext@example.com");
    published();

    // Accepted outside the hub (or after a rotated refresh token prevented personFor from running).
    standIn.acceptInvitation(workosInv.id);

    // User signs in again, sees both orgs, and chooses Second Home Co.
    const freshBrowser = new Browser();
    const verified = await freshBrowser.signInWithCode("multi-ext@example.com");
    assert.equal(verified.body.next, "choose_organization");
    const second = verified.body.organizations?.find((o) => o.name === "Second Home Co");
    assert.ok(second);
    const chosen = await freshBrowser.authCall("organization", { organizationId: second.id });
    assert.deepEqual(chosen.body, { ok: true, next: "done" });
    await settle();

    const me = await freshBrowser.authCall("me");
    assert.equal(me.body.role, "admin");
    assert.equal(me.body.organization?.id, org2Me.organization?.id);

    const [row] = await db.superuser<{
      accepted_person_id: string | null;
      accepted_at: Date | null;
    }>(
      `select accepted_person_id, accepted_at from org_invitation where id = '${invited.body.invitation?.id}'`,
    );
    assert.equal(row?.accepted_person_id, me.body.person);
    assert.ok(row?.accepted_at);
  });

  test("no email address or invitation token is ever stored in Postgres", async () => {
    const tables = await db.superuser<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    );
    for (const { tablename } of tables) {
      const rows = await db.superuser<{ row: string }>(
        `select t::text as row from public.${tablename} t`,
      );
      for (const { row } of rows) {
        assert.ok(!row.includes("@elsewhere.test"), `${tablename}: ${row}`);
        assert.ok(!row.includes("@example.com"), `${tablename}: ${row}`);
        assert.ok(!row.includes("tok_01"), `${tablename}: ${row}`);
      }
    }
  });
});
