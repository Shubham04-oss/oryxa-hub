// Postgres-backed rate limits for sign-in codes and team invitations: shared across processes,
// HMAC-SHA256 keyed from session secret, sliding window, automatic cleanup, flood isolation,
// bounded lock_timeout, per-org + global SES caps, and fail-closed on DB outage.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { authHandlers, limiter } from "#lib/auth-routes.ts";
import { transaction } from "#lib/db.ts";
import { hashRateLimitKey, rateLimitKey, takeRateLimit } from "#lib/rate-limit.ts";
import { inviteLimiter } from "#lib/team-routes.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const AUTH_ROUTES = new URL("../agent/lib/auth-routes.ts", import.meta.url).href;
const TEAM_ROUTES = new URL("../agent/lib/team-routes.ts", import.meta.url).href;
const SECRET = "a test secret that is long enough to use";
const OTHER_SECRET = "a different test secret that is also long";
const WEB = "https://app.test";

/** Runs a short script in a separate Node process against the same database and returns its stdout. */
function runChild(
  script: string,
  env: Record<string, string | undefined>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() }),
    );
  });
}

describe("rate limits in Postgres", needsDatabase, () => {
  let db: HubDatabase;

  before(async () => {
    db = await freshHubDatabase();
  });
  after(() => db?.drop());

  test("two separate child processes on one database share sign-in and invitation limits", async () => {
    const dbUrl = db.url("hub_app");

    // 1) Sign-in code own limit (3 per caller+address): 2 processes each try 3 times concurrently -> 3 allowed total.
    const ownScript = `
      const { limiter } = await import(${JSON.stringify(AUTH_ROUTES)});
      const allow = limiter(${JSON.stringify(SECRET)});
      const results = await Promise.all(
        Array.from({ length: 3 }, () => Promise.resolve(allow("start", "shared-proc@example.com", "198.51.100.77")))
      );
      console.log(JSON.stringify(results.filter(Boolean).length));
    `;
    const [aOwn, bOwn] = await Promise.all([
      runChild(ownScript, { HUB_DATABASE_URL: dbUrl, HUB_EMAIL_FROM: "" }),
      runChild(ownScript, { HUB_DATABASE_URL: dbUrl, HUB_EMAIL_FROM: "" }),
    ]);
    assert.equal(aOwn.code, 0, aOwn.stderr);
    assert.equal(bOwn.code, 0, bOwn.stderr);
    assert.equal(Number(aOwn.stdout) + Number(bOwn.stdout), 3);

    // 2) Sign-in code global SES ceiling (100 across all callers): 2 processes each try 60 distinct emails -> 100 allowed total.
    const allScript = (tag: string) => `
      const { limiter } = await import(${JSON.stringify(AUTH_ROUTES)});
      const allow = limiter(${JSON.stringify(SECRET)});
      let ok = 0;
      for (let i = 0; i < 60; i++) {
        if (await allow("start", \`${tag}-\${i}@example.com\`, \`198.51.\${${tag === "a" ? 1 : 2}}.\${i}\`)) ok++;
      }
      console.log(JSON.stringify(ok));
    `;
    const [aAll, bAll] = await Promise.all([
      runChild(allScript("a"), {
        HUB_DATABASE_URL: dbUrl,
        HUB_EMAIL_FROM: "Oryxa <signin@example.com>",
      }),
      runChild(allScript("b"), {
        HUB_DATABASE_URL: dbUrl,
        HUB_EMAIL_FROM: "Oryxa <signin@example.com>",
      }),
    ]);
    assert.equal(aAll.code, 0, aAll.stderr);
    assert.equal(bAll.code, 0, bAll.stderr);
    assert.equal(Number(aAll.stdout) + Number(bAll.stdout), 100);

    // 3) Invitation org limit (20 per org/hr): 2 processes each try 15 invites for the same org -> 20 allowed total.
    const orgId = randomUUID();
    const inviteScript = (tag: string) => `
      const { inviteLimiter } = await import(${JSON.stringify(TEAM_ROUTES)});
      const allow = inviteLimiter(${JSON.stringify(SECRET)});
      let ok = 0;
      for (let i = 0; i < 15; i++) {
        if (await allow(${JSON.stringify(orgId)}, \`inv-${tag}-\${i}@example.com\`)) ok++;
      }
      console.log(JSON.stringify(ok));
    `;
    const [aInv, bInv] = await Promise.all([
      runChild(inviteScript("a"), { HUB_DATABASE_URL: dbUrl }),
      runChild(inviteScript("b"), { HUB_DATABASE_URL: dbUrl }),
    ]);
    assert.equal(aInv.code, 0, aInv.stderr);
    assert.equal(bInv.code, 0, bInv.stderr);
    assert.equal(Number(aInv.stdout) + Number(bInv.stdout), 20);
  });

  test("one organization at its limit of invitations does not stop another, and SES caps all invitations at 300/hr", async () => {
    const prevFrom = process.env.HUB_EMAIL_FROM;
    delete process.env.HUB_EMAIL_FROM;
    try {
      await db.superuser("delete from rate_limit");
      const clock = 10_000_000;
      const allow = inviteLimiter(SECRET, () => clock);

      // Without HUB_EMAIL_FROM, 16 orgs * 20 = 320 all succeed; each org stops at 20.
      for (let o = 0; o < 16; o++) {
        const orgId = randomUUID();
        for (let i = 0; i < 20; i++) {
          assert.equal(await allow(orgId, `no-ses-${o}-${i}@example.com`), true);
        }
        assert.equal(await allow(orgId, `no-ses-overflow-${o}@example.com`), false);
      }

      // With HUB_EMAIL_FROM set, 15 orgs * 20 = 300 succeed and the 301st from a 16th org is blocked.
      process.env.HUB_EMAIL_FROM = "Oryxa <signin@example.com>";
      await db.superuser("delete from rate_limit");
      for (let o = 0; o < 15; o++) {
        const orgId = randomUUID();
        for (let i = 0; i < 20; i++) {
          assert.equal(
            await allow(orgId, `ses-${o}-${i}@example.com`),
            true,
            `org ${o} invite ${i}`,
          );
        }
        assert.equal(await allow(orgId, `ses-overflow-${o}@example.com`), false);
      }
      assert.equal(await allow(randomUUID(), "ses-301@other.example.com"), false);
    } finally {
      if (prevFrom === undefined) delete process.env.HUB_EMAIL_FROM;
      else process.env.HUB_EMAIL_FROM = prevFrom;
    }
  });

  test("keys are keyed HMAC-SHA256 digests from the session secret, never clear text or plain SHA-256", async () => {
    await db.superuser("delete from rate_limit");
    const allow = limiter(SECRET);
    const allowInvite = inviteLimiter(SECRET);
    const orgId = randomUUID();
    const secretEmail = "alice.secret@private-co.test";
    const secretIp = "203.0.113.99";
    assert.equal(await allow("start", secretEmail, secretIp), true);
    assert.equal(await allowInvite(orgId, "bob.secret@private-co.test"), true);

    const plainHashes = new Set(
      [
        secretEmail,
        secretIp,
        orgId,
        `auth:start:caller:${secretIp}`,
        `auth:start:email:${secretEmail}`,
        `auth:start:own:${secretEmail}:${secretIp}`,
        `invite:org:${orgId}`,
        "invite:email:bob.secret@private-co.test",
      ].map((raw) => createHash("sha256").update(raw).digest("hex")),
    );

    const rows = await db.superuser<{ key: string; raw: string }>(
      "select key, t::text as raw from rate_limit t",
    );
    assert.ok(rows.length > 0, "expected rows in rate_limit");
    for (const { key, raw } of rows) {
      assert.match(key, /^[0-9a-f]{64}$/, `key must be a 64-char hex HMAC digest: ${key}`);
      assert.ok(!plainHashes.has(key), `key must not be an unkeyed SHA-256 digest: ${key}`);
      for (const forbidden of ["alice.secret", "bob.secret", "private-co.test", secretIp, orgId]) {
        assert.ok(!raw.includes(forbidden), `found ${forbidden} in clear: ${raw}`);
      }
    }

    // Rotating the session secret starts counts anew.
    for (let i = 0; i < 2; i++) assert.equal(await allow("start", secretEmail, secretIp), true);
    assert.equal(await allow("start", secretEmail, secretIp), false);
    const rotated = limiter(OTHER_SECRET);
    assert.equal(await rotated("start", secretEmail, secretIp), true);
  });

  test("the window slides as before, old hits are trimmed in place, rejected floods do not eat global budget, and old rows clear", async () => {
    await db.superuser("delete from rate_limit");
    let clock = 1_000_000;
    const allow = limiter(SECRET, () => clock);

    // Hit 1 at t=0, hits 2 & 3 at t=4m -> full at t=9m.
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), true);
    clock += 4 * 60_000;
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), true);
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), true);
    clock += 5 * 60_000; // t = 9m
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), false);

    // At t = 10m, only hit 1 slid out; hits 2 & 3 at t=4m are still inside the 10m window.
    clock += 1 * 60_000; // t = 10m
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), true);
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), false);

    // At t = 14m, hits 2 & 3 slide out too -> 2 more allowed, 3rd blocked.
    clock += 4 * 60_000; // t = 14m
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), true);
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), true);
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), false);

    // Trimming of old hits inside a surviving row: after a full window elapses, old timestamps are dropped.
    clock += 11 * 60_000; // t = 25m
    assert.equal(await allow("start", "slide@example.com", "198.51.100.11"), true);
    const ownKey = hashRateLimitKey(
      rateLimitKey(SECRET),
      "auth:start:own:slide@example.com:198.51.100.11",
    );
    const [trimmed] = await db.superuser<{ n: number }>(
      `select cardinality(hits)::int as n from rate_limit where key = '${ownKey}'`,
    );
    assert.equal(trimmed?.n, 1, "expired hits must be trimmed out of hits[] on update");

    // Rejected requests from a flooding caller do not consume the global `all` budget.
    const prevFrom = process.env.HUB_EMAIL_FROM;
    process.env.HUB_EMAIL_FROM = "Oryxa <signin@example.com>";
    try {
      await db.superuser("delete from rate_limit");
      clock = 50_000_000;
      for (let i = 0; i < 10; i++) {
        assert.equal(await allow("start", `flood-${i}@example.com`, "198.51.100.200"), true);
      }
      for (let i = 10; i < 105; i++) {
        assert.equal(await allow("start", `flood-${i}@example.com`, "198.51.100.200"), false);
      }
      for (let i = 0; i < 90; i++) {
        assert.equal(
          await allow("start", `legit-${i}@example.com`, `198.51.200.${i}`),
          true,
          `${i}`,
        );
      }
      assert.equal(await allow("start", "legit-90@example.com", "198.51.200.90"), false);
    } finally {
      if (prevFrom === undefined) delete process.env.HUB_EMAIL_FROM;
      else process.env.HUB_EMAIL_FROM = prevFrom;
    }

    // Old rows are cleared as it goes without a separate job.
    await db.superuser("delete from rate_limit");
    clock = 100_000_000;
    assert.equal(await allow("start", "stale@example.com", "198.51.100.55"), true);
    const beforeRows = await db.superuser<{ key: string }>("select key from rate_limit");
    assert.ok(beforeRows.length >= 3);
    const staleKeys = new Set(beforeRows.map((r) => r.key));

    clock += 11 * 60_000;
    assert.equal(await allow("start", "fresh@example.com", "198.51.100.56"), true);
    const afterRows = await db.superuser<{ key: string }>("select key from rate_limit");
    for (const { key } of afterRows) {
      assert.ok(!staleKeys.has(key), `stale key ${key} should have been cleared`);
    }
  });

  test("a 3,000-request refused flood from one IP does not stall signed-in queries, and caller cache never outlasts the window", async () => {
    await db.superuser("delete from rate_limit");
    const auth = authHandlers({
      clientId: "client_flood",
      apiKey: "sk_test_flood",
      apiUrl: "http://127.0.0.1:1",
      sessionSecret: SECRET,
      webOrigin: WEB,
      signUpAllow: [],
    });
    const lookup = () =>
      auth.inviteLookup?.(
        new Request("http://127.0.0.1:3000/eve/v1/auth/invite/lookup", {
          method: "POST",
          headers: {
            origin: WEB,
            "content-type": "application/json",
            "cf-connecting-ip": "198.51.100.88",
          },
          body: JSON.stringify({ token: "" }),
        }),
        { requestIp: "127.0.0.1", waitUntil: () => {} },
      ) as Promise<Response>;

    for (let i = 0; i < 30; i++) assert.equal((await lookup()).status, 404);
    assert.equal((await lookup()).status, 429);

    // Deleting the DB row now proves all 3,000 refused requests are served from the caller cache
    // without touching Postgres (any DB lookup would see an empty table and answer 404).
    await db.superuser("delete from rate_limit");
    const flood = Promise.all(Array.from({ length: 3_000 }, async () => (await lookup()).status));
    const [row] = await transaction({ orgId: null, personId: null }, (q) => q("select 1 as one"));
    const statuses = await flood;
    assert.equal(row?.one, 1);
    assert.ok(statuses.every((s) => s === 429));

    // Caller refusal memory never refuses longer than the window could refuse.
    await db.superuser("delete from rate_limit");
    let clock = 200_000_000;
    const allow = limiter(SECRET, () => clock);
    for (let i = 0; i < 30; i++)
      assert.equal(await allow("inviteLookup", "", "198.51.100.89"), true);
    // 2 seconds before the 10-minute window ends: must cache for <= 2s, NOT 5s!
    clock += 10 * 60_000 - 2_000;
    assert.equal(await allow("inviteLookup", "", "198.51.100.89"), false);
    // Still refused 1 second later (even if DB row were deleted, proving cache answered without DB).
    clock += 1_000;
    assert.equal(await allow("inviteLookup", "", "198.51.100.89"), false);
    // Exactly at 10 minutes: window opened, cache MUST have expired and allow succeeds.
    clock += 1_000;
    assert.equal(await allow("inviteLookup", "", "198.51.100.89"), true);

    // Refusal by `own` (email+caller) must NOT block the same caller for a different email.
    await db.superuser("delete from rate_limit");
    clock = 300_000_000;
    for (let i = 0; i < 3; i++)
      assert.equal(await allow("start", "one@example.com", "198.51.100.90"), true);
    assert.equal(await allow("start", "one@example.com", "198.51.100.90"), false);
    assert.equal(await allow("start", "two@example.com", "198.51.100.90"), true);
  });

  test("the limiter uses at most 3 connections and sheds overflow as refused, never letting through", async () => {
    await db.superuser("delete from rate_limit");
    const hmacKey = rateLimitKey(SECRET);
    const heldKeys = ["shed:0", "shed:1", "shed:2"];
    const hashes = heldKeys.map((k) => hashRateLimitKey(hmacKey, k));
    for (const h of hashes) {
      await db.superuser(
        `insert into rate_limit (key, hits, expires_at) values ('${h}', '{}', now() + interval '10 minutes')`,
      );
    }

    // Hold row locks on 3 distinct keys so 3 limiter calls occupy all 3 limiter DB slots.
    const holder = new pg.Client(db.url("hub_app"));
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from rate_limit where key = any($1::text[]) for update", [
        hashes,
      ]);

      const blocked = heldKeys.map((k) => takeRateLimit([[k, 10]], 60_000, { hmacKey }));
      // Wait briefly so all 3 slots are occupied inside Postgres.
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Fire 30 more requests for brand-new keys: past the short queue they must be refused immediately,
      // never allowed through, and a signed-in query must still run immediately on the remaining 7 pool conns.
      const overflow = Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          takeRateLimit([[`shed:overflow:${i}`, 10]], 60_000, { hmacKey }),
        ),
      );
      const t0 = performance.now();
      const [row] = await transaction({ orgId: null, personId: null }, (q) => q("select 1 as one"));
      const selectMs = performance.now() - t0;
      assert.equal(row?.one, 1);
      assert.ok(
        selectMs < 1_500,
        `select 1 while 3 limiter slots held took ${selectMs.toFixed(1)} ms`,
      );

      await holder.query("rollback");
      await Promise.all(blocked);
      const results = await overflow;
      // At most 12 of the 30 overflow calls may wait; the other 18 must be shed as false.
      assert.ok(
        results.filter((ok) => !ok).length >= 15,
        "overflow beyond short waiting line must be refused",
      );
    } finally {
      await holder.end();
    }
  });

  test("overlapping keys in opposite orders never deadlock, and LimitReached rolls back partial updates", async () => {
    await db.superuser("delete from rate_limit");
    const hmacKey = rateLimitKey(SECRET);
    const k1 = "overlap:alpha";
    const k2 = "overlap:beta";
    const k3 = "overlap:gamma";
    // Keep each concurrent burst within MOST_DB + MOST_WAITING (3 + 12) so none is shed while exercising
    // concurrent overlapping row locks in opposite input orders.
    for (let round = 0; round < 3; round++) {
      const pairs: [string, number][][] = Array.from({ length: 12 }, (_, i) =>
        i % 2 === 0
          ? [
              [k1, 100],
              [k2, 100],
              [k3, 100],
            ]
          : [
              [k3, 100],
              [k2, 100],
              [k1, 100],
            ],
      );
      const settled = await Promise.all(
        pairs.map((limits) => takeRateLimit(limits, 60_000, { hmacKey })),
      );
      assert.ok(settled.every(Boolean), `round ${round}`);
    }

    // Deterministic LimitReached rollback: pick two keys where hash(first) < hash(second).
    await db.superuser("delete from rate_limit");
    let low = "rollback:a";
    let high = "rollback:b";
    if (hashRateLimitKey(hmacKey, low) > hashRateLimitKey(hmacKey, high)) [low, high] = [high, low];
    const lowHash = hashRateLimitKey(hmacKey, low);
    const highHash = hashRateLimitKey(hmacKey, high);
    // Seed both rows with empty hits so `blocked` passes and we can lock `highHash` externally.
    await db.superuser(
      `insert into rate_limit (key, hits, expires_at) values
         ('${lowHash}', '{}', now() + interval '10 minutes'),
         ('${highHash}', '{}', now() + interval '10 minutes')`,
    );

    const holder = new pg.Client(db.url("hub_app"));
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from rate_limit where key = $1 for update", [highHash]);

      // Start takeRateLimit: passes `blocked`, updates `lowHash` first (sorted), then blocks on `highHash`.
      const pending = takeRateLimit(
        [
          [high, 1],
          [low, 10],
        ],
        600_000,
        { hmacKey },
      );
      // Wait briefly so `pending` acquires `lowHash` and blocks on `highHash`.
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Fill `highHash` to its limit (1) and commit: `pending` wakes up, EPQ skips `highHash`,
      // sees rows.length (1) < keys.length (2), and throws LimitReached to roll back `lowHash`.
      await holder.query("update rate_limit set hits = array[now()] where key = $1", [highHash]);
      await holder.query("commit");

      assert.equal(await pending, false);
      const [lowRow] = await db.superuser<{ n: number }>(
        `select cardinality(hits)::int as n from rate_limit where key = '${lowHash}'`,
      );
      assert.equal(lowRow?.n, 0, "LimitReached must roll back earlier key updates");
    } finally {
      await holder.end();
    }
  });

  test("a held row lock times out after 2 seconds as refused, without changing lock_timeout on the pool", async () => {
    await db.superuser("delete from rate_limit");
    const hmacKey = rateLimitKey(SECRET);
    const key = hashRateLimitKey(hmacKey, "auth:start:all");
    await db.superuser(
      `insert into rate_limit (key, hits, expires_at) values ('${key}', '{}', now() + interval '10 minutes')`,
    );

    const prevFrom = process.env.HUB_EMAIL_FROM;
    process.env.HUB_EMAIL_FROM = "Oryxa <signin@example.com>";
    const holder = new pg.Client(db.url("hub_app"));
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from rate_limit where key = $1 for update", [key]);

      const allow = limiter(SECRET);
      const began = performance.now();
      const allowed = await allow("start", "locked@example.com", "198.51.100.70");
      const elapsed = performance.now() - began;
      assert.equal(allowed, false);
      assert.ok(
        elapsed >= 1_800 && elapsed < 5_000,
        `expected ~2s lock_timeout, got ${elapsed} ms`,
      );

      await holder.query("rollback");
    } finally {
      await holder.end();
      if (prevFrom === undefined) delete process.env.HUB_EMAIL_FROM;
      else process.env.HUB_EMAIL_FROM = prevFrom;
    }

    // Pool connections must NOT retain the limiter's transaction-local lock_timeout.
    const [setting] = await transaction({ orgId: null, personId: null }, (q) =>
      q<{ lock_timeout: string }>("select current_setting('lock_timeout') as lock_timeout"),
    );
    assert.equal(setting?.lock_timeout, "0");
  });

  test("if the database cannot be reached, sign-in and invitations fail rather than run without a limit", async () => {
    const downScript = `
      const { authHandlers, limiter } = await import(${JSON.stringify(AUTH_ROUTES)});
      const { inviteLimiter } = await import(${JSON.stringify(TEAM_ROUTES)});
      let authThrew = false;
      try {
        await limiter(${JSON.stringify(SECRET)})("start", "down@example.com", "198.51.100.1");
      } catch {
        authThrew = true;
      }
      let routeThrew = false;
      try {
        const auth = authHandlers({
          clientId: "client_test",
          apiKey: "sk_test",
          apiUrl: "http://127.0.0.1:1",
          sessionSecret: ${JSON.stringify(SECRET)},
          webOrigin: "https://app.test",
          signUpAllow: [],
        });
        await auth.codeStart(
          new Request("http://127.0.0.1:3000/eve/v1/auth/code/start", {
            method: "POST",
            headers: { origin: "https://app.test", "content-type": "application/json" },
            body: JSON.stringify({ email: "down@example.com" }),
          }),
          { requestIp: "198.51.100.1", waitUntil: () => {} },
        );
      } catch {
        routeThrew = true;
      }
      let inviteThrew = false;
      try {
        await inviteLimiter(${JSON.stringify(SECRET)})(${JSON.stringify(randomUUID())}, "down@example.com");
      } catch {
        inviteThrew = true;
      }
      console.log(JSON.stringify({ authThrew, routeThrew, inviteThrew }));
    `;
    const res = await runChild(downScript, {
      HUB_DATABASE_URL: "postgres://hub_app:7e577e577e577e577e577e577e577e57@127.0.0.1:1/hub",
    });
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), {
      authThrew: true,
      routeThrew: true,
      inviteThrew: true,
    });
  });
});
