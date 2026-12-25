// Unit tests for vm/src/user-vm.ts (UserVm Durable Object + @cloudflare/containers Container):
// - Concurrent cold-boot serialization: simultaneous requests share ONE container boot, ONE
//   DAEMON_TOKEN, and ONE R2 restore pass.
// - Pending onStop() invoked mid-startAndWaitForPorts() via syncPendingStoppedEvents() does NOT
//   clobber the new boot's DAEMON_TOKEN or trigger a restart loop.
// - Steady-state onStop() (when no boot is in flight) still resets restore state so next boot
//   re-restores from R2 with a fresh DAEMON_TOKEN.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { StopParams } from "@cloudflare/containers";
import { signControlRequest } from "../src/auth.ts";
import { encryptSnapshot } from "../src/crypto.ts";

// Provide a minimal `cloudflare:workers` shim so Node can load the real `@cloudflare/containers`
// `Container` base class and `UserVm` subclass directly in `node --test`.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { url: "cf-workers-stub:index", shortCircuit: true };
    }
    if (
      context.parentURL?.includes("@cloudflare/containers/dist/") &&
      specifier.startsWith(".") &&
      !specifier.endsWith(".js")
    ) {
      return nextResolve(`${specifier}.js`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "cf-workers-stub:index") {
      return {
        format: "module",
        source: `
          export class DurableObject {
            constructor(ctx, env) {
              this.ctx = ctx;
              this.env = env;
            }
          }
          export class WorkerEntrypoint {
            constructor(ctx, env) {
              this.ctx = ctx;
              this.env = env;
            }
          }
        `,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { CONTROL_DISCONNECT_GRACE_MS, CONTROL_MAX_MS, UserVm } = await import("../src/user-vm.ts");
type Env = import("../src/user-vm.ts").Env;

// Cloudflare Workers globals used by `@cloudflare/containers` `Container.containerFetch()`.
const globals = globalThis as unknown as Record<string, unknown>;
if (typeof globals.IdentityTransformStream === "undefined") {
  globals.IdentityTransformStream = TransformStream;
}

function cfResponse(body: BodyInit | null, init?: ResponseInit): Response {
  const res = new Response(body, init);
  Object.defineProperty(res, "webSocket", { value: null });
  return res;
}

const SECRET = "oryxa_user_vm_test_secret_at_least_32_characters_long";
const ORG_ID = "0193c5a2-0000-7000-8000-000000000001";
const PERSON_ID = "0193c5a2-0000-7000-8000-000000000002";

class FakeSqlStorage {
  readonly meta = new Map<string, string>();
  readonly usedJti = new Map<string, number>();
  readonly schedules = new Map<string, Record<string, unknown>>();

  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): {
    toArray(): T[];
    [Symbol.iterator](): Iterator<T>;
  } {
    const q = query.trim().replace(/\s+/g, " ");
    let rows: unknown[] = [];

    if (q.startsWith("CREATE TABLE") || q.startsWith("CREATE INDEX")) {
      rows = [];
    } else if (q.startsWith("SELECT value FROM vm_meta WHERE key = ?")) {
      const val = this.meta.get(String(bindings[0]));
      rows = val !== undefined ? [{ value: val }] : [];
    } else if (q.startsWith("INSERT INTO vm_meta")) {
      this.meta.set(String(bindings[0]), String(bindings[1]));
    } else if (q.startsWith("DELETE FROM vm_meta WHERE key = ?")) {
      this.meta.delete(String(bindings[0]));
    } else if (q.startsWith("DELETE FROM used_jti WHERE expires_at <= ?")) {
      const now = Number(bindings[0]);
      for (const [k, exp] of this.usedJti) {
        if (exp <= now) this.usedJti.delete(k);
      }
    } else if (q.startsWith("SELECT jti FROM used_jti WHERE jti = ?")) {
      const key = String(bindings[0]);
      rows = this.usedJti.has(key) ? [{ jti: key }] : [];
    } else if (q.startsWith("INSERT INTO used_jti")) {
      this.usedJti.set(String(bindings[0]), Number(bindings[1]));
    } else if (q.startsWith("INSERT OR REPLACE INTO container_schedules")) {
      this.schedules.set(String(bindings[0]), {
        id: String(bindings[0]),
        callback: String(bindings[1]),
        payload: bindings[2],
        ...(bindings.length >= 5
          ? { delayInSeconds: Number(bindings[3]), time: Number(bindings[4]) }
          : { time: Number(bindings[3]) }),
      });
    } else if (q.startsWith("DELETE FROM container_schedules WHERE callback = ?")) {
      const cb = String(bindings[0]);
      for (const [id, row] of this.schedules) {
        if (row.callback === cb) this.schedules.delete(id);
      }
    } else if (q.startsWith("DELETE FROM container_schedules WHERE id = ?")) {
      this.schedules.delete(String(bindings[0]));
    } else if (q.startsWith("SELECT") && q.includes("container_schedules")) {
      rows = [...this.schedules.values()];
    }

    const typed = rows as T[];
    return {
      toArray: () => typed,
      [Symbol.iterator]: () => typed[Symbol.iterator](),
    };
  }
}

type DaemonHit = {
  method: string;
  path: string;
  token: string | null;
};

function createFakeHarness(options: { bootDelayMs?: number } = {}) {
  const bootDelayMs = options.bootDelayMs ?? 15;
  const sql = new FakeSqlStorage();
  const kvStore = new Map<string, unknown>();
  const r2Objects = new Map<string, Uint8Array>();

  const startTokens: string[] = [];
  const daemonHits: DaemonHit[] = [];
  let destroyCount = 0;
  let running = false;
  let activeContainerToken: string | null = null;
  let readyAt = 0;
  let monitorResolve: (() => void) | null = null;

  const container = {
    get running() {
      return running;
    },
    start(config?: { env?: Record<string, string> }) {
      if (running) {
        throw new Error("start() cannot be called on a container that is already running.");
      }
      const token = config?.env?.DAEMON_TOKEN ?? "";
      startTokens.push(token);
      activeContainerToken = token;
      running = true;
      readyAt = Date.now() + bootDelayMs;
    },
    monitor() {
      return new Promise<void>((resolve) => {
        monitorResolve = resolve;
      });
    },
    signal(_sig: number) {
      running = false;
      monitorResolve?.();
      monitorResolve = null;
    },
    async destroy() {
      destroyCount += 1;
      running = false;
      activeContainerToken = null;
      monitorResolve?.();
      monitorResolve = null;
    },
    getTcpPort(_port: number) {
      return {
        async fetch(urlOrReq: string | Request, reqInit?: Request | RequestInit) {
          const req = reqInit instanceof Request ? reqInit : urlOrReq instanceof Request ? urlOrReq : new Request(String(urlOrReq));
          const url = new URL(req.url);

          // Container start & port readiness health pings from `@cloudflare/containers`.
          if (url.hostname === "containerstarthealthcheck" || url.pathname === "/health") {
            if (!running) {
              throw new Error("the container is not listening");
            }
            if (Date.now() < readyAt) {
              await delay(Math.max(1, readyAt - Date.now()));
            }
            return cfResponse(JSON.stringify({ ok: true }), { status: 200 });
          }

          const token = req.headers.get("x-daemon-token");
          daemonHits.push({ method: req.method, path: `${url.pathname}${url.search}`, token });

          if (!running || !activeContainerToken || token !== activeContainerToken) {
            return cfResponse(JSON.stringify({ ok: false, code: "unauthorized" }), { status: 401 });
          }

          if (url.pathname === "/backup/restore") {
            await delay(5);
            return cfResponse(JSON.stringify({ ok: true }), { status: 200 });
          }
          if (url.pathname === "/browser/control") {
            return cfResponse(JSON.stringify({ ok: true }), { status: 200 });
          }
          return cfResponse(JSON.stringify({ ok: true, path: url.pathname, token }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      };
    },
  };

  let initChain = Promise.resolve();
  const ctx = {
    id: { toString: () => "do-test-id" },
    container,
    storage: {
      sql,
      kv: {
        get: (key: string) => kvStore.get(key),
        put: (key: string, value: unknown) => kvStore.set(key, value),
      },
      get: async (key: string) => kvStore.get(key),
      put: async (key: string, value: unknown) => {
        kvStore.set(key, value);
      },
      setAlarm: async () => {},
      deleteAlarm: async () => {},
      sync: async () => {},
    },
    blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      const next = initChain.then(fn);
      initChain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    abort() {},
  };

  const vmStorage = {
    async get(key: string) {
      const data = r2Objects.get(key);
      if (!data) return null;
      return {
        arrayBuffer: async () => data.slice().buffer,
      };
    },
    async put(key: string, value: Uint8Array) {
      r2Objects.set(key, new Uint8Array(value));
    },
    async list({ prefix }: { prefix: string }) {
      const objects = [...r2Objects.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key }));
      return { objects, truncated: false, cursor: undefined };
    },
    async delete(keys: string[]) {
      for (const k of keys) r2Objects.delete(k);
    },
  };

  const env = {
    USER_VM: {} as DurableObjectNamespace,
    VM_STORAGE: vmStorage as unknown as R2Bucket,
    HUB_SANDBOX_SECRET: SECRET,
  } satisfies Env;

  return {
    ctx,
    env,
    sql,
    r2Objects,
    startTokens,
    daemonHits,
    get destroyCount() {
      return destroyCount;
    },
    simulateSilentContainerStop() {
      // Simulates Cloudflare stopping the container without running onStop() yet (pending event
      // stays queued in ContainerState until startAndWaitForPorts -> syncPendingStoppedEvents).
      running = false;
      activeContainerToken = null;
    },
    awaitInit: () => initChain,
  };
}

async function signedRequest(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  bodyObj?: Record<string, unknown>,
): Promise<Request> {
  const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
  const headers = await signControlRequest({
    method,
    path,
    orgId: ORG_ID,
    personId: PERSON_ID,
    body,
    secret: SECRET,
  });
  return new Request(`https://vm.internal${path}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body || undefined,
  });
}

async function signedPost(path: string, bodyObj: Record<string, unknown>): Promise<Request> {
  return signedRequest("POST", path, bodyObj);
}

describe("vm/src/user-vm.ts — Concurrent Boot Serialization & onStop() Safety", () => {
  test("serializes concurrent cold-boot requests (0-3ms apart) onto one container start, one DAEMON_TOKEN, and one R2 restore", async () => {
    const harness = createFakeHarness({ bootDelayMs: 25 });
    harness.r2Objects.set(
      `vms/${ORG_ID}/${PERSON_ID}/workspace.tar.zst.enc`,
      await encryptSnapshot(new TextEncoder().encode("ws-snap"), SECRET, ORG_ID, PERSON_ID, "workspace"),
    );
    harness.r2Objects.set(
      `vms/${ORG_ID}/${PERSON_ID}/browser-profile.tar.zst.enc`,
      await encryptSnapshot(
        new TextEncoder().encode("bp-snap"),
        SECRET,
        ORG_ID,
        PERSON_ID,
        "browser-profile",
      ),
    );

    const vm = new UserVm(
      harness.ctx as unknown as ConstructorParameters<typeof UserVm>[0],
      harness.env,
    );
    await harness.awaitInit();

    const req1 = await signedPost("/v1/fs/stat", { path: "/workspace/a.txt" });
    const req2 = await signedPost("/v1/fs/stat", { path: "/workspace/b.txt" });
    const req3 = await signedPost("/v1/fs/list", { path: "/workspace" });

    // Launch 3 requests 0ms and 3ms apart while the container is still cold-booting.
    const p1 = vm.fetch(req1);
    const p2 = vm.fetch(req2);
    await delay(3);
    const p3 = vm.fetch(req3);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    await Promise.all([r1.json(), r2.json(), r3.json()]);

    // Exactly ONE boot, ONE token, ONE workspace restore, ONE browser-profile restore.
    assert.equal(harness.startTokens.length, 1, "concurrent cold boots must share a single container start");
    assert.equal(harness.destroyCount, 0);

    const bootToken = harness.startTokens[0] as string;
    assert.equal(bootToken.length, 64);

    const workspaceRestores = harness.daemonHits.filter(
      (h) => h.path === "/backup/restore?target=workspace",
    );
    const profileRestores = harness.daemonHits.filter(
      (h) => h.path === "/backup/restore?target=browser-profile",
    );
    assert.equal(workspaceRestores.length, 1, "workspace snapshot must restore exactly once");
    assert.equal(profileRestores.length, 1, "browser-profile snapshot must restore exactly once");

    // Every single daemon request (restores, control sync, and all 3 caller requests) used bootToken.
    for (const hit of harness.daemonHits) {
      assert.equal(hit.token, bootToken);
    }
  });

  test("does NOT clobber the new boot DAEMON_TOKEN or loop when onStop() fires mid-startAndWaitForPorts()", async () => {
    const harness = createFakeHarness({ bootDelayMs: 15 });
    harness.r2Objects.set(
      `vms/${ORG_ID}/${PERSON_ID}/workspace.tar.zst.enc`,
      await encryptSnapshot(new TextEncoder().encode("ws-snap"), SECRET, ORG_ID, PERSON_ID, "workspace"),
    );

    let onStopCalls = 0;
    class InstrumentedUserVm extends UserVm {
      override onStop(params: StopParams): void {
        onStopCalls += 1;
        super.onStop(params);
      }
    }

    const vm = new InstrumentedUserVm(
      harness.ctx as unknown as ConstructorParameters<typeof UserVm>[0],
      harness.env,
    );
    await harness.awaitInit();

    // Boot 1: brings container to ContainerState = 'healthy'.
    const firstRes = await vm.fetch(await signedPost("/v1/fs/stat", { path: "/workspace" }));
    assert.equal(firstRes.status, 200);
    await firstRes.json();
    assert.equal(harness.startTokens.length, 1);
    const boot1Token = harness.startTokens[0] as string;

    // Container stops without onStop having fired yet — next startAndWaitForPorts() will invoke
    // syncPendingStoppedEvents() -> onStop() RIGHT AFTER #ensureReady() wrote Boot 2's token!
    harness.simulateSilentContainerStop();
    assert.equal(onStopCalls, 0);

    // Send two concurrent requests to wake Boot 2.
    const wake1 = vm.fetch(await signedPost("/v1/fs/stat", { path: "/workspace/wake1" }));
    await delay(2);
    const wake2 = vm.fetch(await signedPost("/v1/fs/stat", { path: "/workspace/wake2" }));
    const [w1, w2] = await Promise.all([wake1, wake2]);

    assert.equal(w1.status, 200);
    assert.equal(w2.status, 200);
    await Promise.all([w1.json(), w2.json()]);
    assert.equal(
      onStopCalls,
      1,
      "pending onStop() from Boot 1 must have fired inside startAndWaitForPorts()",
    );
    assert.equal(
      harness.startTokens.length,
      2,
      "Boot 2 must start exactly once without a token-clobber restart loop",
    );
    assert.equal(harness.destroyCount, 0, "must never destroy the newly booted container");

    const boot2Token = harness.startTokens[1] as string;
    assert.notEqual(boot2Token, boot1Token, "Boot 2 must rotate to a fresh DAEMON_TOKEN");
    assert.equal(
      harness.sql.meta.get("daemon_token"),
      boot2Token,
      "Boot 2's DAEMON_TOKEN must remain intact after mid-boot onStop()",
    );
    assert.equal(harness.sql.meta.get("restored_boot_token"), boot2Token);

    // Verify Boot 2 restored workspace once using boot2Token and served both requests with boot2Token.
    const boot2Hits = harness.daemonHits.filter((h) => h.token === boot2Token);
    assert.equal(
      boot2Hits.filter((h) => h.path === "/backup/restore?target=workspace").length,
      1,
    );
    assert.equal(boot2Hits.filter((h) => h.path === "/fs/stat").length, 2);

    // Follow-up request while healthy reuses Boot 2 without rebooting or re-restoring.
    const followUp = await vm.fetch(await signedPost("/v1/fs/list", { path: "/workspace" }));
    assert.equal(followUp.status, 200);
    await followUp.json();
    assert.equal(harness.startTokens.length, 2);
  });

  test("resets restore state when onStop() fires outside an active boot so the next request re-restores R2", async () => {
    const harness = createFakeHarness({ bootDelayMs: 10 });
    harness.r2Objects.set(
      `vms/${ORG_ID}/${PERSON_ID}/workspace.tar.zst.enc`,
      await encryptSnapshot(new TextEncoder().encode("ws-snap"), SECRET, ORG_ID, PERSON_ID, "workspace"),
    );

    const vm = new UserVm(
      harness.ctx as unknown as ConstructorParameters<typeof UserVm>[0],
      harness.env,
    );
    await harness.awaitInit();

    const r1 = await vm.fetch(await signedPost("/v1/fs/stat", { path: "/workspace" }));
    assert.equal(r1.status, 200);
    await r1.json();
    assert.equal(harness.startTokens.length, 1);

    // Steady-state stop while no boot is in flight: onStop clears restored_boot_token (not token).
    harness.simulateSilentContainerStop();
    vm.onStop({ exitCode: 0, reason: "exit" });
    assert.equal(harness.sql.meta.get("restored_boot_token"), undefined);

    const r2 = await vm.fetch(await signedPost("/v1/fs/stat", { path: "/workspace" }));
    assert.equal(r2.status, 200);
    await r2.json();
    assert.equal(harness.startTokens.length, 2);
    assert.equal(
      harness.daemonHits.filter((h) => h.path === "/backup/restore?target=workspace").length,
      2,
    );
  });

  test("auto-expires abandoned Take over after 60s disconnect grace, 30m max, and on container stop/sleep", async () => {
    const harness = createFakeHarness({ bootDelayMs: 5 });
    let clockMs = 1_766_600_000_000;
    class ClockUserVm extends UserVm {
      protected override nowMs(): number {
        return clockMs;
      }
    }

    const vm = new ClockUserVm(
      harness.ctx as unknown as ConstructorParameters<typeof UserVm>[0],
      harness.env,
    );
    await harness.awaitInit();

    // Person takes over control with 0 live sockets connected.
    const takeOver = await vm.fetch(
      await signedRequest("PUT", "/v1/browser/control", { control: "person" }),
    );
    assert.equal(takeOver.status, 200);
    await takeOver.json();

    // Within 60s grace window, browser automation still receives 409 page_held.
    clockMs += CONTROL_DISCONNECT_GRACE_MS - 5_000;
    const heldRes = await vm.fetch(
      await signedPost("/v1/browser/open", { url: "https://example.com" }),
    );
    assert.equal(heldRes.status, 409);
    assert.equal(((await heldRes.json()) as { code: string }).code, "page_held");

    // Once 60s disconnect grace passes, control auto-expires back to agent lazily on next request!
    clockMs += 5_000;
    const statusRes = await vm.fetch(await signedRequest("GET", "/v1/browser/status"));
    assert.equal(statusRes.status, 200);
    assert.equal(((await statusRes.json()) as { control: string }).control, "agent");

    const openAfterExpiry = await vm.fetch(
      await signedPost("/v1/browser/open", { url: "https://example.com" }),
    );
    assert.equal(openAfterExpiry.status, 200);
    await openAfterExpiry.json();

    // Hard 30-minute cap also auto-expires even when no disconnect timestamp is set.
    const takeOver2 = await vm.fetch(
      await signedRequest("PUT", "/v1/browser/control", { control: "person" }),
    );
    assert.equal(takeOver2.status, 200);
    await takeOver2.json();
    harness.sql.meta.delete("control_disconnected_at");
    clockMs += CONTROL_MAX_MS;
    await vm.expireAbandonedControl();
    const statusAfterMax = await vm.fetch(await signedRequest("GET", "/v1/browser/status"));
    assert.equal(((await statusAfterMax.json()) as { control: string }).control, "agent");

    // Container stop (onStop) and inactivity sleep (onActivityExpired) reset control to agent.
    const takeOver3 = await vm.fetch(
      await signedRequest("PUT", "/v1/browser/control", { control: "person" }),
    );
    assert.equal(takeOver3.status, 200);
    await takeOver3.json();
    harness.simulateSilentContainerStop();
    vm.onStop({ exitCode: 0, reason: "exit" });
    assert.equal(harness.sql.meta.get("control"), "agent");

    const takeOver4 = await vm.fetch(
      await signedRequest("PUT", "/v1/browser/control", { control: "person" }),
    );
    assert.equal(takeOver4.status, 200);
    await takeOver4.json();
    await vm.onActivityExpired();
    assert.equal(harness.sql.meta.get("control"), "agent");
  });

  test("pads expireAbandonedControl schedules by +1s and reschedules if an alarm fires early at 59_300ms", async () => {
    const harness = createFakeHarness({ bootDelayMs: 5 });
    let clockMs = 1_766_600_000_700;
    class ClockUserVm extends UserVm {
      protected override nowMs(): number {
        return clockMs;
      }
    }

    const vm = new ClockUserVm(
      harness.ctx as unknown as ConstructorParameters<typeof UserVm>[0],
      harness.env,
    );
    await harness.awaitInit();

    const expirySchedules = () =>
      [...harness.sql.schedules.values()].filter((s) => s.callback === "expireAbandonedControl");

    // Take over with 0 live sockets: schedules disconnect grace with +1s padding (61s).
    const takeOver = await vm.fetch(
      await signedRequest("PUT", "/v1/browser/control", { control: "person" }),
    );
    assert.equal(takeOver.status, 200);
    await takeOver.json();

    const initial = expirySchedules();
    assert.equal(initial.length, 1);
    assert.equal(initial[0]?.delayInSeconds, Math.ceil(CONTROL_DISCONNECT_GRACE_MS / 1000) + 1);
    const initialId = String(initial[0]?.id);

    // Simulate `@cloudflare/containers` Math.floor alarm rounding firing early at 59_300 ms.
    clockMs += 59_300;
    await vm.expireAbandonedControl();
    // Simulate Container.alarm() deleting the fired schedule row right after callback returns.
    harness.sql.schedules.delete(initialId);

    // Control must still belong to person AND a fresh schedule must be armed for remaining 700ms (+1s => 2s).
    assert.equal(harness.sql.meta.get("control"), "person");
    assert.equal(
      harness.r2Objects.has(`vms/${ORG_ID}/${PERSON_ID}/browser-profile.tar.zst.enc`),
      false,
      "early alarm must not prematurely expire or back up control",
    );
    const rescheduled = expirySchedules();
    assert.equal(rescheduled.length, 1, "early alarm must reschedule instead of dropping timer");
    assert.notEqual(rescheduled[0]?.id, initialId);
    assert.equal(rescheduled[0]?.delayInSeconds, 2);

    // Once 60_000+ ms passes, the rescheduled callback expires control cleanly and backs up browser profile.
    clockMs += 700;
    await vm.expireAbandonedControl();
    assert.equal(harness.sql.meta.get("control"), "agent");
    assert.equal(expirySchedules().length, 0);
    assert.equal(
      harness.r2Objects.has(`vms/${ORG_ID}/${PERSON_ID}/browser-profile.tar.zst.enc`),
      true,
      "automatic Give back must persist browser-profile snapshot",
    );

    // Also verify early alarm firing near the 30-minute hard TTL reschedules using min(idle, hard).
    const takeOver2 = await vm.fetch(
      await signedRequest("PUT", "/v1/browser/control", { control: "person" }),
    );
    assert.equal(takeOver2.status, 200);
    await takeOver2.json();
    // Simulate live-view disconnect just 10s before the 30m hard cap (hardRemaining < idleRemaining).
    clockMs += CONTROL_MAX_MS - 10_000;
    harness.sql.meta.set("control_disconnected_at", String(clockMs));
    await vm.expireAbandonedControl();
    assert.equal(harness.sql.meta.get("control"), "person");
    const bounded = expirySchedules();
    assert.equal(bounded.length, 1);
    assert.equal(bounded[0]?.delayInSeconds, 11);

    // Advance past the 30m hard cap and verify clean expiry.
    clockMs += 10_000;
    await vm.expireAbandonedControl();
    assert.equal(harness.sql.meta.get("control"), "agent");
    assert.equal(expirySchedules().length, 0);
  });

  test("cleanup/status/close calls never wake a wiped or sleeping VM or clear the wiped flag", async () => {
    const harness = createFakeHarness({ bootDelayMs: 5 });
    const vm = new UserVm(
      harness.ctx as unknown as ConstructorParameters<typeof UserVm>[0],
      harness.env,
    );
    await harness.awaitInit();

    // Boot once, then hard-wipe.
    const bootRes = await vm.fetch(await signedPost("/v1/fs/stat", { path: "/workspace" }));
    assert.equal(bootRes.status, 200);
    await bootRes.json();
    assert.equal(harness.startTokens.length, 1);

    const wipeRes = await vm.fetch(await signedRequest("DELETE", "/v1/vm"));
    assert.equal(wipeRes.status, 200);
    await wipeRes.json();
    assert.equal(harness.sql.meta.get("wiped"), "1");

    // Trailing onSessionEnd cleanup, status check, browser close, and Give back must NOT wake or unwipe!
    const cleanupRes = await vm.fetch(
      await signedPost("/v1/fs/remove", {
        path: "/tmp/.eve/sessions/ses_1",
        force: true,
        recursive: true,
        cleanupOnly: true,
      }),
    );
    assert.equal(cleanupRes.status, 200);
    assert.equal(((await cleanupRes.json()) as { skipped?: boolean }).skipped, true);

    const statusRes = await vm.fetch(await signedRequest("GET", "/v1/browser/status"));
    assert.equal(statusRes.status, 200);
    assert.equal(((await statusRes.json()) as { control: string }).control, "agent");

    const closeRes = await vm.fetch(await signedPost("/v1/browser/close", {}));
    assert.equal(closeRes.status, 200);
    await closeRes.json();

    const giveBackRes = await vm.fetch(
      await signedRequest("PUT", "/v1/browser/control", { control: "agent" }),
    );
    assert.equal(giveBackRes.status, 200);
    await giveBackRes.json();

    assert.equal(harness.sql.meta.get("wiped"), "1", "wiped flag must stay set after cleanup/status calls");
    assert.equal(harness.startTokens.length, 1, "wiped VM must not boot on cleanup/status/close");
    assert.equal(harness.sql.schedules.size, 0, "wiped VM must not schedule backups");

    // Only a genuine active-work call provisions a fresh container cleanly.
    const reactivatedRes = await vm.fetch(await signedPost("/v1/fs/stat", { path: "/workspace" }));
    assert.equal(reactivatedRes.status, 200);
    await reactivatedRes.json();
    assert.equal(harness.sql.meta.get("wiped"), "0");
    assert.equal(harness.startTokens.length, 2);

    // When a non-wiped VM is sleeping, cleanupOnly /v1/fs/remove also skips without waking it.
    harness.simulateSilentContainerStop();
    vm.onStop({ exitCode: 0, reason: "exit" });
    const sleepCleanup = await vm.fetch(
      await signedPost("/v1/fs/remove", {
        path: "/tmp/.eve/sessions/ses_2",
        force: true,
        recursive: true,
        cleanupOnly: true,
      }),
    );
    assert.equal(sleepCleanup.status, 200);
    assert.equal(((await sleepCleanup.json()) as { skipped?: boolean }).skipped, true);
    assert.equal(harness.startTokens.length, 2, "cleanupOnly must not wake a sleeping container");
  });
});
