import assert from "node:assert/strict";
import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import { setTimeout as nap } from "node:timers/promises";
import { bare, callsOf, codex, config, oldest, programs, reader } from "./codex.ts";
import { isOld } from "./common.ts";
import type { Agent, Answers, Choice, HubTool, Question, TurnEvent } from "./driver.ts";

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
});

describe("a conversation with Codex", () => {
  type Sent = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
  const asks: Agent = { about: "", permission: "ask", paused: false };

  /** One started Codex: what it was told, and the means to make it speak or die. */
  class Process extends EventEmitter {
    stdin = new PassThrough();
    stdout = new PassThrough();
    told: Sent[] = [];
    killed = false;
    answers: Record<string, unknown> = {
      "thread/start": { thread: { id: "t1" } },
      "thread/resume": { thread: { id: "t1" } },
    };
    constructor() {
      super();
      this.stdin.on("data", (data) => {
        for (const line of String(data).trim().split("\n")) {
          const sent = JSON.parse(line) as Sent;
          this.told.push(sent);
          if (sent.id !== undefined && sent.method)
            this.write({ id: sent.id, result: this.answers[sent.method] ?? {} });
        }
      });
    }
    write = (message: object) => this.stdout.write(`${JSON.stringify(message)}\n`);
    says = async (method: string, params: object = {}) => {
      this.write({ method, params: { threadId: "t1", ...params } });
      await nap(2);
    };
    async asks(method: string, params: object) {
      this.write({ id: 900, method, params });
      await nap(2);
      return () => this.told.findLast((m) => m.id === 900 && !m.method);
    }
    kill = () => {
      this.killed = true;
      this.emit("exit", 0);
      return true;
    };
    of = (method: string) => this.told.filter((m) => m.method === method).map((m) => m.params);
  }

  /** An installed Codex, which only answers the checks. */
  function install(says = "0.200.0", signedIn = true) {
    const at = mkdtempSync(join(tmpdir(), "codex-"));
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
    answer: (asked: Question | Choice[]) => boolean | Answers | undefined,
    tools?: () => readonly HubTool[],
    cloud?: boolean,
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
    const driver = codex(home, start, own);
    assert.deepEqual(await driver.check(), { status: "ready" });
    const events: TurnEvent[] = [];
    const asked: (Question | Choice[])[] = [];
    const reply = async (question: Question | Choice[]) => {
      asked.push(question);
      return answer(question);
    };
    const session = driver.open({
      folder: at,
      emit: (event) => events.push(event),
      ask: async (question) => (await reply(question)) === true,
      choose: async (choices) => (await reply(choices)) as Answers | undefined,
      ...(tools && { tools }),
      ...(cloud !== undefined && { cloud }),
    });
    const send = async (text: string, agent = asks, before?: string) => {
      session.send(text, agent, before);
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
      assert.deepEqual(await codex(home, undefined, own).check(), { status });
    }
  });

  test("lives in a folder of ours that only links to their login", async () => {
    const { home, own, send } = await open(() => false);
    await send("hi");
    for (const name of ["auth.json", "auth.lock"])
      assert.equal(readlinkSync(join(home, name)), join(own, name));
    assert.equal(lstatSync(home).mode & 0o777, 0o700);
    assert.match(readFileSync(join(home, "config.toml"), "utf8"), /default_permissions/);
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
    // Wider permissions, forms, sign-ins: nothing this app has a card for.
    const answer = await child.asks("item/permissions/requestApproval", {});
    assert.equal(answer()?.result, undefined);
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
});
