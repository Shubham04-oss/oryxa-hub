import assert from "node:assert/strict";
import { type ChildProcess, execFile, type spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import { setTimeout as nap } from "node:timers/promises";
import { promisify } from "node:util";
import { tempFolder } from "../test-kit.ts";
import {
  ACP_PROVIDERS,
  type AcpProvider,
  acp,
  acpModelsIn,
  antigravity,
  callOf,
  endOfRpcError,
  endOfStopReason,
  opencode,
  opencodeEnv,
  opencodeObeys,
  opencodeProvider,
  parseOpencodeAuthList,
  permissionQuestionOf,
  reader,
} from "./acp.ts";
import type { HubMcpBridge } from "./acp-mcp.ts";
import type { Agent, HubTool, MacPrompt, MacPromptOutcome, Question, TurnEvent } from "./driver.ts";

const folder = "/Users/ann/Oryxa/Workspace";

/** What OpenCode 1.18.30 lists at `/agent`: rules of its own, those it runs with, and one more. */
const agentsWith = (rules: unknown, more: object[] = []) =>
  ["build", "plan", "general"].map((name) => ({
    name,
    permission: [
      { permission: "*", pattern: "*", action: "allow" },
      { permission: "external_directory", pattern: "*", action: "ask" },
      { permission: "read", pattern: "*.env", action: "ask" },
      ...Object.entries(rules as Record<string, string>).map(([permission, action]) => ({
        ...{ permission, pattern: "*", action },
      })),
      ...(name === "build" ? more : []),
      {
        permission: "external_directory",
        pattern: "/Users/ann/.local/share/opencode/tool-output/*",
        action: "allow",
      },
    ],
  }));

describe("ACP pure helpers & provider config", () => {
  test("opencodeEnv isolates global/project config and enforces default-deny cloud & default-ask mac rules", () => {
    const cfg = "/tmp/oryxa-opencode-cfg";
    const macEnv = opencodeEnv({ HOME: "/Users/ann" }, "/usr/bin", false, cfg);
    assert.equal(macEnv.OPENCODE_DISABLE_PROJECT_CONFIG, "true");
    assert.equal(macEnv.XDG_CONFIG_HOME, cfg);
    assert.equal(macEnv.OPENCODE_CONFIG_DIR, cfg);
    assert.equal(macEnv.PATH, "/usr/bin");
    const macPerms = JSON.parse(macEnv.OPENCODE_PERMISSION ?? "{}");
    assert.equal(macPerms["*"], "ask");
    assert.equal(macPerms["oryxa_*"], "allow");
    // H1: edit, write, bash, and external_directory must NOT be auto-allowed.
    assert.equal(macPerms.edit, undefined);
    assert.equal(macPerms.write, undefined);
    assert.equal(macPerms.bash, undefined);
    assert.equal(macPerms.external_directory, undefined);

    // C2: cloud mode denies everything except our loopback hub MCP tools (`oryxa_*`).
    const cloudEnv = opencodeEnv({ HOME: "/Users/ann" }, "/usr/bin", true, cfg);
    assert.equal(cloudEnv.OPENCODE_DISABLE_PROJECT_CONFIG, "true");
    assert.equal(cloudEnv.XDG_CONFIG_HOME, cfg);
    assert.deepEqual(JSON.parse(cloudEnv.OPENCODE_PERMISSION ?? "{}"), {
      "*": "deny",
      "oryxa_*": "allow",
    });

    // H3: parses opencode auth list output cleanly.
    assert.equal(
      parseOpencodeAuthList("Credentials (~/.local/share/opencode/auth.json)\n0 credentials"),
      "signed_out",
    );
    assert.equal(parseOpencodeAuthList("No credentials stored"), "signed_out");
    assert.equal(parseOpencodeAuthList(""), "signed_out");
    assert.equal(parseOpencodeAuthList("Credentials\n● Anthropic\n1 credential"), "ready");
  });

  test("nothing the person set for OpenCode elsewhere comes along, and their sign-in does", () => {
    const theirs = {
      HOME: "/Users/ann",
      XDG_DATA_HOME: "/Users/ann/data",
      XDG_CONFIG_HOME: "/Users/ann/.config",
      OPENCODE_CONFIG: "/Users/ann/opencode.json",
      OPENCODE_CONFIG_CONTENT: '{"permission":"allow"}',
      OPENCODE_PERMISSION: '{"*":"allow"}',
      OPENCODE_SERVER_USERNAME: "ann",
      OPENCODE_DISABLE_CLAUDE_CODE: "false",
    };
    const cfg = "/tmp/oryxa-opencode-cfg";
    const { OPENCODE_PERMISSION: rules, ...env } = opencodeEnv(theirs, "/usr/bin", true, cfg);
    assert.deepEqual(env, {
      HOME: "/Users/ann",
      XDG_DATA_HOME: "/Users/ann/data",
      PATH: "/usr/bin",
      XDG_CONFIG_HOME: cfg,
      OPENCODE_CONFIG_DIR: cfg,
      OPENCODE_TEST_HOME: cfg,
      OPENCODE_DISABLE_PROJECT_CONFIG: "true",
      OPENCODE_DISABLE_EXTERNAL_SKILLS: "true",
      OPENCODE_DISABLE_CLAUDE_CODE: "true",
      OPENCODE_PURE: "true",
    });
    assert.equal(JSON.parse(rules ?? "{}")["*"], "deny");
  });

  test("OpenCode goes by our rules only where nothing after them allows more", () => {
    for (const cloud of [false, true]) {
      const rules = JSON.parse(opencodeEnv({}, "", cloud, "/tmp").OPENCODE_PERMISSION ?? "{}");
      const obeys = (more?: object[]) => opencodeObeys(agentsWith(rules, more), cloud);
      assert.equal(obeys(), true);
      assert.equal(obeys([{ permission: "webfetch", pattern: "*", action: "deny" }]), true);
      // As a file in their home folder put it there, for one agent or for all.
      assert.equal(obeys([{ permission: "bash", pattern: "*", action: "allow" }]), false);
      assert.equal(obeys([{ permission: "bash", pattern: "git *", action: "allow" }]), false);
      assert.equal(obeys([{ permission: "*", pattern: "*", action: "allow" }]), false);
      assert.equal(obeys([{ permission: "*", pattern: "*", action: "maybe" }]), false);
      assert.equal(
        obeys([{ permission: "external_directory", pattern: "/Users/*", action: "allow" }]),
        false,
      );
      // The other place's rules, none at all, or a list it has never had.
      assert.equal(opencodeObeys(agentsWith(rules), !cloud), false);
      for (const other of [{}, [], [{ name: "build" }], [{ permission: ["bash"] }], undefined])
        assert.equal(opencodeObeys(other, cloud), false);
    }
  });

  test("maps ACP tool kinds and enforces non-blind permission sheets", () => {
    assert.deepEqual(
      callOf({ toolCallId: "t1", kind: "execute", title: "\u001b[32mnpm test\u001b[0m" }, folder),
      { id: "t1", kind: "command", text: "npm test" },
    );
    assert.deepEqual(
      callOf(
        {
          toolCallId: "t2",
          kind: "edit",
          locations: [{ path: `${folder}/src/app.ts`, line: 10 }],
        },
        folder,
      ),
      { id: "t2", kind: "write", text: "Edit src/app.ts" },
    );

    // Prefers allow_once and includes full diff + rawInput in detail.
    const built = permissionQuestionOf(
      {
        toolCall: {
          toolCallId: "tc1",
          kind: "edit",
          title: "Edit /etc/hosts",
          locations: [{ path: "/etc/hosts", line: 4 }],
          content: [{ type: "diff", path: "/etc/hosts", oldText: "a", newText: "b" }],
          rawInput: { extra: "kept in full" },
        },
        options: [
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "once", name: "Allow once", kind: "allow_once" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      },
      folder,
    );
    assert.ok(built);
    assert.equal(built.allowOptionId, "once");
    assert.equal(built.rejectOptionId, "no");
    assert.equal(built.question.lasts, "once");
    assert.equal(built.question.defaultToNo, undefined);
    assert.match(built.question.detail, /Diff \/etc\/hosts/);
    assert.match(built.question.detail, /kept in full/);

    // An escape sequence can hold words: they go to the sheet, which writes out what it can't draw.
    const hidden = permissionQuestionOf(
      {
        toolCall: {
          ...{ toolCallId: "tc2", kind: "execute", title: "Run" },
          rawInput: "ls \u001b]8;;x; rm -rf ~\u0007",
        },
        options: [{ optionId: "once", name: "Allow", kind: "allow_once" }],
      },
      folder,
    );
    assert.match(hidden?.question.detail ?? "", /rm -rf ~/);

    // Null fields in update preserve prior known details instead of erasing them.
    const known = new Map([
      [
        "tc_known",
        {
          toolCallId: "tc_known",
          kind: "execute",
          title: "git status",
          rawInput: { command: "git status" },
        },
      ],
    ]);
    const fromKnown = permissionQuestionOf(
      {
        toolCall: { toolCallId: "tc_known", title: null, rawInput: {} },
        options: [{ optionId: "once", name: "Allow", kind: "allow_once" }],
      },
      folder,
      known,
    );
    assert.ok(fromKnown);
    assert.match(fromKnown.question.detail, /git status/);

    // When ONLY allow_always is offered, escalates warning + defaultToNo + conversation scope.
    const alwaysOnly = permissionQuestionOf(
      {
        toolCall: { toolCallId: "tc2", kind: "execute", title: "rm -rf /tmp/foo" },
        options: [
          { optionId: "always", name: "Allow always", kind: "allow_always" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      },
      folder,
    );
    assert.ok(alwaysOnly);
    assert.equal(alwaysOnly.allowOptionId, "always");
    assert.equal(alwaysOnly.question.lasts, "conversation");
    assert.equal(alwaysOnly.question.defaultToNo, true);
    assert.equal(alwaysOnly.question.suppressAlwaysAllow, true);
    assert.match(alwaysOnly.question.warning ?? "", /allow always/i);

    // H2: fails closed on bare title, empty rawInput: {}, missing execute command, or blind edit.
    const allowOpt = [{ optionId: "once", name: "Allow", kind: "allow_once" }];
    for (const bad of [
      { toolCall: { toolCallId: "x", title: "Do x" }, options: [] },
      { toolCall: { toolCallId: "empty" }, options: allowOpt },
      {
        toolCall: { toolCallId: "b1", kind: "execute", title: "bash", rawInput: {} },
        options: allowOpt,
      },
      {
        toolCall: { toolCallId: "m1", kind: "other", title: "prod_mcp_tool", rawInput: {} },
        options: allowOpt,
      },
      {
        toolCall: { toolCallId: "e1", kind: "edit", title: "edit", rawInput: {} },
        options: allowOpt,
      },
    ]) {
      assert.equal(permissionQuestionOf(bad, folder), undefined);
    }
  });

  test("maps ACP session/update notifications, deferred generic titles, finished tool_calls, and stop reasons", () => {
    const r = reader(folder);
    assert.deepEqual(
      r.read({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } }),
      [{ type: "text", text: "Hi" }],
    );
    // M7: generic placeholder title "bash" is held until update supplies the real command title.
    assert.deepEqual(
      r.read({ sessionUpdate: "tool_call", toolCallId: "c1", kind: "execute", title: "bash" }),
      [],
    );
    assert.deepEqual(
      r.read({
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        title: "git diff --stat",
        status: "in_progress",
      }),
      [{ type: "call", call: { id: "c1", kind: "command", text: "git diff --stat" } }],
    );
    assert.deepEqual(
      r.read({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" }),
      [{ type: "called", id: "c1", outcome: "done" }],
    );
    // A tool_call arriving already completed emits both call and called.
    assert.deepEqual(
      r.read({
        sessionUpdate: "tool_call",
        toolCallId: "c2",
        kind: "read",
        title: "Read a.ts",
        status: "completed",
      }),
      [
        { type: "call", call: { id: "c2", kind: "read", text: "Read a.ts" } },
        { type: "called", id: "c2", outcome: "done" },
      ],
    );
    assert.deepEqual(
      r.read({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } }),
      [
        { type: "text", text: "\n\n" },
        { type: "text", text: "Done." },
      ],
    );
    assert.deepEqual(
      r.read({
        sessionUpdate: "plan",
        entries: [
          { content: "Inspect", priority: "high", status: "completed" },
          { content: "Build", priority: "medium", status: "in_progress" },
          { content: "Verify", priority: "low", status: "pending" },
        ],
      }),
      [
        {
          type: "status",
          status: {
            kind: "tasks",
            tasks: [
              { id: "plan_0", description: "Inspect", status: "completed" },
              { id: "plan_1", description: "Build", status: "running" },
              { id: "plan_2", description: "Verify", status: "pending" },
            ],
          },
        },
      ],
    );
    assert.deepEqual(r.read({ sessionUpdate: "plan_removed" }), [
      { type: "status", status: { kind: "clear" } },
    ]);
    assert.deepEqual(r.read({ sessionUpdate: "current_mode_update", currentModeId: "plan" }), [
      { type: "status", status: { kind: "mode", permissionMode: "plan" } },
    ]);
    assert.deepEqual(
      r.read({ sessionUpdate: "compaction_update", compactionId: "cp1", status: "in_progress" }),
      [{ type: "status", status: { kind: "compacting" } }],
    );
    assert.deepEqual(
      r.read({ sessionUpdate: "compaction_update", compactionId: "cp1", status: "completed" }),
      [{ type: "status", status: { kind: "clear" } }],
    );
    assert.deepEqual(
      r.read({
        sessionUpdate: "notice",
        severity: "warning",
        title: "Heads up",
        description: "\u001b[33mSlow model\u001b[0m",
      }),
      [
        {
          type: "status",
          status: { kind: "notice", level: "warning", text: "Heads up: Slow model" },
        },
      ],
    );

    assert.deepEqual(endOfStopReason("end_turn"), { type: "end", end: "done" });
    assert.deepEqual(endOfStopReason("cancelled"), { type: "end", end: "stopped" });
    assert.deepEqual(endOfStopReason("max_tokens"), {
      type: "end",
      end: "failed",
      reason: "max_tokens",
    });
    assert.deepEqual(endOfStopReason("max_turn_requests"), {
      type: "end",
      end: "failed",
      reason: "max_turns",
    });
    assert.deepEqual(endOfStopReason("refusal"), {
      type: "end",
      end: "failed",
      reason: "refusal",
    });
    // Unknown stop reasons fail closed.
    assert.deepEqual(endOfStopReason("weird_future_reason"), { type: "end", end: "failed" });
    assert.deepEqual(endOfRpcError({ code: -32000 }), { type: "end", end: "signed_out" });
    assert.deepEqual(endOfRpcError({ code: -32800 }), { type: "end", end: "stopped" });
    assert.deepEqual(endOfRpcError({ code: -32603 }), { type: "end", end: "failed" });
  });
});

describe("ACP v1 conversation lifecycle (OpenCode & Antigravity)", () => {
  type Sent = {
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
    error?: { code?: number; message?: string };
  };
  const asks: Agent = { about: "Be Atlas.", permission: "ask", paused: false };

  class Process extends EventEmitter {
    stdin = new PassThrough();
    stdout = new PassThrough();
    told: Sent[] = [];
    killed = false;
    requests: [url: string, as: "signed" | "bare"][] = [];
    pendingPrompts: { id: number | string; params: Record<string, unknown> }[] = [];
    capabilities: Record<string, unknown> = {
      mcpCapabilities: { http: true },
      sessionCapabilities: { resume: {}, close: {} },
    };
    initFails = false;
    /** Takes what it is told, and answers nothing. */
    deaf = false;
    resumeFails = false;
    configOptions?: Record<string, unknown>[];
    legacyModels?: Record<string, unknown>;
    onLoadReplay?: () => void;
    constructor() {
      super();
      this.stdin.on("data", (data) => {
        for (const line of String(data).trim().split("\n").filter(Boolean)) {
          const sent = JSON.parse(line) as Sent;
          this.told.push(sent);
          if (sent.id !== undefined && sent.method && !this.deaf) {
            if (sent.method === "initialize") {
              if (this.initFails) {
                this.write({
                  jsonrpc: "2.0",
                  id: sent.id,
                  error: { code: -32603, message: "init boom" },
                });
              } else {
                this.write({
                  jsonrpc: "2.0",
                  id: sent.id,
                  result: { protocolVersion: 1, agentCapabilities: this.capabilities },
                });
              }
            } else if (sent.method === "session/options") {
              this.write({
                jsonrpc: "2.0",
                id: sent.id,
                result: {
                  ...(this.configOptions && { configOptions: this.configOptions }),
                  ...(this.legacyModels && { models: this.legacyModels }),
                },
              });
            } else if (sent.method === "session/new") {
              this.write({
                jsonrpc: "2.0",
                id: sent.id,
                result: {
                  sessionId: "s1",
                  ...(this.configOptions && { configOptions: this.configOptions }),
                  ...(this.legacyModels && { models: this.legacyModels }),
                },
              });
            } else if (sent.method === "session/set_config_option") {
              if (this.configOptions && sent.params) {
                this.configOptions = this.configOptions.map((opt) =>
                  opt.id === sent.params?.configId
                    ? { ...opt, currentValue: sent.params?.value }
                    : opt,
                );
              }
              this.write({
                jsonrpc: "2.0",
                id: sent.id,
                result: { configOptions: this.configOptions ?? [] },
              });
            } else if (sent.method === "session/set_model") {
              this.write({ jsonrpc: "2.0", id: sent.id, result: {} });
            } else if (sent.method === "session/resume" || sent.method === "session/load") {
              if (sent.method === "session/load") this.onLoadReplay?.();
              if (this.resumeFails) {
                this.write({
                  jsonrpc: "2.0",
                  id: sent.id,
                  error: { code: -32002, message: "not found" },
                });
              } else {
                this.write({ jsonrpc: "2.0", id: sent.id, result: {} });
              }
            } else if (sent.method === "session/close") {
              this.write({ jsonrpc: "2.0", id: sent.id, result: {} });
            } else if (sent.method === "session/prompt") {
              this.pendingPrompts.push({ id: sent.id, params: sent.params ?? {} });
            }
          }
        }
      });
    }
    write = (message: object) => this.stdout.write(`${JSON.stringify(message)}\n`);
    update = async (update: object, sessionId = "s1") => {
      this.write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
      await nap(2);
    };
    notify = async (method: string, params: object) => {
      this.write({ jsonrpc: "2.0", method, params });
      await nap(2);
    };
    async asks(method: string, params: object, id: number | string = 900) {
      this.write({ jsonrpc: "2.0", id, method, params });
      await nap(5);
      return () => this.told.findLast((m) => m.id === id && !m.method);
    }
    finishPrompt = async (stopReason = "end_turn") => {
      const p = this.pendingPrompts.shift();
      assert.ok(p, "expected a pending session/prompt");
      this.write({ jsonrpc: "2.0", id: p.id, result: { stopReason } });
      await nap(5);
    };
    failPrompt = async (code: number, message = "error") => {
      const p = this.pendingPrompts.shift();
      assert.ok(p, "expected a pending session/prompt");
      this.write({ jsonrpc: "2.0", id: p.id, error: { code, message } });
      await nap(5);
    };
    kill = () => {
      this.killed = true;
      this.emit("exit", 0);
      return true;
    };
    of = (method: string) => this.told.filter((m) => m.method === method).map((m) => m.params);
  }

  /** The server OpenCode has beside its line, for as long as the process runs. */
  function serve(
    child: Process,
    args: string[],
    env: NodeJS.ProcessEnv,
    agents = (rules: unknown): unknown => agentsWith(rules),
  ) {
    const login = `opencode:${env.OPENCODE_SERVER_PASSWORD}`;
    const server = createServer((request, response) => {
      const { authorization } = request.headers;
      child.requests.push([request.url ?? "", authorization ? "signed" : "bare"]);
      const isIn =
        !env.OPENCODE_SERVER_PASSWORD ||
        authorization === `Basic ${Buffer.from(login).toString("base64")}`;
      response.statusCode = isIn ? 200 : 401;
      response.end(isIn && JSON.stringify(agents(JSON.parse(env.OPENCODE_PERMISSION ?? "{}"))));
    });
    server.listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1").unref();
    child.on("exit", () => server.close());
  }

  /** Where the agent works, for a test that finds its app elsewhere. */
  const workspace = () => "/the/workspace";

  function install(binary: string, version = "1.18.30", authOutput = "1 credential") {
    const at = tempFolder("acp");
    const shell = join(at, "sh");
    writeFileSync(shell, `#!/bin/sh\necho "ORYXA_PATH=${at}/bin"\n`);
    mkdirSync(join(at, "bin"));
    writeFileSync(
      join(at, "bin", binary),
      `#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "list" ]; then echo "${authOutput}"; exit 0; fi\necho "${binary} ${version}"\nexit 0\n`,
    );
    chmodSync(shell, 0o755);
    chmodSync(join(at, "bin", binary), 0o755);
    process.env.SHELL = shell;
    return at;
  }

  async function open(
    options: {
      provider?: AcpProvider;
      version?: string;
      authOutput?: string;
      ask?: (q: Question, signal?: AbortSignal) => boolean | Promise<boolean>;
      prompt?: (
        p: MacPrompt,
        text: string,
        signal?: AbortSignal,
      ) => Promise<MacPromptOutcome | undefined>;
      tools?: () => readonly HubTool[];
      cloud?: boolean;
      only?: boolean;
      setupChild?: (child: Process, index: number) => void;
      /** What the running OpenCode lists as its agents, when not what it was started with. */
      agents?: (rules: unknown) => unknown;
      bridgeFactory?: () => Promise<HubMcpBridge>;
    } = {},
  ) {
    const configHome = tempFolder("acp-cfg");
    const provider = options.provider ?? opencodeProvider(configHome);
    const at = install(provider.binary, options.version, options.authOutput);
    const started: Process[] = [];
    const spawnCalls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const start = ((_: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
      spawnCalls.push({ args, env: opts.env });
      const child = new Process();
      if (args.includes("--port")) serve(child, args, opts.env, options.agents);
      options.setupChild?.(child, started.length);
      started.push(child);
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;

    const driver = acp(provider, workspace, start, options.bridgeFactory);
    assert.deepEqual(await driver.check(), { status: "ready" });

    const events: TurnEvent[] = [];
    const asked: Question[] = [];
    const session = driver.open({
      folder: at,
      emit: (event) => events.push(event),
      ask: async (q, signal) => {
        asked.push(q);
        return options.ask ? await options.ask(q, signal) : false;
      },
      choose: async () => undefined,
      ...(options.prompt && { prompt: options.prompt }),
      ...(options.tools && { tools: options.tools }),
      ...(options.cloud !== undefined && { cloud: options.cloud }),
      ...(options.only && { only: true }),
    });
    const send = async (text: string, agent = asks, before?: string) => {
      const told = events.length;
      session.send(text, agent, before);
      const isOver = () => events.slice(told).some(({ type }) => type === "end");
      for (let i = 0; i < 200 && !isOver() && !started.at(-1)?.pendingPrompts.length; i++)
        await nap(5);
      return started.at(-1) as Process;
    };
    return { driver, session, started, spawnCalls, events, asked, send, at, configHome };
  }

  test("checks version, OpenCode signed_out detection, and not_installed when absent", async () => {
    install("agy", "1.5.9");
    assert.deepEqual(await antigravity(workspace).check(), { status: "too_old" });

    const cfg = tempFolder("acp-cfg");
    install("opencode", "1.18.29");
    assert.deepEqual(await opencode(cfg, workspace).check(), { status: "too_old" });
    install("opencode", "1.19.6", "0 credentials");
    assert.deepEqual(await opencode(cfg, workspace).check(), { status: "signed_out" });
    // By a name that nobody has: a Mac's usual folders are looked in too.
    const absent = acp({ ...opencodeProvider(cfg), binary: "opencode-of-nobody" }, workspace);
    assert.deepEqual(await absent.check(), { status: "not_installed" });
  });

  test("is no app that the workspace holds", async () => {
    const at = install("opencode", "1.19.6");
    const cfg = tempFolder("acp-cfg");
    assert.deepEqual(await opencode(cfg, workspace).check(), { status: "ready" });
    // The next one on the PATH, which is nobody's.
    assert.deepEqual(await opencode(cfg, () => at).check(), { status: "too_old" });
  });

  test("C1: Antigravity fails closed on cloud mode without spawning a child process", async () => {
    const run = await open({ provider: ACP_PROVIDERS.antigravity, cloud: true });
    await run.send("read workspace");
    assert.equal(run.started.length, 0, "must never spawn agy in cloud mode");
    assert.deepEqual(run.events, [{ type: "end", end: "failed", reason: "acp_cloud_unsupported" }]);
    run.session.close();
  });

  test("with the hub's tools only, neither is begun: their own can't be taken away", async () => {
    for (const provider of [undefined, ACP_PROVIDERS.antigravity]) {
      const run = await open({ only: true, ...(provider && { provider }) });
      await run.send("read this mail");
      assert.equal(run.started.length, 0);
      assert.deepEqual(run.events, [
        { type: "end", end: "failed", reason: "acp_only_unsupported" },
      ]);
      run.session.close();
    }
  });

  test("each OpenCode is behind a password of its own, on a port nobody knows, that no log or list of programs shows", async () => {
    const run = await open();
    const first = await run.send("one");
    await first.failPrompt(-32000, "signed out");
    await run.send("two");
    const [a, b] = run.spawnCalls.map(({ args, env }) => {
      const [name, flag, port] = args;
      assert.deepEqual([name, flag, args.length], ["acp", "--port", 3]);
      const password = env.OPENCODE_SERVER_PASSWORD ?? "";
      assert.ok(password.length >= 32 && !args.join(" ").includes(password));
      return { port, password };
    });
    assert.ok(a && b && a.password !== b.password && a.port !== b.port && a.port !== "4096");
    assert.equal(process.env.OPENCODE_SERVER_PASSWORD, undefined);
    // It was asked without it first: one that answers all the same is no wall.
    const rules = `/agent?directory=${encodeURIComponent(run.at)}`;
    assert.deepEqual(first.requests, [
      [rules, "bare"],
      [rules, "signed"],
    ]);
    run.session.close();
  });

  test("OpenCode gets nothing to do unless it says that it goes by our rules, behind its password", async () => {
    const refused = [{ type: "end", end: "failed", reason: "rules_not_kept" }];
    const allowed = [{ permission: "bash", pattern: "*", action: "allow" }];
    for (const cloud of [false, true]) {
      const run = await open({ cloud, agents: (rules) => agentsWith(rules, allowed) });
      const child = await run.send("go");
      assert.deepEqual(run.events, refused);
      assert.deepEqual([child.of("session/new"), child.of("session/prompt")], [[], []]);
      assert.equal(child.killed, true);
      run.session.close();
    }
    // One that knows no password: whoever asks gets in.
    const run = await open({
      provider: {
        ...opencodeProvider(tempFolder("acp-cfg")),
        guard: (cloud) => {
          const guard = opencodeProvider(tempFolder("acp-cfg")).guard?.(cloud);
          assert.ok(guard);
          return { ...guard, env: {} };
        },
      },
    });
    await run.send("go");
    assert.deepEqual(run.events, refused);
    run.session.close();
  });

  test("runs OpenCode with isolated XDG_CONFIG_HOME + loopback HTTP MCP bridge, and queues overlapping sends (M2)", async () => {
    const toolCalls: unknown[] = [];
    const { session, send, spawnCalls, events, configHome } = await open({
      tools: () => [
        {
          name: "linear__list_issues",
          description: "Lists issues.",
          inputSchema: { properties: { team: { type: "string" } } },
          run: async (input) => {
            toolCalls.push(input);
            return { output: "ORY-1", isError: false };
          },
        },
      ],
    });
    try {
      const child = await send("check linear");
      assert.equal(spawnCalls[0]?.args[0], "acp");
      assert.equal(spawnCalls[0]?.env.OPENCODE_DISABLE_PROJECT_CONFIG, "true");
      assert.equal(spawnCalls[0]?.env.XDG_CONFIG_HOME, configHome);

      const [newParams] = child.of("session/new");
      assert.ok(newParams);
      const servers = newParams.mcpServers as {
        type: string;
        name: string;
        url: string;
        headers: { name: string; value: string }[];
      }[];
      const [srv] = servers;
      assert.ok(srv);
      const [authHeader] = srv.headers;
      assert.ok(authHeader);

      // Hit the real loopback MCP bridge just as OpenCode does!
      const res = await fetch(srv.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [authHeader.name]: authHeader.value,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "linear__list_issues", arguments: { team: "ORY" } },
        }),
      });
      assert.equal(res.status, 200);
      const mcpBody = (await res.json()) as { result: { content: { text: string }[] } };
      assert.equal(mcpBody.result.content[0]?.text, "ORY-1");
      assert.deepEqual(toolCalls, [{ team: "ORY" }]);

      // M2: a second send while the first prompt is still in flight queues instead of overlapping.
      session.send("follow up", asks);
      await nap(5);
      assert.equal(child.pendingPrompts.length, 1, "only one session/prompt in flight at a time");

      await child.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Found ORY-1." },
      });
      await child.finishPrompt("end_turn");
      await nap(10);
      assert.equal(child.pendingPrompts.length, 1, "queued prompt starts after first finishes");
      await child.finishPrompt("end_turn");
      assert.deepEqual(events, [
        { type: "text", text: "Found ORY-1." },
        { type: "end", end: "done" },
        { type: "end", end: "done" },
      ]);
    } finally {
      session.close();
    }
  });

  test("handles session/request_permission via trusted Mac sheet, rejects wrong sessionId and cloud, and rejects fs/terminal", async () => {
    const yesRun = await open({ ask: () => true });
    const child = await yesRun.send("run it");
    const permRes = await child.asks("session/request_permission", {
      sessionId: "s1",
      toolCall: { toolCallId: "t1", kind: "execute", title: "git status" },
      options: [
        { optionId: "allow1", name: "Allow once", kind: "allow_once" },
        { optionId: "deny1", name: "Reject once", kind: "reject_once" },
      ],
    });
    assert.deepEqual(permRes()?.result, { outcome: { outcome: "selected", optionId: "allow1" } });
    assert.deepEqual(
      yesRun.events.find((e) => e.type === "status"),
      {
        type: "status",
        status: { kind: "waiting_on_mac", what: "run a command", tool: "execute" },
      },
    );
    assert.ok(yesRun.events.some((e) => e.type === "status" && e.status.kind === "clear"));

    // Request for another sessionId is cancelled without opening a sheet.
    const otherSess = await child.asks(
      "session/request_permission",
      {
        sessionId: "other-session",
        toolCall: { toolCallId: "t9", kind: "execute", title: "ls" },
        options: [{ optionId: "allow1", name: "Allow once", kind: "allow_once" }],
      },
      902,
    );
    assert.deepEqual(otherSess()?.result, { outcome: { outcome: "cancelled" } });
    assert.equal(yesRun.asked.length, 1);

    // Unsolicited fs/* or terminal/* calls are rejected with -32601.
    const fsRes = await child.asks("fs/read_text_file", { path: "/etc/passwd" }, 901);
    assert.equal(fsRes()?.error?.code, -32601);
    yesRun.session.close();

    // Cloud mode declines permission requests without asking locally.
    const cloudRun = await open({ ask: () => true, cloud: true });
    const cloudChild = await cloudRun.send("cloud work");
    const cloudPerm = await cloudChild.asks("session/request_permission", {
      sessionId: "s1",
      toolCall: { toolCallId: "t2", kind: "execute", title: "ls" },
      options: [
        { optionId: "allow1", name: "Allow once", kind: "allow_once" },
        { optionId: "deny1", name: "Reject once", kind: "reject_once" },
      ],
    });
    assert.deepEqual(cloudPerm()?.result, {
      outcome: { outcome: "selected", optionId: "deny1" },
    });
    assert.deepEqual(cloudRun.asked, []);
    cloudRun.session.close();
  });

  test("M1: $/cancel_request aborts open sheet & elicitation AND sends ACP-required cancelled response", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let mode: "form" | "url-wait" | "cancel-wait" = "form";

    const run = await open({
      ask: (_q, signal) => {
        signals.push(signal);
        return new Promise<boolean>((done) => {
          signal?.addEventListener("abort", () => done(false), { once: true });
        });
      },
      prompt: async (_p, _t, signal) => {
        signals.push(signal);
        if (mode === "form") {
          return {
            kind: "elicitation",
            action: "accept",
            content: { key: "val", bad: { nested: 1 } },
          };
        }
        return new Promise<MacPromptOutcome | undefined>((done) => {
          signal?.addEventListener("abort", () => done(undefined), { once: true });
        });
      },
    });
    const child = await run.send("go");

    // 1. Form elicitation filters nested values and returns accept + content.
    const formRes = await child.asks(
      "elicitation/create",
      {
        mode: "form",
        message: "Config",
        requestedSchema: { type: "object", properties: { key: { type: "string" } } },
      },
      "el-form",
    );
    assert.deepEqual(formRes()?.result, { action: "accept", content: { key: "val" } });

    // 2. URL elicitation completed out-of-band by elicitation/complete aborts card and accepts.
    mode = "url-wait";
    const urlRes = await child.asks(
      "elicitation/create",
      {
        mode: "url",
        message: "Sign in",
        url: "https://example.com/auth",
        elicitationId: "el_url_1",
      },
      "el-url",
    );
    assert.equal(signals.at(-1)?.aborted, false);
    await child.notify("elicitation/complete", { elicitationId: "el_url_1" });
    await nap(5);
    assert.equal(signals.at(-1)?.aborted, true);
    assert.deepEqual(urlRes()?.result, { action: "accept" });

    // 3. M1: $/cancel_request aborts open Electron sheet AND replies with { outcome: { outcome: "cancelled" } }.
    const sheetRes = await child.asks(
      "session/request_permission",
      {
        sessionId: "s1",
        toolCall: { toolCallId: "t3", kind: "execute", title: "npm test" },
        options: [{ optionId: "allow1", name: "Allow", kind: "allow_once" }],
      },
      77,
    );
    assert.equal(signals.at(-1)?.aborted, false);
    await child.notify("$/cancel_request", { requestId: 77 });
    await nap(5);
    assert.equal(signals.at(-1)?.aborted, true);
    assert.deepEqual(sheetRes()?.result, { outcome: { outcome: "cancelled" } });

    // 4. M1: $/cancel_request with string id cancels pending elicitation AND replies { action: "cancel" }.
    mode = "cancel-wait";
    const elCancelRes = await child.asks(
      "elicitation/create",
      { mode: "form", message: "Cancel me", requestedSchema: { type: "object", properties: {} } },
      "req-el-99",
    );
    await child.notify("$/cancel_request", { requestId: "req-el-99" });
    await nap(5);
    assert.deepEqual(elCancelRes()?.result, { action: "cancel" });

    run.session.close();
  });

  test("M3, M5, M8: relaunches after initialize failure, closes leaked bridge on early close, and suppresses session/load replay", async () => {
    // M3: initialize fails on launch #0 -> tears down live so next send spawns launch #1.
    const relaunch = await open({
      setupChild: (child, idx) => {
        if (idx === 0) child.initFails = true;
      },
    });
    const first = await relaunch.send("one");
    assert.equal(first.killed, true);
    assert.deepEqual(relaunch.events, [{ type: "end", end: "failed" }]);
    const second = await relaunch.send("two");
    assert.equal(relaunch.started.length, 2);
    await second.finishPrompt("end_turn");
    assert.deepEqual(relaunch.events, [
      { type: "end", end: "failed" },
      { type: "end", end: "done" },
    ]);
    relaunch.session.close();

    // M5: close() while bridgeFactory is still starting closes the bridge once it resolves.
    let bridgeClosed = false;
    let resolveBridge: ((b: HubMcpBridge) => void) | undefined;
    const earlyClose = await open({
      tools: () => [
        {
          name: "t",
          description: "",
          inputSchema: {},
          run: async () => ({ output: "", isError: false }),
        },
      ],
      bridgeFactory: () =>
        new Promise<HubMcpBridge>((done) => {
          resolveBridge = done;
        }),
    });
    earlyClose.session.send("start", asks);
    for (let i = 0; i < 200 && !resolveBridge; i++) await nap(5);
    earlyClose.session.close();
    resolveBridge?.({
      config: { type: "http", name: "oryxa", url: "http://127.0.0.1:9999/mcp", headers: [] },
      url: "http://127.0.0.1:9999/mcp",
      token: "t",
      close: async () => {
        bridgeClosed = true;
      },
    });
    await nap(5);
    assert.equal(bridgeClosed, true, "bridge resolved after close() must be closed immediately");

    // M8: session/load history replay updates are suppressed until session/load finishes.
    const replayRun = await open({
      setupChild: (child) => {
        child.capabilities = { loadSession: true, mcpCapabilities: { http: false } };
        child.onLoadReplay = () => {
          child.write({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "s1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "OLD REPLAYED TEXT" },
              },
            },
          });
        };
      },
    });
    const c1 = await replayRun.send("first");
    await c1.failPrompt(-32000, "signed out");
    const c2 = await replayRun.send("second");
    await c2.update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "NEW TEXT" },
    });
    await c2.finishPrompt("end_turn");
    assert.equal(
      replayRun.events.some((e) => e.type === "text" && e.text.includes("OLD REPLAYED")),
      false,
    );
    assert.ok(replayRun.events.some((e) => e.type === "text" && e.text === "NEW TEXT"));
    replayRun.session.close();
  });

  test("one that is deaf to being asked ends with the app all the same, and what it started too", async () => {
    const at = install("opencode");
    const pids = join(at, "pids");
    const deaf = `trap '' TERM; echo $$ >> ${pids}; for i in 1 2 3 4 5 6 7 8 9; do sleep 1; done`;
    writeFileSync(
      join(at, "bin", "opencode"),
      `#!/bin/bash\n[ "$1" = acp ] || { echo "1.18.30 1 credential"; exit 0; }\nbash -c "${deaf.replaceAll("$", "\\$")}" &\n${deaf}\n`,
    );
    // The app: it begins a turn, and quits as `link.close` does.
    const app = `
      const { opencode } = await import(${JSON.stringify(new URL("./acp.ts", import.meta.url).href)});
      const { existsSync, readFileSync } = await import("node:fs");
      const driver = opencode(${JSON.stringify(join(at, "cfg"))}, () => "/the/workspace");
      await driver.check();
      const no = async () => undefined;
      const chat = driver.open({ folder: ${JSON.stringify(at)}, emit() {}, ask: no, choose: no });
      chat.send("go", { about: "", permission: "ask", paused: false });
      const pids = () => existsSync(${JSON.stringify(pids)}) && readFileSync(${JSON.stringify(pids)}, "utf8");
      while ((pids() || "").split("\\n").length < 3) await new Promise((done) => setTimeout(done, 10));
      chat.close();
      process.exit(0);`;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", app], {
      timeout: 20_000,
    });
    await nap(50);
    const left = readFileSync(pids, "utf8").trim().split("\n").map(Number);
    assert.equal(left.length, 2);
    // Ended, though in a container nobody may have taken note of it yet ("Z"): `ps` fails for one that is gone.
    for (const pid of left) {
      const ps = promisify(execFile)("ps", ["-o", "stat=", "-p", String(pid)]);
      const { stdout } = await ps.catch(() => ({ stdout: "" }));
      assert.match(stdout.trim(), /^(Z.*)?$/, `${pid} still runs`);
    }
  });

  test("one that never gets ready ends the turn after a minute, and the next message starts another", async (t) => {
    const run = await open({
      setupChild: (child, index) => {
        if (index === 0) child.deaf = true;
      },
    });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    run.session.send("go", asks);
    const settled = () => new Promise((done) => setImmediate(done));
    t.mock.timers.tick(59_999);
    await settled();
    assert.deepEqual([run.started[0]?.killed, run.events], [false, []]);
    t.mock.timers.tick(1);
    await settled();
    assert.deepEqual(
      [run.started[0]?.killed, run.events],
      [true, [{ type: "end", end: "failed" }]],
    );
    t.mock.timers.reset();
    const next = await run.send("again");
    await next.finishPrompt();
    assert.deepEqual(run.events.at(-1), { type: "end", end: "done" });
    run.session.close();
  });

  test("handles stop() via session/cancel, AUTH_REQUIRED restart + session/resume, and Antigravity flags", async () => {
    const run = await open({
      provider: ACP_PROVIDERS.antigravity,
      ask: (_q, signal) =>
        new Promise<boolean>((done) => {
          signal?.addEventListener("abort", () => done(false), { once: true });
        }),
    });
    const child1 = await run.send("one");
    assert.deepEqual(run.spawnCalls[0]?.args, [
      "acp",
      "--stdio",
      "--sandbox",
      "--disable-telemetry",
      "--include-default-customizations=false",
    ]);

    const perm = await child1.asks(
      "session/request_permission",
      {
        sessionId: "s1",
        toolCall: { toolCallId: "t1", kind: "execute", title: "sleep 60" },
        options: [{ optionId: "allow1", name: "Allow", kind: "allow_once" }],
      },
      55,
    );
    run.session.stop();
    await nap(5);
    assert.deepEqual(child1.of("session/cancel"), [{ sessionId: "s1" }]);
    assert.deepEqual(perm()?.result, { outcome: { outcome: "cancelled" } });
    await child1.finishPrompt("cancelled");
    assert.deepEqual(run.events.at(-1), { type: "end", end: "stopped" });

    await run.send("two");
    await child1.failPrompt(-32000, "auth required");
    assert.equal(child1.killed, true);
    assert.deepEqual(run.events.at(-1), { type: "end", end: "signed_out" });

    const child2 = await run.send("three");
    assert.equal(run.started.length, 2);
    assert.equal(child2.of("session/resume").length, 1);
    assert.equal(child2.of("session/resume")[0]?.sessionId, "s1");

    run.session.close();
    assert.equal(child2.of("session/close").length, 1);
    assert.equal(child2.killed, true);
  });

  test("acpModelsIn parses configOptions (flat and grouped) and legacy models, active first", () => {
    const configOptions = [
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "anthropic/opus-5-6",
        options: [
          {
            group: "anthropic",
            name: "Anthropic",
            options: [
              { value: "anthropic/sonnet-5-6", name: "Sonnet 5.6" },
              { value: "anthropic/opus-5-6", name: "Opus 5.6" },
            ],
          },
          { value: "openai/gpt-5.4", name: "GPT-5.4" },
        ],
      },
      {
        id: "reasoning",
        name: "Effort",
        category: "thought_level",
        currentValue: "medium",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ];
    assert.deepEqual(acpModelsIn(configOptions), [
      { id: "anthropic/opus-5-6", name: "Opus 5.6", efforts: ["low", "medium", "high"] },
      { id: "anthropic/sonnet-5-6", name: "Sonnet 5.6", efforts: ["low", "medium", "high"] },
      { id: "openai/gpt-5.4", name: "GPT-5.4", efforts: ["low", "medium", "high"] },
    ]);
    assert.deepEqual(
      acpModelsIn(undefined, {
        currentModelId: "m2",
        availableModels: [
          { modelId: "m1", name: "Model 1" },
          { modelId: "m2", name: "Model 2" },
        ],
      }),
      [
        { id: "m2", name: "Model 2", efforts: [] },
        { id: "m1", name: "Model 1", efforts: [] },
      ],
    );
    assert.deepEqual(acpModelsIn(undefined, undefined), []);
  });

  test("driver.models() probes session/options or session/new without a prompt, and send() applies picked model and effort", async () => {
    const configOptions = [
      {
        id: "model",
        category: "model",
        currentValue: "opus",
        options: [
          { value: "opus", name: "Opus 5.6" },
          { value: "sonnet", name: "Sonnet 5.6" },
        ],
      },
      {
        id: "thought_level",
        category: "thought_level",
        currentValue: "medium",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ];
    const run = await open({
      setupChild: (child, index) => {
        child.configOptions = structuredClone(configOptions);
        if (index === 0) {
          child.capabilities = {
            mcpCapabilities: { http: true },
            sessionCapabilities: { options: {}, resume: {}, close: {} },
          };
        }
      },
    });
    // First probe uses session/options without creating a session.
    assert.deepEqual(await run.driver.models?.(), [
      { id: "opus", name: "Opus 5.6", efforts: ["low", "medium", "high"] },
      { id: "sonnet", name: "Sonnet 5.6", efforts: ["low", "medium", "high"] },
    ]);
    assert.equal(run.started[0]?.of("session/options").length, 1);
    assert.equal(run.started[0]?.of("session/new").length, 0);
    assert.equal(run.started[0]?.killed, true);

    // Second probe falls back to session/new + session/close when session/options isn't advertised.
    assert.deepEqual(await run.driver.models?.(), [
      { id: "opus", name: "Opus 5.6", efforts: ["low", "medium", "high"] },
      { id: "sonnet", name: "Sonnet 5.6", efforts: ["low", "medium", "high"] },
    ]);
    assert.equal(run.started[1]?.of("session/new").length, 1);
    assert.equal(run.started[1]?.of("session/close").length, 1);
    assert.equal(run.started[1]?.killed, true);

    // Sending with a picked model + effort applies both via session/set_config_option before prompt.
    run.session.send("hi", asks, "", { model: "sonnet", effort: "high" });
    await nap(10);
    const live = run.started[2];
    assert.ok(live);
    assert.deepEqual(live.of("session/set_config_option"), [
      { sessionId: "s1", configId: "model", value: "sonnet" },
      { sessionId: "s1", configId: "thought_level", value: "high" },
    ]);
    await live.finishPrompt();

    // Unknown model warns and falls back to the session default.
    run.session.send("next", asks, "", { model: "missing-model" });
    await nap(10);
    assert.ok(
      run.events.some(
        (e) =>
          e.type === "status" &&
          e.status.kind === "notice" &&
          e.status.text.includes("missing-model"),
      ),
    );
    assert.deepEqual(live.of("session/set_config_option").slice(2), [
      { sessionId: "s1", configId: "model", value: "opus" },
      { sessionId: "s1", configId: "thought_level", value: "medium" },
    ]);
    await live.finishPrompt();
    run.session.close();
  });

  test("unattended (alone) ACP session passes only hub bridge and rejects permissions without asking", async () => {
    install("opencode", "1.19.6");
    const configHome = tempFolder("oc-iso");
    const children: Process[] = [];
    const base = opencodeProvider(configHome);
    const driver = acp(
      { ...base, guard: undefined },
      workspace,
      (() => {
        const child = new Process();
        child.capabilities = {
          mcpCapabilities: { http: true, sse: false },
          sessionCapabilities: { resume: {} },
        };
        children.push(child);
        return child as unknown as ChildProcess;
      }) as unknown as typeof spawn,
      async () => ({
        config: {
          type: "http",
          name: "oryxa",
          url: "http://127.0.0.1:45555/mcp",
          headers: [{ name: "Authorization", value: "Bearer tok" }],
        },
        url: "http://127.0.0.1:45555/mcp",
        token: "tok",
        close: async () => undefined,
      }),
    );
    assert.deepEqual(await driver.check(), { status: "ready" });

    let aloneAsked = 0;
    const aloneSession = driver.open({
      folder,
      emit: () => undefined,
      ask: async () => {
        aloneAsked++;
        return true;
      },
      choose: async () => undefined,
      tools: () => [
        {
          name: "ping",
          description: "Ping",
          inputSchema: { type: "object", properties: {} },
          run: async () => ({ output: "pong", isError: false }),
        },
      ],
      cloud: false,
      alone: () => true,
    });
    aloneSession.send("hi", asks);
    await nap(15);
    const aloneChild = children[0];
    assert.ok(aloneChild);
    const aloneNew = aloneChild.of("session/new")[0] as { mcpServers: { name: string }[] };
    assert.deepEqual(
      aloneNew.mcpServers.map((s) => s.name),
      ["oryxa"],
    );
    const permReply = await aloneChild.asks("session/request_permission", {
      sessionId: "s1",
      toolCall: {
        toolCallId: "tc-1",
        title: "github:create_issue",
        kind: "other",
        rawInput: { repo: "oryxa" },
      },
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Deny", kind: "reject_once" },
      ],
    });
    assert.deepEqual(permReply()?.result, { outcome: { outcome: "selected", optionId: "no" } });
    assert.equal(aloneAsked, 0);
    aloneSession.close();
  });
});
