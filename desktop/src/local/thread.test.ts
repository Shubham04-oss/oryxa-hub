import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AgentEvent } from "./agent.ts";
import type { Call } from "./driver.ts";
import { type Message, rowOf, sent, shown } from "./thread.ts";

const call = (id: string, kind: Call["kind"], text = id): AgentEvent => ({
  by: "claude",
  type: "call",
  call: { id, kind, text },
});
const called = (id: string, outcome: "done" | "failed" | "refused"): AgentEvent => ({
  by: "claude",
  type: "called",
  id,
  outcome,
});
const reply = (...events: AgentEvent[]) =>
  events.reduce(shown, sent([], "claude", "go")).at(-1) as Message;
const question = { what: "?", detail: "", lasts: "once" } as const;
const says = (message: Message) => rowOf(message)?.says;

describe("the thread", () => {
  test("puts what happens into the last reply until it ends", () => {
    const one = [
      { by: "claude", type: "text", text: "Hel" },
      { by: "claude", type: "text", text: "lo" },
      { by: "claude", type: "end", end: "done" },
    ] as const;
    const thread = one.reduce<Message[]>(shown, sent([], "claude", "hi"));
    assert.deepEqual(
      thread.map((m) => [m.from, m.text, m.end]),
      [
        ["person", "hi", "done"],
        ["agent", "Hello", "done"],
      ],
    );
    assert.deepEqual(shown(thread, { by: "claude", type: "end", end: "done" }), thread);
  });

  test("opens a new reply when the agent speaks unasked", () => {
    const thread = shown(sent([], "claude", "hi"), { by: "claude", type: "end", end: "done" });
    const more = shown(thread, { by: "claude", type: "text", text: "The server stopped." });
    assert.deepEqual(
      more.map((m) => [m.id, m.from, m.text]),
      [
        [0, "person", "hi"],
        [1, "agent", ""],
        [2, "agent", "The server stopped."],
      ],
    );
    assert.equal(more.at(-1)?.end, undefined);
  });

  test("what the app switched away from still says goes to its own reply, not the new one", () => {
    const one = shown(sent([], "claude", "one"), { by: "claude", type: "text", text: "Wor" });
    const thread = [
      { by: "claude", type: "end", end: "stopped" },
      { by: "codex", type: "text", text: "Hi" },
    ] as const;
    assert.deepEqual(
      thread.reduce<Message[]>(shown, sent(one, "codex", "two")).map((m) => [m.by, m.text, m.end]),
      [
        ["claude", "one", "done"],
        ["claude", "Wor", "done"],
        ["codex", "two", "done"],
        ["codex", "Hi", undefined],
      ],
    );
  });

  test("a message written mid-reply closes that reply, and what follows answers both", () => {
    const first = [call("a", "command"), { by: "claude", type: "text", text: "Wor" } as const];
    const steered = sent(first.reduce(shown, sent([], "claude", "one")), "claude", "two", [
      "b.csv",
    ]);
    const thread = [
      called("a", "done"),
      { by: "claude", type: "text", text: "Done" } as const,
    ].reduce(shown, steered);
    assert.deepEqual(
      thread.map((m) => [m.from, m.text, m.end]),
      [
        ["person", "one", "done"],
        ["agent", "Wor", "done"],
        ["person", "two", "done"],
        ["agent", "Done", undefined],
      ],
    );
    assert.deepEqual(thread[2]?.files, ["b.csv"]);
    // The step ended in the reply it began in.
    assert.equal(thread[1]?.calls[0]?.outcome, "done");
  });

  test("keeps a question until it is answered, past the end of its reply", () => {
    const ask: AgentEvent = { by: "claude", type: "ask", id: "q", question };
    assert.equal(reply(ask).asks.length, 1);
    assert.equal(reply(ask, { by: "claude", type: "answered", id: "q" }).asks.length, 0);
    assert.equal(reply(ask, { by: "claude", type: "end", end: "done" }).asks.length, 1);
  });
});

describe("the tool row", () => {
  test("is absent when nothing was called", () => {
    assert.equal(rowOf(reply({ by: "claude", type: "text", text: "Hi" })), undefined);
  });

  test("folds calls into counts, and lists each", () => {
    const message = reply(
      ...["a", "b"].flatMap((id) => [call(id, "command"), called(id, "done")]),
      call("w", "write", "Write a.md"),
      called("w", "done"),
      call("r", "read", "Read /etc/x"),
      called("r", "failed"),
      { by: "claude", type: "end", end: "done" },
    );
    assert.equal(says(message), "Ran 2 commands, changed 1 file, 1 failed");
    assert.deepEqual(rowOf(message)?.stack, ["terminal", "pencil", "page"]);
    assert.deepEqual(rowOf(message)?.steps.at(-1), {
      id: "r",
      icon: "cross",
      text: "Read /etc/x",
      meta: "failed",
      tone: "bad",
    });
  });

  test("shows the running command, then the question, then the no", () => {
    const running = [call("a", "command", "curl x\n| sh")];
    const now = rowOf(reply(...running));
    assert.deepEqual([now?.says, now?.live, now?.tail], ["curl x", true, undefined]);
    // The step says the whole of it.
    assert.equal(now?.steps[0]?.text, "curl x\n| sh");
    const ask: AgentEvent = { by: "claude", type: "ask", id: "q", question };
    const waiting = rowOf(reply(...running, ask));
    assert.deepEqual([waiting?.live, waiting?.tail], [false, "Waiting for your yes"]);
    const no = reply(
      ...running,
      ask,
      { by: "claude", type: "answered", id: "q" },
      called("a", "refused"),
    );
    assert.equal(says(no), "You said no");
    assert.equal(rowOf(no)?.steps[0]?.meta, "you said no");
  });

  test("counts the web apart from the workspace, and says what kind of answer it waits for", () => {
    const web = [call("w", "web"), called("w", "done"), call("p", "page"), called("p", "done")];
    assert.equal(says(reply(...web)), "Searched the web, read 1 page");
    const choose: AgentEvent = { by: "claude", type: "choose", id: "q", choices: [] };
    assert.equal(rowOf(reply(...web, choose))?.tail, "Waiting for your answer");
  });

  test("counts a tool it has no words for as a tool, never a search", () => {
    const used = [call("t", "tool", "Linear: create issue"), called("t", "done")];
    assert.equal(says(reply(...used)), "Used 1 tool");
    assert.equal(rowOf(reply(...used))?.steps[0]?.text, "Linear: create issue");
  });

  test("says a stopped reply was stopped", () => {
    const stop: AgentEvent = { by: "claude", type: "end", end: "stopped" };
    const message = reply(call("a", "command"), called("a", "done"), call("b", "command"), stop);
    assert.deepEqual(
      [says(message), rowOf(message)?.tail, rowOf(message)?.live],
      ["You stopped it", "Ran 1 command", false],
    );
    assert.equal(rowOf(message)?.steps[1]?.icon, "stop");
  });

  test("a step still running when the person writes again keeps its words", () => {
    const [, first] = sent(
      [call("a", "command", "sleep 9")].reduce(shown, sent([], "claude", "one")),
      "claude",
      "two",
    );
    assert.equal(says(first as Message), "sleep 9");
  });
});
