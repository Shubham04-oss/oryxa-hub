import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type AgentEvent, localAgent } from "./agent.ts";
import type { Driver, Opening } from "./driver.ts";

/** An agent whose driver only writes down what it is told. */
function setUp(folder = join(mkdtempSync(join(tmpdir(), "oryxa-")), "Oryxa", "Workspace")) {
  const did: string[] = [];
  const opened: Opening[] = [];
  const driver: Driver = {
    check: async () => "ready",
    signIn: async () => undefined,
    open(opening) {
      opened.push(opening);
      const n = opened.length;
      return {
        send: (text) => did.push(`${n} send ${text}`),
        stop: () => did.push(`${n} stop`),
        close: () => did.push(`${n} close`),
      };
    },
  };
  const events: AgentEvent[] = [];
  const agent = localAgent(driver, folder, (event) => events.push(event));
  return { agent, did, opened, events, folder };
}
const question = { what: "Run this?", detail: "ls" };
const idOf = (events: AgentEvent[]) => {
  const ask = events.findLast((e) => e.type === "ask");
  return ask?.type === "ask" ? ask.id : assert.fail("nothing was asked");
};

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

  test("waits for the person, and does what they say", async () => {
    const { agent, opened, events } = setUp();
    agent.send("go");
    for (const yes of [true, false]) {
      const answer = opened[0]?.ask(question);
      agent.answer("not-a-question", true);
      assert.equal(events.at(-1)?.type, "ask");
      agent.answer(idOf(events), yes);
      assert.equal(await answer, yes);
      assert.equal(events.at(-1)?.type, "answered");
    }
  });

  test("stopping, or leaving, is a no to every question waiting", async () => {
    for (const leave of ["stop", "reset"] as const) {
      const { agent, opened } = setUp();
      agent.send("go");
      const answers = [opened[0]?.ask(question), opened[0]?.ask(question)];
      agent[leave]();
      assert.deepEqual(await Promise.all(answers), [false, false]);
    }
  });

  test("a workspace that can't be made is a failed reply, not a stuck one", () => {
    const file = join(mkdtempSync(join(tmpdir(), "oryxa-")), "Oryxa");
    writeFileSync(file, "in the way");
    const { agent, did, events } = setUp(join(file, "Workspace"));
    agent.send("go");
    assert.deepEqual(events, [{ type: "end", end: "failed" }]);
    assert.deepEqual(did, []);
  });
});
