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
const words = (message: Message) => rowOf(message)?.parts.map((p) => p.text);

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
    assert.deepEqual(words(message), ["Ran 2 commands", "Changed 1 file", "1 failed"]);
    assert.deepEqual(rowOf(message)?.calls.at(-1), {
      id: "r",
      text: "Read /etc/x",
      meta: "failed",
    });
  });

  test("shows the running command, then the question, then the no", () => {
    const running = [call("a", "command", "curl x\n| sh")];
    assert.deepEqual(rowOf(reply(...running))?.parts, [{ text: "curl x", tone: "live" }]);
    const ask: AgentEvent = { by: "claude", type: "ask", id: "q", question };
    assert.equal(rowOf(reply(...running, ask))?.glyph, "waiting");
    const no = reply(
      ...running,
      ask,
      { by: "claude", type: "answered", id: "q" },
      called("a", "refused"),
    );
    assert.deepEqual(words(no), ["You said no"]);
    assert.equal(rowOf(no)?.glyph, "refused");
  });

  test("counts the web apart from the workspace, and says what kind of answer it waits for", () => {
    const web = [call("w", "web"), called("w", "done"), call("p", "page"), called("p", "done")];
    assert.deepEqual(words(reply(...web)), ["Searched the web", "Read 1 page"]);
    const choose: AgentEvent = { by: "claude", type: "choose", id: "q", choices: [] };
    assert.equal(words(reply(...web, choose))?.at(-1), "Waiting for your answer");
  });

  test("says a stopped reply was stopped", () => {
    const message = reply(call("a", "command"), { by: "claude", type: "end", end: "stopped" });
    assert.deepEqual(words(message), ["Stopped"]);
    assert.equal(rowOf(message)?.glyph, "stopped");
  });
});
