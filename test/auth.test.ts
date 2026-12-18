import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { localDev, routeAuth } from "eve/channels/auth";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { type WorkosOptions, workosAuth, workosFromEnv } from "#lib/auth.ts";
import { transaction } from "#lib/db.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const CLIENT = "client_01TEST";
const ISSUER = `https://api.workos.com/user_management/${CLIENT}`;

type Keys = Awaited<ReturnType<typeof generateKeyPair>>;
let ours: Keys;
let theirs: Keys;
let server: Server;
let options: WorkosOptions;

// WorkOS, played locally: the discovery document and the public half of a key made for the test.
before(async () => {
  ours = await generateKeyPair("RS256");
  theirs = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(ours.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  server = createServer((request, response) => {
    const { port } = server.address() as AddressInfo;
    const body =
      request.url === "/discovery"
        ? { issuer: ISSUER, jwks_uri: `http://127.0.0.1:${port}/jwks` }
        : request.url === "/jwks"
          ? { keys: [jwk] }
          : undefined;
    response.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  options = { clientId: CLIENT, discoveryUrl: `http://127.0.0.1:${port}/discovery` };
});
after(() => server?.close());

type Signing = { key?: CryptoKey; kid?: string; issuer?: string; expires?: number | string };

/** A WorkOS-shaped access token: what AuthKit gives the web app. */
function token(claims: JWTPayload = {}, signing: Signing = {}): Promise<string> {
  return new SignJWT({ client_id: CLIENT, org_id: "org_01A", sid: "session_01", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: signing.kid ?? "k1" })
    .setIssuer(signing.issuer ?? ISSUER)
    .setSubject((claims.sub as string) ?? "user_01A")
    .setIssuedAt()
    .setExpirationTime(signing.expires ?? "5m")
    .sign(signing.key ?? ours.privateKey);
}

function request(bearer?: string, headers: Record<string, string> = {}, body?: string): Request {
  return new Request("http://127.0.0.1:3000/eve/v1/session", {
    method: "POST",
    headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers },
    body,
  });
}

/** The channel's walk, as agent/channels/eve.ts declares it. */
const walk = (req: Request, opts: WorkosOptions | null = options) =>
  routeAuth(req, [workosAuth(opts), localDev()]);

async function status(req: Request, opts?: WorkosOptions | null): Promise<number> {
  const result = await walk(req, opts);
  assert.ok(result instanceof Response, "expected a refusal");
  return result.status;
}

describe("refused before the database is reached", () => {
  test("no token: the WorkOS entry skips, and outside `eve dev` nothing else accepts", async () => {
    assert.equal(await workosAuth(options)(request()), null);
    assert.equal(await status(request()), 401);
    assert.equal(await status(request(undefined, { authorization: "Basic dTpw" })), 401);
  });

  test("a token that is not a JWT", async () => {
    assert.equal(await status(request("not-a-token")), 401);
  });

  test("an expired token", async () => {
    const expired = await token({}, { expires: Math.floor(Date.now() / 1000) - 60 });
    assert.equal(await status(request(expired)), 401);
  });

  test("a token from another issuer", async () => {
    const other = await token(
      {},
      { issuer: "https://api.workos.com/user_management/client_02OTHER" },
    );
    assert.equal(await status(request(other)), 401);
  });

  test("a token signed by another key, under our key's id or its own", async () => {
    assert.equal(await status(request(await token({}, { key: theirs.privateKey }))), 401);
    assert.equal(
      await status(request(await token({}, { key: theirs.privateKey, kid: "k2" }))),
      401,
    );
  });

  test("an unsigned token", async () => {
    const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
    const claims = { iss: ISSUER, sub: "user_01A", client_id: CLIENT, org_id: "org_01A" };
    const unsigned = `${encode({ alg: "none" })}.${encode({ ...claims, exp: Date.now() / 1000 + 300 })}.`;
    assert.equal(await status(request(unsigned)), 401);
  });

  test("a token for another WorkOS application, or for none", async () => {
    assert.equal(await status(request(await token({ client_id: "client_02OTHER" }))), 401);
    assert.equal(await status(request(await token({ client_id: undefined }))), 401);
  });

  test("a valid token with no organization", async () => {
    assert.equal(await status(request(await token({ org_id: undefined }))), 403);
    assert.equal(await status(request(await token({ org_id: "" }))), 403);
  });

  test("WorkOS cannot be reached: unavailable, not signed out", async () => {
    const down = { clientId: CLIENT, discoveryUrl: "http://127.0.0.1:1/discovery" };
    assert.equal(await status(request(await token()), down), 503);
  });

  test("WorkOS not configured: the entry skips every request", async () => {
    assert.equal(await workosAuth(null)(request(await token())), null);
    assert.equal(await status(request(await token()), null), 401);
  });

  test("under `eve dev` without WorkOS, the local stand-in caller still gets in", async () => {
    process.env.EVE_DEV = "1";
    try {
      const result = await walk(request(), null);
      assert.ok(!(result instanceof Response));
      assert.equal(result.principalType, "local-dev");
    } finally {
      delete process.env.EVE_DEV;
    }
  });

  test("the settings: none means no WorkOS; a malformed client id stops start-up", () => {
    const saved = process.env.WORKOS_CLIENT_ID;
    try {
      delete process.env.WORKOS_CLIENT_ID;
      assert.equal(workosFromEnv(), null);
      process.env.WORKOS_CLIENT_ID = CLIENT;
      assert.deepEqual(workosFromEnv(), {
        clientId: CLIENT,
        discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
      });
      process.env.WORKOS_CLIENT_ID = "client_x/../../evil";
      assert.throws(() => workosFromEnv(), /WORKOS_CLIENT_ID/);
    } finally {
      if (saved === undefined) delete process.env.WORKOS_CLIENT_ID;
      else process.env.WORKOS_CLIENT_ID = saved;
    }
  });
});

describe("a signed-in person", needsDatabase, () => {
  let db: HubDatabase;
  before(async () => {
    db = await freshHubDatabase();
  });
  after(() => db?.drop());

  async function signIn(claims: JWTPayload, req = request) {
    const result = await walk(req(await token(claims)));
    assert.ok(!(result instanceof Response), `refused with ${(result as Response).status}`);
    return result;
  }

  const count = async (sql: string) =>
    Number((await db.superuser<{ n: string }>(`select count(*) as n from ${sql}`))[0]?.n);

  test("the first sign-in creates the organization, the person and their main agent; the next finds them", async () => {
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
    assert.equal(await count(`person where id = '${personId}' and org_id = '${orgId}'`), 1);
    assert.equal(
      await count(
        `identity where person_id = '${personId}' and provider = 'workos' and issuer = 'workos:org_01NEW' and subject = 'user_01NEW'`,
      ),
      1,
    );
    assert.equal(await count(`profile where person_id = '${personId}'`), 1);
    assert.equal(
      await count(`agent where person_id = '${personId}' and kind = 'main' and permission = 'ask'`),
      1,
    );

    const again = await signIn({ org_id: "org_01NEW", sub: "user_01NEW" });
    assert.deepEqual(again, first);
    assert.equal(await count(`person where org_id = '${orgId}'`), 1);
  });

  test("nothing but the token decides who is calling", async () => {
    const honest = await signIn({ org_id: "org_01HDR", sub: "user_01HDR" });
    const forged = await signIn({ org_id: "org_01HDR", sub: "user_01HDR" }, (bearer) =>
      request(
        bearer,
        { "x-org-id": "someone-else", "x-person-id": "someone-else", "x-role": "owner" },
        JSON.stringify({ org_id: "x", person_id: "x", role: "owner", principalId: "x" }),
      ),
    );
    assert.deepEqual(forged, honest);
  });

  test("the next person from the organization joins it as a member", async () => {
    const owner = await signIn({ org_id: "org_01TEAM", sub: "user_01OWNER" });
    const member = await signIn({ org_id: "org_01TEAM", sub: "user_01MEMBER" });
    assert.equal(member.attributes.org_id, owner.attributes.org_id);
    assert.notEqual(member.principalId, owner.principalId);
    assert.equal(member.attributes.role, "member");
  });

  test("the same WorkOS user in another organization is another person there", async () => {
    const here = await signIn({ org_id: "org_01HERE", sub: "user_01BOTH" });
    const there = await signIn({ org_id: "org_01THERE", sub: "user_01BOTH" });
    assert.notEqual(there.attributes.org_id, here.attributes.org_id);
    assert.notEqual(there.principalId, here.principalId);
    assert.equal(there.attributes.role, "owner");
  });

  test("first requests arriving together create one organization, one person and one main agent", async () => {
    const orgs = await count("org");
    const results = await Promise.all(
      Array.from({ length: 8 }, () => signIn({ org_id: "org_01RACE", sub: "user_01RACE" })),
    );
    assert.equal(new Set(results.map((r) => r.principalId)).size, 1);
    const { org_id: orgId } = results[0]?.attributes ?? {};
    // The losers rolled back: no orphaned organization or person.
    assert.equal(await count("org"), orgs + 1);
    assert.equal(await count(`person where org_id = '${orgId}'`), 1);
    assert.equal(await count(`identity where org_id = '${orgId}'`), 1);
    assert.equal(await count(`profile where org_id = '${orgId}'`), 1);
    assert.equal(await count(`agent where org_id = '${orgId}'`), 1);
  });

  test("two new people from one new organization at once: one owner, one member", async () => {
    const results = await Promise.all(
      ["user_01X", "user_01Y", "user_01X", "user_01Y"].map((sub) =>
        signIn({ org_id: "org_01PAIR", sub }),
      ),
    );
    assert.equal(new Set(results.map((r) => r.attributes.org_id)).size, 1);
    assert.equal(new Set(results.map((r) => r.principalId)).size, 2);
    assert.deepEqual(
      [...new Set(results.map((r) => `${r.principalId} ${r.attributes.role}`))]
        .map((line) => line.split(" ")[1])
        .sort(),
      ["member", "owner"],
    );
    assert.equal(await count(`workos_org where workos_org_id = 'org_01PAIR'`), 1);
  });

  test("a removed person is refused, and not created again", async () => {
    const gone = await signIn({ org_id: "org_01GONE", sub: "user_01GONE" });
    const orgId = gone.attributes.org_id as string;
    await transaction({ orgId, personId: null }, (query) =>
      query("update person set removed_at = now() where id = $1", [gone.principalId]),
    );
    assert.equal(
      await status(request(await token({ org_id: "org_01GONE", sub: "user_01GONE" }))),
      403,
    );
    assert.equal(await count(`person where org_id = '${orgId}'`), 1);
  });
});
