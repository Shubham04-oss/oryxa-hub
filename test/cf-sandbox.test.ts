// End-to-end & unit security suite for PR 1: Cloudflare Sandbox Per-User VM Foundation.
// Tests vm/src/auth.ts, vm/src/crypto.ts, agent/lib/vm.ts, agent/lib/cf-sandbox.ts, and test/vm-stand-in.ts.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import type { SandboxSessionContext } from "eve/sandbox/provider";
import type { Person } from "#lib/auth-person.ts";
import {
  CloudflareSandbox,
  type CloudflareSandboxState,
  cloudflareSandboxEnvironment,
} from "#lib/cf-sandbox.ts";
import { PageRefused } from "#lib/read-page.ts";
import {
  liveTicket,
  readBoundedText,
  signControlHeaders,
  VM_MAX_READ_FILE_BYTES,
  VM_MAX_STREAM_BYTES,
  VmPageHeld,
  VmPathError,
  VmUnavailable,
  vmClient,
  vmFromEnv,
  vmIdFor,
} from "#lib/vm.ts";
import {
  checkOutboundUrl,
  extractLiveTicketProtocol,
  isPublicHost,
  MemoryJtiStore,
  mintLiveTicket,
  signControlRequest,
  verifyControlRequest,
  verifyLiveTicket,
  vmIdFor as workerVmIdFor,
} from "../vm/src/auth.ts";
import { decryptSnapshot, encryptSnapshot, SNAPSHOT_MAGIC } from "../vm/src/crypto.ts";
import { STAND_IN_SECRET, startVmStandIn } from "./vm-stand-in.ts";

const SECRET = STAND_IN_SECRET;
const OTHER_SECRET = "completely_different_secret_that_is_also_32_plus_chars";

const orgA = "0193c5a2-0000-7000-8000-000000000001";
const orgB = "0193c5a2-0000-7000-8000-000000000099";

const ada: Person = {
  orgId: orgA,
  personId: "0193c5a2-0000-7000-8000-000000000002",
  role: "owner",
};
const grace: Person = {
  orgId: orgA,
  personId: "0193c5a2-0000-7000-8000-000000000003",
  role: "member",
};
const adaInOrgB: Person = {
  orgId: orgB,
  personId: ada.personId,
  role: "owner",
};

function authOf(person: Person) {
  return {
    principalType: "user" as const,
    principalId: person.personId,
    authenticator: "workos",
    attributes: {
      org_id: person.orgId,
      person_id: person.personId,
      role: person.role,
    },
  };
}

function sandboxCtx(options: {
  sessionId?: string;
  person?: Person | null;
  steeredBy?: readonly ReturnType<typeof authOf>[];
}): SandboxSessionContext {
  const current = options.person ? authOf(options.person) : null;
  return {
    kind: "session",
    storagePath: "/tmp/test-storage",
    resolveProjectPath: (p: string) => p,
    session: {
      id: options.sessionId ?? "ses_test_01",
      turn: { id: "turn_1", sequence: 1 },
      auth: {
        current,
        initiator: current,
        ...(options.steeredBy ? { steeredBy: options.steeredBy } : {}),
      },
    },
  } as unknown as SandboxSessionContext;
}

/** Reads a ReadableStream<Uint8Array> completely into a UTF-8 string. */
async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Extracts the provider implementation from `defineSandboxProvider` environment runtime symbol. */
function providerRuntimeOf(env: object) {
  const symbol = Object.getOwnPropertySymbols(env).find(
    (s) => s.description?.includes("provider.runtime") || s.description?.includes("provider"),
  );
  // Find the runtime object holding `implementation` and `idleTimeoutMs`.
  for (const sym of Object.getOwnPropertySymbols(env)) {
    const value = (env as Record<symbol, unknown>)[sym];
    if (value && typeof value === "object" && "implementation" in value) {
      return value as {
        idleTimeoutMs: number | false;
        implementation: {
          prepare(ctx: unknown): Promise<{ version: 1 }>;
          start(
            ctx: SandboxSessionContext,
            open: { network?: "offline" | "online" } | undefined,
            artifact: { version: 1 },
          ): Promise<{
            connection: import("eve/sandbox/provider").SandboxConnection;
            state: CloudflareSandboxState;
          }>;
          resume(
            ctx: SandboxSessionContext,
            artifact: { version: 1 },
            state: CloudflareSandboxState,
          ): Promise<import("eve/sandbox/provider").SandboxConnection>;
          onSessionEnd(
            ctx: SandboxSessionContext,
            state: CloudflareSandboxState | null,
            options: {
              reason: "completed" | "expired" | "failed" | "deleted";
              signal?: AbortSignal;
            },
          ): Promise<void>;
        };
      };
    }
  }
  throw new Error(`Could not locate sandbox provider runtime symbol (${String(symbol)})`);
}

