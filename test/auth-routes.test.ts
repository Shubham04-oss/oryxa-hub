import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { HttpError, localDev, routeAuth } from "eve/channels/auth";
import {
  PENDING_COOKIE,
  SESSION_COOKIE,
  type SessionData,
  sessions,
  type WorkosSettings,
  workosAuth,
} from "#lib/auth.ts";
import {
  authHandlers,
  body,
  type Handler,
  isEmail,
  limiter,
  maySignUp,
  networkOf,
  STAND_IN,
} from "#lib/auth-routes.ts";
import { transaction } from "#lib/db.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";

/** Every field any auth route answers with. */
type Answer = {
  ok?: boolean;
  code?: string;
  next?: string;
  organizations?: { id: string; name: string }[];
  person?: string;
  email?: string | null;
  organization?: { id?: string; name: string };
  role?: string;
  standIn?: boolean;
};
// The stand-in answers a code request for a new address this much later than for a known one.
const UNKNOWN_DELAY_MS = 400;

describe("sign-in and sign-up through the hub", needsDatabase, () => {
  let db: HubDatabase;
  let standIn: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let settings: WorkosSettings;
  let auth: Record<string, Handler>;
  let background: Promise<unknown>[] = [];

  before(async () => {
    db = await freshHubDatabase();
    standIn = await startWorkosStandIn({ quiet: true, unknownEmailDelayMs: UNKNOWN_DELAY_MS });
    settings = {
      clientId: CLIENT_ID,
      apiKey: API_KEY,
      apiUrl: standIn.url,
      sessionSecret: "a test secret that is long enough to use",
      webOrigin: WEB,
      signUpAllow: ["example.com"],
    };
    auth = authHandlers(settings);
  });
  after(async () => {
    await standIn?.close();
    await db?.drop();
  });

  // The limits count per caller, so each browser gets its own address: two that shared one by
  // chance would spend each other's allowance, and a test would fail now and then.
  let callers = 0;

  /** A browser's cookies for the hub: what Set-Cookie said, sent back on the next request. */
  class Browser {
    cookies = new Map<string, string>();
    readonly ip = `198.51.100.${++callers}`;
    header() {
      return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
    async call(route: string, body?: object, origin: string | null = WEB) {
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
      const handler = auth[route.replace(/[/-](\w)/g, (_, c: string) => c.toUpperCase())];
      assert.ok(handler, route);
      const response = await handler(request, {
        requestIp: "127.0.0.1",
        waitUntil: (task) => background.push(task),
      });
      const setCookies = response.headers.getSetCookie();
      for (const line of setCookies) {
        const [pair] = line.split(";");
        const at = pair?.indexOf("=") ?? -1;
        const [name, value] = [pair?.slice(0, at) ?? "", pair?.slice(at + 1) ?? ""];
        if (/Max-Age=0/.test(line)) this.cookies.delete(name);
        else this.cookies.set(name, value);
      }
      return {
        status: response.status,
        body: (await response.json()) as Answer,
        setCookies,
      };
    }
    /** The agent's own routes, as the eve channel walks them. */
    async agent(method = "POST") {
      const request = new Request("http://127.0.0.1:3000/eve/v1/session", {
        method,
        headers: { cookie: this.header(), origin: WEB },
      });
      return routeAuth(request, [workosAuth(settings), localDev()]);
    }
    /** Asks for a code, reads it from the stand-in's "inbox", and enters it. */
    async signIn(email: string) {
      assert.deepEqual((await this.call("code/start", { email })).body, { ok: true });
      await settle();
      const code = standIn.codeFor(email);
      assert.ok(code, "the stand-in sent a code");
      return this.call("code/verify", { email, code });
    }
  }

  const settle = async () => {
    await Promise.all(background);
    background = [];
  };
  const superuser = (sql: string) => db.superuser<Record<string, unknown>>(sql);

  test("sign up: a code, a team name, and the person is its owner and reaches the agent", async () => {
    const browser = new Browser();
    const verified = await browser.signIn("ada@example.com");
    assert.deepEqual(verified.body, { ok: true, next: "name_team" });
    assert.ok(browser.cookies.has(PENDING_COOKIE));
    assert.ok(!browser.cookies.has(SESSION_COOKIE));

    const named = await browser.call("team", { name: "  Analytical Engines  " });
    assert.deepEqual(named.body, { ok: true, next: "done" });
    assert.ok(browser.cookies.has(SESSION_COOKIE));
    assert.ok(!browser.cookies.has(PENDING_COOKIE), "the pending sign-in is cleared");

    const me = await browser.call("me");
    assert.equal(me.status, 200);
    assert.match(me.body.person ?? "", /^[0-9a-f-]{36}$/);
    assert.match(me.body.organization?.id ?? "", /^[0-9a-f-]{36}$/);
    assert.deepEqual(
      { ...me.body, person: "", organization: { ...me.body.organization, id: "" } },
      {
        person: "",
        email: "ada@example.com",
        organization: { id: "", name: "Analytical Engines" },
        role: "owner",
        standIn: false,
      },
    );
    const [org] = await superuser(
      `select o.name from org o join person p on p.org_id = o.id where p.id = '${me.body.person}'`,
    );
    assert.equal(org?.name, "Analytical Engines");

    const caller = await browser.agent();
    assert.ok(!(caller instanceof Response));
    assert.equal(caller.principalId, me.body.person);
    assert.equal(caller.attributes.role, "owner");
  });

  test("only a listed address or domain creates a team, checked at the code and at the name", async () => {
    const allow = settings.signUpAllow;
    try {
      // Off the list: the right code, then no pending sign-in and nothing to name.
      const stranger = new Browser();
      const refused = await stranger.signIn("eve@elsewhere.test");
      assert.equal(refused.status, 403);
      assert.equal(refused.body.code, "sign_up_closed");
      assert.ok(!stranger.cookies.has(PENDING_COOKIE));
      assert.equal((await stranger.call("team", { name: "Uninvited" })).status, 401);

      // Listed by address, then taken off the list before the team is named.
      settings.signUpAllow = [...allow, "eve@elsewhere.test"];
      const listed = new Browser();
      assert.equal((await listed.signIn("eve@elsewhere.test")).body.next, "name_team");
      settings.signUpAllow = allow;
      const late = await listed.call("team", { name: "Uninvited" });
      assert.equal(late.status, 403);
      assert.equal(late.body.code, "sign_up_closed");
      assert.ok(!listed.cookies.has(PENDING_COOKIE));
      assert.deepEqual(await superuser("select 1 from org where name = 'Uninvited'"), []);

      // A person already in a team signs in whatever the list says.
      settings.signUpAllow = ["joined.test"];
      const founder = new Browser();
      assert.equal((await founder.signIn("mo@joined.test")).body.next, "name_team");
      assert.equal((await founder.call("team", { name: "Joined" })).body.next, "done");
      settings.signUpAllow = [];
      assert.deepEqual((await new Browser().signIn("mo@joined.test")).body, {
        ok: true,
        next: "done",
      });

      // `*` opens team creation to anybody from any domain.
      settings.signUpAllow = ["*"];
      const newcomer = new Browser();
      assert.equal((await newcomer.signIn("zara@brand-new-co.test")).body.next, "name_team");
      assert.deepEqual((await newcomer.call("team", { name: "Brand New Co" })).body, {
        ok: true,
        next: "done",
      });
      assert.equal((await newcomer.call("me")).body.organization?.name, "Brand New Co");
    } finally {
      settings.signUpAllow = allow;
    }
  });

  test("sign out, then sign in again as the same person", async () => {
    const browser = new Browser();
    await browser.signIn("grace@example.com");
    await browser.call("team", { name: "Compilers" });
    const before = (await browser.call("me")).body.person;
    const stale = browser.header();

    const out = await browser.call("sign-out");
    assert.deepEqual(out.body, { ok: true });
    assert.equal(browser.cookies.size, 0);
    assert.equal(standIn.revoked.size > 0, true, "the WorkOS session was revoked");
    assert.equal((await browser.call("me")).status, 401);
    // The old cookie, replayed: WorkOS ended its session, so it cannot be refreshed.
    for (const pair of stale.split("; "))
      browser.cookies.set(...(pair.split(/=(.*)/s) as [string, string]));
    const replayed = await browser.call("refresh");
    assert.equal(replayed.status, 401);
    assert.equal(replayed.body.code, "sign_in_required");

    const again = await browser.signIn("grace@example.com");
    assert.deepEqual(again.body, { ok: true, next: "done" }, "one organization: straight in");
    assert.equal((await browser.call("me")).body.person, before);
  });

  test("a member of several organizations chooses one", async () => {
    standIn.member("lin@example.com", "North", "South");
    const browser = new Browser();
    const verified = await browser.signIn("lin@example.com");
    assert.equal(verified.body.next, "choose_organization");
    const offered = verified.body.organizations as { id: string; name: string }[];
    assert.deepEqual(offered.map((o) => o.name).sort(), ["North", "South"]);

    const wrong = await browser.call("organization", { organizationId: "org_01NOTOFFERED" });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, "invalid_organization");
    // A choice is not a team: the sign-up step refuses this pending sign-in.
    assert.equal((await browser.call("team", { name: "Sneaky" })).status, 401);

    const south = offered.find((o) => o.name === "South");
    const chosen = await browser.call("organization", { organizationId: south?.id });
    assert.deepEqual(chosen.body, { ok: true, next: "done" });
    const me = await browser.call("me");
    assert.equal(me.body.organization?.name, "South");
    assert.equal(me.body.role, "owner");

    // What they are in each, where they have been: nothing of the one that they never opened.
    const again = await browser.signIn("lin@example.com");
    const roles = again.body.organizations as { name: string; role?: string }[];
    assert.deepEqual(roles.map(({ name, role }) => [name, role]).sort(), [
      ["North", undefined],
      ["South", "owner"],
    ]);
  });

  test("an expired session is refreshed, and the agent's routes take it again", async () => {
    const browser = new Browser();
    await browser.signIn("mary@example.com");
    await browser.call("team", { name: "Nursing" });
    const person = (await browser.call("me")).body.person;

    // The same session, with its access token past expiry.
    const cookies = sessions(settings).cookies;
    const held = (await cookies.open<SessionData>(
      "session",
      browser.cookies.get(SESSION_COOKIE) ?? null,
    )) as SessionData;
    const { decodeJwt } = await import("jose");
    const claims = decodeJwt(held.at);
    const expired = await standIn.sign(
      { ...claims, exp: undefined },
      Math.floor(Date.now() / 1000) - 5,
    );
    browser.cookies.set(SESSION_COOKIE, await cookies.seal("session", { ...held, at: expired }));

    const refused = await browser.agent();
    assert.ok(refused instanceof Response);
    assert.equal(refused.status, 401);
    assert.equal(((await refused.json()) as { code: string }).code, "invalid_token");
    assert.equal((await browser.call("me")).body.code, "invalid_token");

    assert.deepEqual((await browser.call("refresh")).body, { ok: true });
    const caller = await browser.agent();
    assert.ok(!(caller instanceof Response));
    assert.equal(caller.principalId, person);
  });

  test("the cookies: unreadable to scripts, HTTPS only, this host only, never cross-site", async () => {
    const browser = new Browser();
    const verified = await browser.signIn("alan@example.com");
    const named = await browser.call("team", { name: "Bletchley" });
    for (const [line, name, maxAge] of [
      [verified.setCookies[0], PENDING_COOKIE, 600],
      [named.setCookies[0], SESSION_COOKIE, 30 * 24 * 3600],
    ] as const) {
      assert.ok(line?.startsWith(`${name}=`), String(line));
      const attributes = new Set(line?.split("; ").slice(1));
      assert.deepEqual(
        attributes,
        new Set(["Path=/", `Max-Age=${maxAge}`, "HttpOnly", "Secure", "SameSite=Strict"]),
      );
      assert.ok(name.startsWith("__Host-"), "host-only, enforced by the browser");
      assert.ok((line?.length ?? 0) < 4000, "fits in one cookie");
      // Sealed: neither the address nor WorkOS's tokens can be read from it.
      assert.ok(!line?.includes("alan"));
    }
  });

  test("a pending sign-in lasts minutes, and the two cookies never stand in for each other", async (t) => {
    const browser = new Browser();
    await browser.signIn("ida@example.com");
    const pending = browser.cookies.get(PENDING_COOKIE) ?? "";

    const asSession = new Browser();
    asSession.cookies.set(SESSION_COOKIE, pending);
    assert.equal((await asSession.call("me")).status, 401);
    const refusedByAgent = await asSession.agent();
    assert.ok(refusedByAgent instanceof Response);
    assert.equal(refusedByAgent.status, 401);

    // A session also holds a refresh token, so as a pending sign-in it could name a team.
    const signedIn = new Browser();
    await signedIn.signIn("edsger@example.com");
    await signedIn.call("team", { name: "Shortest Paths" });
    const asPending = new Browser();
    asPending.cookies.set(PENDING_COOKIE, signedIn.cookies.get(SESSION_COOKIE) ?? "");
    const team = await asPending.call("team", { name: "Hijacked" });
    assert.equal(team.status, 401);
    assert.equal(team.body.code, "sign_in_required");

    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 11 * 60_000 });
    const late = await browser.call("team", { name: "Too late" });
    t.mock.timers.reset();
    assert.equal(late.status, 401);
    assert.equal(late.body.code, "sign_in_required");
  });

  test("a request from another site, or with no origin, is refused on every changing route", async () => {
    const browser = new Browser();
    for (const route of [
      "code/start",
      "code/verify",
      "team",
      "organization",
      "refresh",
      "sign-out",
    ]) {
      for (const origin of ["https://evil.test", null]) {
        const answer = await browser.call(route, { email: "a@example.com" }, origin);
        assert.equal(answer.status, 403, `${route} from ${origin}`);
        assert.equal(answer.body.code, "cross_site_request");
      }
    }
    assert.equal(background.length, 0, "WorkOS was never called");
  });

  test("asking for a code says the same, as fast, whether or not the address has an account", async () => {
    standIn.member("known@example.com", "Known Co");
    const answers = [];
    for (const email of ["known@example.com", "nobody-yet@example.com"]) {
      const started = performance.now();
      const answer = await new Browser().call("code/start", { email });
      answers.push({ ...answer, ms: performance.now() - started });
    }
    const [known, unknown] = answers;
    assert.deepEqual(unknown?.body, known?.body);
    assert.equal(unknown?.status, known?.status);
    assert.deepEqual(unknown?.setCookies, known?.setCookies);
    // The stand-in takes a second longer for a new address; the answer does not wait for it.
    assert.ok((unknown?.ms ?? Infinity) < UNKNOWN_DELAY_MS / 4, `answered in ${unknown?.ms} ms`);
    await settle();
  });

  test("an address holds only what addresses are made of", () => {
    for (const ok of ["ada@example.com", "ada.l+hub_1%x-y@mail.example.co", "o'neil@example.com"])
      assert.ok(isEmail(ok), ok);
    for (const not of [
      ...['"ada"@example.com', "a,b@example.com", "a<b@example.com", "a=b@example.com"],
      ...[
        "a?b@example.com",
        "a@b@example.com",
        "ada@exa_mple.com",
        "ada@example",
        "a;b@example.com",
      ],
    ])
      assert.ok(!isEmail(not), not);
  });

  test("one sign-up names a team a few times, and then has to wait", async () => {
    const allow = limiter(settings.sessionSecret, () => 0);
    const tries: boolean[] = [];
    for (let i = 0; i < 6; i++) tries.push(await allow("team", "user_1", "198.51.100.9"));
    assert.deepEqual(tries, [true, true, true, true, true, false]);
    assert.ok(await allow("team", "user_2", "198.51.100.9"));

    // Route-level 429 check on POST /eve/v1/auth/team (first succeeds, next 4 spend the remaining tries
    // after refresh-token rotation, and the 6th is refused before WorkOS with 429 slow_down).
    const browser = new Browser();
    assert.equal((await browser.signIn("teamlimit@example.com")).body.next, "name_team");
    const pending = browser.cookies.get(PENDING_COOKIE) as string;
    for (let i = 0; i < 5; i++) {
      browser.cookies.set(PENDING_COOKIE, pending);
      const res = await browser.call("team", { name: `Co ${i}` });
      assert.equal(res.status, i === 0 ? 200 : 401);
    }
    browser.cookies.set(PENDING_COOKIE, pending);
    const sixth = await browser.call("team", { name: "Co 5" });
    assert.equal(sixth.status, 429);
    assert.equal(sixth.body.code, "slow_down");
  });

  test("codes are limited per address and per caller", async () => {
    const browser = new Browser();
    for (let i = 0; i < 3; i++) {
      assert.equal((await browser.call("code/start", { email: "hedy@example.com" })).status, 200);
    }
    const fourth = await browser.call("code/start", { email: "hedy@example.com" });
    assert.equal(fourth.status, 429);
    assert.equal(fourth.body.code, "slow_down");
    // That keeps nobody else from asking for theirs, up to what one address may be sent in all.
    for (let n = 0; n < 3; n++) {
      const other = new Browser();
      for (let i = 0; i < 3; i++)
        assert.equal((await other.call("code/start", { email: "hedy@example.com" })).status, 200);
    }
    const last = await new Browser().call("code/start", { email: "hedy@example.com" });
    assert.equal(last.status, 429);

    const caller = new Browser();
    for (let i = 0; i < 10; i++) {
      assert.equal((await caller.call("code/start", { email: `n${i}@example.com` })).status, 200);
    }
    assert.equal((await caller.call("code/start", { email: "n10@example.com" })).status, 429);
    await settle();

    const guesser = new Browser();
    await guesser.call("code/start", { email: "radia@example.com" });
    await settle();
    for (let i = 0; i < 5; i++) {
      const wrong = await guesser.call("code/verify", {
        email: "radia@example.com",
        code: "000000",
      });
      assert.equal(
        wrong.body.code,
        standIn.codeFor("radia@example.com") === "000000" ? undefined : "invalid_code",
      );
    }
    const right = await guesser.call("code/verify", {
      email: "radia@example.com",
      code: standIn.codeFor("radia@example.com"),
    });
    assert.equal(right.status, 429, "after five tries even the right code waits");
    const radia = await new Browser().call("code/verify", {
      email: "radia@example.com",
      code: standIn.codeFor("radia@example.com"),
    });
    assert.equal(radia.status, 200, "a stranger's tries shut nobody else out");
  });

  test("an IPv6 caller is counted by its network, however its address is written", () => {
    for (const [ip, network] of [
      ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2"],
      ["2001:0DB8:1:2::9", "2001:db8:1:2"],
      ["2001:db8::1", "2001:db8:0:0"],
      ["::1", "0:0:0:0"],
      ["::ffff:198.51.100.7", "198.51.100.7"],
      ["198.51.100.7", "198.51.100.7"],
      ["unknown", "unknown"],
    ] as const)
      assert.equal(networkOf(ip), network, ip);
  });

  test("a body is read no further than it may be long, whether or not it says so", async () => {
    const long = JSON.stringify({ email: "a@example.com", more: "x".repeat(2000) });
    const pieces = () =>
      new ReadableStream({
        start(controller) {
          for (const one of long.match(/.{1,100}/g) ?? [])
            controller.enqueue(new TextEncoder().encode(one));
          controller.close();
        },
      });
    const post = (body: BodyInit) =>
      new Request("http://127.0.0.1", { method: "POST", body, duplex: "half" } as RequestInit);
    for (const sent of [long, pieces()])
      await assert.rejects(
        body(post(sent), 1000),
        (error) => HttpError.is(error) && error.status === 413,
      );
    assert.equal((await body(post(pieces()), 3000)).email, "a@example.com");
    assert.deepEqual(await body(post("not json")), {});
    assert.deepEqual(await body(new Request("http://127.0.0.1", { method: "POST" })), {});
    const answer = await new Browser().call("code/start", { email: "x".repeat(20_000) });
    assert.deepEqual([answer.status, answer.body.code], [413, "too_large"]);
  });

  test("malformed input and a wrong code", async () => {
    const browser = new Browser();
    for (const email of ["", "not-an-address", "a@b", `${"x".repeat(250)}@example.com`, 42]) {
      const answer = await browser.call("code/start", { email });
      assert.equal(answer.body.code, "invalid_email", String(email));
    }
    for (const code of ["", "12345", "1234567", "abcdef", 123456]) {
      const answer = await browser.call("code/verify", { email: "x@example.com", code });
      assert.equal(answer.body.code, "invalid_code", String(code));
    }
    await browser.call("code/start", { email: "joan@example.com" });
    await settle();
    const real = standIn.codeFor("joan@example.com");
    const wrong = await browser.call("code/verify", {
      email: "joan@example.com",
      code: real === "111111" ? "222222" : "111111",
    });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, "invalid_code");

    assert.equal(
      (await browser.call("team", { name: "No pending" })).body.code,
      "sign_in_required",
    );
    assert.equal((await browser.call("organization", { organizationId: "x" })).status, 401);
    await browser.call("code/verify", { email: "joan@example.com", code: real });
    for (const name of ["", "   ", "x".repeat(101), "tab\there", 7]) {
      const answer = await browser.call("team", { name });
      assert.equal(answer.body.code, "invalid_name", JSON.stringify(name));
    }
  });

  test("a removed person gets no session, and WorkOS's is revoked", async () => {
    const browser = new Browser();
    await browser.signIn("barbara@example.com");
    await browser.call("team", { name: "Liskov" });
    const { person } = (await browser.call("me")).body;
    const [row] = await superuser(`select org_id from person where id = '${person}'`);
    await transaction({ orgId: row?.org_id as string, personId: null }, (query) =>
      query("update person set removed_at = now() where id = $1", [person]),
    );
    await browser.call("sign-out");
    const revokedBefore = standIn.revoked.size;

    const again = await browser.signIn("barbara@example.com");
    assert.equal(again.status, 403);
    assert.equal(again.body.code, "person_removed");
    assert.ok(!browser.cookies.has(SESSION_COOKIE));
    await settle();
    assert.equal(standIn.revoked.size, revokedBefore + 1);
  });

  test("WorkOS unreachable: the code request still answers the same; checking one is unavailable", async () => {
    const down = authHandlers({ ...settings, apiUrl: "http://127.0.0.1:1" });
    const context = {
      requestIp: null,
      waitUntil: (task: Promise<unknown>) => background.push(task),
    };
    const post = (route: string, body: object) =>
      new Request(`http://127.0.0.1:3000/eve/v1/auth/${route}`, {
        method: "POST",
        headers: { origin: WEB },
        body: JSON.stringify(body),
      });
    const start = await down.codeStart?.(post("code/start", { email: "x@example.com" }), context);
    assert.equal(start?.status, 200);
    const verify = await down.codeVerify?.(
      post("code/verify", { email: "x@example.com", code: "123456" }),
      context,
    );
    assert.ok(verify);
    assert.equal(verify.status, 503);
    assert.equal(((await verify.json()) as Answer).code, "auth_unavailable");
    await settle();
  });

  test("no address or code is ever logged, and the database holds no address", async () => {
    const said: string[] = [];
    const original = { ...console };
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      console[level] = (...args: unknown[]) => said.push(args.map(String).join(" "));
    }
    let code: string | undefined;
    try {
      const browser = new Browser();
      await browser.signIn("katherine@example.com");
      code = standIn.codeFor("katherine@example.com");
      await browser.call("team", { name: "Orbits" });
      await browser.call("me");
      await browser.call("refresh");
      await browser.call("sign-out");
      // And the failure paths, which do log.
      const down = authHandlers({ ...settings, apiUrl: "http://127.0.0.1:1" });
      const context = {
        requestIp: null,
        waitUntil: (task: Promise<unknown>) => background.push(task),
      };
      for (const [route, body] of [
        ["codeStart", { email: "katherine@example.com" }],
        ["codeVerify", { email: "katherine@example.com", code: "123456" }],
      ] as const) {
        await down[route]?.(
          new Request("http://127.0.0.1:3000/x", {
            method: "POST",
            headers: { origin: WEB },
            body: JSON.stringify(body),
          }),
          context,
        );
      }
      await settle();
    } finally {
      Object.assign(console, original);
    }
    assert.ok(said.length > 0, "the failure paths logged something");
    for (const line of said) {
      assert.ok(!line.includes("katherine"), line);
      assert.ok(!code || !line.includes(code), line);
    }
    const tables = await superuser("select tablename from pg_tables where schemaname = 'public'");
    for (const { tablename } of tables) {
      const rows = await superuser(`select t::text as row from public.${tablename} t`);
      for (const { row } of rows)
        assert.ok(!String(row).includes("@example.com"), `${tablename}: ${row}`);
    }
  });
});

