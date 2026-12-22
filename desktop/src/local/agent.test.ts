import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type AgentEvent, localAgent } from "./agent.ts";
import type { Driver, Result, Turn } from "./driver.ts";

const workspace = () => join(mkdtempSync(join(tmpdir(), "oryxa-")), "Oryxa", "Workspace");
const driver = (run: (turn: Turn) => Promise<Result>): Driver => ({
  check: async () => "ready",
  signIn: async () => undefined,
  run,
});
const asksOnce = driver(async (turn) => {
  const yes = await turn.ask({ what: "Run this?", detail: "ls" });
  turn.emit({ type: "text", text: yes ? "ran" : "did not" });
  return { end: turn.signal.aborted ? "stopped" : "done", conversation: "c1" };
});
const saw = (events: AgentEvent[]) =>
  events.map((e) => (e.type === "end" ? e.end : e.type === "text" ? e.text : e.type));
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Waits for the agent's question and gives its id. */
async function question(events: AgentEvent[]) {
  for (let i = 0; i < 100; i++) {
    const ask = events.find((e) => e.type === "ask");
    if (ask?.type === "ask") return ask.id;
    await tick();
  }
  return assert.fail("nothing was asked");
}

describe("a local agent", () => {
  test("makes the workspace, and carries its conversation from turn to turn", async () => {
    const folder = workspace();
    const turns: (string | undefined)[] = [];
    const agent = localAgent(
      driver(async (turn) => {
        assert.ok(existsSync(turn.folder));
        turns.push(turn.conversation);
        return { end: "done", conversation: "c1" };
      }),
      folder,
      () => undefined,
    );
    await agent.send("one");
    await agent.send("two");
    agent.reset();
    await agent.send("three");
    assert.deepEqual(turns, [undefined, "c1", undefined]);
  });

  test("waits for the person, and does what they say", async () => {
    for (const [yes, outcome] of [
      [true, "ran"],
      [false, "did not"],
    ] as const) {
      const events: AgentEvent[] = [];
      const agent = localAgent(asksOnce, workspace(), (e) => events.push(e));
      const turn = agent.send("go");
      const id = await question(events);
      agent.answer("not-a-question", true);
      await tick();
      assert.deepEqual(saw(events), ["ask"]);
      agent.answer(id, yes);
      await turn;
      assert.deepEqual(saw(events), ["ask", "answered", outcome, "done"]);
    }
  });

  test("stopping answers no to what it was waiting on", async () => {
    const events: AgentEvent[] = [];
    const agent = localAgent(asksOnce, workspace(), (e) => events.push(e));
    const turn = agent.send("go");
    await question(events);
    agent.stop();
    await turn;
    assert.deepEqual(saw(events), ["ask", "answered", "did not", "stopped"]);
  });

  // The page enables Send on the end: a message sent at that moment was once dropped.
  test("is free for the next message by the time a turn's end is shown", async () => {
    let turns = 0;
    const events: AgentEvent[] = [];
    const agent = localAgent(
      driver(async () => {
        turns += 1;
        return { end: "done" };
      }),
      workspace(),
      (event) => {
        events.push(event);
        if (event.type === "end" && turns === 1) void agent.send("again");
      },
    );
    await agent.send("go");
    for (let i = 0; i < 100 && events.length < 2; i++) await tick();
    assert.equal(turns, 2);
  });

  test("runs one turn at a time", async () => {
    let turns = 0;
    let finish = () => {};
    const agent = localAgent(
      driver(async () => {
        turns += 1;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { end: "done" };
      }),
      workspace(),
      () => undefined,
    );
    const first = agent.send("one");
    await agent.send("two");
    while (turns === 0) await tick();
    finish();
    await first;
    assert.equal(turns, 1);
  });

  test("shows nothing of a conversation the person left, and doesn't carry it on", async () => {
    const events: AgentEvent[] = [];
    const seen: (string | undefined)[] = [];
    const agent = localAgent(
      driver(async (turn) => {
        seen.push(turn.conversation);
        if (seen.length === 1) return asksOnce.run(turn);
        return { end: "done" };
      }),
      workspace(),
      (e) => events.push(e),
    );
    const left = agent.send("old");
    await question(events);
    agent.reset();
    events.length = 0;
    await Promise.all([left, agent.send("new")]);
    assert.deepEqual(saw(events), ["done"]);
    assert.deepEqual(seen, [undefined, undefined]);
  });

  test("a driver that throws is a failed turn, not a stuck one", async () => {
    const events: AgentEvent[] = [];
    const broken = driver(async () => {
      throw new Error("broken");
    });
    await localAgent(broken, workspace(), (e) => events.push(e)).send("go");
    assert.deepEqual(events, [{ type: "end", end: "failed" }]);
  });
});
