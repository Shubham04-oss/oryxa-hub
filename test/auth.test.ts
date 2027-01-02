import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { localDev, routeAuth } from "eve/channels/auth";
import { generateKeyPair, type JWTPayload, SignJWT } from "jose";
import {
  PENDING_COOKIE,
  SESSION_COOKIE,
  sessions,
  type WorkosSettings,
  workosAuth,
  workosFromEnv,
} from "#lib/auth.ts";
import { transaction } from "#lib/db.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
let standIn: Awaited<ReturnType<typeof startWorkosStandIn>>;
let settings: WorkosSettings;

before(async () => {
  standIn = await startWorkosStandIn({ quiet: true });
  settings = {
    clientId: CLIENT_ID,
    apiKey: API_KEY,
    apiUrl: standIn.url,
    sessionSecret: "a test secret that is long enough to use",
    webOrigin: WEB,
    signUpAllow: [],
  };
});
after(() => standIn?.close());

/** An access token as WorkOS would sign one for this person; `claims` overrides any of it. */
const token = (claims: JWTPayload = {}, expires?: number | string) =>
  standIn.sign({ sub: "user_01A", sid: "session_01A", org_id: "org_01A", ...claims }, expires);

/** The session cookie the hub would set around that token. */
async function cookie(accessToken: string, sealedWith = settings, name = SESSION_COOKIE) {
  const sealed = await sessions(sealedWith).cookies.seal("session", {
    at: accessToken,
    rt: "rt_unused",
    em: "someone@example.com",
  });
  return `${name}=${sealed}`;
}

function request(cookies?: string, init: { method?: string; origin?: string | null } = {}) {
  const headers: Record<string, string> = cookies ? { cookie: cookies } : {};
  if (init.origin !== null) headers.origin = init.origin ?? WEB;
  return new Request("http://127.0.0.1:3000/eve/v1/session", {
    method: init.method ?? "POST",
    headers,
  });
}

/** The agent channel's walk, as agent/channels/eve.ts declares it. */
const walk = (req: Request, using: WorkosSettings | null = settings) =>
  routeAuth(req, [workosAuth(using), localDev()]);

async function status(req: Request, using?: WorkosSettings | null): Promise<number> {
  const result = await walk(req, using);
  assert.ok(result instanceof Response, "expected a refusal");
  return result.status;
}

describe("refused before the database is reached", () => {
  test("no cookie: the WorkOS entry skips, and outside `eve dev` nothing else accepts", async () => {
    assert.equal(await workosAuth(settings)(request()), null);
    assert.equal(await status(request()), 401);
  });

  test("a bearer token is no longer accepted", async () => {
    const req = new Request("http://127.0.0.1:3000/eve/v1/session", {
      method: "POST",
      headers: { authorization: `Bearer ${await token()}`, origin: WEB },
    });
    assert.equal(await status(req), 401);
  });

  test("a cookie that was changed, sealed with another secret, or is a pending sign-in", async () => {
    const good = await cookie(await token());
    assert.equal(await status(request(`${good.slice(0, -4)}AAAA`)), 401);
    const otherSecret = { ...settings, sessionSecret: "another secret, also long enough to use" };
    assert.equal(await status(request(await cookie(await token(), otherSecret))), 401);
    const pending = await sessions(settings).cookies.seal("pending", { em: "a@b.co", uid: "u" });
    assert.equal(await status(request(`${SESSION_COOKIE}=${pending}`)), 401);
    // Under its own name a pending sign-in is not a session at all.
    assert.equal(await status(request(`${PENDING_COOKIE}=${pending}`)), 401);
  });

  test("a sealed session never opens as a pending sign-in, nor the reverse", async () => {
    const { cookies } = sessions(settings);
    const session = await cookies.seal("session", { at: "a", rt: "r", em: "a@b.co" });
    const pending = await cookies.seal("pending", { em: "a@b.co", uid: "u", rt: "r" });
    assert.equal(await cookies.open("pending", session), null);
    assert.equal(await cookies.open("session", pending), null);
    assert.deepEqual(
      { ...(await cookies.open("session", session)), iat: 0, exp: 0, aud: "" },
      { at: "a", rt: "r", em: "a@b.co", iat: 0, exp: 0, aud: "" },
    );
  });

  test("an expired token", async () => {
    const expired = await token({}, Math.floor(Date.now() / 1000) - 60);
    assert.equal(await status(request(await cookie(expired))), 401);
  });

  test("a token from another issuer", async () => {
    const other = await token({ iss: "https://api.workos.com/user_management/client_02OTHER" });
    assert.equal(await status(request(await cookie(other))), 401);
  });

  test("a token signed by another key, under the stand-in's key id or its own", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    for (const kid of ["stand-in", "k2"]) {
      const forged = await new SignJWT({ client_id: CLIENT_ID, org_id: "org_01A", sid: "s" })
        .setProtectedHeader({ alg: "RS256", kid })
        .setIssuer(standIn.issuer)
        .setSubject("user_01A")
        .setExpirationTime("5m")
        .sign(privateKey);
      assert.equal(await status(request(await cookie(forged))), 401, kid);
    }
  });

  test("an unsigned token", async () => {
    const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
    const claims = {
      iss: standIn.issuer,
      sub: "user_01A",
      client_id: CLIENT_ID,
      org_id: "org_01A",
    };
    const unsigned = `${encode({ alg: "none" })}.${encode({ ...claims, exp: Date.now() / 1000 + 300 })}.`;
    assert.equal(await status(request(await cookie(unsigned))), 401);
  });

  test("a token for another WorkOS application, or for none", async () => {
    assert.equal(
      await status(request(await cookie(await token({ client_id: "client_02X" })))),
      401,
    );
    assert.equal(await status(request(await cookie(await token({ client_id: undefined })))), 401);
  });

  test("a valid token with no organization", async () => {
    assert.equal(await status(request(await cookie(await token({ org_id: undefined })))), 403);
  });

  test("WorkOS cannot be reached: unavailable, not signed out", async () => {
    const down = { ...settings, apiUrl: "http://127.0.0.1:1" };
    assert.equal(await status(request(await cookie(await token(), down)), down), 503);
  });

  test("a state change from another site, or with no origin, is refused even with the cookie", async () => {
    const valid = await cookie(await token());
    for (const origin of ["https://evil.test", "http://app.test", null]) {
      const result = await walk(request(valid, { origin }));
      assert.ok(result instanceof Response);
      assert.equal(result.status, 403, String(origin));
      assert.equal(((await result.json()) as { code: string }).code, "cross_site_request");
    }
  });

  test("WorkOS not configured: the entry skips every request", async () => {
    const valid = await cookie(await token());
    assert.equal(await workosAuth(null)(request(valid)), null);
    assert.equal(await status(request(valid), null), 401);
  });

  test("under `eve dev` without WorkOS, the local stand-in caller still gets in", async () => {
    process.env.EVE_DEV = "1";
    try {
      const result = await walk(request(undefined, { origin: null }), null);
      assert.ok(!(result instanceof Response));
      assert.equal(result.principalType, "local-dev");
    } finally {
      delete process.env.EVE_DEV;
    }
  });
});

