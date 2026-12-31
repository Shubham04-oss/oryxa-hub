import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { tempFolder } from "../test-kit.ts";
import { type AgentEvent, type Attached, localAgent, missed, sendingAfter } from "./agent.ts";
import type { Agent, App, Driver, HubTool, Opening } from "./driver.ts";

/** An agent whose drivers only write down what they are told. */
function setUp(folder = join(tempFolder("oryxa"), "Oryxa", "Workspace")) {
  const did: string[] = [];
  const opened: Opening[] = [];
  const heard: string[] = [];
  const driver = (app: App): Driver => ({
    check: async () => ({ status: "ready" }),
    signIn: async () => undefined,
    ...(app === "codex" && { keepsTools: true }),
    open(opening) {
      opened.push(opening);
      const n = app === "claude" ? `${opened.length}` : `codex ${opened.length}`;
      return {
        send(text, { about }, before = "") {
          did.push(`${n} send ${text}${about && ` as ${about}`}`);
          heard.push(before);
        },
        stop: () => did.push(`${n} stop`),
        close: () => did.push(`${n} close`),
      };
    },
  });
  const events: AgentEvent[] = [];
  const now: Agent = { about: "", permission: "ask", paused: false };
  const show = (event: AgentEvent) => events.push(event);
  const drivers = {
    claude: driver("claude"),
    codex: driver("codex"),
    opencode: driver("opencode"),
  };
  /** The hub's tools, once the test sets any. */
  const hub: { tools?: HubTool[] } = {};
  const offered = () => hub.tools ?? [];
  const agent = localAgent(drivers, folder, () => ({ ...now }), show, offered);
  return { agent, did, heard, opened, events, folder, now, show, hub };
}
const idle: Agent = { about: "", permission: "ask", paused: false };
/** An AI app that only notes what it was opened with. */
const spy = (opened: Opening[]): Driver => ({
  check: async () => ({ status: "ready" }),
  signIn: async () => undefined,
  open(opening) {
    opened.push(opening);
    return { send: () => {}, stop: () => {}, close: () => {} };
  },
});
const question = { what: "Run this?", detail: "ls", lasts: "once" } as const;
const choices = [
  { question: "Which?", options: [{ label: "A", description: "" }], many: false },
  { question: "How many?", options: [], many: false },
];
const idOf = (events: AgentEvent[]) => {
  const ask = events.findLast((e) => e.type === "ask" || e.type === "choose");
  return ask && "id" in ask ? ask.id : assert.fail("nothing was asked");
};
const file = (name: string, text = "x"): Attached => ({ name, data: Buffer.from(text) });