describe("vm/src/auth.ts — Control-Plane HMAC-SHA256 & Live-View JWS", () => {
  test("Node signControlHeaders and Web Crypto verifyControlRequest interoperate identically", async () => {
    const now = 1_766_563_000;
    const body = JSON.stringify({ command: "echo hi" });
    const headers = signControlHeaders({
      secret: SECRET,
      person: ada,
      method: "POST",
      path: "/v1/exec",
      body,
      timestampSec: now,
    });
    const store = new MemoryJtiStore();
    const verified = await verifyControlRequest({
      method: "POST",
      path: "/v1/exec",
      headers,
      body,
      secret: SECRET,
      nowSec: now,
      jtiStore: store,
    });
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.orgId, ada.orgId);
      assert.equal(verified.personId, ada.personId);
    }
    // vmId matches between Node and Worker implementations.
    assert.equal(vmIdFor(ada), await workerVmIdFor(ada.orgId, ada.personId));
  });

  test("rejects tampered body, path, method, orgId, personId, wrong secret, clock skew >30s, and replayed jti", async () => {
    const now = 1_766_563_000;
    const body = JSON.stringify({ path: "/workspace/a.txt" });
    const headers = await signControlRequest({
      method: "POST",
      path: "/v1/fs/read",
      orgId: ada.orgId,
      personId: ada.personId,
      body,
      secret: SECRET,
      timestampSec: now,
    });

    // Tampered body
    assert.equal(
      (
        await verifyControlRequest({
          method: "POST",
          path: "/v1/fs/read",
          headers,
          body: JSON.stringify({ path: "/workspace/b.txt" }),
          secret: SECRET,
          nowSec: now,
        })
      ).ok,
      false,
    );

    // Tampered path
    assert.equal(
      (
        await verifyControlRequest({
          method: "POST",
          path: "/v1/vm",
          headers,
          body,
          secret: SECRET,
          nowSec: now,
        })
      ).ok,
      false,
    );

    // Tampered method
    assert.equal(
      (
        await verifyControlRequest({
          method: "DELETE",
          path: "/v1/fs/read",
          headers,
          body,
          secret: SECRET,
          nowSec: now,
        })
      ).ok,
      false,
    );

    // Tampered orgId
    assert.equal(
      (
        await verifyControlRequest({
          method: "POST",
          path: "/v1/fs/read",
          headers: { ...headers, "x-oryxa-org-id": orgB },
          body,
          secret: SECRET,
          nowSec: now,
        })
      ).ok,
      false,
    );

    // Tampered personId
    assert.equal(
      (
        await verifyControlRequest({
          method: "POST",
          path: "/v1/fs/read",
          headers: { ...headers, "x-oryxa-person-id": grace.personId },
          body,
          secret: SECRET,
          nowSec: now,
        })
      ).ok,
      false,
    );

    // Wrong secret
    assert.equal(
      (
        await verifyControlRequest({
          method: "POST",
          path: "/v1/fs/read",
          headers,
          body,
          secret: OTHER_SECRET,
          nowSec: now,
        })
      ).ok,
      false,
    );

    // Exactly 30s skew is accepted; 31s in past or future is rejected.
    assert.equal(
      (
        await verifyControlRequest({
          method: "POST",
          path: "/v1/fs/read",
          headers,
          body,
          secret: SECRET,
          nowSec: now + 30,
        })
      ).ok,
      true,
    );
    const past = await verifyControlRequest({
      method: "POST",
      path: "/v1/fs/read",
      headers,
      body,
      secret: SECRET,
      nowSec: now + 31,
    });
    assert.equal(past.ok, false);
    if (!past.ok) assert.equal(past.code, "clock_skew");

    const future = await verifyControlRequest({
      method: "POST",
      path: "/v1/fs/read",
      headers,
      body,
      secret: SECRET,
      nowSec: now - 31,
    });
    assert.equal(future.ok, false);
    if (!future.ok) assert.equal(future.code, "clock_skew");

    // Replayed JTI rejected on second verification
    const store = new MemoryJtiStore();
    const first = await verifyControlRequest({
      method: "POST",
      path: "/v1/fs/read",
      headers,
      body,
      secret: SECRET,
      nowSec: now,
      jtiStore: store,
    });
    assert.equal(first.ok, true);
    const replay = await verifyControlRequest({
      method: "POST",
      path: "/v1/fs/read",
      headers,
      body,
      secret: SECRET,
      nowSec: now + 1,
      jtiStore: store,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.code, "replayed_jti");
  });

  test("live-view HKDF-SHA256 JWS validates purpose, exp <= 60s, vmId, alg, and single-use burn", async () => {
    const now = 1_766_563_000;
    const adaVmId = vmIdFor(ada);
    const graceVmId = vmIdFor(grace);

    // Ticket minted by Node agent/lib/vm.ts verifies in Web Crypto vm/src/auth.ts.
    const minted = liveTicket({ secret: SECRET }, ada, adaVmId, { nowSec: now, ttlSeconds: 60 });
    const extracted = extractLiveTicketProtocol(minted.protocol);
    assert.equal(extracted?.ticket, minted.ticket);

    const store = new MemoryJtiStore();
    const ok = await verifyLiveTicket({
      ticket: minted.ticket,
      expectedVmId: adaVmId,
      secret: SECRET,
      nowSec: now + 10,
      jtiStore: store,
    });
    assert.equal(ok.ok, true);

    // Replay of the burned JTI is refused.
    const replay = await verifyLiveTicket({
      ticket: minted.ticket,
      expectedVmId: adaVmId,
      secret: SECRET,
      nowSec: now + 11,
      jtiStore: store,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.code, "replayed_ticket");

    // Wrong vmId is refused.
    const fresh = await mintLiveTicket({
      orgId: ada.orgId,
      personId: ada.personId,
      secret: SECRET,
      nowSec: now,
      ttlSeconds: 30,
    });
    const wrongVm = await verifyLiveTicket({
      ticket: fresh.ticket,
      expectedVmId: graceVmId,
      secret: SECRET,
      nowSec: now,
    });
    assert.equal(wrongVm.ok, false);
    if (!wrongVm.ok) assert.equal(wrongVm.code, "vm_mismatch");

    // Expired ticket is refused.
    const expired = await verifyLiveTicket({
      ticket: fresh.ticket,
      expectedVmId: adaVmId,
      secret: SECRET,
      nowSec: now + 31,
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.code, "ticket_expired");

    // Minting >60s TTL is refused.
    assert.throws(
      () => liveTicket({ secret: SECRET }, ada, adaVmId, { ttlSeconds: 61 }),
      RangeError,
    );

    // Forged ticket with >60s TTL or wrong purpose (signed directly with raw key or alg=none) is refused.
    const fakeHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString(
      "base64url",
    );
    const fakePayload = Buffer.from(
      JSON.stringify({
        purpose: "live-view",
        vmId: adaVmId,
        orgId: ada.orgId,
        personId: ada.personId,
        jti: "jti_0123456789abcdef",
        iat: now,
        exp: now + 30,
      }),
    ).toString("base64url");
    const algNone = await verifyLiveTicket({
      ticket: `${fakeHeader}.${fakePayload}.${Buffer.alloc(32).toString("base64url")}`,
      expectedVmId: adaVmId,
      secret: SECRET,
      nowSec: now,
    });
    assert.equal(algNone.ok, false);
    if (!algNone.ok) assert.equal(algNone.code, "invalid_alg");

    // Ticket signed with raw master secret instead of HKDF("live-view") key is refused!
    const hs256Header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
      "base64url",
    );
    const rawSig = createHmac("sha256", SECRET)
      .update(`${hs256Header}.${fakePayload}`)
      .digest("base64url");
    const rawKeyRejected = await verifyLiveTicket({
      ticket: `${hs256Header}.${fakePayload}.${rawSig}`,
      expectedVmId: adaVmId,
      secret: SECRET,
      nowSec: now,
    });
    assert.equal(rawKeyRejected.ok, false);
    if (!rawKeyRejected.ok) assert.equal(rawKeyRejected.code, "invalid_signature");

    // Ticket with wrong purpose or >60s lifetime even when signed with the HKDF key is refused.
    const { hkdfSync } = await import("node:crypto");
    const hkdfKey = Buffer.from(hkdfSync("sha256", SECRET, "", "live-view", 32));
    for (const badClaims of [
      { purpose: "control-plane", exp: now + 30 },
      { purpose: "live-view", exp: now + 61 },
    ]) {
      const payload = Buffer.from(
        JSON.stringify({
          vmId: adaVmId,
          orgId: ada.orgId,
          personId: ada.personId,
          jti: "jti_0123456789abcdef",
          iat: now,
          ...badClaims,
        }),
      ).toString("base64url");
      const sig = createHmac("sha256", hkdfKey)
        .update(`${hs256Header}.${payload}`)
        .digest("base64url");
      const res = await verifyLiveTicket({
        ticket: `${hs256Header}.${payload}.${sig}`,
        expectedVmId: adaVmId,
        secret: SECRET,
        nowSec: now,
      });
      assert.equal(res.ok, false);
    }
  });
});