describe("the settings", () => {
  const complete = {
    WORKOS_CLIENT_ID: CLIENT_ID,
    WORKOS_API_KEY: "sk_test_x",
    HUB_SESSION_SECRET: "x".repeat(32),
    HUB_WEB_ORIGIN: "https://app.example.com",
  };

  test("none means no WorkOS; complete means WorkOS's API unless the stand-in is named", () => {
    assert.equal(workosFromEnv({}), null);
    assert.deepEqual(workosFromEnv(complete), {
      clientId: CLIENT_ID,
      apiKey: "sk_test_x",
      apiUrl: "https://api.workos.com",
      sessionSecret: "x".repeat(32),
      webOrigin: "https://app.example.com",
      signUpAllow: [],
    });
    assert.deepEqual(
      workosFromEnv({ ...complete, HUB_SIGNUP_ALLOW: " Owner@Oryxa.in, oryxa.in ," })?.signUpAllow,
      ["owner@oryxa.in", "oryxa.in"],
    );
    assert.deepEqual(workosFromEnv({ ...complete, HUB_SIGNUP_ALLOW: "*" })?.signUpAllow, ["*"]);
    assert.deepEqual(workosFromEnv({ ...complete, HUB_SIGNUP_ALLOW: " * " })?.signUpAllow, ["*"]);
    assert.equal(
      workosFromEnv({ ...complete, WORKOS_API_URL: "http://127.0.0.1:4100" })?.apiUrl,
      "http://127.0.0.1:4100",
    );
  });

  test("anything missing or malformed stops start-up, naming the setting", () => {
    for (const [name, value, message] of [
      ["WORKOS_API_KEY", "", /WORKOS_API_KEY is not set/],
      ["HUB_SESSION_SECRET", "", /HUB_SESSION_SECRET is not set/],
      ["HUB_SESSION_SECRET", "short", /HUB_SESSION_SECRET/],
      ["HUB_WEB_ORIGIN", "", /HUB_WEB_ORIGIN is not set/],
      ["HUB_WEB_ORIGIN", "https://app.example.com/path", /HUB_WEB_ORIGIN/],
      ["HUB_WEB_ORIGIN", "http://app.example.com", /HUB_WEB_ORIGIN must be https/],
      ["WORKOS_CLIENT_ID", "client_x/../../evil", /WORKOS_CLIENT_ID/],
      ["WORKOS_API_URL", "http://workos.evil.test", /WORKOS_API_URL must be https/],
      ["WORKOS_API_URL", "not a url", /WORKOS_API_URL is not a URL/],
      ["HUB_SIGNUP_ALLOW", "*.oryxa.in", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "*.example.com", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "*@example.com", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "a*@example.com", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "*, example.com", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "example.com, *", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "*, *", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "*,", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "**", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "oryxa", /HUB_SIGNUP_ALLOW/],
      ["HUB_SIGNUP_ALLOW", "a b@oryxa.in", /HUB_SIGNUP_ALLOW/],
    ] as const) {
      assert.throws(
        () => workosFromEnv({ ...complete, [name]: value }),
        message,
        `${name}=${value}`,
      );
    }
  });
});

