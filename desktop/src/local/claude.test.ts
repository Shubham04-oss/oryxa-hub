import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import type { Options, query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { callOf, claude, isOld, options, questionOf, reader, shellPath } from "./claude.ts";
import type { Question, TurnEvent } from "./driver.ts";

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

  test("takes a message that starts with / as words, not a command", () => {
    assert.deepEqual(o.extraArgs, { "disable-slash-commands": null });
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
  test("shows the whole command, never the agent's own description of it", () => {
    const command = "rm -rf ~/Old\necho done";
    assert.deepEqual(questionOf("Bash", { command, description: "Tidy up" }, "Tidy up"), {
      what: "Run this with access to your whole Mac?",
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

const failed = (error: string) => [assistant([], error), ended({ is_error: true })];

describe("reading what Claude Code says", () => {
  test("streams text, a paragraph for each stretch, follows each call, and ends", () => {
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
      ended({ result: "Done." }),
      // The next reply starts afresh.
      textStarts,
      delta("Hi"),
    ].flatMap(reader(folder, new Set(["c2"])));
    const said = events.map((e) =>
      e.type === "text" ? e.text : e.type === "called" ? `${e.id} ${e.outcome}` : e.type,
    );
    assert.deepEqual(said, [
      "On it.",
      ...["call", "call", "call"],
      ...["c1 done", "c2 refused", "c3 failed"],
      ...["\n\n", "Done.", "end", "Hi"],
    ]);
  });

  test("shows an answer Claude Code gave by itself, which it never streams", () => {
    assert.deepEqual(reader(folder, new Set())(ended({ result: "Not available." })), [
      { type: "text", text: "Not available." },
      { type: "end", end: "done" },
    ]);
  });

  test("says why a reply failed, and forgets it by the next", () => {
    const read = reader(folder, new Set());
    const resetsAt = Date.parse("2026-12-22T15:00:00Z") / 1000;
    const rejected = { status: "rejected", resetsAt };
    const ends = [
      message({ type: "rate_limit_event", rate_limit_info: rejected }),
      ...failed("rate_limit"),
      ...failed("authentication_failed"),
      ...failed("server_error"),
      ended({
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_tools",
      }),
      ended(),
    ].flatMap(read);
    assert.deepEqual(ends, [
      { type: "end", end: "limit", until: "2026-12-22T15:00:00.000Z" },
      { type: "end", end: "signed_out" },
      { type: "end", end: "failed" },
      { type: "end", end: "stopped" },
      { type: "end", end: "done" },
    ]);
  });
});

/** A `claude` that answers its version and sign-in, first on PATH. */
function install(version: string, loggedIn: boolean) {
  const bin = mkdtempSync(join(tmpdir(), "claude-"));
  const says = `if [ "$1" = auth ]; then echo '{"loggedIn": ${loggedIn}}'; ${loggedIn ? "" : "exit 1; "}else echo "${version} (Claude Code)"; fi`;
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n${says}\n`);
  chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(join(bin, "shell"), `#!/bin/sh\necho "ORYXA_PATH=${bin}:$PATH"\n`);
  chmodSync(join(bin, "shell"), 0o755);
  process.env.SHELL = join(bin, "shell");
  return bin;
}

test("checks the version and the sign-in without a prompt", async () => {
  const driver = claude(() => assert.fail("a check sends nothing"));
  install("2.1.355", true);
  assert.equal(await driver.check(), "ready");
  install("2.1.355", false);
  assert.equal(await driver.check(), "signed_out");
  install("2.1.200", true);
  assert.equal(await driver.check(), "too_old");
});

describe("a conversation, with Claude Code replaced", () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  /** One started Claude Code: what it was given, and the means to make it speak or die. */
  class Process {
    options: Options;
    heard: string[] = [];
    interrupts = 0;
    closed = false;
    #out = new PassThrough({ objectMode: true });
    constructor(prompt: AsyncIterable<{ message: { content: string } }>, options: Options) {
      this.options = options;
      void (async () => {
        for await (const { message } of prompt) this.heard.push(message.content);
      })();
    }
    async says(...messages: SDKMessage[]) {
      for (const m of messages) this.#out.write(m);
      await tick();
    }
    async dies() {
      this.#out.destroy(new Error("died"));
      await tick();
    }
    async interrupt() {
      this.interrupts += 1;
    }
    close() {
      this.closed = true;
    }
    [Symbol.asyncIterator]() {
      return this.#out[Symbol.asyncIterator]();
    }
  }

  async function open(ask: (question: Question) => Promise<boolean> = async () => false) {
    install("2.1.355", true);
    const started: Process[] = [];
    const sdk = (({ prompt, options }: { prompt: never; options: Options }) => {
      const process = new Process(prompt, options);
      started.push(process);
      return process;
    }) as unknown as typeof query;
    const driver = claude(sdk);
    await driver.check();
    const events: TurnEvent[] = [];
    const session = driver.open({ folder, emit: (event) => events.push(event), ask });
    const send = async (text: string) => {
      session.send(text);
      await tick();
      return started.at(-1) as Process;
    };
    const ends = () => events.flatMap((e) => (e.type === "end" ? [e.end] : []));
    return { session, started, events, send, ends };
  }
  const about = { toolUseID: "c1", signal: new AbortController().signal, requestId: "r" };

  test("is one process, whatever the number of messages", async () => {
    const { started, send, ends } = await open();
    const app = await send("one");
    await app.says(ended());
    await send("two");
    assert.equal(started.length, 1);
    assert.deepEqual(app.heard, ["one", "two"]);
    assert.deepEqual(ends(), ["done"]);
  });

  test("lets the agent speak unasked, when something it left running finishes", async () => {
    const { events, send } = await open();
    const app = await send("start it");
    await app.says(ended());
    await app.says(delta("It finished."), ended());
    assert.deepEqual(
      events.map((e) => e.type),
      ["end", "text", "end"],
    );
  });

  test("asks about a command only when it leaves the sandbox", async () => {
    const asked: string[] = [];
    const { send } = await open(async ({ detail }) => {
      asked.push(detail);
      return detail === "yes";
    });
    const { canUseTool } = (await send("go")).options;
    const may = async (tool: string, input: Record<string, unknown>) =>
      (await canUseTool?.(tool, input, about))?.behavior;
    assert.equal(await may("Bash", { command: "for i in 1; do ls; done" }), "allow");
    assert.equal(await may("Bash", { command: "yes", dangerouslyDisableSandbox: true }), "allow");
    assert.equal(await may("Bash", { command: "no", dangerouslyDisableSandbox: true }), "deny");
    assert.equal(await may("SandboxNetworkAccess", { host: "example.com" }), "deny");
    assert.deepEqual(asked, ["yes", "no", "example.com"]);
  });

  test("stopping interrupts the reply and keeps the process, and what it runs", async () => {
    const { session, started, send, ends } = await open();
    const app = await send("go");
    session.stop();
    session.stop();
    await app.says(
      ended({
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_tools",
      }),
    );
    session.stop();
    assert.equal(app.interrupts, 1);
    assert.equal(app.closed, false);
    await send("again");
    assert.equal(started.length, 1);
    assert.deepEqual(ends(), ["stopped"]);
  });

  test("ends a process that won't stop, and carries the conversation on in a new one", async (t) => {
    const { session, started, send, ends } = await open();
    const app = await send("go");
    await app.says(delta("Half"));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    session.stop();
    t.mock.timers.tick(4_999);
    assert.equal(app.closed, false);
    t.mock.timers.tick(1);
    assert.equal(app.closed, true);
    await app.dies();
    assert.deepEqual(ends(), ["stopped"]);
    const next = await send("still there?");
    assert.equal(started.length, 2);
    assert.equal(next.options.resume, "s1");
  });

  test("a process that dies fails the reply, not the conversation", async () => {
    const { started, send, ends } = await open();
    const app = await send("go");
    assert.equal(app.options.resume, undefined);
    await app.says(delta("Half"));
    await app.dies();
    assert.deepEqual(ends(), ["failed"]);
    assert.equal((await send("again")).options.resume, "s1");
    assert.equal(started.length, 2);
  });

  test("signs in afresh after a refusal, untouched by the old process dying late", async () => {
    const { started, send, ends } = await open();
    const old = await send("go");
    await old.says(...failed("authentication_failed"));
    assert.equal(old.closed, true);
    const next = await send("again");
    assert.equal(started.length, 2);
    await old.dies();
    assert.deepEqual(ends(), ["signed_out"]);
    await next.says(ended());
    assert.deepEqual(ends(), ["signed_out", "done"]);
  });

  test("once closed, ends the process and says no more", async () => {
    const { session, events, send } = await open(async () => assert.fail("nobody is there"));
    const app = await send("go");
    session.close();
    assert.equal(app.closed, true);
    await app.says(delta("late"), ended());
    const answer = await app.options.canUseTool?.("Write", { file_path: "/x" }, about);
    assert.equal(answer?.behavior, "deny");
    assert.deepEqual(events, []);
  });
});
