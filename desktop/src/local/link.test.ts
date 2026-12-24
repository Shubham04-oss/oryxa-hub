import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import type { Down, Up } from "../../../agent/lib/mac-link.ts";
import type { App, Check, Driver, Opening, Question, TurnEvent } from "./driver.ts";
import { backoff, IDLE_MS, type MacLink, macLink, messages, SILENCE_MS } from "./link.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const streamOf = (...chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(bytes(chunk));
      controller.close();
    },
  });
async function all(stream: AsyncIterable<unknown>) {
  const got: unknown[] = [];
  for await (const one of stream) got.push(one);
  return got;
}

test("messages are read however they are cut up, and heartbeats are only signs of life", async () => {
  let heard = 0;
  const stream = streamOf(
    ": ping\n\n",
    'data: {"a":1}\n\nda',
    'ta: {"b":"é',
    '\\n"}\n',
    '\n: ping\n\ndata: {"c":\r\ndata: 3}\r\n\r\n',
    // The line broke here: half a message is none.
    'data: {"d":4}',
  );
  assert.deepEqual(await all(messages(stream, () => heard++)), [{ a: 1 }, { b: "é\n" }, { c: 3 }]);
  assert.equal(heard, 6);
  // A letter of more than one byte, cut in two.
  const [half, rest] = [bytes('data: "é"\n\n').slice(0, 8), bytes('data: "é"\n\n').slice(8)];
  const cut = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(half);
      controller.enqueue(rest);
      controller.close();
    },
  });
  assert.deepEqual(await all(messages(cut)), ["é"]);
});

test("each try waits longer than the last, up to a minute", () => {
  assert.deepEqual(
    [0, 1, 2, 5, 6, 60].map((tries) => backoff(tries, 1)),
    [1000, 2000, 4000, 32_000, 60_000, 60_000],
  );
  assert.equal(backoff(0, 0), 500);
});

const KEY_FREE = /x-oryxa|cookie|origin/i;

