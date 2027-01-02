// Postgres-backed rate limits for sign-in codes and team invitations: shared across processes,
// hashed keys only, sliding window, automatic cleanup, per-org invite fairness, and fail-closed on DB outage.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { limiter } from "#lib/auth-routes.ts";
import { inviteLimiter } from "#lib/team-routes.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const AUTH_ROUTES = new URL("../agent/lib/auth-routes.ts", import.meta.url).href;
const TEAM_ROUTES = new URL("../agent/lib/team-routes.ts", import.meta.url).href;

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
      const allow = limiter();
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
      const allow = limiter();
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
      const allow = inviteLimiter();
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

  test("one organization at its limit of invitations does not stop another, even past 100 total with SES on", async () => {
    const prevFrom = process.env.HUB_EMAIL_FROM;
    process.env.HUB_EMAIL_FROM = "Oryxa <signin@example.com>";
    try {
      const clock = 10_000_000;
      const allow = inviteLimiter(() => clock);
      const orgs = Array.from({ length: 6 }, () => randomUUID());
      for (const [o, orgId] of orgs.entries()) {
        for (let i = 0; i < 20; i++) {
          assert.equal(
            await allow(orgId, `member-${o}-${i}@example.com`),
            true,
            `org ${o} invite ${i}`,
          );
        }
        assert.equal(
          await allow(orgId, `overflow-${o}@example.com`),
          false,
          `org ${o} 21st blocked`,
        );
      }
      // A 7th organization is completely unaffected after 120 invitations across 6 other orgs.
      assert.equal(await allow(randomUUID(), "fresh@other.example.com"), true);
    } finally {
      if (prevFrom === undefined) delete process.env.HUB_EMAIL_FROM;
      else process.env.HUB_EMAIL_FROM = prevFrom;
    }
  });

  test("no address, name, org id or IP is stored in rate_limit in clear", async () => {
    const allow = limiter();
    const allowInvite = inviteLimiter();
    const orgId = randomUUID();
    const secretEmail = "alice.secret@private-co.test";
    const secretIp = "203.0.113.99";
    assert.equal(await allow("start", secretEmail, secretIp), true);
    assert.equal(await allowInvite(orgId, "bob.secret@private-co.test"), true);

    const rows = await db.superuser<{ key: string; raw: string }>(
      "select key, t::text as raw from rate_limit t",
    );
    assert.ok(rows.length > 0, "expected rows in rate_limit");
    for (const { key, raw } of rows) {
      assert.match(key, /^[0-9a-f]{64}$/, `key must be a SHA-256 hex digest: ${key}`);
      for (const forbidden of [
        "alice.secret",
        "bob.secret",
        "private-co.test",
        secretIp,
        orgId,
        "shared-proc",
      ]) {
        assert.ok(!raw.includes(forbidden), `found ${forbidden} in clear: ${raw}`);
      }
    }
  });

  test("the window slides as before, rejected floods do not eat global budget, and old rows clear as it goes", async () => {
    await db.superuser("delete from rate_limit");
    let clock = 1_000_000;
    const allow = limiter(() => clock);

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

    // Rejected requests from a flooding caller do not consume the global `all` budget.
    const prevFrom = process.env.HUB_EMAIL_FROM;
    process.env.HUB_EMAIL_FROM = "Oryxa <signin@example.com>";
    try {
      await db.superuser("delete from rate_limit");
      clock = 50_000_000;
      for (let i = 0; i < 10; i++) {
        assert.equal(await allow("start", `flood-${i}@example.com`, "198.51.100.200"), true);
      }
      // 95 more attempts from the same blocked caller must NOT eat the remaining 90 of `all`.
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

  test("if the database cannot be reached, sign-in and invitations fail rather than run without a limit", async () => {
    const downScript = `
      const { authHandlers, limiter } = await import(${JSON.stringify(AUTH_ROUTES)});
      const { inviteLimiter } = await import(${JSON.stringify(TEAM_ROUTES)});
      let authThrew = false;
      try {
        await limiter()("start", "down@example.com", "198.51.100.1");
      } catch {
        authThrew = true;
      }
      let routeThrew = false;
      try {
        const auth = authHandlers({
          clientId: "client_test",
          apiKey: "sk_test",
          apiUrl: "http://127.0.0.1:1",
          sessionSecret: "a test secret that is long enough to use",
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
        await inviteLimiter()(${JSON.stringify(randomUUID())}, "down@example.com");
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
