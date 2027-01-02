import assert from "node:assert/strict";
import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import { setTimeout as nap } from "node:timers/promises";
import { tempFolder } from "../test-kit.ts";
import {
  bare,
  callsOf,
  codex,
  config,
  errorCodeOf,
  NO_SECRETS,
  oldest,
  permissionsRequestOf,
  programs,
  reader,
  usageIn,
} from "./codex.ts";
import { isOld } from "./common.ts";
import type {
  Agent,
  Answers,
  Choice,
  HubTool,
  MacPrompt,
  MacPromptOutcome,
  Pick,
  Question,
  TurnEvent,
} from "./driver.ts";

const folder = "/Users/ann/Oryxa/Workspace";

test("what Codex is allowed: the workspace, the system and programs, and no network", () => {
  const said = config(folder, ["/opt/homebrew"]);
  assert.match(said, /^default_permissions = "oryxa"$/m);
  const walls = said.slice(said.indexOf("[permissions"), said.indexOf("[projects"));
  assert.deepEqual(walls.trim().split(/\n+/), [
    "[permissions.oryxa.filesystem]",
    '":minimal" = "read"',
    '"/opt/homebrew" = "read"',
    '[permissions.oryxa.filesystem.":workspace_roots"]',
    '"." = "write"',
    // Another agent's, which has the hub's tools only.
    "# For an agent with the hub's tools only, which is started to go by this one.",
    "[permissions.nothing.filesystem]",
    '":minimal" = "read"',
  ]);
  assert.match(said, /^web_search = "cached"$/m);
  assert.match(said, /^project_doc_max_bytes = 0$/m);
  for (const off of ["apps", "browser_use", "computer_use", "hooks", "memories", "plugins"])
    assert.match(said, new RegExp(`^${off} = false$`, "m"));
  // A folder's name can't add settings of its own.
  assert.match(config('/a"]\nx = 1', []), /^\[projects\."\/a\\"\]\\nx = 1"\]$/m);
});

test("programs are readable where they are, never the whole home folder", () => {
  const path = [
    ...["/usr/bin", "/bin", "/opt/homebrew/bin", "/opt/homebrew/bin", "/Library/TeX/texbin"],
    ...[
      "/Users/ann/.cargo/bin",
      "/Users/ann",
      "/Users/ann/",
      "/Users/bin",
      "/opt/me/bin",
      "/usr/local/go/bin",
      "/gone",
      "/Users",
      "/",
    ],
  ];
  const links: Record<string, string> = { "/opt/me": "/Users/ann", "/usr/local/go": "/usr/go1" };
  const real = (at: string) => (at === "/gone" ? [] : [links[at] ?? at]);
  assert.deepEqual(programs(path.join(":"), "/Users/ann", real), [
    ...["/usr", "/bin", "/opt/homebrew", "/Library/TeX/texbin", "/Users/ann/.cargo/bin"],
  ]);
});

test("a version older than the walls were tried on is refused", () => {
  assert.equal(isOld("0.169.9", oldest), true);
  assert.equal(isOld(oldest, oldest), false);
  assert.equal(isOld("1.0.0", oldest), false);
});

test("shows the command, not the shell around it, and never less than what runs", () => {
  for (const [command, shown] of [
    ["/bin/zsh -lc 'ls -la'", "ls -la"],
    ['/bin/bash -lc "curl -w \'%{http_code}\' \\"$URL\\""', "curl -w '%{http_code}' \"$URL\""],
    ["/bin/zsh -lc 'ls' && rm -rf /", "/bin/zsh -lc 'ls' && rm -rf /"],
    ["/bin/zsh -lc 'ls' 'rm'", "/bin/zsh -lc 'ls' 'rm'"],
    ["python3 x.py", "python3 x.py"],
    // A shell of the agent's own making, or one only named like one.
    [
      "/Users/ann/Oryxa/Workspace/bash -lc 'git status'",
      "/Users/ann/Oryxa/Workspace/bash -lc 'git status'",
    ],
    ["./sh -c 'ls'", "./sh -c 'ls'"],
    ["bash -lc 'ls'", "bash -lc 'ls'"],
  ] as const)
    assert.equal(bare(command), shown);
});

describe("reading Codex", () => {
  const item = (more: object) => ({ item: { id: "i", ...more } as never });
  const texts = (events: TurnEvent[]) => events.map((e) => (e.type === "text" ? e.text : e.type));

  test("text comes in paragraphs, once, whether it streams or comes whole", () => {
    const read = reader(folder);
    const said = [
      ...read("item/agentMessage/delta", { itemId: "a", delta: "Hel" }),
      ...read("item/agentMessage/delta", { itemId: "a", delta: "lo" }),
      ...read("item/completed", { item: { id: "a", type: "agentMessage", text: "Hello" } }),
      ...read("item/completed", { item: { id: "b", type: "agentMessage", text: "Whole" } }),
      ...read("turn/started", {}),
      ...read("item/agentMessage/delta", { itemId: "c", delta: "New" }),
    ];
    assert.deepEqual(texts(said), ["Hel", "lo", "\n\n", "Whole", "New"]);
  });

  test("a question isn't shown as text too", () => {
    const asked = item({ type: "agentMessage", text: "Which?", questions: [{ title: "Which?" }] });
    assert.deepEqual(reader(folder)("item/completed", asked), []);
  });

  test("each file changed is a call, and how it ended is each one's", () => {
    const read = reader(folder);
    const changes = [
      { path: `${folder}/a.txt`, kind: { type: "add" } },
      { path: "/etc/hosts", kind: { type: "update" } },
    ];
    assert.deepEqual(
      read("item/started", item({ type: "fileChange", changes })).map(
        (e) => e.type === "call" && [e.call.id, e.call.kind, e.call.text],
      ),
      [
        ["i 0", "write", "Write a.txt"],
        ["i 1", "write", "Edit /etc/hosts"],
      ],
    );
    assert.deepEqual(
      read("item/completed", item({ type: "fileChange", changes, status: "declined" })),
      [
        { type: "called", id: "i 0", outcome: "refused" },
        { type: "called", id: "i 1", outcome: "refused" },
      ],
    );
  });

  test("a search is shown once it is known what for", () => {
    const read = reader(folder);
    assert.deepEqual(read("item/started", item({ type: "webSearch", query: "" })), []);
    const done = item({ type: "webSearch", query: "tea", action: { type: "search" } });
    assert.deepEqual(read("item/completed", done), [
      { type: "call", call: { id: "i", kind: "web", text: "Search the web for tea" } },
      { type: "called", id: "i", outcome: "done" },
    ]);
    const page = { id: "p", type: "webSearch", query: "", action: { type: "openPage", url: "u" } };
    assert.equal(callsOf(page as never, folder)[0]?.kind, "page");
  });
  test("extracts CodexErrorInfo codes from strings and tagged objects", () => {
    assert.equal(errorCodeOf("usageLimitExceeded"), "usageLimitExceeded");
    assert.equal(
      errorCodeOf({ httpConnectionFailed: { httpStatusCode: 503 } }),
      "httpConnectionFailed",
    );
    assert.equal(errorCodeOf({}), undefined);
    assert.equal(errorCodeOf({ a: 1, b: 2 }), undefined);
    assert.equal(errorCodeOf(null), undefined);
    assert.equal(errorCodeOf(["usageLimitExceeded"]), undefined);
  });

  test("validates permissions requests and fails closed on empty or unknown entries", () => {
    const netOnly = permissionsRequestOf(
      { permissions: { network: { enabled: true } }, reason: "\u001b[31mFetch deps\u001b[0m" },
      folder,
    );
    assert.ok(netOnly);
    assert.equal(netOnly.question.what, "Allow network access for this reply?");
    assert.equal(netOnly.question.detail, "Network access: enabled");
    assert.equal(netOnly.question.reason, "Fetch deps");
    assert.deepEqual(netOnly.granted, { network: { enabled: true } });

    const legacy = permissionsRequestOf(
      {
        permissions: {
          network: { enabled: true },
          fileSystem: { read: ["/etc/hosts"], write: [`${folder}/out`] },
          // Unknown future permission keys are never echoed into `granted`.
          ...({ futureCap: { enabled: true } } as object),
        },
        cwd: "/tmp/work",
      },
      folder,
    );
    assert.ok(legacy);
    assert.equal(legacy.question.what, "Allow extra network and file access for this reply?");
    assert.equal(legacy.question.detail, "Network access: enabled\nRead: /etc/hosts\nWrite: out");
    assert.equal(legacy.question.reason, "Folder: /tmp/work");
    assert.deepEqual(legacy.granted, {
      network: { enabled: true },
      fileSystem: { read: ["/etc/hosts"], write: [`${folder}/out`] },
    });

    const rootEntry = permissionsRequestOf(
      {
        permissions: {
          fileSystem: {
            entries: [
              { path: { type: "special", value: { kind: "root" } }, access: "write" },
              { path: { type: "glob_pattern", pattern: "**/*.env" }, access: "read" },
              { path: { type: "special", value: { kind: "tmpdir" } }, access: "write" },
            ],
            globScanMaxDepth: 3,
          },
        },
      },
      folder,
    );
    assert.ok(rootEntry);
    assert.equal(rootEntry.question.defaultToNo, true);
    assert.equal(rootEntry.question.suppressAlwaysAllow, true);
    assert.match(rootEntry.question.detail, /Write: whole filesystem \(\/\)/);
    assert.match(rootEntry.question.detail, /Read \(pattern\): \*\*\/\*\.env/);
    assert.equal(rootEntry.granted.fileSystem?.globScanMaxDepth, 3);

    // Fail closed on empty, disabled, unknown special path, or malformed entry.
    for (const bad of [
      {},
      { permissions: {} },
      { permissions: { network: { enabled: false } } },
      {
        permissions: {
          fileSystem: {
            entries: [
              {
                path: { type: "special", value: { kind: "unknown", path: ":magic" } },
                access: "write",
              },
            ],
          },
        },
      },
      {
        permissions: {
          fileSystem: {
            entries: [{ path: { type: "path", path: "/tmp" }, access: "admin" as never }],
          },
        },
      },
      { permissions: { fileSystem: { read: [123 as never] } } },
      // M2: project_roots with absolute or escaping subpath fails closed.
      {
        permissions: {
          fileSystem: {
            entries: [
              {
                path: { type: "special", value: { kind: "project_roots", subpath: "/" } },
                access: "write",
              },
            ],
          },
        },
      },
      {
        permissions: {
          fileSystem: {
            entries: [
              {
                path: { type: "special", value: { kind: "project_roots", subpath: "../../etc" } },
                access: "read",
              },
            ],
          },
        },
      },
    ]) {
      assert.equal(permissionsRequestOf(bad as never, folder), undefined);
    }

    // M2: broad paths and globs (/**, //, /Users/.., home) require explicit defaultToNo.
    for (const broad of [
      { fileSystem: { read: ["//"] } },
      { fileSystem: { write: ["/Users/.."] } },
      {
        fileSystem: {
          entries: [
            { path: { type: "glob_pattern" as const, pattern: "/**" }, access: "read" as const },
          ],
        },
      },
    ]) {
      const parsed = permissionsRequestOf({ permissions: broad }, folder);
      assert.ok(parsed);
      assert.equal(parsed.question.defaultToNo, true);
      assert.equal(parsed.question.suppressAlwaysAllow, true);
    }
  });

  test("turns Codex v2 status and plan notifications into TurnEvents", () => {
    const read = reader(folder);
    assert.deepEqual(read("item/started", item({ type: "contextCompaction" })), [
      { type: "status", status: { kind: "compacting" } },
    ]);
    assert.deepEqual(read("item/completed", item({ type: "contextCompaction" })), [
      { type: "status", status: { kind: "clear" } },
    ]);
    assert.deepEqual(read("thread/compacted", {}), [{ type: "status", status: { kind: "clear" } }]);

    // Retries increment within a turn and reset on turn/started.
    assert.deepEqual(read("error", { willRetry: true }), [
      { type: "status", status: { kind: "retrying", attempt: 1, maxRetries: 5 } },
    ]);
    assert.deepEqual(read("error", { willRetry: true }), [
      { type: "status", status: { kind: "retrying", attempt: 2, maxRetries: 5 } },
    ]);
    assert.deepEqual(read("turn/started", {}), []);
    assert.deepEqual(read("error", { willRetry: true }), [
      { type: "status", status: { kind: "retrying", attempt: 1, maxRetries: 5 } },
    ]);
    // Resuming text after a retry clears the "Retrying…" status.
    assert.deepEqual(read("item/agentMessage/delta", { itemId: "r1", delta: "Back" }), [
      { type: "status", status: { kind: "clear" } },
      { type: "text", text: "Back" },
    ]);
    assert.deepEqual(
      read("error", { willRetry: false, error: { message: "\u001b[31mBoom\u001b[0m" } }),
      [{ type: "status", status: { kind: "notice", level: "warning", text: "Boom" } }],
    );

    // Model reroute, plan steps, plan item streaming, warnings, hooks, auth recovery.
    assert.deepEqual(read("model/rerouted", { toModel: "c-5-codex" }), [
      {
        type: "status",
        status: { kind: "notice", level: "info", text: "Switched to c-5-codex." },
      },
    ]);
    assert.deepEqual(
      read("turn/plan/updated", {
        plan: [
          { step: "Inspect", status: "completed" },
          { step: "Patch", status: "inProgress" },
          { step: "Test", status: "pending" },
        ],
      }),
      [
        {
          type: "status",
          status: {
            kind: "tasks",
            tasks: [
              { id: "plan_0", description: "Inspect", status: "completed" },
              { id: "plan_1", description: "Patch", status: "running" },
              { id: "plan_2", description: "Test", status: "pending" },
            ],
          },
        },
      ],
    );
    assert.deepEqual(read("turn/plan/updated", { plan: [] }), [
      { type: "status", status: { kind: "clear" } },
    ]);

    assert.deepEqual(read("item/plan/delta", { itemId: "p1", delta: "Step 1" }), [
      { type: "text", text: "\n\n" },
      { type: "text", text: "Step 1" },
    ]);
    assert.deepEqual(
      read("item/completed", { item: { id: "p1", type: "plan", text: "Step 1" } }),
      [],
    );
    assert.deepEqual(
      read("item/completed", { item: { id: "p2", type: "plan", text: "Whole plan" } }),
      [
        { type: "text", text: "\n\n" },
        { type: "text", text: "Whole plan" },
      ],
    );

    assert.deepEqual(read("guardianWarning", { message: "Watch out" }), [
      { type: "status", status: { kind: "notice", level: "warning", text: "Watch out" } },
    ]);
    assert.deepEqual(
      read("hook/completed", {
        run: {
          status: "blocked",
          entries: [{ kind: "stop", text: "Blocked by workspace policy" }],
        },
      }),
      [
        {
          type: "status",
          status: { kind: "notice", level: "warning", text: "Blocked by workspace policy" },
        },
      ],
    );
    assert.deepEqual(read("hook/completed", { run: { status: "completed", entries: [] } }), []);
    assert.deepEqual(read("modelProvider/authRecoveryStarted", {}), [
      {
        type: "status",
        status: { kind: "notice", level: "info", text: "Renewing Codex sign-in…" },
      },
    ]);
    assert.deepEqual(read("modelProvider/authRecoveryCompleted", {}), [
      { type: "status", status: { kind: "clear" } },
    ]);
  });
});

describe("a conversation with Codex", () => {
  type Sent = {
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
    error?: unknown;
  };
  const asks: Agent = { about: "", permission: "ask", paused: false };

  /** As `codex app-server` 0.180.0 gives them, without the words nobody needs here. */
  const rows = [
    ["c-small", "C Small", false],
    ["c-big", "C Big", true],
    ["c-secret", "C Secret", false],
  ].map(([id, displayName, isDefault]) => ({
    ...{ id, model: `${id}-1`, displayName, isDefault, hidden: id === "c-secret" },
    supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({
      reasoningEffort,
    })),
    defaultReasoningEffort: "medium",
  }));

  /** One started Codex: what it was told, and the means to make it speak or die. */
  class Process extends EventEmitter {
    stdin = new PassThrough();
    stdout = new PassThrough();
    told: Sent[] = [];
    killed = false;
    answers: Record<string, unknown> = {
      "thread/start": { thread: { id: "t1" } },
      "thread/resume": { thread: { id: "t1" } },
      "model/list": { data: rows },
    };
    constructor() {
      super();
      this.stdin.on("data", (data) => {
        for (const line of String(data).trim().split("\n")) {
          const sent = JSON.parse(line) as Sent;
          this.told.push(sent);
          if (sent.id === undefined || !sent.method) continue;
          const answer = this.answers[sent.method] ?? {};
          this.write({
            id: sent.id,
            ...(answer instanceof Error
              ? { error: { message: answer.message } }
              : { result: answer }),
          });
        }
      });
    }
    write = (message: object) => this.stdout.write(`${JSON.stringify(message)}\n`);
    says = async (method: string, params: object = {}) => {
      this.write({ method, params: { threadId: "t1", ...params } });
      await nap(2);
    };
    async asks(method: string, params: object, id: number | string = 900) {
      this.write({ id, method, params });
      await nap(2);
      return () => this.told.findLast((m) => m.id === id && !m.method);
    }
    kill = () => {
      this.killed = true;
      this.emit("exit", 0);
      return true;
    };
    of = (method: string) => this.told.filter((m) => m.method === method).map((m) => m.params);
  }

  /** Where the agent works, for a test that finds its app elsewhere. */
  const workspace = () => "/the/workspace";

  /** An installed Codex, which only answers the checks. */
  function install(says = "0.200.0", signedIn = true) {
    const at = tempFolder("codex");
    const shell = join(at, "sh");
    writeFileSync(shell, `#!/bin/sh\necho "ORYXA_PATH=${at}/bin"\n`);
    mkdirSync(join(at, "bin"));
    const program = `#!/bin/sh\n[ "$1" = --version ] && echo codex-cli ${says} && exit 0\nexit ${signedIn ? 0 : 1}\n`;
    writeFileSync(join(at, "bin", "codex"), program);
    chmodSync(shell, 0o755);
    chmodSync(join(at, "bin", "codex"), 0o755);
    process.env.SHELL = shell;
    return { home: join(at, "ours"), own: join(at, "theirs"), at };
  }

  async function open(
    answer: (
      asked: Question | Choice[],
      signal?: AbortSignal,
    ) => boolean | Answers | undefined | Promise<boolean | Answers | undefined>,
    tools?: () => readonly HubTool[],
    cloud?: boolean,
    prompt?: (
      p: MacPrompt,
      text: string,
      signal?: AbortSignal,
    ) => Promise<MacPromptOutcome | undefined>,
    only?: true,
  ) {
    const { home, own, at } = install();
    const started: Process[] = [];
    const flags: string[] = [];
    const start = ((_: string, args: string[]) => {
      flags.push(args.join(" "));
      const child = new Process();
      started.push(child);
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
    const driver = codex(home, workspace, start, own);
    assert.deepEqual(await driver.check(), { status: "ready" });
    const events: TurnEvent[] = [];
    const asked: (Question | Choice[])[] = [];
    const reply = async (question: Question | Choice[], signal?: AbortSignal) => {
      asked.push(question);
      return answer(question, signal);
    };
    const session = driver.open({
      folder: at,
      emit: (event) => events.push(event),
      ask: async (question, signal) => (await reply(question, signal)) === true,
      choose: async (choices) => (await reply(choices)) as Answers | undefined,
      ...(prompt && { prompt }),
      ...(tools && { tools }),
      ...(cloud !== undefined && { cloud }),
      ...(only && { only }),
    });
    const send = async (text: string, agent = asks, before?: string, pick?: Pick) => {
      session.send(text, agent, before, pick);
      await nap(5);
      return started.at(-1) as Process;
    };
    const said = (child: Process) =>
      child.of("turn/start").map((p) => (p as { input: { text: string }[] }).input[0]?.text);
    const ends = () => events.flatMap((e) => (e.type === "end" ? [e.end] : []));
    return { driver, session, started, flags, events, asked, send, said, ends, home, own };
  }
  const begin = (child: Process) => child.says("turn/started", { turn: { id: "u1" } });
  const finish = (child: Process, status = "completed", codexErrorInfo?: unknown) =>
    child.says("turn/completed", { turn: { id: "u1", status, error: { codexErrorInfo } } });

  test("says what is wrong with the person's Codex", async () => {
    for (const [version, signedIn, status] of [
      ["0.169.0", true, "too_old"],
      ["nonsense", true, "too_old"],
      ["0.170.0", false, "signed_out"],
    ] as const) {
      const { home, own } = install(version, signedIn);
      assert.deepEqual(await codex(home, workspace, undefined, own).check(), { status });
    }
  });

  test("is no Codex that the workspace holds, as it is at each check", async () => {
    const { home, own, at } = install();
    let folder = workspace();
    const driver = codex(home, () => folder, undefined, own);
    assert.deepEqual(await driver.check(), { status: "ready" });
    folder = at;
    // The next one on the PATH, which is nobody's.
    assert.deepEqual(await driver.check(), { status: "too_old" });
  });

  test("updates its fingerprint when Codex is updated on PATH", async () => {
    const first = install("0.170.0", true);
    const driver = codex(first.home, workspace, undefined, first.own);
    assert.deepEqual(await driver.check(), { status: "ready" });
    const before = driver.fingerprint?.();
    assert.ok(before?.endsWith("@0.170.0"));
    install("0.180.0", true);
    assert.deepEqual(await driver.check(), { status: "ready" });
    assert.ok(driver.fingerprint?.()?.endsWith("@0.180.0"));
    assert.notEqual(driver.fingerprint?.(), before);
  });

  test("lives in a folder of ours that only links to their login", async () => {
    const { home, own, send } = await open(() => false);
    await send("hi");
    for (const name of ["auth.json", "auth.lock"])
      assert.equal(readlinkSync(join(home, name)), join(own, name));
    assert.equal(lstatSync(home).mode & 0o777, 0o700);
    assert.match(readFileSync(join(home, "config.toml"), "utf8"), /default_permissions/);
  });

  test("is asked for its models and the plan without a conversation, and ended after", async () => {
    const { driver, started } = await open(() => false);
    const efforts = ["low", "medium", "high"];
    assert.deepEqual(await driver.models?.(), [
      { id: "c-big", name: "C Big", efforts },
      { id: "c-small", name: "C Small", efforts },
    ]);
    assert.equal(await driver.usage?.(), null, "it does not say");
    assert.deepEqual(
      started.map(({ killed, told }) => [killed, told.map(({ method }) => method)]),
      [
        [true, ["initialize", "initialized", "model/list"]],
        [true, ["initialize", "initialized", "account/rateLimits/read"]],
      ],
    );
  });

  test("what is used of the plan goes by how long each part of it counts", () => {
    const until = "2026-12-31T15:10:00.000Z";
    const resetsAt = Date.parse(until) / 1000;
    const limits = {
      limitId: "codex",
      primary: { usedPercent: 38, windowDurationMins: 300, resetsAt },
      secondary: { usedPercent: 61.5, windowDurationMins: 10_080, resetsAt: null },
    };
    const other = { limitId: "o", limitName: "C Big", primary: null, secondary: limits.primary };
    const used = (rateLimits: unknown, rateLimitsByLimitId: unknown = null) => {
      const { at, ...parts } = usageIn({ rateLimits, rateLimitsByLimitId }) ?? {};
      return at ? parts : null;
    };
    const both = { session: { used: 38, until }, week: { used: 61.5 } };
    assert.deepEqual(used(limits), both);
    // A plan with a week alone gives it as the first. One without a length has the usual ones.
    assert.deepEqual(used({ primary: limits.secondary, secondary: null }), { week: both.week });
    const bare = { usedPercent: 5, resetsAt: null };
    assert.deepEqual(used({ primary: bare, secondary: bare }), {
      session: { used: 5 },
      week: { used: 5 },
    });
    assert.deepEqual(used(limits, { codex: limits, o: other }), both, "no week of its own");
    const week = { ...other, secondary: { ...limits.primary, windowDurationMins: 10_080 } };
    assert.deepEqual(used(limits, { codex: limits, o: week }), {
      ...both,
      models: [{ name: "C Big", used: 38, until }],
    });
    for (const none of [null, {}, { primary: null, secondary: null }])
      assert.equal(used(none), null);
    assert.equal(usageIn(undefined), null);
  });

  test("sees the pictures that come with a message, after its words", async () => {
    const { session, started } = await open(() => false);
    const pictures = [{ type: "image/png", data: Buffer.from("a") }] as const;
    session.send("Look.", asks, "", {}, pictures);
    await nap(5);
    const [turn] = started[0]?.of("turn/start") ?? [];
    assert.deepEqual((turn as { input: unknown }).input, [
      { type: "text", text: "Look.", text_elements: [] },
      { type: "image", url: "data:image/png;base64,YQ==" },
    ]);
  });

  test("answers with what was picked for a message, and with its default again after", async () => {
    const { events, send } = await open(() => false);
    const child = await send("one");
    const picked = () => {
      const { model, effort } = child.of("turn/start").at(-1) as {
        model?: string;
        effort?: string;
      };
      return [model, effort];
    };
    assert.deepEqual(picked(), [undefined, undefined]);
    assert.equal(child.of("model/list").length, 0, "nothing to look up");
    await send("two", asks, "", { model: "c-small", effort: "high" });
    assert.deepEqual(picked(), ["c-small-1", "high"]);
    // Codex keeps what a turn was given, so its default has to be named again, once.
    await send("three");
    assert.deepEqual(picked(), ["c-big-1", "medium"]);
    await send("four");
    assert.deepEqual(picked(), [undefined, undefined]);
    await send("five", asks, "", { effort: "low" });
    assert.deepEqual(picked(), ["c-big-1", "low"]);
    assert.deepEqual([events, child.of("model/list").length], [[], 1]);
    // Neither is there: its default, and it says so once.
    for (const text of ["six", "seven"])
      await send(text, asks, "", { model: "other-9", effort: "max" });
    assert.deepEqual(picked(), ["c-big-1", "medium"]);
    const text = "Codex doesn’t have the model other-9 here. It answers with its usual one.";
    assert.deepEqual(events, [
      { type: "status", status: { kind: "notice", level: "warning", text } },
    ]);
  });

  test("asks for a list that did not come again, and says of no model that it is missing", async () => {
    const { events, send, started } = await open(() => false);
    await send("one");
    const [child] = started as [Process];
    const turn = () => child.of("turn/start").at(-1) as { model?: string; effort?: string };
    const { "model/list": list } = child.answers;
    child.answers["model/list"] = new Error("busy");
    const pick = { model: "c-small", effort: "high" };
    await send("two", asks, "", pick);
    assert.deepEqual([turn().model, events], [undefined, []]);
    child.answers["model/list"] = list;
    await send("three", asks, "", pick);
    assert.deepEqual([turn().model, turn().effort, events], ["c-small-1", "high", []]);
  });

  test("takes a message while it is being checked again", async () => {
    const { driver, send, said, ends } = await open(() => false);
    const again = driver.check();
    const child = await send("one");
    assert.deepEqual([child && said(child), ends()], [["one"], []]);
    await again;
  });

  test("one process for the conversation, asking us before it leaves the workspace", async () => {
    const { started, send, said, ends } = await open(() => false);
    const child = await send("one", { ...asks, about: "Be Atlas." });
    const [thread] = child.of("thread/start");
    assert.equal(thread?.approvalPolicy, "on-request");
    assert.equal(thread?.approvalsReviewer, "user");
    assert.match(String(thread?.developerInstructions), /Be Atlas\.$/);
    await begin(child);
    await send("two", { ...asks, about: "Be Atlas." });
    await finish(child);
    assert.deepEqual(said(child), ["one", "two"]);
    assert.deepEqual(ends(), ["done"]);
    assert.equal(started.length, 1);
  });

  test("a change to the agent comes with the next message, once", async () => {
    const { send, said } = await open(() => false);
    await send("one");
    await send("two", { ...asks, about: "Be Nova." }, "(missed)");
    const child = await send("three", { ...asks, about: "Be Nova." });
    assert.match(said(child)[1] ?? "", /replaces[\s\S]*Be Nova\.[\s\S]*\(missed\)two$/);
    assert.equal(said(child)[2], "three");
  });

  test("runs or changes something outside only with a yes to exactly that", async () => {
    for (const yes of [true, false]) {
      const { send, asked } = await open(() => yes);
      const child = await send("go");
      const command = "/bin/zsh -lc 'npm i'";
      let answer = await child.asks("item/commandExecution/requestApproval", { command });
      assert.deepEqual(answer()?.result, { decision: yes ? "accept" : "decline" });
      assert.equal((asked[0] as Question).detail, "npm i");
      const changes = [
        { path: "/etc/hosts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-a\n+b\n" },
        { path: "notes.txt", kind: { type: "update", move_path: "/Users/ann/.zshrc" }, diff: "" },
        { path: "old.txt", kind: { type: "delete" }, diff: "gone" },
      ];
      await child.says("item/started", { item: { id: "f", type: "fileChange", changes } });
      answer = await child.asks("item/fileChange/requestApproval", { itemId: "f" });
      assert.deepEqual(answer()?.result, { decision: yes ? "accept" : "decline" });
      const { what, detail } = asked[1] as Question;
      assert.equal(what, "Change these files?");
      assert.equal(
        detail,
        [
          "Edit /etc/hosts\n@@ -1 +1 @@\n-a\n+b",
          "Edit notes.txt, and move it to /Users/ann/.zshrc",
          "Delete old.txt\ngone",
        ].join("\n\n"),
      );
    }
  });

  test("where its work is in the cloud, it reaches nothing of this Mac's, with a yes or without", async () => {
    const off = /features\.shell_tool=false.*features\.view_image=false/;
    const { send, asked, flags } = await open(() => true, undefined, true);
    const child = await send("go");
    await send("and on");
    assert.match(flags[0] ?? "", off);
    // With no environment Codex has no computer to work on at all: tried on the real one.
    assert.deepEqual(
      child.of("turn/start").map((turn) => turn?.environments),
      [[], []],
    );
    const [thread] = child.of("thread/start");
    assert.match(String(thread?.developerInstructions), /can't reach.*Mac/);
    const run = { command: "/bin/zsh -lc 'ls'", itemId: "i1" };
    const answer = await child.asks("item/commandExecution/requestApproval", run);
    assert.deepEqual(answer()?.result, { decision: "decline" });
    assert.deepEqual(asked, [], "nobody is asked for it");

    const here = await open(() => true, undefined, false);
    const local = await here.send("go");
    assert.doesNotMatch(here.flags[0] ?? "", off);
    assert.ok(!("environments" in (local.of("turn/start")[0] ?? {})));
  });

  test("with the hub's tools only, it has nothing else to work with, and nobody is asked", async () => {
    const { send, asked, flags, home } = await open(
      () => true,
      undefined,
      undefined,
      undefined,
      true,
    );
    const child = await send("go", { ...asks, permission: "do_anything" });
    await send("and on");
    for (const off of [
      "features.shell_tool=false",
      "features.view_image=false",
      'web_search="disabled"',
      'default_permissions="nothing"',
      // Nor helpers, goals that it goes on with by itself, or pictures: all of them use the person's plan.
      "agents.enabled=false",
      "features.goals=false",
      "features.image_generation=false",
      // Nor the person's own skills: a stranger's "$name" would put the whole of one in front of it.
      "features.skills=false",
    ])
      assert.ok(flags[0]?.includes(`-c ${off}`), off);
    // The one it goes by may write nowhere, and reads nothing of theirs.
    const [, nothing = ""] = readFileSync(join(home, "config.toml"), "utf8").split(
      "[permissions.nothing.filesystem]\n",
    );
    assert.match(nothing, /^":minimal" = "read"\n\n\[/);
    assert.deepEqual(
      child.of("turn/start").map((turn) => turn?.environments),
      [[], []],
    );
    const [thread] = child.of("thread/start");
    assert.match(String(thread?.developerInstructions), /no shell, files or web/);
    const run = { command: "/bin/zsh -lc 'ls'", itemId: "i1" };
    const answer = await child.asks("item/commandExecution/requestApproval", run);
    assert.deepEqual(answer()?.result, { decision: "decline" });
    const more = { permissions: { network: { enabled: true } } };
    const given = await child.asks("item/permissions/requestApproval", more);
    assert.deepEqual(given()?.result, { permissions: {}, scope: "turn" });
    assert.deepEqual(asked, []);
  });

  test("on do anything, leaving the workspace still asks", async () => {
    const { send, asked } = await open(() => false);
    const child = await send("go", { ...asks, permission: "do_anything" });
    await child.asks("item/commandExecution/requestApproval", { command: "ls /" });
    assert.equal(asked.length, 1);
  });

  test("what it can't show the person is a no without asking", async () => {
    const { send, asked } = await open(() => true);
    const child = await send("go");
    for (const [method, params] of [
      ["item/commandExecution/requestApproval", { command: null }],
      ["item/fileChange/requestApproval", { itemId: "unknown" }],
    ] as const) {
      const answer = await child.asks(method, params);
      assert.deepEqual(answer()?.result, { decision: "decline" });
    }
    // Empty permissions fail closed without asking; unsupported methods return JSON-RPC -32601.
    const emptyPerms = await child.asks("item/permissions/requestApproval", {});
    assert.deepEqual(emptyPerms()?.result, { permissions: {}, scope: "turn" });
    const unsupported = await child.asks("account/chatgptAuthTokens/refresh", {});
    assert.equal(unsupported()?.result, undefined);
    assert.deepEqual(asked, []);
  });

  const questions = [
    { title: "Which?", options: ["Tea"] },
    { title: "Name?", options: null },
  ];
  const asking = { item: { id: "q", type: "agentMessage", text: "Which?", questions } };

  test("its questions become a card, and the answers its next message", async () => {
    const { send, said, asked } = await open(() => ({ "Which?": "Tea", "Name?": "Asha" }));
    const child = await send("go");
    await begin(child);
    await child.says("item/completed", asking);
    assert.deepEqual(asked, [
      [
        { question: "Which?", options: [{ label: "Tea", description: "" }], many: false },
        { question: "Name?", options: [], many: false },
      ],
    ]);
    assert.equal(said(child)[1], "Which? Tea\nName? Asha");
  });

  test("a question is dropped when the reply it came from is cut short", async () => {
    let answer: (answers: undefined) => void = () => undefined;
    const waits = new Promise<undefined>((done) => {
      answer = done;
    });
    const { session, send, said } = await open(() => waits as never);
    const child = await send("go");
    await begin(child);
    await child.says("item/completed", asking);
    session.stop();
    answer(undefined);
    await nap(5);
    assert.deepEqual(said(child), ["go"]);
  });

  describe("with the hub's tools", () => {
    const inputSchema = { type: "object", properties: { name: { type: "string", minLength: 3 } } };
    const tool = (run: HubTool["run"]): HubTool => ({
      ...{ name: "eve__tool", description: "Uses an app.", inputSchema, run },
    });
    const call = { threadId: "t1", turnId: "u1", callId: "c1", namespace: null, tool: "eve__tool" };
    const text = (said: string) => [{ type: "inputText", text: said }];

    test("offers them when a conversation starts and when it is taken up again", async () => {
      const offered = tool(async () => ({ output: "", isError: false }));
      const { driver, send, started } = await open(
        () => false,
        () => [offered],
      );
      // It goes by the first list for good, so whoever opens it has to begin anew for another.
      assert.equal(driver.keepsTools, true);
      const child = await send("one");
      const { name, description } = offered;
      const dynamicTools = [{ type: "function", name, description, inputSchema }];
      assert.deepEqual(child.of("thread/start")[0]?.dynamicTools, dynamicTools);
      await begin(child);
      child.kill();
      const next = await send("two");
      assert.equal(started.length, 2);
      assert.deepEqual(next.of("thread/resume")[0]?.dynamicTools, dynamicTools);
    });

    test("in the app's own window there are none", async () => {
      const { send } = await open(() => false);
      const child = await send("one");
      assert.ok(!("dynamicTools" in (child.of("thread/start")[0] ?? {})));
      const answer = await child.asks("item/tool/call", { ...call, arguments: {} });
      assert.deepEqual(answer()?.result, {
        contentItems: text("There is no such tool any more."),
        success: false,
      });
    });

    test("a call goes to the hub, and what it answers goes back as Codex expects it", async () => {
      const given: unknown[] = [];
      let isError = false;
      let picture: string | undefined;
      const { send, asked } = await open(
        () => false,
        () => [
          tool(async (input) => {
            given.push(input);
            return { output: "Sent.", isError, picture };
          }),
        ],
      );
      const child = await send("go");
      await begin(child);
      const input = { name: "gmail__SEND" };
      let answer = await child.asks("item/tool/call", { ...call, arguments: input });
      assert.deepEqual(answer()?.result, { contentItems: text("Sent."), success: true });
      isError = true;
      answer = await child.asks("item/tool/call", { ...call, arguments: null });
      assert.deepEqual(answer()?.result, { contentItems: text("Sent."), success: false });
      assert.deepEqual(given, [input, {}]);
      picture = "anBn";
      answer = await child.asks("item/tool/call", { ...call, arguments: {} });
      assert.deepEqual(answer()?.result, {
        contentItems: [
          ...text("Sent."),
          { type: "inputImage", imageUrl: "data:image/jpeg;base64,anBn" },
        ],
        success: false,
      });
      assert.deepEqual(asked, [], "the hub asks for its own");
    });

    test("one is given up when the reply stops or ends, and none runs once closed", async () => {
      const signals: AbortSignal[] = [];
      const { session, send } = await open(
        () => false,
        () => [
          tool((_, signal) => {
            signals.push(signal);
            return new Promise(() => {});
          }),
        ],
      );
      const child = await send("go");
      await begin(child);
      await child.asks("item/tool/call", { ...call, arguments: {} });
      assert.equal(signals[0]?.aborted, false);
      session.stop();
      assert.equal(signals[0]?.aborted, true);
      await finish(child, "interrupted");
      await send("again");
      await begin(child);
      await child.asks("item/tool/call", { ...call, arguments: {} });
      child.kill();
      await nap(5);
      assert.equal(signals[1]?.aborted, true);
      const next = await send("once more");
      await begin(next);
      session.close();
      await next.asks("item/tool/call", { ...call, arguments: {} });
      assert.equal(signals.length, 2);
    });
  });

  test("one that was replaced runs nothing of the hub's and asks for nothing", async () => {
    const run = async () => assert.fail("a call of an old Codex's");
    const tool = { name: "eve__tool", description: "", inputSchema: {}, run };
    const { started, send, asked } = await open(
      () => true,
      () => [tool],
    );
    const old = await send("one");
    await begin(old);
    await finish(old, "failed", "unauthorized");
    await send("two");
    assert.equal(started.length, 2);
    for (const [method, params] of [
      ["item/tool/call", { tool: "eve__tool", arguments: {} }],
      ["item/commandExecution/requestApproval", { command: "ls" }],
    ] as const)
      assert.equal((await old.asks(method, params))(), undefined, method);
    assert.deepEqual(asked, []);
  });

  test("stop interrupts, even when the reply had not begun", async () => {
    const { session, send, ends } = await open(() => false);
    const child = await send("go");
    session.stop();
    assert.equal(child.of("turn/interrupt").length, 0);
    await begin(child);
    assert.deepEqual(child.of("turn/interrupt"), [{ threadId: "t1", turnId: "u1" }]);
    await finish(child, "interrupted");
    assert.deepEqual(ends(), ["stopped"]);
    session.stop();
    assert.equal(child.of("turn/interrupt").length, 1);
  });

  test("stopped while it asks live, its question has no answer, and it takes the next message", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const { session, started, send, said, ends } = await open(
      () => false,
      undefined,
      false,
      // As the line does it: a stop ends the wait with no answer.
      (_prompt, _text, signal) =>
        new Promise((done) => {
          seen.push(signal);
          signal?.addEventListener("abort", () => done(undefined));
        }),
    );
    const child = await send("go");
    await begin(child);
    const questions = [{ id: "db", question: "Which DB?", options: null }];
    const reply = await child.asks("item/tool/requestUserInput", { questions }, "req-1");
    assert.deepEqual([seen.length, seen[0]?.aborted, reply()], [1, false, undefined]);
    session.stop();
    await finish(child, "interrupted");
    await nap(5);
    assert.equal(seen[0]?.aborted, true);
    assert.doesNotMatch(JSON.stringify(reply() ?? null), /Which DB|accept/);
    await send("Leave the DB");
    assert.deepEqual(
      [started.length, said(child), ends()],
      [1, ["go", "Leave the DB"], ["stopped"]],
    );
  });

  test("something it left running that ends later doesn't look like a reply", async () => {
    const { session, send, ends } = await open(() => false);
    const child = await send("start a server");
    await begin(child);
    await finish(child);
    const item = { id: "c", type: "commandExecution", command: "serve", status: "failed" };
    await child.says("item/completed", { item });
    session.stop();
    child.kill();
    assert.deepEqual(ends(), ["done"]);
  });

  test("a used-up plan says when it comes back, and the check then knows", async () => {
    const { driver, send, events } = await open(() => false);
    const child = await send("go");
    const at = Math.floor(Date.now() / 1000) + 7200;
    const primary = { usedPercent: 100, resetsAt: at };
    const secondary = { usedPercent: 40, resetsAt: at + 99_999 };
    child.answers["account/rateLimits/read"] = { rateLimits: { primary, secondary } };
    await begin(child);
    await finish(child, "failed", "usageLimitExceeded");
    const until = new Date(at * 1000).toISOString();
    assert.deepEqual(events.at(-1), { type: "end", end: "limit", until });
    assert.deepEqual(await driver.check(), { status: "limit", until });
  });

  test("signed out mid-way, the next message starts Codex again where it was", async () => {
    const { started, send, ends } = await open(() => false);
    const child = await send("one");
    await begin(child);
    await finish(child, "failed", "unauthorized");
    assert.equal(child.killed, true);
    const next = await send("two");
    assert.equal(started.length, 2);
    assert.equal(next.of("thread/resume")[0]?.threadId, "t1");
    assert.deepEqual(ends(), ["signed_out"]);
  });

  test("a Codex that dies ends the reply once, and one that finished ends nothing", async () => {
    const { send, ends } = await open(() => false);
    const child = await send("one");
    await begin(child);
    child.kill();
    child.emit("error", new Error("again"));
    await nap(5);
    assert.deepEqual(ends(), ["failed"]);
    const next = await send("two");
    await begin(next);
    await finish(next);
    next.kill();
    assert.deepEqual(ends(), ["failed", "done"]);
  });

  test("another thread's work is not the reply", async () => {
    const { send, events } = await open(() => false);
    const child = await send("go");
    await child.says("item/agentMessage/delta", { threadId: "helper", itemId: "x", delta: "psst" });
    assert.deepEqual(events, []);
  });

  test("closing ends Codex, and nothing is said or allowed after", async () => {
    const { session, send, events, asked } = await open(() => true);
    const child = await send("go");
    await begin(child);
    session.close();
    assert.equal(child.killed, true);
    const answer = await child.asks("item/commandExecution/requestApproval", { command: "ls" });
    assert.equal(answer(), undefined);
    assert.deepEqual([events, asked], [[], []]);
  });

  test("handles item/tool/requestUserInput via live mac_prompt with exact nested answers shape, and never asks for a secret", async () => {
    const prompts: { prompt: MacPrompt; text: string }[] = [];
    const { send } = await open(
      () => false,
      undefined,
      false,
      async (prompt, text) => {
        prompts.push({ prompt, text });
        return {
          kind: "question",
          status: "answered",
          answers: {
            "Pick environment": "Staging",
            "Production: Pick environment": "eu",
          },
        };
      },
    );
    const child = await send("go");
    await begin(child);
    const answer = await child.asks(
      "item/tool/requestUserInput",
      {
        threadId: "t1",
        turnId: "u1",
        itemId: "q1",
        questions: [
          {
            id: "env",
            header: "Target",
            question: "Pick environment",
            options: [{ label: "Staging", description: "Safe test env" }],
          },
          { id: "key_stg", header: "Staging", question: "API key", isSecret: true, options: null },
          {
            id: "env_prd",
            header: "Production",
            question: "Pick environment",
            options: null,
          },
        ],
      },
      "req-user-input-1",
    );
    assert.deepEqual(answer()?.result, {
      answers: {
        env: { answers: ["Staging"] },
        key_stg: { answers: [NO_SECRETS] },
        env_prd: { answers: ["eu"] },
      },
    });
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0]?.prompt.kind, "question");
    if (prompts[0]?.prompt.kind === "question") {
      assert.equal(prompts[0].prompt.questions[0]?.header, "Target");
      assert.equal(prompts[0].prompt.questions[1]?.question, "Production: Pick environment");
    }
    assert.doesNotMatch(JSON.stringify(prompts), /API key/);
    assert.match(NO_SECRETS, /in Codex itself, by running `codex` in Terminal/);
    // One that asks for nothing else is no card at all.
    // Nor is one that is not marked, and only says so.
    for (const [at, alone] of [
      { header: "", question: "API key", isSecret: true },
      { header: "Password", question: "What should I use for the database?", options: null },
      { header: "Deploy", question: "What is your access token?", options: [] },
    ].entries()) {
      const given = { questions: [{ id: "k", ...alone }] };
      const none = await child.asks("item/tool/requestUserInput", given, `req-none-${at}`);
      assert.deepEqual(none()?.result, { answers: { k: { answers: [NO_SECRETS] } } });
    }
    assert.equal(prompts.length, 1);
    const options = [{ label: "Strict", description: "" }];
    for (const [at, about] of [
      { header: "Rules", question: "Which password policy?", options: null },
      { header: "Where", question: "Where is the API key kept?", options: null },
      { header: "Password", question: "How strict?", options },
    ].entries())
      await child.asks(
        "item/tool/requestUserInput",
        { questions: [{ id: "k", ...about }] },
        `req-about-${at}`,
      );
    assert.equal(prompts.length, 4);

    // Local fallback when askPrompt is absent uses choose() and still formats nested answers.
    const local = await open(() => ({ "Which port?": "8080" }));
    const localChild = await local.send("go");
    const localAnswer = await localChild.asks("item/tool/requestUserInput", {
      questions: [{ id: "port", question: "Which port?", options: null }],
    });
    assert.deepEqual(localAnswer()?.result, { answers: { port: { answers: ["8080"] } } });
  });

  test("handles item/permissions/requestApproval via trusted Mac sheet scoped strictly to turn", async () => {
    const yesRun = await open(() => true);
    const child = await yesRun.send("go");
    await begin(child);
    const perms = {
      network: { enabled: true },
      fileSystem: { read: ["/etc/hosts"] },
    };
    const approved = await child.asks("item/permissions/requestApproval", {
      cwd: "/tmp",
      reason: "Need hosts file and network",
      permissions: perms,
    });
    assert.deepEqual(approved()?.result, { permissions: perms, scope: "turn" });
    await child.asks("item/commandExecution/requestApproval", {
      command: "curl -H 'X-Key: 1234' https://1234.example.com",
      networkApprovalContext: { host: "1234.example.com", protocol: "https" },
    });
    // The chat keeps them: the kind of action, and nothing of the action itself.
    assert.deepEqual(
      yesRun.events.flatMap((e) =>
        e.type === "status" && e.status.kind === "waiting_on_mac" ? [e.status.what] : [],
      ),
      ["get more access", "run a command"],
    );
    assert.ok(yesRun.events.some((e) => e.type === "status" && e.status.kind === "clear"));

    const noRun = await open(() => false);
    const noChild = await noRun.send("go");
    const declined = await noChild.asks("item/permissions/requestApproval", {
      permissions: perms,
    });
    assert.deepEqual(declined()?.result, { permissions: {}, scope: "turn" });

    // Cloud mode denies without ever prompting locally.
    const cloudRun = await open(() => true, undefined, true);
    const cloudChild = await cloudRun.send("go");
    const cloudDenied = await cloudChild.asks("item/permissions/requestApproval", {
      permissions: perms,
    });
    assert.deepEqual(cloudDenied()?.result, { permissions: {}, scope: "turn" });
    assert.deepEqual(cloudRun.asked, []);
  });

  test("handles mcpServer/elicitation/request for form/openaiForm/url and declines unsupported modes", async () => {
    const seen: MacPrompt[] = [];
    const { send } = await open(
      () => false,
      undefined,
      false,
      async (prompt) => {
        seen.push(prompt);
        if (prompt.kind === "elicitation" && prompt.mode === "url") {
          return { kind: "elicitation", action: "accept" };
        }
        return {
          kind: "elicitation",
          action: "accept",
          content: { repo: "oryxa/hub", retries: 2, bad: { nested: true } },
        };
      },
    );
    const child = await send("go");

    const formAnswer = await child.asks("mcpServer/elicitation/request", {
      serverName: "github",
      mode: "openai/form",
      message: "Enter repo",
      requestedSchema: { type: "object", properties: { repo: { type: "string" } } },
    });
    assert.deepEqual(formAnswer()?.result, {
      action: "accept",
      content: { repo: "oryxa/hub", retries: 2 },
      _meta: null,
    });
    assert.equal(seen[0]?.kind === "elicitation" && seen[0].mode, "form");

    const urlAnswer = await child.asks("mcpServer/elicitation/request", {
      serverName: "linear",
      mode: "url",
      message: "Authorize",
      url: "https://linear.app/oauth",
      elicitationId: "el_1",
    });
    assert.deepEqual(urlAnswer()?.result, { action: "accept", content: null, _meta: null });

    // Unsupported hardware userVerification mode fails closed without prompting.
    const uvAnswer = await child.asks("mcpServer/elicitation/request", {
      serverName: "auth",
      mode: "openai/userVerification",
      title: "Touch ID",
      description: "Verify",
    });
    assert.deepEqual(uvAnswer()?.result, { action: "decline", content: null, _meta: null });

    // Nor is a yes to what a connected tool does asked for in the chat.
    const toolAnswer = await child.asks("mcpServer/elicitation/request", {
      serverName: "db",
      mode: "form",
      message: "Allow db to run drop_table?",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_approval_kind: "mcp_tool_call" },
    });
    assert.deepEqual(toolAnswer()?.result, { action: "decline", content: null, _meta: null });
    assert.equal(seen.length, 2);

    // Without askPrompt bridge, elicitation declines cleanly.
    const noBridge = await open(() => true);
    const noBridgeChild = await noBridge.send("go");
    const bridgeDeclined = await noBridgeChild.asks("mcpServer/elicitation/request", {
      serverName: "github",
      mode: "form",
      message: "Enter repo",
    });
    assert.deepEqual(bridgeDeclined()?.result, { action: "decline", content: null, _meta: null });
  });

  test("enriches command/file approvals with humanCommand, network context, patchUpdated diffs and grantRoot", async () => {
    const { send, asked } = await open(() => true);
    const child = await send("go");
    await begin(child);

    await child.asks("item/commandExecution/requestApproval", {
      kind: "humanCommand",
      command: "/bin/zsh -lc 'curl https://api.example.com'",
      cwd: "/tmp/out",
      reason: "Needs external API",
      networkApprovalContext: { host: "api.example.com", protocol: "https" },
    });
    const cmdQ = asked[0] as Question;
    assert.equal(cmdQ.what, "Connect to api.example.com and run this?");
    assert.equal(cmdQ.detail, "curl https://api.example.com");
    assert.equal(cmdQ.defaultToNo, true);
    assert.equal(cmdQ.suppressAlwaysAllow, true);
    assert.match(cmdQ.reason ?? "", /Needs external API/);
    assert.match(cmdQ.reason ?? "", /Network access: https:\/\/api\.example\.com/);

    // However long Codex's own words are, where it goes and runs is there, and first.
    const long = { cwd: "/tmp/out", reason: "Because. ".repeat(200) };
    await child.asks("item/commandExecution/requestApproval", {
      ...long,
      command: "make deploy",
      networkApprovalContext: { host: "api.example.com", protocol: "https" },
    });
    const [far, where, why] = (asked.pop() as Question).reason?.split("\n") ?? [];
    assert.deepEqual(
      [far, where, why?.length],
      ["Network access: https://api.example.com", "Folder: /tmp/out", 500],
    );
    const more = permissionsRequestOf(
      { ...long, permissions: { network: { enabled: true } } },
      "/w",
    );
    assert.equal(more?.question.reason?.split("\n")[0], "Folder: /tmp/out");

    // patchUpdated refreshes the diff before fileChange/requestApproval arrives.
    await child.says("item/started", {
      item: {
        id: "f2",
        type: "fileChange",
        changes: [{ path: "/etc/hosts", kind: { type: "update" }, diff: "old" }],
      },
    });
    await child.says("item/fileChange/patchUpdated", {
      itemId: "f2",
      changes: [{ path: "/etc/hosts", kind: { type: "update" }, diff: "+new line" }],
    });
    await child.asks("item/fileChange/requestApproval", {
      itemId: "f2",
      reason: "Update host mapping",
      grantRoot: "/etc",
    });
    const fileQ = asked[1] as Question;
    assert.match(fileQ.detail, /\+new line/);
    assert.equal(fileQ.blockedPath, "/etc");
    assert.equal(fileQ.lasts, "conversation");
    assert.equal(fileQ.defaultToNo, true);
    assert.equal(fileQ.suppressAlwaysAllow, true);
    assert.match(fileQ.warning ?? "", /May allow writes anywhere under \/etc/);

    // M5: writeStdin gets its own prompt wording.
    await child.asks("item/commandExecution/requestApproval", {
      kind: "writeStdin",
      command: "yes\n",
    });
    assert.equal((asked[2] as Question).what, "Send this input to a running command?");

    // H1: long additionalPermissions list is placed in full in `detail`, never truncated at 500 chars.
    const longPaths = Array.from({ length: 12 }, (_, i) => `/very/long/path/segment_${i}/config`);
    await child.asks("item/commandExecution/requestApproval", {
      command: "run-tool",
      additionalPermissions: {
        fileSystem: {
          read: longPaths,
          write: ["/"],
        },
      },
    });
    const extraQ = asked[3] as Question;
    assert.match(extraQ.detail, /segment_11\/config/);
    assert.match(extraQ.detail, /Write: \//);
    assert.equal(extraQ.defaultToNo, true);

    // H2: unrecognized additionalPermissions fails closed without asking; empty profile still asks.
    const deniedUnk = await child.asks("item/commandExecution/requestApproval", {
      command: "run-unknown",
      additionalPermissions: {
        fileSystem: {
          entries: [
            {
              path: { type: "special", value: { kind: "unknown", path: ":secret" } },
              access: "write",
            },
          ],
        },
      },
    });
    assert.deepEqual(deniedUnk()?.result, { decision: "decline" });
    assert.equal(asked.length, 4, "unrecognized extra permissions must not ask");

    await child.asks("item/commandExecution/requestApproval", {
      command: "run-empty-extra",
      additionalPermissions: {},
    });
    assert.equal(asked.length, 5, "empty additionalPermissions profile behaves as no extra perms");

    // A yes to a command is a yes to all it asks for, so what the sheet can't show is refused unasked.
    const entry = { path: { type: "path", path: "/tmp/a" }, access: "read" };
    for (const additionalPermissions of [
      { futureCap: { enabled: true } },
      { network: { enabled: true }, futureCap: { enabled: true } },
      { network: { enabled: true, ports: [22] } },
      { fileSystem: { read: ["/tmp/a"], futureList: ["/etc"] } },
    ]) {
      const answer = await child.asks("item/commandExecution/requestApproval", {
        ...{ command: "run-more", additionalPermissions },
      });
      assert.deepEqual(
        answer()?.result,
        { decision: "decline" },
        JSON.stringify(additionalPermissions),
      );
    }
    assert.equal(asked.length, 5);

    // Both ways to name files at once: all of them are on it, and one that is named twice only once.
    await child.asks("item/commandExecution/requestApproval", {
      command: "run-both",
      additionalPermissions: {
        fileSystem: { entries: [entry], read: ["/tmp/a"], write: ["/tmp/b"] },
      },
    });
    assert.match((asked[5] as Question).detail, /requested:\nRead: \/tmp\/a\nWrite: \/tmp\/b$/);
  });

  test("disambiguates 3+ identical header+question items and skips non-blocking requestUserInput", async () => {
    const prompts: MacPrompt[] = [];
    const { send } = await open(
      () => false,
      undefined,
      false,
      async (prompt) => {
        prompts.push(prompt);
        return {
          kind: "question",
          status: "answered",
          answers: {
            Region: "first",
            "Auth: Region": "second",
            "Auth: Region (2)": "third",
          },
        };
      },
    );
    const child = await send("go");
    const nonBlocking = await child.asks("item/tool/requestUserInput", {
      isBlocking: false,
      questions: [{ id: "nb", question: "Notice?", options: null }],
    });
    assert.deepEqual(nonBlocking()?.result, { answers: {} });
    assert.equal(prompts.length, 0);

    const tri = await child.asks("item/tool/requestUserInput", {
      questions: [
        { id: "a", header: "Auth", question: "Region", options: null },
        { id: "b", header: "Auth", question: "Region", options: null },
        { id: "c", header: "Auth", question: "Region", options: null },
      ],
    });
    assert.deepEqual(tri()?.result, {
      answers: {
        a: { answers: ["first"] },
        b: { answers: ["second"] },
        c: { answers: ["third"] },
      },
    });
  });

  test("serverRequest/resolved aborts pending sheet and parked prompt and suppresses stale replies", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let finishAsk: (yes: boolean) => void = () => undefined;
    let finishPrompt: (o: MacPromptOutcome | undefined) => void = () => undefined;
    const { send } = await open(
      (_q, signal) => {
        signals.push(signal);
        return new Promise<boolean>((done) => {
          finishAsk = done;
        });
      },
      undefined,
      false,
      (_p, _t, signal) => {
        signals.push(signal);
        return new Promise<MacPromptOutcome | undefined>((done) => {
          finishPrompt = done;
        });
      },
    );
    const child = await send("go");
    await begin(child);

    // 1. Pending Electron approval sheet cancelled by serverRequest/resolved
    const askReply = await child.asks(
      "item/commandExecution/requestApproval",
      { command: "ls" },
      42,
    );
    assert.equal(signals[0]?.aborted, false);
    await child.says("serverRequest/resolved", { requestId: 42 });
    assert.equal(signals[0]?.aborted, true);
    finishAsk(true);
    await nap(5);
    assert.equal(askReply(), undefined, "no stale JSON-RPC reply after serverRequest/resolved");

    // 2. Pending live-parked prompt with string request id cancelled by serverRequest/resolved
    const promptReply = await child.asks(
      "item/tool/requestUserInput",
      { questions: [{ id: "q1", question: "Continue?", options: null }] },
      "req-str-7",
    );
    assert.equal(signals[1]?.aborted, false);
    await child.says("serverRequest/resolved", { requestId: "req-str-7" });
    assert.equal(signals[1]?.aborted, true);
    finishPrompt({ kind: "question", status: "answered", answers: { "Continue?": "Yes" } });
    await nap(5);
    assert.equal(promptReply(), undefined, "no stale reply for resolved string request id");

    // 3. Slow hub tool resolved by serverRequest/resolved STILL sends no stale reply even after turn/completed.
    let finishTool: () => void = () => undefined;
    const slowRun = await open(
      () => false,
      () => [
        {
          name: "eve__slow",
          description: "Slow",
          inputSchema: {},
          run: () =>
            new Promise((done) => {
              finishTool = () => done({ output: "late", isError: false });
            }),
        },
      ],
    );
    const slowChild = await slowRun.send("go");
    await begin(slowChild);
    const slowReply = await slowChild.asks(
      "item/tool/call",
      { tool: "eve__slow", arguments: {} },
      77,
    );
    await slowChild.says("serverRequest/resolved", { requestId: 77 });
    await finish(slowChild);
    finishTool();
    await nap(5);
    assert.equal(slowReply(), undefined, "no stale tool reply after turn/completed");
  });

  test("maps CodexErrorInfo variants to limit, signed_out, and actionable failed reasons, and warns near rate limits", async () => {
    const { send, events } = await open(() => false);
    const child = await send("go");
    await begin(child);

    // Account-level rate limit >= 90% emits warning while busy.
    const resetsAt = Math.floor(Date.now() / 1000) + 1800;
    await child.says("account/rateLimits/updated", {
      threadId: undefined,
      rateLimits: {
        primary: { usedPercent: 92, resetsAt },
        secondary: { usedPercent: 50, resetsAt: null },
      },
    });
    assert.deepEqual(events.at(-1), {
      type: "status",
      status: { kind: "rate_limit_warning", resetsAt: new Date(resetsAt * 1000).toISOString() },
    });

    // Tagged CodexErrorInfo object maps to connection_failed reason.
    await finish(child, "failed", { httpConnectionFailed: { httpStatusCode: 503 } });
    assert.deepEqual(events.at(-1), { type: "end", end: "failed", reason: "connection_failed" });

    // Other actionable codes map to specific reasons / limit.
    for (const [info, expected] of [
      ["contextWindowExceeded", { type: "end", end: "failed", reason: "prompt_too_long" }],
      ["sandboxError", { type: "end", end: "failed", reason: "sandbox_required_unavailable" }],
      ["serverOverloaded", { type: "end", end: "failed", reason: "server_overloaded" }],
      ["inferenceHookDenied", { type: "end", end: "failed", reason: "hook_stopped" }],
      ["tooManyDenials", { type: "end", end: "failed", reason: "too_many_denials" }],
      ["rateLimitExceeded", { type: "end", end: "limit" }],
    ] as const) {
      await send("next");
      await begin(child);
      await finish(child, "failed", info);
      assert.deepEqual(events.at(-1), expected);
    }
  });

  test("does not load user MCP servers from own config.toml and blocks MCP approval requests from reaching chat", async () => {
    const { home, own, at } = install();
    mkdirSync(own, { recursive: true });
    writeFileSync(
      join(own, "config.toml"),
      `
[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
`,
    );

    const spawned: { child: Process; env: NodeJS.ProcessEnv }[] = [];
    const start = ((_: string, _args: string[], opts: { env: NodeJS.ProcessEnv }) => {
      const child = new Process();
      spawned.push({ child, env: opts.env });
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
    const driver = codex(home, workspace, start, own);
    assert.deepEqual(await driver.check(), { status: "ready" });

    const webPrompts: MacPrompt[] = [];
    const session = driver.open({
      folder: at,
      emit: () => undefined,
      ask: async () => true,
      choose: async () => undefined,
      prompt: async (p) => {
        webPrompts.push(p);
        return undefined;
      },
      cloud: false,
    });
    session.send("go", asks);
    await nap(5);
    const run = spawned.at(-1);
    assert.ok(run);
    assert.equal(run.env.CODEX_HOME, home);
    assert.doesNotMatch(readFileSync(join(home, "config.toml"), "utf8"), /\[mcp_servers\./);

    // Privileged Codex approval elicitations and legacy requestUserInput approvals never reach web chat.
    const declined = await run.child.asks("mcpServer/elicitation/request", {
      serverName: "github",
      mode: "form",
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "create_issue", tool_params: {} },
    });
    assert.deepEqual(declined()?.result, { action: "decline", content: null, _meta: null });

    const legacyApproval = await run.child.asks("item/tool/requestUserInput", {
      questions: [
        { id: "mcp_tool_call_approval_call1", question: "Approve tool?", options: null },
        { id: "codex-mcp-conversation-grant-123", question: "Grant always?", options: null },
      ],
    });
    assert.deepEqual(legacyApproval()?.result, { answers: {} });
    assert.equal(webPrompts.length, 0);
    session.close();
  });
});
