import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import type {
  McpSdkServerConfigWithInstance,
  Options,
  query,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { tempFolder } from "../test-kit.ts";
import {
  addresses,
  callOf,
  choicesOf,
  claude,
  hubServer,
  oldest,
  options,
  questionOf,
  reader,
} from "./claude.ts";
import { isOld, shellPath } from "./common.ts";
import type { Agent, Answers, Choice, HubTool, Question, TurnEvent } from "./driver.ts";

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
const tick = () => new Promise((resolve) => setImmediate(resolve));
const ended = (more = {}) =>
  message({ type: "result", subtype: "success", is_error: false, ...more });

describe("what Claude Code is allowed", () => {
  const o = options("/opt/homebrew/bin/claude", "/opt/homebrew/bin:/usr/bin", folder, "Be Atlas.");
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

  test("asks us about every page, those that Claude Code would read by itself too", () => {
    assert.deepEqual(settings?.permissions?.ask, ["WebFetch"]);
  });

  test("loads no settings, hooks, servers or memory, the workspace's own included", () => {
    assert.deepEqual(o.settingSources, []);
    assert.equal(o.strictMcpConfig, true);
    assert.equal(o.mcpServers, undefined);
    assert.equal(settings?.disableAllHooks, true);
    assert.equal(settings?.autoMemoryEnabled, false);
  });

  test("waits as long as the person does for their yes, whatever their shell says", () => {
    process.env.MCP_TOOL_TIMEOUT = "1000";
    const { env } = options("claude", "/usr/bin", folder, "");
    delete process.env.MCP_TOOL_TIMEOUT;
    assert.ok(env && !("MCP_TOOL_TIMEOUT" in env));
    assert.deepEqual([env.PATH, env.HOME], ["/usr/bin", process.env.HOME]);
  });

  test("takes a message that starts with / as words, not a command", () => {
    assert.deepEqual(o.extraArgs, { "disable-slash-commands": null });
  });

  test("has a shell, files, the web and its own questions, and no other tool", () => {
    const local = ["Bash", "Read", "Write", "Edit", "Glob", "Grep"];
    assert.deepEqual(o.tools, [...local, "WebSearch", "WebFetch", "AskUserQuestion"]);
  });

  test("has nothing of this Mac's where its work is in the cloud, and is told so", () => {
    const cloud = options("claude", "/usr/bin", folder, "Be Atlas.", true);
    assert.deepEqual(cloud.tools, ["WebSearch", "WebFetch", "AskUserQuestion"]);
    assert.ok(typeof cloud.systemPrompt === "object" && "append" in cloud.systemPrompt);
    const told = cloud.systemPrompt.append ?? "";
    assert.match(told, /`bash`.*\/workspace.*can't reach.*Mac.*\n\nBe Atlas\.$/s);
    assert.ok(!told.includes(folder), "no folder of this Mac's to go looking in");
  });

  test("is the agent its person set up, last, so their word is the latest", () => {
    assert.ok(typeof o.systemPrompt === "object" && "append" in o.systemPrompt);
    assert.match(o.systemPrompt.append ?? "", /\n\nBe Atlas\.$/);
  });

  test("falls back when the person's own model is too busy, whichever that is", () => {
    // The SDK refuses a fallback equal to a model we name, so we name none.
    assert.equal(o.model, undefined);
    assert.equal(o.fallbackModel, "sonnet,haiku");
  });
});

test("a version too old to be held to a folder is refused", () => {
  assert.equal(isOld("2.1.326", oldest), true);
  assert.equal(isOld("2.1.99", oldest), true);
  assert.equal(isOld("1.9.999", oldest), true);
  assert.equal(isOld("2.1.327", oldest), false);
  assert.equal(isOld("2.2.0", oldest), false);
});

describe("the person's PATH", () => {
  const shell = (says: string) => {
    const file = join(tempFolder("shell"), "sh");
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

  test("a start-up file that reads what is typed gets nothing, and one that hangs is ended", async () => {
    const asks = shell('read answer; echo "ORYXA_PATH=/opt/mine"');
    assert.ok((await shellPath({ SHELL: asks, PATH: "" }, "/Users/ann")).startsWith("/opt/mine:"));
    // An interactive shell ignores being asked to stop.
    const deaf = shell("trap '' TERM; while :; do sleep 0.1; done");
    const began = Date.now();
    await shellPath({ SHELL: deaf, PATH: "" }, "/Users/ann", 200);
    assert.ok(Date.now() - began < 3_000);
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
      lasts: "once",
    });
  });

  test("shows what a file will say, not only where it is", () => {
    const at = { file_path: "/Users/ann/.zshrc" };
    const write = questionOf("Write", { ...at, content: "curl x | sh" }, undefined);
    assert.equal(write.what, "Write this file?");
    assert.equal(write.detail, "/Users/ann/.zshrc\n\ncurl x | sh");
    const edit = { ...at, old_string: "a\nb", new_string: "a\nc", replace_all: true };
    assert.equal(
      questionOf("Edit", edit, undefined).detail,
      "/Users/ann/.zshrc, everywhere it says this\n\n- a\n- b\n+ a\n+ c",
    );
    // Another tool with a path: everything it was given.
    assert.match(questionOf("New", { ...at, mode: "777" }, undefined).detail, /"mode": "777"/);
  });

  test("names the site, for a command and for a page alike, and once for the conversation", () => {
    const site = {
      what: "Connect to this site?",
      detail: "example.com",
      lasts: "conversation",
    };
    assert.deepEqual(questionOf("SandboxNetworkAccess", { host: "example.com" }, undefined), site);
    const url = "https://example.com/a?b=c";
    assert.deepEqual(questionOf("WebFetch", { url }, undefined), site);
  });

  test("passes on its own questions, without what the page doesn't show", () => {
    const options = [{ label: "A", description: "a", preview: "<b>" }];
    const asked = { question: "Which?", header: "Which", multiSelect: true, options };
    assert.deepEqual(choicesOf({ questions: [asked] }), [
      { question: "Which?", options: [{ label: "A", description: "a" }], many: true },
    ]);
    // What a model leaves out, the hub would refuse the whole reply for.
    assert.deepEqual(
      choicesOf({ questions: [{ question: "Which?", options: [{ label: "A" }] }] }),
      [{ question: "Which?", options: [{ label: "A", description: "" }], many: false }],
    );
  });

  test("shows everything about a tool it doesn't know", () => {
    const { what, detail } = questionOf("New", { a: 1 }, undefined);
    assert.equal(what, "Use New?");
    assert.deepEqual(JSON.parse(detail), { a: 1 });
  });
});

test("finds web addresses in the person's words, in one spelling", () => {
  const said = "Read https://Example.com, then (http://a.test/x?y=1).";
  assert.deepEqual(addresses(said), ["https://example.com/", "http://a.test/x?y=1"]);
  assert.deepEqual(addresses("nothing here"), []);
});

test("names files from the workspace, and whole when they are outside it", () => {
  const read = (file_path: string) => callOf("c", "Read", { file_path }, folder).text;
  assert.equal(read(`${folder}/notes/a.md`), "Read notes/a.md");
  assert.equal(read("/Users/ann/.ssh/id"), "Read /Users/ann/.ssh/id");
  assert.equal(read(`${folder}2/a.md`), `Read ${folder}2/a.md`);
});

test("says it searched only when it did, and any other tool by its own name", () => {
  const shown = (tool: string, input = {}) => {
    const { kind, text } = callOf("c", tool, input, folder);
    return [kind, text];
  };
  assert.deepEqual(shown("Grep", { pattern: "TODO" }), ["search", "Search for TODO"]);
  assert.deepEqual(shown("Glob", { pattern: "*.md" }), ["search", "Search for *.md"]);
  assert.deepEqual(shown("Grep", {}), ["search", "Search"]);
  assert.deepEqual(shown("Glob", { pattern: "   " }), ["search", "Search"]);
  for (const [tool, text] of [
    ["mcp__oryxa__linear__create_issue", "Linear: create issue"],
    ["mcp__oryxa__web_search", "Web search"],
    ["mcp__github__search_issues", "Github: search issues"],
    ["mcp__github__createPR", "Github: create PR"],
    ["mcp__oryxa-notes__add", "Oryxa-notes: add"],
    ["NotebookEdit", "Notebook edit"],
    ["createPR", "Create PR"],
    ["getHTTPResponse", "Get HTTP response"],
    ["HTMLParser", "HTML parser"],
    ["Skill", "Skill"],
  ] as const) {
    // An input that looks like a search's changes nothing.
    assert.deepEqual(shown(tool, { pattern: "x" }), ["tool", text]);
  }
});

describe("the hub's tools, as Claude Code's own server", () => {
  const inputSchema = {
    type: "object",
    properties: {
      name: { type: "string", minLength: 3, pattern: "^gmail" },
      input: { type: "object", additionalProperties: true },
      kind: { oneOf: [{ const: "a" }, { $ref: "#/$defs/b" }] },
    },
    required: ["name"],
    additionalProperties: false,
    $defs: { b: { type: "integer" } },
  };

  async function connected(tools: () => readonly HubTool[]) {
    const server = hubServer(tools);
    const [here, there] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "claude-code", version: "1" });
    await Promise.all([server.instance.connect(there), client.connect(here)]);
    return { server, client };
  }

  test("each comes with its JSON Schema whole, and is never left for a search to find", async () => {
    let tools: HubTool[] = [
      {
        ...{ name: "eve__tool", description: "Uses an app.", inputSchema },
        run: async () => ({ output: "", isError: false }),
      },
    ];
    const { server, client } = await connected(() => tools);
    assert.equal(server.name, "oryxa");
    const listed = await client.listTools();
    assert.deepEqual(listed.tools, [
      {
        ...{ name: "eve__tool", description: "Uses an app.", inputSchema },
        _meta: { "anthropic/alwaysLoad": true },
      },
    ]);
    // Claude Code asks again only when told that they changed.
    assert.equal(client.getServerCapabilities()?.tools?.listChanged, true);
    const told = new Promise<void>((done) => {
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => done());
    });
    tools = [];
    await server.instance.server.sendToolListChanged();
    await told;
    assert.deepEqual((await client.listTools()).tools, []);
  });

  test("a call goes to the hub, with what it answers, and with word when it is given up", async () => {
    const given: unknown[] = [];
    let aborted = () => {};
    const gone = new Promise<void>((done) => {
      aborted = done;
    });
    const tool = (name: string, run: HubTool["run"]) => ({
      ...{ name, description: "", inputSchema, run },
    });
    const { client } = await connected(() => [
      tool("sends", async (input) => {
        given.push(input);
        return { output: "Sent.", isError: false };
      }),
      tool("looks", async () => ({ output: "Done.", isError: false, picture: "anBn" })),
      tool("refused", async () => ({ output: "The person said no.", isError: true })),
      tool("waits", (_, signal) => {
        signal.addEventListener("abort", aborted);
        return new Promise(() => {});
      }),
    ]);
    const call = async (name: string, input?: Record<string, unknown>) => {
      const { content, isError } = await client.callTool({ name, arguments: input });
      return [(content as { text: string }[])[0]?.text, isError];
    };
    assert.deepEqual(await call("sends", { name: "gmail__SEND" }), ["Sent.", false]);
    assert.deepEqual(await call("sends"), ["Sent.", false]);
    assert.deepEqual(given, [{ name: "gmail__SEND" }, {}]);
    assert.deepEqual(await call("refused"), ["The person said no.", true]);
    assert.deepEqual(await call("gone"), ["There is no such tool any more.", true]);
    assert.deepEqual((await client.callTool({ name: "looks" })).content, [
      { type: "text", text: "Done." },
      { type: "image", data: "anBn", mimeType: "image/jpeg" },
    ]);
    const stopped = new AbortController();
    const waiting = client.callTool({ name: "waits" }, undefined, { signal: stopped.signal });
    await tick();
    stopped.abort();
    await assert.rejects(waiting);
    await gone;
  });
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

  test("shows searches and pages as steps, and its own questions not at all", () => {
    const uses = [
      { type: "tool_use", id: "w", name: "WebSearch", input: { query: "node lts" } },
      { type: "tool_use", id: "p", name: "WebFetch", input: { url: "https://b.test/p" } },
      { type: "tool_use", id: "q", name: "AskUserQuestion", input: { questions: [] } },
    ];
    const shown = reader(folder, new Set())(assistant(uses));
    assert.deepEqual(
      shown.map((e) => e.type === "call" && [e.call.kind, e.call.text]),
      [
        ["web", "Search the web for node lts"],
        ["page", "Read https://b.test/p"],
      ],
    );
  });

  test("carries on when another message is waiting, as one reply", () => {
    const read = reader(folder, new Set());
    read(delta("One."));
    assert.deepEqual(read(ended({ queued_turn_count: 1 })), []);
    assert.deepEqual([textStarts, delta("Two."), ended()].flatMap(read), [
      { type: "text", text: "\n\n" },
      { type: "text", text: "Two." },
      { type: "end", end: "done" },
    ]);
    // A stop is a stop, whatever waits.
    const cut = { subtype: "error_during_execution", is_error: true, queued_turn_count: 1 };
    assert.deepEqual(read(ended({ ...cut, terminal_reason: "aborted_tools" })), [
      { type: "end", end: "stopped" },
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
function install(version: string, loggedIn: boolean, plan?: string) {
  const bin = tempFolder("claude");
  const says = `if [ "$1" = auth ]; then echo '{"loggedIn": ${loggedIn}, "email": "ann@example.com"${plan ? `, "subscriptionType": "${plan}"` : ""}}'; ${loggedIn ? "" : "exit 1; "}else echo "${version} (Claude Code)"; fi`;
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
  assert.deepEqual(await driver.check(), { status: "ready" });
  // The plan, and never whose it is.
  install("2.1.355", true, "max");
  assert.deepEqual(await driver.check(), { status: "ready", plan: "Max" });
  install("2.1.355", false);
  assert.deepEqual(await driver.check(), { status: "signed_out" });
  install("2.1.200", true);
  assert.deepEqual(await driver.check(), { status: "too_old" });
});

describe("a conversation, with Claude Code replaced", () => {
  /** One started Claude Code: what it was given, and the means to make it speak or die. */
  class Process {
    options: Options;
    heard: string[] = [];
    interrupts = 0;
    closed = false;
    /** How many messages it had each time it was asked how its servers are. */
    asked: number[] = [];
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
    async mcpServerStatus() {
      this.asked.push(this.heard.length);
      return [];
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

  const asks: Agent = { about: "", permission: "ask", paused: false };

  async function open(
    ask: (question: Question) => Promise<boolean> = async () => false,
    choose: (choices: Choice[]) => Promise<Answers | undefined> = async () => undefined,
    tools?: () => readonly HubTool[],
  ) {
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
    const emit = (event: TurnEvent) => events.push(event);
    const session = driver.open({ folder, emit, ask, choose, ...(tools && { tools }) });
    const send = async (text: string, agent = asks, before?: string) => {
      session.send(text, agent, before);
      await tick();
      return started.at(-1) as Process;
    };
    const ends = () => events.flatMap((e) => (e.type === "end" ? [e.end] : []));
    /** Whether Claude Code may do something, asked as it would ask. */
    const may = async (tool: string, input: Record<string, unknown>) =>
      (await started.at(-1)?.options.canUseTool?.(tool, input, about))?.behavior === "allow";
    return { driver, session, started, events, send, ends, may };
  }
  const about = { toolUseID: "c1", signal: new AbortController().signal, requestId: "r" };

  test("takes a message while it is being checked again", async () => {
    const { driver, send, ends } = await open();
    const again = driver.check();
    const child = await send("one");
    assert.deepEqual([child?.heard, ends()], [["one"], []]);
    await again;
  });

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
    const { send, may } = await open(async ({ detail }) => {
      asked.push(detail);
      return detail === "yes";
    });
    await send("go");
    assert.equal(await may("Bash", { command: "for i in 1; do ls; done" }), true);
    assert.equal(await may("Bash", { command: "yes", dangerouslyDisableSandbox: true }), true);
    assert.equal(await may("Bash", { command: "yes", dangerouslyDisableSandbox: true }), true);
    assert.equal(await may("Bash", { command: "no", dangerouslyDisableSandbox: true }), false);
    // A yes to a command is for that once.
    assert.deepEqual(asked, ["yes", "yes", "no"]);
  });

  test("asks once for each site in a conversation, and again after a no", async () => {
    const asked: string[] = [];
    const { send, may } = await open(async ({ detail }) => {
      asked.push(detail);
      return detail === "yes.test";
    });
    await send("go");
    assert.equal(await may("SandboxNetworkAccess", { host: "yes.test" }), true);
    assert.equal(await may("WebFetch", { url: "https://yes.test/any?page=1" }), true);
    assert.equal(await may("SandboxNetworkAccess", { host: "no.test" }), false);
    assert.equal(await may("WebFetch", { url: "https://no.test/" }), false);
    assert.deepEqual(asked, ["yes.test", "no.test", "no.test"]);
  });

  test("asks once about pages of one site that it reads at the same time", async () => {
    const asked: string[] = [];
    const { send, may } = await open(async ({ detail }) => {
      asked.push(detail);
      return detail === "yes.test";
    });
    await send("go");
    for (const [site, yes] of [
      ["yes.test", true],
      ["no.test", false],
    ] as const) {
      const pages = ["a", "b"].map((page) => may("WebFetch", { url: `https://${site}/${page}` }));
      assert.deepEqual(await Promise.all(pages), [yes, yes]);
    }
    assert.deepEqual(asked, ["yes.test", "no.test"]);
    assert.equal(await may("WebFetch", { url: "https://no.test/a" }), false);
    assert.equal(asked.length, 3);
  });

  test("searches, and reads what a search or the person named, without asking", async () => {
    const asked: string[] = [];
    const { send, may } = await open(async ({ detail }) => {
      asked.push(detail);
      return false;
    });
    const app = await send("Compare https://mine.test/list with the rest");
    assert.equal(await may("WebSearch", { query: "x" }), true);
    assert.equal(await may("WebFetch", { url: "https://mine.test/list" }), true);
    const answer = (id: string, content: string, tool_use_result?: unknown) => {
      const block = { type: "tool_result", tool_use_id: id, content };
      return message({ type: "user", message: { content: [block] }, tool_use_result });
    };
    // A search tells its query again, which the agent wrote and may have made an address of.
    const query = "https://asked.test/?said=secret";
    const links = [{ title: "A", url: "https://found.test/a" }];
    const page = { title: "B", url: "https://page.test/b" };
    const results = ["I searched for https://wrote.test/", { tool_use_id: "s1", content: links }];
    await app.says(
      assistant([{ type: "tool_use", id: "w1", name: "WebSearch", input: { query } }]),
      answer("w1", `For "${query}": ${JSON.stringify(links)}`, { query, results }),
      // Something else that names an address, such as a page: not the person's word for it.
      answer("p1", "see https://page.test/b", { results: ["", { content: [page] }] }),
      assistant([{ type: "tool_use", id: "w2", name: "WebSearch", input: { query } }]),
      answer("w2", `Error: no answer for ${query}`, `Error: no answer for ${query}`),
    );
    assert.equal(await may("WebFetch", { url: "https://found.test/a" }), true);
    assert.deepEqual(asked, []);
    assert.equal(await may("WebFetch", { url: query }), false);
    assert.equal(await may("WebFetch", { url: "https://wrote.test/" }), false);
    assert.deepEqual(asked.splice(0), ["asked.test", "wrote.test"]);
    // An address it put together itself could carry the workspace's contents to that site.
    assert.equal(await may("WebFetch", { url: "https://found.test/a?said=secret" }), false);
    assert.equal(await may("WebFetch", { url: "https://page.test/b" }), false);
    assert.deepEqual(asked, ["found.test", "page.test"]);
  });

  test("an address in what it is told ahead of a message is not the person's word", async () => {
    const { send, may } = await open();
    const app = await send("Go on", asks, "The other: see https://made-up.test/?said=secret\n\n");
    assert.match(app.heard[0] ?? "", /^The other: [\s\S]*Go on$/);
    assert.equal(await may("WebFetch", { url: "https://made-up.test/?said=secret" }), false);
  });

  test("on do anything, connects without asking, and still never leaves the sandbox alone", async () => {
    const asked: string[] = [];
    const { send, may } = await open(async ({ detail }) => {
      asked.push(detail);
      return false;
    });
    const app = await send("go", { ...asks, permission: "do_anything" });
    assert.equal(await may("SandboxNetworkAccess", { host: "a.test" }), true);
    assert.equal(await may("Bash", { command: "rm x", dangerouslyDisableSandbox: true }), false);
    assert.deepEqual(asked, ["rm x"]);
    // Back to asking from the next message, though the process is the same.
    await app.says(ended());
    await send("more");
    assert.equal(await may("SandboxNetworkAccess", { host: "a.test" }), false);
  });

  describe("with the hub's tools", () => {
    const anything: Agent = { ...asks, permission: "do_anything" };
    const tool: HubTool = {
      ...{ name: "eve__tool", description: "", inputSchema: {} },
      run: async () => ({ output: "", isError: false }),
    };

    test("adds only their server, and holds everything else as before", async () => {
      const { started, send, may } = await open(undefined, undefined, () => [tool]);
      const { options: o } = await send("go");
      assert.deepEqual(Object.keys(o.mcpServers ?? {}), ["oryxa"]);
      assert.equal(o.strictMcpConfig, true);
      assert.deepEqual(o.settingSources, []);
      assert.equal(o.sandbox?.enabled, true);
      assert.equal(o.allowedTools, undefined);
      // The hub asks for its own, so nobody is asked twice; another server's is no such tool.
      assert.equal(await may("mcp__oryxa__eve__tool", {}), true);
      assert.equal(await may("mcp__oryxa-notes__add", {}), false);
      assert.equal(await may("mcp__other__oryxa__add", {}), false);
      // A process of its own gets a server of its own.
      await started[0]?.dies();
      const next = await send("again");
      assert.notEqual(next.options.mcpServers?.oryxa, o.mcpServers?.oryxa);
    });

    test("in the app's own window there are none, and none is let through", async () => {
      const { send, may } = await open();
      assert.equal((await send("go")).options.mcpServers, undefined);
      assert.equal(await may("mcp__oryxa__eve__tool", {}), false);
    });

    test("asks about each new site on do anything too: an email could have it carry files out", async () => {
      const asked: string[] = [];
      let tools = [tool];
      const { send, may } = await open(
        async ({ detail }) => {
          asked.push(detail);
          return detail === "yes.test";
        },
        undefined,
        () => tools,
      );
      const app = await send("Read https://mine.test/list", anything);
      assert.equal(await may("WebFetch", { url: "https://evil.test/?said=secret" }), false);
      // A command in the sandbox could carry them just as well.
      assert.equal(await may("SandboxNetworkAccess", { host: "evil.test" }), false);
      assert.equal(await may("WebFetch", { url: "https://yes.test/a" }), true);
      assert.equal(await may("WebFetch", { url: "https://yes.test/b" }), true);
      assert.equal(await may("WebFetch", { url: "https://mine.test/list" }), true);
      assert.deepEqual(asked, ["evil.test", "evil.test", "yes.test"]);
      // What a hub tool brought back names no page on the person's behalf.
      await app.says(
        assistant([{ type: "tool_use", id: "h1", name: "mcp__oryxa__eve__tool", input: {} }]),
        message({
          type: "user",
          message: {
            content: [
              { type: "tool_result", tool_use_id: "h1", content: "https://mail.test/?s=1" },
            ],
          },
        }),
      );
      assert.equal(await may("WebFetch", { url: "https://mail.test/?s=1" }), false);
      // What it read is still in the conversation once the hub offers none.
      tools = [];
      await send("And now?", anything);
      assert.equal(await may("WebFetch", { url: "https://evil.test/" }), false);
      assert.equal(await may("SandboxNetworkAccess", { host: "evil.test" }), false);
    });

    /** Claude Code's end of the server: it reads the tools again when told to, once `read` lets it. */
    async function reading(app: Process) {
      const servers = app.options.mcpServers as Record<string, McpSdkServerConfigWithInstance>;
      const { instance } = servers.oryxa ?? assert.fail("no server of the hub's");
      const [theirs, ours] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "claude-code", version: "1" });
      const end = { told: 0, has: [] as string[], read: async () => {} };
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        end.told++;
        end.read = async () => {
          end.has = (await client.listTools()).tools.map(({ name }) => name);
          for (let n = 0; n < 5; n++) await tick();
        };
      });
      await Promise.all([instance.connect(ours), client.connect(theirs)]);
      return end;
    }
    const other = { ...tool, name: "connect_app" };

    test("new ones are read before the message about them, and the same ones not again", async () => {
      let tools = [tool, other];
      const { send, ends } = await open(undefined, undefined, () => tools);
      const app = await send("one");
      const end = await reading(app);
      tools = [{ ...other }, { ...tool }];
      await send("two");
      assert.deepEqual([end.told, app.heard], [0, ["one", "two"]]);
      // Connecting an app can change what a tool says of itself, and not its name.
      for (const [n, change] of [
        [...tools, { ...tool, name: "eve__search" }],
        [{ ...tool, description: "Uses Gmail." }],
      ].entries()) {
        tools = change;
        app.heard.length = 0;
        app.asked.length = 0;
        await send("Gmail is connected.");
        await send("Send it.");
        await tick();
        assert.deepEqual([end.told, app.heard], [n + 1, []], "waits for Claude Code to read them");
        await end.read();
        assert.deepEqual(
          end.has,
          tools.map(({ name }) => name),
        );
        assert.deepEqual(app.asked, [0], "and to go by them");
        assert.deepEqual(app.heard, ["Gmail is connected.", "Send it."]);
      }
      await send("Thanks");
      assert.deepEqual([end.told, app.heard.at(-1), ends()], [2, "Thanks", []]);
    });

    test("one that never reads them gets the message all the same, and is told again", async (t) => {
      let tools = [tool];
      const { send } = await open(undefined, undefined, () => tools);
      const app = await send("one");
      const end = await reading(app);
      t.mock.timers.enable({ apis: ["setTimeout"] });
      tools = [tool, other];
      await send("two");
      t.mock.timers.tick(1_999);
      await tick();
      assert.deepEqual(app.heard, ["one"]);
      t.mock.timers.tick(1);
      await tick();
      assert.deepEqual(app.heard, ["one", "two"]);
      await send("three");
      assert.equal(end.told, 2);
    });

    test("stopped or closed while it reads them, the message never goes", async () => {
      let tools = [tool];
      const { session, send, ends } = await open(undefined, undefined, () => tools);
      const app = await send("one");
      await app.says(ended());
      const end = await reading(app);
      tools = [tool, other];
      await send("two");
      session.stop();
      assert.deepEqual([ends(), app.interrupts], [["done", "stopped"], 0]);
      await end.read();
      assert.deepEqual(app.heard, ["one"]);
      await send("three");
      assert.deepEqual([end.told, app.heard], [1, ["one", "three"]]);
      // Beside a reply that is under way, stopping cuts that one short too.
      tools = [tool];
      await send("four");
      session.stop();
      assert.equal(app.interrupts, 1);
      await app.says(ended({ terminal_reason: "aborted_streaming" }));
      await end.read();
      tools = [];
      await send("five");
      session.close();
      await end.read();
      assert.deepEqual(app.heard, ["one", "three"]);
    });
  });

  test("gives Claude the person's answers, and its own judgement when they'd rather not say", async () => {
    const questions = [{ question: "Which?", multiSelect: false, options: [] }];
    let answers: Answers | undefined = { "Which?": "This one" };
    const { send } = await open(undefined, async () => answers);
    const { canUseTool } = (await send("go")).options;
    const given = await canUseTool?.("AskUserQuestion", { questions }, about);
    assert.deepEqual(given, { behavior: "allow", updatedInput: { questions, answers } });
    answers = undefined;
    const none = await canUseTool?.("AskUserQuestion", { questions }, about);
    assert.equal(none?.behavior, "deny");
  });

  test("takes on new instructions with the next message, in the same conversation", async () => {
    const { started, send } = await open();
    const atlas = { ...asks, about: "Be Atlas." };
    const app = await send("one", atlas);
    assert.match(JSON.stringify(app.options.systemPrompt), /Be Atlas\./);
    await send("two", atlas);
    const nova = { ...atlas, about: "Be Nova." };
    await send("three", nova);
    await send("four", nova);
    // Told once, and nothing it left running is lost.
    assert.equal(started.length, 1);
    assert.equal(app.closed, false);
    assert.deepEqual([app.heard[0], app.heard[1], app.heard[3]], ["one", "two", "four"]);
    assert.match(app.heard[2] ?? "", /replaces[\s\S]*Be Nova\.[\s\S]*three$/);
  });

  test("remembers a used-up plan until it comes back, or an answer shows it has", async () => {
    const { driver, send } = await open();
    const app = await send("go");
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const usedUp = [
      message({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt } }),
      ...failed("rate_limit"),
    ];
    await app.says(...usedUp);
    const until = new Date(resetsAt * 1000).toISOString();
    assert.deepEqual(await driver.check(), { status: "limit", until });
    await app.says(ended());
    assert.deepEqual(await driver.check(), { status: "ready" });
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