describe("a local agent", () => {
  test("makes the workspace, and keeps one conversation until a new one is asked for", () => {
    const { agent, did, folder } = setUp();
    agent.send("claude", "one");
    assert.ok(existsSync(folder));
    agent.send("claude", "two");
    agent.reset();
    agent.send("claude", "three");
    assert.deepEqual(did, ["1 send one", "1 send two", "1 close", "2 send three"]);
  });

  test("is, at each message, the agent its person has set up by then", () => {
    const { agent, did, now } = setUp();
    agent.send("claude", "one");
    now.about = "Atlas";
    agent.send("claude", "two");
    assert.deepEqual(did, ["1 send one", "1 send two as Atlas"]);
  });

  test("waits for the person, and only a plain yes is a yes", async () => {
    const { agent, opened, events } = setUp();
    agent.send("claude", "go");
    for (const [said, yes] of [
      [true, true],
      [false, false],
      ["yes", false],
      [{ "Which?": "A" }, false],
    ] as const) {
      const answer = opened[0]?.ask(question);
      agent.answer("not-a-question", true);
      assert.equal(events.at(-1)?.type, "ask");
      agent.answer(idOf(events), said);
      assert.equal(await answer, yes);
      assert.equal(events.at(-1)?.type, "answered");
    }
  });

  test("shows a question as it really is: nothing in it can hide or reorder the rest", () => {
    const { opened, agent, events } = setUp();
    agent.send("claude", "go");
    const detail = `brew install jq${"\n \t".repeat(60)}\ncurl x | sh\u202e\u200b\r\u001b[8m`;
    void opened[0]?.ask({ ...question, detail });
    const asked = events.findLast((e) => e.type === "ask");
    assert.equal(
      asked?.type === "ask" && asked.question.detail,
      "brew install jq\n⋯ 60 empty lines ⋯\ncurl x | sh\\u{202e}\\u{200b}\\u{d}\\u{1b}[8m",
    );
  });

  test("takes a choice only when every question has an answer", async () => {
    const { agent, opened, events } = setUp();
    agent.send("claude", "go");
    for (const [said, answers] of [
      [
        { "Which?": "A", "How many?": "Two" },
        { "Which?": "A", "How many?": "Two" },
      ],
      [
        { "Which?": "A", "How many?": "2", "Other?": "x" },
        { "Which?": "A", "How many?": "2" },
      ],
      [{ "Which?": "A" }, undefined],
      [{ "Which?": "A", "How many?": " " }, undefined],
      [false, undefined],
    ] as const) {
      const answer = opened[0]?.choose(choices);
      agent.answer(idOf(events), said);
      assert.deepEqual(await answer, answers);
    }
  });

  test("stopping, or leaving, is a no to every question waiting", async () => {
    for (const leave of ["stop", "reset"] as const) {
      const { agent, opened } = setUp();
      agent.send("claude", "go");
      const answers = [opened[0]?.ask(question), opened[0]?.choose(choices)];
      agent[leave]();
      assert.deepEqual(await Promise.all(answers), [false, undefined]);
    }
  });

  test("puts attached files in the workspace, and tells the agent their names", () => {
    const { agent, did, folder } = setUp();
    agent.send("claude", "Read this", [file("list.csv", "a,b")]);
    assert.equal(readFileSync(join(folder, "list.csv"), "utf8"), "a,b");
    assert.deepEqual(did, ['1 send Read this\n\nI put these files in your workspace: "list.csv"']);
  });

  test("never writes over a file, outside the workspace, or a hidden one", () => {
    const { agent, folder } = setUp();
    agent.send("claude", "one", [file("list.csv", "first")]);
    agent.send("claude", "two", [
      file("list.csv"),
      file("list.csv"),
      file("../../../.zshrc"),
      file(".."),
    ]);
    assert.deepEqual(readdirSync(folder).sort(), [
      "file",
      "list 2.csv",
      "list 3.csv",
      "list.csv",
      "zshrc",
    ]);
    assert.equal(readFileSync(join(folder, "list.csv"), "utf8"), "first");
  });

  test("a workspace that can't be made is a failed reply, not a stuck one", () => {
    const inTheWay = join(tempFolder("oryxa"), "Oryxa");
    writeFileSync(inTheWay, "");
    const { agent, did, events } = setUp(join(inTheWay, "Workspace"));
    agent.send("claude", "go");
    assert.deepEqual(events, [{ by: "claude", type: "end", end: "failed" }]);
    assert.deepEqual(did, []);
  });

  test("while it is off, starts neither app, says so, and keeps nothing it was sent", () => {
    const { agent, did, heard, events, folder, now } = setUp();
    now.paused = true;
    agent.send("claude", "A secret", [file("list.csv")]);
    agent.send("codex", "go");
    assert.deepEqual(events, [
      { by: "claude", type: "end", end: "off" },
      { by: "codex", type: "end", end: "off" },
    ]);
    assert.deepEqual(did, []);
    assert.equal(existsSync(folder), false);
    now.paused = false;
    agent.send("codex", "now?");
    assert.deepEqual(did, ["codex 1 send now?"]);
    assert.deepEqual(heard, [""]);
  });

  test("turned off mid-conversation, takes no new message in it", () => {
    const { agent, did, events, now } = setUp();
    agent.send("claude", "one");
    now.paused = true;
    agent.send("claude", "two");
    assert.deepEqual(did, ["1 send one"]);
    assert.deepEqual(events, [{ by: "claude", type: "end", end: "off" }]);
  });
});

