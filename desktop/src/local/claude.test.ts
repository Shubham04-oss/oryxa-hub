import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Options, query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { callOf, claude, isOld, options, questionOf, reader, shellPath } from "./claude.ts";
import type { TurnEvent } from "./driver.ts";

const folder = "/Users/ann/Oryxa/Workspace";
const message = (m: Record<string, unknown>) =>
  ({ session_id: "s1", parent_tool_use_id: null, ...m }) as unknown as SDKMessage;
const assistant = (content: unknown[], error?: string) =>
  message({ type: "assistant", message: { content }, error });
const delta = (text: string) =>
  message({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  });
const textStarts = message({
  type: "stream_event",
  event: { type: "content_block_start", content_block: { type: "text", text: "" } },
});
const ended = (more = {}) =>
  message({ type: "result", subtype: "success", is_error: false, ...more });

describe("what Claude Code is allowed", () => {
  const o = options("/opt/homebrew/bin/claude", "/opt/homebrew/bin:/usr/bin", folder);
  const settings = o.settings as Exclude<Options["settings"], string>;

  test("works in the workspace, and is held to it", () => {
    assert.equal(o.cwd, folder);
    assert.equal(settings?.permissions?.blockReadsOutsideWorkingDirectories, true);
    assert.equal(settings?.permissions?.blockWritesOutsideWorkingDirectories, true);
    assert.equal(o.additionalDirectories, undefined);
  });

  test("runs commands only in the sandbox, and not at all without one", () => {
    assert.equal(o.sandbox?.enabled, true);
    assert.equal(o.sandbox?.failIfUnavailable, true);
    assert.equal(o.sandbox?.filesystem?.disabled, undefined);
    assert.equal(o.sandbox?.network, undefined);
  });

  test("never skips the person's yes", () => {
    assert.equal(o.permissionMode, "acceptEdits");
    assert.equal(o.allowDangerouslySkipPermissions, undefined);
    assert.equal(o.allowedTools, undefined);
  });

  test("loads no settings, hooks, servers or memory, the workspace's own included", () => {
    assert.deepEqual(o.settingSources, []);
    assert.equal(o.strictMcpConfig, true);
    assert.equal(o.mcpServers, undefined);
    assert.equal(settings?.disableAllHooks, true);
    assert.equal(settings?.autoMemoryEnabled, false);
  });

  test("has a shell and files, and no other tool", () => {
    assert.deepEqual(o.tools, ["Bash", "Read", "Write", "Edit", "Glob", "Grep"]);
  });
});

test("a version too old to be held to a folder is refused", () => {
  assert.equal(isOld("2.1.326"), true);
  assert.equal(isOld("2.1.99"), true);
  assert.equal(isOld("1.9.999"), true);
  assert.equal(isOld("2.1.327"), false);
  assert.equal(isOld("2.2.0"), false);
});

describe("the person's PATH", () => {
  const shell = (says: string) => {
    const file = join(mkdtempSync(join(tmpdir(), "shell-")), "sh");
    writeFileSync(file, `#!/bin/sh\n${says}\n`);
    chmodSync(file, 0o755);
    return file;
  };

  test("comes from their login shell, past its greeting, then the app's own", async () => {
    const SHELL = shell('echo "Welcome back"; echo "ORYXA_PATH=/Users/ann/.nvm/bin:/usr/bin"');
    const path = await shellPath({ SHELL, PATH: "/usr/bin:/bin" }, "/Users/ann");
    assert.deepEqual(path.split(":"), [
      "/Users/ann/.nvm/bin",
      "/usr/bin",
      "/bin",
      "/Users/ann/.local/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ]);
  });

  test("leaves out relative folders, which the agent could fill with programs", async () => {
    const SHELL = shell('echo "ORYXA_PATH=.:bin:/usr/bin"');
    const path = await shellPath({ SHELL, PATH: "" }, "/Users/ann");
    assert.ok(!path.split(":").some((p) => !p.startsWith("/")));
  });

  test("falls back when the shell fails", async () => {
    const path = await shellPath({ SHELL: shell("exit 1"), PATH: "/usr/bin" }, "/Users/ann");
    assert.ok(path.startsWith("/usr/bin:/Users/ann/.local/bin:"));
  });
});

describe("what the person is asked", () => {
  test("shows the whole command, and says when it leaves the sandbox", () => {
    const command = "rm -rf ~/Old\necho done";
    assert.deepEqual(questionOf("Bash", { command, dangerouslyDisableSandbox: true }, "x"), {
      what: "Run this with access to your whole Mac?",
      detail: command,
    });
    assert.deepEqual(questionOf("Bash", { command, description: "Tidy up" }, "Tidy up"), {
      what: "Run this command?",
      detail: command,
    });
  });

  test("names the address a command wants to reach", () => {
    const { detail } = questionOf("SandboxNetworkAccess", { host: "example.com" }, undefined);
    assert.equal(detail, "example.com");
  });

  test("shows everything about a tool it doesn't know", () => {
    const { what, detail } = questionOf("New", { a: 1 }, undefined);
    assert.equal(what, "Use New?");
    assert.deepEqual(JSON.parse(detail), { a: 1 });
  });
});

test("names files from the workspace, and whole when they are outside it", () => {
  const read = (file_path: string) => callOf("c", "Read", { file_path }, folder).text;
  assert.equal(read(`${folder}/notes/a.md`), "Read notes/a.md");
  assert.equal(read("/Users/ann/.ssh/id"), "Read /Users/ann/.ssh/id");
  assert.equal(read(`${folder}2/a.md`), `Read ${folder}2/a.md`);
});

describe("reading a turn", () => {
  test("streams text, a paragraph for each stretch, and follows each call", () => {
    const { read, result } = reader(folder, new Set(["c2"]));
    const events = [
      textStarts,
      delta("On it."),
      assistant([
        { type: "text", text: "On it." },
        { type: "tool_use", id: "c1", name: "Bash", input: { command: "ls" } },
        { type: "tool_use", id: "c2", name: "Bash", input: { command: "curl x" } },
        { type: "tool_use", id: "c3", name: "Read", input: { file_path: "/etc/x" } },
      ]),
      message({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "c1" },
            { type: "tool_result", tool_use_id: "c2", is_error: true },
            { type: "tool_result", tool_use_id: "c3", is_error: true },
          ],
        },
      }),
      textStarts,
      delta("Done."),
      ended(),
    ].flatMap(read);
    const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
    assert.equal(text, "On it.\n\nDone.");
    assert.deepEqual(
      events.flatMap((e) => (e.type === "called" ? [`${e.id} ${e.outcome}`] : [])),
      ["c1 done", "c2 refused", "c3 failed"],
    );
    assert.deepEqual(result, { end: "done", conversation: "s1" });
  });

  test("says why it failed: the plan used up and until when, signed out, or unknown", () => {
    const resetsAt = Date.parse("2026-12-22T15:00:00Z") / 1000;
    const limited = reader(folder, new Set());
    limited.read(
      message({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt } }),
    );
    limited.read(assistant([], "rate_limit"));
    limited.read(ended({ is_error: true }));
    assert.equal(limited.result.end, "limit");
    assert.equal(limited.result.until, "2026-12-22T15:00:00.000Z");

    const signedOut = reader(folder, new Set());
    signedOut.read(assistant([], "authentication_failed"));
    signedOut.read(ended({ is_error: true }));
    assert.equal(signedOut.result.end, "signed_out");

    assert.equal(reader(folder, new Set()).result.end, "failed");
  });
});

