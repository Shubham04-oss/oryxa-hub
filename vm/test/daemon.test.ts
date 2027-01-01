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
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, readFile, readlink, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  buildChromiumLaunchArgs,
  buildXvncArgs,
  createDaemonServer,
  type DaemonInstance,
  downloadName,
  EXEC_MAX_STREAM_BYTES,
  encodeXauthority,
  validateTarListing,
} from "../daemon/server.ts";
import { FS_MAX_READ_BYTES } from "../daemon/fs-helper.ts";

const DAEMON_TOKEN = "a".repeat(64);

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "x-daemon-token": DAEMON_TOKEN,
    ...extra,
  };
}

test("a download gets a file name of its own that is only a name, and never one that is there", () => {
  const free = (name: string, ...there: string[]) => downloadName(name, new Set(there));
  assert.equal(free("Invoice 7.pdf"), "Invoice 7.pdf");
  assert.equal(free("Invoice 7.pdf", "Invoice 7.pdf"), "Invoice 7 (2).pdf");
  assert.equal(free("a.tar.gz", "a.tar.gz", "a.tar (2).gz"), "a.tar (3).gz");
  assert.equal(free("README", "README"), "README (2)");
  // Not a way out of the folder, hidden, an option of a command's, or written backwards.
  assert.equal(free("../../etc/passwd"), "_.._etc_passwd");
  assert.equal(free("..\\x.pdf"), "_x.pdf");
  assert.equal(free(".bashrc"), "bashrc");
  assert.equal(free("--rf.txt"), "rf.txt");
  assert.equal(free("a\n\u202efdp.exe"), "a__fdp.exe");
  for (const none of ["", "..", " . ", "-"]) assert.equal(free(none), "download");
  // As long as a disk takes, in any writing, and still what kind of file it is.
  for (const letter of ["x", "च", "😀"]) {
    const long = free(`${letter.repeat(400)}.pdf`, "x");
    assert.ok(Buffer.byteLength(long) <= 240 && long.endsWith(".pdf") && !long.includes("\ufffd"));
  }
});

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

  test("leaves it to the Worker to close a quiet connection, as it may be sending a command on it", async () => {
    const answer = await fetch(`${daemon.url}/health`);
    // Node says here after how many seconds it closes one, and says nothing when it does not.
    assert.equal(answer.headers.get("keep-alive"), null);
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

  test("real tar --zstd backup & restore round-trip with Python venv symlinks, newline filenames, tar-slip rejection, and exit code handling", async () => {
    // Seed workspace with notes.txt, nested file, Python venv-style symlinks, and newline/backslash filenames.
    await mkdir(join(workspaceDir, "nested"), { recursive: true });
    await mkdir(join(workspaceDir, ".venv", "bin"), { recursive: true });
    await mkdir(join(workspaceDir, ".venv", "lib"), { recursive: true });
    writeFileSync(join(workspaceDir, "notes.txt"), "durable-workspace-notes");
    writeFileSync(join(workspaceDir, "nested", "data.txt"), "nested-payload");
    writeFileSync(join(workspaceDir, "line1\nline2.txt"), "newline-filename-payload");
    writeFileSync(join(workspaceDir, "back\\slash.txt"), "backslash-filename-payload");
    symlinkSync("/usr/bin/python3", join(workspaceDir, ".venv", "bin", "python3"));
    symlinkSync("python3", join(workspaceDir, ".venv", "bin", "python"));
    symlinkSync("lib", join(workspaceDir, ".venv", "lib64"));

    // Preserve workspace mode 2775 across restore (--no-overwrite-dir).
    await chmod(workspaceDir, 0o2775);

    // A file nobody can read costs that file, never the rest of the backup.
    writeFileSync(join(workspaceDir, "locked.txt"), "locked", { mode: 0o000 });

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
    await rm(join(workspaceDir, "locked.txt"));
    await rm(join(workspaceDir, "notes.txt"));
    await rm(join(workspaceDir, "nested"), { recursive: true });
    await rm(join(workspaceDir, ".venv"), { recursive: true });
    await rm(join(workspaceDir, "line1\nline2.txt"));
    await rm(join(workspaceDir, "back\\slash.txt"));
    assert.equal(existsSync(join(workspaceDir, "notes.txt")), false);

    // Restore from backup and verify files, newline filenames, venv symlinks, and dir mode are intact.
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
    assert.equal(
      await readFile(join(workspaceDir, "line1\nline2.txt"), "utf8"),
      "newline-filename-payload",
    );
    assert.equal(
      await readFile(join(workspaceDir, "back\\slash.txt"), "utf8"),
      "backslash-filename-payload",
    );
    const restoredPyLink = join(workspaceDir, ".venv", "bin", "python3");
    assert.equal((await lstat(restoredPyLink)).isSymbolicLink(), true);
    assert.equal(await readlink(restoredPyLink), "/usr/bin/python3");
    assert.equal((await stat(workspaceDir)).mode & 0o7777, 0o2775);

    // Runtime /fs/read and /fs/write MUST STILL refuse following the restored venv symlink outside /workspace!
    const readVenvLink = await fetch(`${daemon.url}/fs/read`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ path: restoredPyLink }),
    });
    assert.equal(readVenvLink.status, 403);
    const writeVenvLink = await fetch(`${daemon.url}/fs/write`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        path: restoredPyLink,
        contentBase64: Buffer.from("nope").toString("base64"),
      }),
    });
    assert.equal(writeVenvLink.status, 403);

    // Build a real tar-slip archive (symlink dir -> outsideDir followed by member inside it) and verify 400!
    const slipDir1 = join(rootDir, "slip-1");
    const slipDir2 = join(rootDir, "slip-2");
    const slipTarPath = join(rootDir, "slip.tar");
    await mkdir(slipDir1, { recursive: true });
    await mkdir(join(slipDir2, "escape"), { recursive: true });
    symlinkSync(outsideDir, join(slipDir1, "escape"));
    writeFileSync(join(slipDir2, "escape", "tar-slip-pwn.txt"), "pwned");
    assert.equal(spawnSync("/usr/bin/tar", ["-cf", slipTarPath, "-C", slipDir1, "escape"]).status, 0);
    assert.equal(
      spawnSync("/usr/bin/tar", ["-rf", slipTarPath, "-C", slipDir2, "escape/tar-slip-pwn.txt"])
        .status,
      0,
    );
    const slipZst = spawnSync("zstd", ["-c", slipTarPath]);
    assert.equal(slipZst.status, 0);
    const slipRes = await fetch(`${daemon.url}/backup/restore?target=workspace`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/zstd" }),
      body: new Uint8Array(slipZst.stdout),
    });
    assert.equal(slipRes.status, 400);
    assert.equal(existsSync(join(outsideDir, "tar-slip-pwn.txt")), false);

    // Pure listing checker: allows what a workspace can hold, and blocks traversal/outside hardlinks/tar-slip/devices.
    const listed = (type: string, names: string) =>
      `${type}rw-r--r-- root/root 0 2026-01-01 00:00 ${names}\n`;
    for (const fine of [
      listed("l", '"./.venv/bin/python3" -> "/usr/bin/python3"'),
      listed("-", '"./line1\\nline2.txt"') + listed("-", '"./back\\\\slash.txt"'),
      listed("p", '"./a pipe"'),
      // A link to a link is a link, and a deleted file of an overlay is a device 0,0.
      listed("l", '"./to" -> "/etc"') + listed("h", '"./too" link to "./to"'),
      'c--------- root/root 0,0 2026-01-01 00:00 "./gone"\n',
      // Names that read like the rest of a line.
      listed("d", '"./a/"') + listed("-", '"./a/b"') + listed("l", '"./a -> c" -> "x"'),
      listed("h", '"./a link to ../x" link to "./say \\"hi\\""'),
      '-rw-r--r-- root/root 4 12026-01-01 00:00 "./from the future"\n',
    ]) {
      assert.doesNotThrow(() => validateTarListing(fine), fine);
    }
    for (const unsafe of [
      listed("-", '"../escape.txt"'),
      listed("-", '"/etc/passwd"'),
      listed("l", '"./escape" -> "/etc"') + listed("-", '"./escape/passwd"'),
      listed("l", '"./escape" -> "/etc"') +
        listed("h", '"./same" link to "./escape"') +
        listed("-", '"./same/passwd"'),
      listed("h", '"./h" link to "/etc/passwd"'),
      listed("h", '"./h" link to "../../etc/passwd"'),
      'crw-rw-rw- root/root 1,3 2026-01-01 00:00 "./devnull"\n',
      'brw-rw-rw- root/root 0,0 2026-01-01 00:00 "./disk"\n',
      "-rw-r--r-- root/root 4 2026-01-01 00:00 ./unquoted\n",
    ]) {
      assert.throws(() => validateTarListing(unsafe), { name: "UnsafeArchiveError" }, unsafe);
    }

    // GNU tar exit code 1 ("file changed as we read it") MUST succeed on /backup/export,
    // while exit code 1 on /backup/restore MUST still fail with 500!
    const exit1Tar = join(rootDir, "exit1-tar.sh");
    writeFileSync(
      exit1Tar,
      '#!/bin/sh\n/usr/bin/tar "$@"\nrc=$?\nif [ "$rc" -eq 0 ]; then exit 1; fi\nexit "$rc"\n',
      { mode: 0o755 },
    );
    await chmod(exit1Tar, 0o755);
    const exit1Daemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      tarBin: exit1Tar,
    });
    try {
      const okExport = await fetch(`${exit1Daemon.url}/backup/export`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ target: "workspace" }),
      });
      assert.equal(okExport.status, 200, "tar exit code 1 on export must return 200");
      const exportedFromExit1 = new Uint8Array(await okExport.arrayBuffer());
      assert.ok(exportedFromExit1.byteLength > 0);

      // Restore with exit-1 tar MUST still fail with 500 (strict exitCode === 0 only!).
      const failRestore = await fetch(`${exit1Daemon.url}/backup/restore?target=workspace`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/zstd" }),
        body: exportedFromExit1,
      });
      assert.equal(failRestore.status, 500, "tar exit code 1 on restore must still fail with 500");
    } finally {
      await exit1Daemon.close();
    }

    // Failed tar (exit code 2 or killed by signal) on /backup/export MUST return 500!
    for (const [name, script] of [
      ["exit2", '#!/bin/sh\nprintf "partial-corrupt-bytes"\nexit 2\n'],
      ["sigkill", '#!/bin/sh\nprintf "partial-corrupt-bytes"\nkill -9 $$\n'],
    ] as const) {
      const badTar = join(rootDir, `bad-tar-${name}.sh`);
      writeFileSync(badTar, script, { mode: 0o755 });
      await chmod(badTar, 0o755);
      const badTarDaemon = await createDaemonServer({
        port: 0,
        host: "127.0.0.1",
        daemonToken: DAEMON_TOKEN,
        workspaceRoot: workspaceDir,
        tempRoot: tempDir,
        browserProfileDir: profileDir,
        execUser: "",
        tarBin: badTar,
      });
      try {
        const failExport = await fetch(`${badTarDaemon.url}/backup/export`, {
          method: "POST",
          headers: authHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ target: "workspace" }),
        });
        assert.equal(failExport.status, 500, `tar ${name} on export must return 500`);
      } finally {
        await badTarDaemon.close();
      }
    }
  });

  test("whatever a command can leave in the workspace comes back: saving it never locks the computer", async () => {
    const make = `cd "${workspaceDir}" && mkdir odd && cd odd && mkfifo pipe && echo hi > file && ln file same &&
      ln -s /usr/bin/python3 link && ln link link2 && mkdir a && echo in > a/b && ln -s x 'a -> c' &&
      mkdir 'a link to ..' && echo in > 'a link to ../x' && ln 'a link to ../x' 'say "hi"' && ln -s y ' -> z' &&
      touch -d '12026-01-01' later && touch -d '1901-01-01' old && ln -s $'new\\nline -> "q"' $'t\\tab'`;
    const made = spawnSync("bash", ["-c", make]);
    assert.equal(made.status, 0, String(made.stderr));
    const backup = (path: string, body: BodyInit) =>
      fetch(`${daemon.url}/backup/${path}`, { method: "POST", headers: authHeaders({ "content-type": "application/json" }), body });
    const saved = await backup("export", JSON.stringify({ target: "workspace" }));
    assert.equal(saved.status, 200);
    const archive = new Uint8Array(await saved.arrayBuffer());
    const names = readdirSync(join(workspaceDir, "odd")).sort();
    await rm(join(workspaceDir, "odd"), { recursive: true });
    const restored = await backup("restore?target=workspace", archive);
    assert.equal(restored.status, 200, await restored.text());
    assert.deepEqual(readdirSync(join(workspaceDir, "odd")).sort(), names);
    assert.equal(await readFile(join(workspaceDir, "odd", "a link to ..", "x"), "utf8"), "in\n");
    assert.equal(await readlink(join(workspaceDir, "odd", "link2")), "/usr/bin/python3");
    await rm(join(workspaceDir, "odd"), { recursive: true });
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

  test("a browser step cut off as the browser closes does not say the person has the page", async () => {
    let started = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const browserDaemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      browserStepRunner: async ({ signal }) => {
        started();
        await delay(5_000, undefined, { signal });
        return { url: "", title: "", text: "", truncated: false };
      },
    });
    const post = (path: string) =>
      fetch(browserDaemon.url + path, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: "{}",
      });
    try {
      const looking = post("/browser/look");
      await running;
      assert.equal((await post("/browser/close")).status, 200);
      const answer = await looking;
      const { code, error } = (await answer.json()) as { code: string; error: string };
      assert.deepEqual([answer.status, code], [400, "page_refused"]);
      assert.match(error, /closed/);
    } finally {
      await browserDaemon.close();
    }
  });

  test("executes /fs/* through the persistent fs-helper worker on 0600/0700 files and dirs while enforcing confinement", async () => {
    const workerDaemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      fsWorkerMode: "worker",
    });

    try {
      // Create a 0700 dir containing a 0600 file via /exec (simulating `agent` shell output).
      const secretDir = join(workspaceDir, "private-0700");
      const secretFile = join(secretDir, "creds-0600.txt");
      const execRes = await fetch(`${workerDaemon.url}/exec`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          command: `mkdir -m 0700 "${secretDir}" && (umask 077 && printf "secret-v1" > "${secretFile}")`,
          network: "online",
        }),
      });
      assert.equal(execRes.status, 200);
      assert.equal(((await execRes.json()) as { exitCode: number }).exitCode, 0);
      assert.equal((await stat(secretDir)).mode & 0o777, 0o700);
      assert.equal((await stat(secretFile)).mode & 0o777, 0o600);

      // /fs/stat, /fs/list, /fs/read, /fs/write (overwrite + sibling), /fs/mkdir, /fs/remove all work!
      const statRes = await fetch(`${workerDaemon.url}/fs/stat`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ path: secretFile }),
      });
      assert.equal(statRes.status, 200);
      assert.equal(((await statRes.json()) as { exists: boolean; isFile: boolean }).isFile, true);

      const readRes = await fetch(`${workerDaemon.url}/fs/read`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ path: secretFile }),
      });
      assert.equal(readRes.status, 200);
      const readJson = (await readRes.json()) as { contentBase64: string };
      assert.equal(Buffer.from(readJson.contentBase64, "base64").toString("utf8"), "secret-v1");

      const overwriteRes = await fetch(`${workerDaemon.url}/fs/write`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          path: secretFile,
          contentBase64: Buffer.from("secret-v2").toString("base64"),
        }),
      });
      assert.equal(overwriteRes.status, 200);
      assert.equal(await readFile(secretFile, "utf8"), "secret-v2");

      const mkdirRes = await fetch(`${workerDaemon.url}/fs/mkdir`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ path: join(secretDir, "sub") }),
      });
      assert.equal(mkdirRes.status, 200);

      const listRes = await fetch(`${workerDaemon.url}/fs/list`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ path: secretDir }),
      });
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as { entries: { name: string }[] };
      assert.deepEqual(
        listJson.entries.map((e) => e.name).sort(),
        ["creds-0600.txt", "sub"],
      );

      // Confinement is enforced identically inside the fs-helper worker.
      const escapeRead = await fetch(`${workerDaemon.url}/fs/read`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ path: "/etc/passwd" }),
      });
      assert.equal(escapeRead.status, 403);

      const removeRes = await fetch(`${workerDaemon.url}/fs/remove`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ path: secretDir, recursive: true, force: true }),
      });
      assert.equal(removeRes.status, 200);
      assert.equal(existsSync(secretDir), false);
    } finally {
      await workerDaemon.close();
    }
  });

  test("Chromium and Xvnc launch arg builders expose ZERO loopback TCP ports (:9222 / :5900)", () => {
    const chromiumArgs = buildChromiumLaunchArgs();
    assert.equal(
      chromiumArgs.some((arg) => arg.startsWith("--remote-debugging-port")),
      false,
      "Chromium must use Playwright's private debugging pipe, never --remote-debugging-port",
    );
    assert.equal(
      chromiumArgs.some((arg) => arg.startsWith("--remote-debugging-address")),
      false,
    );
    assert.equal(
      chromiumArgs.some((arg) => arg.includes("9222")),
      false,
    );

    const vncSock = "/home/vm/.oryxa/vnc.sock";
    const xauthFile = "/home/vm/.oryxa/Xauthority";
    const xvncArgs = buildXvncArgs(vncSock, xauthFile);
    assert.equal(xvncArgs.includes("5900"), false, "Xvnc must never bind TCP port 5900");
    assert.equal(xvncArgs.includes("-localhost"), false);

    const authIdx = xvncArgs.indexOf("-auth");
    assert.ok(authIdx >= 0 && xvncArgs[authIdx + 1] === xauthFile, "must pass -auth <xauthPath>");

    const rfbPortIdx = xvncArgs.indexOf("-rfbport");
    assert.ok(rfbPortIdx >= 0 && xvncArgs[rfbPortIdx + 1] === "-1", "must pass -rfbport -1");

    const unixPathIdx = xvncArgs.indexOf("-rfbunixpath");
    assert.ok(
      unixPathIdx >= 0 && xvncArgs[unixPathIdx + 1] === vncSock,
      "must pass -rfbunixpath <socket>",
    );

    const unixModeIdx = xvncArgs.indexOf("-rfbunixmode");
    assert.ok(
      unixModeIdx >= 0 && xvncArgs[unixModeIdx + 1] === "0600",
      "must pass -rfbunixmode 0600",
    );

    const nolistenIdx = xvncArgs.indexOf("-nolisten");
    assert.ok(
      nolistenIdx >= 0 && xvncArgs[nolistenIdx + 1] === "tcp",
      "must pass -nolisten tcp",
    );

    // Binary Xauthority encoder writes FamilyLocal (256) + FamilyWild (65535) MIT-MAGIC-COOKIE-1 entries.
    const cookie = Buffer.from("00112233445566778899aabbccddeeff", "hex");
    const xauth = encodeXauthority(cookie, ":99", "vm-host");
    let off = 0;
    const readEntry = () => {
      const family = xauth.readUInt16BE(off);
      off += 2;
      const addrLen = xauth.readUInt16BE(off);
      off += 2;
      const addr = xauth.subarray(off, off + addrLen).toString("utf8");
      off += addrLen;
      const numLen = xauth.readUInt16BE(off);
      off += 2;
      const num = xauth.subarray(off, off + numLen).toString("utf8");
      off += numLen;
      const nameLen = xauth.readUInt16BE(off);
      off += 2;
      const name = xauth.subarray(off, off + nameLen).toString("ascii");
      off += nameLen;
      const dataLen = xauth.readUInt16BE(off);
      off += 2;
      const data = xauth.subarray(off, off + dataLen);
      off += dataLen;
      return { family, addr, num, name, data };
    };
    const localEntry = readEntry();
    const wildEntry = readEntry();
    assert.equal(off, xauth.length);
    assert.deepEqual(localEntry, {
      family: 256,
      addr: "vm-host",
      num: "99",
      name: "MIT-MAGIC-COOKIE-1",
      data: cookie,
    });
    assert.deepEqual(wildEntry, {
      family: 65535,
      addr: "",
      num: "99",
      name: "MIT-MAGIC-COOKIE-1",
      data: cookie,
    });
    assert.throws(() => encodeXauthority(Buffer.alloc(8)), RangeError);
  });

  test("scrubs XAUTHORITY/DISPLAY/BASH_ENV/ENV and does not source poisoned ~/.bash_profile or ~/.bashrc on networked bash", async () => {
    const fakeHome = join(rootDir, "fake-home");
    const poisonMarker = join(workspaceDir, "profile-pwned.txt");
    const bashEnvScript = join(fakeHome, "bash-env-poison.sh");
    await mkdir(fakeHome, { recursive: true });
    writeFileSync(join(fakeHome, ".bash_profile"), `touch "${poisonMarker}"\n`);
    writeFileSync(join(fakeHome, ".profile"), `touch "${poisonMarker}"\n`);
    writeFileSync(join(fakeHome, ".bashrc"), `touch "${poisonMarker}"\n`);
    writeFileSync(bashEnvScript, `touch "${poisonMarker}"\n`);

    const res = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        command:
          'printf "%s|%s|%s|%s" "${XAUTHORITY:-unset}" "${DISPLAY:-unset}" "${BASH_ENV:-unset}" "${ENV:-unset}"',
        network: "online",
        env: {
          HOME: fakeHome,
          XAUTHORITY: "/home/vm/.oryxa/Xauthority",
          DISPLAY: ":99",
          BASH_ENV: bashEnvScript,
          ENV: bashEnvScript,
        },
      }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { exitCode: number; stdout: string };
    assert.equal(data.exitCode, 0);
    assert.equal(data.stdout, "unset|unset|unset|unset");
    assert.equal(existsSync(poisonMarker), false, "poisoned shell profile/BASH_ENV must never execute");
  });

  test("a networked command reads no settings that an offline one may have left in the agent's home", async () => {
    const res = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        command: 'echo "$HOME"; ls -A "$HOME"; cat "$HOME/.curlrc"; echo "$XDG_CACHE_HOME $npm_config_cache"',
        network: "online",
      }),
    });
    const { stdout } = (await res.json()) as { stdout: string };
    const home = join(import.meta.dirname, "..", "home");
    const [at, held, cache] = stdout.trim().split("\n");
    assert.deepEqual([at, held], [home, ".curlrc"], "and that file is empty");
    assert.match(cache as string, /^(\/tmp\/online-[\w-]{36}) \1\/npm$/);
  });

  test("caps runaway output streams on /exec (JSON & NDJSON) and /exec/ws and reports timedOut cleanly", async () => {
    // 1. Buffered JSON /exec with infinite `yes` stream caps at 512 KiB, kills runaway process, sets truncated: true.
    const jsonRes = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ command: "yes", network: "online" }),
    });
    assert.equal(jsonRes.status, 200);
    const jsonBody = (await jsonRes.json()) as {
      exitCode: number;
      stdout: string;
      stderr: string;
      truncated: boolean;
      timedOut: boolean;
    };
    assert.equal(jsonBody.truncated, true);
    assert.equal(jsonBody.timedOut, false);
    assert.equal(Buffer.byteLength(jsonBody.stdout, "utf8"), EXEC_MAX_STREAM_BYTES);

    // 2. Streaming NDJSON /exec with `yes` caps forwarded stdout at 512 KiB and terminates promptly.
    const ndjsonRes = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({
        "content-type": "application/json",
        accept: "application/x-ndjson",
      }),
      body: JSON.stringify({ command: "yes", network: "online" }),
    });
    assert.equal(ndjsonRes.status, 200);
    const ndjsonText = await ndjsonRes.text();
    let streamedOut = 0;
    let finalFrame: { exitCode?: number; truncated?: boolean } = {};
    for (const line of ndjsonText.trim().split("\n")) {
      const frame = JSON.parse(line) as { stream?: string; data?: string; exitCode?: number; truncated?: boolean };
      if (frame.stream === "stdout" && frame.data) {
        streamedOut += Buffer.from(frame.data, "base64").byteLength;
      } else if (typeof frame.exitCode === "number") {
        finalFrame = frame;
      }
    }
    assert.equal(streamedOut, EXEC_MAX_STREAM_BYTES);
    assert.equal(finalFrame.truncated, true);

    // 3. WebSocket /exec/ws with `yes` caps forwarded stdout at 512 KiB and sets truncated: true.
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/exec/ws`, { headers: authHeaders() });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    let wsOut = 0;
    const wsExit = await new Promise<{ exitCode?: number; truncated?: boolean }>((resolve) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          exitCode?: number;
          truncated?: boolean;
        };
        if (msg.type === "stdout" && msg.data) {
          wsOut += Buffer.from(msg.data, "base64").byteLength;
        } else if (msg.type === "exit") {
          resolve({ exitCode: msg.exitCode, truncated: msg.truncated });
        }
      });
      ws.send(JSON.stringify({ type: "start", command: "yes", network: "online" }));
    });
    assert.equal(wsOut, EXEC_MAX_STREAM_BYTES);
    assert.equal(wsExit.truncated, true);

    // 4. Command hitting timeoutMs returns partial stdout + timedOut: true.
    const timeoutRes = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        command: 'printf "before-timeout"; sleep 5',
        network: "online",
        timeoutMs: 1_000,
      }),
    });
    assert.equal(timeoutRes.status, 200);
    const timeoutBody = (await timeoutRes.json()) as {
      exitCode: number;
      stdout: string;
      timedOut: boolean;
    };
    assert.equal(timeoutBody.timedOut, true);
    assert.equal(timeoutBody.stdout, "before-timeout");
  });

  test("does not let setsid background children hold /exec (JSON & NDJSON) or /exec/ws open past timeout or runaway kill", async () => {
    // 1. Detached setsid sleeper with redirected stdio exits immediately without timing out.
    const redirectedStart = Date.now();
    const redirectedRes = await fetch(`${daemon.url}/exec`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        command: "echo before; setsid sleep 8 >/dev/null 2>&1 &",
        network: "online",
        timeoutMs: 1_000,
      }),
    });
    assert.equal(redirectedRes.status, 200);
    const redirectedBody = (await redirectedRes.json()) as {
      exitCode: number;
      stdout: string;
      timedOut: boolean;
    };
    const redirectedElapsed = Date.now() - redirectedStart;
    assert.ok(redirectedElapsed < 1_000, `redirected setsid took ${redirectedElapsed}ms`);
    assert.equal(redirectedBody.exitCode, 0);
    assert.equal(redirectedBody.timedOut, false);
    assert.match(redirectedBody.stdout, /before/);

    // Run timeout & runaway cases with setsid descendants in parallel so the test completes in <2s.
    const runBuffered = async (command: string, timeoutMs = 1_000) => {
      const start = Date.now();
      const res = await fetch(`${daemon.url}/exec`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ command, network: "online", timeoutMs }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        exitCode: number;
        stdout: string;
        stderr: string;
        truncated: boolean;
        timedOut: boolean;
      };
      return { elapsedMs: Date.now() - start, body };
    };

    const runNdjson = async (command: string, timeoutMs = 1_000) => {
      const start = Date.now();
      const res = await fetch(`${daemon.url}/exec`, {
        method: "POST",
        headers: authHeaders({
          "content-type": "application/json",
          accept: "application/x-ndjson",
        }),
        body: JSON.stringify({ command, network: "online", timeoutMs }),
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      let stdout = "";
      let finalFrame: { exitCode?: number; truncated?: boolean; timedOut?: boolean } = {};
      for (const line of text.trim().split("\n")) {
        const frame = JSON.parse(line) as {
          stream?: string;
          data?: string;
          exitCode?: number;
          truncated?: boolean;
          timedOut?: boolean;
        };
        if (frame.stream === "stdout" && frame.data) {
          stdout += Buffer.from(frame.data, "base64").toString("utf8");
        } else if (typeof frame.exitCode === "number") {
          finalFrame = frame;
        }
      }
      return { elapsedMs: Date.now() - start, stdout, finalFrame };
    };

    const runWs = async (command: string, timeoutMs = 1_000) => {
      const start = Date.now();
      const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/exec/ws`, { headers: authHeaders() });
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      let stdout = "";
      const exitFrame = await new Promise<{
        exitCode?: number;
        truncated?: boolean;
        timedOut?: boolean;
      }>((resolve) => {
        ws.on("message", (raw) => {
          const msg = JSON.parse(raw.toString()) as {
            type?: string;
            data?: string;
            exitCode?: number;
            truncated?: boolean;
            timedOut?: boolean;
          };
          if (msg.type === "stdout" && msg.data) {
            stdout += Buffer.from(msg.data, "base64").toString("utf8");
          } else if (msg.type === "exit") {
            resolve({ exitCode: msg.exitCode, truncated: msg.truncated, timedOut: msg.timedOut });
          }
        });
        ws.send(JSON.stringify({ type: "start", command, network: "online", timeoutMs }));
      });
      return { elapsedMs: Date.now() - start, stdout, exitFrame };
    };

    const [inheritedEarlyExit, inheritedSleeping, redirectedSleeping, runawaySetsid, ndjsonSetsid, wsSetsid] =
      await Promise.all([
        runBuffered("echo before; setsid sleep 8 &"),
        runBuffered("echo before; setsid sleep 8 & sleep 8"),
        runBuffered("echo before; setsid sleep 8 >/dev/null 2>&1 & sleep 8"),
        runBuffered("setsid sleep 8 & yes", 5_000),
        runNdjson("echo before; setsid sleep 8 &"),
        runWs("echo before; setsid sleep 8 &"),
      ]);

    // 2. Inherited stdout/stderr setsid where main shell exits early must still resolve at timeout <2s.
    assert.ok(inheritedEarlyExit.elapsedMs < 2_000, `elapsed ${inheritedEarlyExit.elapsedMs}ms`);
    assert.equal(inheritedEarlyExit.body.timedOut, true);
    assert.notEqual(inheritedEarlyExit.body.exitCode, 0);
    assert.match(inheritedEarlyExit.body.stdout, /before/);

    // 3. Inherited stdout/stderr setsid where main shell also sleeps must resolve at timeout <2s.
    assert.ok(inheritedSleeping.elapsedMs < 2_000, `elapsed ${inheritedSleeping.elapsedMs}ms`);
    assert.equal(inheritedSleeping.body.timedOut, true);
    assert.notEqual(inheritedSleeping.body.exitCode, 0);
    assert.match(inheritedSleeping.body.stdout, /before/);

    // 4. Redirected setsid with foreground sleep must resolve at timeout <2s.
    assert.ok(redirectedSleeping.elapsedMs < 2_000, `elapsed ${redirectedSleeping.elapsedMs}ms`);
    assert.equal(redirectedSleeping.body.timedOut, true);
    assert.notEqual(redirectedSleeping.body.exitCode, 0);
    assert.match(redirectedSleeping.body.stdout, /before/);

    // 5. Runaway output flood with setsid holding stdout/stderr must terminate in <2s with truncated: true.
    assert.ok(runawaySetsid.elapsedMs < 2_000, `elapsed ${runawaySetsid.elapsedMs}ms`);
    assert.equal(runawaySetsid.body.truncated, true);
    assert.equal(runawaySetsid.body.timedOut, false);
    assert.notEqual(runawaySetsid.body.exitCode, 0);
    assert.equal(Buffer.byteLength(runawaySetsid.body.stdout, "utf8"), EXEC_MAX_STREAM_BYTES);

    // 6. Streaming NDJSON /exec with setsid inheriting stdio resolves in <2s with timedOut: true.
    assert.ok(ndjsonSetsid.elapsedMs < 2_000, `elapsed ${ndjsonSetsid.elapsedMs}ms`);
    assert.equal(ndjsonSetsid.finalFrame.timedOut, true);
    assert.notEqual(ndjsonSetsid.finalFrame.exitCode, 0);
    assert.match(ndjsonSetsid.stdout, /before/);

    // 7. WebSocket /exec/ws with setsid inheriting stdio resolves in <2s with timedOut: true.
    assert.ok(wsSetsid.elapsedMs < 2_000, `elapsed ${wsSetsid.elapsedMs}ms`);
    assert.equal(wsSetsid.exitFrame.timedOut, true);
    assert.notEqual(wsSetsid.exitFrame.exitCode, 0);
    assert.match(wsSetsid.stdout, /before/);
  });

  test("hands back the largest file it takes, through the worker it runs in production", async () => {
    const workerDaemon = await createDaemonServer({
      port: 0,
      host: "127.0.0.1",
      daemonToken: DAEMON_TOKEN,
      workspaceRoot: workspaceDir,
      tempRoot: tempDir,
      browserProfileDir: profileDir,
      execUser: "",
      fsWorkerMode: "worker",
    });
    try {
      const path = join(workspaceDir, "largest.bin");
      const contentBase64 = Buffer.alloc(8 * 1024 * 1024, "a file ").toString("base64");
      const post = (route: string, body: Record<string, unknown>) =>
        fetch(`${workerDaemon.url}${route}`, {
          method: "POST",
          headers: authHeaders({ "content-type": "application/json" }),
          body: JSON.stringify(body),
        });
      assert.equal((await post("/fs/write", { path, contentBase64 })).status, 200);
      const read = await post("/fs/read", { path });
      assert.equal(read.status, 200);
      assert.ok(((await read.json()) as { contentBase64: string }).contentBase64 === contentBase64);
    } finally {
      await workerDaemon.close();
    }
  });

  test("refuses oversized /fs/read and /fs/write (> 8 MiB) and non-regular files (FIFO) with 413/400", async () => {
    const hugePath = join(workspaceDir, "huge.bin");
    writeFileSync(hugePath, Buffer.alloc(FS_MAX_READ_BYTES + 1024, 0x61));

    const hugeRead = await fetch(`${daemon.url}/fs/read`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ path: hugePath }),
    });
    assert.equal(hugeRead.status, 413);
    const hugeBody = (await hugeRead.json()) as { code: string };
    assert.equal(hugeBody.code, "file_too_large");

    // FIFO/named pipe must be refused immediately without hanging the fs handler.
    const fifoPath = join(workspaceDir, "test-fifo");
    assert.equal(spawnSync("mkfifo", [fifoPath]).status, 0);
    const fifoRead = await fetch(`${daemon.url}/fs/read`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ path: fifoPath }),
    });
    assert.equal(fifoRead.status, 400);
    assert.equal(((await fifoRead.json()) as { code: string }).code, "not_a_file");

    // Oversized write (> 8 MiB decoded) is refused with 413 without creating the file.
    const oversizedWritePath = join(workspaceDir, "too-big-write.bin");
    const bigWrite = await fetch(`${daemon.url}/fs/write`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        path: oversizedWritePath,
        contentBase64: Buffer.alloc(8 * 1024 * 1024 + 16, 0x62).toString("base64"),
      }),
    });
    assert.equal(bigWrite.status, 413);
    assert.equal(existsSync(oversizedWritePath), false);

    await rm(hugePath, { force: true });
    await rm(fifoPath, { force: true });
  });
});