describe("a signed-in person", needsDatabase, () => {
  let db: HubDatabase;
  before(async () => {
    db = await freshHubDatabase();
  });
  after(() => db?.drop());

  async function signIn(claims: JWTPayload, extra: Record<string, string> = {}) {
    const req = new Request("http://127.0.0.1:3000/eve/v1/session", {
      method: "POST",
      headers: { cookie: await cookie(await token(claims)), origin: WEB, ...extra },
      body: JSON.stringify({ org_id: "x", person_id: "x", role: "owner", principalId: "x" }),
    });
    const result = await walk(req);
    assert.ok(!(result instanceof Response), `refused with ${(result as Response).status}`);
    return result;
  }

  const count = async (sql: string) =>
    Number((await db.superuser<{ n: string }>(`select count(*) as n from ${sql}`))[0]?.n);

  test("the first request creates the organization, the person and their main agent; the next finds them", async () => {
    const first = await signIn({ org_id: "org_01NEW", sub: "user_01NEW" });
    assert.equal(first.principalType, "user");
    assert.equal(first.authenticator, "workos");
    assert.equal(first.principalId, first.attributes.person_id);
    assert.equal(first.attributes.role, "owner");
    const { org_id: orgId, person_id: personId } = first.attributes;
    assert.equal(
      await count(`workos_org where workos_org_id = 'org_01NEW' and org_id = '${orgId}'`),
      1,
    );
    assert.equal(
      await count(
        `identity where person_id = '${personId}' and issuer = 'workos:org_01NEW' and subject = 'user_01NEW'`,
      ),
      1,
    );
    assert.equal(await count(`agent where person_id = '${personId}' and kind = 'main'`), 1);
    assert.deepEqual(await signIn({ org_id: "org_01NEW", sub: "user_01NEW" }), first);
  });

  test("nothing but the sealed session decides who is calling", async () => {
    const honest = await signIn({ org_id: "org_01HDR", sub: "user_01HDR" });
    const forged = await signIn(
      { org_id: "org_01HDR", sub: "user_01HDR" },
      { "x-org-id": "someone-else", "x-person-id": "someone-else", authorization: "Bearer x" },
    );
    assert.deepEqual(forged, honest);
  });

  test("the next person from the organization joins it as a member", async () => {
    const owner = await signIn({ org_id: "org_01TEAM", sub: "user_01OWNER" });
    const member = await signIn({ org_id: "org_01TEAM", sub: "user_01MEMBER" });
    assert.equal(member.attributes.org_id, owner.attributes.org_id);
    assert.equal(member.attributes.role, "member");
  });

  test("first requests arriving together create one organization, one person and one main agent", async () => {
    const orgs = await count("org");
    const results = await Promise.all(
      Array.from({ length: 8 }, () => signIn({ org_id: "org_01RACE", sub: "user_01RACE" })),
    );
    assert.equal(new Set(results.map((r) => r.principalId)).size, 1);
    const orgId = results[0]?.attributes.org_id;
    assert.equal(await count("org"), orgs + 1);
    assert.equal(await count(`person where org_id = '${orgId}'`), 1);
    assert.equal(await count(`agent where org_id = '${orgId}'`), 1);
  });

  test("two new people from one new organization at once: one owner, one member", async () => {
    const results = await Promise.all(
      ["user_01X", "user_01Y", "user_01X", "user_01Y"].map((sub) =>
        signIn({ org_id: "org_01PAIR", sub }),
      ),
    );
    assert.equal(new Set(results.map((r) => r.attributes.org_id)).size, 1);
    const roles = new Map(results.map((r) => [r.principalId, r.attributes.role]));
    assert.deepEqual([...roles.values()].sort(), ["member", "owner"]);
  });

  test("a removed person is refused, and not created again", async () => {
    const gone = await signIn({ org_id: "org_01GONE", sub: "user_01GONE" });
    const orgId = gone.attributes.org_id as string;
    await transaction({ orgId, personId: null }, (query) =>
      query("update person set removed_at = now() where id = $1", [gone.principalId]),
    );
    const again = request(await cookie(await token({ org_id: "org_01GONE", sub: "user_01GONE" })));
    assert.equal(await status(again), 403);
    assert.equal(await count(`person where org_id = '${orgId}'`), 1);
  });
});
