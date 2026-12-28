// Unit tests for vm/src/user-vm.ts (UserVm Durable Object + @cloudflare/containers Container):
// - Concurrent cold-boot serialization: simultaneous requests share ONE container boot, ONE
//   DAEMON_TOKEN, and ONE R2 restore pass.
// - Pending onStop() invoked mid-startAndWaitForPorts() via syncPendingStoppedEvents() does NOT
//   clobber the new boot's DAEMON_TOKEN or trigger a restart loop.
// - Steady-state onStop() (when no boot is in flight) still resets restore state so next boot
//   re-restores from R2 with a fresh DAEMON_TOKEN.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { StopParams } from "@cloudflare/containers";
import { mintLiveTicket, signControlRequest, vmIdFor } from "../src/auth.ts";
import { decryptSnapshot, encryptSnapshot } from "../src/crypto.ts";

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

function createFakeHarness(options: { bootDelayMs?: number; answers?: Record<string, (request: Request) => Response | Promise<Response>> } = {}) {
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

          const answer = options.answers?.[url.pathname];
          if (answer) return answer(req);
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
    // The library asks for it when it finds the container running; we intercept nothing.
    exports: { ContainerProxy: () => ({}) },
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

/** One end of a Workers WebSocketPair: what it sends arrives at the other end. */
class FakeSocket extends EventTarget {
  peer!: FakeSocket;
  open = true;
  accept() {}
  send(data: unknown) {
    this.peer.dispatchEvent(Object.assign(new Event("message"), { data }));
  }
  close(code = 1000) {
    if (!this.open) return;
    this.open = false;
    this.peer.open = false;
    this.peer.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
}
function socketPair(): [FakeSocket, FakeSocket] {
  const [one, other] = [new FakeSocket(), new FakeSocket()];
  one.peer = other;
  other.peer = one;
  return [one, other];
}
/** Node's own Response refuses status 101. */
class UpgradableResponse extends Response {
  constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
    const upgrade = init?.status === 101;
    super(body, upgrade ? {} : init);
    if (upgrade) Object.defineProperty(this, "status", { value: 101 });
    Object.defineProperty(this, "webSocket", { value: init?.webSocket ?? null });
  }
}

/** Lets answers that are under way arrive. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Lets time pass as `Container.alarm()` sees it: what is due runs, then its own idle check. */
async function minutesPass(
  vm: InstanceType<typeof UserVm>,
  harness: ReturnType<typeof createFakeHarness>,
  minutes: number,
  each: () => void = () => {},
) {
  const inside = vm as unknown as Record<string, (payload?: unknown) => unknown>;
  for (let i = 0; i < minutes; i++) {
    mock.timers.tick(60_000);
    each();
    await settled();
    for (const [id, row] of [...harness.sql.schedules]) {
      if (Number(row.time) > Date.now() / 1000) continue;
      // The library logs what a callback throws, and drops the row either way.
      await Promise.resolve(inside[String(row.callback)]?.({})).catch(() => {});
      await settled();
      harness.sql.schedules.delete(id);
    }
    if (harness.ctx.container.running && inside.isActivityExpired?.()) await vm.onActivityExpired();
  }
}

async function openLiveView(vm: InstanceType<typeof UserVm>): Promise<Response> {
  const vmId = await vmIdFor(ORG_ID, PERSON_ID);
  const { protocol } = await mintLiveTicket({ orgId: ORG_ID, personId: PERSON_ID, vmId, secret: SECRET });
  const request = new Request(`https://vm.internal/live/${vmId}`, {
    headers: { upgrade: "websocket", "sec-websocket-protocol": protocol },
  });
  // Cloudflare says where the person is.
  return vm.fetch(Object.assign(request, { cf: { timezone: "Asia/Kolkata" } }));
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
    const hands = await vm.fetch(await signedPost("/v1/browser/computer", { action: "look" }));
    assert.equal(hands.status, 409);
    assert.equal(((await hands.json()) as { code: string }).code, "page_held");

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

    // What its mouse does in Files is in the workspace, so it is saved like a command's work.
    assert.notEqual(harness.sql.meta.get("dirty"), "1");
    const click = { action: "click", x: 640, y: 780 };
    const clicked = await vm.fetch(await signedPost("/v1/browser/computer", click));
    assert.equal(clicked.status, 200);
    await clicked.json();
    assert.equal(harness.daemonHits.at(-1)?.path, "/browser/computer");
    assert.equal(harness.sql.meta.get("dirty"), "1");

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
    clockMs += 10 * 60_000;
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
    assert.ok(
      ![...harness.sql.schedules.values()].some((row) => row.callback === "periodicBackup"),
      "wiped VM must not schedule backups",
    );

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

  describe("sleeps once nobody uses it", { timeout: 20_000 }, () => {
    const newVm = async (harness: ReturnType<typeof createFakeHarness>) => {
      const vm = new UserVm(
        harness.ctx as unknown as ConstructorParameters<typeof UserVm>[0],
        harness.env,
      );
      await harness.awaitInit();
      return vm;
    };
    const openPage = async (vm: InstanceType<typeof UserVm>) => {
      const opened = await vm.fetch(
        await signedPost("/v1/browser/open", { url: "https://example.com" }),
      );
      assert.equal(opened.status, 200);
      await opened.json();
    };
    const saved = (harness: ReturnType<typeof createFakeHarness>) =>
      harness.r2Objects.has(`vms/${ORG_ID}/${PERSON_ID}/browser-profile.tar.zst.enc`);
    const START = 1_766_600_000_000;
    /** Both snapshots are there, and the first read of the browser's answers when let go. */
    const slowProfile = async (harness: ReturnType<typeof createFakeHarness>) => {
      for (const purpose of ["workspace", "browser-profile"] as const) {
        harness.r2Objects.set(
          `vms/${ORG_ID}/${PERSON_ID}/${purpose}.tar.zst.enc`,
          await encryptSnapshot(new TextEncoder().encode(purpose), SECRET, ORG_ID, PERSON_ID, purpose),
        );
      }
      let release = () => {};
      let arrived = () => {};
      const read = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reached = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      let held = false;
      const storage = harness.env.VM_STORAGE as unknown as { get(key: string): Promise<unknown> };
      const get = storage.get;
      storage.get = async (key) => {
        if (key.includes("browser-profile") && !held) {
          held = true;
          arrived();
          await read;
        }
        return get(key);
      };
      return { reached, release };
    };

    test("after its browser was used, though it backs itself up every 5 minutes", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const harness = createFakeHarness({ bootDelayMs: 0 });
      const vm = await newVm(harness);
      // A command and then a page: from here on it saves itself every 5 minutes.
      await (await vm.fetch(await signedPost("/v1/exec", { command: "ls" }))).json();
      await openPage(vm);

      await minutesPass(vm, harness, 8);
      assert.ok(saved(harness), "it saves itself while it is up");
      assert.equal(harness.ctx.container.running, true, "8 minutes is not idle yet");
      await openPage(vm);
      await minutesPass(vm, harness, 8);
      assert.equal(harness.ctx.container.running, true, "used again, it starts over");

      await minutesPass(vm, harness, 4);
      assert.equal(harness.ctx.container.running, false, "asleep 12 minutes after its last use");
      await minutesPass(vm, harness, 30);
      assert.equal(harness.startTokens.length, 1, "and nothing wakes it");
    });

    test("though a live view was left open, unless the person is using it", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      const kept = { Response: globals.Response, WebSocketPair: globals.WebSocketPair };
      globals.Response = UpgradableResponse;
      globals.WebSocketPair = function () {
        const [client, server] = socketPair();
        return { 0: client, 1: server };
      };
      t.after(() => {
        mock.timers.reset();
        Object.assign(globals, kept);
      });
      const [daemonEnd, display] = socketPair();
      let clock: string | null = null;
      let duringSave = () => {};
      let saves = 0;
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: {
          "/backup/export": async (request) => {
            const { target } = (await request.json()) as { target: string };
            if (target === "workspace") {
              saves += 1;
              duringSave();
              await settled();
            }
            return cfResponse("files");
          },
          "/display": (request) => {
            clock = request.headers.get("x-time-zone");
            return new UpgradableResponse(null, { status: 101, webSocket: display as unknown as WebSocket });
          },
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      const live = await openLiveView(vm);
      assert.equal(live.status, 101);
      assert.equal(clock, "Asia/Kolkata", "the desktop's clock goes by where the person is");
      const viewer = (live as unknown as { webSocket: FakeSocket }).webSocket;

      const taken = await vm.fetch(
        await signedRequest("PUT", "/v1/browser/control", { control: "person" }),
      );
      assert.equal(taken.status, 200);
      await taken.json();

      // Closed, the browser no longer has it saved: what they do in Terminal and Files must.
      await (await vm.fetch(await signedPost("/v1/browser/close", {}))).json();
      await minutesPass(vm, harness, 6);
      saves = 0;

      // RFB PointerEvent (5): the person moves the mouse. The picture goes the other way.
      const move = () => viewer.send(new Uint8Array([5, 0, 0, 1, 0, 1]).buffer);
      // Also while it is being saved, which must not cost them the next one.
      duringSave = move;
      await minutesPass(vm, harness, 26, move);
      assert.equal(saves, 5, "saved every 5 minutes");
      duringSave = () => {};
      assert.equal(harness.ctx.container.running, true, "the person is using it");

      const given = await vm.fetch(
        await signedRequest("PUT", "/v1/browser/control", { control: "agent" }),
      );
      await given.json();

      // Frames, the viewer's own requests for them (3) and its clipboard greeting (6) go on.
      await minutesPass(vm, harness, 12, () => {
        viewer.send(new Uint8Array([3, 1, 0, 0]).buffer);
        viewer.send(new Uint8Array([6, 0, 0, 0]).buffer);
        daemonEnd.send(new Uint8Array([0, 0, 0, 1]).buffer);
      });
      assert.equal(harness.ctx.container.running, false, "nobody is");

      const status = await vm.fetch(await signedRequest("GET", "/v1/browser/status"));
      assert.equal(((await status.json()) as { running: boolean }).running, false);
      assert.equal((await openLiveView(vm)).status, 409, "a live view does not wake it");
      assert.equal(harness.startTokens.length, 1);
    });

    test("but not under a command that still runs, for as long as one may", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      let finish = () => {};
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: {
          "/exec": () =>
            cfResponse(
              new ReadableStream({
                start(output) {
                  finish = () => output.close();
                },
              }),
            ),
        },
      });
      const vm = await newVm(harness);
      const runCommand = async () =>
        vm.fetch(await signedPost("/v1/exec", { command: "make all" }));

      await runCommand();
      await minutesPass(vm, harness, 25);
      assert.equal(harness.ctx.container.running, true, "a command may take 30 minutes");
      finish();
      await minutesPass(vm, harness, 8);
      assert.equal(harness.ctx.container.running, true, "its result is worth 10 more");
      await minutesPass(vm, harness, 4);
      assert.equal(harness.ctx.container.running, false);

      await runCommand();
      await minutesPass(vm, harness, 45);
      assert.equal(harness.ctx.container.running, false, "a stuck one can't hold it up for ever");
    });

    test("and is killed when it does not stop as asked", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const harness = createFakeHarness({ bootDelayMs: 0 });
      const vm = await newVm(harness);
      await openPage(vm);
      harness.ctx.container.signal = () => {};

      await minutesPass(vm, harness, 12);
      assert.equal(harness.ctx.container.running, false);
      assert.equal(harness.destroyCount, 1);
    });

    test("but goes on when it is used again while it is being saved", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      let again: Promise<void> | undefined;
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: {
          "/backup/export": () => {
            if (Date.now() >= START + 10 * 60_000) again ??= openPage(vm);
            return cfResponse("files");
          },
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);

      await minutesPass(vm, harness, 12);
      await again;
      assert.ok(again, "it was used while it was being saved");
      assert.equal(harness.ctx.container.running, true);
      await minutesPass(vm, harness, 10);
      assert.equal(harness.ctx.container.running, false);
    });

    test("when a new version of the Worker finds it running", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const harness = createFakeHarness({ bootDelayMs: 0 });
      await openPage(await newVm(harness));
      harness.sql.schedules.clear();
      harness.sql.meta.delete("last_used_at");

      const vm = await newVm(harness);
      // Something keeps the library's own timer going, as an open live view does.
      const watched = () => vm.renewActivityTimeout();
      await minutesPass(vm, harness, 8, watched);
      assert.equal(harness.ctx.container.running, true, "it may be in use");
      await minutesPass(vm, harness, 4, watched);
      assert.equal(harness.ctx.container.running, false);
    });

    test("but not before its files are saved, for a day at most", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      let broken = true;
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: {
          "/backup/export": () => (broken ? cfResponse("{}", { status: 500 }) : cfResponse("files")),
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      await minutesPass(vm, harness, 60);
      assert.equal(harness.ctx.container.running, true, "stopping now would lose them");
      broken = false;
      await minutesPass(vm, harness, 2);
      assert.equal(harness.ctx.container.running, false);
      assert.ok(saved(harness));

      broken = true;
      await openPage(vm);
      await minutesPass(vm, harness, 24 * 60 + 2);
      assert.equal(harness.ctx.container.running, false);
    });

    type Turned = { status: number; ok?: boolean; changed?: boolean; code?: string };
    const turn = async (vm: InstanceType<typeof UserVm>, to: "stop" | "wake"): Promise<Turned> => {
      const answer = await vm.fetch(await signedPost(`/v1/vm/${to}`, {}));
      return { status: answer.status, ...((await answer.json()) as Omit<Turned, "status">) };
    };

    test("or at once when the person stops it, and wakes with its files", async () => {
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: { "/backup/export": () => cfResponse("files") },
      });
      const vm = await newVm(harness);
      assert.deepEqual(await turn(vm, "stop"), { status: 200, ok: true, changed: false });
      assert.equal(harness.startTokens.length, 0, "stopping one that sleeps does not wake it");

      await openPage(vm);
      assert.deepEqual(await turn(vm, "stop"), { status: 200, ok: true, changed: true });
      assert.equal(harness.ctx.container.running, false);
      assert.ok(saved(harness));

      assert.deepEqual(await turn(vm, "wake"), { status: 200, ok: true, changed: true });
      assert.equal(harness.startTokens.length, 2);
      const restored = harness.daemonHits.filter(({ path }) => path.startsWith("/backup/restore"));
      assert.equal(restored.length, 2, "both halves of what was saved");
      assert.deepEqual(await turn(vm, "wake"), { status: 200, ok: true, changed: false });
      assert.equal(harness.startTokens.length, 2);
    });

    test("but not when the person stops it and its files cannot be saved", async () => {
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: { "/backup/export": () => cfResponse("{}", { status: 500 }) },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      const { status, code } = await turn(vm, "stop");
      assert.deepEqual([status, code], [503, "not_saved"]);
      assert.equal(harness.ctx.container.running, true, "stopping now would lose them");
    });

    /** A machine whose one file can change while it is stopped: what an export says is what it held then. */
    const withFile = (more: Record<string, (request: Request) => Response | Promise<Response>> = {}) => {
      const file = { holds: "old", exports: 0 };
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: {
          "/backup/export": () => {
            file.exports += 1;
            return cfResponse(file.holds);
          },
          "/fs/write": () => {
            file.holds = "new";
            return cfResponse("{}");
          },
          ...more,
        },
      });
      const kept = async () => {
        const bytes = harness.r2Objects.get(`vms/${ORG_ID}/${PERSON_ID}/workspace.tar.zst.enc`);
        assert.ok(bytes, "nothing was saved");
        const plain = await decryptSnapshot(bytes, SECRET, ORG_ID, PERSON_ID, "workspace");
        return new TextDecoder().decode(plain);
      };
      return { file, harness, kept };
    };
    const write = async (vm: InstanceType<typeof UserVm>) => {
      const answer = await vm.fetch(await signedPost("/v1/fs/write", { path: "a", content: "new" }));
      await answer.text();
      return answer.status;
    };

    /** Goes on once this many requests in all were let in: checking one takes longer than `settled`. */
    const letIn = async (harness: ReturnType<typeof createFakeHarness>, requests: number) => {
      while (harness.sql.usedJti.size < requests) await settled();
      await settled();
    };

    test("when the person stops it, the browser closes first, which is when it writes down a fresh sign-in", async () => {
      const { harness } = withFile();
      const vm = await newVm(harness);
      await openPage(vm);
      await turn(vm, "stop");
      const paths = harness.daemonHits.map(({ path }) => path);
      const closed = paths.indexOf("/browser/close");
      assert.ok(closed > 0 && closed < paths.indexOf("/backup/export"), paths.join(" "));
      assert.equal(paths.filter((path) => path === "/backup/export").length, 2, "each half is saved once");
    });

    test("and what is asked of it while the person stops it is done on the next one", async () => {
      const late: Promise<number>[] = [];
      let woken: Promise<Turned> | undefined;
      let again: Promise<Turned> | undefined;
      const { file, harness } = withFile({
        "/browser/close": () => {
          late.push(write(vm));
          again = turn(vm, "stop");
          woken = turn(vm, "wake");
          return cfResponse("{}");
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      assert.equal((await turn(vm, "stop")).changed, true);
      assert.equal((await again)?.changed, true, "a second Stop is the same one");
      assert.deepEqual(await Promise.all(late), [200]);
      assert.equal((await woken)?.ok, true);
      assert.equal(harness.ctx.container.running, true, "it was woken");
      assert.equal(harness.startTokens.length, 2);
      const written = harness.daemonHits.find(({ path }) => path === "/fs/write");
      assert.equal(written?.token, harness.startTokens[1], "the first one took no more work");
      assert.equal(file.holds, "new");
    });

    test("and a file that was being written as the person stopped it is saved too", async () => {
      let writing: Promise<number> | undefined;
      let answerWrite = () => {};
      const { file, harness, kept } = withFile({
        "/fs/write": () =>
          new Promise((resolve) => {
            answerWrite = () => {
              file.holds = "new";
              resolve(cfResponse("{}"));
            };
          }),
        "/backup/export": async () => {
          const held = file.holds;
          answerWrite();
          await writing;
          return cfResponse(held);
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      writing = write(vm);
      while (!harness.daemonHits.some(({ path }) => path === "/fs/write")) await settled();
      assert.equal((await turn(vm, "stop")).changed, true);
      assert.equal(await writing, 200);
      assert.equal(await kept(), "new");
    });

    test("and so is what a command made that ended while it was saved", async () => {
      let end = () => {};
      const { file, harness, kept } = withFile({
        "/exec": () =>
          cfResponse(
            new ReadableStream({
              start(output) {
                end = () => {
                  file.holds = "new";
                  output.close();
                  end = () => {};
                };
              },
            }),
          ),
        "/backup/export": async (request) => {
          const held = file.holds;
          // The files are saved by now: only the browser's own are still to come.
          if (((await request.json()) as { target: string }).target === "browser-profile") end();
          return cfResponse(held);
        },
      });
      const vm = await newVm(harness);
      const command = await vm.fetch(await signedPost("/v1/exec", { command: "make all" }));
      const ended = command.text();
      assert.equal((await turn(vm, "stop")).changed, true);
      await ended;
      assert.equal(await kept(), "new");
    });

    test("also when it ended beside the save of every 5 minutes", async () => {
      let end = () => {};
      let exports = 0;
      let periodic: Promise<void> | undefined;
      const { file, harness, kept } = withFile({
        "/exec": () => cfResponse(new ReadableStream({ start: (output) => void (end = () => output.close()) })),
        "/backup/export": async () => {
          const held = file.holds;
          exports += 1;
          if (exports === 2) {
            // Stop has saved the files. Now the command writes its last and ends, and the other save starts.
            file.holds = "new";
            end();
            periodic = vm.periodicBackup();
          } else if (exports === 3) await delay(50);
          return cfResponse(held);
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      const command = await vm.fetch(await signedPost("/v1/exec", { command: "make all" }));
      const ended = command.text();
      assert.equal((await turn(vm, "stop")).changed, true);
      await Promise.all([ended, periodic]);
      assert.equal(await kept(), "new");
    });

    test("and one that dies while the person stops it does not keep it busy for ever", async () => {
      const { harness } = withFile({
        "/backup/export": () => {
          // A file came in, and then it is gone.
          harness.sql.meta.set("dirty", "1");
          harness.simulateSilentContainerStop();
          return cfResponse("old");
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      assert.ok((await turn(vm, "stop")).status);
      assert.equal(harness.startTokens.length, 1);
    });

    test("and what only tidies up while the person stops it does not wake it again", async () => {
      const late: Promise<Response>[] = [];
      const { harness } = withFile({
        "/browser/close": () => {
          if (late.length) return cfResponse("{}");
          for (const [path, body] of [
            ["/v1/browser/close", {}],
            ["/v1/browser/computer", { action: "stop", id: "step-1" }],
            ["/v1/fs/remove", { path: "/tmp/.eve/a", cleanupOnly: true }],
          ] as const) {
            late.push(signedPost(path, body).then((request) => vm.fetch(request)));
          }
          return cfResponse("{}");
        },
      });
      // It takes a moment to go down once it is asked to.
      harness.ctx.container.signal = () => {};
      const vm = await newVm(harness);
      await openPage(vm);
      assert.equal((await turn(vm, "stop")).changed, true);
      for (const { status } of await Promise.all(late)) assert.equal(status, 200);
      assert.equal(harness.startTokens.length, 1);
    });

    test("and a mouse step stopped while the machine wakes for it is never done", async () => {
      const did: string[] = [];
      const harness = createFakeHarness({
        bootDelayMs: 50,
        answers: {
          "/browser/computer": async (request) => {
            const { action, id } = (await request.json()) as { action: string; id: string };
            if (action !== "stop") did.push(id);
            return cfResponse("{}");
          },
        },
      });
      const vm = await newVm(harness);
      const step = async (body: Record<string, unknown>) => {
        const res = await vm.fetch(await signedPost("/v1/browser/computer", body));
        return [res.status, ((await res.json()) as { code?: string }).code];
      };
      const click = { action: "click", x: 640, y: 780 };
      const done = step({ ...click, id: "step-1" });
      await delay(20);
      assert.deepEqual(await step({ action: "stop", id: "step-1" }), [200, undefined]);
      assert.deepEqual(await done, [409, "page_refused"]);
      assert.deepEqual(await step({ ...click, id: "step-2" }), [200, undefined]);
      assert.deepEqual(did, ["step-2"]);
      // The stop may overtake its step on the way.
      await step({ action: "stop", id: "step-3" });
      // However many were stopped since.
      for (let i = 0; i < 99; i++) await step({ action: "stop", id: `old-${i}` });
      assert.deepEqual(await step({ ...click, id: "step-3" }), [409, "page_refused"]);
      // One that has no name cannot be stopped, and is not taken for another that has none.
      did.length = 0;
      await step({ action: "stop" });
      assert.deepEqual(await Promise.all([step(click), step(click)]), [[200, undefined], [200, undefined]]);
      assert.equal(did.length, 2);
    });

    test("and what waited while it was stopped does not bring back one that was wiped meanwhile", async () => {
      let writing: Promise<number> | undefined;
      let wiped: Promise<Response> | undefined;
      const { harness } = withFile({
        "/browser/close": async () => {
          writing = write(vm);
          await letIn(harness, 3);
          wiped = vm.fetch(await signedRequest("DELETE", "/v1/vm"));
          await letIn(harness, 4);
          return cfResponse("{}");
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      await turn(vm, "stop");
      assert.equal((await wiped)?.status, 200);
      assert.equal(await writing, 410);
      assert.equal(harness.ctx.container.running, false);
      assert.equal(harness.startTokens.length, 1);
      assert.equal(harness.r2Objects.size, 0);
    });

    test("and what comes in after that wipe gets a new one, however much of it there is", async () => {
      const late: Promise<number>[] = [];
      const { harness } = withFile({
        "/browser/close": async () => {
          late.push(write(vm));
          await letIn(harness, 3);
          void vm.fetch(await signedRequest("DELETE", "/v1/vm"));
          await letIn(harness, 4);
          // The person is a member again, and the stop is still not over.
          late.push(write(vm), write(vm), write(vm));
          await letIn(harness, 7);
          return cfResponse("{}");
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      await turn(vm, "stop");
      assert.deepEqual(await Promise.all(late), [410, 200, 200, 200]);
      assert.equal(harness.startTokens.length, 2);
    });

    test("and giving the browser back does not wait for the files to be saved", async () => {
      let let_go = () => {};
      const { harness } = withFile({
        "/backup/export": async (request) => {
          const { target } = (await request.json()) as { target: string };
          if (target === "workspace") await new Promise<void>((resolve) => (let_go = resolve));
          return cfResponse("files");
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      const to = async (control: string) =>
        (await vm.fetch(await signedRequest("PUT", "/v1/browser/control", { control }))).status;
      assert.equal(await to("person"), 200);
      const saving = vm.periodicBackup();
      const given = await Promise.race([to("agent"), delay(500, "waits")]);
      let_go();
      await saving;
      assert.equal(given, 200);
      assert.ok(saved(harness));
    });

    test("but not when it took so long to start that the hub gave up, and then its browser is left open", async (t) => {
      let started = () => {};
      let restores = 0;
      const { harness } = withFile({
        "/backup/restore": () => {
          restores += 1;
          return new Promise((resolve) => (started = () => resolve(cfResponse("{}"))));
        },
      });
      const vm = await newVm(harness);
      await slowProfile(harness).then(({ release }) => release());
      const opening = openPage(vm);
      while (restores < 1) await settled();
      mock.timers.enable({ apis: ["setTimeout"] });
      t.after(() => mock.timers.reset());
      let stopped: Turned | undefined;
      void turn(vm, "stop").then((answer) => (stopped = answer));
      while (!stopped) {
        mock.timers.tick(89_000);
        await settled();
      }
      assert.equal(stopped.status, 503);
      mock.timers.reset();
      started();
      while (restores < 2) await settled();
      started();
      await opening;
      for (let i = 0; i < 5; i++) await settled();
      assert.ok(!harness.daemonHits.some(({ path }) => path === "/browser/close"));
    });

    describe("and after a wipe no machine starts on the files from before it", () => {
      type Harness = ReturnType<typeof createFakeHarness>;
      type Bucket = Record<"list" | "delete" | "put", (...args: never[]) => Promise<unknown>>;
      const wipe = async (vm: InstanceType<typeof UserVm>) =>
        vm.fetch(await signedRequest("DELETE", "/v1/vm"));
      const before = async (harness: Harness) => {
        const key = `vms/${ORG_ID}/${PERSON_ID}/workspace.tar.zst.enc`;
        const files = new TextEncoder().encode("old");
        harness.r2Objects.set(key, await encryptSnapshot(files, SECRET, ORG_ID, PERSON_ID, "workspace"));
      };
      /** The next call of this kind waits until it is let go. */
      const hold = (harness: Harness, call: keyof Bucket) => {
        const bucket = harness.env.VM_STORAGE as unknown as Bucket;
        const does = bucket[call];
        let arrived = () => {};
        let go = () => {};
        const reached = new Promise<void>((resolve) => (arrived = resolve));
        const released = new Promise<void>((resolve) => (go = resolve));
        bucket[call] = async (...args) => {
          bucket[call] = does;
          arrived();
          await released;
          return does(...args);
        };
        return { reached, go };
      };
      const restored = ({ daemonHits }: Harness) =>
        daemonHits.filter(({ path }) => path.startsWith("/backup/restore")).length;
      /** Long enough for a machine to start and fill itself, if it would. */
      const nothingStarts = async (harness: Harness) => {
        const starts = harness.startTokens.length;
        await delay(60);
        assert.equal(harness.startTokens.length, starts, "it started before they were gone");
      };

      test("while they are still being deleted", async () => {
        const { harness, kept } = withFile();
        const vm = await newVm(harness);
        await openPage(vm);
        await turn(vm, "stop");
        assert.equal(await kept(), "old");
        const list = hold(harness, "list");
        const wiped = wipe(vm);
        await list.reached;
        const late = [write(vm), write(vm)];
        await letIn(harness, 5);
        await nothingStarts(harness);
        list.go();
        assert.equal((await wiped).status, 200);
        assert.deepEqual(await Promise.all(late), [200, 200]);
        assert.equal(harness.startTokens.length, 2);
        assert.equal(restored(harness), 0);
        assert.equal(harness.r2Objects.size, 0);
      });

      test("while a save of them is still on its way", async () => {
        const { harness } = withFile();
        const vm = await newVm(harness);
        await openPage(vm);
        const put = hold(harness, "put");
        const saving = vm.periodicBackup();
        await put.reached;
        const wiped = wipe(vm);
        await letIn(harness, 2);
        const late = write(vm);
        await letIn(harness, 3);
        await nothingStarts(harness);
        put.go();
        await saving;
        assert.equal((await wiped).status, 200);
        assert.equal(await late, 200);
        assert.equal(restored(harness), 0);
        assert.equal(harness.r2Objects.size, 0);
      });

      test("when this object was started again before they were deleted", async () => {
        const { harness } = withFile();
        await before(harness);
        for (const [key, value] of [
          ["org_id", ORG_ID],
          ["person_id", PERSON_ID],
          ["wipe_epoch", "1"],
          ["wiped", "1"],
        ] as const)
          harness.sql.meta.set(key, value);
        // Nor had the machine itself ended.
        harness.ctx.container.start({ env: { DAEMON_TOKEN: "old" } });
        const vm = await newVm(harness);
        assert.deepEqual(await Promise.all([write(vm), write(vm)]), [200, 200]);
        assert.equal(harness.startTokens.length, 2);
        assert.equal(restored(harness), 0);
        assert.equal(harness.r2Objects.size, 0);
      });

      test("when deleting them failed, until it works", async () => {
        const { harness } = withFile();
        await before(harness);
        const bucket = harness.env.VM_STORAGE as unknown as Bucket;
        const does = bucket.delete;
        bucket.delete = async () => {
          throw new Error("R2 is down");
        };
        const vm = await newVm(harness);
        await assert.rejects(wipe(vm), /R2 is down/);
        const answer = await vm.fetch(await signedPost("/v1/fs/write", { path: "a", content: "b" }));
        assert.equal(answer.status, 503);
        assert.equal(((await answer.json()) as { code: string }).code, "not_wiped");
        assert.equal(harness.startTokens.length, 0);
        assert.equal(harness.sql.meta.get("wiped"), "1");
        bucket.delete = does;
        assert.equal(await write(vm), 200);
        assert.equal(restored(harness), 0);
        assert.equal(harness.r2Objects.size, 0);
      });

      test("and what waited for that is refused if it is wiped once more", async () => {
        const { harness } = withFile();
        const vm = await newVm(harness);
        await openPage(vm);
        const list = hold(harness, "list");
        const first = wipe(vm);
        await list.reached;
        const between = write(vm);
        await letIn(harness, 3);
        const second = wipe(vm);
        await letIn(harness, 4);
        const after = write(vm);
        await letIn(harness, 5);
        list.go();
        assert.deepEqual([(await first).status, (await second).status], [200, 200]);
        assert.deepEqual([await between, await after], [410, 200]);
        assert.equal(harness.startTokens.length, 2);
      });
    });

    test("and an older save that is slow does not land on the one made as the person stopped it", async () => {
      let first = true;
      const { file, harness, kept } = withFile({
        "/backup/export": async (request) => {
          const held = file.holds;
          const { target } = (await request.json()) as { target: string };
          const slow = first || target === "browser-profile";
          first = false;
          // The slow one is done while the profile is still being saved, so before the machine stops.
          if (slow) await delay(target === "browser-profile" ? 150 : 50);
          return cfResponse(held);
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      const older = vm.periodicBackup();
      while (first) await settled();
      assert.equal(await write(vm), 200);
      assert.equal((await turn(vm, "stop")).changed, true);
      await older;
      assert.equal(await kept(), "new");
    });

    test("but not when saving takes longer than the hub waits for it, and then it takes work again", async (t) => {
      let answer = () => {};
      const { harness } = withFile({
        "/backup/export": () => new Promise((resolve) => (answer = () => resolve(cfResponse("old")))),
      });
      const vm = await newVm(harness);
      await openPage(vm);
      mock.timers.enable({ apis: ["setTimeout"] });
      t.after(() => mock.timers.reset());
      const stopped = turn(vm, "stop");
      while (!harness.daemonHits.some(({ path }) => path === "/backup/export")) await settled();
      mock.timers.tick(89_000);
      const { status, code } = await stopped;
      assert.deepEqual([status, code], [503, "not_saved"]);
      assert.equal(await write(vm), 200);
      answer();
      for (let i = 0; i < 5; i++) await settled();
      assert.equal(harness.ctx.container.running, true, "it was told to be on still");
      assert.equal(harness.startTokens.length, 1);
    });

    test("and one that does not stop when the person says so is killed a minute later, not woken by a second Stop", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const { harness } = withFile();
      const vm = await newVm(harness);
      await openPage(vm);
      harness.ctx.container.signal = () => {};
      assert.equal((await turn(vm, "stop")).changed, true);
      assert.equal((await turn(vm, "stop")).changed, false);
      assert.equal(harness.startTokens.length, 1);
      await minutesPass(vm, harness, 2);
      assert.equal(harness.ctx.container.running, false);
      assert.equal(harness.destroyCount, 1);
    });

    test("and so is one with a command that still runs on it", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const { harness } = withFile({ "/exec": () => cfResponse(new ReadableStream()) });
      const vm = await newVm(harness);
      await vm.fetch(await signedPost("/v1/exec", { command: "make all" }));
      harness.ctx.container.signal = () => {};
      assert.equal((await turn(vm, "stop")).changed, true);
      await minutesPass(vm, harness, 2);
      assert.equal(harness.ctx.container.running, false);
    });

    test("stopped after a new version of the Worker came, it is saved first all the same", async () => {
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: { "/backup/export": () => cfResponse("files") },
      });
      await openPage(await newVm(harness));
      const newer = await newVm(harness);
      assert.equal((await turn(newer, "stop")).changed, true);
      assert.equal(harness.ctx.container.running, false);
      assert.ok(saved(harness));
    });

    test("though a save that takes the object down with it left its row behind", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      let due = 0;
      let saves = 0;
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: {
          "/backup/export": () => {
            saves += 1;
            // Were the object reset now, the alarm's retry would run every row that is still due.
            for (const row of harness.sql.schedules.values())
              if (Number(row.time) <= Date.now() / 1000 && row.callback === "periodicBackup") due += 1;
            return cfResponse("files");
          },
        },
      });
      const vm = await newVm(harness);
      await (await vm.fetch(await signedPost("/v1/exec", { command: "ls" }))).json();
      await minutesPass(vm, harness, 6);
      assert.ok(saves > 0);
      assert.equal(due, 0);
    });

    test("though a save never answers", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      const timeout = AbortSignal.timeout;
      t.mock.method(AbortSignal, "timeout", (ms: number) => {
        if (ms !== 5 * 60_000) return timeout.call(AbortSignal, ms);
        const soon = new AbortController();
        setImmediate(() => soon.abort());
        return soon.signal;
      });
      t.after(() => mock.timers.reset());
      let hangs = true;
      const harness = createFakeHarness({
        bootDelayMs: 0,
        answers: {
          "/backup/export": (request) =>
            hangs
              ? new Promise((_, reject) => {
                  request.signal.addEventListener("abort", () => reject(new Error("Aborted")));
                })
              : cfResponse("files"),
        },
      });
      const vm = await newVm(harness);
      await openPage(vm);
      await minutesPass(vm, harness, 12);
      assert.equal(harness.ctx.container.running, true);
      hangs = false;
      await minutesPass(vm, harness, 2);
      assert.equal(harness.ctx.container.running, false);
    });

    test("though it never finished starting, and the next request gets a good one", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const harness = createFakeHarness({ bootDelayMs: 0 });
      const { reached, release } = await slowProfile(harness);
      const vm = await newVm(harness);
      const first = openPage(vm).then(
        () => "answered",
        () => "failed",
      );
      await reached;
      await minutesPass(vm, harness, 12);
      assert.equal(harness.ctx.container.running, false);

      // That read has still not answered.
      await openPage(vm);
      assert.equal(harness.startTokens.length, 2);
      const restores = () => harness.daemonHits.filter((h) => h.path.startsWith("/backup/restore"));
      const before = restores().length;
      release();
      assert.equal(await first, "failed");
      assert.equal(restores().length, before, "the old start puts nothing in the new machine");
    });

    test("and never saves the empty files of a machine that stopped while it was filled", async () => {
      const harness = createFakeHarness({ bootDelayMs: 0 });
      const { reached, release } = await slowProfile(harness);
      const vm = await newVm(harness);
      const first = openPage(vm).catch(() => {});
      await reached;
      harness.simulateSilentContainerStop();
      release();
      await first;
      assert.equal(harness.startTokens.length, 1, "no empty machine is started for the rest");
    });

    test("though it had no check when it was asked to stop", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const harness = createFakeHarness({ bootDelayMs: 0 });
      const vm = await newVm(harness);
      await openPage(vm);
      harness.sql.schedules.clear();
      harness.ctx.container.signal = () => {};
      mock.timers.tick(10 * 60_000);
      await vm.onActivityExpired();
      assert.equal(harness.ctx.container.running, true);
      await minutesPass(vm, harness, 2);
      assert.equal(harness.ctx.container.running, false);
    });

    test("though stopping it failed the first time", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const harness = createFakeHarness({ bootDelayMs: 0 });
      const vm = await newVm(harness);
      await openPage(vm);
      harness.ctx.container.signal = () => {
        throw new Error("Network connection lost.");
      };
      const destroy = harness.ctx.container.destroy;
      harness.ctx.container.destroy = async () => {
        harness.ctx.container.destroy = destroy;
        throw new Error("Network connection lost.");
      };

      await minutesPass(vm, harness, 14, () => vm.renewActivityTimeout());
      assert.equal(harness.ctx.container.running, false);
    });

    test("and a request that comes while it stops gets a new one, not the one on its way out", async (t) => {
      mock.timers.enable({ apis: ["Date"], now: START });
      t.after(() => mock.timers.reset());
      const harness = createFakeHarness({ bootDelayMs: 0 });
      const vm = await newVm(harness);
      await openPage(vm);
      const signal = harness.ctx.container.signal;
      let stopping = false;
      harness.ctx.container.signal = () => {
        stopping = true;
      };
      for (let i = 0; i < 12 && !stopping; i++) await minutesPass(vm, harness, 1);
      assert.ok(stopping);
      harness.ctx.container.signal = signal;

      const status = await vm.fetch(await signedRequest("GET", "/v1/browser/status"));
      assert.equal(((await status.json()) as { running: boolean }).running, false);
      await openPage(vm);
      assert.equal(harness.startTokens.length, 2);
      await minutesPass(vm, harness, 5);
      assert.equal(harness.ctx.container.running, true);
    });
  });
});
