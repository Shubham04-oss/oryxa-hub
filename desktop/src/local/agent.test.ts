import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type AgentEvent, type Attached, localAgent } from "./agent.ts";
import type { Agent, Driver, Opening } from "./driver.ts";

/** An agent whose driver only writes down what it is told. */
function setUp(folder = join(mkdtempSync(join(tmpdir(), "oryxa-")), "Oryxa", "Workspace")) {
  const did: string[] = [];
  const opened: Opening[] = [];
  const driver: Driver = {
    check: async () => ({ status: "ready" }),
    signIn: async () => undefined,
    open(opening) {
      opened.push(opening);
      const n = opened.length;
      return {
        send: (text, { about }) => did.push(`${n} send ${text}${about && ` as ${about}`}`),
        stop: () => did.push(`${n} stop`),
        close: () => did.push(`${n} close`),
      };
    },
  };
  const events: AgentEvent[] = [];
  const now: Agent = { about: "", permission: "ask" };
  const show = (event: AgentEvent) => events.push(event);
  const agent = localAgent(driver, folder, () => ({ ...now }), show);
  return { agent, did, opened, events, folder, now };
}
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
    agent.send("one");
    assert.ok(existsSync(folder));
    agent.send("two");
    agent.reset();
    agent.send("three");
    assert.deepEqual(did, ["1 send one", "1 send two", "1 close", "2 send three"]);
  });

  test("is, at each message, the agent its person has set up by then", () => {
    const { agent, did, now } = setUp();
    agent.send("one");
    now.about = "Atlas";
    agent.send("two");
    assert.deepEqual(did, ["1 send one", "1 send two as Atlas"]);
  });

  test("waits for the person, and only a plain yes is a yes", async () => {
    const { agent, opened, events } = setUp();
    agent.send("go");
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

  test("takes a choice only when every question has an answer", async () => {
    const { agent, opened, events } = setUp();
    agent.send("go");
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
      agent.send("go");
      const answers = [opened[0]?.ask(question), opened[0]?.choose(choices)];
      agent[leave]();
      assert.deepEqual(await Promise.all(answers), [false, undefined]);
    }
  });

  test("puts attached files in the workspace, and tells the agent their names", () => {
    const { agent, did, folder } = setUp();
    agent.send("Read this", [file("list.csv", "a,b")]);
    assert.equal(readFileSync(join(folder, "list.csv"), "utf8"), "a,b");
    assert.deepEqual(did, ['1 send Read this\n\nI put these files in your workspace: "list.csv"']);
  });

  test("never writes over a file, outside the workspace, or a hidden one", () => {
    const { agent, folder } = setUp();
    agent.send("one", [file("list.csv", "first")]);
    agent.send("two", [file("list.csv"), file("list.csv"), file("../../../.zshrc"), file("..")]);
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
    const inTheWay = join(mkdtempSync(join(tmpdir(), "oryxa-")), "Oryxa");
    writeFileSync(inTheWay, "");
    const { agent, did, events } = setUp(join(inTheWay, "Workspace"));
    agent.send("go");
    assert.deepEqual(events, [{ type: "end", end: "failed" }]);
    assert.deepEqual(did, []);
  });
});
