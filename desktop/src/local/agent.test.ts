import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { tempFolder } from "../test-kit.ts";
import { type AgentEvent, localAgent, MOST_PICTURES, missed, type Offered } from "./agent.ts";
import type { Agent, App, Driver, Opening, Picture } from "./driver.ts";

/** An agent whose drivers only write down what they are told. */
function setUp(folder = join(tempFolder("oryxa"), "Oryxa", "Workspace")) {
  const did: string[] = [];
  const opened: Opening[] = [];
  const heard: string[] = [];
  /** The pictures that came with each message. */
  const seen: string[][] = [];
  const driver = (app: App): Driver => ({
    check: async () => ({ status: "ready" }),
    signIn: async () => undefined,
    ...(app === "codex" && { keepsTools: true }),
    open(opening) {
      opened.push(opening);
      const n = app === "claude" ? `${opened.length}` : `codex ${opened.length}`;
      return {
        send(text, { about }, before = "", _pick = {}, pictures = []) {
          did.push(`${n} send ${text}${about && ` as ${about}`}`);
          heard.push(before);
          seen.push(pictures.map(({ data }) => Buffer.from(data).toString()));
        },
        stop: () => did.push(`${n} stop`),
        close: () => did.push(`${n} close`),
      };
    },
  });
  const events: AgentEvent[] = [];
  const now: Agent = { about: "", permission: "ask", paused: false };
  const show = (event: AgentEvent) => events.push(event);
  const drivers = { claude: driver("claude"), codex: driver("codex") };
  /** The hub's tools, once the test sets any. */
  const hub: { tools?: Offered[] } = {};
  const offered = () => hub.tools ?? [];
  const agent = localAgent(drivers, folder, () => ({ ...now }), show, offered);
  return { agent, did, heard, seen, opened, events, folder, now, show, hub };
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
const picture = (words: string): Picture => ({ type: "image/png", data: Buffer.from(words) });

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
    const detail = `brew install jq${"\n \t".repeat(60)}\ncurl x | sh\u202e\u200b\r\u001b[8m\ufe01\u3164\u{e0101}`;
    void opened[0]?.ask({ ...question, detail });
    const asked = events.findLast((e) => e.type === "ask");
    assert.equal(
      asked?.type === "ask" && asked.question.detail,
      "brew install jq\n⋯ 60 empty lines ⋯\ncurl x | sh\\u{202e}\\u{200b}\\u{d}\\u{1b}[8m\\u{fe01}\\u{3164}\\u{e0101}",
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
    agent.send("claude", "A secret", [picture("a")]);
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

  test("a message with the hub's tools only has an agent of its own, and the one from before goes on after it", () => {
    for (const app of ["claude", "codex"] as const) {
      const { agent, did, heard, opened } = setUp();
      agent.send(app, "one");
      opened[0]?.emit({ type: "text", text: "Hello" });
      agent.send(app, "Tell them", [], {}, true);
      opened[1]?.emit({ type: "text", text: "Two mails came." });
      agent.send(app, "Which?");
      agent.send(app, "Tell them more", [], {}, true);
      agent.reset();
      const name = (n: number) => (app === "codex" ? `codex ${n}` : `${n}`);
      assert.deepEqual(
        did,
        [
          ...[`1 send one`, `1 stop`, `2 send Tell them`, `2 stop`, `1 send Which?`],
          ...[`1 stop`, `2 send Tell them more`, `1 close`, `2 close`],
        ].map((line) => name(Number(line[0])) + line.slice(1)),
      );
      assert.deepEqual(
        opened.map(({ only }) => only),
        [undefined, true],
      );
      // Each hears what the other said, though both are the same app.
      assert.match(heard[1] ?? "", /Them: one\n\nThe other: Hello\n/);
      assert.match(heard[2] ?? "", /said:\n\nThem: Tell them\n\nThe other: Two mails came\.\n/);
      assert.match(heard[3] ?? "", /said:\n\nThem: Which\?\n/);
    }
  });

  test("only the one asked last is heard, asks, or uses the hub's tools, whatever another does by itself", async () => {
    for (const [to, only] of [
      ["codex", false],
      ["claude", true],
    ] as const) {
      const { agent, opened, events, hub } = setUp();
      const ran: string[] = [];
      const run = async (input: unknown) => {
        ran.push(String(input));
        return { output: "done", isError: false };
      };
      hub.tools = [{ name: "document", description: "", inputSchema: {}, run }];
      agent.send("claude", "Build it");
      opened[0]?.emit({ type: "end", end: "done" });
      agent.send(to, "Tell them", [], {}, only);
      const asked = opened[1]?.ask(question);
      events.length = 0;
      // What it left running is over, which wakes it.
      const use = (n: number) =>
        opened[n]?.tools?.()[0]?.run(`by ${n}`, new AbortController().signal);
      opened[0]?.emit({ type: "text", text: "Your build is done." });
      assert.equal(await opened[0]?.ask(question), false);
      assert.equal(await opened[0]?.choose(choices), undefined);
      assert.equal((await use(0))?.isError, true);
      opened[0]?.emit({ type: "end", end: "stopped" });
      assert.deepEqual([events, ran], [[], []], to);
      await use(1);
      opened[1]?.emit({ type: "text", text: "Two mails came." });
      assert.deepEqual(events, [{ by: to, type: "text", text: "Two mails came." }]);
      assert.deepEqual(ran, ["by 1"]);
      agent.stop();
      assert.equal(await asked, false);
    }
  });

  test("one with the hub's tools only puts nothing to anybody", async () => {
    const opened: Opening[] = [];
    const shown: AgentEvent[] = [];
    const agent = localAgent(
      { claude: spy(opened), codex: spy(opened) },
      tempFolder("oryxa-only"),
      () => ({ ...idle }),
      (event) => shown.push(event),
      undefined,
      false,
      async () => assert.fail("nobody is asked"),
      () => true,
    );
    agent.send("claude", "Tell them", [], {}, true);
    assert.equal(await opened[0]?.ask(question), false);
    assert.equal(await opened[0]?.choose(choices), undefined);
    assert.ok(opened[0] && !("prompt" in opened[0]) && !("takesPlans" in opened[0]));
    assert.deepEqual(shown, []);
  });

  test("a question still open is refused when another is asked, not when its own app is", async () => {
    const { agent, opened, events } = setUp();
    agent.send("codex", "Tell them", [], {}, true);
    agent.send("codex", "Paint it");
    const answer = opened[1]?.choose(choices);
    agent.send("codex", "The red one");
    assert.ok(!events.some(({ type }) => type === "answered"));
    agent.send("claude", "You do it");
    assert.equal(await answer, undefined);
    assert.equal(events.at(-1)?.type, "answered");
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

  test("the one switched to sees the pictures it missed, the newest, and each of them once", () => {
    const { agent, seen } = setUp();
    agent.send("claude", "Look.", [picture("a")]);
    agent.catchUp([{ who: "person", text: "In the cloud.", pictures: [picture("b")] }]);
    agent.send("codex", "You too.", [picture("c")]);
    agent.send("claude", "And?");
    agent.send("codex", "So?");
    assert.deepEqual(seen, [["a"], ["a", "b", "c"], ["b", "c"], []]);
    const many = Array.from({ length: MOST_PICTURES + 2 }, (_, n) => picture(`${n}`));
    agent.send("codex", "All of these.", many);
    assert.deepEqual([seen.at(-1)?.length, seen.at(-1)?.[0]], [MOST_PICTURES, "2"]);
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
    opened[0]?.emit({ type: "end", end: "done" });
    agent.send("codex", "two");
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
  const tool = (name: string): Offered => ({
    ...{ name, description: "", inputSchema: {} },
    run: async () => ({ output: "", isError: false }),
  });

  test("are offered as they are at each message, and not at all in the app's own window", () => {
    const { agent, opened, hub, folder } = setUp();
    agent.send("claude", "one");
    assert.deepEqual(opened[0]?.tools?.(), []);
    hub.tools = [tool("change_profile")];
    assert.deepEqual(
      opened[0]?.tools?.().map(({ name }) => name),
      ["change_profile"],
    );

    const drivers = { claude: spy(opened), codex: spy(opened) };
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
      { claude: driver("claude"), codex: driver("codex") },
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
    agent.send("codex", "continue");
    assert.match(heard[1] ?? "", /\(Asked: Color\?\) Blue/);
    assert.doesNotMatch(heard[1] ?? "", /TOP_SECRET_KEY/);

    // Stopping aborts any live-parked prompt immediately.
    promptReturn = (signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => resolve(undefined));
      });
    const waiting = opened[1]?.prompt?.({ kind: "plan", plan: "Do X" }, "Approve?");
    agent.stop();
    assert.equal(await waiting, undefined);
    assert.equal(promptSignal?.aborted, true);
  });

  test("a tool of this Mac's asks here, and the chat says meanwhile that it waits", async () => {
    const { agent, opened, events, hub } = setUp();
    hub.tools = [
      {
        ...{ name: "mac_tools_use", description: "", inputSchema: {} },
        run: async (_input, signal, ask) => {
          const yes = await ask({ ...question, tool: "postgres: query" }, signal);
          return { output: yes ? "Ran" : "No", isError: !yes };
        },
      },
    ];
    agent.send("claude", "one");
    const use = () => opened[0]?.tools?.()[0]?.run({}, new AbortController().signal);
    const first = use();
    await Promise.resolve();
    agent.answer(idOf(events), true);
    assert.equal((await first)?.output, "Ran");
    assert.deepEqual(
      events.map((event) => (event.type === "status" ? event.status : event.type)),
      [
        { kind: "waiting_on_mac", what: "use postgres: query", tool: "postgres: query" },
        ...["ask", "answered"],
        { kind: "clear" },
      ],
    );
    // With another question still open, the chat goes on saying that it waits.
    const other = opened[0]?.ask(question);
    const otherId = idOf(events);
    const beside = use();
    await Promise.resolve();
    agent.answer(idOf(events), true);
    await beside;
    const last = () => events.findLast(({ type }) => type === "status");
    assert.ok(last()?.type === "status" && !JSON.stringify(last()).includes("clear"));
    agent.answer(otherId, false);
    await other;
    // Stopped, overtaken by the other app, or without a yes in so many words, it is a no.
    const second = use();
    await Promise.resolve();
    agent.stop();
    assert.equal((await second)?.output, "No");
    const third = use();
    await Promise.resolve();
    agent.answer(idOf(events), "yes");
    assert.equal((await third)?.output, "No");
    agent.send("codex", "two");
    assert.equal((await use())?.output, "This action was not run.");
  });

  test("goes on in the same conversation where a clock began a message between two of theirs", () => {
    const opened: Opening[] = [];
    let alone = false;
    const drivers = { claude: spy(opened), codex: spy(opened) };
    const folder = tempFolder("alone");
    const isAlone = () => alone;
    const agent = localAgent(
      ...([drivers, folder, () => idle, () => {}, undefined, false] as const),
      ...([undefined, undefined, isAlone] as const),
    );
    agent.send("claude", "one");
    alone = true;
    agent.send("claude", "two");
    assert.deepEqual([opened.length, opened[0]?.alone?.()], [1, true]);
  });
});
