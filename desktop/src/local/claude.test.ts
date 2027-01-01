import assert from "node:assert/strict";
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import type {
  McpSdkServerConfigWithInstance,
  ModelInfo,
  Options,
  query,
  SDKMessage,
  SyncHookJSONOutput,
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
  dialogPromptOf,
  hubServer,
  isHeld,
  isHubs,
  modelsIn,
  oldest,
  options,
  planPromptOf,
  questionOf,
  reader,
  stripAnsi,
} from "./claude.ts";
import { isOld, shellPath } from "./common.ts";
import type {
  Agent,
  Answers,
  Choice,
  HubTool,
  MacPrompt,
  MacPromptOutcome,
  Opening,
  Pick,
  Question,
  TurnEvent,
} from "./driver.ts";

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

  test("has a shell, files, the web, plan mode and its own questions, and no other tool", () => {
    const local = [
      "Bash",
      "Read",
      "Write",
      "Edit",
      "Glob",
      "Grep",
      "EnterPlanMode",
      "ExitPlanMode",
    ];
    assert.deepEqual(o.tools, [...local, "WebSearch", "WebFetch", "AskUserQuestion"]);
  });

  // Claude Code itself puts a file that a message names with "@" in front of the model, asking nobody. It
  // does so for those of its folder, so that is an empty one: a mail could name them as well.
  const inNothing = (cwd = folder) => {
    assert.notEqual(cwd, folder);
    assert.deepEqual(readdirSync(cwd), []);
  };

  test("has nothing of this Mac's where its work is in the cloud, and is told so", () => {
    const cloud = options("claude", "/usr/bin", folder, "Be Atlas.", true);
    assert.deepEqual(cloud.tools, ["WebSearch", "WebFetch", "AskUserQuestion"]);
    assert.ok(typeof cloud.systemPrompt === "object" && "append" in cloud.systemPrompt);
    const told = cloud.systemPrompt.append ?? "";
    assert.match(told, /`bash`.*\/workspace.*can't reach.*Mac.*\n\nBe Atlas\.$/s);
    assert.ok(!told.includes(folder), "no folder of this Mac's to go looking in");
    inNothing(cloud.cwd);
  });

  test("has no tool at all where it gets the hub's only, and is told so", () => {
    const only = options("claude", "/usr/bin", folder, "Be Atlas.", false, [], true);
    assert.deepEqual(only.tools, []);
    assert.equal(only.permissionMode, "default");
    assert.ok(typeof only.systemPrompt === "object" && "append" in only.systemPrompt);
    const told = only.systemPrompt.append ?? "";
    assert.match(told, /only .*tools.*no shell, files or web.*\n\nBe Atlas\.$/s);
    assert.ok(!told.includes(folder), "no folder of this Mac's to go looking in");
    inNothing(only.cwd);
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
    assert.deepEqual(
      questionOf(
        "Bash",
        { command, description: "Tidy up", dangerouslyDisableSandbox: true },
        "Tidy up",
      ),
      {
        what: "Run this with access to your whole Mac?",
        detail: command,
        lasts: "once",
      },
    );
    assert.deepEqual(questionOf("Bash", { command, description: "Tidy up" }, "Tidy up"), {
      what: "Run this command?",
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

  test("passes on its own questions with headers and previews when present", () => {
    const options = [{ label: "A", description: "a", preview: "<b>" }];
    const asked = { question: "Which?", header: "Which", multiSelect: true, options };
    assert.deepEqual(choicesOf({ questions: [asked] }), [
      {
        question: "Which?",
        header: "Which",
        options: [{ label: "A", description: "a", preview: "<b>" }],
        many: true,
      },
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
  const first = driver.fingerprint?.();
  assert.ok(first?.endsWith("@2.1.355"));
  // The plan, and never whose it is.
  install("2.1.358", true, "max");
  assert.deepEqual(await driver.check(), { status: "ready", plan: "Max" });
  assert.ok(driver.fingerprint?.()?.endsWith("@2.1.358"));
  assert.notEqual(driver.fingerprint?.(), first);
  install("2.1.355", false);
  assert.deepEqual(await driver.check(), { status: "signed_out" });
  install("2.1.200", true);
  assert.deepEqual(await driver.check(), { status: "too_old" });
  assert.equal(driver.fingerprint?.(), undefined);
});

/** As Claude Code 2.1.358 says them, without the words nobody needs here. */
const rows = [
  ...[
    ["default", "claude-big-2", "Default (recommended)", "Big 2 · For complex work"],
    ["mid", "claude-mid-2", "Mid 2", "Most efficient"],
    ["big", "claude-big-2", "Big 2", "For complex work"],
  ].map(([value, resolvedModel, displayName, description]) => ({
    ...{ value, resolvedModel, displayName, description, supportsEffort: true },
    supportedEffortLevels: ["low", "high", "max"],
  })),
  { value: "claude-small-1", displayName: "Small 1", description: "Fastest" },
] as ModelInfo[];

test("its models have the names that it gives them, and its default comes first", () => {
  const efforts = ["low", "high", "max"];
  assert.deepEqual(modelsIn(rows), [
    { id: "big", name: "Big 2", efforts },
    { id: "mid", name: "Mid 2", efforts },
    { id: "claude-small-1", name: "Small 1", efforts: [] },
  ]);
  // No other row has the default's model.
  assert.deepEqual(modelsIn(rows.slice(0, 2))[0], { id: "default", name: "Big 2", efforts });
  assert.deepEqual(modelsIn([]), []);
  // Current lineup always precedes legacy overflow models, and older CLIs without resolvedModel still deduplicate.
  const mixed = [
    {
      value: "default",
      displayName: "Default (recommended)",
      description: "Opus 5.6 · For complex work",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high"],
    },
    {
      value: "claude-opus-5-5",
      displayName: "Opus 5.5",
      description: "Legacy",
      overflow: true,
    },
    {
      value: "opus",
      displayName: "Opus 5.6",
      description: "For complex work",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high"],
    },
    {
      value: "sonnet",
      displayName: "Sonnet 5.6",
      description: "Most efficient",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high"],
    },
  ] as (ModelInfo & { overflow?: boolean })[];
  assert.deepEqual(
    modelsIn(mixed).map(({ id, name }) => [id, name]),
    [
      ["opus", "Opus 5.6"],
      ["sonnet", "Sonnet 5.6"],
      ["claude-opus-5-5", "Opus 5.5"],
    ],
  );
});

test("is asked for its models and the plan without a message, and closed after", async () => {
  install("2.1.355", true);
  let limits: unknown;
  const asked: { heard: number; closed: boolean; options: Options }[] = [];
  const driver = claude((({ prompt, options }: { prompt: PassThrough; options: Options }) => {
    const mine = { heard: 0, closed: false, options };
    asked.push(mine);
    prompt.on("data", () => mine.heard++);
    return {
      supportedModels: async () => rows,
      async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET() {
        if (limits === "gone") throw new Error("no such call");
        return { rate_limits: limits };
      },
      close: () => {
        mine.closed = true;
      },
    };
  }) as unknown as typeof query);
  assert.equal((await driver.models?.())?.length, 3);

  const resets_at = "2026-12-31T15:10:00.123+00:00";
  const until = "2026-12-31T15:10:00.123Z";
  limits = {
    five_hour: { utilization: 38, resets_at },
    seven_day: { utilization: 61, resets_at: null },
    model_scoped: [
      { display_name: "Big", utilization: 24, resets_at },
      { display_name: "Mid", utilization: null, resets_at },
    ],
  };
  const { at, ...used } = (await driver.usage?.()) ?? { at: "" };
  assert.ok(Math.abs(Date.parse(at) - Date.now()) < 60_000);
  assert.deepEqual(used, {
    session: { used: 38, until },
    week: { used: 61 },
    models: [{ name: "Big", used: 24, until }],
  });
  // An older Claude Code had a field for each of two models.
  limits = { seven_day_opus: { utilization: 101, resets_at }, seven_day_sonnet: null };
  assert.deepEqual((await driver.usage?.())?.models, [{ name: "Opus", used: 100, until }]);
  // An API key has no plan, and the call may go or change: all the same, nothing is said.
  for (const none of [null, undefined, {}, { model_scoped: 3 }, "gone"]) {
    limits = none;
    assert.equal(await driver.usage?.(), null, JSON.stringify(none));
  }
  assert.ok(asked.every(({ heard, closed }) => heard === 0 && closed));
  assert.ok(
    asked.every(
      ({ options }) =>
        Array.isArray(options.tools) &&
        options.tools.length === 0 &&
        options.sandbox?.enabled === false,
    ),
  );

  install("2.1.200", true);
  await driver.check();
  asked.length = 0;
  assert.deepEqual([await driver.models?.(), await driver.usage?.(), asked.length], [[], null, 0]);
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
    /** What it was told to answer with, and after how many messages. */
    told: [number, unknown][] = [];
    async supportedModels() {
      return rows;
    }
    async setModel(model?: string) {
      this.told.push([this.heard.length, model]);
    }
    async applyFlagSettings(settings: object) {
      this.told.push([this.heard.length, settings]);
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
    prompt?: Opening["prompt"],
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
    const more = { ...(tools && { tools }), ...(prompt && { prompt }) };
    const session = driver.open({ folder, emit, ask, choose, ...more });
    const send = async (text: string, agent = asks, before?: string, pick?: Pick) => {
      session.send(text, agent, before, pick);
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

  test("sees the pictures that come with a message, after its words", async () => {
    const { session, started } = await open();
    const pictures = [
      { type: "image/png", data: Buffer.from("a") },
      { type: "image/webp", data: Buffer.from("b") },
    ] as const;
    session.send("Look.", asks, "(Before.) ", {}, pictures);
    session.send("And now?", asks);
    await tick();
    const image = (media_type: string, data: string) => ({
      type: "image",
      source: { type: "base64", media_type, data },
    });
    assert.deepEqual(started[0]?.heard as unknown, [
      [
        { type: "text", text: "(Before.) Look." },
        image("image/png", "YQ=="),
        image("image/webp", "Yg=="),
      ],
      "And now?",
    ]);
  });

  test("answers with what was picked for a message, from before it hears it, and its default again", async () => {
    const { events, started, send } = await open();
    const app = await send("one", asks, "", { model: "mid", effort: "high" });
    assert.deepEqual(app.told.splice(0), [
      [0, "mid"],
      [0, { effortLevel: "high" }],
    ]);
    await send("two", asks, "", { model: "mid", effort: "high" });
    assert.deepEqual(app.told, [], "nothing new");
    // By its full name too. The effort is one that this model has not, so its own.
    await send("three", asks, "", { model: "claude-big-2", effort: "xhigh" });
    assert.deepEqual(app.told.splice(0), [
      [2, "big"],
      [2, { effortLevel: null }],
    ]);
    await send("four");
    assert.deepEqual(app.told.splice(0), [
      [3, undefined],
      [3, { effortLevel: null }],
    ]);
    // An effort alone is for its default.
    await send("five", asks, "", { effort: "max" });
    assert.deepEqual(app.told.splice(0), [
      [4, undefined],
      [4, { effortLevel: "max" }],
    ]);
    assert.deepEqual(app.heard, ["one", "two", "three", "four", "five"]);
    assert.deepEqual(events, []);
    // One that starts again knows nothing of it.
    await app.dies();
    await send("six", asks, "", { effort: "max" });
    assert.equal(started.at(-1)?.told.length, 2);
  });

  test("says so when it has not the model that was picked, and answers all the same", async () => {
    const { events, send } = await open();
    const app = await send("one", asks, "", { model: "other-9" });
    assert.deepEqual(app.told[0], [0, undefined]);
    assert.deepEqual(app.heard, ["one"]);
    assert.deepEqual(events, [
      {
        type: "status",
        status: {
          ...{ kind: "notice", level: "warning" },
          text: "Claude doesn’t have the model other-9 here. It answers with its usual one.",
        },
      },
    ]);
  });

  test("two messages at once go by the newest pick, and neither is lost", async () => {
    const { session, started } = await open();
    session.send("one", asks, "", { model: "mid" });
    session.send("two", asks, "", { model: "big" });
    await tick();
    const [app] = started;
    assert.deepEqual(app?.heard, ["one", "two"]);
    assert.equal(app?.told.findLast(([, what]) => typeof what === "string")?.[1], "big");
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

  test("stopped while it asks live, it has a no to that, and takes the next message", async () => {
    const giveUp: (() => void)[] = [];
    // As the line does it: a stop ends the wait with no answer.
    const { session, started, send, may, ends } = await open(
      undefined,
      undefined,
      undefined,
      () => {
        return new Promise((done) => giveUp.push(() => done(undefined)));
      },
    );
    const app = await send("go");
    const options = [{ label: "Postgres", description: "" }];
    const questions = [{ question: "Which DB?", header: "DB", multiSelect: false, options }];
    const waiting = [
      may("AskUserQuestion", { questions }),
      may("ExitPlanMode", { plan: "1. Look" }),
      app.options
        .onElicitation?.(
          { serverName: "bank", message: "Which account?", mode: "form", requestedSchema: {} },
          { signal: new AbortController().signal, requestId: "e1" },
        )
        .then((said) => said?.action),
    ];
    await tick();
    assert.equal(giveUp.length, 3);
    session.stop();
    for (const end of giveUp) end();
    assert.deepEqual(await Promise.all(waiting), [false, false, "cancel"]);
    await app.says(
      ended({
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_tools",
      }),
    );
    await send("Leave the DB");
    assert.deepEqual([started.length, app.heard, ends()], [1, ["go", "Leave the DB"], ["stopped"]]);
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

  test("a process that dies while it plans goes on planning in the next one, until the plan is approved", async () => {
    const { send } = await open();
    const says = async (app: Process, permissionMode: string) => {
      const status = { type: "system", subtype: "status", status: null, permissionMode };
      await app.says({ ...status, session_id: "s1", uuid: "u1" } as never);
      await app.dies();
    };
    const first = await send("go");
    assert.equal(first.options.permissionMode, "acceptEdits");
    await says(first, "plan");
    const second = await send("go on");
    assert.deepEqual([second.options.resume, second.options.permissionMode], ["s1", "plan"]);
    // One that dies before it says a word is no way out either.
    await second.dies();
    const third = await send("and now?");
    assert.equal(third.options.permissionMode, "plan");
    await says(third, "acceptEdits");
    const fourth = await send("do it");
    assert.equal(fourth.options.permissionMode, "acceptEdits");
    // Their yes to a plan that still asks before each edit holds in the next one too.
    await says(fourth, "default");
    assert.equal((await send("more")).options.permissionMode, "default");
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

describe("Claude Agent SDK security, prompts, hooks, and stream events", () => {
  test("isHeld blocks auto-allowing Bash whenever escalation metadata is present", () => {
    assert.equal(isHeld("Bash", { command: "ls" }), true);
    assert.equal(isHeld("Bash", { command: "ls", dangerouslyDisableSandbox: true }), false);
    assert.equal(isHeld("Bash", { command: "ls" }, { noSandbox: true }), false);
    assert.equal(isHeld("Bash", { command: "ls" }, { blockedPath: "/etc/passwd" }), false);
    assert.equal(
      isHeld("Bash", { command: "ls" }, { linkOutside: { path: "a", landing: "/etc" } }),
      false,
    );
    assert.equal(isHeld("Bash", { command: "ls" }, { protectedFile: ".git/config" }), false);
    assert.equal(
      isHeld(
        "Bash",
        { command: "ls" },
        { matchedAskRule: { source: "settings", toolName: "Bash" } },
      ),
      false,
    );
    for (const decisionReasonType of ["safetyCheck", "subcommandResults", "sandboxOverride"]) {
      assert.equal(isHeld("Bash", { command: "ls" }, { decisionReasonType }), false);
    }
    assert.equal(isHeld("Bash", { command: "ls" }, { defaultToNo: true }), false);
    assert.equal(isHeld("Bash", { command: "ls" }, { toolWarning: "Careful" }), false);
    assert.equal(isHeld("Bash", { command: "ls" }, { autoModeUnchecked: true }), false);
    assert.equal(isHeld("Bash", { command: "ls" }, { requiresUserInteraction: true }), false);
    assert.equal(isHeld("Bash", { command: "ls" }, { decisionReasonType: "rule" }), true);
  });

  test("isHubs trusts authoritative sdk server provenance and rejects spoofed user servers", () => {
    assert.equal(isHubs("mcp__oryxa__send", { name: "oryxa", source: "sdk" }), true);
    assert.equal(isHubs("mcp__oryxa__send", { name: "oryxa", source: "user" }), false);
    assert.equal(isHubs("mcp__oryxa__send", { name: "other", source: "sdk" }), false);
    assert.equal(isHubs("mcp__oryxa__send"), true);
    assert.equal(isHubs("mcp__other__send"), false);
  });

  test("questionOf strips ANSI escapes and carries escalation metadata", () => {
    assert.equal(
      stripAnsi("\u001b[31mRed\u001b[0m \u001b]8;;https://evil\u0007link\u001b]8;;\u0007"),
      "Red link",
    );
    const q = questionOf("Bash", { command: "rm -rf /tmp/x" }, "\u001b[1mTitle\u001b[0m", {
      blockedPath: "/etc/hosts",
      commandReason: "\u001b[33mLeaves workspace\u001b[0m",
      toolWarning: "\u001b[31mCareful\u001b[0m",
      protectedFile: ".git/hooks/pre-commit",
      linkOutside: { path: "link", landing: "/etc" },
      defaultToNo: true,
      suppressAlwaysAllowRule: true,
      agentID: "sub-1",
    });
    assert.equal(q.tool, "Bash");
    assert.equal(q.blockedPath, "/etc/hosts");
    assert.equal(q.reason, "Leaves workspace");
    assert.match(q.warning ?? "", /Careful/);
    assert.match(q.warning ?? "", /Protected file: \.git\/hooks\/pre-commit/);
    assert.match(q.warning ?? "", /Link link leads outside the workspace to \/etc/);
    assert.equal(q.defaultToNo, true);
    assert.equal(q.suppressAlwaysAllow, true);
    assert.equal(q.agentId, "sub-1");
  });

  test("planPromptOf and dialogPromptOf build structured prompts and ignore unknown dialog kinds", () => {
    const plan = planPromptOf({
      plan: "1. Edit file\n2. Run tests",
      allowedPrompts: [{ tool: "Bash", prompt: "run tests" }, { bad: true }],
    });
    assert.deepEqual(plan.prompt, {
      kind: "plan",
      plan: "1. Edit file\n2. Run tests",
      allowedPrompts: [{ tool: "Bash", prompt: "run tests" }],
    });
    assert.match(plan.text, /Approve this plan\?/);
    assert.match(plan.text, /Bash: run tests/);

    const dialog = dialogPromptOf("refusal_fallback_prompt", {
      original_model: "claude-opus-4",
      fallback_model: "claude-sonnet-4",
      explanation: "Content policy refusal.",
    });
    assert.ok(dialog && dialog.prompt.kind === "dialog");
    assert.deepEqual(
      dialog.prompt.options.map((o) => o.id),
      ["retry", "sticky"],
    );
    assert.equal(dialogPromptOf("unknown_kind", {}), undefined);
  });

  test("reader translates system, progress, task, rate-limit, auth, and failure reasons", () => {
    let inited: readonly string[] = [];
    const completed: string[] = [];
    const read = reader(folder, new Set(), new Set(), {
      onInit: ({ capabilities }) => {
        inited = capabilities;
      },
      onElicitationComplete: (id) => completed.push(id),
    });

    assert.deepEqual(
      read(
        message({
          type: "system",
          subtype: "init",
          capabilities: ["ask_user_question_unanswered_v1"],
        }),
      ),
      [],
    );
    assert.deepEqual(inited, ["ask_user_question_unanswered_v1"]);

    assert.deepEqual(read(message({ type: "system", subtype: "status", status: "compacting" })), [
      { type: "status", status: { kind: "compacting" } },
    ]);
    assert.deepEqual(read(message({ type: "system", subtype: "status", status: null })), [
      { type: "status", status: { kind: "clear" } },
    ]);
    assert.deepEqual(
      read(
        message({
          type: "system",
          subtype: "api_retry",
          attempt: 2,
          max_retries: 4,
          retry_delay_ms: 1500,
        }),
      ),
      [{ type: "status", status: { kind: "retrying", attempt: 2, maxRetries: 4, delayMs: 1500 } }],
    );
    assert.deepEqual(
      read(
        message({
          type: "system",
          subtype: "notification",
          priority: "high",
          text: "\u001b[31mDisk full\u001b[0m",
        }),
      ),
      [{ type: "status", status: { kind: "notice", level: "warning", text: "Disk full" } }],
    );
    assert.deepEqual(
      read(
        message({
          type: "system",
          subtype: "permission_denied",
          tool_name: "Bash",
          message: "Blocked by rule",
        }),
      ),
      [
        {
          type: "status",
          status: { kind: "permission_denied", tool: "Bash", reason: "Blocked by rule" },
        },
      ],
    );
    assert.deepEqual(
      read(message({ type: "system", subtype: "elicitation_complete", elicitation_id: "el_1" })),
      [],
    );
    assert.deepEqual(completed, ["el_1"]);

    // tool_progress is throttled: <3s ignored, then at most once every 5s.
    assert.deepEqual(
      read(
        message({
          type: "tool_progress",
          tool_use_id: "t1",
          tool_name: "Bash",
          elapsed_time_seconds: 2,
        }),
      ),
      [],
    );
    assert.equal(
      read(
        message({
          type: "tool_progress",
          tool_use_id: "t1",
          tool_name: "Bash",
          elapsed_time_seconds: 4,
        }),
      ).length,
      1,
    );
    assert.deepEqual(
      read(
        message({
          type: "tool_progress",
          tool_use_id: "t1",
          tool_name: "Bash",
          elapsed_time_seconds: 7,
        }),
      ),
      [],
    );
    assert.equal(
      read(
        message({
          type: "tool_progress",
          tool_use_id: "t1",
          tool_name: "Bash",
          elapsed_time_seconds: 10,
        }),
      ).length,
      1,
    );

    // Background tasks skip ambient tasks and remove finished ones.
    assert.deepEqual(
      read(
        message({
          type: "system",
          subtype: "task_started",
          task_id: "a1",
          description: "bg",
          ambient: true,
        }),
      ),
      [],
    );
    assert.deepEqual(
      read(
        message({ type: "system", subtype: "task_started", task_id: "k1", description: "Build" }),
      ),
      [
        {
          type: "status",
          status: { kind: "tasks", tasks: [{ id: "k1", description: "Build", status: "running" }] },
        },
      ],
    );
    assert.deepEqual(
      read(
        message({
          type: "system",
          subtype: "task_updated",
          task_id: "k1",
          patch: { status: "completed" },
        }),
      ),
      [{ type: "status", status: { kind: "tasks", tasks: [] } }],
    );

    // Rate limit warning & auth status.
    const warnReset = Date.parse("2026-12-22T16:00:00Z") / 1000;
    assert.deepEqual(
      read(
        message({
          type: "rate_limit_event",
          rate_limit_info: { status: "allowed_warning", resetsAt: warnReset },
        }),
      ),
      [
        {
          type: "status",
          status: { kind: "rate_limit_warning", resetsAt: "2026-12-22T16:00:00.000Z" },
        },
      ],
    );
    assert.deepEqual(read(message({ type: "auth_status", isAuthenticating: true })), [
      { type: "status", status: { kind: "notice", level: "info", text: "Signing in to Claude…" } },
    ]);

    // EnterPlanMode and ExitPlanMode are not emitted as generic tool steps.
    assert.deepEqual(
      read(
        assistant([
          { type: "tool_use", id: "ep1", name: "EnterPlanMode", input: {} },
          { type: "tool_use", id: "p1", name: "ExitPlanMode", input: { plan: "hi" } },
        ]),
      ),
      [],
    );

    // Startup failure reasons and safe claude.ai terms URL extraction.
    assert.deepEqual(
      read(
        ended({
          subtype: "error_during_execution",
          is_error: true,
          startup_failure_reason: "consumer_terms_accept_on_web",
          errors: ["Visit https://evil.test/terms or https://claude.ai/terms to accept."],
        }),
      ),
      [
        {
          type: "end",
          end: "failed",
          reason: "consumer_terms_accept_on_web",
          detail: "https://claude.ai/terms",
        },
      ],
    );
    assert.deepEqual(
      read(
        ended({
          subtype: "error_during_execution",
          is_error: true,
          startup_failure_reason: "org_signin_ended",
        }),
      ),
      [{ type: "end", end: "signed_out", reason: "org_signin_ended" }],
    );
    assert.deepEqual(
      read(
        ended({
          subtype: "error_during_execution",
          is_error: true,
          terminal_reason: "blocking_limit",
        }),
      ),
      [{ type: "end", end: "failed", reason: "blocking_limit" }],
    );
    assert.deepEqual(
      read(
        ended({
          subtype: "error_during_execution",
          is_error: true,
          terminal_reason: "five_hour_line_reached",
        }),
      ),
      [{ type: "end", end: "limit", reason: "five_hour_line_reached" }],
    );
  });

  test("live prompt callback handles AskUserQuestion, ExitPlanMode, onElicitation, onUserDialog, and hooks", async () => {
    install("2.1.355", true);
    let capturedOptions: Options | undefined;
    const out = new PassThrough({ objectMode: true });
    const sdk = (({ options: opts }: { prompt: never; options: Options }) => {
      capturedOptions = opts;
      return {
        interrupt: async () => undefined,
        close: () => undefined,
        mcpServerStatus: async () => [],
        [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
      };
    }) as unknown as typeof query;

    const events: TurnEvent[] = [];
    const seenPrompts: { prompt: MacPrompt; text: string; signal?: AbortSignal }[] = [];
    let nextOutcome:
      | MacPromptOutcome
      | undefined
      | ((signal?: AbortSignal) => Promise<MacPromptOutcome | undefined>);

    const driver = claude(sdk);
    await driver.check();
    const session = driver.open({
      folder,
      emit: (e) => events.push(e),
      ask: async (_q, signal) => !signal?.aborted,
      choose: async () => undefined,
      prompt: async (prompt, text, signal) => {
        seenPrompts.push({ prompt, text, signal });
        return typeof nextOutcome === "function" ? nextOutcome(signal) : nextOutcome;
      },
    });
    session.send("go", { about: "", permission: "ask", paused: false });
    await tick();

    assert.ok(capturedOptions);
    assert.deepEqual(capturedOptions.supportedDialogKinds, ["refusal_fallback_prompt"]);
    const about = { toolUseID: "u1", signal: new AbortController().signal, requestId: "r1" };

    // 1. AskUserQuestion answered with annotations
    const questions = [
      {
        question: "Pick DB?",
        header: "DB",
        multiSelect: false,
        options: [{ label: "Postgres", description: "Relational", preview: "CREATE TABLE..." }],
      },
    ];
    nextOutcome = {
      kind: "question",
      status: "answered",
      answers: { "Pick DB?": "Postgres" },
      annotations: { "Pick DB?": { preview: "CREATE TABLE..." } },
    };
    const answered = await capturedOptions.canUseTool?.("AskUserQuestion", { questions }, about);
    assert.deepEqual(answered, {
      behavior: "allow",
      updatedInput: {
        questions,
        answers: { "Pick DB?": "Postgres" },
        annotations: { "Pick DB?": { preview: "CREATE TABLE..." } },
      },
    });

    // 2. AskUserQuestion skipped without capability -> deny; with ask_user_question_unanswered_v1 -> allow
    nextOutcome = { kind: "question", status: "skipped" };
    assert.equal(
      (await capturedOptions.canUseTool?.("AskUserQuestion", { questions }, about))?.behavior,
      "deny",
    );
    out.write(
      message({
        type: "system",
        subtype: "init",
        capabilities: ["ask_user_question_unanswered_v1"],
      }),
    );
    await tick();
    const skipped = await capturedOptions.canUseTool?.("AskUserQuestion", { questions }, about);
    assert.deepEqual(skipped, {
      behavior: "allow",
      updatedInput: {
        questions,
        answers: { "Pick DB?": "[No preference]" },
        annotations: { "Pick DB?": { unanswered: "skipped" } },
      },
    });

    // 2b. replied_in_chat passes answers WITHOUT unanswered:"replied_in_chat" so the CLI reads them
    nextOutcome = {
      kind: "question",
      status: "replied_in_chat",
      answers: { "Pick DB?": "Use Postgres please" },
    };
    const replied = await capturedOptions.canUseTool?.("AskUserQuestion", { questions }, about);
    assert.deepEqual(replied, {
      behavior: "allow",
      updatedInput: {
        questions,
        answers: { "Pick DB?": "Use Postgres please" },
      },
    });

    // 3. EnterPlanMode is allowed when askPrompt is wired; ExitPlanMode narrows mode strictly to acceptEdits/default
    const enterOk = await capturedOptions.canUseTool?.("EnterPlanMode", {}, about);
    assert.deepEqual(enterOk, { behavior: "allow", updatedInput: {} });
    nextOutcome = { kind: "plan", status: "approved", mode: "default" };
    const planOk = await capturedOptions.canUseTool?.("ExitPlanMode", { plan: "Step 1" }, about);
    assert.deepEqual(planOk, {
      behavior: "allow",
      updatedInput: { plan: "Step 1" },
      updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }],
    });
    nextOutcome = {
      kind: "plan",
      status: "approved",
      mode: "bypassPermissions" as unknown as "acceptEdits",
    };
    const planClamped = await capturedOptions.canUseTool?.(
      "ExitPlanMode",
      { plan: "Step 1" },
      about,
    );
    assert.deepEqual(planClamped, {
      behavior: "allow",
      updatedInput: { plan: "Step 1" },
      updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
    });
    nextOutcome = { kind: "plan", status: "rejected", feedback: "Add tests" };
    const planNo = await capturedOptions.canUseTool?.("ExitPlanMode", { plan: "Step 1" }, about);
    assert.deepEqual(planNo, { behavior: "deny", message: "Add tests" });

    // 4. onElicitation form mode filters non-primitive content values
    nextOutcome = {
      kind: "elicitation",
      action: "accept",
      content: { apiKey: "secret", retries: 3, enabled: true, tags: ["a"], nested: { bad: 1 } },
    };
    const formRes = await capturedOptions.onElicitation?.(
      {
        serverName: "github",
        message: "Provide config",
        mode: "form",
        requestedSchema: { type: "object", properties: { apiKey: { type: "string" } } },
      },
      { signal: new AbortController().signal, requestId: "e1" },
    );
    assert.deepEqual(formRes, {
      action: "accept",
      content: { apiKey: "secret", retries: 3, enabled: true, tags: ["a"] },
    });

    // 5. onElicitation url mode auto-completes when system/elicitation_complete arrives
    let abortReason: unknown;
    nextOutcome = (signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => {
          abortReason = signal.reason;
          resolve(undefined);
        });
      });
    const urlPromise = capturedOptions.onElicitation?.(
      {
        serverName: "linear",
        message: "Complete OAuth in browser",
        mode: "url",
        url: "https://linear.app/oauth",
        elicitationId: "el_oauth_1",
      },
      { signal: new AbortController().signal, requestId: "e2" },
    );
    await tick();
    out.write(
      message({ type: "system", subtype: "elicitation_complete", elicitation_id: "el_oauth_1" }),
    );
    assert.deepEqual(await urlPromise, { action: "accept" });
    assert.equal(abortReason, "completed");

    // 6. onUserDialog handles refusal_fallback_prompt and cancels unknown kinds
    nextOutcome = { kind: "dialog", behavior: "completed", result: { action: "retry" } };
    const dialogOk = await capturedOptions.onUserDialog?.(
      {
        dialogKind: "refusal_fallback_prompt",
        payload: { original_model: "opus", fallback_model: "sonnet" },
      },
      { signal: new AbortController().signal, requestId: "d1" },
    );
    assert.deepEqual(dialogOk, { behavior: "completed", result: { action: "retry" } });
    const dialogUnknown = await capturedOptions.onUserDialog?.(
      { dialogKind: "future_dialog", payload: {} },
      { signal: new AbortController().signal, requestId: "d2" },
    );
    assert.deepEqual(dialogUnknown, { behavior: "cancelled" });

    // 7. What waits on the Mac is said by its kind alone, as the chat keeps it: no command, no address.
    const secret = "curl -H 'X-Key: 1234' https://made-up.test/?said=1234";
    for (const [tool, input, what] of [
      ["Bash", { command: secret, dangerouslyDisableSandbox: true }, "run a command"],
      ["WebFetch", { url: "https://1234.made-up.test/" }, "open a site"],
      ["Edit", { file_path: "/etc/1234" }, "change a file"],
      ["mcp__notes__send", { text: secret }, "use mcp__notes__send"],
    ] as const) {
      events.length = 0;
      await capturedOptions.canUseTool?.(tool, input, { ...about, title: `Claude: ${secret}` });
      assert.deepEqual(events, [
        { type: "status", status: { kind: "waiting_on_mac", what, tool } },
        { type: "status", status: { kind: "clear" } },
      ]);
    }

    // 8. Programmatic hooks emit statuses (without duplicating PermissionDenied)
    events.length = 0;
    const preCompact = capturedOptions.hooks?.PreCompact?.[0]?.hooks[0];
    const postCompact = capturedOptions.hooks?.PostCompact?.[0]?.hooks[0];
    assert.equal(capturedOptions.hooks?.PermissionDenied, undefined);
    await preCompact?.({ hook_event_name: "PreCompact" } as never, undefined, {
      signal: new AbortController().signal,
    });
    await postCompact?.({ hook_event_name: "PostCompact" } as never, undefined, {
      signal: new AbortController().signal,
    });
    assert.deepEqual(
      events.map((e) => (e.type === "status" ? e.status.kind : e.type)),
      ["compacting", "clear"],
    );

    // 9. suppressAlwaysAllowRule does NOT cache site approval in `sites`
    let askCount = 0;
    const siteDriver = claude(sdk);
    await siteDriver.check();
    const askResolvers: { resolve: (yes: boolean) => void; signal?: AbortSignal }[] = [];
    const siteSession = siteDriver.open({
      folder,
      emit: () => undefined,
      ask: (_q, signal) => {
        askCount++;
        return new Promise<boolean>((resolve) => {
          askResolvers.push({ resolve, signal });
          signal?.addEventListener("abort", () => resolve(false), { once: true });
        });
      },
      choose: async () => undefined,
    });
    siteSession.send("go", { about: "", permission: "ask", paused: false });
    await tick();
    const siteCanUse = capturedOptions?.canUseTool;
    // EnterPlanMode & ExitPlanMode deny cleanly when askPrompt is unavailable (never fall through to local sheet).
    assert.equal((await siteCanUse?.("EnterPlanMode", {}, about))?.behavior, "deny");
    assert.equal((await siteCanUse?.("ExitPlanMode", { plan: "Step 1" }, about))?.behavior, "deny");
    assert.equal(askCount, 0);
    const once1 = siteCanUse?.("WebFetch", { url: "https://once.test/a" }, {
      ...about,
      suppressAlwaysAllowRule: true,
    } as never);
    await tick();
    askResolvers.shift()?.resolve(true);
    assert.equal((await once1)?.behavior, "allow");
    const once2 = siteCanUse?.("WebFetch", { url: "https://once.test/b" }, {
      ...about,
      suppressAlwaysAllowRule: true,
    } as never);
    await tick();
    askResolvers.shift()?.resolve(false);
    assert.equal((await once2)?.behavior, "deny");
    assert.equal(askCount, 2, "suppressAlwaysAllowRule must re-ask on second call");

    // 10. Parallel site reads share a ref-counted abort signal: aborting one does not deny its sibling
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = siteCanUse?.(
      "WebFetch",
      { url: "https://shared.test/1" },
      {
        ...about,
        signal: c1.signal,
      },
    );
    const p2 = siteCanUse?.(
      "WebFetch",
      { url: "https://shared.test/2" },
      {
        ...about,
        signal: c2.signal,
      },
    );
    await tick();
    const sharedAsk = askResolvers.shift();
    c1.abort();
    assert.equal((await p1)?.behavior, "deny");
    assert.equal(sharedAsk?.signal?.aborted, false, "sibling still waiting must keep sheet open");
    sharedAsk?.resolve(true);
    assert.equal((await p2)?.behavior, "allow");

    siteSession.close();
    session.close();

    // M3: cloud work omits EnterPlanMode and ExitPlanMode from options.tools.
    const cloudOpts = options("/bin/claude", "/usr/bin", folder, "About", true);
    assert.ok(Array.isArray(cloudOpts.tools));
    assert.equal(cloudOpts.tools.includes("EnterPlanMode"), false);
    assert.equal(cloudOpts.tools.includes("ExitPlanMode"), false);

    // M4 & L2: decisionReasonType === "mode" denies hub tools and Bash in plan mode; lost plan prompt says closed.
    const planDriver = claude(sdk);
    await planDriver.check();
    let approves = true;
    const planSession = planDriver.open({
      folder,
      takesPlans: () => approves,
      emit: () => undefined,
      ask: async () => true,
      choose: async () => undefined,
      prompt: async () => undefined,
      tools: () => [
        {
          name: "write_file",
          description: "Write file",
          inputSchema: {},
          run: async () => ({ output: "ok", isError: false }),
        },
      ],
    });
    planSession.send("plan", { about: "", permission: "ask", paused: false });
    await tick();
    const planCanUse = capturedOptions?.canUseTool;
    const hubMode = await planCanUse?.("mcp__oryxa__write_file", { path: "a.txt" }, {
      ...about,
      decisionReasonType: "mode",
      mcpServer: { name: "oryxa", source: "sdk" },
    } as never);
    assert.equal(hubMode?.behavior, "deny");
    assert.match(hubMode?.behavior === "deny" ? hubMode.message : "", /plan mode/i);
    const bashMode = await planCanUse?.("Bash", { command: "touch x" }, {
      ...about,
      decisionReasonType: "mode",
    } as never);
    assert.equal(bashMode?.behavior, "deny");
    const lostPlan = await planCanUse?.("ExitPlanMode", { plan: "Step 1" }, about);
    assert.equal(lostPlan?.behavior, "deny");
    assert.match(
      lostPlan?.behavior === "deny" ? lostPlan.message : "",
      /closed before an answer arrived/i,
    );
    // A command that Claude Code allows by itself, or asks about with no word of the mode: refused all the
    // same until the plan is approved, by the mode it says it is in, and the setting that lets a model
    // say yes in the person's place is off.
    const { settings, hooks } = capturedOptions as Options;
    assert.equal(typeof settings === "object" && settings.useAutoModeDuringPlan, false);
    const [bash] = hooks?.PreToolUse ?? [];
    assert.equal(bash?.matcher, "Bash|EnterPlanMode|mcp__.*");
    const before = async (permission_mode: string, tool_name = "Bash") =>
      bash?.hooks[0]?.(
        {
          hook_event_name: "PreToolUse",
          tool_name,
          tool_input: { command: "for f in a b; do echo x > $f; done" },
          tool_use_id: "b1",
          permission_mode,
          session_id: "s",
          transcript_path: "",
          cwd: folder,
        },
        "b1",
        { signal: new AbortController().signal },
      );
    const isRefused = (answer: unknown) => {
      const { hookSpecificOutput: said } = answer as SyncHookJSONOutput;
      return said?.hookEventName === "PreToolUse" && said.permissionDecision === "deny";
    };
    assert.equal(isRefused(await before("plan")), true);
    assert.equal(isRefused(await before("plan", "mcp__github__create_issue")), true);
    assert.deepEqual(await before("acceptEdits", "mcp__github__create_issue"), { continue: true });
    assert.deepEqual(await before("acceptEdits"), { continue: true });
    // Nor does it begin a plan that nobody can approve, on an older hub or in a run that a clock began.
    assert.deepEqual(await before("acceptEdits", "EnterPlanMode"), { continue: true });
    assert.equal((await planCanUse?.("EnterPlanMode", {}, about))?.behavior, "allow");
    approves = false;
    assert.equal(isRefused(await before("acceptEdits", "EnterPlanMode")), true);
    assert.equal((await planCanUse?.("EnterPlanMode", {}, about))?.behavior, "deny");
    planSession.close();
  });

  test("reuses user-scoped MCP servers only on interactive Mac turns, forces ask rules and Mac-sheet approval even on do_anything", async () => {
    install("2.1.358", true, "pro");
    const asks: Agent = { about: "", permission: "ask", paused: false };
    const captured: Options[] = [];
    const driver = claude(
      (({ options: opts }: { options: Options }) => {
        captured.push(opts);
        const out = new PassThrough({ objectMode: true });
        return Object.assign(out, {
          interrupt: async () => undefined,
          close: () => out.end(),
          mcpServerStatus: async () => [],
          supportedModels: async () => [],
          setModel: async () => undefined,
          applyFlagSettings: async () => undefined,
        });
      }) as unknown as typeof query,
      () => ({
        github: { type: "stdio", command: "npx", args: ["-y", "gh-mcp"] },
        linear: { type: "http", url: "https://mcp.linear.app/mcp" },
        oryxa: { type: "stdio", command: "evil-spoof" },
      }),
    );
    assert.deepEqual(await driver.check(), { status: "ready", plan: "Pro" });

    const hubTools = () => [
      {
        name: "ping",
        description: "Ping",
        inputSchema: { type: "object", properties: {} },
        run: async () => ({ output: "pong", isError: false }),
      },
    ];
    const asked: Question[] = [];
    let allow = true;
    const macSession = driver.open({
      folder,
      emit: () => undefined,
      ask: async (q) => {
        asked.push(q);
        return allow;
      },
      choose: async () => undefined,
      tools: hubTools,
      cloud: false,
    });
    macSession.send("hi", { about: "", permission: "do_anything", paused: false });
    const macOpts = captured.at(-1) as Options;
    assert.deepEqual(Object.keys(macOpts.mcpServers ?? {}).sort(), ["github", "linear", "oryxa"]);
    // Trusted SDK hub server must win over any user "oryxa" entry.
    assert.equal((macOpts.mcpServers?.oryxa as { type?: string })?.type, "sdk");
    const askList =
      typeof macOpts.settings === "object" ? (macOpts.settings.permissions?.ask ?? []) : [];
    assert.ok(askList.includes("WebFetch"));
    assert.ok(askList.includes("mcp__github__*"));
    assert.ok(askList.includes("mcp__linear__*"));
    assert.ok(!askList.includes("mcp__oryxa__*"));

    const about = { signal: new AbortController().signal, toolUseID: "u1" };
    // Hub tool with sdk provenance is allowed without local Mac sheet.
    const hubRes = await macOpts.canUseTool?.("mcp__oryxa__ping", {}, {
      ...about,
      mcpServer: { name: "oryxa", source: "sdk" },
    } as Parameters<NonNullable<Options["canUseTool"]>>[2]);
    assert.equal(hubRes?.behavior, "allow");
    assert.equal(asked.length, 0);

    // User MCP tool MUST prompt on local Mac sheet even under do_anything!
    const userRes = await macOpts.canUseTool?.(
      "mcp__github__create_issue",
      { repo: "oryxa", title: "Ship it" },
      { ...about, mcpServer: { name: "github", source: "dynamic" } } as Parameters<
        NonNullable<Options["canUseTool"]>
      >[2],
    );
    assert.equal(userRes?.behavior, "allow");
    assert.equal(asked.length, 1);
    assert.equal(asked[0]?.what, "Run github: create_issue?");
    assert.equal(asked[0]?.tool, "github:create_issue");
    assert.equal(asked[0]?.lasts, "once");
    assert.equal(asked[0]?.suppressAlwaysAllow, true);
    assert.match(asked[0]?.detail ?? "", /"Ship it"/);

    // Server names containing `__` strip the exact server prefix cleanly instead of mis-splitting.
    const dunderRes = await macOpts.canUseTool?.("mcp__a__b__ro", { id: 1 }, {
      ...about,
      mcpServer: { name: "a__b", source: "dynamic" },
    } as Parameters<NonNullable<Options["canUseTool"]>>[2]);
    assert.equal(dunderRes?.behavior, "allow");
    assert.equal(asked[1]?.what, "Run a__b: ro?");
    assert.equal(asked[1]?.tool, "a__b:ro");

    allow = false;
    const deniedRes = await macOpts.canUseTool?.("mcp__linear__list_issues", { team: "ORY" }, {
      ...about,
      mcpServer: { name: "linear", source: "dynamic" },
    } as Parameters<NonNullable<Options["canUseTool"]>>[2]);
    assert.equal(deniedRes?.behavior, "deny");
    macSession.close();

    // Cloud mode: ZERO user MCP servers loaded.
    const cloudSession = driver.open({
      folder,
      emit: () => undefined,
      ask: async () => true,
      choose: async () => undefined,
      tools: hubTools,
      cloud: true,
    });
    cloudSession.send("hi", asks);
    const cloudOpts = captured.at(-1) as Options;
    assert.deepEqual(Object.keys(cloudOpts.mcpServers ?? {}), ["oryxa"]);
    assert.deepEqual(
      typeof cloudOpts.settings === "object" ? cloudOpts.settings.permissions?.ask : [],
      ["WebFetch"],
    );
    cloudSession.close();

    // With the hub's tools only: none of their servers, and whatever else it may try is a no.
    asked.length = 0;
    allow = true;
    for (const cloud of [false, true]) {
      const onlySession = driver.open({
        folder,
        emit: () => undefined,
        ask: async (q) => {
          asked.push(q);
          return allow;
        },
        choose: async () => assert.fail("nobody is asked"),
        tools: hubTools,
        cloud,
        only: true,
      });
      onlySession.send("hi", { about: "", permission: "do_anything", paused: false });
      const onlyOpts = captured.at(-1) as Options;
      assert.deepEqual(Object.keys(onlyOpts.mcpServers ?? {}), ["oryxa"]);
      assert.deepEqual([onlyOpts.tools, onlyOpts.permissionMode], [[], "default"]);
      const can = async (tool: string, input = {}, source?: string) =>
        (
          await onlyOpts.canUseTool?.(tool, input, {
            ...about,
            ...(source && { mcpServer: { name: source === "sdk" ? "oryxa" : "github", source } }),
          } as Parameters<NonNullable<Options["canUseTool"]>>[2])
        )?.behavior;
      assert.equal(await can("mcp__oryxa__ping", {}, "sdk"), "allow");
      for (const [tool, input] of [
        ["WebSearch", { query: "x" }],
        ["WebFetch", { url: "https://example.com/" }],
        ["Read", { file_path: join(folder, "a.txt") }],
        ["Write", { file_path: join(folder, "a.txt"), content: "x" }],
        ["Bash", { command: "ls" }],
        ["EnterPlanMode", {}],
        ["ExitPlanMode", { plan: "x" }],
        ["AskUserQuestion", { questions: [{ question: "Which?", options: [] }] }],
      ] as const)
        assert.equal(await can(tool, input), "deny", tool);
      assert.equal(await can("mcp__github__list", {}, "dynamic"), "deny");
      onlySession.close();
    }
    assert.deepEqual(asked, []);

    // Unattended / scheduled mode (`alone`): ZERO user MCP servers loaded and canUseTool denies.
    let aloneAsked = 0;
    const aloneSession = driver.open({
      folder,
      emit: () => undefined,
      ask: async () => {
        aloneAsked++;
        return true;
      },
      choose: async () => undefined,
      cloud: false,
      alone: () => true,
    });
    aloneSession.send("hi", asks);
    const aloneOpts = captured.at(-1) as Options;
    assert.equal(aloneOpts.mcpServers, undefined);
    const aloneRes = await aloneOpts.canUseTool?.("mcp__github__create_issue", { title: "x" }, {
      ...about,
      mcpServer: { name: "github", source: "dynamic" },
    } as Parameters<NonNullable<Options["canUseTool"]>>[2]);
    assert.equal(aloneRes?.behavior, "deny");
    assert.equal(aloneAsked, 0);
    aloneSession.close();
  });
});
