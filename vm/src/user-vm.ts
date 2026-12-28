// Per-person Durable Object + Cloudflare Container manager: SQLite replay protection, per-boot
// daemon token auth, control handover, encrypted R2 snapshots (workspace + browser profile),
// periodic backups, graceful sleep backup, and epoch-fenced hard wipe.
import { Container, type StopParams } from "@cloudflare/containers";
import {
  checkOutboundUrl,
  extractLiveTicketProtocol,
  type JtiStore,
  verifyControlRequest,
  verifyLiveTicket,
  vmIdFor,
} from "./auth.ts";
import { decryptSnapshot, encryptSnapshot, type SnapshotPurpose } from "./crypto.ts";

export interface Env {
  USER_VM: DurableObjectNamespace;
  VM_STORAGE: R2Bucket;
  HUB_SANDBOX_SECRET: string;
  HUB_DOMAIN?: string;
  VM_LOCATION_HINT?: string;
}

export type Control = "agent" | "person";

const BACKUP_INTERVAL_SECONDS = 5 * 60;
const WIPE_CLOSE_CODE = 4003;
const IDLE_MS = 10 * 60 * 1000;
const IDLE_CHECK_SECONDS = 60;
/** How long one that cannot be saved is kept up, trying again, before its files are given up. */
const UNSAVED_MAX_MS = 24 * 60 * 60 * 1000;
const BACKUP_TIMEOUT_MS = 5 * 60 * 1000;
/** The hub waits 90 s for a Stop (`turn` in agent/lib/vm.ts), then says that it did not work. */
const STOP_MAX_MS = 85 * 1000;
/** The longest a command may run (the daemon's own limit). */
const COMMAND_MAX_MS = 30 * 60 * 1000;
/** RFB messages a person's hand sends: KeyEvent, PointerEvent, ClientCutText, QEMU extended key. */
const RFB_INPUT = new Set([4, 5, 6, 255]);
export const CONTROL_MAX_MS = 30 * 60 * 1000;
export const CONTROL_DISCONNECT_GRACE_MS = 60 * 1000;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function randomDaemonToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] as number).toString(16).padStart(2, "0");
  }
  return hex;
}

export class UserVm extends Container<Env> {
  override defaultPort = 8080;
  override sleepAfter = "10m";
  override enableInternet = true;
  override pingEndpoint = "container/health";

  readonly #activeLiveClients = new Set<WebSocket>();
  /** Snapshots the machine is giving us now. */
  #exports = 0;
  readonly #inFlightBackups = new Map<Promise<void>, SnapshotPurpose>();
  readonly #jtiStore: JtiStore;
  #backupScheduled = false;
  #restoredInMemory = false;
  #restorePromise: Promise<void> | null = null;
  #stopping: Promise<void> | null = null;
  /** A wipe that is not over: what was saved may still be in R2. */
  #purging: Promise<void> | null = null;
  #bootGeneration = 0;
  #inFlightBootGeneration: number | null = null;
  #daemonToken: string | null = null;
  #wipeEpoch = 0;
  #schemaReady = false;
  #lastRequestMs = 0;
  /** The mouse and key steps that were stopped, by the hub's id for each: one may still wait for the machine to wake. */
  #stoppedSteps = new Set<unknown>();

  constructor(ctx: ConstructorParameters<typeof Container<Env>>[0], env: Env) {
    super(ctx, env);
    this.#jtiStore = {
      consume: (jti, expiresAtSec, nowSec) => this.#consumeJti(jti, expiresAtSec, nowSec),
    };
    this.ctx.blockConcurrencyWhile(async () => {
      this.#ensureSchema();
      this.#wipeEpoch = Number(this.#getMeta("wipe_epoch") ?? "0") || 0;
      const persistedToken = this.#getMeta("daemon_token");
      if (persistedToken) {
        this.#daemonToken = persistedToken;
        this.envVars = this.#buildEnvVars(persistedToken);
        if (this.#isContainerRunning() && this.#getMeta("restored_boot_token") === persistedToken) {
          this.#restoredInMemory = true;
        }
      }
      // A new version of this Worker finds the machines the old one started.
      if (this.#isContainerRunning()) {
        if (this.#lastUsedMs() === 0) this.#used();
        await this.onStart();
      }
    });
  }