describe("vm/src/auth.ts — Outbound egress URL/IP checker", () => {
  test("blocks RFC1918, loopback, link-local, AWS metadata, non-global IPv6, hub.<domain>, and non-80/443 ports", () => {
    for (const blockedHost of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "169.254.170.2",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "[::1]",
      "fe80::1",
      "fc00::1",
      "fd00:ec2::254",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "localhost",
      "sub.localhost",
      "metadata.google.internal",
      "hub.oryxa.in",
      "api.hub.oryxa.in",
    ]) {
      assert.equal(isPublicHost(blockedHost), false, `expected ${blockedHost} to be blocked`);
    }

    assert.equal(isPublicHost("hub.acme.test", { hubDomain: "acme.test" }), false);

    for (const blockedUrl of [
      "http://127.0.0.1/",
      "http://10.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "https://hub.oryxa.in/eve/v1/health",
      "https://example.com:8443/path",
      "http://example.com:5900/",
      "https://user:pass@example.com/",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ]) {
      assert.throws(() => checkOutboundUrl(blockedUrl), `expected ${blockedUrl} to throw`);
    }
  });

  test("allows public HTTPS and HTTP URLs on standard ports 80/443", () => {
    for (const allowed of [
      "https://example.com/docs",
      "https://example.com:443/docs",
      "http://example.com/",
      "http://example.com:80/",
      "https://1.1.1.1/",
      "https://[2606:4700:4700::1111]/",
    ]) {
      const parsed = checkOutboundUrl(allowed);
      assert.ok(parsed.href.startsWith("http"), `expected ${allowed} to be allowed`);
    }
  });
});