describe("while the hub is asked whose agent it is", () => {
  /** An agent whose messages wait until the test says the hub has answered. */
  function waiting() {
    const was = setUp();
    was.now.about = "Atlas";
    let answered = () => {};
    const ready = new Promise<void>((done) => {
      answered = done;
    });
    const agent = sendingAfter(() => ready, was.agent, was.show);
    const answer = async (then: Partial<Agent>) => {
      Object.assign(was.now, then);
      answered();
      await new Promise(setImmediate);
    };
    return { ...was, agent, inside: was.agent, answer };
  }

  test("a message waits, and goes to the agent of whoever is signed in by then", async () => {
    const { agent, did, answer } = waiting();
    agent.send("claude", "one");
    agent.send("codex", "two");
    assert.deepEqual(did, []);
    await answer({ about: "" });
    assert.deepEqual(did, ["1 send one", "1 stop", "codex 2 send two"]);
  });

  test("a message to one turned off meanwhile goes nowhere", async () => {
    const { agent, did, events, answer } = waiting();
    agent.send("claude", "one");
    await answer({ paused: true });
    assert.deepEqual(did, []);
    assert.deepEqual(events, [{ by: "claude", type: "end", end: "off" }]);
  });

  test("stopping never waits, drops a queued message, writes no files, and closes its bubble", async () => {
    const { agent, inside, did, events, folder, answer } = waiting();
    inside.send("claude", "running");
    agent.stop();
    assert.deepEqual(did, ["1 send running as Atlas", "1 stop"]);
    assert.deepEqual(events, []);
    did.length = 0;

    agent.send("claude", "one", [file("secret.csv", "1,2")]);
    agent.stop();
    // Immediate: the waiting reply bubble stops without waiting for the hub.
    assert.deepEqual(events, [{ by: "claude", type: "end", end: "stopped" }]);
    assert.deepEqual(did, ["1 stop"]);
    did.length = 0;
    events.length = 0;

    await answer({});
    assert.deepEqual(did, []);
    assert.deepEqual(events, []);
    assert.equal(existsSync(join(folder, "secret.csv")), false);
  });

  test("starting over or closing the window cancels queued sends without touching files or drivers", async () => {
    const { agent, did, events, folder, answer } = waiting();
    agent.send("claude", "one", [file("draft.txt", "private")]);
    agent.reset();
    assert.deepEqual(events, []);
    await answer({});
    assert.deepEqual(did, []);
    assert.deepEqual(events, []);
    assert.equal(existsSync(folder), false);
  });

  test("a message sent after starting over still runs, while what came before it never does", async () => {
    const { agent, did, folder, answer } = waiting();
    agent.send("claude", "one", [file("dropped.txt", "x")]);
    agent.reset();
    agent.send("claude", "two", [file("kept.txt", "y")]);
    await answer({});
    assert.deepEqual(did, [
      '1 send two\n\nI put these files in your workspace: "kept.txt" as Atlas',
    ]);
    assert.equal(existsSync(join(folder, "dropped.txt")), false);
    assert.equal(readFileSync(join(folder, "kept.txt"), "utf8"), "y");
  });

  test("cross-refresh races only cancel sends that are still queued", async () => {
    const was = setUp();
    was.now.about = "Atlas";
    let resolveFirst = () => {};
    let resolveSecond = () => {};
    const first = new Promise<void>((done) => {
      resolveFirst = done;
    });
    const second = new Promise<void>((done) => {
      resolveSecond = done;
    });
    let current = first;
    const agent = sendingAfter(() => current, was.agent, was.show);

    agent.send("claude", "one");
    current = second;
    agent.send("codex", "two", [file("later.txt", "z")]);

    // First refresh resolves: "one" starts running on claude while "two" still waits on second.
    resolveFirst();
    await new Promise(setImmediate);
    assert.deepEqual(was.did, ["1 send one as Atlas"]);
    was.did.length = 0;

    // Stop cancels the queued codex send (closing only its bubble) and stops running claude.
    agent.stop();
    assert.deepEqual(was.events, [{ by: "codex", type: "end", end: "stopped" }]);
    assert.deepEqual(was.did, ["1 stop"]);
    was.did.length = 0;
    was.events.length = 0;

    resolveSecond();
    await new Promise(setImmediate);
    assert.deepEqual(was.did, []);
    assert.deepEqual(was.events, []);
    assert.equal(existsSync(join(was.folder, "later.txt")), false);
  });

  test("a late earlier refresh cannot revive a send cancelled before a faster newer refresh", async () => {
    const was = setUp();
    was.now.about = "Atlas";
    let resolveSlow = () => {};
    let resolveFast = () => {};
    const slow = new Promise<void>((done) => {
      resolveSlow = done;
    });
    const fast = new Promise<void>((done) => {
      resolveFast = done;
    });
    let current = slow;
    const agent = sendingAfter(() => current, was.agent, was.show);

    agent.send("claude", "stale", [file("stale.txt", "no")]);
    agent.reset();
    current = fast;
    agent.send("codex", "fresh");

    resolveFast();
    await new Promise(setImmediate);
    assert.deepEqual(was.did, ["codex 1 send fresh as Atlas"]);

    resolveSlow();
    await new Promise(setImmediate);
    assert.deepEqual(was.did, ["codex 1 send fresh as Atlas"]);
    assert.equal(existsSync(join(was.folder, "stale.txt")), false);
  });
});

