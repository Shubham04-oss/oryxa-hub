// Unit & integration tests for vm/daemon/server.ts:
// - DAEMON_TOKEN auth & child-env scrubbing
// - Real tar --zstd backup/restore round-trip, unsafe archive preflight rejection, partial-tar 500
// - EPIPE resilience on /exec and /backup/restore
// - Fail-closed network: "offline" when unshare -rn is unavailable
// - Dangling symlink write refusal in /fs/*
// - Live bidirectional streaming over /exec/ws
// - Mid-step browser abort on PUT /browser/control -> "person"
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  createDaemonServer,
  type DaemonInstance,
  validateTarListing,
} from "../daemon/server.ts";

const DAEMON_TOKEN = "a".repeat(64);

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "x-daemon-token": DAEMON_TOKEN,
    ...extra,
  };
}

describe("vm/daemon/server.ts — Security, Backup/Restore, EPIPE, Offline Fail-Closed & Streaming", () => {
  let rootDir: string;
  let workspaceDir: string;
  let tempDir: string;
  let profileDir: string;
  let outsideDir: string;
  let daemon: DaemonInstance;

  before(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "oryxa-daemon-test-"));
    workspaceDir = join(rootDir, "workspace");
    tempDir = join(rootDir, "tmp-eve");
    profileDir = join(rootDir, "browser-profile");
    outsideDir = join(rootDir, "outside");
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(tempDir, { recursive: true });
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    await mkdir(outsideDir, { recursive: true });

    daemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      unshareBin: "/bin/false",
    });
  });

  after(async () => {
    await daemon.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  test("enforces x-daemon-token on every route except /health and blocks text/plain CSRF POSTs", async () => {
    const health = await fetch(`${daemon.url}/health`);
    assert.equal(health.status, 200);

    // Missing token rejected everywhere else.
    for (const [method, path, contentType] of [
      ["POST", "/exec", "application/json"],
      ["POST", "/exec", "text/plain"],
      ["POST", "/fs/read", "application/json"],
      ["POST", "/fs/write", "text/plain"],
      ["PUT", "/browser/control", "application/json"],
      ["POST", "/backup/export", "application/json"],
      ["POST", "/backup/restore?target=workspace", "application/zstd"],
    ] as const) {
      const res = await fetch(`${daemon.url}${path}`, {
        method,
        headers: { "content-type": contentType },
        body: JSON.stringify({ command: "id" }),
      });
      assert.equal(res.status, 401, `expected 401 for unauthenticated ${method} ${path}`);
    }

    // Wrong token rejected.
    const wrong = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-daemon-token": "b".repeat(64) },
      body: JSON.stringify({ command: "echo hi", network: "online" }),
    });
    assert.equal(wrong.status, 401);

    // WebSocket upgrades without token rejected.
    for (const wsPath of ["/exec/ws", "/display"]) {
      const rejected = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}${wsPath}`);
        ws.once("open", () => {
          ws.close();
          resolve(false);
        });
        ws.once("error", () => resolve(true));
      });
      assert.equal(rejected, true, `expected WS ${wsPath} without token to fail`);
    }
  });

  test("scrubs DAEMON_TOKEN from /exec child environment", async () => {
    const res = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        command: 'printf "%s" "${DAEMON_TOKEN:-unset}"',
        network: "online",
        env: { DAEMON_TOKEN: "should-be-scrubbed", SAFE_VAR: "ok" },
      }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { exitCode: number; stdout: string };
    assert.equal(data.exitCode, 0);
    assert.equal(data.stdout, "unset");
  });

  test("fails closed on network: offline when unshare -rn cannot be established (never falls back)", async () => {
    const marker = join(workspaceDir, "offline-should-not-exist.txt");
    const res = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        command: `touch "${marker}"`,
        network: "offline",
      }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, "offline_isolation_unavailable");
    assert.equal(existsSync(marker), false, "command must NEVER execute when offline isolation fails");

    // Verify a working unshare binary receives `-rn --` and sets ORYXA_SANDBOX_NETWORK=offline.
    const shimPath = join(rootDir, "mock-unshare.sh");
    writeFileSync(
      shimPath,
      '#!/bin/sh\nif [ "$1" != "-rn" ] || [ "$2" != "--" ]; then exit 99; fi\nshift 2\nexec "$@"\n',
      { mode: 0o755 },
    );
    await chmod(shimPath, 0o755);
    const shimDaemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      unshareBin: shimPath,
    });
    try {
      const okRes = await fetch(`${shimDaemon.url}/exec`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          command: 'printf "%s" "$ORYXA_SANDBOX_NETWORK"',
          network: "offline",
        }),
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { exitCode: number; stdout: string };
      assert.equal(okBody.exitCode, 0);
      assert.equal(okBody.stdout, "offline");
    } finally {
      await shimDaemon.close();
    }
  });

  test("real tar --zstd backup & restore round-trip, unsafe archive rejection, and failed tar 500", async () => {
    // Seed workspace with notes.txt and a nested file.
    await mkdir(join(workspaceDir, "nested"), { recursive: true });
    writeFileSync(join(workspaceDir, "notes.txt"), "durable-workspace-notes");
    writeFileSync(join(workspaceDir, "nested", "data.txt"), "nested-payload");

    // Export backup.
    const exportRes = await fetch(`${daemon.url}/backup/export`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ target: "workspace" }),
    });
    assert.equal(exportRes.status, 200);
    const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());
    assert.ok(archiveBytes.byteLength > 0);

    // Wipe workspace contents completely.
    await rm(join(workspaceDir, "notes.txt"));
    await rm(join(workspaceDir, "nested"), { recursive: true });
    assert.equal(existsSync(join(workspaceDir, "notes.txt")), false);

    // Restore from backup and verify notes.txt + nested file are intact.
    const restoreRes = await fetch(`${daemon.url}/backup/restore?target=workspace`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/zstd" }),
      body: archiveBytes,
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(await readFile(join(workspaceDir, "notes.txt"), "utf8"), "durable-workspace-notes");
    assert.equal(
      await readFile(join(workspaceDir, "nested", "data.txt"), "utf8"),
      "nested-payload",
    );

    // Build an unsafe archive containing an absolute symlink and verify preflight refuses it.
    const evilSrc = join(rootDir, "evil-archive-src");
    await mkdir(evilSrc, { recursive: true });
    symlinkSync("/etc/passwd", join(evilSrc, "abs-link"));
    const evilTar = spawnSync("/usr/bin/tar", ["--zstd", "-cf", "-", "-C", evilSrc, "."]);
    assert.equal(evilTar.status, 0);
    const evilRes = await fetch(`${daemon.url}/backup/restore?target=workspace`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/zstd" }),
      body: new Uint8Array(evilTar.stdout),
    });
    assert.equal(evilRes.status, 400);
    assert.equal(existsSync(join(workspaceDir, "abs-link")), false);

    // Validate pure listing checker rejects `..` traversal and escaping symlinks.
    assert.throws(() =>
      validateTarListing("-rw-r--r-- root/root 4 2026-01-01 00:00 ../escape.txt\n"),
    );
    assert.throws(() =>
      validateTarListing("lrwxrwxrwx root/root 0 2026-01-01 00:00 ./a -> ../../etc/passwd\n"),
    );
    assert.throws(() =>
      validateTarListing("crw-rw-rw- root/root 0 2026-01-01 00:00 ./devnull\n"),
    );

    // Failed tar on /backup/export MUST return 500 even if partial stdout bytes were emitted!
    const failingTar = join(rootDir, "failing-tar.sh");
    writeFileSync(failingTar, '#!/bin/sh\nprintf "partial-corrupt-bytes"\nexit 2\n', {
      mode: 0o755,
    });
    await chmod(failingTar, 0o755);
    const failTarDaemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      tarBin: failingTar,
    });
    try {
      const failExport = await fetch(`${failTarDaemon.url}/backup/export`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ target: "workspace" }),
      });
      assert.equal(failExport.status, 500);
    } finally {
      await failTarDaemon.close();
    }
  });

  test("survives EPIPE when /exec child or /backup/restore tar exits early during large stdin writes", async () => {
    // 4 MiB payload piped into `true`, which exits immediately before reading stdin.
    const bigPayload = Buffer.alloc(4 * 1024 * 1024, 0x41);
    const execRes = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        command: "true",
        network: "online",
        stdinBase64: bigPayload.toString("base64"),
      }),
    });
    assert.equal(execRes.status, 200);
    const execJson = (await execRes.json()) as { exitCode: number };
    assert.equal(execJson.exitCode, 0);

    // 4 MiB garbage posted to /backup/restore causes zstd/tar to exit immediately (EPIPE on stdin).
    const badRestore = await fetch(`${daemon.url}/backup/restore?target=workspace`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/zstd" }),
      body: bigPayload,
    });
    assert.equal(badRestore.status, 500);

    // Daemon must remain completely alive and responsive.
    const health = await fetch(`${daemon.url}/health`);
    assert.equal(health.status, 200);
  });

  test("refuses writes and reads through dangling, relative, chained, and directory symlinks escaping /workspace", async () => {
    const pwnTarget = join(outsideDir, "pwn");
    const danglingLink = join(workspaceDir, "evil");
    const relDanglingLink = join(workspaceDir, "rel-evil");
    const chainedLink = join(workspaceDir, "chain");
    const outsideDirLink = join(workspaceDir, "escape-dir");
    const outsideSecret = join(outsideDir, "secret.txt");
    writeFileSync(outsideSecret, "do-not-read");
    const liveOutsideLink = join(workspaceDir, "live-secret");

    symlinkSync(pwnTarget, danglingLink);
    symlinkSync("../outside/pwn", relDanglingLink);
    symlinkSync(danglingLink, chainedLink);
    symlinkSync(outsideDir, outsideDirLink);
    symlinkSync(outsideSecret, liveOutsideLink);

    for (const badPath of [
      danglingLink,
      relDanglingLink,
      chainedLink,
      join(outsideDirLink, "pwn"),
    ]) {
      const res = await fetch(`${daemon.url}/fs/write`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          path: badPath,
          contentBase64: Buffer.from("pwned").toString("base64"),
        }),
      });
      assert.equal(res.status, 403, `expected 403 when writing through ${badPath}`);
    }
    assert.equal(existsSync(pwnTarget), false, "dangling symlink target outside sandbox must never be created");

    const readRes = await fetch(`${daemon.url}/fs/read`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ path: liveOutsideLink }),
    });
    assert.equal(readRes.status, 403);

    // Listing and exec'ing directly inside the workspace root itself must succeed.
    const listRoot = await fetch(`${daemon.url}/fs/list`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ path: workspaceDir }),
    });
    assert.equal(listRoot.status, 200);
    const execRoot = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ command: "pwd", cwd: workspaceDir, network: "online" }),
    });
    assert.equal(execRoot.status, 200);
  });

  test("supports true bidirectional live stdin/stdout streaming over WebSocket /exec/ws", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/exec/ws`, {
      headers: authHeaders(),
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    const queue: Record<string, unknown>[] = [];
    const waiters: ((msg: Record<string, unknown>) => void)[] = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) waiter(msg);
      else queue.push(msg);
    });
    const nextMsg = () =>
      queue.length > 0
        ? Promise.resolve(queue.shift() as Record<string, unknown>)
        : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));

    ws.send(
      JSON.stringify({
        type: "start",
        command: 'while IFS= read -r line; do printf "got:%s\\n" "$line"; done',
        network: "online",
      }),
    );
    assert.equal((await nextMsg()).type, "started");

    // Send line 1 and receive echoed stdout BEFORE sending line 2 or EOF!
    ws.send(
      JSON.stringify({ type: "stdin", data: Buffer.from("alpha\n").toString("base64") }),
    );
    const firstOut = await nextMsg();
    assert.equal(firstOut.type, "stdout");
    assert.equal(Buffer.from(String(firstOut.data), "base64").toString("utf8"), "got:alpha\n");

    // Send line 2, receive echoed stdout, then send stdin_eof.
    ws.send(
      JSON.stringify({ type: "stdin", data: Buffer.from("beta\n").toString("base64") }),
    );
    const secondOut = await nextMsg();
    assert.equal(secondOut.type, "stdout");
    assert.equal(Buffer.from(String(secondOut.data), "base64").toString("utf8"), "got:beta\n");

    ws.send(JSON.stringify({ type: "stdin_eof" }));
    const exitMsg = await nextMsg();
    assert.equal(exitMsg.type, "exit");
    assert.equal(exitMsg.exitCode, 0);
  });

  test("aborts an in-flight browser step immediately when PUT /browser/control transitions to person", async () => {
    let stepStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      stepStarted = r;
    });
    let actionExecuted = false;

    const browserDaemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      browserStepRunner: async ({ signal, assertAgentControl }) => {
        stepStarted();
        // Wait for abort or long timeout, simulating a slow click/navigation.
        await delay(5_000, undefined, { signal });
        assertAgentControl();
        actionExecuted = true;
        return { url: "https://example.com", title: "Example", text: "ok", truncated: false };
      },
    });

    try {
      const actPromise = fetch(`${browserDaemon.url}/browser/act`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          site: "example.com",
          action: "click",
          role: "button",
          name: "Submit",
        }),
      });

      await startedPromise;
      const takeoverRes = await fetch(`${browserDaemon.url}/browser/control`, {
        method: "PUT",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ control: "person" }),
      });
      assert.equal(takeoverRes.status, 200);

      const actRes = await actPromise;
      assert.equal(actRes.status, 409);
      const actJson = (await actRes.json()) as { code: string };
      assert.equal(actJson.code, "page_held");
      assert.equal(actionExecuted, false, "mutating browser action must not execute after Take Over");
    } finally {
      await browserDaemon.close();
    }
  });
});