describe("vm/src/crypto.ts — Per-user HKDF + AES-256-GCM R2 envelope encryption", () => {
  test("round-trips binary snapshot and refuses wrong purpose, wrong person, wrong org, wrong secret, or tampering", async () => {
    const plaintext = new TextEncoder().encode("chromium-cookies-and-local-storage-payload");
    const enc1 = await encryptSnapshot(
      plaintext,
      SECRET,
      ada.orgId,
      ada.personId,
      "browser-profile",
    );
    const enc2 = await encryptSnapshot(
      plaintext,
      SECRET,
      ada.orgId,
      ada.personId,
      "browser-profile",
    );

    // Envelope begins with OXV1 magic, uses random IVs, and does not contain plaintext.
    assert.deepEqual(enc1.subarray(0, 4), SNAPSHOT_MAGIC);
    assert.notDeepEqual(enc1, enc2);
    assert.equal(Buffer.from(enc1).includes("chromium-cookies"), false);

    // Round-trip succeeds for the rightful owner and purpose.
    const dec = await decryptSnapshot(enc1, SECRET, ada.orgId, ada.personId, "browser-profile");
    assert.deepEqual(dec, plaintext);

    // Wrong purpose (workspace vs browser-profile) is refused via HKDF info + AAD!
    await assert.rejects(decryptSnapshot(enc1, SECRET, ada.orgId, ada.personId, "workspace"));
    // Wrong person in same org is refused.
    await assert.rejects(
      decryptSnapshot(enc1, SECRET, grace.orgId, grace.personId, "browser-profile"),
    );
    // Same personId in different org is refused.
    await assert.rejects(
      decryptSnapshot(enc1, SECRET, adaInOrgB.orgId, adaInOrgB.personId, "browser-profile"),
    );
    // Wrong master secret is refused.
    await assert.rejects(
      decryptSnapshot(enc1, OTHER_SECRET, ada.orgId, ada.personId, "browser-profile"),
    );
    // Tampered ciphertext byte is refused.
    const tampered = new Uint8Array(enc1);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] as number) ^ 0xff;
    await assert.rejects(
      decryptSnapshot(tampered, SECRET, ada.orgId, ada.personId, "browser-profile"),
    );
    // Truncated envelope is refused.
    await assert.rejects(
      decryptSnapshot(enc1.subarray(0, 10), SECRET, ada.orgId, ada.personId, "browser-profile"),
    );
  });
});