  #ensureSchema(): void {
    if (this.#schemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS vm_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS used_jti (
        jti TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_used_jti_expires ON used_jti (expires_at);
    `);
    this.#schemaReady = true;
  }

  #getMeta(key: string): string | null {
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM vm_meta WHERE key = ?", key)
      .toArray();
    return rows[0]?.value ?? null;
  }

  #setMeta(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO vm_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  #deleteMeta(key: string): void {
    this.ctx.storage.sql.exec("DELETE FROM vm_meta WHERE key = ?", key);
  }

  #consumeJti(jti: string, expiresAtSec: number, nowSec: number): boolean {
    this.ctx.storage.sql.exec("DELETE FROM used_jti WHERE expires_at <= ?", nowSec);
    const existing = this.ctx.storage.sql
      .exec<{ jti: string }>("SELECT jti FROM used_jti WHERE jti = ?", jti)
      .toArray();
    if (existing.length > 0) return false;
    this.ctx.storage.sql.exec(
      "INSERT INTO used_jti (jti, expires_at) VALUES (?, ?)",
      jti,
      expiresAtSec,
    );
    return true;
  }

  protected nowMs(): number {
    return Date.now();
  }

  #control(): Control {
    return this.#getMeta("control") === "person" ? "person" : "agent";
  }

  #resetControlMeta(): void {
    this.#setMeta("control", "agent");
    this.#deleteMeta("control_expires_at");
    this.#deleteMeta("control_disconnected_at");
    this.deleteSchedules("expireAbandonedControl");
  }

  async #scheduleControlExpiry(remainingMs: number): Promise<void> {
    this.deleteSchedules("expireAbandonedControl");
    // Pad by +1s because `@cloudflare/containers` `schedule(seconds, ...)` floors timestamps to whole seconds.
    const delaySeconds = Math.max(1, Math.ceil(remainingMs / 1000) + 1);
    await this.schedule(delaySeconds, "expireAbandonedControl", {});
  }

  /**
   * Automatically returns browser control to the agent when a Take over expires (30 min hard cap)
   * or has had zero connected live-view viewers for >= 60s.
   */
  async #expireControlIfNeeded(): Promise<boolean> {
    if (this.#control() !== "person") return false;
    const now = this.nowMs();
    const expiresAt = Number(this.#getMeta("control_expires_at") ?? "0") || 0;
    let disconnectedAt = Number(this.#getMeta("control_disconnected_at") ?? "0") || 0;
    const hardExpired = expiresAt === 0 || now >= expiresAt;
    const idleExpired =
      this.#activeLiveClients.size === 0 &&
      disconnectedAt > 0 &&
      now - disconnectedAt >= CONTROL_DISCONNECT_GRACE_MS;

    if (!hardExpired && !idleExpired) {
      if (this.#activeLiveClients.size === 0 && disconnectedAt === 0) {
        disconnectedAt = now;
        this.#setMeta("control_disconnected_at", String(now));
      }
      const hardRemaining = expiresAt - now;
      const idleRemaining =
        this.#activeLiveClients.size === 0
          ? disconnectedAt + CONTROL_DISCONNECT_GRACE_MS - now
          : Number.POSITIVE_INFINITY;
      const remainingMs = Math.min(idleRemaining, hardRemaining);
      await this.#scheduleControlExpiry(remainingMs).catch(() => {});
      return false;
    }

    this.#resetControlMeta();
    if (this.#isContainerRunning() && this.#restoredInMemory && this.#daemonToken) {
      try {
        const ctrlRes = await this.containerFetch(
          this.#daemonRequest("/browser/control", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ control: "agent" }),
          }),
        );
        await this.#drainResponse(ctrlRes);
      } catch {
        // Best-effort sync to running daemon; next boot also syncs control.
      }
      const orgId = this.#getMeta("org_id");
      const personId = this.#getMeta("person_id");
      if (orgId && personId) {
        await this.#backupSnapshot(orgId, personId, "browser-profile").catch(() => {});
      }
    }
    return true;
  }

  /** Scheduled callback invoked after live-view disconnect grace or max takeover duration. */
  async expireAbandonedControl(): Promise<void> {
    await this.#expireControlIfNeeded();
  }

  #currentWipeEpoch(): number {
    const persisted = Number(this.#getMeta("wipe_epoch") ?? "0") || 0;
    if (persisted > this.#wipeEpoch) this.#wipeEpoch = persisted;
    return this.#wipeEpoch;
  }

  #bumpWipeEpoch(): number {
    const next = this.#currentWipeEpoch() + 1;
    this.#wipeEpoch = next;
    this.#setMeta("wipe_epoch", String(next));
    return next;
  }

  #isContainerRunning(): boolean {
    return this.ctx.container?.running === true;
  }

  /** Up, with the person's files in place, and not on its way down. */
  /** One without its token is on its way down: whatever needs it next gets a new one. */
  #isOn(): boolean {
    return this.#isContainerRunning() && !!(this.#daemonToken ?? this.#getMeta("daemon_token"));
  }

  #isAwake(): boolean {
    return this.#isContainerRunning() && this.#restoredInMemory;
  }

  #buildEnvVars(daemonToken: string): Record<string, string> {
    return {
      DAEMON_TOKEN: daemonToken,
      ...(this.env.HUB_DOMAIN ? { HUB_DOMAIN: this.env.HUB_DOMAIN } : {}),
    };
  }

  #requireDaemonToken(): string {
    const token = this.#daemonToken ?? this.#getMeta("daemon_token");
    if (!token) {
      throw new Error("Container daemon token is not initialized.");
    }
    this.#daemonToken = token;
    return token;
  }

  /** Creates a Request to the container daemon authenticated with this boot's DAEMON_TOKEN. */
  #daemonRequest(path: string, init: RequestInit = {}): Request {
    const headers = new Headers(init.headers);
    headers.set("x-daemon-token", this.#requireDaemonToken());
    return new Request(`http://container${path}`, { ...init, headers });
  }

