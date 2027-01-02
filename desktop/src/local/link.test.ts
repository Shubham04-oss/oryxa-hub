import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import {
  type BrowseAnswer,
  type Down,
  type PageStep,
  type Up,
  upBody,
} from "../../../agent/lib/mac-link.ts";
import { tempFolder } from "../test-kit.ts";
import type { App, Check, Driver, Opening, Question, TurnEvent } from "./driver.ts";
import {
  backoff,
  boundPrompt,
  IDLE_MS,
  type LinkState,
  type MacLink,
  macLink,
  messages,
  SILENCE_MS,
} from "./link.ts";
import type { OwnTools } from "./own-tools.ts";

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
    mock.restoreAll();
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
    const answers: Record<"link" | "events" | "page" | "prompt" | "file", (number | "hang")[]> = {
      ...{ link: [], events: [], page: [], prompt: [], file: [] },
    };
    /** The files that the hub has, by their ids, and which ones it was asked for. */
    const files = new Map<string, Buffer>();
    const fetched: unknown[] = [];
    /** The pictures that came with each message. */
    const seen: string[][] = [];
    const hub = {
      ...{ renews: false, renewals: 0, person: "person-1", can: "", sdk: "" },
      /** What it says of how things stand, and how often it was asked. */
      ...{ frame: {} as unknown, frames: 0 },
    };
    const states: LinkState[] = [];
    const notified: string[] = [];
    const people: (string | undefined)[] = [];
    const pages: unknown[] = [];
    const promptClosed: unknown[] = [];
    type Looking = { step: PageStep; session: string; signal: AbortSignal } & {
      done: (answer: BrowseAnswer) => void;
    };
    const looking: Looking[] = [];
    const folder = join(tempFolder("oryxa-link"), "Workspace");

    /** The apps that were looked for on this Mac. */
    const checked: App[] = [];
    const driver = (app: App): Driver => ({
      async check() {
        checked.push(app);
        return { status };
      },
      signIn: async () => undefined,
      open(opening) {
        opened.push({ app, opening });
        const n = `${app} ${opened.length}`;
        return {
          send: (text, { about, permission }, before = "", pick = {}, pictures = []) => {
            seen.push(pictures.map(({ type, data }) => `${type} ${Buffer.from(data)}`));
            did.push(
              `${n} send ${text}`,
              ...(pick.model || pick.effort ? [`with ${pick.model}, ${pick.effort}`] : []),
              ...(about ? [`as ${about}, ${permission}`] : []),
              ...(before ? [`before ${before}`] : []),
            );
          },
          stop: () => did.push(`${n} stop`),
          close: () => did.push(`${n} close`),
        };
      },
    });
    /** The person's own tools: one, which tells that it began, asks, and says what came of it. */
    const own = {
      there: false,
      hasSkill: false,
      closed: 0,
      name: "mac_tools_use",
      used: 0,
      takes: Promise.resolve(),
    };
    const ownTools: OwnTools = {
      tools: (began) =>
        own.there
          ? [
              {
                ...{ name: own.name, description: "", inputSchema: {} },
                async run(_input, signal, ask) {
                  const over = began("postgres: query\nselect 1");
                  if (!over) return { output: "Over", isError: true };
                  const yes = await ask({ what: "Use it?", detail: "{}", lasts: "once" }, signal);
                  await own.takes;
                  if (yes) own.used++;
                  over(yes ? "done" : "refused");
                  return { output: yes ? "3" : "No", isError: !yes };
                },
              },
            ]
          : [],
      close: () => void own.closed++,
    };
    const link = macLink({
      ownTools,
      // Their own skills: a tool that reads one, and tells that it did.
      skillTools: (began) =>
        own.hasSkill
          ? {
              told: " Has release-notes",
              tools: [
                {
                  ...{ name: "mac_skill", description: "", inputSchema: {} },
                  async run() {
                    began("Skill: release-notes")?.("done");
                    return { output: "Steps", isError: false };
                  },
                },
              ],
            }
          : { told: "", tools: [] },
      async request(path, init) {
        assert.doesNotMatch(JSON.stringify(init), KEY_FREE, "main adds who and which Mac this is");
        const refused = answers[path].shift();
        if (refused === "hang")
          return new Promise((_, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
        if (refused) return new Response(null, { status: refused });
        if (path === "events") {
          posts.push((JSON.parse(init.body as string) as { events: Up[] }).events);
          return Response.json({ ok: true });
        }
        if (path === "page") {
          pages.push(JSON.parse(init.body as string));
          return Response.json({ ok: true });
        }
        if (path === "file") {
          const asked = JSON.parse(init.body as string) as { file: string };
          fetched.push(asked);
          const data = files.get(asked.file);
          return new Response(data && new Uint8Array(data), { status: data ? 200 : 404 });
        }
        if (path === "prompt") {
          promptClosed.push(JSON.parse(init.body as string));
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
        return new Response(body, {
          headers: {
            "x-oryxa-person": hub.person,
            ...(hub.can && { "x-oryxa-can": hub.can }),
            ...(hub.sdk && { "x-oryxa-sdk": hub.sdk }),
          },
        });
      },
      async frame() {
        hub.frames++;
        if (hub.frame === "away") throw new Error("away");
        return hub.frame;
      },
      async renew() {
        hub.renewals++;
        return hub.renews;
      },
      drivers: { claude: driver("claude"), codex: driver("codex") },
      folder,
      onState: (state) => states.push(state),
      onNotify: (kind, who) => notified.push(who ? `${kind} ${who.id} ${who.name}` : kind),
      onPerson: (person) => people.push(person),
      browse: (step, session, signal) =>
        new Promise((done) => {
          looking.push({ step, session, signal, done });
        }),
      ask: (question, closed) =>
        new Promise((answer) => {
          asked.push({ question, closed, answer });
        }),
    });
    open.push(link);
    const events = () => posts.flat();
    return {
      ...{ link, lines, posts, did, opened, asked, answers, hub, events },
      ...{ states, notified, checked, folder, people, pages, promptClosed, looking },
      ...{ files, fetched, seen, own },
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

  const PAGE = { url: "https://example.com/", title: "Example", text: "Hi", truncated: false };
  const browse = (id: string): Down => ({
    ...{ type: "browse", id, session: "ses_a", step: { do: "look" } },
  });

  test("a message for an app that is not offered is refused in words, and nobody else answers it", async () => {
    const { link, lines, events, opened, did } = setUp();
    link.wake();
    await until(() => lines.length === 1);
    // `toString` is none of ours either, though every object has one.
    for (const [n, app] of ["opencode", "antigravity", "toString"].entries()) {
      const down = turn({ turn: `ses_a.turn_${n}`, at: n + 1, app: app as App });
      lines[0]?.down(down);
      const told = () => events().filter(({ turn }) => turn === `ses_a.turn_${n}`);
      await until(() => told().at(-1)?.type === "end");
      assert.deepEqual(
        told().map((up) => (up.type === "text" ? up.text : up.type === "end" && up.end)),
        [
          "The Oryxa Hub app on this Mac can't use that AI app. Pick Claude or Codex, and send it again.",
          "failed",
        ],
        app,
      );
    }
    assert.deepEqual([opened, did], [[], []]);
    // The chat goes on with one that is.
    lines[0]?.down(turn({ turn: "ses_a.turn_3", at: 4 }));
    await until(() => did.length > 0);
    assert.deepEqual([opened.length, opened[0]?.app], [1, "claude"]);
  });

  describe("the files of a message", () => {
    type Setting = ReturnType<typeof setUp>;
    /** One that the hub has. */
    const sent = (
      { files }: Pick<Setting, "files">,
      name: string,
      text: string,
      type = "text/csv",
    ) => {
      const id = createHash("sha256").update(text).digest("hex").slice(0, 16);
      files.set(id, Buffer.from(text));
      return { id, name, type };
    };
    const place = (name: string) => join("Chat files", "ses_a", name);
    const attached = (name: string) =>
      `(They attached "${name}". It is in your workspace: ${place(name)})`;

    test("are put in its chat's folder before it is given, and its pictures are seen", async () => {
      const mac = setUp();
      const files = [sent(mac, "a.png", "PNG", "image/png"), sent(mac, "b.csv", "a,b")];
      // The sign-in ran out, and the hub was away for a moment.
      mac.answers.file.push(401, 503);
      mac.hub.renews = true;
      await mac.begin({ text: "Read these", files });
      assert.deepEqual(mac.did, [
        `claude 1 send Read these\n\n${attached("a.png")}\n${attached("b.csv")}`,
      ]);
      assert.deepEqual(mac.seen, [["image/png PNG"]]);
      assert.deepEqual(
        mac.fetched,
        files.map(({ id }) => ({ turn: "ses_a.turn_0", file: id })),
      );
      assert.equal(readFileSync(join(mac.folder, place("b.csv")), "utf8"), "a,b");
    });

    test("that the agent has not had come with what was said before, and are fetched once", async () => {
      const mac = setUp();
      const [old, now] = [sent(mac, "old.csv", "1"), sent(mac, "now.csv", "2")];
      const history = [{ at: 1, who: "person" as const, text: "", files: [old] }];
      await mac.begin({ at: 2, history, text: "", files: [now] });
      assert.equal(mac.did[0], `claude 1 send ${attached("now.csv")}`);
      assert.ok(mac.did[1]?.includes(`Them: ${attached("old.csv")}`), mac.did[1]);
      mac.emit({ type: "end", end: "done" });
      mac.lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 3, history }));
      await until(() => mac.did.length === 3);
      assert.equal(mac.did[2], "claude 1 send Hi");
      // A new agent for the chat finds them where they are.
      mac.emit({ type: "end", end: "done" });
      await until(() => mac.events().filter(({ type }) => type === "end").length === 2);
      mock.timers.tick(IDLE_MS);
      await until(() => mac.lines.length === 2);
      mac.lines[1]?.down(turn({ turn: "ses_a.turn_2", at: 4, history, files: [now] }));
      await until(() => mac.did.some((one) => one.startsWith("claude 2 send")));
      assert.equal(mac.fetched.length, 2);
    });

    test("one that does not come is said to be missing, and the rest goes on", async () => {
      const mac = setUp();
      const gone = { id: "0".repeat(16), name: "gone.csv", type: "text/csv" };
      // What came is not what the hub meant.
      const other = sent(mac, "other.csv", "whole");
      mac.files.set(other.id, Buffer.from("who"));
      const history = [{ at: 0, who: "person" as const, text: "Old", files: [gone] }];
      await mac.begin({ history, files: [gone, other, sent(mac, "here.csv", "a")] });
      const missing = (name: string) =>
        `(They attached "${name}", but it did not reach this Mac. Tell them so first, and that they can send it again.)`;
      assert.equal(
        mac.did[0],
        `claude 1 send Hi\n\n${missing("gone.csv")}\n${missing("other.csv")}\n${attached("here.csv")}`,
      );
      assert.match(
        mac.did[1] ?? "",
        /Them: Old\n\n\(They attached "gone\.csv", which is not on this Mac\.\)/,
      );
      assert.equal(
        mac.fetched.filter((one) => (one as { file: string }).file === gone.id).length,
        2,
      );
    });

    test("for work in the cloud only the pictures come, and nothing is put on this Mac", async () => {
      const mac = setUp();
      const text =
        'Look\n\n(They attached "a.png". It is on their cloud computer: /workspace/a.png)';
      const files = [sent(mac, "a.png", "PNG", "image/png")];
      await mac.begin({ text, files, work: "cloud" });
      assert.deepEqual([mac.did, mac.seen], [[`claude 1 send ${text}`], [["image/png PNG"]]]);
      assert.equal(existsSync(join(mac.folder, "Chat files")), false);
    });

    test("a stop, or the next message, does not wait for them, and that one brings them", async () => {
      const mac = setUp();
      const file = sent(mac, "slow.csv", "a");
      mac.answers.file.push("hang");
      mac.link.wake();
      await until(() => mac.lines.length === 1);
      mac.lines[0]?.down(turn({ files: [file] }));
      await until(() => mac.answers.file.length === 0);
      const history = [{ at: 1, who: "person" as const, text: "Hi", files: [file] }];
      mac.lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "Quick", history }));
      await until(() => mac.did.length > 0);
      assert.equal(mac.did[0], "claude 1 send Quick");
      assert.ok(mac.did[1]?.includes(attached("slow.csv")), mac.did[1]);
      assert.deepEqual(mac.notified, []);

      mac.emit({ type: "end", end: "done" });
      mac.answers.file.push("hang");
      const more = [sent(mac, "late.csv", "b")];
      mac.lines[0]?.down(turn({ turn: "ses_a.turn_2", at: 3, files: more }));
      await until(() => mac.answers.file.length === 0);
      mac.lines[0]?.down({ type: "stop", turn: "ses_a.turn_2" });
      await until(() => mac.states.at(-1) === "ready");
      assert.equal(mac.did.filter((one) => one.includes("send")).length, 1);
    });

    test("none is put here once the person has left", async () => {
      const mac = setUp();
      mac.answers.file.push("hang");
      mac.link.wake();
      await until(() => mac.lines.length === 1);
      mac.lines[0]?.down(turn({ files: [sent(mac, "theirs.csv", "a"), sent(mac, "b.csv", "b")] }));
      await until(() => mac.answers.file.length === 0);
      mac.hub.person = "person-2";
      mac.link.signedIn();
      await until(() => mac.lines.length === 2);
      await settle();
      assert.deepEqual([mac.did, mac.fetched], [[], []]);
      assert.equal(existsSync(join(mac.folder, place("b.csv"))), false);
    });
  });

  test("a page step is done here, and what it saw goes back once", async () => {
    const { link, lines, looking, pages, hub, answers } = setUp();
    link.wake();
    await until(() => lines.length === 1);
    lines[0]?.down(browse("one"));
    await until(() => looking.length === 1);
    assert.deepEqual([looking[0]?.step, looking[0]?.session], [{ do: "look" }, "ses_a"]);
    // The sign-in ran out while the page loaded.
    answers.page.push(401);
    hub.renews = true;
    looking[0]?.done({ page: PAGE });
    await until(() => pages.length === 1);
    assert.deepEqual([pages, hub.renewals], [[{ id: "one", page: PAGE }], 1]);
    // Whatever the hub makes of it, the line and the next step go on.
    answers.page.push(500);
    lines[0]?.down(browse("two"));
    await until(() => looking.length === 2);
    looking[1]?.done({ error: { why: "slow" } });
    await until(() => answers.page.length === 0);
    await settle();
    assert.deepEqual([pages.length, lines.length], [1, 1]);
  });

  test("a page step that is stopped, or whose person leaves, is cut short and says nothing", async () => {
    const { link, lines, looking, pages, hub } = setUp();
    link.wake();
    await until(() => lines.length === 1);
    lines[0]?.down(browse("one"));
    lines[0]?.down(browse("two"));
    await until(() => looking.length === 2);
    lines[0]?.down({ type: "stop", turn: "one" });
    await settle();
    assert.deepEqual(
      looking.map(({ signal }) => signal.aborted),
      [true, false],
    );
    // A line that only broke is no reason to stop.
    lines[0]?.drop();
    await until(() => lines.length === 2);
    assert.equal(looking[1]?.signal.aborted, false);
    hub.person = "person-2";
    link.signedIn();
    await until(() => lines.length === 3);
    await settle();
    assert.equal(looking[1]?.signal.aborted, true);
    for (const { done } of looking) done({ page: PAGE });
    await settle();
    assert.deepEqual(pages, []);
  });

  test("a reminder is told once, however often the hub sends it, and is no turn", async () => {
    const { link, lines, notified, did } = setUp();
    link.wake();
    await until(() => lines.length === 1);
    for (const ids of [["a 0"], ["a 0"], ["c 0", "b 0", "a 0"], ["b 0"]])
      lines[0]?.down({ type: "reminder", ids });
    await until(() => notified.length === 2);
    await settle();
    assert.deepEqual([notified, did], [["reminder", "reminder"], []]);
  });

  test("another Mac taking the line ends the page steps on this one", async () => {
    const { link, lines, looking } = setUp();
    link.wake();
    await until(() => lines.length === 1);
    lines[0]?.down(browse("one"));
    await until(() => looking.length === 1);
    lines[0]?.down({ type: "replaced" });
    await settle();
    assert.equal(looking[0]?.signal.aborted, true);
  });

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

  test("what a hub that restarted refuses is kept, and told whole once it asks by the step alone", async () => {
    const { begin, emit, did, events, lines, answers } = setUp();
    await begin();
    emit({ type: "text", text: "One" });
    await until(() => events().length === 1);
    answers.events.push(409);
    emit({ type: "text", text: "Two" });
    emit({ type: "end", end: "done" });
    await until(() => lines.length === 2);
    assert.equal(events().length, 1);
    // The new hub has only the turn and its place left (`pickUp` in agent/lib/mac-model.ts).
    const again = { ...nth, type: "result", call: "none", output: "", isError: true } as const;
    lines[1]?.down(again);
    await until(() => events().length >= 4);
    const told = events().slice(-3);
    assert.deepEqual(
      told.map((event) => [event.n, event.type === "text" ? event.text : event.type]),
      [
        [1, "One"],
        [2, "Two"],
        [3, "end"],
      ],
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

  test("what was picked for a message goes to the app with it, and with no other", async () => {
    const { begin, emit, lines, did } = setUp();
    await begin({ model: "big", effort: "high" });
    emit({ type: "end", end: "done" });
    lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "More" }));
    await until(() => did.includes("claude 1 send More"));
    assert.deepEqual(
      did.filter((one) => /^with|send/.test(one)),
      ["claude 1 send Hi", "with big, high", "claude 1 send More"],
    );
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

  describe("the person's own skills", () => {
    test("are read where their own tools are, also when a clock began it, and the chat shows which", async () => {
      for (const [over, names] of [
        [{}, ["mac_skill"]],
        [{ alone: true }, ["mac_skill"]],
        [{ work: "cloud" }, []],
        [{ only: "hub" }, []],
      ] as const) {
        const { begin, opened, own, asked, events, did } = setUp();
        own.hasSkill = true;
        await begin({ about: "You are Atlas.", tools: [], ...over });
        assert.equal(
          /as You are Atlas\.( Has release-notes)?, ask/.exec(did.join("\n"))?.[1],
          names.length ? " Has release-notes" : undefined,
          JSON.stringify(over),
        );
        const tools = opened[0]?.opening.tools?.() ?? [];
        assert.deepEqual(
          tools.map(({ name }) => name),
          names,
          JSON.stringify(over),
        );
        if (!tools.length) continue;
        const answer = await tools[0]?.run({}, new AbortController().signal);
        assert.deepEqual([answer?.output, asked], ["Steps", []], JSON.stringify(over));
        await until(() => events().length === 2);
        assert.match(JSON.stringify(events()), /"text":"Skill: release-notes"/);
      }
    });
  });

  describe("the person's own tools", () => {
    const namesOf = ({ opening }: { opening: Opening }) =>
      opening.tools?.().map(({ name }) => name) ?? [];
    const hubs = { name: "memory", description: "", inputSchema: {} };

    test("are beside the hub's, whose names win, in what the person began on this Mac alone", async () => {
      for (const [over, names] of [
        [{}, ["memory", "mac_tools_use"]],
        [{ work: "cloud" }, ["memory"]],
        // There and refused, as Codex begins anew with another list.
        [{ alone: true }, ["memory", "mac_tools_use"]],
        [{ only: "hub" }, ["memory"]],
      ] as const) {
        const { begin, opened, own } = setUp();
        own.there = true;
        await begin({ tools: [hubs], ...over });
        assert.deepEqual(opened.map(namesOf), [names], JSON.stringify(over));
      }
      const { begin, opened, own, asked } = setUp();
      Object.assign(own, { there: true, name: "memory" });
      await begin({ tools: [hubs] });
      assert.deepEqual(opened.map(namesOf), [["memory"]]);
      void opened[0]?.opening.tools?.()[0]?.run({}, new AbortController().signal);
      await settle();
      assert.deepEqual(asked, [], "it is the hub's");
    });

    test("do nothing in a message that a clock began, nor for what the message before left running", async () => {
      const { begin, opened, own, emit, lines, did, asked, events } = setUp();
      own.there = true;
      await begin();
      const before = opened[0]?.opening.tools?.()[0];
      assert.equal(before?.name, "mac_tools_use");
      emit({ type: "end", end: "done" });
      await until(() => events().length === 1);
      const late = await before?.run({}, new AbortController().signal);
      assert.deepEqual([late?.output, asked], ["Over", []]);
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, alone: true }));
      await until(() => did.filter((one) => one.includes("send")).length === 2);
      assert.equal(opened.length, 1);
      const now = opened[0]?.opening.tools?.()[0];
      const answer = await now?.run({}, new AbortController().signal);
      assert.match(answer?.output ?? "", /^Nobody is there/);
      assert.equal(answer?.isError, true);
      await before?.run({}, new AbortController().signal);
      assert.deepEqual([asked, own.used, events().length], [[], 0, 1]);
    });

    test("ask on the app's own card, and the chat shows each use as a step", async () => {
      const { begin, opened, own, asked, events, lines, notified } = setUp();
      own.there = true;
      await begin();
      const use = () => opened[0]?.opening.tools?.()[0]?.run({}, new AbortController().signal);
      const first = use();
      await until(() => asked.length === 1);
      assert.deepEqual(notified, ["attention"]);
      asked[0]?.answer(true);
      assert.equal((await first)?.output, "3");
      await until(() => events().length === 2);
      const [step, stepped] = events();
      assert.ok(step?.type === "step" && stepped?.type === "stepped");
      assert.deepEqual([step.kind, step.text], ["tool", "postgres: query …"]);
      assert.deepEqual([stepped.step, stepped.outcome], [step.step, "done"]);
      // Stopped, the card goes and nothing more is told.
      const second = use();
      await until(() => asked.length === 2);
      lines[0]?.down({ type: "stop", turn: nth.turn });
      assert.equal((await second)?.output, "No");
      assert.equal(asked[1]?.closed.aborted, true);
    });

    test("say nothing in a later reply of one that the reply before left running", async () => {
      const { begin, opened, own, asked, events, emit, lines, did } = setUp();
      let finish = () => {};
      Object.assign(own, { there: true, takes: new Promise<void>((done) => (finish = done)) });
      await begin();
      const use = opened[0]?.opening.tools?.()[0]?.run({}, new AbortController().signal);
      await until(() => asked.length === 1);
      asked[0]?.answer(true);
      await until(() => events().length === 1);
      emit({ type: "end", end: "done" });
      await until(() => events().length === 2);
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2 }));
      await until(() => did.filter((one) => one.includes("send")).length === 2);
      finish();
      await use;
      emit({ type: "text", text: "Two" });
      await until(() => events().at(-1)?.type === "text");
      assert.deepEqual(
        events().map(({ type }) => type),
        ["step", "end", "text"],
      );
    });

    test("end with the line, when nobody is signed in or the app quits", async () => {
      const { begin, link, own } = setUp();
      await begin();
      assert.equal(own.closed, 0);
      link.close();
      assert.equal(own.closed, 1);
    });
  });

  test("a reply that is stopped, overtaken or over asks for nothing more here", async () => {
    const question = { what: "Run this?", detail: "sudo ls", lasts: "once" } as const;
    const options = [{ label: "Red", description: "" }];
    for (const cut of ["stop", "next", "choice", "refused", "over"] as const) {
      const { begin, opened, emit, asked, notified, states, answers, did, lines } = setUp();
      await begin();
      if (cut === "stop") lines[0]?.down({ type: "stop", turn: nth.turn });
      if (cut === "next") lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2 }));
      if (cut === "choice")
        void opened[0]?.opening.choose([{ question: "Which colour?", options, many: false }]);
      if (cut === "refused") {
        answers.events.push(400);
        emit({ type: "text", text: "One" });
      }
      if (cut === "over") emit({ type: "end", end: "done" });
      else await until(() => did.includes("claude 1 stop"));
      notified.length = 0;
      // The agent has yet to hear that it is stopped, or left something running.
      const answer = opened[0]?.opening.ask(question);
      assert.deepEqual([asked, notified], [[], []], cut);
      assert.equal(await answer, false, cut);
      assert.ok(!states.includes("waiting"), cut);
    }
  });

  const which = [{ question: "Which?", options: [{ label: "A", description: "" }], many: true }];

  test("work that a clock began asks nobody here: each question is a no, and it goes on", async () => {
    const question = { what: "Run this?", detail: "sudo ls", lasts: "once" } as const;
    const { begin, opened, asked, emit, events, notified, states, did, lines, hub } = setUp();
    hub.can = "ask";
    await begin({ alone: true });
    // It is no stranger's: a scheduled job keeps the Mac's own tools.
    assert.equal(opened[0]?.opening.only, undefined);
    assert.equal(await opened[0]?.opening.ask(question), false);
    assert.equal(await opened[0]?.opening.choose(which), undefined);
    assert.deepEqual([asked, notified], [[], []]);
    assert.ok(!states.includes("waiting"));
    assert.ok(!did.includes("claude 1 stop"));
    emit({ type: "text", text: "- Pay it" });
    emit({ type: "end", end: "done" });
    await until(() => events().length === 2);
    assert.deepEqual(
      events().map(({ type }) => type),
      ["text", "end"],
    );
    // What they write there themselves goes on with the same agent, and asks as ever.
    lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 3 }));
    await until(() => did.filter((one) => one.includes("send")).length === 2);
    assert.equal(opened.length, 1);
    void opened[0]?.opening.ask(question);
    await until(() => asked.length === 1);
  });

  test("a hub that takes questions gets them whole, and Claude's still end the reply", async () => {
    const { begin, opened, emit, events, hub, did, notified } = setUp();
    hub.can = "ask";
    await begin();
    void opened[0]?.opening.choose(which);
    await until(() => did.includes("claude 1 stop"));
    emit({ type: "text", text: "They would rather not say." });
    emit({ type: "end", end: "stopped" });
    await until(() => events().at(-1)?.type === "end");
    const [ask, ...more] = events();
    assert.ok(ask?.type === "ask" && ask.ask);
    assert.deepEqual([ask.text, ask.questions], ["Which?\n- A", which]);
    assert.ok(upBody.safeParse({ events: events() }).success);
    assert.deepEqual(more, [{ ...nth, n: 2, type: "end", end: "done" }]);
    assert.deepEqual(notified, ["question"]);
  });

  test("a step cut off by a question that ends the reply failed, and one that was over did not", async () => {
    const { begin, opened, emit, events, did } = setUp();
    await begin();
    for (const id of ["c1", "c2"])
      emit({ type: "call", call: { id, kind: "command", text: "make" } });
    void opened[0]?.opening.choose(which);
    await until(() => did.includes("claude 1 stop"));
    emit({ type: "called", id: "c2", outcome: "done" });
    // The question itself, which is no step of the reply.
    emit({ type: "called", id: "q1", outcome: "failed" });
    emit({ type: "end", end: "stopped" });
    await until(() => events().at(-1)?.type === "end");
    assert.deepEqual(events().slice(3), [
      { ...nth, n: 4, type: "stepped", step: "c2", outcome: "done" },
      { ...nth, n: 5, type: "stepped", step: "c1", outcome: "failed" },
      { ...nth, n: 6, type: "end", end: "done" },
    ]);
  });

  test("a step that Codex left running beside its question is not said to have failed", async () => {
    const { begin, opened, emit, events, hub } = setUp();
    hub.can = "ask";
    await begin({ app: "codex" });
    emit({ type: "call", call: { id: "c1", kind: "command", text: "make watch" } });
    void opened[0]?.opening.choose(which);
    emit({ type: "end", end: "done" });
    await until(() => events().at(-1)?.type === "end");
    assert.deepEqual(
      events().map(({ type }) => type),
      ["step", "ask", "end"],
    );
  });

  test("Codex goes on after its question, and its next message is no longer one", async () => {
    const { begin, opened, emit, events, hub, did, notified, lines } = setUp();
    hub.can = "ask";
    await begin({ app: "codex" });
    void opened[0]?.opening.choose(which);
    emit({ type: "text", text: "Going on." });
    emit({ type: "end", end: "done" });
    await until(() => events().at(-1)?.type === "end");
    assert.deepEqual(
      events().map(({ type }) => type),
      ["ask", "text", "end"],
    );
    assert.ok(!did.includes("codex 1 stop"));
    lines[0]?.down(turn({ app: "codex", turn: "ses_a.turn_1", at: 2, text: "Which?\nA" }));
    await until(() => did.includes("codex 1 send Which?\nA"));
    emit({ type: "end", end: "done" });
    await settle();
    assert.deepEqual(notified, ["question", "done"]);
  });

  test("an answer that goes to the other app finds it told of the question, once", async () => {
    const { begin, opened, emit, hub, did, lines } = setUp();
    hub.can = "ask";
    await begin({ app: "codex" });
    void opened[0]?.opening.choose(which);
    emit({ type: "text", text: "Going on." });
    lines[0]?.down({ type: "stop", turn: nth.turn });
    await until(() => did.includes("codex 1 stop"));
    emit({ type: "end", end: "stopped" });
    // The hub tells it all from the start, for a Mac that has heard none of it.
    const history = [
      { at: 1, who: "person" as const, text: "Hi" },
      { at: 1, who: "agent" as const, text: "Which?\n- A\n\nGoing on." },
    ];
    lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "Which?\nA", history }));
    await until(() => did.includes("claude 2 send Which?\nA"));
    const before = did.find((one) => one.startsWith("before ")) ?? "";
    assert.ok(before.includes("Them: Hi\n\nThe other: Which?\n- A\n\nGoing on.\n\nNow"), before);
  });

  test("asking nothing at all is no card, which the hub would refuse", async () => {
    const { begin, opened, emit, events, hub } = setUp();
    hub.can = "ask";
    await begin();
    void opened[0]?.opening.choose([]);
    emit({ type: "end", end: "stopped" });
    await until(() => events().at(-1)?.type === "end");
    assert.ok(upBody.safeParse({ events: events() }).success);
  });

  test("questions too long for one event are words", async () => {
    const { begin, opened, events, hub } = setUp();
    hub.can = "ask";
    await begin();
    void opened[0]?.opening.choose([{ question: "x".repeat(33_000), options: [], many: false }]);
    await until(() => events().length > 0);
    assert.equal(events()[0]?.type, "text");
  });

  test("a question about the work ends the reply, and is answered in the chat", async () => {
    const { begin, opened, emit, events } = setUp();
    await begin();
    const options = [
      { label: "Red", description: "Warm" },
      // Codex gives none.
      { label: "Blue", description: "" },
    ];
    void opened[0]?.opening.choose([{ question: "Which colour?", options, many: false }]);
    // What it still says before it has stopped is no part of the question.
    emit({ type: "text", text: "They would rather not say." });
    emit({ type: "call", call: { id: "c1", kind: "command", text: "make" } });
    emit({ type: "end", end: "stopped" });
    await until(() => events().at(-1)?.type === "end");
    assert.deepEqual(events(), [
      { ...nth, n: 1, type: "text", text: "\n\nWhich colour?\n- Red: Warm\n- Blue" },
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
    // It is over, so nothing of it holds up the next sign-in.
    link.signedIn();
    await until(() => lines.length === 2);
  });

  describe("the hub's own tools", () => {
    const inputSchema = { type: "object", properties: { name: { type: "string", minLength: 3 } } };
    const tools = [{ name: "eve__tool", description: "Uses an app.", inputSchema }];
    const email = { name: "gmail__SEND", input: { to: "bob@example.com" } };
    const unknown = {
      output: "This action may already have run — check before trying again.",
      isError: true,
    };
    const notRun = { output: "This action was not run.", isError: true };
    const result = (at: number, call: string, output: unknown = { sent: true }): Down => ({
      ...{ type: "result", turn: nth.turn, at, call, output, isError: false },
    });

    async function calling() {
      const kit = setUp();
      await kit.begin({ tools });
      const use = (input: unknown = email, signal = new AbortController().signal) => {
        const tool = kit.opened[0]?.opening.tools?.()[0];
        return tool ? tool.run(input, signal) : assert.fail("no tool was offered");
      };
      const calls = () => kit.events().flatMap((e) => (e.type === "call" ? [e] : []));
      const called = async (n = 1) => {
        await until(() => calls().length === n);
        return calls()[n - 1]?.call ?? "";
      };
      return { ...kit, use, calls, called };
    }

    test("one is called there, and what it answers comes back to the agent here", async () => {
      const { opened, emit, use, called, events, lines, posts } = await calling();
      const [offered] = opened[0]?.opening.tools?.() ?? [];
      assert.deepEqual({ ...offered, run: undefined }, { ...tools[0], run: undefined });
      emit({ type: "text", text: "Sending." });
      // The hub shows its own tool in the chat, so it isn't shown a second time.
      emit({ type: "call", call: { id: "c1", kind: "tool", text: "Eve: tool" } });
      const answer = use();
      const call = await called();
      assert.deepEqual(events(), [
        { ...nth, n: 1, type: "text", text: "Sending." },
        { ...nth, n: 2, type: "call", call, tool: "eve__tool", input: email },
      ]);
      // The hub's step ended on the call: what is said meanwhile belongs to the next.
      emit({ type: "text", text: "Meanwhile" });
      await settle();
      assert.equal(events().length, 2);
      posts.length = 0;
      lines[0]?.down(result(2, call));
      assert.deepEqual(await answer, { output: '{"sent":true}', isError: false });
      emit({ type: "text", text: ", sent." });
      emit({ type: "end", end: "done" });
      await until(() => events().at(-1)?.type === "end");
      assert.deepEqual(events(), [
        { turn: nth.turn, at: 2, n: 1, type: "text", text: "Meanwhile" },
        { turn: nth.turn, at: 2, n: 2, type: "text", text: ", sent." },
        { turn: nth.turn, at: 2, n: 3, type: "end", end: "done" },
      ]);
      // On a new line the hub asks for that step again: told again, not done again.
      posts.length = 0;
      lines[0]?.down(result(2, call));
      await until(() => events().length === 3);
    });

    test("one that waited its turn is not run for a later message, with that one's rights", async () => {
      const { emit, use, calls, called, lines, did } = await calling();
      const both = [use(), use()];
      await called();
      emit({ type: "end", end: "done" });
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "And?", tools }));
      await until(() => did.some((one) => one.endsWith("send And?")));
      assert.deepEqual(await Promise.all(both), [unknown, notRun]);
      await settle();
      assert.equal(calls().length, 1);
    });

    test("two at once go one after the other, since each ends a step of the hub's", async () => {
      const { use, called, calls, lines } = await calling();
      const [first, second] = [use({ n: 1 }), use("not an object")];
      const one = await called();
      await settle();
      assert.equal(calls().length, 1);
      lines[0]?.down(result(2, one, "one"));
      assert.deepEqual(await first, { output: "one", isError: false });
      const two = await called(2);
      assert.deepEqual([calls()[1]?.at, calls()[1]?.n, calls()[1]?.input], [2, 1, {}]);
      lines[0]?.down({ ...result(3, two, "two"), picture: "anBn" } as Down);
      assert.deepEqual(await second, { output: "two", isError: false, picture: "anBn" });
    });

    test("one cut short may have run, and one that waited behind it did not", async () => {
      for (const cut of ["stop", "replaced", "next", "person", "close"] as const) {
        const { use, called, calls, lines, link, hub, did, emit } = await calling();
        const [first, second] = [use(), use()];
        await called();
        if (cut === "stop") lines[0]?.down({ type: "stop", turn: nth.turn });
        if (cut === "replaced") lines[0]?.down({ type: "replaced" });
        if (cut === "next") lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 3, text: "Wait" }));
        if (cut === "person") {
          hub.person = "person-2";
          link.signedIn();
        }
        if (cut === "close") link.close();
        await until(() => did.length > 1);
        assert.deepEqual(await first, unknown, cut);
        assert.deepEqual(await second, notRun, cut);
        assert.equal(calls().length, 1, cut);
        if (cut !== "next") continue;
        // The next message's step is its own, whatever still comes for the last one's call.
        emit({ type: "end", end: "stopped" });
        await until(() => did.includes("claude 1 send Wait"));
      }
    });

    test("an agent that gives up on one waits for the hub before it calls another", async () => {
      const { use, called, calls, lines } = await calling();
      const given = new AbortController();
      const first = use(email, given.signal);
      const call = await called();
      given.abort();
      assert.deepEqual(await first, unknown);
      const second = use();
      await settle();
      assert.equal(calls().length, 1);
      lines[0]?.down(result(2, call));
      lines[0]?.down(result(3, await called(2), "two"));
      assert.deepEqual(await second, { output: "two", isError: false });
    });

    test("one given up on while it still waited its turn never ran, and says so", async () => {
      const { use, called, calls, lines } = await calling();
      // As Codex's own stop does: every call of the reply at once.
      const reply = new AbortController();
      const [first, second] = [use(email, reply.signal), use(email, reply.signal)];
      const call = await called();
      reply.abort();
      lines[0]?.down({ type: "stop", turn: nth.turn });
      assert.deepEqual([await first, await second], [unknown, notRun]);
      assert.deepEqual(await use(email, reply.signal), notRun);
      lines[0]?.down(result(2, call));
      await settle();
      assert.equal(calls().length, 1);
    });

    test("one that is over leaves nothing behind on the reply it was part of", async () => {
      const { use, called, lines } = await calling();
      const { signal } = new AbortController();
      const answer = use(email, signal);
      const call = await called();
      assert.equal(getEventListeners(signal, "abort").length, 1);
      lines[0]?.down(result(2, call));
      await answer;
      await settle();
      assert.equal(getEventListeners(signal, "abort").length, 0);
    });

    test("an answer that came late is no place in the conversation", async () => {
      const { use, called, events, emit, did, lines } = await calling();
      const answer = use();
      const call = await called();
      lines[0]?.down({ ...result(2, call, "Not run."), isError: true, late: true } as Down);
      assert.deepEqual(await answer, { output: "Not run.", isError: true });
      emit({ type: "end", end: "done" });
      await until(() => events().at(-1)?.type === "end");
      // What the cloud said since is at 2 as well, and is news here.
      const history = [{ at: 2, who: "agent" as const, text: "From the cloud" }];
      lines[0]?.down(turn({ turn: "ses_a.turn_2", at: 3, text: "Back", history }));
      await until(() => did.some((line) => line.endsWith("send Back")));
      assert.match(did.at(-1) ?? "", /From the cloud/);
    });

    test("an agent that died before the answer came says only that, in the answer's step", async () => {
      for (const end of ["failed", "done"] as const) {
        const { use, called, emit, events, lines } = await calling();
        emit({ type: "call", call: { id: "s1", kind: "command", text: "make" } });
        void use();
        const call = await called();
        emit({ type: "called", id: "s1", outcome: "done" });
        emit({ type: "text", text: "Not sure it went out." });
        emit({ type: "end", end });
        await settle();
        lines[0]?.down(result(2, call));
        await until(() => events().at(-1)?.type === "end");
        const second = events().flatMap((e) => (e.at === 2 ? [e.type] : []));
        // The hub takes any other word in that step as a sign that the agent had the answer. One that
        // finished by itself did say all it had to, and the person reads it.
        assert.deepEqual(second, end === "failed" ? ["end"] : ["stepped", "text", "end"], end);
      }
    });

    test("an agent that ended meanwhile ends the step the answer starts", async () => {
      const { use, called, emit, events, lines, did } = await calling();
      void use();
      const call = await called();
      emit({ type: "end", end: "failed" });
      await settle();
      assert.equal(events().at(-1)?.type, "call");
      lines[0]?.down(result(2, call));
      await until(() => events().at(-1)?.type === "end");
      assert.deepEqual(events().at(-1), { ...nth, at: 2, n: 1, type: "end", end: "failed" });
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 3, text: "Again" }));
      await until(() => did.includes("claude 1 send Again"));
    });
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

  test("a hub that takes not even the end of a turn is asked no more", async () => {
    const { begin, emit, events, answers, lines, did } = setUp();
    await begin();
    answers.events.push(...Array<number>(20).fill(400));
    emit({ type: "text", text: "One" });
    await until(() => did.at(-1) === "claude 1 stop");
    await settle();
    await settle();
    assert.equal(answers.events.length, 18, "what it said, then that it failed");
    answers.events.length = 0;
    // The other chats go on.
    lines[0]?.down(turn({ session: "ses_b", turn: "ses_b.turn_0" }));
    await until(() => did.at(-1) === "claude 2 send Hi");
    emit({ type: "text", text: "Two" });
    await until(() => events().length === 1);
    assert.deepEqual(events(), [{ turn: "ses_b.turn_0", at: 1, n: 1, type: "text", text: "Two" }]);
  });

  test("a line that is back before a failed post has rested gets what waited", async () => {
    const { begin, emit, events, answers, lines } = setUp();
    // The shortest wait for a new line, so it is there first.
    mock.method(Math, "random", () => 0);
    await begin();
    answers.events.push(503);
    emit({ type: "text", text: "One" });
    await until(() => answers.events.length === 0);
    lines[0]?.drop();
    await until(() => lines.length === 2);
    lines[1]?.down(turn());
    await until(() => events().length === 1);
    assert.deepEqual(events(), [{ ...nth, n: 1, type: "text", text: "One" }]);
    emit({ type: "end", end: "done" });
    await until(() => events().length === 2);
  });

  test("a post nobody answers is given up, so the chats behind it go on", async () => {
    const waits: { ms: number; over: AbortController }[] = [];
    mock.method(AbortSignal, "timeout", (ms: number) => {
      const over = new AbortController();
      waits.push({ ms, over });
      return over.signal;
    });
    const { begin, emit, events, answers, lines } = setUp();
    await begin();
    answers.events.push("hang");
    emit({ type: "text", text: "One" });
    await until(() => waits.length === 1);
    await settle();
    assert.equal(waits[0]?.ms, 15_000);
    assert.equal(lines.length, 1);
    waits[0]?.over.abort();
    await until(() => lines.length === 2);
    // The next one hangs too, but its line goes: that ends it as well.
    answers.events.push("hang");
    lines[1]?.down(turn());
    await until(() => waits.length === 2);
    lines[1]?.drop();
    await until(() => lines.length === 3);
    lines[2]?.down(turn());
    await until(() => events().length === 1);
    assert.deepEqual(events(), [{ ...nth, n: 1, type: "text", text: "One" }]);
  });

  test("over a sleep the work is kept, and told from its log once awake", async () => {
    const { begin, link, emit, did, events, lines, posts, answers } = setUp();
    await begin();
    emit({ type: "text", text: "Half" });
    await until(() => events().length === 1);
    // As Electron calls them, on nothing.
    const { hangUp, resume } = link;
    hangUp();
    assert.equal(lines[0]?.ended, true, "the hub is told at once");
    // It works on in the minutes it is woken for, and tells nobody.
    emit({ type: "text", text: " a reply" });
    emit({ type: "end", end: "done" });
    mock.timers.tick(10 * 60_000);
    await settle();
    assert.deepEqual([lines.length, events().length], [1, 1], "no tries while asleep");

    // The network is not back at once: the next try comes in a second, not after a long wait.
    answers.link = [503];
    posts.length = 0;
    resume();
    await until(() => lines.length === 2);
    lines[1]?.down(turn());
    await until(() => events().at(-1)?.type === "end");
    assert.deepEqual(events(), [
      { ...nth, n: 1, type: "text", text: "Half" },
      { ...nth, n: 2, type: "text", text: " a reply" },
      { ...nth, n: 3, type: "end", end: "done" },
    ]);
    assert.deepEqual(did, ["claude 1 send Hi"], "and nothing was done twice");
  });

  test("waking takes a new line even when the old one seems up", async () => {
    const { begin, link, lines, did } = setUp();
    await begin();
    link.resume();
    await until(() => lines[0]?.ended);
    assert.deepEqual([lines.length, lines[1]?.ended], [2, false]);
    assert.deepEqual(did, ["claude 1 send Hi"]);
  });

  test("a reply the person went on without is stopped on waking, and says nothing more", async () => {
    const { begin, link, emit, did, events, lines } = setUp();
    await begin();
    link.hangUp();
    link.resume();
    await until(() => lines.length === 2);
    lines[1]?.down({ type: "stop", turn: "ses_a.turn_0" });
    await until(() => did.includes("claude 1 stop"));
    emit({ type: "text", text: "Stale" });
    emit({ type: "end", end: "stopped" });
    await settle();
    assert.deepEqual(events(), []);
  });

  test("a step is never begun twice, though its chat was closed since", async () => {
    // Off the line for hours, with the network gone: the chat is closed, but not what it had to say.
    const { begin, link, emit, did, events, lines, hub, posts } = setUp();
    await begin();
    link.hangUp();
    emit({ type: "text", text: "All of it" });
    emit({ type: "end", end: "done" });
    mock.timers.tick(IDLE_MS);
    await settle();
    assert.equal(did.at(-1), "claude 1 close");
    link.resume();
    await until(() => lines.length === 2);
    lines[1]?.down(turn());
    await until(() => events().length === 2);
    assert.deepEqual(
      events().map(({ type }) => type),
      ["text", "end"],
    );

    // Signed out and in again, which forgets it all: it ends there, and is not done anew.
    hub.person = "person-2";
    link.signedIn();
    await until(() => lines.length === 3);
    hub.person = "person-1";
    link.signedIn();
    await until(() => lines.length === 4);
    posts.length = 0;
    lines[3]?.down(turn());
    await until(() => events().length === 1);
    assert.deepEqual(events(), [{ ...nth, n: 1, type: "end", end: "failed" }]);
    assert.equal(did.filter((line) => line.includes("send")).length, 1);
  });

  test("another person's sign-in ends all of the last one's work before any of theirs", async () => {
    const { begin, link, emit, events, asked, opened, hub, lines, did, posts } = setUp();
    await begin();
    lines[0]?.down(turn({ session: "ses_b", turn: "ses_b.turn_0" }));
    await until(() => did.length === 2);
    const question = { what: "Run this?", detail: "sudo ls", lasts: "once" } as const;
    const answer = opened[1]?.opening.ask(question);
    await until(() => asked.length === 1);

    // The same person, their sign-in renewed or the line dropped: everything goes on.
    link.signedIn();
    await until(() => lines[0]?.ended);
    lines[1]?.drop();
    await until(() => lines.length === 3);
    lines[2]?.down(turn());
    emit({ type: "text", text: "Still here" }, 0);
    await until(() => events().length === 1);
    assert.deepEqual([did.length, asked[0]?.closed.aborted], [2, false]);

    // Another organization of theirs is another person of the hub's. Nothing was said meanwhile.
    hub.person = "person-2";
    posts.length = 0;
    link.signedIn();
    await until(() => did.length === 4);
    assert.deepEqual(did.slice(2), ["claude 1 close", "claude 2 close"]);
    assert.equal(lines[2]?.ended, true, "nothing more comes down the last one's line");
    assert.equal(asked[0]?.closed.aborted, true);
    assert.equal(await answer, false);
    emit({ type: "text", text: "of the last person" }, 0);
    // Even the same names are not the same chat.
    lines[3]?.down(turn());
    await until(() => did.length === 5);
    assert.equal(did[4], "claude 3 send Hi");
    emit({ type: "text", text: "Hello" });
    await until(() => events().length === 1);
    assert.deepEqual(events(), [{ ...nth, n: 1, type: "text", text: "Hello" }]);
  });

  test("a hub that doesn't say whose line it is may mean anyone: nothing goes on", async () => {
    const { begin, link, hub, did } = setUp();
    hub.person = "";
    await begin();
    link.signedIn();
    await until(() => did.at(-1) === "claude 1 close");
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

  test("the app is told who is signed in, by the hub's word alone, and when nobody is", async () => {
    const { link, lines, hub, people } = setUp();
    link.wake();
    assert.deepEqual(people, [], "nobody yet, whatever the page says");
    await until(() => people.length === 1);
    hub.person = "person-2";
    link.signedIn();
    await until(() => people.length === 2);
    link.close();
    assert.deepEqual(people, ["person-1", "person-2", undefined]);
    // Back as the same one: theirs again.
    link.signedIn();
    await until(() => people.length === 4);
    assert.equal(people[3], "person-2");
    // A Mac off the line for a while is still theirs.
    lines[2]?.drop();
    await until(() => lines.length === 4);
    await settle();
    assert.ok(people.slice(3).every((person) => person === "person-2"));
  });

  test("the app is told that nobody is signed in when the hub says so itself", async () => {
    const { link, lines, answers, people } = setUp();
    link.wake();
    await until(() => people.length === 1);
    answers.link.push(401, 401);
    lines[0]?.drop();
    await until(() => people.length === 2);
    assert.deepEqual(people, ["person-1", undefined]);
  });

  test("waking from sleep takes no line back from another Mac, nor one signed out of", async () => {
    for (const gone of ["replaced", "signed out"]) {
      const { begin, link, lines } = setUp();
      await begin();
      if (gone === "replaced") lines[0]?.down({ type: "replaced" });
      else link.close();
      await until(() => lines[0]?.ended);
      // A Mac left alone still sleeps and wakes, many times a night.
      link.hangUp();
      link.resume();
      mock.timers.tick(10 * 60_000);
      await settle();
      assert.equal(lines.length, 1, gone);
      // The person is back, and so is the line, over the next sleep too.
      if (gone === "replaced") link.wake();
      else link.signedIn();
      await until(() => lines.length === 2);
      link.hangUp();
      link.resume();
      await until(() => lines.length === 3);
    }
  });

  test("told twice that it goes to sleep, it still takes one new line on waking", async () => {
    const { begin, link, lines } = setUp();
    await begin();
    link.hangUp();
    link.hangUp();
    link.resume();
    await until(() => lines.length === 2);
    mock.timers.tick(SILENCE_MS / 2);
    await settle();
    assert.deepEqual([lines.length, lines[1]?.ended], [2, false]);
  });

  test("a new sign-in takes the line; signing out ends it all", async () => {
    const { begin, link, lines, did } = setUp();
    await begin();
    link.signedIn();
    await until(() => lines[0]?.ended);
    assert.equal(lines[1]?.ended, false, "the old line goes only once the new one is up");
    assert.deepEqual(did, ["claude 1 send Hi"], "the same person's work goes on");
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

  describe("how it stands, for the menu bar", () => {
    test("from signed out to ready, at work and ready again", async () => {
      const { begin, emit, states, link, lines } = setUp();
      await begin();
      assert.deepEqual(states, ["ready", "working"]);
      emit({ type: "end", end: "done" });
      assert.equal(states.at(-1), "ready");
      states.length = 0;
      lines[0]?.drop();
      await until(() => lines.length === 2);
      await until(() => states.at(-1) === "ready");
      assert.deepEqual(states, ["connecting", "ready"]);
      link.close();
      assert.equal(states.at(-1), "signed_out");
    });

    test("a renewed sign-in changes nothing while the old line is still up", async () => {
      const { begin, states, link, lines } = setUp();
      await begin();
      states.length = 0;
      link.signedIn();
      await until(() => lines[0]?.ended);
      await settle();
      assert.deepEqual(states, []);
    });

    test("a hub that knows nobody here is signed out, and stays so while it tries again", async () => {
      const { link, answers, states, lines } = setUp();
      answers.link.push(401, 401, 401);
      link.signedIn();
      await until(() => answers.link.length === 0, 500);
      await until(() => lines.length === 1, 500);
      await until(() => states.at(-1) === "ready");
      assert.deepEqual(states, ["connecting", "signed_out", "ready"]);
    });

    test("someone signed out who comes to the window to sign in is still signed out", async () => {
      const { link, answers, states, lines } = setUp();
      for (const again of [false, true]) {
        states.length = 0;
        answers.link.push(401);
        link.wake();
        await until(() => answers.link.length === 0);
        await settle();
        assert.deepEqual(states, [], again ? "after signing out" : "from the start");
        link.signedIn();
        await until(() => states.at(-1) === "ready", 500);
        assert.deepEqual(states, ["connecting", "ready"]);
        link.close();
        assert.equal(states.at(-1), "signed_out");
      }
      assert.ok(lines.every(({ ended }) => ended));
    });

    test("a hub out of reach is not signed out, and a sleep is neither", async () => {
      const { link, answers, states, lines } = setUp();
      answers.link.push(503);
      link.signedIn();
      await until(() => lines.length === 1);
      await until(() => states.at(-1) === "ready");
      link.hangUp();
      link.resume();
      await until(() => lines.length === 2);
      await until(() => states.length === 4);
      assert.deepEqual(states, ["connecting", "ready", "connecting", "ready"]);
    });

    test("still at work while a stopped reply winds down, or another chat goes on", async () => {
      const { begin, emit, states, lines, did } = setUp();
      await begin();
      lines[0]?.down(turn({ session: "ses_b", turn: "ses_b.turn_0" }));
      await until(() => did.length === 2);
      emit({ type: "end", end: "done" }, 0);
      lines[0]?.down({ type: "stop", turn: "ses_b.turn_0" });
      await until(() => did.includes("claude 2 stop"));
      assert.equal(states.at(-1), "working");
      emit({ type: "end", end: "stopped" }, 1);
      assert.equal(states.at(-1), "ready");
    });
  });

  describe("how things stand in the hub", () => {
    const at = (inboxCount: unknown, ...working: object[]) => ({ inboxCount, working });
    const agent = { agent: "a1", conversationId: null };

    test("what waits for the person there comes first, and then who works in our cloud", async () => {
      const { link, hub, states } = setUp();
      hub.frame = at(2, agent);
      link.wake();
      await until(() => states.length === 2);
      assert.deepEqual(states, ["ready", "waiting"], "with no window to say so");
      for (const [frame, state] of [
        [at(0, agent), "working"],
        [at(0), "ready"],
        [at(1), "waiting"],
        // It can't say, or is too old to: what it said last stands.
        ["away", "waiting"],
        [undefined, "waiting"],
        [{}, "ready"],
        [at("x"), "ready"],
      ] as const) {
        hub.frame = frame;
        link.look();
        await settle();
        assert.equal(states.at(-1), state, JSON.stringify(frame));
      }
    });

    test("is read again each minute, sooner while an agent works, and only on the line", async () => {
      const { link, hub, states, lines } = setUp();
      link.look();
      await settle();
      assert.equal(hub.frames, 0, "nobody is in");
      link.wake();
      await until(() => hub.frames === 1);
      await settle();
      /** The line says something now and then, or it is taken for dead. */
      const pass = async (seconds: number) => {
        for (let n = 0; n < seconds; n += 10) {
          mock.timers.tick(10_000);
          lines[0]?.down({ type: "stop", turn: "none" });
          await new Promise((resolve) => setImmediate(resolve));
        }
      };
      hub.frame = at(0, agent);
      await pass(50);
      assert.equal(hub.frames, 1);
      await pass(10);
      assert.deepEqual([hub.frames, states.at(-1)], [2, "working"]);
      hub.frame = at(0);
      await pass(30);
      assert.deepEqual([hub.frames, states.at(-1)], [3, "ready"]);
      link.hangUp();
      mock.timers.tick(120_000);
      await settle();
      assert.deepEqual([hub.frames, lines.length], [3, 1]);
    });

    test("is read again soon after a reply here is over, which the hub counted too", async () => {
      const { begin, emit, hub, states } = setUp();
      hub.frame = at(0, agent);
      await begin();
      await until(() => hub.frames === 1);
      await settle();
      emit({ type: "end", end: "done" });
      assert.equal(states.at(-1), "working", "as the hub has it");
      hub.frame = at(1);
      await until(() => states.at(-1) === "waiting");
      assert.equal(hub.frames, 2);
    });

    test("is read again while the hub holds what was asked here, as it does for their yes", async () => {
      const { begin, opened, lines, events, hub, states } = setUp();
      await begin({ tools: [{ name: "eve__tool", description: "", inputSchema: {} }] });
      await until(() => hub.frames === 1);
      const use = () => opened[0]?.opening.tools?.()[0]?.run({}, new AbortController().signal);
      const calls = () => events().filter(({ type }) => type === "call");
      // One that the hub did at once needs no look.
      const quick = use();
      await until(() => calls().length === 1);
      const [first] = calls();
      const down = {
        ...{ type: "result", turn: "ses_a.turn_0", at: 2 },
        output: "",
        isError: false,
      };
      lines[0]?.down({ ...down, call: first?.type === "call" ? first.call : "" } as Down);
      await quick;
      mock.timers.tick(5_000);
      await settle();
      assert.equal(hub.frames, 1);
      hub.frame = at(1);
      void use();
      await until(() => states.at(-1) === "waiting");
      assert.equal(hub.frames, 2);
    });

    test("a reply here goes on counting, and nothing of the last person's does", async () => {
      const { begin, emit, link, hub, states } = setUp();
      hub.frame = at(1);
      await begin();
      await until(() => states.at(-1) === "waiting");
      hub.frame = at(0);
      link.look();
      await settle();
      assert.equal(states.at(-1), "working");
      emit({ type: "end", end: "done" });
      hub.frame = at(1);
      link.look();
      await until(() => states.at(-1) === "waiting");
      hub.frame = "away";
      hub.person = "person-2";
      states.length = 0;
      link.signedIn();
      await until(() => hub.frames > 3);
      await settle();
      assert.equal(states.at(-1), "ready");
    });
  });

  describe("how it stands while a yes is waited for", () => {
    const question = { what: "Run this?", detail: "sudo ls", lasts: "once" } as const;

    test("needs their answer until the last card is gone, then at work again", async () => {
      const { begin, opened, asked, emit, states, lines, did } = setUp();
      await begin();
      lines[0]?.down(turn({ session: "ses_b", turn: "ses_b.turn_0" }));
      await until(() => did.length === 2);
      states.length = 0;
      const first = opened[0]?.opening.ask(question);
      assert.deepEqual(states, ["waiting"]);
      const second = opened[1]?.opening.ask(question);
      asked[0]?.answer(true);
      assert.equal(await first, true);
      assert.deepEqual(states, ["waiting"], "the other chat still waits");
      asked[1]?.answer(false);
      assert.equal(await second, false);
      assert.deepEqual(states, ["waiting", "working"]);
      emit({ type: "end", end: "done" }, 0);
      emit({ type: "end", end: "done" }, 1);
      assert.deepEqual(states, ["waiting", "working", "ready"]);
    });

    test("not once its reply is stopped or broke off, nor after signing out", async () => {
      for (const over of ["stop", "failed", "close"] as const) {
        const { begin, opened, emit, states, lines, link } = setUp();
        await begin();
        const answer = opened[0]?.opening.ask(question);
        assert.equal(states.at(-1), "waiting");
        if (over === "stop") lines[0]?.down({ type: "stop", turn: nth.turn });
        if (over === "failed") emit({ type: "end", end: "failed" });
        if (over === "close") link.close();
        assert.equal(await answer, false, over);
        const after = { stop: "working", failed: "ready", close: "signed_out" } as const;
        assert.equal(states.at(-1), after[over]);
      }
    });

    test("off the line it says so, and waits again once back", async () => {
      const { begin, opened, states, link, lines } = setUp();
      await begin();
      void opened[0]?.opening.ask(question);
      states.length = 0;
      link.hangUp();
      link.resume();
      await until(() => lines.length === 2);
      await until(() => states.at(-1) === "waiting");
      assert.deepEqual(states, ["connecting", "waiting"]);
    });
  });

  describe("what the person is told of", () => {
    test("a reply that is over, however it ended by itself", async () => {
      for (const end of ["done", "limit", "failed"] as const) {
        const { begin, emit, notified } = setUp();
        await begin();
        emit({ type: "text", text: "Secret" });
        assert.deepEqual(notified, []);
        emit({ type: "end", end });
        assert.deepEqual(notified, ["done"], end);
      }
    });

    test("but nothing of one that is to be quiet, which goes for that turn alone", async () => {
      for (const end of ["done", "limit", "failed"] as const) {
        const { begin, emit, lines, did, notified } = setUp();
        await begin({ alone: true, only: "hub", quiet: true });
        emit({ type: "end", end });
        assert.deepEqual(notified, [], end);
        lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "And?" }));
        await until(() => did.some((one) => one.endsWith("send And?")));
        emit({ type: "end", end: "done" });
        assert.deepEqual(notified, ["done"], end);
      }
    });

    test("whose agent it is, by the hub's newest word", async () => {
      const { begin, emit, lines, notified, opened } = setUp();
      await begin({ who: { id: "a1", name: "Mila" } });
      void opened[0]?.opening.ask({ what: "Run it?", detail: "ls", lasts: "once" });
      emit({ type: "end", end: "done" });
      await settle();
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, who: { id: null, name: "Atlas" } }));
      await settle();
      emit({ type: "end", end: "done" });
      assert.deepEqual(notified, ["attention a1 Mila", "done a1 Mila", "done null Atlas"]);
    });

    test("one that can't start, but not one they stopped or wrote over", async () => {
      const missing = setUp({ status: "not_installed" });
      missing.link.wake();
      await until(() => missing.lines.length === 1);
      missing.lines[0]?.down(turn());
      await until(() => missing.notified.length === 1);
      for (const down of [{ type: "stop", turn: nth.turn } as const, turn({ at: 2 })]) {
        const { begin, emit, lines, notified, did } = setUp();
        await begin();
        lines[0]?.down(down);
        await until(() => did.includes("claude 1 stop"));
        // It was done before it heard.
        emit({ type: "end", end: "done" });
        await settle();
        assert.deepEqual(notified, []);
      }
    });

    test("a yes it waits for, and a question that ends its reply", async () => {
      const { begin, opened, asked, emit, notified } = setUp();
      await begin();
      void opened[0]?.opening.ask({ what: "Run this?", detail: "sudo ls", lasts: "once" });
      await until(() => asked.length === 1);
      assert.deepEqual(notified, ["attention"]);
      asked[0]?.answer(false);
      await settle();
      void opened[0]?.opening.choose([{ question: "Which colour?", options: [], many: false }]);
      emit({ type: "end", end: "stopped" });
      // Asked in the chat, which the web app can see for itself.
      assert.deepEqual(notified, ["attention", "question"]);
    });
  });

  describe("where commands and files go", () => {
    test("moves with the switch, to a new agent that is told what was said", async () => {
      const { begin, emit, did, opened, lines } = setUp();
      await begin({ work: "cloud" });
      emit({ type: "text", text: "Hello" });
      emit({ type: "end", end: "done" });
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "More", work: "cloud" }));
      await until(() => did.includes("claude 1 send More"));
      emit({ type: "end", end: "done" });
      const history = [{ at: 1, who: "person" as const, text: "Hi" }];
      lines[0]?.down(turn({ turn: "ses_a.turn_2", at: 3, text: "Here now", history }));
      await until(() => did.includes("claude 2 send Here now"));
      assert.deepEqual(did.slice(0, 3), [
        "claude 1 send Hi",
        "claude 1 send More",
        "claude 1 close",
      ]);
      assert.match(did.at(-1) ?? "", /Them: Hi/);
      assert.deepEqual(
        opened.map(({ opening }) => opening.cloud),
        [true, false],
      );
    });

    test("a turn with the hub's tools only has an agent of its own, and the chat's goes on after it", async () => {
      for (const work of [undefined, "cloud"] as const) {
        const { begin, emit, did, events, opened, lines } = setUp();
        const where = work && { work };
        await begin(where);
        emit({ type: "end", end: "done" });
        const telling = { alone: true, only: "hub" } as const;
        lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "Tell them", ...telling }));
        await until(() => did.includes("claude 2 send Tell them"));
        // What the chat's own agent left running is over, and it says so: no word of this reply.
        emit({ type: "text", text: "Your build is done." }, 0);
        emit({ type: "end", end: "done" }, 0);
        emit({ type: "text", text: "Two mails came." });
        emit({ type: "end", end: "done" });
        const told = () => events().filter(({ turn }) => turn === "ses_a.turn_1");
        await until(() => told().length === 2);
        assert.deepEqual(
          told().map((up) => (up.type === "text" ? up.text : up.type)),
          ["Two mails came.", "end"],
        );
        lines[0]?.down(turn({ turn: "ses_a.turn_2", at: 3, text: "Which?", ...where }));
        await until(() => did.includes("claude 1 send Which?"));
        assert.match(did.at(-1) ?? "", /The other: Two mails came\./);
        assert.ok(!did.some((one) => one.endsWith("close")));
        assert.deepEqual(
          opened.map(({ opening }) => [opening.only, opening.cloud]),
          [
            [undefined, work === "cloud"],
            [true, work === "cloud"],
          ],
        );
      }
    });

    test("switched over a reply, that one stops first and the message goes where it says", async () => {
      const { begin, emit, did, opened, lines } = setUp();
      await begin();
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "Not here", work: "cloud" }));
      await until(() => did.includes("claude 1 stop"));
      assert.equal(opened.length, 1);
      emit({ type: "end", end: "stopped" });
      await until(() => did.includes("claude 2 send Not here"));
      assert.equal(opened[1]?.opening.cloud, true);
    });
  });

  describe("another workspace", () => {
    const next = () => join(tempFolder("oryxa-link"), "Next");

    test("is where every chat goes on, told what was said, and an idle agent is closed", async () => {
      const { begin, link, emit, did, opened, checked, lines, folder } = setUp();
      await begin();
      emit({ type: "text", text: "Hello" });
      emit({ type: "end", end: "done" });
      link.setFolder(folder);
      assert.deepEqual(did, ["claude 1 send Hi"], "the same folder is no change");
      const picked = next();
      link.setFolder(picked);
      assert.deepEqual(did, ["claude 1 send Hi", "claude 1 close"]);
      const history = [
        { at: 1, who: "person" as const, text: "Hi" },
        { at: 1, who: "agent" as const, text: "Hello" },
      ];
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "Back", history }));
      await until(() => did.includes("claude 2 send Back"));
      assert.match(did.at(-1) ?? "", /Them: Hi\n\nThe other: Hello/);
      assert.deepEqual(
        opened.map(({ opening }) => opening.folder),
        [folder, picked],
      );
      // Looked for again, as the one it had may be in there.
      assert.deepEqual(checked, ["claude", "claude"]);
    });

    test("leaves a reply under way in the old one, and takes the chat's next message", async () => {
      const { begin, link, emit, did, opened, events, lines, folder } = setUp();
      await begin();
      const picked = next();
      link.setFolder(picked);
      emit({ type: "text", text: "Still here" });
      emit({ type: "end", end: "done" });
      await until(() => events().at(-1)?.type === "end");
      assert.deepEqual(
        events().map((event) => (event.type === "text" ? event.text : event.type)),
        ["Still here", "end"],
      );
      assert.deepEqual(did, ["claude 1 send Hi", "claude 1 close"], "nothing more happens there");
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "Next" }));
      await until(() => did.includes("claude 2 send Next"));
      assert.deepEqual(did.slice(0, 2), ["claude 1 send Hi", "claude 1 close"]);
      assert.deepEqual(
        opened.map(({ opening }) => opening.folder),
        [folder, picked],
      );
    });

    test("a message written over a reply waits for it to stop, then goes to the new one", async () => {
      const { begin, link, emit, did, opened, events, lines } = setUp();
      await begin();
      const picked = next();
      link.setFolder(picked);
      lines[0]?.down(turn({ turn: "ses_a.turn_1", at: 2, text: "Wait, no" }));
      await until(() => did.includes("claude 1 stop"));
      await settle();
      assert.ok(!did.includes("claude 1 close"), "never cut off while it winds down");
      emit({ type: "end", end: "stopped" });
      await until(() => did.includes("claude 2 send Wait, no"));
      assert.equal(opened[1]?.opening.folder, picked);
      emit({ type: "text", text: "Yes?" });
      emit({ type: "end", end: "done" });
      await until(() => events().at(-1)?.type === "end");
      assert.deepEqual([...new Set(events().map(({ turn }) => turn))], ["ses_a.turn_1"]);
    });

    test("a chat that waits on the hub's tool is let finish", async () => {
      const { begin, link, emit, did, opened, events, lines } = setUp();
      await begin({ tools: [{ name: "eve__tool", description: "", inputSchema: {} }] });
      void opened[0]?.opening.tools?.()[0]?.run({}, new AbortController().signal);
      await until(() => events().at(-1)?.type === "call");
      const call = events().flatMap((event) => (event.type === "call" ? [event.call] : []))[0];
      emit({ type: "text", text: "All I had to say." });
      emit({ type: "end", end: "done" });
      link.setFolder(next());
      assert.ok(!did.includes("claude 1 close"));
      const answer = { output: "ok", isError: false };
      lines[0]?.down({ type: "result", turn: nth.turn, at: 2, call: call ?? "", ...answer });
      await until(() => events().at(-1)?.type === "end");
      assert.deepEqual(
        events().flatMap((event) => (event.at === 2 ? [event.type] : [])),
        ["text", "end"],
      );
    });
  });

  describe("live-parked SDK prompts and live status", () => {
    const sampleQuestion = {
      kind: "question" as const,
      questions: [
        {
          question: "Which DB?",
          header: "DB",
          options: [{ label: "Postgres", description: "SQL", preview: "SELECT 1" }],
          many: false,
        },
      ],
    };

    test("boundPrompt clamps oversized fields so upBody accepts them", () => {
      const bounded = boundPrompt(
        {
          kind: "plan",
          plan: "p".repeat(50_000),
          allowedPrompts: Array(60).fill({ tool: "Bash", prompt: "x" }),
        },
        "t".repeat(50_000),
      );
      assert.ok(bounded.text.length <= 32_000);
      // Whoever approves it is told, before they read it, that there is more.
      assert.ok(bounded.prompt.kind === "plan");
      assert.match(bounded.prompt.plan ?? "", /^\*\*This plan is too long .* 11,000 characters/);
      const whole = "p".repeat(39_000);
      assert.deepEqual(boundPrompt({ kind: "plan", plan: whole }, "t").prompt, {
        kind: "plan",
        plan: whole,
      });
      assert.equal(bounded.prompt.allowedPrompts?.length, 50);
      assert.deepEqual(bounded.prompt.allowedPrompts?.at(-1), {
        tool: "Not shown",
        prompt: "11 more, as there are too many to show.",
      });
      const long = { tool: "Bash", prompt: "y".repeat(2_001) };
      const cut = boundPrompt({ kind: "plan", plan: "p", allowedPrompts: [long] }, "t").prompt;
      assert.ok(cut.kind === "plan");
      const [only] = cut.allowedPrompts ?? [];
      assert.ok(only && only.prompt.length <= 2_000);
      assert.match(only.prompt, /y… \(cut: it is too long to show\)$/);
      assert.ok(
        upBody.safeParse({
          events: [{ turn: nth.turn, at: 1, n: 1, type: "prompt", call: "p1", ...bounded }],
        }).success,
      );
    });

    test("parks live prompts on the hub without stopping the agent, buffers held events, and returns outcome", async () => {
      const { begin, opened, emit, events, did, lines, hub, notified, posts } = setUp();
      hub.sdk = "prompts";
      await begin();
      const pending = opened[0]?.opening.prompt?.(sampleQuestion, "Which DB?");
      await until(() => events().some((e) => e.type === "prompt"));
      assert.ok(!did.includes("claude 1 stop"), "live prompt must not stop Claude Code");
      assert.deepEqual(notified, ["question"]);
      const promptEvent = events().find((e) => e.type === "prompt");
      assert.ok(promptEvent?.type === "prompt");
      assert.ok(upBody.safeParse({ events: events() }).success);

      // Parallel tool activity emitted while parked is held for the next step.
      emit({ type: "text", text: "Background finished. " });
      await settle();
      assert.equal(events().length, 1);

      posts.length = 0;
      const outcome = {
        kind: "question",
        status: "answered",
        answers: { "Which DB?": "Postgres" },
      };
      lines[0]?.down({
        type: "result",
        turn: nth.turn,
        at: 2,
        call: promptEvent.call,
        output: outcome,
        isError: false,
      });
      assert.deepEqual(await pending, outcome);
      emit({ type: "text", text: "Using Postgres." });
      emit({ type: "end", end: "done" });
      await until(() => events().at(-1)?.type === "end");
      assert.deepEqual(
        events().map((e) => (e.type === "text" ? e.text : e.type)),
        ["Background finished. ", "Using Postgres.", "end"],
      );
      assert.deepEqual(notified, ["question", "done"]);
    });

    test("aborting a posted live prompt retries POST mac/prompt on 503/409 until hub confirms", async () => {
      const { begin, opened, events, hub, answers, promptClosed } = setUp();
      hub.sdk = "prompts";
      await begin();
      const abort = new AbortController();
      const pending = opened[0]?.opening.prompt?.(
        {
          kind: "elicitation",
          serverName: "linear",
          message: "Sign in",
          mode: "url",
          url: "https://linear.app",
        },
        "Sign in",
        abort.signal,
      );
      await until(() => events().some((e) => e.type === "prompt"));
      const promptEvent = events().find((e) => e.type === "prompt");
      assert.ok(promptEvent?.type === "prompt");

      answers.prompt.push(503, 409);
      abort.abort("completed");
      assert.equal(await pending, undefined);
      await until(() => promptClosed.length === 1);
      assert.deepEqual(promptClosed, [{ call: promptEvent.call, reason: "completed" }]);
    });

    test("hub stop while a live prompt is parked does not spuriously post mac/prompt", async () => {
      const { begin, opened, events, hub, lines, promptClosed } = setUp();
      hub.sdk = "prompts";
      await begin();
      const pending = opened[0]?.opening.prompt?.(sampleQuestion, "Which DB?");
      await until(() => events().some((e) => e.type === "prompt"));
      lines[0]?.down({ type: "stop", turn: nth.turn });
      assert.equal(await pending, undefined);
      await settle();
      assert.deepEqual(promptClosed, []);
    });

    test("a new message closes what waits for an answer, and is read once the agent has stopped", async () => {
      // In the turn that asked, as eve has it join that one, or in the next.
      for (const next of [
        { turn: nth.turn, at: 2 },
        { turn: "ses_a.turn_1", at: 2 },
      ]) {
        const { begin, opened, emit, events, hub, lines, did, promptClosed } = setUp();
        hub.sdk = "prompts";
        await begin();
        const opening = opened[0]?.opening;
        const pending = opening?.prompt?.(sampleQuestion, "Which DB?");
        const after = opening?.prompt?.(sampleQuestion, "And which one then?");
        await until(() => events().some((e) => e.type === "prompt"));
        lines[0]?.down(turn({ ...next, text: "Leave the DB" }));
        assert.deepEqual([await pending, await after], [undefined, undefined]);
        await settle();
        assert.ok(did.includes("claude 1 stop"));
        assert.ok(!did.includes("claude 1 send Leave the DB"), "one step at a time");
        emit({ type: "end", end: "stopped" });
        await until(() => did.includes("claude 1 send Leave the DB"));
        emit({ type: "text", text: "Left it." });
        emit({ type: "end", end: "done" });
        await until(() => events().at(-1)?.type === "end");
        const told = events().filter((e) => e.turn === next.turn && e.at === next.at);
        assert.deepEqual(
          told.map((e) => (e.type === "text" ? e.text : e.type)),
          ["Left it.", "end"],
        );
        assert.equal(events().filter((e) => e.type === "prompt").length, 1);
        // The hub closed the card itself.
        assert.deepEqual(promptClosed, []);
      }
    });

    test("older hubs without x-oryxa-sdk: prompts fall back to legacy stop-on-question and omit status/reason", async () => {
      const { begin, opened, emit, events, hub, did } = setUp();
      hub.can = "ask";
      hub.sdk = "";
      await begin();
      emit({ type: "status", status: { kind: "compacting" } });
      const planRes = await opened[0]?.opening.prompt?.({ kind: "plan", plan: "Do X" }, "Approve?");
      assert.equal(planRes, undefined);
      const qRes = await opened[0]?.opening.prompt?.(sampleQuestion, "Which DB?");
      assert.equal(qRes, undefined);
      await until(() => did.includes("claude 1 stop"));
      emit({ type: "end", end: "stopped", reason: "prompt_too_long", detail: "extra" });
      await until(() => events().at(-1)?.type === "end");
      assert.deepEqual(
        events().map((e) => e.type),
        ["ask", "end"],
      );
      // Legacy ask strips header and preview so older hubs' strict schema accepts it.
      const askEvent = events()[0];
      assert.ok(askEvent?.type === "ask");
      assert.deepEqual(askEvent.questions, [
        {
          question: "Which DB?",
          options: [{ label: "Postgres", description: "SQL" }],
          many: false,
        },
      ]);
      const endEvent = events().at(-1);
      assert.ok(endEvent?.type === "end");
      assert.equal("reason" in endEvent, false);
      assert.equal("detail" in endEvent, false);
    });

    test("alone (scheduled) runs immediately decline prompts without notifying", async () => {
      const { begin, opened, events, hub, notified } = setUp();
      hub.sdk = "prompts";
      await begin({ alone: true });
      const res = await opened[0]?.opening.prompt?.(sampleQuestion, "Which DB?");
      assert.equal(res, undefined);
      assert.deepEqual(notified, []);
      assert.deepEqual(events(), []);
    });

    test("a plan is taken only where the hub shows it and somebody is there to approve it", async () => {
      for (const [sdk, alone, takes] of [
        ["prompts", false, true],
        ["", false, false],
        ["prompts", true, false],
      ] as const) {
        const { begin, opened, hub } = setUp();
        hub.sdk = sdk;
        await begin(alone ? { alone } : {});
        assert.equal(opened[0]?.opening.takesPlans?.(), takes, `${sdk} ${alone}`);
      }
    });

    test("a form with a field for a secret is not shown: what is typed stays in the record", async () => {
      const { begin, opened, events, hub } = setUp();
      hub.sdk = "prompts";
      await begin();
      const { opening } = opened[0] ?? {};
      const form = (properties: object) =>
        opening?.prompt?.(
          {
            ...{ kind: "elicitation", serverName: "db", message: "Sign in", mode: "form" },
            requestedSchema: { type: "object", properties },
          } as Parameters<NonNullable<Opening["prompt"]>>[0],
          "Sign in",
        );
      const type = "string";
      const declined = [
        { value: { type, format: "password" } },
        { value: { type, writeOnly: true } },
        // Nor one that has no mark, and only says so.
        ...["password", "db_password2", "apiKey", "GITHUB_TOKEN", "oneTimeCode", "PIN"].map(
          (name) => ({ [name]: { type } }),
        ),
        ...["Password (optional)", "API key for Stripe", "Client secret"].map((title) => ({
          value: { type, title },
        })),
        { value: { type, format: "secret" } },
        { host: { type }, pin: { type: "integer" } },
      ];
      for (const fields of declined)
        assert.equal(await form(fields), undefined, JSON.stringify(fields));
      assert.deepEqual(events(), []);
      // What is about one is none, nor is what is only picked.
      void form({
        value: { type, format: "email" },
        max_tokens: { type, title: "Token count" },
        tokenizer: { type, title: "Password policy" },
        pinned: { type, title: "Access key ID" },
        save_password: { type: "boolean" },
        token: { type, enum: ["OAuth", "Key"] },
      });
      await until(() => events().some((e) => e.type === "prompt"));
    });

    test("streams status events with coalescing for progress and forwards end reason/detail", async () => {
      const { begin, emit, events, hub, posts } = setUp();
      hub.sdk = "prompts";
      await begin();
      // While the first post pauses for RHYTHM_MS, consecutive unposted tool_progress statuses coalesce.
      emit({ type: "text", text: "Working" });
      await until(() => posts.length === 1);
      emit({
        type: "status",
        status: { kind: "tool_progress", step: "s1", tool: "Bash", elapsedSeconds: 5 },
      });
      emit({
        type: "status",
        status: { kind: "tool_progress", step: "s1", tool: "Bash", elapsedSeconds: 10 },
      });
      emit({
        type: "status",
        status: { kind: "notice", level: "warning", text: "Careful" },
      });
      // Out-of-range status is dropped cleanly instead of failing the turn with HTTP 400.
      emit({
        type: "status",
        status: { kind: "retrying", attempt: 999, maxRetries: 4, delayMs: 999_999_999 },
      });
      emit({
        type: "end",
        end: "failed",
        reason: "consumer_terms_accept_on_web",
        detail: "https://claude.ai/terms",
      });
      await until(() => events().at(-1)?.type === "end");
      const statuses = events().flatMap((e) => (e.type === "status" ? [e.status] : []));
      assert.deepEqual(statuses, [
        { kind: "tool_progress", step: "s1", tool: "Bash", elapsedSeconds: 10 },
        { kind: "notice", level: "warning", text: "Careful" },
      ]);
      const end = events().at(-1);
      assert.ok(end?.type === "end");
      assert.equal(end.reason, "consumer_terms_accept_on_web");
      assert.equal(end.detail, "https://claude.ai/terms");
      assert.ok(upBody.safeParse({ events: events() }).success);
    });
  });
});