describe("agent/lib/vm.ts & agent/lib/cf-sandbox.ts against stand-in", () => {
  let standIn: Awaited<ReturnType<typeof startVmStandIn>>;

  before(async () => {
    standIn = await startVmStandIn();
  });

  after(async () => {
    await standIn.close();
  });

  beforeEach(() => {
    standIn.state.down = false;
    standIn.calls.length = 0;
  });

  test("vmFromEnv disables cleanly when unset and validates partial or weak configs", () => {
    assert.equal(vmFromEnv({}), null);
    assert.throws(
      () => vmFromEnv({ HUB_SANDBOX_URL: "https://vm.example.com" }),
      /HUB_SANDBOX_SECRET/,
    );
    assert.throws(() => vmFromEnv({ HUB_SANDBOX_SECRET: SECRET }), /HUB_SANDBOX_URL/);
    assert.throws(
      () =>
        vmFromEnv({ HUB_SANDBOX_URL: "https://vm.example.com", HUB_SANDBOX_SECRET: "too-short" }),
      /shorter than 32/,
    );
    assert.throws(
      () => vmFromEnv({ HUB_SANDBOX_URL: "http://vm.example.com", HUB_SANDBOX_SECRET: SECRET }),
      /must be https/,
    );
    const parsed = vmFromEnv({
      HUB_SANDBOX_URL: "https://vm.example.com/ignored",
      HUB_SANDBOX_SECRET: SECRET,
      HUB_WEB_ORIGIN: "https://hub.oryxa.in",
    });
    assert.deepEqual(parsed, {
      url: "https://vm.example.com",
      secret: SECRET,
      liveOrigin: "https://hub.oryxa.in",
    });
  });

  test("cross-user and cross-org isolation across files, browser, live view, and hard wipe", async () => {
    const client = vmClient(standIn.settings);

    // Ada writes a private file and opens a browser page.
    await client.writeFile(ada, "/workspace/private.txt", "ada-only-secret");
    const page = await client.browserOpen(ada, "https://example.com/account");
    assert.equal(page.url, "https://example.com/account");

    // Grace (same org, different person) sees none of Ada's files or browser state.
    assert.equal(await client.readFile(grace, "/workspace/private.txt"), null);
    await assert.rejects(client.browserLook(grace), PageRefused);

    // Ada in Org B (different org, same personId) gets a distinct vmId and sees none of Org A's data.
    assert.notEqual(vmIdFor(ada), vmIdFor(adaInOrgB));
    assert.equal(await client.readFile(adaInOrgB, "/workspace/private.txt"), null);

    // Grace's live-view ticket cannot open Ada's /live/:vmIdA!
    const graceLive = client.browserLiveUrl(grace);
    const adaLive = client.browserLiveUrl(ada);
    assert.equal(
      new URL(adaLive.url).search,
      "",
      "live URL must never contain query string tokens",
    );

    const crossWsError = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(adaLive.url, [graceLive.protocol]);
      ws.addEventListener("open", () => {
        ws.close();
        resolve(false);
      });
      ws.addEventListener("error", () => resolve(true));
    });
    assert.equal(crossWsError, true, "Grace's ticket must be rejected for Ada's VM");

    // Query-string ticket delivery is refused.
    const queryWsError = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${adaLive.url}?ticket=${encodeURIComponent(adaLive.ticket)}`);
      ws.addEventListener("open", () => {
        ws.close();
        resolve(false);
      });
      ws.addEventListener("error", () => resolve(true));
    });
    assert.equal(queryWsError, true, "Query-string live tickets must be rejected");

    // Wiping Grace's VM and Org B's VM leaves Ada's VM untouched!
    await client.wipeVm(grace);
    await client.wipeVm(adaInOrgB);
    const adaData = await client.readFile(ada, "/workspace/private.txt");
    assert.equal(Buffer.from(adaData ?? []).toString("utf8"), "ada-only-secret");
    assert.equal((await client.browserLook(ada)).url, "https://example.com/account");

    // Cleanup Ada's VM
    await client.wipeVm(ada);
  });

  test("live-view WebSocket burns ticket once and DELETE /v1/vm closes active socket with 4003", async () => {
    const client = vmClient(standIn.settings);
    await client.writeFile(ada, "/workspace/keep.txt", "before-wipe");
    const live = client.browserLiveUrl(ada);

    // First connection with single-use ticket succeeds.
    const ws = new WebSocket(live.url, [live.protocol]);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("expected WebSocket open")), {
        once: true,
      });
    });
    assert.equal(ws.protocol, live.protocol);

    // Replaying the exact same ticket on a second connection is refused!
    const replayRejected = await new Promise<boolean>((resolve) => {
      const dup = new WebSocket(live.url, [live.protocol]);
      dup.addEventListener("open", () => {
        dup.close();
        resolve(false);
      });
      dup.addEventListener("error", () => resolve(true));
    });
    assert.equal(replayRejected, true, "Replayed live-view ticket must be rejected");

    // Hard wipe closes active live-view WebSocket with code 4003 and erases workspace.
    const closedCode = new Promise<number>((resolve) => {
      ws.addEventListener("close", (event) => resolve(event.code), { once: true });
    });
    await client.wipeVm(ada);
    assert.equal(await closedCode, 4003);
    assert.equal(await client.readFile(ada, "/workspace/keep.txt"), null);
  });

  test("browser handover enforces VmPageHeld when person holds control and blocks private URLs", async () => {
    const client = vmClient(standIn.settings);
    await client.browserOpen(ada, "https://example.com/login");
    await assert.rejects(client.browserOpen(ada, "http://169.254.169.254/latest"), PageRefused);

    const handed = await client.browserHandOver(ada, "person");
    assert.deepEqual(handed, { changed: true, control: "person" });
    assert.deepEqual(await client.browserHandOver(ada, "person"), {
      changed: false,
      control: "person",
    });

    await assert.rejects(client.browserLook(ada), VmPageHeld);
    await assert.rejects(client.browserOpen(ada, "https://example.com/next"), VmPageHeld);
    await assert.rejects(
      client.browserAct(ada, {
        site: "example.com",
        action: "click",
        role: "button",
        name: "Continue",
      }),
      VmPageHeld,
    );

    const givenBack = await client.browserHandOver(ada, "agent");
    assert.deepEqual(givenBack, { changed: true, control: "agent" });
    const acted = await client.browserAct(ada, {
      site: "example.com",
      action: "click",
      role: "button",
      name: "Continue",
    });
    assert.match(acted.text, /click:Continue/);
    await client.wipeVm(ada);
  });

  test("stand-in rejects unauthenticated or replayed RPCs and VmUnavailable leaks no secret", async () => {
    // Direct unsigned request gets 401.
    const unsigned = await fetch(`${standIn.url}/v1/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "id" }),
    });
    assert.equal(unsigned.status, 401);

    // Replaying a signed request gets 401.
    const body = JSON.stringify({ command: "echo once" });
    const headers = signControlHeaders({
      secret: SECRET,
      person: ada,
      method: "POST",
      path: "/v1/exec",
      body,
    });
    const first = await fetch(`${standIn.url}/v1/exec`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body,
    });
    assert.equal(first.status, 200);
    const second = await fetch(`${standIn.url}/v1/exec`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body,
    });
    assert.equal(second.status, 401);

    // When backend is down, VmUnavailable carries no secret material.
    standIn.state.down = true;
    const client = vmClient(standIn.settings);
    await assert.rejects(client.exec(ada, { command: "echo hi" }), (err: Error) => {
      assert.ok(err instanceof VmUnavailable);
      assert.equal(err.message.includes(SECRET), false);
      assert.equal(String(err.stack).includes(SECRET), false);
      return true;
    });
    standIn.state.down = false;
    await client.wipeVm(ada);
  });

  test("fs methods handle stat, listDir, mkdir, remove, missing files, directory reads, and path traversal", async () => {
    const client = vmClient(standIn.settings);
    await client.mkdir(ada, "/workspace/sub");
    await client.writeFile(ada, "/workspace/sub/hello.txt", "world");

    const info = await client.stat(ada, "/workspace/sub/hello.txt");
    assert.equal(info.exists, true);
    assert.equal(info.isFile, true);
    assert.equal(info.size, 5);

    const missing = await client.stat(ada, "/workspace/sub/missing.txt");
    assert.equal(missing.exists, false);

    const entries = await client.listDir(ada, "/workspace/sub");
    assert.deepEqual(
      entries.map((e) => e.name),
      ["hello.txt"],
    );

    // Directory read rejects with VmPathError, while missing file returns null.
    await assert.rejects(client.readFile(ada, "/workspace/sub"), VmPathError);
    assert.equal(await client.readFile(ada, "/workspace/nope.txt"), null);

    // Path traversal outside /workspace and /tmp/.eve is refused!
    await assert.rejects(client.readFile(ada, "/workspace/../../etc/passwd"), VmPathError);
    await assert.rejects(client.writeFile(ada, "/etc/evil", "x"), VmPathError);

    await client.remove(ada, "/workspace/sub", { recursive: true });
    assert.equal((await client.stat(ada, "/workspace/sub")).exists, false);
    await client.wipeVm(ada);
  });

  test("CloudflareSandbox defineSandboxProvider lifecycle, principal checks, streaming exec, and preservation", async () => {
    const env = cloudflareSandboxEnvironment({ settings: standIn.settings });
    const runtime = providerRuntimeOf(env);
    assert.equal(runtime.idleTimeoutMs, false);
    const { prepare, start, resume, onSessionEnd } = runtime.implementation;

    // 1. prepare() makes ZERO network calls when empty and throws when !ctx.isEmpty.
    standIn.calls.length = 0;
    const artifact = await prepare({ isEmpty: true });
    assert.deepEqual(artifact, { version: 1 });
    assert.equal(standIn.calls.length, 0, "prepare() must make zero network calls");
    await assert.rejects(prepare({ isEmpty: false }), /does not support build-time workspace/);

    // Also prove default provider prepare() works with ZERO env vars set.
    const defaultRuntime = providerRuntimeOf(
      CloudflareSandbox.environment({ idleTimeoutMs: false }),
    );
    assert.deepEqual(await defaultRuntime.implementation.prepare({ isEmpty: true }), {
      version: 1,
    });

    // 2. start() refuses unverified callers and steered turns.
    await assert.rejects(
      start(sandboxCtx({ person: null }), undefined, artifact),
      /verified signed-in person/,
    );
    await assert.rejects(
      start(sandboxCtx({ person: ada, steeredBy: [authOf(grace)] }), undefined, artifact),
      /steered turn/,
    );

    // 3. start() succeeds for verified Ada and records principal-bound state + network mode.
    const started = await start(
      sandboxCtx({ sessionId: "ses_ada_1", person: ada }),
      { network: "online" },
      artifact,
    );
    assert.deepEqual(started.state, {
      orgId: ada.orgId,
      personId: ada.personId,
      vmId: vmIdFor(ada),
      network: "online",
    });
    assert.equal(started.connection.workspaceRoot, "/workspace");

    // 4. Filesystem write/read/remove and exec (streaming stdout/stderr, AI_AGENT=eve, stdin, kill).
    await started.connection.writeFiles({
      files: [
        { path: "/workspace/note.txt", content: new TextEncoder().encode("persist-me") },
        {
          path: "/tmp/.eve/sessions/ses_ada_1/scratch.txt",
          content: new TextEncoder().encode("tmp"),
        },
      ],
    });
    const readBack = await started.connection.readFile({ path: "/workspace/note.txt" });
    assert.equal(Buffer.from(readBack as Uint8Array).toString("utf8"), "persist-me");
    assert.equal(await started.connection.readFile({ path: "/workspace/missing.txt" }), null);

    // spawn without stdin: checks AI_AGENT=eve, per-call env, stdout & stderr streaming.
    const proc = await started.connection.spawn({
      command: 'printf "%s:%s" "$AI_AGENT" "$CUSTOM_VAR"; echo "err-line" >&2',
      env: { CUSTOM_VAR: "ok" },
      workingDirectory: "/workspace",
    });
    const [out, err, status] = await Promise.all([
      readStreamText(proc.stdout),
      readStreamText(proc.stderr),
      proc.wait(),
    ]);
    assert.equal(status.exitCode, 0);
    assert.equal(out, "eve:ok");
    assert.match(err, /err-line/);

    // spawn with stdin: true streams bidirectionally live (stdout arrives BEFORE stdin closes!).
    const stdinProc = await started.connection.spawn({
      command: 'while IFS= read -r line; do printf "echo:%s\\n" "$line"; done',
      env: {},
      workingDirectory: "/workspace",
      stdin: true,
    });
    assert.ok(stdinProc.stdin, "stdin: true must provide a WritableStream");
    const writer = stdinProc.stdin.getWriter();
    const outReader = stdinProc.stdout.getReader();
    const decoder = new TextDecoder();
    await writer.write(new TextEncoder().encode("first\n"));
    const firstChunk = await outReader.read();
    assert.equal(firstChunk.done, false);
    assert.equal(decoder.decode(firstChunk.value), "echo:first\n");

    await writer.write(new TextEncoder().encode("second\n"));
    const secondChunk = await outReader.read();
    assert.equal(secondChunk.done, false);
    assert.equal(decoder.decode(secondChunk.value), "echo:second\n");

    await writer.close();
    const eofChunk = await outReader.read();
    assert.equal(eofChunk.done, true);
    outReader.releaseLock();
    const stdinStatus = await stdinProc.wait();
    assert.equal(stdinStatus.exitCode, 0);

    // spawn + kill() terminates a long-running command promptly (must not wait 30s).
    const killStart = Date.now();
    const slowProc = await started.connection.spawn({
      command: "sleep 30",
      env: {},
      workingDirectory: "/workspace",
    });
    await slowProc.kill();
    const killed = await slowProc.wait();
    assert.notEqual(killed.exitCode, 0);
    assert.ok(
      Date.now() - killStart < 5_000,
      "kill() must abort promptly without waiting for sleep",
    );

    // 5. close() releases local handles WITHOUT destroying Ada's VM or workspace!
    await started.connection.close?.();

    // 6. resume() enforces principal match and rejects steeredBy & tampered state.
    await assert.rejects(
      resume(sandboxCtx({ person: grace }), artifact, started.state),
      /principal mismatch/,
    );
    await assert.rejects(
      resume(sandboxCtx({ person: adaInOrgB }), artifact, started.state),
      /principal mismatch/,
    );
    await assert.rejects(
      resume(sandboxCtx({ person: null }), artifact, started.state),
      /verified signed-in person/,
    );
    await assert.rejects(
      resume(sandboxCtx({ person: ada, steeredBy: [authOf(grace)] }), artifact, started.state),
      /steered turn/,
    );
    await assert.rejects(
      resume(sandboxCtx({ person: ada }), artifact, { ...started.state, vmId: vmIdFor(grace) }),
      /vmId mismatch/,
    );

    // Resuming as verified Ada succeeds, preserves network: "online", and sees files written before close()!
    const resumed = await resume(
      sandboxCtx({ sessionId: "ses_ada_1", person: ada }),
      artifact,
      started.state,
    );
    const stillThere = await resumed.readFile({ path: "/workspace/note.txt" });
    assert.equal(Buffer.from(stillThere as Uint8Array).toString("utf8"), "persist-me");
    const netProc = await resumed.spawn({
      command: 'printf "%s" "$ORYXA_SANDBOX_NETWORK"',
      env: {},
      workingDirectory: "/workspace",
    });
    const [netOut, netStatus] = await Promise.all([readStreamText(netProc.stdout), netProc.wait()]);
    assert.equal(netStatus.exitCode, 0);
    assert.equal(netOut, "online", 'resume() must preserve network: "online" from saved state');
    await resumed.stop();
    await resumed.close?.();

    // 7. onSessionEnd() cleans only session temp dir while preserving Ada's shared VM & /workspace!
    await onSessionEnd(sandboxCtx({ sessionId: "ses_ada_1", person: ada }), started.state, {
      reason: "completed",
    });
    const client = vmClient(standIn.settings);
    assert.equal(
      Buffer.from((await client.readFile(ada, "/workspace/note.txt")) ?? []).toString("utf8"),
      "persist-me",
    );
    assert.equal(await client.readFile(ada, "/tmp/.eve/sessions/ses_ada_1/scratch.txt"), null);

    // 8. DELETE /v1/vm hard wipe erases workspace & VM state completely.
    await client.wipeVm(ada);
    assert.equal(await client.readFile(ada, "/workspace/note.txt"), null);
  });

  test("hub client bounds hostile oversized responses, runaway NDJSON floods, huge files, and preserves daemon timedOut output", async () => {
    // 1. readBoundedText aborts immediately when a response exceeds maxBytes (with or without Content-Length).
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64 * 1024).fill(0x41));
      },
    });
    await assert.rejects(
      readBoundedText(new Response(hugeStream, { status: 200 }), 128 * 1024),
      (err: unknown) => err instanceof VmUnavailable && err.code === "response_too_large",
    );

    // 2. Hostile VM server blasting huge JSON or infinite NDJSON frames cannot OOM vmClient.
    const hostileServer = createServer((req, res) => {
      if (req.url === "/v1/fs/read") {
        res.writeHead(200, { "content-type": "application/json" });
        // Stream 16 MiB JSON (exceeds 12 MiB RPC ceiling).
        res.write('{"contentBase64":"');
        const chunk = "A".repeat(256 * 1024);
        for (let i = 0; i < 64; i++) res.write(chunk);
        res.end('","size":1}');
        return;
      }
      if (req.url === "/v1/exec") {
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const frame = `${JSON.stringify({ stream: "stdout", data: Buffer.alloc(64 * 1024, 0x79).toString("base64") })}\n`;
        // Blast 60 frames (~5.1 MiB wire bytes) without waiting.
        let i = 0;
        const pump = () => {
          while (i < 60 && !res.destroyed) {
            i++;
            if (!res.write(frame)) {
              res.once("drain", pump);
              return;
            }
          }
          if (!res.destroyed) res.end(`${JSON.stringify({ exitCode: 0 })}\n`);
        };
        pump();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => hostileServer.listen(0, "127.0.0.1", resolve));
    const hostilePort = (hostileServer.address() as AddressInfo).port;
    const hostileClient = vmClient({ url: `http://127.0.0.1:${hostilePort}`, secret: SECRET });
    try {
      await assert.rejects(
        hostileClient.readFile(ada, "/workspace/huge.bin"),
        (err: unknown) => err instanceof VmUnavailable && err.code === "response_too_large",
      );

      const stream = await hostileClient.execStream(ada, { command: "yes" });
      const [out, status] = await Promise.all([readStreamText(stream.stdout), stream.wait()]);
      assert.equal(Buffer.byteLength(out, "utf8"), VM_MAX_STREAM_BYTES);
      assert.notEqual(status.exitCode, 0);
    } finally {
      hostileServer.closeAllConnections();
      await new Promise<void>((resolve) => hostileServer.close(() => resolve()));
    }

    // 3. Oversized file (> 8 MiB) on real stand-in maps 413 file_too_large -> VmPathError.
    const client = vmClient(standIn.settings);
    await client.exec(ada, {
      command: `python3 -c 'open("big.bin","wb").write(b"x"*(${VM_MAX_READ_FILE_BYTES}+1024))'`,
    });
    await assert.rejects(
      client.readFile(ada, "/workspace/big.bin"),
      (err: unknown) => err instanceof VmPathError && err.code === "file_too_large",
    );

    // 4. Daemon timeout returns partial stdout + timedOut: true before hub's +10s fetch abort fires.
    const timed = await client.exec(ada, {
      command: 'printf "partial-ok"; sleep 5',
      network: "online",
      timeoutMs: 250,
    });
    assert.equal(timed.timedOut, true);
    assert.equal(timed.stdout, "partial-ok");

    await client.wipeVm(ada);
  });

  test("reads back every file the computer took, whatever it hands over at once", async () => {
    const client = vmClient(standIn.settings);
    // Every byte value, and no two parts alike: a part lost, doubled or out of order shows.
    const content = Buffer.alloc(8 * 1024 * 1024);
    for (let at = 0; at < content.length; at += 4) content.writeUInt32LE((at * 40503) >>> 0, at);
    const odd = content.subarray(0, 2 * 1024 * 1024 + 1);
    const folder = "/workspace/.eve/attachments/0a1b";
    await client.writeFile(ada, `${folder}/whole.bin`, content);
    await client.writeFile(ada, `${folder}/-odd $(id) 'name'.bin`, odd);
    try {
      for (const mib of [2, 8]) {
        standIn.state.maxReadBytes = mib * 1024 * 1024;
        const whole = await client.readFile(ada, `${folder}/whole.bin`);
        assert.ok(whole && content.equals(whole), `8 MiB from a computer that hands over ${mib}`);
        const named = await client.readFile(ada, `${folder}/-odd $(id) 'name'.bin`);
        assert.ok(named && odd.equals(named), `2 MiB and a byte from one that hands over ${mib}`);
      }
    } finally {
      standIn.state.maxReadBytes = 2 * 1024 * 1024;
      await client.wipeVm(ada);
    }
  });
});