  /** Always drain containerFetch bodies to EOF so Cloudflare's inflight counter returns to 0 cleanly. */
  async #drainResponse(res: Response): Promise<void> {
    try {
      await res.arrayBuffer();
    } catch {
      try {
        await res.body?.cancel();
      } catch {
        // Body may already be consumed or closed.
      }
    }
  }

  #r2Prefix(orgId: string, personId: string): string {
    return `vms/${orgId}/${personId}/`;
  }

  #snapshotKey(orgId: string, personId: string, purpose: SnapshotPurpose): string {
    return `${this.#r2Prefix(orgId, personId)}${purpose}.tar.zst.enc`;
  }

  /** Binds this Durable Object instance to a single verified `(orgId, personId)` principal. */
  #bindPrincipal(orgId: string, personId: string): boolean {
    const existingOrg = this.#getMeta("org_id");
    const existingPerson = this.#getMeta("person_id");
    if (existingOrg && existingPerson) {
      return existingOrg === orgId && existingPerson === personId;
    }
    this.#setMeta("org_id", orgId);
    this.#setMeta("person_id", personId);
    this.#setMeta("wiped", "0");
    return true;
  }

  /**
   * Reset in-memory restore state when the container stops while no newer boot is in flight.
   * Never wipe DAEMON_TOKEN or `#restorePromise` here: `@cloudflare/containers`'
   * `startAndWaitForPorts()` invokes pending `onStop()` callbacks via `syncPendingStoppedEvents()`
   * right as a new boot starts with a freshly generated token.
   */
  override onStop(_params: StopParams): void {
    if (this.#inFlightBootGeneration !== null || this.#restorePromise !== null) {
      return;
    }
    this.#restoredInMemory = false;
    this.#deleteMeta("restored_boot_token");
    if (this.#control() === "person") {
      this.#resetControlMeta();
    }
  }

  /** Ensures container is running with a per-boot DAEMON_TOKEN and restores R2 before serving. */
  async #ensureReady(orgId: string, personId: string): Promise<void> {
    // Coalesce concurrent boots FIRST before inspecting container state, rotating DAEMON_TOKEN,
    // or clearing restore state so simultaneous requests share one boot, token, and R2 restore.
    if (this.#restorePromise) return this.#restorePromise;
    // It would fill itself with what a wipe has yet to delete (`fetch` waits for that).
    if (this.#getMeta("wiped") === "1") throw new Error("VM has been wiped.");

    const running = this.#isContainerRunning();
    const hasToken = Boolean(this.#daemonToken ?? this.#getMeta("daemon_token"));
    if (running && hasToken && this.#restoredInMemory) {
      return;
    }

    const bootGen = ++this.#bootGeneration;
    this.#inFlightBootGeneration = bootGen;

    let readyTask!: Promise<void>;
    readyTask = this.#bootAndRestore(orgId, personId, bootGen).finally(() => {
      if (this.#restorePromise === readyTask) {
        this.#restorePromise = null;
      }
      if (this.#inFlightBootGeneration === bootGen) {
        this.#inFlightBootGeneration = null;
      }
    });

    this.#restorePromise = readyTask;
    return readyTask;
  }

  async #bootAndRestore(orgId: string, personId: string, bootGen: number): Promise<void> {
    try {
      let bootToken: string;
      if (!this.#isContainerRunning()) {
        this.#restoredInMemory = false;
        this.#deleteMeta("restored_boot_token");
        bootToken = randomDaemonToken();
        this.#daemonToken = bootToken;
        this.#setMeta("daemon_token", bootToken);
        this.envVars = this.#buildEnvVars(bootToken);
        await this.startAndWaitForPorts(undefined, undefined, { envVars: this.envVars });
      } else if (!this.#daemonToken && !this.#getMeta("daemon_token")) {
        // Running container with unknown token (should not happen): restart cleanly with a fresh token.
        this.#restoredInMemory = false;
        this.#deleteMeta("restored_boot_token");
        await this.destroy().catch(() => {});
        if (this.#bootGeneration !== bootGen) {
          throw new Error("Container boot superseded.");
        }
        bootToken = randomDaemonToken();
        this.#daemonToken = bootToken;
        this.#setMeta("daemon_token", bootToken);
        this.envVars = this.#buildEnvVars(bootToken);
        await this.startAndWaitForPorts(undefined, undefined, { envVars: this.envVars });
      } else {
        bootToken = this.#requireDaemonToken();
        this.envVars = this.#buildEnvVars(bootToken);
        await this.startAndWaitForPorts();
        if (this.#bootGeneration !== bootGen) {
          throw new Error("Container boot superseded.");
        }
        if (this.#getMeta("restored_boot_token") === bootToken) {
          this.#restoredInMemory = true;
          return;
        }
      }

      if (this.#bootGeneration !== bootGen) {
        throw new Error("Container boot superseded.");
      }

      await this.#restoreFromR2(orgId, personId, bootGen);

      if (this.#bootGeneration !== bootGen) {
        throw new Error("Container boot superseded.");
      }

      // Only mark restored AFTER both R2 restores succeed with res.ok === true!
      this.#restoredInMemory = true;
      this.#setMeta("restored_boot_token", bootToken);

      const ctrlRes = await this.containerFetch(
        this.#daemonRequest("/browser/control", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ control: this.#control() }),
        }),
      );
      await this.#drainResponse(ctrlRes);
    } catch (error) {
      if (this.#bootGeneration === bootGen) {
        this.#restoredInMemory = false;
        if (!this.#isContainerRunning()) {
          this.#daemonToken = null;
          this.#deleteMeta("daemon_token");
          this.#deleteMeta("restored_boot_token");
        }
      }
      throw error;
    }
  }

  async #restoreSnapshot(
    orgId: string,
    personId: string,
    purpose: SnapshotPurpose,
    bootGen: number,
  ): Promise<void> {
    const obj = await this.env.VM_STORAGE.get(this.#snapshotKey(orgId, personId, purpose));
    if (!obj) return;
    const encrypted = new Uint8Array(await obj.arrayBuffer());
    const plaintext = await decryptSnapshot(
      encrypted,
      this.env.HUB_SANDBOX_SECRET,
      orgId,
      personId,
      purpose,
    );
    // The library would start a new, empty machine for this one half, and the empty other half
    // would be saved over the person's files.
    if (this.#bootGeneration !== bootGen || !this.#isContainerRunning()) {
      throw new Error("The machine stopped while it was filled.");
    }
    const res = await this.containerFetch(
      this.#daemonRequest(`/backup/restore?target=${purpose}`, {
        method: "POST",
        headers: { "content-type": "application/zstd" },
        body: plaintext.slice().buffer,
      }),
    );
    const ok = res.ok;
    const status = res.status;
    await this.#drainResponse(res);
    if (!ok) {
      throw new Error(`Failed to restore ${purpose} snapshot (status ${status}).`);
    }
  }

  async #restoreFromR2(orgId: string, personId: string, bootGen: number): Promise<void> {
    await this.#restoreSnapshot(orgId, personId, "workspace", bootGen);
    await this.#restoreSnapshot(orgId, personId, "browser-profile", bootGen);
  }

  async #exported(purpose: SnapshotPurpose): Promise<Uint8Array> {
    this.#exports += 1;
    try {
      const res = await this.containerFetch(
        this.#daemonRequest("/backup/export", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ target: purpose }),
          signal: AbortSignal.timeout(BACKUP_TIMEOUT_MS),
        }),
      );
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!res.ok) throw new Error(`Backup of ${purpose} failed (status ${res.status}).`);
      return bytes;
    } finally {
      this.#exports -= 1;
    }
  }

  async #backupSnapshot(
    orgId: string,
    personId: string,
    purpose: SnapshotPurpose,
  ): Promise<void> {
    // In turn: an older save that lands last would take the newer one's place.
    // ponytail: the write to R2 has no time limit of its own, so one that never ends holds up those
    // after it until the machine is ended a day later.
    const earlier = [...this.#inFlightBackups].filter(([, of]) => of === purpose).map(([save]) => save);
    const task = (async () => {
      await Promise.allSettled(earlier);
      // Never back up an un-restored or wiped container — prevents empty containers clobbering R2.
      if (
        !this.#restoredInMemory ||
        this.#getMeta("wiped") === "1" ||
        !this.#isContainerRunning()
      ) {
        return;
      }
      const epoch = this.#currentWipeEpoch();
      // What is written from here on may not be in it, and marks it "1" again.
      if (purpose === "workspace") this.#setMeta("dirty", "saving");
      const plaintext = await this.#exported(purpose);
      if (plaintext.byteLength === 0) return;
      const encrypted = await encryptSnapshot(
        plaintext,
        this.env.HUB_SANDBOX_SECRET,
        orgId,
        personId,
        purpose,
      );
      // Epoch + tombstone fence right before R2 write so a concurrent hard wipe is always final.
      if (
        !this.#restoredInMemory ||
        this.#getMeta("wiped") === "1" ||
        this.#currentWipeEpoch() !== epoch
      ) {
        return;
      }
      await this.env.VM_STORAGE.put(this.#snapshotKey(orgId, personId, purpose), encrypted, {
        httpMetadata: { contentType: "application/octet-stream" },
      });
      if (
        purpose === "workspace" &&
        this.#getMeta("dirty") === "saving" &&
        this.#getMeta("wiped") !== "1" &&
        this.#currentWipeEpoch() === epoch
      ) {
        this.#setMeta("dirty", "0");
      }
    })();

    this.#inFlightBackups.set(task, purpose);
    try {
      await task;
    } finally {
      this.#inFlightBackups.delete(task);
    }
  }

  async #backupAll(): Promise<void> {
    if (!this.#restoredInMemory || this.#getMeta("wiped") === "1") return;
    const orgId = this.#getMeta("org_id");
    const personId = this.#getMeta("person_id");
    if (!orgId || !personId) return;
    // One that fails does not keep the other from being saved.
    let failed: unknown;
    for (const purpose of ["workspace", "browser-profile"] as const) {
      await this.#backupSnapshot(orgId, personId, purpose).catch((error) => {
        console.error(error);
        failed = error;
      });
    }
    if (failed) throw failed;
  }

  async #markDirtyAndScheduleBackup(): Promise<void> {
    this.#setMeta("dirty", "1");
    if (this.#backupScheduled) return;
    this.#backupScheduled = true;
    // Use `@cloudflare/containers` scheduler so we never clobber the internal sleepAfter alarm.
    await this.schedule(BACKUP_INTERVAL_SECONDS, "periodicBackup", {});
  }

  /** Periodic 5-minute backup callback invoked by `@cloudflare/containers` scheduler. */
  async periodicBackup(): Promise<void> {
    this.#backupScheduled = false;
    // The library drops the row only after this returns. A backup that resets the object would run
    // again at once, for ever, and the idle check would never get its turn.
    this.deleteSchedules("periodicBackup");
    this.ctx.storage.sql.exec(
      "DELETE FROM used_jti WHERE expires_at <= ?",
      Math.floor(Date.now() / 1000),
    );
    if (!this.#restoredInMemory || this.#getMeta("wiped") === "1") return;
    const dirty = (this.#getMeta("dirty") ?? "0") !== "0";
    const browserActive = this.#getMeta("browser_active") === "1";
    if (!dirty && !browserActive) return;
    await this.#backupAll().catch(() => {});
    if (browserActive && this.#getMeta("wiped") !== "1") {
      this.#backupScheduled = true;
      await this.schedule(BACKUP_INTERVAL_SECONDS, "periodicBackup", {});
    }
  }

  /** Marks use by the agent or the person. Backups, pictures and status checks are not use. */
  #used(): void {
    const now = this.nowMs();
    // A moving mouse is many messages: one write covers 10 s of them.
    if (now - this.#lastUsedMs() >= 10_000) this.#setMeta("last_used_at", String(now));
  }

  #lastUsedMs(): number {
    return Number(this.#getMeta("last_used_at") ?? "0") || 0;
  }

  /**
   * How many commands run. The library counts what is still being answered. Each live view is one of
   * those for as long as it is open, and so is our own saving; anything beyond them is a command.
   */
  #commands(): number {
    const answering = Number(Reflect.get(this, "inflightRequests"));
    return answering - this.#activeLiveClients.size - this.#exports;
  }

  /** The library calls it once the container is up: from then on its use is checked. */
  override async onStart(): Promise<void> {
    this.deleteSchedules("sleepIfUnused");
    await this.schedule(IDLE_CHECK_SECONDS, "sleepIfUnused", {});
  }

  /**
   * Stops a machine nobody has used for 10 minutes. `sleepAfter` alone never does: the library
   * renews it on every request to the container, so our own backups and an open live view held it up.
   */
  async sleepIfUnused(): Promise<void> {
    if (!this.#isContainerRunning()) return;
    // The next check first: whatever fails below must not end them.
    await this.onStart();
    // Told to stop, it is not held up by what still runs on it.
    if (
      this.#restoredInMemory &&
      this.#commands() > 0 &&
      this.nowMs() - this.#lastRequestMs < COMMAND_MAX_MS
    ) {
      this.#used();
    }
    const unusedMs = this.nowMs() - this.#lastUsedMs();
    if (unusedMs < IDLE_MS) return;
    if (this.#restoredInMemory && unusedMs < UNSAVED_MAX_MS) return this.onActivityExpired();
    // It was asked to stop a minute ago and has not, it never came up right, or it cannot be saved.
    // A start that hangs is given up with it, or every later request would wait for that one.
    this.#bootGeneration += 1;
    this.#inFlightBootGeneration = null;
    this.#restorePromise = null;
    await this.destroy();
  }

  /** Graceful backup before the container sleeps. */
  override async onActivityExpired(): Promise<void> {
    try {
      await this.#backupAll();
    } catch {
      return; // Stopping now would lose what was not saved: the next check tries again.
    }
    // Used again while it was being saved: stopping now would cut that off.
    if (this.nowMs() - this.#lastUsedMs() < IDLE_MS) return;
    await this.#sleep();
  }

  /** Saves it and stops it because the person says so. What else is asked of it waits (`fetch`). */
  #stop(orgId: string, personId: string): Promise<void> {
    this.#stopping ??= (async () => {
      const limit = new AbortController();
      const late = new Promise<never>((_, reject) => {
        limit.signal.addEventListener("abort", () => reject(limit.signal.reason));
      });
      const timer = setTimeout(
        () => limit.abort(new Error("Saving it took too long.")),
        STOP_MAX_MS,
      );
      try {
        await Promise.race([this.#saveToStop(orgId, personId, limit.signal), late]);
      } finally {
        clearTimeout(timer);
      }
      await this.#sleep();
    })().finally(() => {
      this.#stopping = null;
    });
    return this.#stopping;
  }

  async #saveToStop(orgId: string, personId: string, limit: AbortSignal): Promise<void> {
    // This object may be newer than the machine: until it knows whose files are on it, it saves none.
    await this.#ensureReady(orgId, personId);
    // Given up by now, it stays on, and the browser on it is in use.
    limit.throwIfAborted();
    // Before the browser is asked to close, which would count as one.
    let commands = this.#commands();
    // Chromium writes a fresh sign-in down after half a minute, or as it closes.
    const closed = await this.containerFetch(
      this.#daemonRequest("/browser/close", { method: "POST" }),
    );
    await this.#drainResponse(closed);
    if (!closed.ok) throw new Error(`Its browser did not close (status ${closed.status}).`);
    // Again for as long as something wrote a file or a command ended meanwhile. No new ones come in.
    let before: number;
    do {
      limit.throwIfAborted();
      before = commands;
      await this.#backupAll();
      commands = this.#commands();
    } while (this.#isAwake() && (this.#getMeta("dirty") === "1" || commands < before));
  }

  /** Stops it, saved as it is by now. */
  async #sleep(): Promise<void> {
    // One that is still up at the next check is killed.
    this.#deleteMeta("last_used_at");
    if (this.#control() === "person") {
      this.#resetControlMeta();
    }
    if (this.#inFlightBootGeneration === null && this.#restorePromise === null) {
      this.#restoredInMemory = false;
      // It answers for some seconds yet, and what it is given now is lost. Without its token the
      // next request starts a new one.
      this.#daemonToken = null;
      this.#deleteMeta("daemon_token");
      this.#deleteMeta("restored_boot_token");
    }
    // One whose start failed half way has no check yet.
    await this.onStart();
    await super.onActivityExpired();
  }

  /**
   * Hard wipe: records durable `wiped = 1` tombstone + bumps monotonic `wipe_epoch` (preserving
   * `used_jti` and `container_schedules`!), closes live sockets with 4003, and purges the rest.
   */
  async #hardWipe(orgId: string, personId: string): Promise<Response> {
    this.#bumpWipeEpoch();
    this.#setMeta("wiped", "1");
    this.#setMeta("dirty", "0");
    this.#setMeta("browser_active", "0");
    this.#resetControlMeta();
    this.#deleteMeta("daemon_token");
    this.#deleteMeta("restored_boot_token");

    this.#bootGeneration += 1;
    this.#inFlightBootGeneration = null;
    this.#backupScheduled = false;
    this.#restoredInMemory = false;
    this.#restorePromise = null;
    this.#daemonToken = null;
    this.deleteSchedules("periodicBackup");

    for (const ws of this.#activeLiveClients) {
      try {
        ws.close(WIPE_CLOSE_CODE, "VM wiped");
      } catch {
        // Ignore already-closed sockets.
      }
    }
    this.#activeLiveClients.clear();

    await this.#purge(orgId, personId);
    return json(200, { ok: true });
  }

  /**
   * Destroys the container without backup, waits for any in-flight backups to settle, and deletes all
   * R2 objects. One at a time: a late delete would take what the next machine saved.
   */
  #purge(orgId: string, personId: string): Promise<void> {
    const earlier = this.#purging;
    const purge = (async () => {
      await earlier?.catch(() => {});
      await this.destroy().catch(() => {});
      if (this.#inFlightBackups.size > 0) {
        await Promise.allSettled([...this.#inFlightBackups.keys()]);
      }

      const prefix = this.#r2Prefix(orgId, personId);
      let cursor: string | undefined;
      for (;;) {
        const page = await this.env.VM_STORAGE.list({ prefix, cursor });
        if (page.objects.length > 0) {
          await this.env.VM_STORAGE.delete(page.objects.map((obj) => obj.key));
        }
        if (!page.truncated) break;
        cursor = page.cursor;
      }
    })().finally(() => {
      if (this.#purging === purge) this.#purging = null;
    });
    this.#purging = purge;
    return purge;
  }

  async #handleLiveUpgrade(request: Request, url: URL): Promise<Response> {
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return json(426, {
        ok: false,
        code: "upgrade_required",
        error: "WebSocket upgrade required.",
      });
    }
    if (url.search) {
      return json(400, {
        ok: false,
        code: "query_not_allowed",
        error: "Pass ticket in Sec-WebSocket-Protocol only.",
      });
    }
    const vmId = url.pathname.slice("/live/".length);
    const extracted = extractLiveTicketProtocol(request.headers.get("sec-websocket-protocol"));
    if (!extracted) {
      return json(401, { ok: false, code: "missing_ticket", error: "Missing live-view ticket." });
    }
    const verified = await verifyLiveTicket({
      ticket: extracted.ticket,
      expectedVmId: vmId,
      secret: this.env.HUB_SANDBOX_SECRET,
      jtiStore: this.#jtiStore,
    });
    if (!verified.ok) {
      return json(401, { ok: false, code: verified.code, error: verified.error });
    }
    if (!this.#bindPrincipal(verified.orgId, verified.personId)) {
      return json(403, {
        ok: false,
        code: "principal_mismatch",
        error: "VM belongs to another principal.",
      });
    }
    if (this.#getMeta("wiped") === "1") {
      return json(410, { ok: false, code: "vm_wiped", error: "VM has been wiped." });
    }

    // Watching is not use: an old chat's panel must not start a machine to show an empty screen.
    if (!this.#isAwake() && !this.#restorePromise) {
      return json(409, { ok: false, code: "vm_asleep", error: "VM is asleep." });
    }

    await this.#expireControlIfNeeded();
    await this.#ensureReady(verified.orgId, verified.personId);
    // For the clock on its desktop: the machine itself does not know where the person is.
    const timeZone = String(request.cf?.timezone ?? "");
    const upstreamResponse = await super.fetch(
      this.#daemonRequest("/display", {
        headers: { Upgrade: "websocket", Connection: "Upgrade", "x-time-zone": timeZone },
      }),
    );
    const upstreamSocket = upstreamResponse.webSocket;
    if (!upstreamSocket) {
      await this.#drainResponse(upstreamResponse);
      return json(502, {
        ok: false,
        code: "display_unavailable",
        error: "Display stream unavailable.",
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    server.accept();
    upstreamSocket.accept();
    this.#activeLiveClients.add(server);
    this.#deleteMeta("control_disconnected_at");

    const markLiveDisconnected = () => {
      if (!this.#activeLiveClients.delete(server)) return;
      if (this.#activeLiveClients.size === 0 && this.#control() === "person") {
        const now = this.nowMs();
        this.#setMeta("control_disconnected_at", String(now));
        const expiresAt = Number(this.#getMeta("control_expires_at") ?? "0") || 0;
        const remainingMs =
          expiresAt > 0
            ? Math.min(CONTROL_DISCONNECT_GRACE_MS, Math.max(0, expiresAt - now))
            : CONTROL_DISCONNECT_GRACE_MS;
        void this.#scheduleControlExpiry(remainingMs).catch(() => {});
      }
    };

    const cleanup = () => {
      markLiveDisconnected();
      try {
        upstreamSocket.close();
      } catch {
        // Ignore already-closed upstream.
      }
    };
    server.addEventListener("message", async (event) => {
      const { data } = event;
      upstreamSocket.send(data);
      if (typeof data === "string") return;
      const [type] = new Uint8Array(
        data instanceof Blob ? await data.slice(0, 1).arrayBuffer() : data,
      );
      if (type === undefined || !RFB_INPUT.has(type) || this.#control() !== "person") return;
      this.#used();
      // What they do in Terminal and Files is saved every 5 minutes too, as the agent's work is.
      if (!this.#backupScheduled || this.#getMeta("dirty") !== "1") {
        await this.#markDirtyAndScheduleBackup();
      }
    });
    upstreamSocket.addEventListener("message", (event) => {
      server.send(event.data);
    });
    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);
    upstreamSocket.addEventListener("close", () => {
      markLiveDisconnected();
      try {
        server.close();
      } catch {
        // Ignore already-closed client.
      }
    });

    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "sec-websocket-protocol": extracted.protocol },
    });
  }

  override async fetch(request: Request): Promise<Response> {
    this.#ensureSchema();
    const url = new URL(request.url);
    if (url.pathname.startsWith("/live/")) {
      return this.#handleLiveUpgrade(request, url);
    }

    const isExecWsUpgrade =
      request.method === "GET" &&
      url.pathname === "/v1/exec/ws" &&
      (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";

    const rawBody = isExecWsUpgrade ? new Uint8Array(0) : new Uint8Array(await request.arrayBuffer());
    const verified = await verifyControlRequest({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: request.headers,
      body: rawBody,
      secret: this.env.HUB_SANDBOX_SECRET,
      jtiStore: this.#jtiStore,
    });
    if (!verified.ok) {
      return json(401, { ok: false, code: verified.code, error: verified.error });
    }
    if (!this.#bindPrincipal(verified.orgId, verified.personId)) {
      return json(403, {
        ok: false,
        code: "principal_mismatch",
        error: "VM belongs to another principal.",
      });
    }

    const { orgId, personId } = verified;
    if (request.method === "DELETE" && url.pathname === "/v1/vm") {
      return this.#hardWipe(orgId, personId);
    }

    // The person stops it now rather than in 10 minutes. Whatever runs on it ends.
    if (request.method === "POST" && url.pathname === "/v1/vm/stop") {
      if (this.#getMeta("wiped") === "1" || !this.#isOn()) {
        return json(200, { ok: true, changed: false });
      }
      try {
        await this.#stop(orgId, personId);
      } catch (error) {
        console.error(error);
        return json(503, { ok: false, code: "not_saved", error: "Its files could not be saved." });
      }
      return json(200, { ok: true, changed: true });
    }

    // What came in while it is stopped would be lost with it: that waits, and gets the next one.
    const isStatus = request.method === "GET" && url.pathname === "/v1/browser/status";
    if (!isStatus && this.#stopping) {
      const epoch = this.#currentWipeEpoch();
      await this.#stopping.catch(() => {});
      if (this.#currentWipeEpoch() !== epoch) {
        return json(410, { ok: false, code: "vm_wiped", error: "VM has been wiped." });
      }
    }

    const isWiped = this.#getMeta("wiped") === "1";

    // Read-only status and cleanup/stop calls must NEVER clear `wiped` or wake a wiped/sleeping VM.
    if (isStatus) {
      if (!isWiped) await this.#expireControlIfNeeded();
      return json(200, {
        ok: true,
        vmId: await vmIdFor(orgId, personId),
        control: isWiped ? "agent" : this.#control(),
        running: this.#isAwake(),
      });
    }

    if (request.method === "POST" && url.pathname === "/v1/browser/close") {
      if (isWiped || !this.#isOn()) {
        this.#setMeta("browser_active", "0");
        return json(200, { ok: true });
      }
    }

    let step: { action?: unknown; id?: unknown } = {};
    if (request.method === "POST" && url.pathname === "/v1/browser/computer") {
      step = JSON.parse(new TextDecoder().decode(rawBody) || "{}") as typeof step;
      if (step.action === "stop") {
        if (typeof step.id === "string") this.#stoppedSteps.add(step.id);
        // ponytail: only the latest hundred. An older one's step is long over.
        for (const oldest of this.#stoppedSteps) {
          if (this.#stoppedSteps.size <= 100) break;
          this.#stoppedSteps.delete(oldest);
        }
        if (isWiped || !this.#isOn()) return json(200, { ok: true });
      }
    }

    let isCleanupRemove = false;
    if (request.method === "POST" && url.pathname === "/v1/fs/remove") {
      const parsedRemove = JSON.parse(new TextDecoder().decode(rawBody) || "{}") as {
        cleanupOnly?: unknown;
      };
      isCleanupRemove = parsedRemove.cleanupOnly === true;
      if (isWiped || (isCleanupRemove && !this.#isOn())) {
        return json(200, { ok: true, skipped: true });
      }
    }

    if (request.method === "PUT" && url.pathname === "/v1/browser/control") {
      const parsedControl = JSON.parse(new TextDecoder().decode(rawBody) || "{}") as {
        control?: unknown;
      };
      if (parsedControl.control !== "agent" && parsedControl.control !== "person") {
        return json(400, {
          ok: false,
          code: "invalid_control",
          error: "Control must be agent or person.",
        });
      }
      if (isWiped && parsedControl.control === "agent") {
        return json(200, { ok: true, changed: false, control: "agent" });
      }
    }

    // Only an authenticated active-work call after a wipe provisions a fresh container (preserving
    // used_jti and container_schedules). The wipe alone counts wipe_epoch up: this is no second wipe
    // to those that came in after it too.
    if (isWiped) {
      const epoch = this.#currentWipeEpoch();
      try {
        // With none under way, the last one may have been cut off half way, or failed: once more.
        await (this.#purging ?? this.#purge(orgId, personId));
      } catch (error) {
        console.error(error);
        return json(503, { ok: false, code: "not_wiped", error: "Its old files are still there." });
      }
      if (this.#currentWipeEpoch() !== epoch) {
        return json(410, { ok: false, code: "vm_wiped", error: "VM has been wiped." });
      }
      this.#setMeta("wiped", "0");
    }

    const requestWipeEpoch = this.#currentWipeEpoch();
    this.#lastRequestMs = this.nowMs();
    this.#used();
    const wasAwake = this.#isAwake();
    await this.#ensureReady(orgId, personId);

    if (request.method === "POST" && url.pathname === "/v1/vm/wake") {
      return json(200, { ok: true, changed: !wasAwake });
    }

    if (isExecWsUpgrade) {
      if (this.#getMeta("wiped") !== "1" && this.#currentWipeEpoch() === requestWipeEpoch) {
        await this.#markDirtyAndScheduleBackup();
      }
      return super.fetch(
        this.#daemonRequest("/exec/ws", {
          headers: { Upgrade: "websocket", Connection: "Upgrade" },
        }),
      );
    }

    const daemonPath = url.pathname.replace(/^\/v1/, "");

    if (request.method === "PUT" && url.pathname === "/v1/browser/control") {
      const parsed = JSON.parse(new TextDecoder().decode(rawBody) || "{}") as { control?: unknown };
      if (parsed.control !== "agent" && parsed.control !== "person") {
        return json(400, {
          ok: false,
          code: "invalid_control",
          error: "Control must be agent or person.",
        });
      }
      await this.#expireControlIfNeeded();
      const prev = this.#control();
      const changed = prev !== parsed.control;
      if (parsed.control === "person") {
        const now = this.nowMs();
        this.#setMeta("control", "person");
        this.#setMeta("control_expires_at", String(now + CONTROL_MAX_MS));
        if (this.#activeLiveClients.size === 0) {
          this.#setMeta("control_disconnected_at", String(now));
          await this.#scheduleControlExpiry(CONTROL_DISCONNECT_GRACE_MS);
        } else {
          this.#deleteMeta("control_disconnected_at");
          await this.#scheduleControlExpiry(CONTROL_MAX_MS);
        }
      } else {
        this.#resetControlMeta();
      }
      const ctrlRes = await this.containerFetch(
        this.#daemonRequest("/browser/control", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ control: parsed.control }),
        }),
      );
      const ctrlOk = ctrlRes.ok;
      await this.#drainResponse(ctrlRes);
      if (!ctrlOk) {
        return json(502, {
          ok: false,
          code: "control_failed",
          error: "Failed to update browser control state.",
        });
      }
      // Giving control back to the agent immediately persists the user's fresh browser cookies/profile.
      if (
        parsed.control === "agent" &&
        changed &&
        this.#getMeta("wiped") !== "1" &&
        this.#currentWipeEpoch() === requestWipeEpoch
      ) {
        await this.#backupSnapshot(orgId, personId, "browser-profile").catch(console.error);
      }
      return json(200, { ok: true, changed, control: parsed.control });
    }

    if (
      url.pathname === "/v1/browser/open" ||
      url.pathname === "/v1/browser/look" ||
      url.pathname === "/v1/browser/act" ||
      url.pathname === "/v1/browser/computer"
    ) {
      await this.#expireControlIfNeeded();
      if (this.#control() === "person") {
        return json(409, {
          ok: false,
          code: "page_held",
          error:
            "The person has the page now. Say what you are waiting for and stop: they will give it back.",
        });
      }
      if (url.pathname === "/v1/browser/open") {
        const parsed = JSON.parse(new TextDecoder().decode(rawBody) || "{}") as { url?: unknown };
        if (typeof parsed.url !== "string") {
          return json(400, { ok: false, code: "invalid_url", error: "A URL is required." });
        }
        try {
          checkOutboundUrl(parsed.url, { hubDomain: this.env.HUB_DOMAIN });
        } catch (error) {
          return json(400, {
            ok: false,
            code: "egress_refused",
            error: error instanceof Error ? error.message : "URL refused.",
          });
        }
      }
      if (step.action !== "stop" && this.#stoppedSteps.has(step.id)) {
        return json(409, { ok: false, code: "page_refused", error: "The person stopped it." });
      }
      this.#setMeta("browser_active", "1");
    }

    const forwardHeaders = new Headers();
    const contentType = request.headers.get("content-type");
    if (contentType) forwardHeaders.set("content-type", contentType);
    const accept = request.headers.get("accept");
    if (accept) forwardHeaders.set("accept", accept);

    const requestBootGen = this.#bootGeneration;
    const response = await this.containerFetch(
      this.#daemonRequest(`${daemonPath}${url.search}`, {
        method: request.method,
        headers: forwardHeaders,
        body: rawBody.byteLength > 0 ? rawBody : undefined,
      }),
    );

    if (
      !this.#isContainerRunning() &&
      this.#bootGeneration === requestBootGen &&
      this.#inFlightBootGeneration === null &&
      this.#restorePromise === null
    ) {
      this.#restoredInMemory = false;
      this.#deleteMeta("restored_boot_token");
    }

    const wipeUnchanged =
      this.#getMeta("wiped") !== "1" && this.#currentWipeEpoch() === requestWipeEpoch;
    if (
      wipeUnchanged &&
      (url.pathname === "/v1/browser/computer" ||
        url.pathname === "/v1/exec" ||
        url.pathname === "/v1/fs/write" ||
        url.pathname === "/v1/fs/mkdir" ||
        (url.pathname === "/v1/fs/remove" && !isCleanupRemove))
    ) {
      await this.#markDirtyAndScheduleBackup();
    } else if (wipeUnchanged && url.pathname === "/v1/browser/close") {
      this.#setMeta("browser_active", "0");
    }

    return response;
  }
}