describe("the driver, with Claude Code replaced", () => {
  /** A `claude` that answers its version and sign-in, first on PATH. */
  const install = (version: string, loggedIn: boolean) => {
    const bin = mkdtempSync(join(tmpdir(), "claude-"));
    const says = `if [ "$1" = auth ]; then echo '{"loggedIn": ${loggedIn}}'; ${loggedIn ? "" : "exit 1; "}else echo "${version} (Claude Code)"; fi`;
    writeFileSync(join(bin, "claude"), `#!/bin/sh\n${says}\n`);
    chmodSync(join(bin, "claude"), 0o755);
    writeFileSync(join(bin, "shell"), `#!/bin/sh\necho "ORYXA_PATH=${bin}:$PATH"\n`);
    chmodSync(join(bin, "shell"), 0o755);
    process.env.SHELL = join(bin, "shell");
    return bin;
  };
  type Asked = { prompt: string; options: Options };

  test("checks the version and the sign-in without a prompt", async () => {
    const driver = claude(() => assert.fail("a check sends nothing"));
    install("2.1.355", true);
    assert.equal(await driver.check(), "ready");
    install("2.1.355", false);
    assert.equal(await driver.check(), "signed_out");
    install("2.1.200", true);
    assert.equal(await driver.check(), "too_old");
  });

  test("carries a conversation on, and passes each question to the person", async () => {
    const bin = install("2.1.355", true);
    const asked: Asked[] = [];
    const sdk = async function* (call: Asked) {
      asked.push(call);
      const { canUseTool } = call.options;
      const about = { toolUseID: "c1", signal: new AbortController().signal, requestId: "r" };
      const answer = await canUseTool?.("Bash", { command: "x" }, about);
      yield assistant([{ type: "tool_use", id: "c1", name: "Bash", input: { command: "x" } }]);
      yield message({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "c1", is_error: answer?.behavior === "deny" },
          ],
        },
      });
      yield ended();
    } as unknown as typeof query;
    const driver = claude(sdk);
    const events: TurnEvent[] = [];
    const turn = {
      text: "hi",
      folder,
      signal: new AbortController().signal,
      emit: (event: TurnEvent) => events.push(event),
      ask: async () => false,
    };
    const first = await driver.run(turn);
    assert.deepEqual(first, { end: "done", conversation: "s1" });
    assert.deepEqual(events.at(-1), { type: "called", id: "c1", outcome: "refused" });
    await driver.run({ ...turn, conversation: "s1" });
    assert.equal(asked[0]?.options.resume, undefined);
    assert.equal(asked[1]?.options.resume, "s1");
    assert.equal(asked[0]?.options.pathToClaudeCodeExecutable, join(bin, "claude"));
  });

  test("a stopped turn is stopped, whatever Claude Code says on its way out", async () => {
    install("2.1.355", true);
    const stop = new AbortController();
    const sdk = async function* () {
      yield delta("Half");
      stop.abort();
      yield ended({ subtype: "error_during_execution", is_error: true });
      throw new Error("aborted");
    } as unknown as typeof query;
    const { end } = await claude(sdk).run({
      text: "hi",
      folder,
      signal: stop.signal,
      emit: () => undefined,
      ask: async () => false,
    });
    assert.equal(end, "stopped");
  });
});
