// Per-person Durable Object + Cloudflare Container manager: SQLite replay protection, control
// handover, encrypted R2 snapshots, periodic backups, graceful sleep backup, and hard wipe.
import { Container } from "@cloudflare/containers";
import {
  checkOutboundUrl,
  extractLiveTicketProtocol,
  type JtiStore,
  verifyControlRequest,
  verifyLiveTicket,
  vmIdFor,
} from "./auth.ts";
import { decryptSnapshot, encryptSnapshot } from "./crypto.ts";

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

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export class UserVm extends Container<Env> {
  override defaultPort = 8080;
  override sleepAfter = "10m";
  override enableInternet = true;

  readonly #activeLiveClients = new Set<WebSocket>();
  readonly #jtiStore: JtiStore;
  #backupScheduled = false;
  #restoredInMemory = false;
  #schemaReady = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#jtiStore = {
      consume: (jti, expiresAtSec, nowSec) => this.#consumeJti(jti, expiresAtSec, nowSec),
    };
    this.ctx.blockConcurrencyWhile(async () => {
      this.#ensureSchema();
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

  #control(): Control {
    return this.#getMeta("control") === "person" ? "person" : "agent";
  }

  #r2Prefix(orgId: string, personId: string): string {
    return `vms/${orgId}/${personId}/`;
  }

  #workspaceKey(orgId: string, personId: string): string {
    return `${this.#r2Prefix(orgId, personId)}workspace.tar.zst`;
  }

  #profileKey(orgId: string, personId: string): string {
    return `${this.#r2Prefix(orgId, personId)}browser-profile.tar.zst.enc`;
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

  /** Ensures container is running and restores R2 snapshots once per container boot. */
  async #ensureReady(orgId: string, personId: string): Promise<void> {
    await this.startAndWaitForPorts();
    if (this.#restoredInMemory) return;
    this.#restoredInMemory = true;
    await this.#restoreFromR2(orgId, personId);
    await this.containerFetch(
      new Request("http://container/browser/control", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ control: this.#control() }),
      }),
    ).catch(() => {});
  }

  async #restoreFromR2(orgId: string, personId: string): Promise<void> {
    const workspaceObj = await this.env.VM_STORAGE.get(this.#workspaceKey(orgId, personId));
    if (workspaceObj) {
      const bytes = await workspaceObj.arrayBuffer();
      await this.containerFetch(
        new Request("http://container/backup/restore?target=workspace", {
          method: "POST",
          headers: { "content-type": "application/zstd" },
          body: bytes,
        }),
      );
    }

    const profileObj = await this.env.VM_STORAGE.get(this.#profileKey(orgId, personId));
    if (profileObj) {
      const encrypted = new Uint8Array(await profileObj.arrayBuffer());
      const plaintext = await decryptSnapshot(
        encrypted,
        this.env.HUB_SANDBOX_SECRET,
        orgId,
        personId,
      );
      await this.containerFetch(
        new Request("http://container/backup/restore?target=browser-profile", {
          method: "POST",
          headers: { "content-type": "application/zstd" },
          body: plaintext.slice().buffer,
        }),
      );
    }
  }

  async #backupWorkspace(orgId: string, personId: string): Promise<void> {
    const res = await this.containerFetch(
      new Request("http://container/backup/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ target: "workspace" }),
      }),
    );
    if (!res.ok) return;
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > 0) {
      await this.env.VM_STORAGE.put(this.#workspaceKey(orgId, personId), bytes, {
        httpMetadata: { contentType: "application/zstd" },
      });
    }
    this.#setMeta("dirty", "0");
  }

  async #backupBrowserProfile(orgId: string, personId: string): Promise<void> {
    const res = await this.containerFetch(
      new Request("http://container/backup/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ target: "browser-profile" }),
      }),
    );
    if (!res.ok || res.status === 204) return;
    const plaintext = new Uint8Array(await res.arrayBuffer());
    if (plaintext.byteLength === 0) return;
    const encrypted = await encryptSnapshot(
      plaintext,
      this.env.HUB_SANDBOX_SECRET,
      orgId,
      personId,
    );
    await this.env.VM_STORAGE.put(this.#profileKey(orgId, personId), encrypted, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
  }

  async #backupAll(): Promise<void> {
    if (this.#getMeta("wiped") === "1") return;
    const orgId = this.#getMeta("org_id");
    const personId = this.#getMeta("person_id");
    if (!orgId || !personId) return;
    await this.#backupWorkspace(orgId, personId);
    await this.#backupBrowserProfile(orgId, personId);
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
    this.ctx.storage.sql.exec(
      "DELETE FROM used_jti WHERE expires_at <= ?",
      Math.floor(Date.now() / 1000),
    );
    if (this.#getMeta("wiped") === "1") return;
    const dirty = this.#getMeta("dirty") === "1";
    const browserActive = this.#getMeta("browser_active") === "1";
    if (!dirty && !browserActive) return;
    await this.#backupAll();
    if (browserActive) {
      this.#backupScheduled = true;
      await this.schedule(BACKUP_INTERVAL_SECONDS, "periodicBackup", {});
    }
  }

  /** Graceful backup before the container sleeps after `sleepAfter` (10m) inactivity. */
  override async onActivityExpired(): Promise<void> {
    if (this.#getMeta("wiped") !== "1") {
      await this.#backupAll().catch(() => {});
    }
    this.#restoredInMemory = false;
    await super.onActivityExpired();
  }

  /** Hard wipe: closes live sockets with 4003, kills container without backup, deletes R2 + SQLite. */
  async #hardWipe(orgId: string, personId: string): Promise<Response> {
    this.#setMeta("wiped", "1");
    this.#backupScheduled = false;
    this.#restoredInMemory = false;

    for (const ws of this.#activeLiveClients) {
      try {
        ws.close(WIPE_CLOSE_CODE, "VM wiped");
      } catch {
        // Ignore already-closed sockets.
      }
    }
    this.#activeLiveClients.clear();

    await this.ctx.storage.deleteAlarm().catch(() => {});
    await this.destroy().catch(() => {});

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

    await this.ctx.storage.deleteAll();
    this.#schemaReady = false;
    return json(200, { ok: true });
  }

  async #handleLiveUpgrade(request: Request, url: URL): Promise<Response> {
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return json(426, { ok: false, code: "upgrade_required", error: "WebSocket upgrade required." });
    }
    if (url.search) {
      return json(400, { ok: false, code: "query_not_allowed", error: "Pass ticket in Sec-WebSocket-Protocol only." });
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
      return json(403, { ok: false, code: "principal_mismatch", error: "VM belongs to another principal." });
    }

    await this.#ensureReady(verified.orgId, verified.personId);
    const upstreamResponse = await super.fetch(
      new Request("http://container/display", {
        headers: { Upgrade: "websocket", Connection: "Upgrade" },
      }),
    );
    const upstreamSocket = upstreamResponse.webSocket;
    if (!upstreamSocket) {
      return json(502, { ok: false, code: "display_unavailable", error: "Display stream unavailable." });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    server.accept();
    upstreamSocket.accept();
    this.#activeLiveClients.add(server);

    const cleanup = () => {
      this.#activeLiveClients.delete(server);
      try {
        upstreamSocket.close();
      } catch {
        // Ignore already-closed upstream.
      }
    };
    server.addEventListener("message", (event) => {
      upstreamSocket.send(event.data);
    });
    upstreamSocket.addEventListener("message", (event) => {
      server.send(event.data);
    });
    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);
    upstreamSocket.addEventListener("close", () => {
      this.#activeLiveClients.delete(server);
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

    const rawBody = new Uint8Array(await request.arrayBuffer());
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
      return json(403, { ok: false, code: "principal_mismatch", error: "VM belongs to another principal." });
    }

    const { orgId, personId } = verified;
    if (request.method === "DELETE" && url.pathname === "/v1/vm") {
      return this.#hardWipe(orgId, personId);
    }

    if (request.method === "GET" && url.pathname === "/v1/browser/status") {
      return json(200, {
        ok: true,
        vmId: await vmIdFor(orgId, personId),
        control: this.#control(),
      });
    }

    await this.#ensureReady(orgId, personId);
    const daemonPath = url.pathname.replace(/^\/v1/, "");

    if (request.method === "PUT" && url.pathname === "/v1/browser/control") {
      const parsed = JSON.parse(new TextDecoder().decode(rawBody) || "{}") as { control?: unknown };
      if (parsed.control !== "agent" && parsed.control !== "person") {
        return json(400, { ok: false, code: "invalid_control", error: "Control must be agent or person." });
      }
      const prev = this.#control();
      const changed = prev !== parsed.control;
      this.#setMeta("control", parsed.control);
      await this.containerFetch(
        new Request("http://container/browser/control", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ control: parsed.control }),
        }),
      );
      // Giving control back to the agent immediately persists the user's fresh browser cookies/profile.
      if (parsed.control === "agent" && changed) {
        await this.#backupBrowserProfile(orgId, personId);
      }
      return json(200, { ok: true, changed, control: parsed.control });
    }

    if (
      url.pathname === "/v1/browser/open" ||
      url.pathname === "/v1/browser/look" ||
      url.pathname === "/v1/browser/act"
    ) {
      if (this.#control() === "person") {
        return json(409, {
          ok: false,
          code: "page_held",
          error: "The person has the page now. Say what you are waiting for and stop: they will give it back.",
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
      this.#setMeta("browser_active", "1");
    }

    const forwardHeaders = new Headers();
    const contentType = request.headers.get("content-type");
    if (contentType) forwardHeaders.set("content-type", contentType);
    const accept = request.headers.get("accept");
    if (accept) forwardHeaders.set("accept", accept);

    const response = await this.containerFetch(
      new Request(`http://container${daemonPath}${url.search}`, {
        method: request.method,
        headers: forwardHeaders,
        body: rawBody.byteLength > 0 ? rawBody : undefined,
      }),
    );

    if (
      url.pathname === "/v1/exec" ||
      url.pathname === "/v1/fs/write" ||
      url.pathname === "/v1/fs/mkdir" ||
      url.pathname === "/v1/fs/remove"
    ) {
      await this.#markDirtyAndScheduleBackup();
    } else if (url.pathname === "/v1/browser/close") {
      this.#setMeta("browser_active", "0");
    }

    return response;
  }
}
