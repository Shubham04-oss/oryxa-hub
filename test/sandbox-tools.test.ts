// Cloud sandbox wiring (agent/sandbox.ts) and wrapped VM tools (bash, read_file, write_file, edit_file):
// offline-first bash auto-allowed on ask/do_anything, networked bash gated by askFirst + onlyTheRequester,
// file tools strictly confined to /workspace, clean SandboxUnavailable fallback, and content-free audit events.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import type { RuntimeSandboxSession } from "eve/sandbox";
import {
  type SandboxConnection,
  type SandboxSessionContext,
  SandboxSessionGoneError,
} from "eve/sandbox/provider";
import type { ToolContext } from "eve/tools";
import type { ApprovalConfiguration, ApprovalContext } from "eve/tools/approval";
import { type Person, personFor } from "#lib/auth-person.ts";
import {
  CloudflareSandbox,
  SandboxPathRefused,
  SandboxUnavailable,
  WORKSPACE_ROOT,
} from "#lib/cf-sandbox.ts";
import { type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { onlyTheRequester } from "#lib/permission.ts";
import type { SharedFile } from "#lib/shared-file.ts";
import { VM_MAX_READ_FILE_BYTES, VmPathError, vmClient } from "#lib/vm.ts";
import { environment as hubSandboxEnv } from "#sandbox.ts";
import bashTool, { type BashOutput } from "#tools/bash.ts";
import editFileTool from "#tools/edit_file.ts";
import readFileTool from "#tools/read_file.ts";
import shareFileTool from "#tools/share_file.ts";
import writeFileTool from "#tools/write_file.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { startVmStandIn } from "./vm-stand-in.ts";

const caller = (person: Person): SessionAuthContext => ({
  principalType: "user",
  principalId: person.personId,
  authenticator: "workos",
  attributes: { org_id: person.orgId, person_id: person.personId, role: person.role },
});

const standInCaller: SessionAuthContext = {
  principalType: "user",
  principalId: "local",
  authenticator: "local-dev",
  attributes: {},
};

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

function providerRuntimeOf(env: object) {
  for (const sym of Object.getOwnPropertySymbols(env)) {
    const value = (env as Record<symbol, unknown>)[sym];
    if (value && typeof value === "object" && "implementation" in value) {
      return value as {
        providerName: string;
        idleTimeoutMs: number | false;
        implementation: {
          prepare(ctx: unknown): Promise<unknown>;
          start(
            ctx: SandboxSessionContext,
            open: unknown,
            artifact: unknown,
          ): Promise<{ connection: SandboxConnection; state: unknown }>;
          resume(
            ctx: SandboxSessionContext,
            artifact: unknown,
            state: unknown,
          ): Promise<SandboxConnection>;
          onSessionEnd(
            ctx: SandboxSessionContext,
            state: unknown,
            options: {
              reason: "completed" | "expired" | "failed" | "deleted";
              signal?: AbortSignal;
            },
          ): Promise<void>;
        };
      };
    }
  }
  throw new Error("Could not locate sandbox provider runtime");
}

/** Builds a RuntimeSandboxSession backed by a real SandboxConnection for tool execution tests. */
function sessionFromConnection(connection: SandboxConnection): RuntimeSandboxSession {
  const root = connection.workspaceRoot ?? WORKSPACE_ROOT;
  const resolvePath = (p: string) => posix.resolve(root, p);
  const toStream = (bytes: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  return {
    workspaceRoot: root,
    resolvePath,
    async readFile({ path, signal }: { path: string; signal?: AbortSignal }) {
      const data = await connection.readFile({ path: resolvePath(path), signal });
      if (data === null) return null;
      return data instanceof ReadableStream ? data : toStream(data);
    },
    async readBinaryFile({ path, signal }: { path: string; signal?: AbortSignal }) {
      const data = await connection.readFile({ path: resolvePath(path), signal });
      if (data === null) return null;
      if (!(data instanceof ReadableStream)) return data;
      const reader = data.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      return new Uint8Array(Buffer.concat(chunks));
    },
    async readTextFile({ path, signal }: { path: string; signal?: AbortSignal }) {
      const data = await connection.readFile({ path: resolvePath(path), signal });
      if (data === null) return null;
      if (data instanceof ReadableStream) return readStreamText(data);
      return Buffer.from(data).toString("utf8");
    },
    async writeFile({
      path,
      content,
      signal,
    }: {
      path: string;
      content: string | Uint8Array;
      signal?: AbortSignal;
    }) {
      const bytes =
        typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
      await connection.writeFiles({ files: [{ path: resolvePath(path), content: bytes }], signal });
    },
    async writeTextFile({
      path,
      content,
      signal,
    }: {
      path: string;
      content: string;
      signal?: AbortSignal;
    }) {
      await connection.writeFiles({
        files: [{ path: resolvePath(path), content: new TextEncoder().encode(content) }],
        signal,
      });
    },
    async writeFiles({
      files,
      signal,
    }: {
      files: readonly { path: string; content: string | Uint8Array }[];
      signal?: AbortSignal;
    }) {
      await connection.writeFiles({
        files: files.map((file) => ({
          path: resolvePath(file.path),
          content:
            typeof file.content === "string"
              ? new TextEncoder().encode(file.content)
              : new Uint8Array(file.content),
        })),
        signal,
      });
    },
    async removePath({
      path,
      force,
      recursive,
      signal,
    }: {
      path: string;
      force?: boolean;
      recursive?: boolean;
      signal?: AbortSignal;
    }) {
      await connection.removePath({ path: resolvePath(path), force, recursive, signal });
    },
    async spawn(options: {
      command: string;
      env?: Record<string, string>;
      workingDirectory?: string;
      signal?: AbortSignal;
      stdin?: boolean;
    }) {
      return connection.spawn({
        command: options.command,
        env: options.env ?? {},
        workingDirectory: resolvePath(options.workingDirectory ?? "."),
        signal: options.signal,
        stdin: options.stdin,
      });
    },
    async run(options: {
      command: string;
      env?: Record<string, string>;
      workingDirectory?: string;
      signal?: AbortSignal;
    }) {
      const proc = await connection.spawn({
        command: options.command,
        env: options.env ?? {},
        workingDirectory: resolvePath(options.workingDirectory ?? "."),
        signal: options.signal,
      });
      const [stdout, stderr, status] = await Promise.all([
        readStreamText(proc.stdout),
        readStreamText(proc.stderr),
        proc.wait(),
      ]);
      return { exitCode: status.exitCode, stdout, stderr };
    },
    async stop() {
      await connection.stop();
    },
    async delete() {
      await connection.close?.();
    },
  } as unknown as RuntimeSandboxSession;
}

describe("agent/sandbox.ts fallback and cloudflare wiring", () => {
  let standIn: Awaited<ReturnType<typeof startVmStandIn>>;
  let prevUrl: string | undefined;
  let prevSecret: string | undefined;
  const ada: Person = {
    orgId: "0193c5a2-0000-7000-8000-000000000001",
    personId: "0193c5a2-0000-7000-8000-000000000002",
    role: "owner",
  };
  const sandboxCtx = (person: Person | null): SandboxSessionContext =>
    ({
      kind: "session",
      storagePath: "/tmp/test",
      resolveProjectPath: (p: string) => p,
      session: {
        id: "ses_sandbox_1",
        turn: { id: "turn_1", sequence: 1 },
        auth: {
          current: person ? caller(person) : null,
          initiator: person ? caller(person) : null,
        },
      },
    }) as unknown as SandboxSessionContext;

  before(async () => {
    prevUrl = process.env.HUB_SANDBOX_URL;
    prevSecret = process.env.HUB_SANDBOX_SECRET;
    standIn = await startVmStandIn();
  });

  after(async () => {
    if (prevUrl === undefined) delete process.env.HUB_SANDBOX_URL;
    else process.env.HUB_SANDBOX_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.HUB_SANDBOX_SECRET;
    else process.env.HUB_SANDBOX_SECRET = prevSecret;
    await standIn?.close();
  });

  test("uses one consistent provider name, falls back to NoSandbox when unset, and upgrades when configured", async () => {
    delete process.env.HUB_SANDBOX_URL;
    delete process.env.HUB_SANDBOX_SECRET;

    const runtime = providerRuntimeOf(hubSandboxEnv);
    assert.equal(runtime.idleTimeoutMs, false);
    const artifact = await runtime.implementation.prepare({ isEmpty: true });
    assert.deepEqual(artifact, { version: 1 });

    // Unset HUB_SANDBOX_URL: starts quietly (so prewarm never errors) and refuses operations.
    const fallback = await runtime.implementation.start(sandboxCtx(null), undefined, artifact);
    assert.deepEqual(fallback.state, { fallback: true });
    await assert.rejects(
      fallback.connection.readFile({ path: "/workspace/a.txt" }),
      /has no sandbox/,
    );
    const resumedFallback = await runtime.implementation.resume(
      sandboxCtx(null),
      artifact,
      fallback.state,
    );
    await assert.rejects(resumedFallback.readFile({ path: "/workspace/a.txt" }), /has no sandbox/);

    // Configured HUB_SANDBOX_URL: old fallback state throws SandboxSessionGoneError so eve starts a real VM.
    process.env.HUB_SANDBOX_URL = standIn.url;
    process.env.HUB_SANDBOX_SECRET = standIn.secret;
    await assert.rejects(
      runtime.implementation.resume(sandboxCtx(ada), artifact, fallback.state),
      SandboxSessionGoneError,
    );

    const live = await runtime.implementation.start(sandboxCtx(ada), undefined, artifact);
    await live.connection.writeFiles({
      files: [{ path: "/workspace/ok.txt", content: new TextEncoder().encode("live") }],
    });
    const bytes = await live.connection.readFile({ path: "/workspace/ok.txt" });
    assert.equal(Buffer.from(bytes as Uint8Array).toString("utf8"), "live");
    await live.connection.close?.();
    await vmClient(standIn.settings).wipeVm(ada);
  });
});

describe("cloud sandbox tools (bash, read_file, write_file, edit_file)", needsDatabase, () => {
  let db: HubDatabase;
  let standIn: Awaited<ReturnType<typeof startVmStandIn>>;
  let dir: string;
  let ada: Person;
  let prevUrl: string | undefined;
  let prevSecret: string | undefined;

  before(async () => {
    db = await freshHubDatabase();
    standIn = await startVmStandIn();
    dir = mkdtempSync(join(tmpdir(), "hub-sandbox-tools-"));
    process.chdir(dir);
    prevUrl = process.env.HUB_SANDBOX_URL;
    prevSecret = process.env.HUB_SANDBOX_SECRET;
    ada = await personFor("org_01SANDBOX", "user_ada_sandbox");
  });

  after(async () => {
    if (prevUrl === undefined) delete process.env.HUB_SANDBOX_URL;
    else process.env.HUB_SANDBOX_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.HUB_SANDBOX_SECRET;
    else process.env.HUB_SANDBOX_SECRET = prevSecret;
    await standIn?.close();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 });
    await db.superuser("update agent set permission = 'ask'");
    process.env.HUB_SANDBOX_URL = standIn.url;
    process.env.HUB_SANDBOX_SECRET = standIn.secret;
    standIn.state.down = false;
    await vmClient(standIn.settings).wipeVm(ada);
  });

  const logged = (): HubEvent[] =>
    readFileSync(LOCAL_LOG, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as HubEvent);

  async function toolCtx(person: Person | null, callId = "call_1"): Promise<ToolContext> {
    const auth = person ? caller(person) : standInCaller;
    const cfRuntime = providerRuntimeOf(
      CloudflareSandbox.environment({ settings: standIn.settings, idleTimeoutMs: false }),
    );
    let session: RuntimeSandboxSession | undefined;
    return {
      session: {
        id: "ses_tools",
        turn: { id: "turn_1", sequence: 1 },
        auth: { current: auth, initiator: auth },
      },
      callId,
      toolName: "sandbox",
      abortSignal: new AbortController().signal,
      messages: [],
      async getSandbox() {
        if (!session) {
          const started = await cfRuntime.implementation.start(
            {
              kind: "session",
              storagePath: "/tmp/test",
              resolveProjectPath: (p: string) => p,
              session: {
                id: "ses_tools",
                turn: { id: "turn_1", sequence: 1 },
                auth: { current: auth, initiator: auth },
              },
            } as unknown as SandboxSessionContext,
            undefined,
            { version: 1 },
          );
          session = sessionFromConnection(started.connection);
        }
        return session;
      },
    } as unknown as ToolContext;
  }

  test("read_file, write_file, and edit_file set no approval; bash auto-runs offline and asks when networked", async () => {
    assert.equal(readFileTool.approval, undefined);
    assert.equal(writeFileTool.approval, undefined);
    assert.equal(editFileTool.approval, undefined);

    const bashApproval = bashTool.approval as ApprovalConfiguration<{
      command: string;
      cwd?: string;
      network?: boolean;
    }>;
    assert.equal(bashApproval.response, onlyTheRequester);

    const askBash = (who: SessionAuthContext, input: { command: string; network?: boolean }) =>
      bashApproval.request({
        session: { auth: { current: who } },
        toolInput: input,
      } as unknown as ApprovalContext<{ command: string; cwd?: string; network?: boolean }>);

    // On `ask`, offline bash needs NO approval; networked bash asks the person.
    assert.equal(await askBash(caller(ada), { command: "ls -la" }), "not-applicable");
    assert.equal(
      await askBash(caller(ada), { command: "ls -la", network: false }),
      "not-applicable",
    );
    assert.equal(
      await askBash(caller(ada), { command: "curl https://example.com", network: true }),
      "user-approval",
    );

    // Prompt shows the exact networked command in full (and cwd when given).
    assert.equal(
      bashApproval.prompt?.({
        callId: "c1",
        toolName: "bash",
        input: { command: "curl -s https://api.example.com/status", network: true },
      }),
      "Run this networked command in your cloud computer?\ncurl -s https://api.example.com/status",
    );
    assert.equal(
      bashApproval.prompt?.({
        callId: "c2",
        toolName: "bash",
        input: { command: "npm install", cwd: "app", network: true },
      }),
      "Run this networked command in your cloud computer (in app)?\nnpm install",
    );

    // On `do_anything`, networked bash runs without asking.
    await db.superuser(
      `update agent set permission = 'do_anything' where person_id = '${ada.personId}'`,
    );
    assert.equal(
      await askBash(caller(ada), { command: "curl https://example.com", network: true }),
      "approved",
    );

    // Unverified callers are always denied.
    assert.deepEqual(await askBash(standInCaller, { command: "ls" }), {
      type: "denied",
      reason: "Only a signed-in person's agent can run commands.",
    });
  });

  test("bash runs offline by default, runs online when network=true, refuses outside cwd, and logs no command text", async () => {
    const runBash = bashTool.execute as (
      input: { command: string; cwd?: string; network?: boolean },
      ctx: ToolContext,
    ) => Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }>;

    const offline = await runBash(
      { command: 'printf "%s:%s" "$ORYXA_SANDBOX_NETWORK" "secret-arg-123"' },
      await toolCtx(ada, "call_off"),
    );
    assert.equal(offline.exitCode, 0);
    assert.equal(offline.stdout, "offline:secret-arg-123");

    const online = await runBash(
      { command: 'printf "%s" "$ORYXA_SANDBOX_NETWORK"', network: true },
      await toolCtx(ada, "call_on"),
    );
    assert.equal(online.exitCode, 0);
    assert.equal(online.stdout, "online");

    // Non-zero exit returns error-text output for the model.
    const nonzero = await runBash(
      { command: "echo oops >&2; exit 7" },
      await toolCtx(ada, "call_nz"),
    );
    assert.equal(nonzero.exitCode, 7);
    const modelErr = bashTool.toModelOutput?.(nonzero, {} as never) as {
      type: string;
      value: string;
    };
    assert.equal(modelErr.type, "error-text");
    assert.match(modelErr.value, /\[stderr\]\noops/);
    assert.match(modelErr.value, /\[exit code: 7\]/);

    // cwd outside /workspace is refused.
    for (const badCwd of ["/etc", "../etc", "~/secret", "$HOME"]) {
      await assert.rejects(
        runBash({ command: "pwd", cwd: badCwd }, await toolCtx(ada, `call_bad_${badCwd}`)),
        SandboxPathRefused,
      );
    }

    const log = readFileSync(LOCAL_LOG, "utf8");
    const events = logged();
    assert.equal(events.filter((e) => e.type === "tool.used" && e.data.tool === "bash").length, 7);
    assert.equal(
      events.filter((e) => e.type === "tool.used" && e.data.outcome === "refused").length,
      4,
    );
    for (const leak of ["secret-arg-123", "ORYXA_SANDBOX_NETWORK", "/etc", "oops"]) {
      assert.ok(!log.includes(leak), `tool.used must never leak ${leak}`);
    }
  });

  test("a command stopped at its time limit says so, and one that ended by itself does not", async (t) => {
    const runBash = bashTool.execute as (
      input: { command: string; network?: boolean },
      ctx: ToolContext,
    ) => Promise<BashOutput>;
    const wait = AbortSignal.timeout.bind(AbortSignal);
    // The tool's own two minutes, made short; every other limit stays as it is.
    t.mock.method(AbortSignal, "timeout", (ms: number) => wait(ms === 120_000 ? 1_500 : ms));

    const cut = await runBash({ command: "echo begun; sleep 30" }, await toolCtx(ada, "call_cut"));
    assert.equal(cut.timedOut, true);
    assert.notEqual(cut.exitCode, 0);
    assert.match(cut.stdout, /begun/);
    const told = bashTool.toModelOutput?.(cut, {} as never) as { type: string; value: string };
    assert.equal(told.type, "error-text");
    assert.match(told.value, /\[stopped after 2 minutes, the longest a command may run\]/);

    const failed = await runBash({ command: "exit 3" }, await toolCtx(ada, "call_failed"));
    assert.deepEqual([failed.exitCode, failed.timedOut], [3, undefined]);

    // The person's own Stop is not the time limit.
    const stop = new AbortController();
    const ctx = { ...(await toolCtx(ada, "call_stopped")), abortSignal: stop.signal };
    setTimeout(() => stop.abort(), 300);
    const stopped = await runBash({ command: "sleep 30" }, ctx).catch(() => undefined);
    assert.equal(stopped?.timedOut, undefined);
  });

  test("read_file, write_file, and edit_file work inside /workspace, refuse outside paths, and emit content-free events", async () => {
    const runWrite = writeFileTool.execute as (
      input: { filePath: string; content: string },
      ctx: ToolContext,
    ) => Promise<{ existed: boolean; path: string }>;
    const runRead = readFileTool.execute as (
      input: { filePath: string },
      ctx: ToolContext,
    ) => Promise<{ content: string; path: string }>;
    const runEdit = editFileTool.execute as (
      input: { path: string; edits: { oldText: string; newText: string }[] },
      ctx: ToolContext,
    ) => Promise<{ path: string; replacements: number }>;

    const wrote = await runWrite(
      { filePath: "notes/secret-plan.txt", content: "alpha\nbeta\ngamma\n" },
      await toolCtx(ada, "call_w"),
    );
    assert.equal(wrote.existed, false);

    const read1 = await runRead(
      { filePath: "/workspace/notes/secret-plan.txt" },
      await toolCtx(ada, "call_r1"),
    );
    assert.match(read1.content, /beta/);

    const edited = await runEdit(
      { path: "notes/secret-plan.txt", edits: [{ oldText: "beta", newText: "BETA_UPDATED" }] },
      await toolCtx(ada, "call_e"),
    );
    assert.equal(edited.replacements, 1);

    const read2 = await runRead(
      { filePath: "notes/secret-plan.txt" },
      await toolCtx(ada, "call_r2"),
    );
    assert.match(read2.content, /BETA_UPDATED/);

    // Paths outside /workspace (including /tmp/.eve, ~, $HOME, ..) are strictly refused.
    for (const badPath of [
      "/etc/passwd",
      "../escape.txt",
      "/tmp/.eve/secret",
      "~/dot",
      "$HOME/x",
    ]) {
      await assert.rejects(
        runRead({ filePath: badPath }, await toolCtx(ada, `r_${badPath}`)),
        SandboxPathRefused,
      );
      await assert.rejects(
        runWrite({ filePath: badPath, content: "x" }, await toolCtx(ada, `w_${badPath}`)),
        SandboxPathRefused,
      );
      await assert.rejects(
        runEdit(
          { path: badPath, edits: [{ oldText: "a", newText: "b" }] },
          await toolCtx(ada, `e_${badPath}`),
        ),
        SandboxPathRefused,
      );
    }

    const log = readFileSync(LOCAL_LOG, "utf8");
    for (const leak of ["secret-plan", "BETA_UPDATED", "/etc/passwd", "/tmp/.eve", "escape.txt"]) {
      assert.ok(!log.includes(leak), `tool.used must never leak ${leak}`);
    }
    const events = logged();
    const toolsSeen = new Set(events.map((e) => (e.type === "tool.used" ? e.data.tool : "")));
    assert.deepEqual(toolsSeen, new Set(["read_file", "write_file", "edit_file"]));
  });

  const share = async (path: string, callId: string, who: Person | null = ada) =>
    (shareFileTool.execute as (i: { path: string }, c: ToolContext) => Promise<SharedFile>)(
      { path },
      await toolCtx(who, callId),
    );

  test("share_file hands over a file of the person's own, by its name, size and hash", async () => {
    const vm = vmClient(standIn.settings);
    // More than the image live on 28 December 2026 reads at once, and what a newer one does.
    const large = randomBytes(3 * 1024 * 1024);
    await vm.writeFile(ada, "/workspace/out/trains.xlsx", large);
    const file = {
      path: "/workspace/out/trains.xlsx",
      name: "trains.xlsx",
      size: large.byteLength,
      sha256: createHash("sha256").update(large).digest("hex"),
    };
    assert.equal(standIn.state.maxReadBytes, 2 * 1024 * 1024);
    assert.deepEqual(await share("out/trains.xlsx", "s_old"), file);
    standIn.state.maxReadBytes = VM_MAX_READ_FILE_BYTES;
    assert.deepEqual(await share("/workspace/out/../out/trains.xlsx", "s_new"), file);
    standIn.state.maxReadBytes = 2 * 1024 * 1024;

    assert.equal(shareFileTool.approval, undefined);
    const told = shareFileTool.toModelOutput?.(file, {} as never) as { value: string };
    assert.match(told.value, /card.*Download/);
    assert.ok(!told.value.includes(file.sha256));
    // Nobody signed in, as from Slack, has no computer to hand over from.
    await assert.rejects(share("out/trains.xlsx", "s_nobody", null), /signed-in person/);

    assert.ok(!readFileSync(LOCAL_LOG, "utf8").includes("trains"));
    assert.deepEqual(
      logged().map((e) => e.type === "tool.used" && [e.data.tool, e.data.outcome]),
      [
        ["share_file", "ok"],
        ["share_file", "ok"],
        ["share_file", "failed"],
      ],
    );
  });

  test("share_file says how many pages or sheets there are, where the computer can count them", async () => {
    const vm = vmClient(standIn.settings);
    // The two are on the computer's image, and may not be on this one. They stand in its workspace here.
    const has = async (name: string, script: string) => {
      await vm.writeFile(ada, `/workspace/bin/${name}`, `#!/bin/sh\n${script}\n`);
      await vm.exec(ada, { command: `chmod +x bin/${name}` });
    };
    const PATH = process.env.PATH;
    process.env.PATH = `./bin:${PATH}`;
    try {
      const counted = async (path: string) => {
        await vm.writeFile(ada, `/workspace/${path}`, "x");
        const { pages, sheets } = await share(path, `count_${path}`);
        return { pages, sheets };
      };
      const none = { pages: undefined, sheets: undefined };
      await has(
        "pdfinfo",
        `[ -f "$1" ] && printf 'Title:  Pages\\nPages:    3\\nPage size:  A4\\n'`,
      );
      await has(
        "unzip",
        `[ -f "$2" ] && printf '<sheets><sheet name="a"/><x:sheet name="b"/></sheets>'`,
      );
      assert.deepEqual(await counted("out/a $(id) 'b.PDF"), { ...none, pages: 3 });
      assert.deepEqual(await counted("-p.xlsx"), { ...none, sheets: 2 });
      assert.deepEqual(await counted("pages.txt"), none);
      // Nobody guesses: what can't be read, and what says two numbers.
      await has("pdfinfo", "exit 1");
      await has("unzip", "exit 9");
      assert.deepEqual([await counted("b.pdf"), await counted("b.xlsx")], [none, none]);
      await has("pdfinfo", `printf 'Title: x\\nPages: 9\\nPages: 3\\n'`);
      assert.deepEqual(await counted("c.pdf"), none);
    } finally {
      process.env.PATH = PATH;
    }
  });

  test("share_file refuses what is no file of its own in /workspace, and says why without its name", async () => {
    const vm = vmClient(standIn.settings);
    await vm.writeFile(ada, "/workspace/private/plan.txt", "x");
    await vm.writeFile(ada, "/tmp/.eve/private.txt", "x");
    await vm.writeFile(ada, "/workspace/private/huge.bin", new Uint8Array(VM_MAX_READ_FILE_BYTES));
    const made = await vm.exec(ada, {
      command:
        "printf x >> private/huge.bin; ln -s /etc/hostname private-out; ln -s plan.txt private/in;" +
        "ln -s ../../tmp-eve private/tmp; ln -s private private-dir; mkfifo private/pipe",
    });
    assert.equal(made.exitCode, 0, made.stderr);
    for (const [path, why] of [
      ["../private.txt", /inside \/workspace/],
      ["/tmp/.eve/private.txt", /inside \/workspace/],
      ["/etc/passwd", /inside \/workspace/],
      ["private-out", /outside/],
      ["private/in", /link/],
      ["private/tmp/private.txt", /link/],
      ["private-dir/plan.txt", /link/],
      ["private/pipe", /not a file/],
      ["private", /folder/],
      ["/workspace", /folder/],
      ["private/none.txt", /no such file/],
      ["private/huge.bin", /8 MB/],
    ] as const) {
      await assert.rejects(share(path, `no_${path}`), (error: Error) => {
        assert.match(error.message, why, path);
        assert.ok(!error.message.includes("private"), error.message);
        return true;
      });
    }
    for (const event of logged())
      assert.ok(event.type === "tool.used" && event.data.outcome === "refused");
    assert.ok(!readFileSync(LOCAL_LOG, "utf8").includes("private"));
  });

  test("when HUB_SANDBOX_URL is unset, all 5 tools throw SandboxUnavailable and log outcome=unavailable", async () => {
    delete process.env.HUB_SANDBOX_URL;
    delete process.env.HUB_SANDBOX_SECRET;

    await assert.rejects(
      (bashTool.execute as (i: unknown, c: ToolContext) => Promise<unknown>)(
        { command: "echo hi" },
        await toolCtx(ada, "u_bash"),
      ),
      SandboxUnavailable,
    );
    await assert.rejects(
      (readFileTool.execute as (i: unknown, c: ToolContext) => Promise<unknown>)(
        { filePath: "a.txt" },
        await toolCtx(ada, "u_read"),
      ),
      SandboxUnavailable,
    );
    await assert.rejects(
      (writeFileTool.execute as (i: unknown, c: ToolContext) => Promise<unknown>)(
        { filePath: "a.txt", content: "hi" },
        await toolCtx(ada, "u_write"),
      ),
      SandboxUnavailable,
    );
    await assert.rejects(
      (editFileTool.execute as (i: unknown, c: ToolContext) => Promise<unknown>)(
        { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] },
        await toolCtx(ada, "u_edit"),
      ),
      SandboxUnavailable,
    );
    await assert.rejects(share("a.txt", "u_share"), SandboxUnavailable);

    assert.deepEqual(
      logged().map((e) => e.type === "tool.used" && [e.data.tool, e.data.outcome]),
      [
        ["bash", "unavailable"],
        ["read_file", "unavailable"],
        ["write_file", "unavailable"],
        ["edit_file", "unavailable"],
        ["share_file", "unavailable"],
      ],
    );
  });

  test("caps runaway `yes` output in both offline and networked bash and refuses >2 MiB read_file cleanly", async () => {
    const runBash = bashTool.execute as (
      input: { command: string; cwd?: string; network?: boolean },
      ctx: ToolContext,
    ) => Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }>;
    const runRead = readFileTool.execute as (
      input: { filePath: string },
      ctx: ToolContext,
    ) => Promise<{ content: string; path: string }>;

    const offlineYes = await runBash({ command: "yes" }, await toolCtx(ada, "call_yes_off"));
    assert.equal(offlineYes.truncated, true);
    assert.equal(offlineYes.stdout.length, 50_000);
    const offlineModel = bashTool.toModelOutput?.(offlineYes, {} as never) as { value: string };
    assert.match(offlineModel.value, /\[output truncated\]/);

    const onlineYes = await runBash(
      { command: "yes", network: true },
      await toolCtx(ada, "call_yes_on"),
    );
    assert.equal(onlineYes.truncated, true);
    assert.equal(onlineYes.stdout.length, 50_000);

    // Create a >2 MiB file inside /workspace and verify read_file refuses it cleanly as VmPathError (refused).
    await runBash(
      {
        command: `python3 -c 'open("huge.txt","wb").write(b"a"*(${VM_MAX_READ_FILE_BYTES}+2048))'`,
      },
      await toolCtx(ada, "call_mkbig"),
    );
    await assert.rejects(
      runRead({ filePath: "huge.txt" }, await toolCtx(ada, "call_read_big")),
      (err: unknown) => err instanceof VmPathError && err.code === "file_too_large",
    );
    const lastEvent = logged().at(-1);
    assert.equal(lastEvent?.type, "tool.used");
    if (lastEvent?.type === "tool.used") {
      assert.deepEqual([lastEvent.data.tool, lastEvent.data.outcome], ["read_file", "refused"]);
    }
  });
});