describe("this Mac's end of the line", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  const open: MacLink[] = [];
  afterEach(() => {
    for (const link of open.splice(0)) link.close();
    mock.timers.reset();
  });

  /** Lets everything waiting run, a little time at a time, until something is so. */
  async function until(what: () => unknown, step = 50) {
    for (let n = 0; n < 200; n++) {
      if (what()) return;
      mock.timers.tick(step);
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.fail(`never: ${what}`);
  }
  const settle = async () => {
    for (let n = 0; n < 10; n++) {
      mock.timers.tick(50);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  /** A hub and two AI apps that do only what the test says. */
  function setUp({ status = "ready" }: { status?: Check["status"] } = {}) {
    type Line = { down: (down: Down) => void; drop: () => void; ended: boolean };
    const lines: Line[] = [];
    const posts: Up[][] = [];
    const did: string[] = [];
    const opened: { app: App; opening: Opening }[] = [];
    const asked: { question: Question; closed: AbortSignal; answer: (yes: boolean) => void }[] = [];
    /** What the hub answers with next, before going back to 200. */
    const answers: { link: number[]; events: number[] } = { link: [], events: [] };
    const hub = { renews: false, renewals: 0 };

    const driver = (app: App): Driver => ({
      check: async () => ({ status }),
      signIn: async () => undefined,
      open(opening) {
        opened.push({ app, opening });
        const n = `${app} ${opened.length}`;
        return {
          send: (text, { about, permission }, before = "") =>
            did.push(
              `${n} send ${text}`,
              ...(about ? [`as ${about}, ${permission}`] : []),
              ...(before ? [`before ${before}`] : []),
            ),
          stop: () => did.push(`${n} stop`),
          close: () => did.push(`${n} close`),
        };
      },
    });
    const link = macLink({
      async request(path, init) {
        assert.doesNotMatch(JSON.stringify(init), KEY_FREE, "main adds who and which Mac this is");
        const refused = answers[path].shift();
        if (refused) return new Response(null, { status: refused });
        if (path === "events") {
          posts.push((JSON.parse(init.body as string) as { events: Up[] }).events);
          return Response.json({ ok: true });
        }
        const line: Line = { down: () => {}, drop: () => {}, ended: false };
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const end = (how: () => void) => {
              if (!line.ended) how();
              line.ended = true;
            };
            controller.enqueue(bytes(": ping\n\n"));
            line.down = (down) => controller.enqueue(bytes(`data: ${JSON.stringify(down)}\n\n`));
            line.drop = () => end(() => controller.close());
            init.signal?.addEventListener("abort", () =>
              end(() => controller.error(new Error("aborted"))),
            );
          },
        });
        lines.push(line);
        return new Response(body);
      },
      async renew() {
        hub.renewals++;
        return hub.renews;
      },
      drivers: { claude: driver("claude"), codex: driver("codex") },
      folder: join(mkdtempSync(join(tmpdir(), "oryxa-link-")), "Workspace"),
      ask: (question, closed) =>
        new Promise((answer) => {
          asked.push({ question, closed, answer });
        }),
    });
    open.push(link);
    const events = () => posts.flat();
    return {
      ...{ link, lines, posts, did, opened, asked, answers, hub, events },
      emit: (event: TurnEvent, which = opened.length - 1) => opened[which]?.opening.emit(event),
      /** On the line, with one turn asked for and begun. */
      async begin(over: Partial<Extract<Down, { type: "turn" }>> = {}) {
        link.wake();
        await until(() => lines.length === 1);
        lines[0]?.down(turn(over));
        await until(() => did.length > 0);
      },
    };
  }
  const turn = (over: Partial<Extract<Down, { type: "turn" }>> = {}): Down => ({
    ...{ type: "turn", session: "ses_a", turn: "ses_a.turn_0", at: 1, app: "claude", text: "Hi" },
    ...{ history: [], about: "", permission: "ask", tools: [], ...over },
  });
  const nth = { turn: "ses_a.turn_0", at: 1 };

  test("a turn is done here, and goes back as numbered events, a line for each step", async () => {
    const { begin, emit, did, events, posts } = setUp();
    await begin({ about: "You are Atlas.", permission: "do_anything" });
    assert.deepEqual(did, ["claude 1 send Hi", "as You are Atlas., do_anything"]);
    emit({ type: "text", text: "On" });
    await until(() => posts.length === 1);
    // What comes while a post is on its way goes in the next one, together.
    for (const text of [" it", ". ", "Now."]) emit({ type: "text", text });
    const command = "cat > .env <<EOF\nSECRET=1\nEOF";
    emit({ type: "call", call: { id: "c1", kind: "command", text: command } });
    emit({ type: "called", id: "c1", outcome: "done" });
    emit({ type: "end", end: "done" });
    await until(() => events().at(-1)?.type === "end");
    assert.deepEqual(events(), [
      { ...nth, n: 1, type: "text", text: "On" },
      { ...nth, n: 2, type: "text", text: " it. Now." },
      { ...nth, n: 3, type: "step", step: "c1", kind: "command", text: "cat > .env <<EOF …" },
      { ...nth, n: 4, type: "stepped", step: "c1", outcome: "done" },
      { ...nth, n: 5, type: "end", end: "done" },
    ]);
    // Said with no reply open: there is nowhere for it to go.
    emit({ type: "text", text: "The server stopped." });
    await settle();
    assert.equal(events().length, 5);
  });

  test("a step asked for again is told again from the start, and not done again", async () => {
    const { begin, emit, did, events, lines, posts } = setUp();
    await begin();
    emit({ type: "text", text: "One" });
    await until(() => events().length === 1);
    // The hub restarted: the line drops, and what is said meanwhile waits here.
    lines[0]?.drop();
    await settle();
    emit({ type: "text", text: "Two" });
    await until(() => lines.length === 2);
    posts.length = 0;
    lines[1]?.down(turn());
    await until(() => events().length === 2);
    assert.deepEqual(events(), [
      { ...nth, n: 1, type: "text", text: "One" },
      { ...nth, n: 2, type: "text", text: "Two" },
    ]);
    emit({ type: "end", end: "done" });
    await until(() => events().length === 3);
    // Even one that is over: its log is kept until the chat's next turn.
    lines[1]?.down(turn());
    await until(() => events().length === 6);
    assert.deepEqual(
      events().map(({ n }) => n),
      [1, 2, 3, 1, 2, 3],
    );
    assert.deepEqual(did, ["claude 1 send Hi"]);
  });

  test("one agent per chat, told what was said in the cloud since it last answered", async () => {
    const { begin, emit, did, lines } = setUp();
    await begin();
    emit({ type: "text", text: "Hello" });
    emit({ type: "end", end: "done" });
    const history = [
      { at: 1, who: "person" as const, text: "Hi" },
      { at: 1, who: "agent" as const, text: "Hello" },
      { at: 2, who: "person" as const, text: "And the cloud?" },
      { at: 2, who: "agent" as const, text: "Here." },
    ];
    lines[0]?.down(turn({ turn: "ses_a.turn_2", at: 3, text: "Back", history }));
    await until(() => did.length === 3);
    assert.equal(did[1], "claude 1 send Back");
    assert.match(did[2] ?? "", /Them: And the cloud\?\n\nThe other: Here\./);
    assert.doesNotMatch(did[2] ?? "", /Hello/, "it said that itself");
    // Another chat has its own agent, which knows nothing of this one.
    lines[0]?.down(turn({ session: "ses_b", turn: "ses_b.turn_0" }));
    await until(() => did.length === 4);
    assert.equal(did[3], "claude 2 send Hi");
  });

  test("stop cuts it short, and says nothing more of it", async () => {
    const { begin, emit, did, events, lines } = setUp();
    await begin();
    lines[0]?.down({ type: "stop", turn: "ses_b.turn_0" });
    await settle();
    assert.deepEqual(did, ["claude 1 send Hi"], "another turn's");
    lines[0]?.down({ type: "stop", turn: "ses_a.turn_0" });
    await until(() => did.length === 2);
    assert.equal(did[1], "claude 1 stop");
    emit({ type: "text", text: "late" });
    emit({ type: "end", end: "stopped" });
    await settle();
    assert.deepEqual(events(), []);
  });

  test("a second message waits for the first to stop, then starts", async () => {
    const { begin, emit, did, events, lines } = setUp();
    await begin();
    lines[0]?.down({ type: "stop", turn: "ses_a.turn_0" });
    lines[0]?.down(turn({ at: 2, text: "Wait, no" }));
    await until(() => did.includes("claude 1 stop"));
    await settle();
    assert.ok(!did.includes("claude 1 send Wait, no"));
    emit({ type: "text", text: "of the first" });
    emit({ type: "end", end: "stopped" });
    await until(() => did.includes("claude 1 send Wait, no"));
    emit({ type: "text", text: "Yes?" });
    await until(() => events().length > 0);
    assert.deepEqual(events(), [{ turn: "ses_a.turn_0", at: 2, n: 1, type: "text", text: "Yes?" }]);
  });

  test("leaving the workspace is asked about here, and never put to the hub", async () => {
    const { begin, opened, asked, events, lines } = setUp();
    await begin();
    const question = { what: "Run this?", detail: "sudo ls", lasts: "once" } as const;
    const first = opened[0]?.opening.ask(question);
    await until(() => asked.length === 1);
    assert.deepEqual(asked[0]?.question, question);
    asked[0]?.answer(true);
    assert.equal(await first, true);
    const second = opened[0]?.opening.ask(question);
    await until(() => asked.length === 2);
    lines[0]?.down({ type: "stop", turn: "ses_a.turn_0" });
    assert.equal(await second, false, "a stopped turn's question is a no");
    assert.equal(asked[1]?.closed.aborted, true, "and its card goes");
    asked[1]?.answer(true);
    await settle();
    assert.deepEqual(events(), []);
  });

  test("a question about the work ends the reply, and is answered in the chat", async () => {
    const { begin, opened, emit, events } = setUp();
    await begin();
    const options = [{ label: "Red", description: "Warm" }];
    void opened[0]?.opening.choose([{ question: "Which colour?", options, many: false }]);
    emit({ type: "end", end: "stopped" });
    await until(() => events().at(-1)?.type === "end");
    assert.deepEqual(events(), [
      { ...nth, n: 1, type: "text", text: "\n\nWhich colour?\n- Red: Warm" },
      { ...nth, n: 2, type: "end", end: "done" },
    ]);
  });

  test("an AI app that can't answer says so at once", async () => {
    for (const [status, end] of [
      ["signed_out", "signed_out"],
      ["not_installed", "failed"],
      ["too_old", "failed"],
    ] as const) {
      const { link, lines, did, events } = setUp({ status });
      link.wake();
      await until(() => lines.length === 1);
      lines[0]?.down(turn());
      await until(() => events().length === 1);
      assert.deepEqual(events(), [{ ...nth, n: 1, type: "end", end }]);
      assert.deepEqual(did, []);
    }
  });

  test("the answer to a call it never made ends the turn, which would wait forever", async () => {
    const { link, lines, events } = setUp();
    link.wake();
    await until(() => lines.length === 1);
    lines[0]?.down({ type: "result", ...nth, call: "c1", output: 1, isError: false });
    await until(() => events().length === 1);
    assert.deepEqual(events(), [{ ...nth, n: 1, type: "end", end: "failed" }]);
  });

  test("the line comes back by itself, later each time it is refused", async () => {
    const { link, lines, answers, hub } = setUp();
    mock.method(Math, "random", () => 1);
    answers.link.push(503, 401, 503);
    link.wake();
    await settle();
    assert.equal(answers.link.length, 2);
    await until(() => answers.link.length === 1, 100);
    assert.equal(hub.renewals, 1, "a sign-in that ran out is renewed once");
    await until(() => lines.length === 1, 500);
    lines[0]?.drop();
    await until(() => lines.length === 2, 100);
    mock.restoreAll();
  });

  test("a line gone silent is given up, and a heartbeat keeps one", async () => {
    const { link, lines } = setUp();
    link.wake();
    await until(() => lines.length === 1);
    // `settle` takes half a second itself.
    mock.timers.tick(SILENCE_MS - 1000);
    lines[0]?.down({ type: "stop", turn: "x" });
    await settle();
    mock.timers.tick(SILENCE_MS - 1000);
    await settle();
    assert.equal(lines[0]?.ended, false);
    mock.timers.tick(1000);
    await until(() => lines.length === 2);
    assert.equal(lines[0]?.ended, true);
  });

  test("a post that is refused is sent again, whole, on a new line", async () => {
    const { begin, emit, events, answers, lines, hub, did } = setUp();
    await begin();
    // Signed out for a moment, then a hub that lost this Mac's line.
    hub.renews = true;
    answers.events.push(401, 409);
    emit({ type: "text", text: "One" });
    await until(() => lines.length === 2);
    assert.equal(hub.renewals, 1);
    lines[1]?.down(turn());
    await until(() => events().length === 1);
    assert.deepEqual(events(), [{ ...nth, n: 1, type: "text", text: "One" }]);
    // A hub that takes none of it ends the turn, rather than being asked forever.
    answers.events.push(400);
    emit({ type: "text", text: "Two" });
    await until(() => events().length === 2);
    assert.deepEqual(events()[1], { ...nth, n: 2, type: "end", end: "failed" });
    assert.equal(did.at(-1), "claude 1 stop");
  });

  test("another Mac on the line stops the work here, until the person comes back", async () => {
    const { begin, link, lines, did } = setUp();
    await begin();
    lines[0]?.down({ type: "replaced" });
    await until(() => did.includes("claude 1 stop"));
    await until(() => lines[0]?.ended);
    mock.timers.tick(10 * 60_000);
    await settle();
    assert.equal(lines.length, 1, "the two never take it from each other in turns");
    link.wake();
    await until(() => lines.length === 2);
  });

  test("a new sign-in takes the line once no work is under way; signing out ends it all", async () => {
    const { begin, link, lines, emit, did } = setUp();
    await begin();
    link.signedIn();
    await settle();
    assert.equal(lines.length, 1);
    emit({ type: "end", end: "done" });
    link.signedIn();
    await until(() => lines[0]?.ended);
    assert.equal(lines[1]?.ended, false, "the old line goes only once the new one is up");
    link.close();
    await until(() => lines[1]?.ended);
    assert.equal(did.at(-1), "claude 1 close");
    mock.timers.tick(10 * 60_000);
    await settle();
    assert.equal(lines.length, 2);
  });

  test("an agent left alone for long is closed, and so is the oldest of many", async () => {
    const { begin, emit, did, lines } = setUp();
    await begin();
    for (const n of [1, 2, 3, 4, 5]) {
      emit({ type: "end", end: "done" });
      lines[0]?.down(turn({ session: `ses_${n}`, turn: `ses_${n}.turn_0` }));
      await until(() => did.includes(`claude ${n + 1} send Hi`));
    }
    assert.deepEqual(
      did.filter((line) => line.endsWith("close")),
      ["claude 1 close"],
    );
    // One still at work is never closed.
    mock.timers.tick(IDLE_MS);
    await settle();
    assert.deepEqual(did.filter((line) => line.endsWith("close")).length, 5);
    assert.ok(!did.includes("claude 6 close"));
  });
});