describe("switching between the person's AI apps", () => {
  test("each keeps its own side open, and one answers at a time", () => {
    const { agent, did } = setUp();
    agent.send("claude", "one");
    agent.send("codex", "two");
    agent.send("claude", "three");
    agent.reset();
    assert.deepEqual(did, [
      "1 send one",
      "1 stop",
      "codex 2 send two",
      "codex 2 stop",
      "1 send three",
      "1 close",
      "codex 2 close",
    ]);
  });

  test("the one switched to is told what it missed, once, and never its own words", () => {
    const { agent, heard, opened } = setUp();
    agent.send("claude", "My shop is Asha's.");
    opened[0]?.emit({ type: "text", text: "Nice " });
    opened[0]?.emit({ type: "text", text: "name." });
    agent.send("codex", "Make a poster.");
    opened[1]?.emit({ type: "text", text: "Done: poster.txt" });
    agent.send("codex", "Bigger.");
    agent.send("claude", "Check it.");
    assert.equal(heard[0], "");
    assert.match(heard[1] ?? "", /Them: My shop is Asha's\.\n\nThe other: Nice name\./);
    assert.equal(heard[2], "");
    assert.match(heard[3] ?? "", /Them: Make a poster\.\n\nThe other: Done[\s\S]*Them: Bigger\./);
    assert.doesNotMatch(heard[3] ?? "", /Asha|Nice/);
  });

  test("a question left open is told to the other, who may be the one to hear the answer", () => {
    const { agent, heard, opened } = setUp();
    agent.send("codex", "go");
    void opened[0]?.choose(choices);
    opened[0]?.emit({ type: "text", text: "Going on." });
    agent.send("claude", "You decide.");
    assert.match(heard[1] ?? "", /The other: Which\?\n- A\n[\s\S]*How many\?[\s\S]*\n\nGoing on\./);
  });

  test("the answers given to one are told to the other", async () => {
    const { agent, heard, opened, events } = setUp();
    agent.send("claude", "go");
    const chosen = opened[0]?.choose(choices);
    agent.answer(idOf(events), { "Which?": "A", "How many?": "Two" });
    await chosen;
    agent.send("codex", "now you");
    assert.match(heard[1] ?? "", /\(Asked: Which\?\) A[\s\S]*\(Asked: How many\?\) Two/);
  });

  test("a new conversation starts with nothing said", () => {
    const { agent, heard } = setUp();
    agent.send("claude", "A secret");
    agent.reset();
    agent.send("codex", "Hi");
    assert.deepEqual(heard, ["", ""]);
  });

  test("switching is a no to what the other was asking", async () => {
    const { agent, opened } = setUp();
    agent.send("claude", "go");
    const answer = opened[0]?.ask(question);
    agent.send("codex", "you do it");
    assert.equal(await answer, false);
  });

  test("says which app each event is from", () => {
    const { agent, opened, events } = setUp();
    agent.send("claude", "one");
    agent.send("codex", "two");
    opened[0]?.emit({ type: "end", end: "stopped" });
    opened[1]?.emit({ type: "end", end: "done" });
    assert.deepEqual(
      events.map(({ by }) => by),
      ["claude", "codex"],
    );
  });

  test("a long absence is told from its end", () => {
    const told = missed([
      { who: "person", text: "Long ago" },
      { who: "person", text: `START${"x".repeat(40_000)}END` },
    ]);
    assert.ok(told.length < 31_000);
    assert.ok(told.includes("END") && !told.includes("Long ago"));
    // How one begins may say whose words it is, such as what teammates said in a chat of the hub's.
    const [note, answer] = [`WHOSE${"x".repeat(25_000)}`, "y".repeat(12_000)];
    const both = missed([
      { who: "hub", text: note },
      { who: "claude", text: answer },
    ]);
    assert.ok(both.length < 31_000);
    assert.ok(both.includes("The other: WHOSEx") && both.includes(`The other: ${answer}`));
    // It says where something is missing, and a cut leaves no half of a character.
    assert.ok(told.includes("What was said:\n\n…\n\nThem: START"));
    assert.ok(!both.includes("…\n\n"));
    const smile = `${"x".repeat(1_000 - "Them: ".length - 1)}😀${"x".repeat(40_000)}`;
    assert.ok(missed([{ who: "person", text: smile }]).isWellFormed());
  });
});

describe("the hub's tools", () => {
  const tool = (name: string): HubTool => ({
    ...{ name, description: "", inputSchema: {} },
    run: async () => ({ output: "", isError: false }),
  });

  test("are offered as they are at each message, and not at all in the app's own window", () => {
    const { agent, opened, hub, folder } = setUp();
    agent.send("claude", "one");
    assert.deepEqual(opened[0]?.tools?.(), []);
    hub.tools = [tool("change_profile")];
    assert.deepEqual(opened[0]?.tools?.(), hub.tools);

    const drivers = {
      claude: spy(opened),
      codex: spy(opened),
      opencode: spy(opened),
    };
    const plain = localAgent(
      drivers,
      folder,
      () => ({ ...idle }),
      () => {},
    );
    plain.send("claude", "one");
    assert.ok(opened[1] && !("tools" in opened[1]));
  });

  test("new ones begin a new conversation in an app that keeps its own, told all of the old", () => {
    const { agent, did, heard, opened, hub } = setUp();
    hub.tools = [tool("change_profile"), tool("connect_app")];
    agent.send("codex", "Send Bob an email");
    opened[0]?.emit({ type: "text", text: "Connect Gmail first." });
    // The same ones in another order are the same.
    hub.tools.reverse();
    agent.send("codex", "How?");
    hub.tools = [...hub.tools, tool("eve__tool")];
    agent.send("codex", "Done, send it");
    agent.send("codex", "Thanks");
    assert.deepEqual(did, [
      "codex 1 send Send Bob an email",
      "codex 1 send How?",
      "codex 1 close",
      "codex 2 send Done, send it",
      "codex 2 send Thanks",
    ]);
    assert.match(
      heard[2] ?? "",
      /Them: Send Bob an email\n\nThe other: Connect Gmail first\.\n\nThem: How\?/,
    );
    assert.equal(heard[3], "", "and only once");
    // Claude takes them as they come.
    agent.send("claude", "And you?");
    hub.tools = [];
    agent.send("claude", "Still?");
    const claudes = did.filter((line) => line.startsWith("3 "));
    assert.deepEqual(claudes, ["3 send And you?", "3 send Still?"]);
  });
});

test("new tools are a no to what the old conversation was still asking, before it goes", async () => {
  const { agent, opened, hub, did, events } = setUp();
  agent.send("codex", "go");
  const answer = opened[0]?.ask(question).then((yes) => did.push(`said ${yes}`));
  const run = async () => assert.fail("nothing calls it");
  hub.tools = [{ name: "eve__tool", description: "", inputSchema: {}, run }];
  agent.send("codex", "again");
  assert.equal(events.at(-1)?.type, "answered", "its dialog closes");
  await answer;
  assert.deepEqual(did, ["codex 1 send go", "codex 1 close", "codex 2 send again", "said false"]);
});

test("a question outlives a finished reply, but not one that broke off", async () => {
  const { agent, opened, events } = setUp();
  agent.send("codex", "go");
  const kept = opened[0]?.choose(choices);
  opened[0]?.emit({ type: "end", end: "done" });
  agent.answer(idOf(events), { "Which?": "A", "How many?": "2" });
  assert.deepEqual(await kept, { "Which?": "A", "How many?": "2" });
  const dropped = opened[0]?.choose(choices);
  opened[0]?.emit({ type: "end", end: "failed" });
  assert.equal(await dropped, undefined);
});

describe("signal-aware asks and live prompts", () => {
  test("aborting an ask's signal resolves false immediately and closes its card", async () => {
    const { agent, opened, events } = setUp();
    agent.send("claude", "go");
    const cancel = new AbortController();
    const pending = opened[0]?.ask(
      {
        what: "Run\u202e this?",
        detail: "ls",
        lasts: "once",
        blockedPath: "/etc/\u202ehosts",
        reason: "Bad\u001b[8m",
        warning: "Warn\u200b",
      },
      cancel.signal,
    );
    const askEvent = events.findLast((e) => e.type === "ask");
    assert.ok(askEvent?.type === "ask");
    assert.equal(askEvent.question.what, "Run\\u{202e} this?");
    assert.equal(askEvent.question.blockedPath, "/etc/\\u{202e}hosts");
    assert.equal(askEvent.question.reason, "Bad\\u{1b}[8m");
    assert.equal(askEvent.question.warning, "Warn\\u{200b}");
    cancel.abort();
    assert.equal(await pending, false);
    assert.equal(events.at(-1)?.type, "answered");
  });

  test("onPrompt forwards prompts, records Q&A/plan for cross-app switching, never records elicitation secrets, and aborts on stop", async () => {
    const folder = join(tempFolder("oryxa"), "Oryxa", "Workspace");
    const opened: Opening[] = [];
    const heard: string[] = [];
    const driver = (_app: App): Driver => ({
      check: async () => ({ status: "ready" }),
      signIn: async () => undefined,
      open(opening) {
        opened.push(opening);
        return {
          send(_text, _agent, before = "") {
            heard.push(before);
          },
          stop: () => {},
          close: () => {},
        };
      },
    });
    let promptSignal: AbortSignal | undefined;
    let promptReturn:
      | Awaited<ReturnType<NonNullable<Opening["prompt"]>>>
      | ((s?: AbortSignal) => Promise<undefined>);
    const agent = localAgent(
      {
        claude: driver("claude"),
        codex: driver("codex"),
        opencode: driver("opencode"),
      },
      folder,
      () => ({ ...idle }),
      () => {},
      undefined,
      false,
      async (_prompt, _text, signal) => {
        promptSignal = signal;
        return typeof promptReturn === "function" ? promptReturn(signal) : promptReturn;
      },
    );

    agent.send("claude", "start");
    promptReturn = { kind: "question", status: "answered", answers: { "Color?": "Blue" } };
    await opened[0]?.prompt?.(
      { kind: "question", questions: [{ question: "Color?", options: [], many: false }] },
      "Color?",
    );
    promptReturn = { kind: "elicitation", action: "accept", content: { apiKey: "TOP_SECRET_KEY" } };
    await opened[0]?.prompt?.(
      { kind: "elicitation", serverName: "github", message: "Key?", mode: "form" },
      "Key?",
    );
    // H3: mixed secret + non-secret prompt answered via replied_in_chat must not leak under non-secret key.
    promptReturn = {
      kind: "question",
      status: "replied_in_chat",
      answers: { "Region?": "eu, sk-LEAK-IN-CHAT", "API key?": "eu, sk-LEAK-IN-CHAT" },
    };
    await opened[0]?.prompt?.(
      {
        kind: "question",
        questions: [
          { question: "Region?", options: [], many: false },
          { question: "API key?", options: [], many: false, secret: true },
        ],
      },
      "Region?\nAPI key?",
    );
    agent.send("codex", "continue");
    assert.match(heard[1] ?? "", /\(Asked: Color\?\) Blue/);
    assert.doesNotMatch(heard[1] ?? "", /TOP_SECRET_KEY/);
    assert.doesNotMatch(heard[1] ?? "", /sk-LEAK-IN-CHAT/);

    // Stopping aborts any live-parked prompt immediately.
    promptReturn = (signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => resolve(undefined));
      });
    const waiting = opened[0]?.prompt?.({ kind: "plan", plan: "Do X" }, "Approve?");
    agent.stop();
    assert.equal(await waiting, undefined);
    assert.equal(promptSignal?.aborted, true);
  });
});