test("a listed address may sign up, or any address at exactly a listed domain", () => {
  const allow = ["owner@oryxa.in", "example.com"];
  assert.ok(maySignUp(allow, "owner@oryxa.in"));
  assert.ok(maySignUp(allow, "ada@example.com"));
  for (const address of ["other@oryxa.in", "ada@sub.example.com", "ada@notexample.com"]) {
    assert.ok(!maySignUp(allow, address), address);
  }
  assert.ok(!maySignUp([], "ada@example.com"), "an empty list lets nobody in");
  assert.ok(maySignUp(["*"], "zara@brand-new-co.test"), "* lets anybody in");
  assert.ok(!maySignUp(["*", "example.com"], "zara@brand-new-co.test"));
});

describe("without WorkOS", () => {
  const auth = authHandlers(null);
  const context = { requestIp: null, waitUntil: () => {} };
  const request = (path: string, method = "POST") =>
    new Request(`http://127.0.0.1:3000/eve/v1/auth/${path}`, { method });

  test("under `eve dev`, `me` is the local stand-in caller", async () => {
    process.env.EVE_DEV = "1";
    try {
      const me = await auth.me?.(request("me", "GET"), context);
      assert.equal(me?.status, 200);
      assert.deepEqual(await me?.json(), STAND_IN);
    } finally {
      delete process.env.EVE_DEV;
    }
  });

  test("anywhere else, nobody; and the other routes say sign-in is not configured", async () => {
    const me = await auth.me?.(request("me", "GET"), context);
    assert.equal(me?.status, 401);
    for (const route of [
      "codeStart",
      "codeVerify",
      "inviteLookup",
      "inviteAccept",
      "team",
      "organization",
      "refresh",
      "signOut",
    ]) {
      const answer = await auth[route]?.(request(route), context);
      assert.ok(answer, route);
      assert.equal(answer.status, 404, route);
      assert.equal(((await answer.json()) as Answer).code, "not_configured");
    }
  });
});
