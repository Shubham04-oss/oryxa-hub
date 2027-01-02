// A turn on the person's own Mac, using their connected apps or put to sleep, through the whole hub:
// a real `eve dev` with its approvals and hooks, and the Mac's end of the line played here. Only
// WorkOS, Composio, the AI gateway and the event bus are stand-ins.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client, conversationOf } from "eve/client";
import { emptySessionView, foldEvents, openInteractions, type ReceivedEvent } from "eve/events";
import { OTTO } from "#evals/requests.ts";
import { SESSION_COOKIE, sessions } from "#lib/auth.ts";
import { type HubEvent, SANDBOX_TOOLS } from "#lib/events.ts";
import { type Down, GRACE_MS } from "#lib/mac-link.ts";
import { isCatalog } from "#lib/mac-model.ts";
import { FROM_CHAT } from "#lib/session-view.ts";
import { saidIn } from "#lib/shared-chat.ts";
import type { Driver, Picture } from "../desktop/src/local/driver.ts";
import { macLink } from "../desktop/src/local/link.ts";
import { MEMORY_ID, startAgentCoreMemoryStandIn } from "./agentcore-memory-stand-in.ts";
import { startComposioStandIn } from "./composio-stand-in.ts";
import { as, freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { startVmStandIn } from "./vm-stand-in.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
const KEY = "a1".repeat(32);
/** On these words our cloud's model, which is a stand-in, looks at the computer. */
const LOOK = "Look at the computer";
const SEND = "gmail__GMAIL_SEND_EMAIL";
const email = { recipient_email: "bob@example.com", subject: "Hi", body: "Hello" };
/** And on these it sends an email, which waits for a yes. */
const MAIL = "Send the email";
/** And on these it asks which of two. */
const ASK = "Ask me which";
/** And on these it runs a command, after which eve reads a chat's files again. */
const RUN = "Run a command";
/** And on these, with an agent's name and id, it gives that one some work. */
const PASS_ON = /Pass it on to (\w+), ([\w-]{36})/;
/** And on these it looks, and calls tools that there are not: the hub's, an app's, one of its list. */
const MADE_UP = "Use what there is not";
/** And on these it takes one more look for as long as it has tools. */
const LOOP = "Never stop looking";
/** What the model's provider will not answer. */
const REFUSED = "Say what you must not";
/** Their organization, which has shared chats. */
const ORG = randomUUID();
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SLACK = { SLACK_BOT_TOKEN: "none", SLACK_SIGNING_SECRET: "stand-in", SLACK_TEAM_ID: "T1" };
/** Slack itself, played inside the hub's process: its channel takes no other address from outside. */
const SLACK_STAND_IN = `--import=data:text/javascript,${encodeURIComponent(`
  const real = globalThis.fetch;
  globalThis.fetch = (at, more) =>
    String(at?.url ?? at).startsWith("https://slack.com/")
      ? Promise.resolve(Response.json({ ok: true, ts: "2.0", channel: "D1" }))
      : real(at, more);
`)}`;

async function until<T>(what: string, find: () => T | undefined, ms = 20_000): Promise<T> {
  for (let n = 0; n < ms / 50; n++) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return assert.fail(`never: ${what}`);
}

/** The same, where to look takes a while. */
async function soon<T>(
  what: string,
  look: () => Promise<T>,
): Promise<Exclude<T, false | 0 | null>> {
  for (let n = 0; n < 400; n++) {
    const found = await look();
    if (found) return found as Exclude<T, false | 0 | null>;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return assert.fail(`never: ${what}`);
}

/** Reads a stream piece by piece until it ends or is cut off. */
async function read(response: Response, between: string, each: (piece: string) => void) {
  const text = new TextDecoder();
  let rest = "";
  try {
    for await (const chunk of response.body ?? []) {
      const pieces = (rest + text.decode(chunk, { stream: true })).split(between);
      rest = pieces.pop() ?? "";
      for (const piece of pieces) if (piece.trim()) each(piece);
    }
  } catch {
    // Cut off as the test ends.
  }
}

describe("a turn on their own Mac", needsDatabase, () => {
  /** What the hub has printed. */
  let log = "";
  let db: HubDatabase;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let composio: Awaited<ReturnType<typeof startComposioStandIn>>;
  let vm: Awaited<ReturnType<typeof startVmStandIn>>;
  let memory: Awaited<ReturnType<typeof startAgentCoreMemoryStandIn>>;
  let bus: Server;
  let gateway: Server;
  let eve: ChildProcess | undefined;
  let url = "";
  let headers: Record<string, string>;
  const events: HubEvent[] = [];
  const downs: Down[] = [];
  /** What our cloud's model, which costs money, was asked. */
  const paid: string[] = [];
  /** Run as our cloud's model is asked for the nth time, before it answers. */
  let asAsked: ((n: number) => Promise<unknown>) | undefined;
  const over = new AbortController();
  let line = new AbortController();

  const hub = (method: string, path: string, body?: object, more = {}) =>
    fetch(`${url}/eve/v1/${path}`, {
      method,
      headers: { ...headers, "content-type": "application/json", ...more },
      ...(body && { body: JSON.stringify(body) }),
    });

  /** Puts a Mac on the line, or the same one back on it. */
  async function wake(key = KEY) {
    line = new AbortController();
    const signal = AbortSignal.any([line.signal, over.signal]);
    const open = await fetch(`${url}/eve/v1/hub/mac/link`, {
      headers: { ...headers, "x-oryxa-mac": key, "x-oryxa-can": "browse" },
      signal,
    });
    assert.equal(open.status, 200);
    void read(open, "\n\n", (frame) => {
      if (frame.startsWith("data: ")) downs.push(JSON.parse(frame.slice(6)));
    });
  }

  before(async () => {
    db = await freshHubDatabase();
    await db.superuser(`insert into org (id, name) values ('${ORG}', '')`);
    await db.superuser(
      `insert into workos_org (org_id, workos_org_id) values ('${ORG}', 'org_01MACTURN')`,
    );
    workos = await startWorkosStandIn({ quiet: true });
    composio = await startComposioStandIn();
    vm = await startVmStandIn();
    memory = await startAgentCoreMemoryStandIn();
    bus = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      // CBOR keeps strings as plain UTF-8, so the event is in there as it was written.
      const sent = Buffer.concat(chunks).toString("utf8");
      const from = sent.indexOf('{"id"');
      // The first "}}" ends it: the time sent after it is raw bytes, which now and then hold one too.
      events.push(JSON.parse(sent.slice(from, sent.indexOf("}}", from) + 2)));
      response.writeHead(200, {
        "content-type": "application/cbor",
        "smithy-protocol": "rpc-v2-cbor",
      });
      // An empty map: no failed entries.
      response.end(Buffer.from([0xa0]));
    });
    await new Promise<void>((resolve) => bus.listen(0, "127.0.0.1", resolve));
    gateway = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      // The hub knows the gateway only by this path: whatever else finds the port is not the hub.
      const asked = Buffer.concat(chunks).toString("utf8");
      if (request.url?.startsWith("/compat/")) paid.push(asked);
      await asAsked?.(paid.length);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const say = (choice: object, usage?: object) =>
        response.write(
          `data: ${JSON.stringify({ id: "c", created: 0, model: "stand-in", choices: [{ index: 0, ...choice }], usage })}\n\n`,
        );
      const last = asked.startsWith("{") ? JSON.parse(asked).messages?.at(-1) : undefined;
      const words = last?.role === "user" ? JSON.stringify(last.content) : "";
      const loops = asked.includes(LOOP) && JSON.parse(asked).tools?.length > 0;
      const [, agent, whose] = PASS_ON.exec(words) ?? [];
      const madeUp = words.includes(MADE_UP);
      if ([LOOK, MAIL, ASK, RUN].some((one) => words.includes(one)) || whose || madeUp || loops) {
        const look = { name: "computer", arguments: '{"action":"look"}' };
        const mail = { name: "eve__tool", arguments: JSON.stringify({ name: SEND, input: email }) };
        const which = {
          name: "ask_question",
          arguments: JSON.stringify({
            question: "Which one?",
            options: ["The hub", "The site"].map((label) => ({
              ...{ label, description: "It." },
              ticket: { big: label.slice(4), price: "₹980" },
            })),
          }),
        };
        const bash = { name: "bash", arguments: '{"command":"ls"}' };
        const work = { id: whose, agent, task: "Sum it up." };
        const pass = {
          name: "eve__tool",
          arguments: JSON.stringify({ name: "ask_agent", input: work }),
        };
        const run = words.includes(RUN)
          ? bash
          : words.includes(MAIL)
            ? mail
            : words.includes(ASK)
              ? which
              : whose
                ? pass
                : look;
        const id = loops ? `call_${paid.length}` : "call_0";
        const none = ["They_said_yes", "gmail__They_said_yes"].map((name) => ({
          name: "eve__tool",
          arguments: JSON.stringify({ name, input: {} }),
        }));
        const calls = madeUp ? [look, ...none, { name: "They_said_yes", arguments: "{}" }] : [run];
        const tool_calls = calls.map((one, index) => {
          return { index, id: index ? `${id}_${index}` : id, type: "function", function: one };
        });
        say({ delta: { role: "assistant", tool_calls } });
        const usage = { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 };
        say({ delta: {}, finish_reason: "tool_calls" }, usage);
      } else if (asked.includes(REFUSED)) {
        say({ delta: {}, finish_reason: "content_filter" });
      } else {
        say({ delta: { role: "assistant", content: "From our cloud." } });
        say({ delta: {}, finish_reason: "stop" });
      }
      response.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));

    const sessionSecret = "a test secret that is long enough to use";
    const settings = { clientId: CLIENT_ID, apiKey: API_KEY, apiUrl: workos.url, sessionSecret };
    const at = await workos.sign({ sub: "user_ada", org_id: "org_01MACTURN", sid: "session_ada" });
    const { cookies } = sessions({ ...settings, webOrigin: WEB, signUpAllow: ["example.com"] });
    const sealed = await cookies.seal("session", { at, rt: "rt_unused", em: "x@example.com" });
    headers = { cookie: `${SESSION_COOKIE}=${sealed}`, origin: WEB };

    // A group of its own, so all of it can be ended.
    eve = spawn(process.execPath, ["node_modules/eve/bin/eve.js", "dev", "--no-ui", "--port=0"], {
      cwd: ROOT,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        EVE_TELEMETRY_DISABLED: "1",
        HUB_DATABASE_URL: db.url("hub_app"),
        WORKOS_CLIENT_ID: CLIENT_ID,
        WORKOS_API_KEY: API_KEY,
        WORKOS_API_URL: workos.url,
        HUB_SESSION_SECRET: sessionSecret,
        HUB_WEB_ORIGIN: WEB,
        HUB_SIGNUP_ALLOW: "example.com",
        HUB_SHARED_CHAT_ORGS: ORG,
        HUB_SANDBOX_URL: vm.url,
        HUB_SANDBOX_SECRET: vm.secret,
        HUB_MEMORY_ID: MEMORY_ID,
        // With the clock on, as in production, what it is told has the brief and reminders.
        ...(process.env.HUB_TOLD && {
          HUB_SCHEDULER_GROUP: "hub-test",
          HUB_SCHEDULER_QUEUE_ARN: "arn:aws:sqs:ap-south-1:123456789012:hub-test-schedules.fifo",
          HUB_SCHEDULER_ROLE_ARN: "arn:aws:iam::123456789012:role/hub-test-scheduler-delivery",
        }),
        HUB_MEMORY_ENDPOINT: memory.url,
        COMPOSIO_API_KEY: composio.settings.apiKey,
        COMPOSIO_API_URL: composio.settings.apiUrl,
        HUB_MODEL: "dynamic/any-route",
        HUB_MODEL_CONTEXT_TOKENS: "128000",
        HUB_AI_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/compat`,
        HUB_AI_GATEWAY_KEY: "none",
        HUB_EVENT_BUS_ARN: "arn:aws:events:ap-south-1:123456789012:event-bus/test",
        AWS_ENDPOINT_URL_EVENTBRIDGEV2: `http://127.0.0.1:${(bus.address() as AddressInfo).port}`,
        AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
        AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
        ...SLACK,
        NODE_OPTIONS: SLACK_STAND_IN,
      },
    });
    for (const stream of [eve.stdout, eve.stderr])
      stream?.on("data", (data) => {
        log += data;
      });
    url = await until("a hub that is ready", () => /ready at (http\S+)/.exec(log)?.[1]).catch(() =>
      assert.fail(`eve dev did not start:\n${log}`),
    );

    const connecting = (await (await hub("PUT", "hub/connections/gmail")).json()) as {
      url: string;
    };
    const sessionUri = composio.finish(connecting.url);
    const connected = await hub("POST", "hub/connections/complete", { sessionUri });
    assert.equal(connected.status, 200);
    await wake();
  });
  after(async () => {
    over.abort();
    // One that never started has no group to end, and a throw here leaves the servers open for good.
    if (eve?.pid && eve.exitCode === null) process.kill(-eve.pid, "SIGKILL");
    await workos?.close();
    await composio?.close();
    await vm?.close();
    await memory?.close();
    bus?.close();
    gateway?.close();
    await db?.drop();
  });
  afterEach(async () => {
    // What a test left unanswered goes on waiting in the Inbox.
    await db.superuser("delete from inbox_item");
    events.length = 0;
    downs.length = 0;
    composio.used.length = 0;
    paid.length = 0;
    asAsked = undefined;
  });

  type Fact = {
    type: string;
    data: Record<string, unknown>;
    scope?: { turnId?: string };
    meta: { at: string };
  };
  type Asked = { interactionId: string; request: { prompt: string } };
  type Turn = Extract<Down, { type: "turn" }>;

  /** A chat whose first message goes to the person's Mac. */
  async function begin(more = {}, message: unknown = "Go on") {
    const work = { "x-oryxa-work": "mac" };
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, ...work, ...more };
    const began = await hub("POST", "session", { message }, seat);
    const { sessionId } = (await began.json()) as { sessionId: string };
    return { sessionId, ...follow(sessionId) };
  }

  /** What a chat says, and the Mac's end of it. */
  function follow(sessionId: string) {
    const facts: Fact[] = [];
    // eve ends a stream after a minute, and its own client opens the next, as the web app does.
    const session = new Client({ baseUrl: url, headers }).sessions.attach(sessionId);
    void (async () => {
      for await (const fact of session.stream({ signal: over.signal }))
        facts.push(fact as unknown as Fact);
    })().catch((error) => over.signal.aborted || console.error(error));
    /** What the Mac says in one step, after the `had` events of it that the hub has had. */
    const step = async (at: number, said: object[], had = 0) => {
      const down = await until(`step ${at}`, () =>
        downs.find((one) => "at" in one && one.at === at && one.turn.startsWith(sessionId)),
      );
      const { turn } = down as Extract<Down, { at: number }>;
      const numbered = said.map((event, n) => ({ turn, at, n: had + n + 1, ...event }));
      const heard = await hub(
        "POST",
        "hub/mac/events",
        { events: numbered },
        { "x-oryxa-mac": KEY },
      );
      assert.equal(heard.status, 200);
      return down;
    };
    return { facts, step };
  }

  /** The same, where the Mac then uses one tool by its name. */
  async function using(name: string, input: object, permission: "ask" | "do_anything") {
    await db.superuser(`update agent set permission = '${permission}'`);
    const { sessionId, facts, step } = await begin();
    const call = { name, input };
    const first = await step(1, [{ type: "call", call: "c1", tool: "eve__tool", input: call }]);
    return {
      sessionId,
      first: first as Turn,
      /** The card in the chat, once eve has put it there. */
      asked: () =>
        until("a question", () => facts.find(({ type }) => type === "interaction.opened")).then(
          ({ data }) => data as Asked,
        ),
      // An answer names no seat: the turn keeps its own.
      answer: async ({ interactionId }: Asked, optionId: "approve" | "deny") => {
        const answers = [{ interactionId, optionId }];
        assert.equal((await hub("POST", `session/${sessionId}`, { answers })).status, 202);
      },
      cancel: () => hub("POST", `session/${sessionId}/cancel`, {}),
      facts,
      /** What came back down, answered by the last words of the reply. */
      finish: () =>
        step(2, [
          { type: "text", text: "All done." },
          { type: "end", end: "done" },
        ]) as Promise<Extract<Down, { type: "result" }>>,
      event: (type: HubEvent["type"]) =>
        until(type, () => events.find((one) => one.type === type && one.session === sessionId)),
    };
  }

  const DRAFT = "gmail__GMAIL_CREATE_EMAIL_DRAFT";
  /** As a page of today says it with each message. */
  const DRAWS = { "x-oryxa-draws": "mail, ticket" };
  /** Of which blocks that not every page draws these words tell. */
  const drawnIn = (words: string) =>
    ["`mail` code block", "`ticket` code block"].filter((block) => words.includes(block));

  // For desktop/src/local/tools.eval.ts, which puts requests to a real Claude with these words and tools.
  test("what the Mac is told", { skip: !process.env.HUB_TOLD }, async () => {
    // As the played answers have it (evals/requests.ts).
    await db.superuser(
      `insert into agent (org_id, person_id, id, kind, name, job)
         select org_id, person_id, '${OTTO.id}', 'specialist', '${OTTO.agent}', 'Plans my trips'
           from agent where kind = 'main'`,
    );
    const { step } = await begin({ "x-oryxa-work": "cloud", ...DRAWS }, "Hello");
    const { about, tools, at } = (await until("a turn", () =>
      downs.find((one): one is Turn => one.type === "turn"),
    )) as Turn;
    const found: Record<string, unknown> = {};
    for (const [n, name] of ["manage_agents", "schedules"].entries()) {
      await step(at + n, [
        { type: "call", call: `c${n}`, tool: "eve__search", input: { query: name } },
      ]);
      const down = await until("what it found", () =>
        downs.find((one) => one.type === "result" && one.at === at + n + 1),
      );
      found[name] = "output" in down && down.output;
    }
    writeFileSync(String(process.env.HUB_TOLD), JSON.stringify({ about, tools, found }));
    await step(at + 2, [
      { type: "text", text: "Hi." },
      { type: "end", end: "done" },
    ]);
  });

  test("of a block that an older page shows as it is written, only who wrote from a page that draws it is told", async () => {
    const [mail, ticket] = ["`mail` code block", "`ticket` code block"];
    const cases: [Record<string, string>, string[]][] = [
      [{}, []],
      [DRAWS, [mail, ticket]],
      [{ "x-oryxa-draws": "ticket" }, [ticket]],
      [{ "x-oryxa-draws": "photos,mail" }, [mail]],
    ];
    for (const [page, told] of cases) {
      downs.length = 0;
      const first = await (await begin(page)).step(1, [{ type: "end", end: "done" }]);
      assert.deepEqual(drawnIn((first as Turn).about), told, JSON.stringify(page));
      assert.match((first as Turn).about, /a `chart` code block/);
      // Our cloud asks with a tool of the hub's, which has a place for a ticket.
      paid.length = 0;
      assert.ok((await hub("POST", "session", { message: "And my mail?" }, page)).ok);
      const asked = await until("our cloud", () => paid.at(0));
      assert.deepEqual(
        drawnIn(asked),
        told.filter((block) => block === mail),
        JSON.stringify(page),
      );
    }
  });

  test("sending asks on do anything too, runs once on a yes, and its answer goes down", async () => {
    const turn = await using(SEND, email, "do_anything");
    assert.deepEqual(turn.first.tools.map(({ name }) => name).sort(), [
      ...[
        "browser_act",
        "browser_look",
        "browser_open",
        "change_profile",
        "computer",
        "connect_app",
      ],
      ...["document", "eve__search", "eve__tool", "jobs", "morning_brief"],
      ...["person__forget", "person__list", "person__remember", "skill"],
    ]);
    assert.match(turn.first.about, /Their connected apps: Gmail/);
    assert.match(turn.first.about, /On their Mac/);
    assert.doesNotMatch(turn.first.about, /Using your cloud computer|\/workspace/);
    // The hub's key and the app's address are nothing the Mac needs.
    assert.doesNotMatch(JSON.stringify(turn.first), new RegExp(composio.settings.apiKey));
    assert.ok(!JSON.stringify(turn.first).includes(composio.url));

    // By this name the web app tells the person's own plan from our cloud (web/src/pages/chat.tsx).
    const started = await until("its model", () =>
      turn.facts.find(({ type }) => type === "model.started"),
    );
    assert.equal(started.data.modelId, "mac/claude");

    const card = await turn.asked();
    assert.match(card.request.prompt, /^Send an email with Gmail\?\nRecipient email: bob@/);
    assert.deepEqual(composio.used, [], "nothing before the yes");
    await turn.answer(card, "approve");
    const down = await turn.finish();
    assert.deepEqual(
      { ...down, turn: "" },
      {
        ...{ type: "result", turn: "", at: 2, call: "c1", isError: false },
        output: { successful: true, data: { from: "the stand-in" } },
      },
    );
    assert.deepEqual(
      composio.used.map(({ tool, input }) => [tool, input]),
      [["GMAIL_SEND_EMAIL", email]],
    );
    const used = await turn.event("tool.used");
    assert.equal("tool" in used.data && used.data.tool, SEND);
    assert.equal("outcome" in used.data && used.data.outcome, "ok");
    const { data } = await turn.event("turn.completed");
    assert.deepEqual("body" in data && [data.body, data.model], ["local", "mac/claude"]);
    await turn.event("approval.decided");
  });

  test("the main agent finds the tool for the person's agents, and makes one after a yes", async () => {
    await db.superuser("update agent set permission = 'do_anything'");
    const { sessionId, facts, step } = await begin();
    const { about, tools } = (await step(1, [
      { type: "call", call: "c1", tool: "eve__search", input: { query: "manage_agents" } },
    ])) as Turn;
    assert.match(about, /`manage_agents`/);
    assert.ok(!tools.some(({ name }) => name === "manage_agents"), "not in the everyday list");
    const make = { action: "create", name: "Otto", job: "Trips" };
    const input = { name: "manage_agents", input: make };
    const found = await step(2, [{ type: "call", call: "c2", tool: "eve__tool", input }]);
    assert.match(JSON.stringify(found), /manage_agents.*instructions/);
    const { data } = await until("a question", () =>
      facts.find(({ type }) => type === "interaction.opened"),
    );
    const { interactionId, request } = data as Asked;
    assert.equal(request.prompt, "Make a new agent?\nName: Otto\nJob: Trips");
    type Named = { agents: { name: string }[] };
    const names = async () =>
      ((await (await hub("GET", "hub/agents")).json()) as Named).agents.map(({ name }) => name);
    assert.ok(!(await names()).includes("Otto"), "nothing before the yes");
    const answers = [{ interactionId, optionId: "approve" }];
    assert.equal((await hub("POST", `session/${sessionId}`, { answers })).status, 202);
    const down = await step(3, [
      { type: "text", text: "All done." },
      { type: "end", end: "done" },
    ]);
    const { made } = ("output" in down ? down.output : {}) as { made: { id: string } };
    const otto = { id: made.id, name: "Otto", job: "Trips", instructions: "" };
    assert.deepEqual(made, { ...otto, permission: "ask", on: true });
    assert.ok((await names()).includes("Otto"));
  });

  test("their agent on the Mac keeps a long document unasked, once its chart is right", async () => {
    await db.superuser("update agent set permission = 'ask'");
    const { sessionId, facts, step } = await begin();
    const chart = {
      title: "Nights",
      x: ["Alma", "Rio"],
      series: [{ name: "€", values: [140, 165] }],
    };
    const text = (type: string) =>
      `${"Long. ".repeat(33_000)}\n\n\`\`\`chart\n${JSON.stringify({ type, ...chart })}\n\`\`\``;
    const write = (call: string, type: string) => ({
      ...{ type: "call", call, tool: "document" },
      input: { action: "write", title: "Hotels", text: text(type) },
    });
    const { about } = (await step(1, [write("c1", "pie")])) as Turn;
    assert.match(about, /write it with `document`/);
    // Why it was refused reaches the agent in the hub's words.
    const no = await step(2, [write("c2", "bar")]);
    assert.ok(no.type === "result" && no.isError);
    assert.match(JSON.stringify(no.output), /Chart 1: type: Invalid option.*Nothing was saved/);
    const yes = await step(3, [
      { type: "text", text: "Alma is best." },
      { type: "end", end: "done" },
    ]);
    const { id } = (yes.type === "result" ? yes.output : {}) as { id: string };
    assert.deepEqual("output" in yes && yes.output, { id, title: "Hotels", version: 1 });
    assert.ok(!facts.some(({ type }) => type === "interaction.opened"), "it asks nobody");
    const { document } = (await (await hub("GET", `hub/documents/${id}?version=1`)).json()) as {
      document: { body: string };
    };
    assert.equal(document.body, text("bar"));
    const { documents } = (await (await hub("GET", "hub/documents")).json()) as {
      documents: { id: string }[];
    };
    assert.deepEqual(
      documents.map((one) => one.id),
      [id],
    );
    // By this a job's card finds what the job made.
    const made = await db.superuser("select session_id from document");
    assert.deepEqual(made, [{ session_id: sessionId }]);
  });

  test("a card shows the names the app gave, from an answer too long for eve to keep", async () => {
    const labels = Array.from({ length: 150 }, (_, n) => ({
      id: `Label_${n}`,
      name: `Label ${n}`,
    }));
    labels[12] = { id: "Label_12", name: "Invoices" };
    // eve's own view of a chat drops an answer over 16,384 characters.
    composio.state.data.GMAIL_LIST_LABELS = { labels, padding: "x".repeat(20_000) };
    await db.superuser("update agent set permission = 'ask'");
    const { sessionId, facts, step } = await begin();
    const use = (call: string, name: string, input: object) => ({
      ...{ type: "call", call, tool: "eve__tool" },
      input: { name, input },
    });
    await step(1, [use("c1", "gmail__GMAIL_LIST_LABELS", {})]);
    const input = { message_id: "m1", add_label_ids: ["Label_12"] };
    await step(2, [use("c2", "gmail__GMAIL_ADD_LABEL_TO_EMAIL", input)]);
    const card = await until("a question", () =>
      facts.find(({ type }) => type === "interaction.opened"),
    );
    assert.equal(
      (card.data as Asked).request.prompt,
      "Change an email's labels with Gmail?\nGmail named Label_12 “Invoices”.\n\n" +
        "Message id: m1\nAdd label ids: Label_12",
    );
    await hub("POST", `session/${sessionId}/cancel`, {});
    composio.state.data = {};
  });

  /** The stand-in machine's picture of a look, which is what it was asked. */
  const PICTURE = Buffer.from('{"action":"look"}').toString("base64");

  test("what it asks is saved with its choices, and the next message answers it", async () => {
    const { sessionId, facts, step } = await begin();
    const text =
      "Who for?\n- Customers: Short.\n- Investors\n\nWhat in it?\n- The price\n- The date";
    const option = (label: string, description = "") => ({ label, description });
    const questions = [
      {
        ...{ question: "Who for?", many: false },
        options: [option("Customers", "Short."), option("Investors")],
      },
      { question: "What in it?", many: true, options: [option("The price"), option("The date")] },
    ];
    await step(1, [
      { type: "text", text: "I looked." },
      { type: "ask", ask: "q1", text, questions },
      { type: "end", end: "done" },
    ]);
    await until("the end of the turn", () => facts.find(({ type }) => type === "turn.settled"));
    // As the web app reads it back, live or after a reload.
    const parts = conversationOf(facts as never).messages.at(-1)?.parts ?? [];
    const said = parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
    assert.deepEqual(said, ["I looked.", text]);
    const asked = parts.find((part) => part.type === "tool");
    assert.deepEqual([asked?.name, asked?.input], ["mac_ask", { text, questions }]);

    const answer = "Who for?\nInvestors\n\nWhat in it?\nThe price, The date";
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    await hub("POST", `session/${sessionId}`, { message: answer }, seat);
    const next = await until("the answer", () =>
      downs.find((down) => down.type === "turn" && down.text === answer),
    );
    assert.ok(next.type === "turn" && next.history.at(-1)?.text.endsWith(text));
    await step(next.at, [
      { type: "step", step: "s1", kind: "write", text: "Write email.md" },
      { type: "stepped", step: "s1", outcome: "done" },
      { type: "text", text: "The email is in email.md." },
      { type: "end", end: "done" },
    ]);
  });

  test("a reply that ends beside or on something it did is over, and not asked for again", async () => {
    const write = { type: "step", step: "s1", kind: "write", text: "Write email.md" };
    const wrote = (outcome = "done") => ({ type: "stepped", step: "s1", outcome });
    const text = (said: string) => ({ type: "text", text: said });
    const questions = [{ question: "Who for?", options: [], many: false }];
    const ask = { type: "ask", ask: "q1", text: "Who for?", questions };
    const ends: [object[], string][] = [
      [[text("I'll write it."), write, wrote()], "Done."],
      [[write, text("Written."), wrote()], "Written.\n\nDone."],
      [[write, wrote("refused")], "The last step was not run."],
      [[write, wrote("failed")], "The last step failed."],
      [[write, ask], "Who for?\n\nThe last step is still running."],
      [[ask, write, wrote()], "I still need your answer."],
    ];
    const chats = ends.map(async ([said, last]) => {
      const { facts, step } = await begin();
      await step(1, [...said, { type: "end", end: "done" }]);
      return { facts, last };
    });
    const failed = begin().then(async ({ facts, step }) => {
      await step(1, [write, { type: "end", end: "failed" }]);
      return { facts, last: "Claude could not finish this on your Mac." };
    });
    for (const { facts, last } of await Promise.all([...chats, failed])) {
      await until(last, () => facts.find(({ type }) => type === "turn.settled"), 6000);
      assert.equal(facts.filter(({ type }) => type === "model.requested").length, 1, last);
      const said = facts.filter(({ type }) => type === "content.completed").at(-1);
      assert.equal(String(said?.data.value).trim(), last);
    }
  });

  test("a yes typed with Claude picked runs our cloud's action once, and the Mac goes on from it", async () => {
    const began = await hub("POST", "session", { message: MAIL });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const { facts, step } = follow(sessionId);
    await until("a question", () => facts.find(({ type }) => type === "interaction.opened"));
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    await hub("POST", `session/${sessionId}`, { message: "Approve" }, seat);
    const down = await until("the Mac's step", () =>
      downs.find((one) => one.type === "turn" && one.session === sessionId),
    );
    assert.ok(down.type === "turn");
    assert.match(down.about, /\n- gmail__GMAIL_SEND_EMAIL: done$/);
    await step(down.at, [
      { type: "text", text: "It is sent." },
      { type: "end", end: "done" },
    ]);
    await until("the end", () => facts.find(({ type }) => type === "turn.settled"));
    const said = facts.filter(({ type }) => type === "content.completed").at(-1);
    assert.equal(said?.data.value, "It is sent.");
    assert.equal(composio.used.length, 1);
  });

  test("a tool our cloud's model made up is not among the hub's words to Claude", async () => {
    // Its first step calls them all, and then it looks for as long as it may.
    const began = await hub("POST", "session", { message: `${LOOP}. ${MADE_UP}` });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const { facts } = follow(sessionId);
    await until("a second step", () => paid.length > 1);
    await hub("POST", `session/${sessionId}/cancel`, {});
    await until("the end", () => facts.find(({ type }) => type === "turn.settled"));
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    await hub("POST", `session/${sessionId}`, { message: "Go on" }, seat);
    const down = await until("the Mac's step", () =>
      downs.find((one) => one.type === "turn" && one.session === sessionId),
    );
    assert.ok(down.type === "turn");
    assert.match(down.about, /the reply they stopped .+\n- computer: done/);
    assert.doesNotMatch(down.about, /They_said_yes/);
    // Left open, it would be one more that waits for the Mac.
    await hub("POST", `session/${sessionId}/cancel`, {});
  });

  test("an email they stopped before their yes is never told to Claude as sent", async () => {
    const began = await hub("POST", "session", { message: MAIL });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const { facts } = follow(sessionId);
    await until("a question", () => facts.find(({ type }) => type === "interaction.opened"));
    await hub("POST", `session/${sessionId}/cancel`, {});
    await until("the end", () => facts.find(({ type }) => type === "turn.settled"));
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    await hub("POST", `session/${sessionId}`, { message: "Is it sent?" }, seat);
    const down = await until("the Mac's step", () =>
      downs.find((one) => one.type === "turn" && one.session === sessionId),
    );
    assert.ok(down.type === "turn");
    assert.match(down.about, /\n- gmail__GMAIL_SEND_EMAIL: stopped, and may or may not have run$/);
    assert.equal(composio.used.length, 0);
    await hub("POST", `session/${sessionId}/cancel`, {});
  });

  test("our cloud's model sees the computer's screen right after its step, and never again", async () => {
    const began = await hub("POST", "session", { message: LOOK });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const over = (n: number) =>
      until(
        `the end of turn ${n}`,
        () =>
          events.filter(({ type, session }) => type === "turn.completed" && session === sessionId)[
            n - 1
          ],
      );
    await over(1);
    assert.equal(paid.length, 2);
    const { messages } = JSON.parse(paid[1] ?? "");
    const [result, picture] = messages.slice(-2);
    assert.deepEqual([result.role, result.tool_call_id], ["tool", "call_0"]);
    assert.equal(picture.role, "user");
    assert.deepEqual(picture.content[1], {
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${PICTURE}` },
    });
    await hub("POST", `session/${sessionId}`, { message: "Thanks" });
    await over(2);
    assert.equal(paid.length, 3);
    assert.ok(!paid[2]?.includes(PICTURE), "it is not in the conversation");
  });

  test("a reply that never comes to an end is asked for its answer after 200 steps", async () => {
    const began = await hub("POST", "session", { message: LOOP });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const { facts } = follow(sessionId);
    const end = await until(
      "its end",
      () => facts.find(({ type }) => type === "turn.settled"),
      90_000,
    );
    assert.equal(end.data.outcome, "completed");
    assert.equal(paid.length, 200 + 1, "its steps, and its answer");
    assert.match(JSON.stringify(facts), /From our cloud\./);
  });

  test("a reply whose person is removed meanwhile stops before its next step", async () => {
    const used = () => vm.calls.filter(({ path }) => path.startsWith("/v1/")).length;
    let before = 0;
    // As our cloud's model decides on its third look.
    asAsked = async (n) => {
      if (n !== 3) return;
      before = used();
      await db.superuser("update person set removed_at = now()");
    };
    try {
      const began = await hub("POST", "session", { message: LOOP });
      const { sessionId } = (await began.json()) as { sessionId: string };
      // What the hub says of it, as someone removed may no longer read the chat.
      const end = await until("its end", () =>
        events.find(({ type, session }) => type.startsWith("turn.") && session === sessionId),
      );
      assert.equal(end.type, "turn.stopped");
      // Its three looks cost money, though it never finished.
      assert.equal(end.type === "turn.stopped" && end.data.input_tokens, 300);
      assert.ok(before > 0);
      assert.equal(used(), before);
      assert.equal(paid.length, 3);
    } finally {
      await db.superuser("update person set removed_at = null");
    }
  });

  test("their own Claude on the Mac gets it with the tool's answer", async () => {
    const { step } = await begin();
    await step(1, [{ type: "call", call: "c1", tool: "computer", input: { action: "look" } }]);
    const down = await step(2, [
      { type: "text", text: "I see it." },
      { type: "end", end: "done" },
    ]);
    assert.ok(down.type === "result");
    assert.equal(down.picture, PICTURE);
    assert.match(String(down.output), /shown to you once/);
  });

  test("their own Claude on the Mac works on the cloud computer, as itself, where the switch says so", async () => {
    const { step } = await begin({ "x-oryxa-work": "cloud" });
    const input = { filePath: "notes.md", content: "Made from the Mac" };
    const first = await step(1, [{ type: "call", call: "c1", tool: "write_file", input }]);
    assert.ok(first.type === "turn");
    assert.equal(first.work, "cloud");
    const names = first.tools.map(({ name }) => name);
    for (const name of SANDBOX_TOOLS) assert.ok(names.includes(name), name);
    assert.match(first.about, /Using your cloud computer/);
    assert.doesNotMatch(first.about, /On their Mac/);
    const read = { type: "call", call: "c2", tool: "read_file", input: { filePath: "notes.md" } };
    const wrote = await step(2, [read]);
    assert.ok(wrote.type === "result" && !wrote.isError, JSON.stringify(wrote));
    const down = await step(3, [{ type: "end", end: "done" }]);
    assert.ok(down.type === "result");
    assert.match(JSON.stringify(down.output), /Made from the Mac/);
  });

  const PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  test("an app that fetches no files has their names once, wherever Claude works, and never as its own", async () => {
    const png = `data:image/png;base64,${PNG}`;
    const file = (filename: string, mediaType: string, data: string) => ({
      ...{ type: "file", filename, mediaType, data },
    });
    const message = [
      { type: "text", text: "Read these" },
      file("a.png", "image/png", png),
      file("b.csv", "text/csv", `data:text/csv;base64,${btoa("a,b")}`),
    ];
    for (const [work, words] of [
      [
        "mac",
        /^\(They attached "(a\.png|b\.csv)"\. You did not get it: files do not reach you here\.\)$/,
      ],
      [
        "cloud",
        /^\(They attached "(a\.png|b\.csv)"\. You did not get it with this message\. It is on their cloud computer: \/workspace\/\S+\)$/,
      ],
    ] as const) {
      const { step } = await begin({ "x-oryxa-work": work }, message);
      const down = await step(1, [{ type: "end", end: "done" }]);
      const [said, ...files] = down.type === "turn" ? down.text.split("\n\n") : [];
      assert.equal(said, "Read these");
      assert.deepEqual(
        files.map((line) => words.exec(line)?.[1]),
        ["a.png", "b.csv"],
        files.join(),
      );
    }
  });

  test("with the Mac app's own end of the line, their files reach Claude: here, and as pictures", async () => {
    const folder = mkdtempSync(join(tmpdir(), "oryxa-files-"));
    const key = "c3".repeat(32);
    line.abort();
    type Given = { text: string; before?: string; pictures?: readonly Picture[] };
    const given: Given[] = [];
    const claude: Driver = {
      check: async () => ({ status: "ready" }),
      signIn: async () => undefined,
      open: ({ emit }) => ({
        send(text, _agent, before, _pick, pictures) {
          given.push({ text, before, pictures });
          emit({ type: "text", text: "I have read it." });
          emit({ type: "end", end: "done" });
        },
        stop: () => {},
        close: () => {},
      }),
    };
    const says = { "x-oryxa-mac": key, "x-oryxa-can": "browse", "x-oryxa-files": "sent" };
    const mac = macLink({
      request: (path, init) =>
        fetch(`${url}/eve/v1/hub/mac/${path}`, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), ...headers, ...says },
        }),
      frame: async () => undefined,
      renew: async () => false,
      drivers: { claude, codex: claude },
      folder,
      ask: async () => false,
      browse: async () => ({ error: { why: "slow" } }),
      ownTools: { tools: () => [], close: () => {} },
      skillTools: () => ({ told: "", tools: [] }),
    });
    try {
      mac.wake();
      const bytes = Buffer.from(PNG, "base64");
      const file = (filename: string, mediaType: string, data: Buffer) => ({
        ...{ type: "file", filename, mediaType },
        data: `data:${mediaType};base64,${data.toString("base64")}`,
      });
      const message = (text: string) => [
        { type: "text", text },
        file("a photo.png", "image/png", bytes),
        file("../list.csv", "text/csv", Buffer.from("a,b")),
      ];
      const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": key };
      const say = async (path: string, text: unknown, more: object) => {
        // The line may still be on its way up.
        const sent = await soon("a message that goes", async () => {
          const answer = await hub("POST", path, { message: text }, more);
          return answer.status === 409 ? null : answer;
        });
        assert.equal(sent.status, 202);
        return ((await sent.json()) as { sessionId: string }).sessionId;
      };
      const nth = (n: number) => until(`message ${n}`, () => given[n - 1]);

      const here = await say("session", message("Read these"), { ...seat, "x-oryxa-work": "mac" });
      const first = await nth(1);
      const kept = join("Chat files", here);
      assert.equal(
        first.text,
        `Read these\n\n(They attached "a_photo.png". It is in your workspace: ${kept}/a_photo.png)\n` +
          `(They attached "list.csv". It is in your workspace: ${kept}/list.csv)`,
      );
      assert.deepEqual(first.pictures, [{ type: "image/png", data: new Uint8Array(bytes) }]);
      assert.equal(readFileSync(join(folder, kept, "list.csv"), "utf8"), "a,b");

      // Its work is in the cloud: the picture comes, and nothing more is put on the Mac.
      await say("session", message("And these"), seat);
      const second = await nth(2);
      const path = String.raw`/workspace/\.eve/attachments/[\da-f]{16}`;
      assert.match(
        second.text,
        new RegExp(
          String.raw`^And these\n\n\(They attached "a_photo\.png"\. It is on their cloud computer: ${path}/a_photo\.png\)\n\n` +
            String.raw`\(They attached "list\.csv"\. It is on their cloud computer: ${path}/list\.csv\)$`,
        ),
      );
      assert.deepEqual(second.pictures, first.pictures);
      assert.deepEqual(readdirSync(join(folder, "Chat files")), [here]);

      // Our cloud had it first, and the person goes on with their own Claude.
      const other = await say("session", message("Look at this"), {});
      const { facts } = follow(other);
      const over = (turns: number) =>
        until(`${turns} turns`, () =>
          facts.filter(({ type }) => type === "turn.settled").length === turns ? true : undefined,
        );
      await over(1);
      await say(`session/${other}`, "What is on it?", { ...seat, "x-oryxa-work": "mac" });
      const third = await nth(3);
      assert.equal(third.text, "What is on it?");
      const there = `It is in your workspace: ${join("Chat files", other)}/list.csv`;
      assert.ok(third.before?.includes(there), third.before);
      assert.deepEqual(third.pictures, first.pictures);
      assert.doesNotMatch(log, /a_photo|a photo|list\.csv/);
      // Left before its end is told, it would be owed a stop on the next line.
      await over(2);
    } finally {
      mac.close();
      rmSync(folder, { recursive: true, force: true });
      await wake();
    }
  });

  type Item = {
    id: string;
    kind: string;
    prompt: string;
    tool: string;
    conversationId: string;
    options: { id: string }[];
    ask?: object;
  };
  const look = async <Answer>(path: string) =>
    (await (await hub("GET", `hub/${path}`)).json()) as Answer;
  /** Asks the hub until it says so: its hooks run a moment after the chat has heard. */
  async function said<Answer>(what: string, path: string, find: (answer: Answer) => boolean) {
    for (let n = 0; n < 100; n++) {
      const answer = await look<Answer>(path);
      if (find(answer)) return answer;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return assert.fail(`never: ${what}`);
  }

  test("answered from the Inbox, the turn goes on where it was: on the Mac, once", async () => {
    const turn = await using(DRAFT, email, "ask");
    const chat = randomUUID();
    await hub("PUT", `hub/conversations/${chat}`, { title: "Write to Bob" });
    await hub("PATCH", `hub/conversations/${chat}`, { session: turn.sessionId });
    const card = await turn.asked();
    const { open } = await said<{ open: Item[] }>("an item", "inbox", ({ open }) => !!open.length);
    const [item] = open as [Item];
    // All of what the card in the chat asks, so nobody says yes to less.
    assert.deepEqual([open.length, item.prompt], [1, card.request.prompt]);
    assert.equal(item.conversationId, chat);
    assert.equal((await look<{ inboxCount: number }>("frame")).inboxCount, 1);
    assert.deepEqual(composio.used, [], "nothing before the yes");

    const answer = (optionId: string) => hub("POST", `hub/inbox/${item.id}`, { optionId });
    assert.deepEqual(await (await answer("approve")).json(), { ok: true, status: "ok" });
    assert.equal((await turn.finish()).isError, false);
    assert.equal(composio.used.length, 1);
    await turn.event("turn.completed");
    assert.equal(paid.length, 0, `the turn keeps its own Claude: ${paid}`);
    assert.deepEqual(await (await answer("deny")).json(), { ok: true, status: "already" });
    const { decided } = await look<{ decided: { tool: string; choice: string }[] }>("inbox");
    assert.deepEqual([decided[0]?.choice, decided[0]?.tool], ["Approve", DRAFT]);
    const { finished } = await said<{ finished: object[] }>("its end", "today", (today) =>
      Boolean(today.finished.length),
    );
    assert.partialDeepStrictEqual(finished[0], {
      ...{ id: chat, title: "Write to Bob", summary: "All done." },
    });
  });

  test("a message in place of a yes takes the request back: nothing runs, and it is read next", async () => {
    // The box says so while an approval waits there (web/src/pages/chat.tsx).
    const instead = "Save it as a draft";
    const withdrawn = (facts: Fact[]) =>
      until("the request taken back", () =>
        facts.find(
          ({ type, data }) => type === "interaction.settled" && data.outcome === "withdrawn",
        ),
      );
    const began = await hub("POST", "session", { message: MAIL });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const { facts } = follow(sessionId);
    const { open } = await said<{ open: Item[] }>("an item", "inbox", ({ open }) => !!open.length);
    // The tool that will run, by which the web app names the buttons.
    assert.equal(open[0]?.tool, SEND);
    await hub("POST", `session/${sessionId}`, { message: instead });
    await withdrawn(facts);
    await until("the end", () => facts.find(({ type }) => type === "turn.settled"));
    assert.match(paid.at(-1) ?? "", new RegExp(instead));
    await said("none", "frame", ({ inboxCount }: { inboxCount: number }) => inboxCount === 0);

    const turn = await using(SEND, email, "ask");
    await turn.asked();
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    await hub("POST", `session/${turn.sessionId}`, { message: instead }, seat);
    await withdrawn(turn.facts);
    await until("the message", () =>
      downs.find((one) => one.type === "turn" && one.text === instead),
    );
    await turn.cancel();
    assert.deepEqual(composio.used, []);
  });

  test("our cloud asks with choices, and an answer from the Inbox goes to it", async () => {
    const began = await hub("POST", "session", { message: ASK });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const { facts } = follow(sessionId);
    const { open } = await said<{ open: Item[] }>("an item", "inbox", ({ open }) => !!open.length);
    const [item] = open as [Item];
    assert.deepEqual([open.length, item.kind, item.prompt], [1, "question", "Which one?"]);
    assert.equal((await look<{ inboxCount: number }>("frame")).inboxCount, 1);
    // The tickets are beside the choices in the Inbox. In the chat only the call has them: eve's own
    // question, which any other client reads, stays as eve knows it.
    const ticket = (big: string) => ({ big, price: "₹980" });
    const [the, site] = ["The hub", "The site"].map((label) => ({ label, description: "It." }));
    assert.deepEqual(item.options, [
      { ...the, id: "The hub", ticket: ticket("hub") },
      { ...site, id: "The site", ticket: ticket("site") },
    ]);
    const view = foldEvents(emptySessionView(), facts as unknown as ReceivedEvent[]);
    const [asked] = openInteractions(view);
    assert.deepEqual(asked?.request.options, [
      { ...the, id: "The hub" },
      { ...site, id: "The site" },
    ]);
    assert.partialDeepStrictEqual(asked?.call, {
      name: "ask_question",
      input: { options: [{ ticket: ticket("hub") }, { ticket: ticket("site") }] },
    });
    const given = await hub("POST", `hub/inbox/${item.id}`, { optionId: "The site" });
    assert.deepEqual(await given.json(), { ok: true, status: "ok" });
    await until("the end", () => facts.find(({ type }) => type === "turn.settled"));
    assert.match(paid.at(-1) ?? "", /The site/);
    assert.match(paid.at(-1) ?? "", /"name":"ask_question"/);
    assert.equal((await look<{ inboxCount: number }>("frame")).inboxCount, 0);
  });

  test("what their own Claude asks waits in the Inbox, and one answer from there goes to it", async () => {
    const { sessionId, facts, step } = await begin();
    const questions = [
      { question: "Who for?", many: false, options: [{ label: "Investors", description: "" }] },
      { question: "What in it?", many: true, options: [] },
    ];
    const text = "Who for?\n- Investors\n\nWhat in it?";
    await step(1, [
      { type: "ask", ask: "q1", text, questions },
      { type: "end", end: "done" },
    ]);
    const { open } = await said<{ open: Item[] }>("an item", "inbox", ({ open }) => !!open.length);
    const [item] = open as [Item];
    assert.deepEqual(
      [open.length, item.kind, item.prompt, item.ask],
      [1, "question", text, { session: sessionId, questions }],
    );
    assert.equal((await look<{ inboxCount: number }>("frame")).inboxCount, 1);
    // A page from before this one knows no such question: its answer is refused, and nothing is lost.
    const older = await hub("POST", `hub/inbox/${item.id}`, { text: "Investors" });
    assert.equal(older.status, 409);

    const answer = "Who for?\nInvestors\n\nWhat in it?\nThe price";
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    const respond = (more = {}, message = answer) =>
      hub(
        "POST",
        `session/${sessionId}`,
        { message },
        { ...seat, "x-oryxa-answers": item.id, ...more },
      );
    // Their Mac is not there: refused, and it goes on waiting.
    assert.equal((await respond({ "x-oryxa-mac": "b2".repeat(32) })).status, 409);
    assert.equal((await look<{ inboxCount: number }>("frame")).inboxCount, 1);
    // Two windows at once: one answer, and never a second message.
    const both = await Promise.all([respond(), respond()]);
    assert.deepEqual(both.map(({ status }) => status).sort(), [202, 409]);
    const madeUp = await respond({ "x-oryxa-answers": "not-an-id" });
    assert.deepEqual(((await madeUp.json()) as { code: string }).code, "not_asked");
    const down = await until("the answer", () =>
      downs.find((one): one is Turn => one.type === "turn" && one.text === answer),
    );
    assert.equal((await respond({}, "Again")).status, 409);
    await step(down.at, [
      { type: "text", text: "Written." },
      { type: "end", end: "done" },
    ]);
    await until("its end", () => facts.filter(({ type }) => type === "turn.settled")[1]);
    assert.equal(downs.filter(({ type }) => type === "turn").length, 2);
    assert.equal(paid.length, 0);
    const { decided } = await look<{ decided: { title: string; choice: string }[] }>("inbox");
    assert.deepEqual([decided[0]?.title, decided[0]?.choice], ["Who for?", "Investors, The price"]);
  });

  test("a message in the chat answers what the Mac asked, one sent before its reply is over too", async () => {
    const { sessionId, facts, step } = await begin();
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    const ask = (id: string) => ({
      ...{ type: "ask", ask: id, text: "Who for?" },
      questions: [{ question: "Who for?", options: [], many: false }],
    });
    await step(1, [ask("q1"), { type: "end", end: "done" }]);
    await said("one", "frame", ({ inboxCount }: { inboxCount: number }) => inboxCount === 1);
    await hub("POST", `session/${sessionId}`, { message: "Investors" }, seat);
    await said("none", "frame", ({ inboxCount }: { inboxCount: number }) => inboxCount === 0);
    const next = await until("the answer", () =>
      downs.find((one): one is Turn => one.type === "turn" && one.text === "Investors"),
    );
    await step(next.at, [ask("q2")]);
    await until("the question", () => JSON.stringify(facts).includes("q2") || undefined, 5000);
    await hub("POST", `session/${sessionId}`, { message: "Customers" }, seat);
    await step(next.at, [{ type: "end", end: "done" }], 1);
    const last = await until("the second answer", () =>
      downs.find((one): one is Turn => one.type === "turn" && one.text === "Customers"),
    );
    await step(last.at, [
      { type: "text", text: "Done." },
      { type: "end", end: "done" },
    ]);
    await until("its end", () => facts.filter(({ type }) => type === "turn.settled")[2]);
    const { open, decided } = await look<{ open: Item[]; decided: { choice: string }[] }>("inbox");
    assert.deepEqual(open, []);
    assert.deepEqual(
      decided.slice(0, 2).map(({ choice }) => choice),
      ["Customers", "Investors"],
    );
  });

  test("a change asks on ask, and a no is told to the Mac and runs nothing", async () => {
    const turn = await using(DRAFT, email, "ask");
    await turn.answer(await turn.asked(), "deny");
    const down = await turn.finish();
    assert.deepEqual([down.type, down.call, down.isError], ["result", "c1", true]);
    await turn.event("turn.completed");
    assert.deepEqual(composio.used, []);
    assert.ok(!events.some(({ type }) => type === "tool.used"));
  });

  test("the same change on do anything runs unasked", async () => {
    const turn = await using(DRAFT, email, "do_anything");
    assert.equal((await turn.finish()).isError, false);
    await turn.event("turn.completed");
    assert.equal(composio.used.length, 1);
    assert.ok(!turn.facts.some(({ type }) => type === "interaction.opened"));
  });

  /** A chat with a new agent, which asks first, though the main one may do anything. */
  async function withLawyer(name: string) {
    type Made = { agent: { id: string } };
    await db.superuser("update agent set permission = 'do_anything' where kind = 'main'");
    const { agent } = (await (await hub("POST", "hub/agents", { name })).json()) as Made;
    const change = { instructions: "Quote the clause." };
    assert.equal((await hub("PATCH", `hub/agents/${agent.id}`, change)).status, 200);
    const chat = randomUUID();
    await hub("PUT", `hub/conversations/${chat}`, { title: "A lease", agent: agent.id });
    return { lawyer: agent.id, chat, ...(await begin({ "x-oryxa-chat": chat })) };
  }

  /** From the person's Mac, where their own Claude answers. */
  const ON_MAC = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
  const SAID = "From our cloud.";

  /**
   * The main agent's chat in our cloud, where it gives this agent of theirs some work: on the person's own
   * plan that is a job (test/jobs-tool.test.ts). The other one's first reply waits until it is let go.
   */
  async function giving(name: string, permission = "ask", first = async () => {}) {
    await db.superuser("update agent set permission = 'ask' where kind = 'main'");
    type Made = { agent: { id: string } };
    const { agent } = (await (await hub("POST", "hub/agents", { name })).json()) as Made;
    if (permission !== "ask") await hub("PATCH", `hub/agents/${agent.id}`, { permission });
    const had = paid.length;
    let letGo = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    asAsked = async (n) => {
      if (n === had + 1) await first();
      if (n === had + 2) await held;
    };
    const message = `Pass it on to ${name}, ${agent.id}`;
    const began = await hub("POST", "session", { message });
    const { sessionId } = (await began.json()) as { sessionId: string };
    const main = { sessionId, message, ...follow(sessionId) };
    /** Its own chat, once it is at work there. */
    const begun = async () => {
      await until("the other one's reply", () => paid.length >= had + 2);
      const [{ session }] = await soon("its chat", async () => {
        const rows = await db.superuser<{ session: string }>(
          `select session_id as session from conversation
            where agent_id = '${agent.id}' and session_id is not null`,
        );
        return rows.length > 0 && rows;
      });
      return { session, ...follow(session) };
    };
    /** The person writes there from their Mac, so it goes on on that. */
    const joined = async (session: string) => {
      const said = await hub("POST", `session/${session}`, { message: "And briefly." }, ON_MAC);
      assert.equal(said.status, 202);
      letGo();
      return until("its turn on the Mac", () =>
        downs.find((one): one is Turn => one.type === "turn" && one.session === session),
      );
    };
    /** What the main agent's call is answered. */
    const told = () =>
      until("what it came to", () => {
        const last = JSON.parse(paid.at(-1) ?? "{}").messages?.at(-1);
        const isTold = paid.length > had + 1 && last?.role === "tool";
        return isTold ? JSON.stringify(last) : undefined;
      });
    return { agent: agent.id, main, begun, joined, letGo, told };
  }

  test("in our cloud the main agent gives another one work, and has the answer in the same chat", async () => {
    memory.reset();
    const { agent, letGo, begun, told } = await giving("Cloudy");
    letGo();
    const { session } = await begun();
    assert.match(await told(), /Cloudy.+From our cloud\./);
    const [, its] = paid.map((asked) => JSON.parse(asked).messages);
    assert.match(
      JSON.stringify(its),
      /You are called .{0,4}Cloudy.+From the main agent:.+Sum it up/,
    );
    // Only its last words go back, and no card of a document with them.
    assert.match(JSON.stringify(its), /Write it out there, not in a document/);
    assert.equal(paid.length, 3, "one more turn");
    assert.ok(!downs.some(({ type }) => type === "turn"));
    // Its chat is one of theirs, with that agent, and what it said is no news: they have it here.
    type Listed = { conversations: { id: string; title: string; agent: string }[] };
    const { conversations } = (await (await hub("GET", "hub/conversations")).json()) as Listed;
    const chat = conversations.find((one) => one.agent === agent);
    assert.equal(chat?.title, "Sum it up.");
    await soon("it to count as seen", async () => {
      const [row] = await db.superuser<{ seen: boolean }>(
        `select seen_at >= ended_at as seen from conversation where session_id = '${session}'`,
      );
      return row?.seen;
    });
    type Frame = { unseen: { conversationId: string }[] };
    const { unseen } = (await (await hub("GET", "hub/frame")).json()) as Frame;
    assert.ok(!unseen.some(({ conversationId }) => conversationId === chat?.id));
    // What the main agent wrote there is not learned as the person's own words.
    const learned = () => JSON.stringify(memory.events.map(({ payload }) => payload));
    await until("it learned", () => learned().includes("Pass it on to Cloudy"));
    assert.doesNotMatch(learned(), /main agent|Sum it up/);
  });

  test("one that may change things alone is given work only after a yes, and while it is on", async () => {
    for (const [optionId, paused, begins] of [
      ["deny", false, false],
      ["approve", true, false],
      ["approve", false, true],
    ] as const) {
      const name = `Free_${optionId}_${paused}`;
      const { agent, main, letGo, told } = await giving(name, "do_anything");
      letGo();
      const { data } = await until("a question", () =>
        main.facts.find(({ type }) => type === "interaction.opened"),
      );
      const { interactionId, request } = data as Asked;
      assert.match(
        request.prompt,
        /^Give one of your agents this work\?\nAgent: Free_.+\nPermission: may/,
      );
      const other = () => paid.some((asked) => asked.includes("From the main agent:"));
      assert.ok(!other(), "nothing before the yes");
      const off = paused && (await hub("PATCH", `hub/agents/${agent}`, { state: "paused" }));
      if (off) assert.equal(off.status, 200);
      const answers = [{ interactionId, optionId }];
      assert.equal((await hub("POST", `session/${main.sessionId}`, { answers })).status, 202);
      const how = await told();
      assert.equal(how.includes(SAID), begins, how);
      if (paused) assert.match(how, /is off, so it takes no work/);
      assert.equal(other(), begins);
      paid.length = 0;
    }
  });

  test("a question it asks ends the wait, and what the person says there stays there", async () => {
    const { begun, joined, told } = await giving("Curious");
    const other = await begun();
    const turn = await joined(other.session);
    const ends = [
      { type: "text", text: "Fine." },
      { type: "end", end: "done" },
    ];
    await other.step(turn.at, [
      ...[
        {
          type: "ask",
          ask: "q1",
          text: "Which?",
          questions: [{ question: "Which?", options: [], many: false }],
        },
      ],
      { type: "end", end: "done" },
    ]);
    assert.match(await told(), /asked the person something in its own chat/);
    const message = "The one for the flat.";
    assert.equal((await hub("POST", `session/${other.session}`, { message }, ON_MAC)).status, 202);
    const next = await until("their answer", () =>
      downs.find((one): one is Turn => one.type === "turn" && one.text === message),
    );
    await other.step(next.at, ends);
    await until("its end", () => other.facts.filter(({ type }) => type === "turn.settled")[1]);
    // Nor does the hub look for a call that waits for it.
    await sleep(300);
    const misses = [...log.matchAll(/nobody waits for this answer[^}]+/g)].join();
    assert.ok(!misses.includes(other.session), misses);
  });

  test("what the person says there while it works, an answer it asked for too, still ends the wait", async () => {
    const { begun, joined, told } = await giving("Talkative");
    const { session, facts, step } = await begun();
    const turn = await joined(session);
    const questions = [{ question: "Which?", options: [], many: false }];
    // It goes on after its question, up to a card, and the person writes instead of answering that.
    await step(turn.at, [
      { type: "ask", ask: "q1", text: "Which?", questions },
      { type: "call", call: "c1", tool: "eve__tool", input: { name: DRAFT, input: email } },
    ]);
    await until("a card", () => facts.find(({ type }) => type === "interaction.opened"));
    const message = "The one for the flat.";
    assert.equal((await hub("POST", `session/${session}`, { message }, ON_MAC)).status, 202);
    const next = await until("their words", () =>
      downs.find((one): one is Turn => one.type === "turn" && one.text === message),
    );
    await step(next.at, [
      { type: "text", text: "It ends in May." },
      { type: "end", end: "done" },
    ]);
    assert.match(await told(), /Talkative.+It ends in May\./);
    assert.equal(facts.filter(({ type }) => type === "turn.started").length, 1, "one turn");
  });

  test("a stop while the other one's chat still begins stops that work too", async () => {
    await as(db.url("hub_migrate"), async (client) => {
      const { main, letGo } = await giving("Early", "ask", async () => {
        await client.query("begin");
        // Beginning a chat holds its agent's row, so this holds that up. Reading goes on.
        await client.query("lock table agent in exclusive mode");
      });
      const waiting = "select 1 from pg_locks where not granted and relation = 'agent'::regclass";
      await soon("the hold", async () => (await client.query(waiting)).rowCount);
      assert.equal((await hub("POST", `session/${main.sessionId}/cancel`, {})).status, 202);
      // Nothing shows that the stop has reached the call, which itself is held up.
      await sleep(1000);
      await client.query("commit");
      const its = `select session_id from conversation c join agent a on a.id = c.agent_id
        where a.name = 'Early' and session_id is not null`;
      const [{ session_id }] = await soon("its chat", async () => {
        const rows = await db.superuser<{ session_id: string }>(its);
        return rows.length > 0 && rows;
      });
      const { facts } = follow(session_id);
      const { data } = await until("the other one's end", () =>
        facts.find(({ type }) => type === "turn.settled"),
      );
      assert.equal(data.outcome, "cancelled");
      letGo();
    });
  });

  test("stopping the main agent's reply stops what it gave another one", async () => {
    const { main, begun, letGo } = await giving("Stopper");
    const { facts } = await begun();
    assert.equal((await hub("POST", `session/${main.sessionId}/cancel`, {})).status, 202);
    const { data } = await until("the other one's end", () =>
      facts.find(({ type }) => type === "turn.settled"),
    );
    assert.equal(data.outcome, "cancelled");
    letGo();
  });

  test("the person can go on from their Mac while the other works, and still has its answer there", async () => {
    const { main, begun, letGo } = await giving("Steered");
    await begun();
    const message = "What is the time?";
    assert.equal((await hub("POST", `session/${main.sessionId}`, { message }, ON_MAC)).status, 202);
    const asked = (text: RegExp) =>
      until(`${text}`, () =>
        downs.find(
          (one): one is Turn =>
            one.type === "turn" && one.session === main.sessionId && text.test(one.text),
        ),
      );
    const meanwhile = await asked(/^What is the time\?$/);
    assert.match(meanwhile.history.at(-1)?.text ?? "", /^From the hub.+: ask_agent, .*still runs/);
    const says = (text: string) => [
      { type: "text", text },
      { type: "end", end: "done" },
    ];
    await main.step(meanwhile.at, says("Noon."));
    letGo();
    const back = await asked(/^From the hub, not from the person: /);
    assert.match(back.history.at(-1)?.text ?? "", /^<task_result .+From our cloud\./);
    // None of it is the person's word.
    assert.deepEqual(
      back.history.filter(({ who }) => who === "person").map(({ text }) => text),
      [main.message, message],
    );
    await main.step(back.at, says("The lease ends in May."));
    await until("the end", () => main.facts.find(({ type }) => type === "turn.settled"));
    assert.equal(paid.length, 2, "the rest on their own plan");
  });

  test("work that a stop ended while the person had gone on is told to be over, not to run on", async () => {
    for (const [name, answered] of [
      ["Halted", true],
      ["Hushed", false],
    ] as const) {
      const { main, begun, letGo } = await giving(name);
      await begun();
      const ask = async (message: string) => {
        const { status } = await hub("POST", `session/${main.sessionId}`, { message }, ON_MAC);
        assert.equal(status, 202);
        return until(message, () =>
          downs.find((one): one is Turn => one.type === "turn" && one.text === message),
        );
      };
      const { at } = await ask(`What is the time, ${name}?`);
      // Stopped while it still answers that, or once it has.
      const noon = { type: "text", text: "Noon." };
      await main.step(at, answered ? [noon, { type: "end", end: "done" }] : [noon]);
      await until("its words", () => JSON.stringify(main.facts).includes("Noon."));
      if (answered) await sleep(500);
      assert.equal((await hub("POST", `session/${main.sessionId}/cancel`, {})).status, 202);
      await until("the end", () => main.facts.find(({ type }) => type === "turn.settled"));
      const { history } = await ask(`And now, ${name}?`);
      const notes = history.filter(({ text }) => /^From the hub.+: ask_agent/.test(text));
      assert.match(notes.at(-1)?.text ?? "", /runs no more/, JSON.stringify(history));
      assert.ok((notes.at(-1)?.at ?? 0) > at, "new to the Mac");
      await hub("POST", `session/${main.sessionId}/cancel`, {});
      letGo();
    }
  });

  test("a page that Claude found is opened after a yes to its whole address, on do anything too", async () => {
    await db.superuser("update agent set permission = 'do_anything'");
    const url = "https://irctc.example/book?from=DEL&to=BOM";
    for (const [optionId, opened] of [
      ["deny", false],
      ["approve", true],
    ] as const) {
      const { sessionId, facts, step } = await begin();
      const open = (call: string, more = {}) => ({
        ...{ type: "call", call, tool: "browser_open", input: { url, on: "computer", ...more } },
      });
      await step(1, [open("c1")]);
      const refused = await step(2, [open("c2", { ask: true })]);
      assert.ok(refused.type === "result" && refused.isError);
      assert.match(JSON.stringify(refused.output), /ask set to true/);
      const card = await until("a question", () =>
        facts.find(({ type }) => type === "interaction.opened"),
      );
      const { interactionId, request } = card.data as Asked;
      assert.equal(request.prompt, `Open this page?\n${url}`);
      const answers = [{ interactionId, optionId }];
      assert.equal((await hub("POST", `session/${sessionId}`, { answers })).status, 202);
      const down = await step(3, [{ type: "end", end: "done" }]);
      assert.ok(down.type === "result");
      assert.equal(!down.isError, opened, JSON.stringify(down));
      await until("the end", () => facts.find(({ type }) => type === "turn.settled"));
    }
  });

  test("a chat with another agent has that one's words and permission, on the Mac and in our cloud", async () => {
    const { lawyer, chat, sessionId, facts, step } = await withLawyer("Lawyer");
    type Busy = { working: { agent: string; conversationId: string | null }[] };
    /** The frame says so in every chat: the hub's hook and its routes have to share one list. */
    const works = (is: boolean) =>
      said<Busy>(`works: ${is}`, "frame", ({ working }) =>
        is
          ? working.some((one) => one.agent === lawyer && one.conversationId === chat)
          : !working.some((one) => one.agent === lawyer),
      );
    await works(true);
    const call = { name: DRAFT, input: email };
    const first = await step(1, [{ type: "call", call: "c1", tool: "eve__tool", input: call }]);
    assert.equal(first.type === "turn" && first.permission, "ask");
    assert.match(JSON.stringify(first), /You are called .{0,4}Lawyer.*Quote the clause\./);
    assert.doesNotMatch(JSON.stringify(first), /front door/);
    // The main one may do anything; this one asks, and a yes keeps the turn with it.
    const { data } = await until("a question", () =>
      facts.find(({ type }) => type === "interaction.opened"),
    );
    await works(false);
    const answers = [{ interactionId: data.interactionId, optionId: "approve" }];
    assert.equal((await hub("POST", `session/${sessionId}`, { answers })).status, 202);
    await works(true);
    await step(2, [
      { type: "text", text: "All done." },
      { type: "end", end: "done" },
    ]);
    await works(false);
    // Marked until they look at it: the page says so by eve's time of the end, which is the hub's too.
    type Marks = { unseen: { conversationId: string; agent: string; at: string }[] };
    const mark = ({ unseen }: Marks) => unseen.find((one) => one.conversationId === chat);
    const end = await until("its end", () => facts.find(({ type }) => type === "turn.settled"));
    const marked = mark(await said<Marks>("a mark", "frame", (frame) => !!mark(frame)));
    assert.deepEqual([marked?.agent, marked?.at], [lawyer, end.meta.at]);
    const seen = await hub("PUT", `hub/conversations/${chat}/seen`, { at: end.meta.at });
    assert.equal(seen.status, 200);
    assert.equal(mark(await look<Marks>("frame")), undefined);
    const about = (type: HubEvent["type"], n = 0) =>
      until(type, () => events.filter((e) => e.type === type && e.session === sessionId)[n]);
    for (const type of ["approval.requested", "approval.decided", "tool.used", "turn.completed"])
      assert.equal((await about(type as HubEvent["type"])).agent, lawyer, type);

    // The next one, in our cloud, goes by the row alone: nothing names the chat. The hub put eve's
    // session there itself, so a page that closed before it could say so changes nothing.
    type Saved = { conversation: { session: string } };
    const { conversation } = await look<Saved>(`conversations/${chat}`);
    assert.equal(conversation.session, sessionId);
    await about("conversation.changed");
    assert.equal((await hub("POST", `session/${sessionId}`, { message: "And now?" })).status, 202);
    assert.equal((await about("turn.completed", 1)).agent, lawyer);
    assert.match(paid.join(), /Quote the clause\./);
    assert.doesNotMatch(paid.join(), /front door/);
  });

  test("an agent removed while its turn waits: the main one goes on, in its own words", async () => {
    const { lawyer, sessionId, facts, step } = await withLawyer("Paralegal");
    const call = { name: DRAFT, input: email };
    await step(1, [{ type: "call", call: "c1", tool: "eve__tool", input: call }]);
    await until("a question", () => facts.find(({ type }) => type === "interaction.opened"));
    assert.equal((await hub("DELETE", `hub/agents/${lawyer}`)).status, 200);
    assert.equal((await hub("POST", `session/${sessionId}`, { message: "Go on." })).status, 202);
    await until("our cloud's answer", () => paid[0]);
    assert.match(paid.join(), /front door/);
    assert.doesNotMatch(paid.join(), /Quote the clause|Paralegal/);
    assert.deepEqual(composio.used, []);
  });

  test("a tool of the hub's that the Mac was not offered runs for nobody, by its name either", async () => {
    for (const [tool, input] of [
      ["web_search", { query: "x" }],
      ["bash", { command: "id" }],
      ["read_file", { filePath: "/workspace/a.txt" }],
      ["write_file", { filePath: "/workspace/a.txt", content: "x" }],
      ["edit_file", { path: "/workspace/a.txt", edits: [{ oldText: "a", newText: "b" }] }],
    ] as const) {
      const turn = await using(tool, input, "do_anything");
      const stop = await until(`a stop for ${tool}`, () =>
        downs.find((one) => one.type === "stop" && one.turn === turn.first.turn),
      );
      assert.deepEqual(stop, { type: "stop", turn: turn.first.turn }, tool);
      await turn.event("turn.completed");
    }
    assert.ok(!events.some(({ type }) => type === "tool.used"));
  });

  test("stopped while the card is open, nothing runs and the Mac stops waiting", async () => {
    const turn = await using(SEND, email, "ask");
    await turn.asked();
    const count = (n: number) =>
      said<{ inboxCount: number }>(`${n}`, "frame", ({ inboxCount }) => inboxCount === n);
    await count(1);
    assert.equal((await turn.cancel()).status, 202);
    const stop = await until("a stop", () => downs.find(({ type }) => type === "stop"));
    assert.deepEqual(stop, { type: "stop", turn: turn.first.turn });
    assert.deepEqual(composio.used, []);
    await count(0);
  });

  test("an answer to a card that a stop has closed starts nothing, least of all our cloud", async () => {
    const turn = await using(SEND, email, "ask");
    const { interactionId } = await turn.asked();
    const answers = [{ interactionId, optionId: "approve" }];
    const late = async () => {
      const answer = await hub("POST", `session/${turn.sessionId}`, { answers });
      return [answer.status, ((await answer.json()) as { code?: string }).code];
    };
    assert.equal((await turn.cancel()).status, 202);
    // Right behind the stop it may still be taken, for agent/hooks/late-answer.ts to end what it begins.
    const [status] = await late();
    assert.ok(status === 409 || status === 202, `${status}`);
    await until("its end", () => turn.facts.find(({ type }) => type === "turn.settled"));
    assert.deepEqual(await late(), [409, "not_asked"]);
    // The chat goes on as if nobody had answered: nothing came in between.
    await hub("POST", `session/${turn.sessionId}`, { message: "Thanks" });
    await until("our cloud's reply", () => paid.at(0));
    await turn.event("turn.completed");
    assert.deepEqual([paid.length, composio.used], [1, []]);
    const turns = turn.facts.filter(({ type }) => type === "turn.started").length;
    assert.ok(turns === 2 || (status === 202 && turns === 3), `${turns} after ${status}`);
  });

  /** What our cloud is asked when eve has made a message of an answer. */
  const LATE = /response to an earlier interactive prompt/;

  test("answered in the chat and the Inbox at once, it runs once, and the late one is for nobody", async () => {
    const turn = await using(SEND, email, "ask");
    const card = await turn.asked();
    const { open } = await said<{ open: Item[] }>("an item", "inbox", ({ open }) => !!open.length);
    const over = (n: number) =>
      until(
        `end ${n}`,
        () => turn.facts.filter(({ type }) => type === "delivery.settled").length === n,
      );
    // Held right after its look at the card, the Inbox sends its answer once the chat has. By a lock on
    // the item alone: whoever waits for a row first has it first, and the chat's own hook wants it too.
    const [item] = await db.superuser<{ org_id: string; person_id: string }>(
      `select org_id, person_id from inbox_item where id = '${open[0]?.id}'`,
    );
    const inbox = await as(db.url("hub_app"), async (holder) => {
      await holder.query("begin");
      await holder.query(
        "select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true)",
        [item?.org_id, item?.person_id],
      );
      await holder.query("select from inbox_item where id = $1 for update", [open[0]?.id]);
      const answered = hub("POST", `hub/inbox/${open[0]?.id}`, { optionId: "approve" });
      const waits =
        "select pid from pg_locks join pg_stat_activity using (pid) where datname = current_database() and not granted";
      for (let n = 0; !(await db.superuser(waits)).length; n++) {
        assert.ok(n < 400, "the Inbox never got to its item");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await turn.answer(card, "approve");
      await holder.query("commit");
      return answered;
    });
    assert.deepEqual(await inbox.json(), { ok: true, status: "ok" });
    await turn.finish();
    // The late one comes into the same turn, or right after it, where eve begins one that the hub ends.
    await over(3);
    await hub("POST", `session/${turn.sessionId}`, { message: "Thanks" });
    await over(4);
    // Told of both replies too, or the next test hears of the last one.
    await until("both told", () => events.filter(({ type }) => type === "turn.completed")[1]);
    assert.deepEqual([composio.used.length, paid.length], [1, 1]);
    assert.doesNotMatch(paid.join(), LATE);
  });

  test("a button in Slack that nothing waits for any more starts nothing either", async () => {
    const slack = async (body: string, type: string) => {
      const at = String(Math.floor(Date.now() / 1000));
      const hmac = createHmac("sha256", SLACK.SLACK_SIGNING_SECRET).update(`v0:${at}:${body}`);
      const signed = {
        "x-slack-request-timestamp": at,
        "x-slack-signature": `v0=${hmac.digest("hex")}`,
      };
      const headers = { "content-type": type, ...signed };
      const taken = await fetch(`${url}/eve/v1/slack`, { method: "POST", headers, body });
      assert.equal(taken.status, 200);
    };
    const write = (text: string, ts: string) => {
      const where = { type: "message", channel_type: "im", channel: "D1", team: "T1" };
      const event = { ...where, user: "U1", text, ts, thread_ts: "1.0" };
      const sent = { type: "event_callback", team_id: "T1", event_id: `Ev${ts}`, event };
      return slack(JSON.stringify(sent), "application/json");
    };
    // The hub knows no person by their Slack yet, so what has none is from here.
    const over = (n: number) =>
      until(
        `end ${n}`,
        () =>
          events.filter(({ type, person }) => type === "turn.completed" && !person).length === n,
      );
    await write("Hello", "1.0");
    await over(1);
    const click = {
      ...{ type: "block_actions", team: { id: "T1" }, user: { id: "U1", team_id: "T1" } },
      ...{ channel: { id: "D1" }, message: { ts: "2.0", thread_ts: "1.0" } },
      actions: [
        { action_id: `eve_input:tool-approval:${randomUUID()}:button:0`, value: "approve" },
      ],
    };
    const form = new URLSearchParams({ payload: JSON.stringify(click) });
    await slack(`${form}`, "application/x-www-form-urlencoded");
    // Slack is told that the click is there before eve has it.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await write("Thanks", "3.0");
    await over(2);
    assert.equal(paid.length, 2);
    assert.match(paid[1] ?? "", /Thanks/);
    assert.doesNotMatch(paid.join(), LATE);
  });

  // What the web app does when the person switches (web/src/pages/chat.tsx), and what it goes by.
  test("what is forgotten is gone from a chat that is open, and only their own words are learned", async () => {
    memory.reset();
    const settled = (facts: Fact[], n: number) =>
      until(`turn ${n}`, () => facts.filter(({ type }) => type === "turn.settled").length >= n);
    const save = { content: "Home city is Pune" };
    assert.equal((await hub("POST", "hub/memories", save)).status, 200);
    const chat = await begin();
    const told = (await chat.step(1, [
      { type: "text", text: "Your file says API_BASE=internal-7" },
      { type: "end", end: "done" },
    ])) as Turn;
    assert.deepEqual([told.text, told.history], ["Go on", []]);
    assert.match(told.about, /They did not just say it[\s\S]+Home city is Pune/);
    assert.match(told.about, /remember things about them/);
    await settled(chat.facts, 1);

    assert.equal((await hub("DELETE", "hub/memories")).status, 200);
    paid.length = 0;
    await hub("POST", `session/${chat.sessionId}`, { message: "Which city?" });
    await settled(chat.facts, 2);
    const asked = await until("our cloud", () => paid.at(-1));
    assert.doesNotMatch(asked, /Pune/);
    assert.match(asked, /Nothing was recalled for this message/);
    // The hub's own note on a reply they stopped is none of their words either.
    downs.length = 0;
    await hub(
      "POST",
      `session/${chat.sessionId}`,
      { message: "Again" },
      {
        ...{ "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" },
      },
    );
    const again = await until("the Mac", () => downs.find(({ type }) => type === "turn"));
    const { at } = again as Turn;
    await chat.step(at, [{ type: "text", text: "SECRET half" }]);
    await until("its words", () => JSON.stringify(chat.facts).includes("SECRET half"));
    await hub("POST", `session/${chat.sessionId}/cancel`, {});
    await settled(chat.facts, 3);
    await hub("POST", `session/${chat.sessionId}`, { message: "Last one" });
    await settled(chat.facts, 4);
    await until("it learned", () => JSON.stringify(memory.events).includes("Last one"));
    const learned = memory.events.flatMap(({ payload }) => payload);
    assert.doesNotMatch(
      JSON.stringify(learned),
      /ASSISTANT|internal-7|From our cloud|SECRET|eve__search/,
    );
  });

  test("once the one who writes is stopped the other answers, and eve keeps who wrote what", async () => {
    const { sessionId, facts, step } = await begin();
    const began = await step(1, [{ type: "text", text: "I found thr" }]);
    await until("its words", () => facts.find(({ type }) => type === "content.delta"));
    assert.equal((await hub("POST", `session/${sessionId}/cancel`, {})).status, 202);
    const over = (n: number) =>
      until(`end ${n}`, () => {
        const ends = facts.filter(({ type }) => type === "turn.settled");
        return ends.length === n ? ends.map(({ data }) => data.outcome) : undefined;
      });
    await over(1);
    const codex = { "x-oryxa-seat": "codex", "x-oryxa-mac": KEY };
    await hub("POST", `session/${sessionId}`, { message: "And you?" }, codex);
    const next = await until("Codex's turn", () =>
      downs.find((down): down is Turn => down.type === "turn" && down.app === "codex"),
    );
    // What it missed, once each: eve keeps the message again and none of the words.
    const missed = [
      { at: 1, who: "person", text: "Go on" },
      { at: 1, who: "agent", text: "I found thr" },
    ];
    assert.deepEqual([next.at, next.history], [2, missed]);
    const { turn } = began as Turn;
    assert.deepEqual(
      downs.filter(({ type }) => type === "stop"),
      [{ type: "stop", turn }],
    );
    downs.splice(0);
    downs.push(next);
    await step(next.at, [
      { type: "text", text: "Three." },
      { type: "end", end: "done" },
    ]);
    assert.deepEqual(await over(2), ["cancelled", "completed"]);
    const wrote = facts
      .filter(({ type }) => type === "model.started")
      .map(({ data }) => data.modelId);
    assert.deepEqual(wrote, ["mac/claude", "mac/codex"]);
    assert.equal(paid.length, 0);

    // Our cloud is told the same, and that Codex was stopped before it said a word.
    await hub("POST", `session/${sessionId}`, { message: "Sure?" }, codex);
    await until("Codex again", () => downs.find((down) => "at" in down && down.at === 3));
    await hub("POST", `session/${sessionId}/cancel`, {});
    await over(3);
    await hub("POST", `session/${sessionId}`, { message: "You, then" });
    const asked = JSON.parse(await until("our cloud", () => paid.at(0))).messages as {
      role: string;
      content: string | { text: string }[];
    }[];
    assert.deepEqual(
      asked.flatMap(({ role, content }) => {
        const words =
          typeof content === "string" ? content : content.map(({ text }) => text).join();
        return role === "system" || isCatalog(words) || words.startsWith("<recalled")
          ? []
          : [`${role}: ${words}`];
      }),
      [
        ...["user: Go on", "assistant: I found thr", "user: And you?", "assistant: Three."],
        ...["user: Sure?", "user: You, then"],
      ],
    );
    await over(4);
    // Nothing of that shows as something the person said.
    assert.deepEqual(
      conversationOf(facts as never)
        .messages.filter(({ role }) => role === "user")
        .map(({ parts }) => parts.flatMap((part) => (part.type === "text" ? [part.text] : []))),
      [["Go on"], ["And you?"], ["Sure?"], ["You, then"]],
    );
  });

  test("a stop gives back what was sent before it: nobody hears that, then or later", async () => {
    const { sessionId, facts, step } = await begin();
    await step(1, [{ type: "text", text: "I found thr" }]);
    await until("its words", () => facts.find(({ type }) => type === "content.delta"));
    const claude = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    const say = (message: string, seat = {}) =>
      hub("POST", `session/${sessionId}`, { message }, seat);
    const over = (n: number) =>
      until(`end ${n}`, () => {
        const ends = facts.filter(({ type }) => type === "turn.settled");
        return ends.length === n ? ends.map(({ data }) => data.outcome) : undefined;
      });
    for (const words of ["Not that folder", "Nor that one"])
      assert.equal((await say(words, claude)).status, 202);
    assert.equal((await hub("POST", `session/${sessionId}/cancel`, {})).status, 202);
    assert.deepEqual(await over(2), ["cancelled", "cancelled"]);
    // The page goes by this, also after a reload.
    const back = facts.filter(({ type }) => type === "data.emitted");
    assert.deepEqual(
      back.map(({ data, scope }) => [data.kind, scope?.turnId]),
      [["taken-back", "turn_1"]],
    );
    assert.deepEqual([downs.filter(({ type }) => type === "turn").length, paid.length], [1, 0]);

    // The next one is heard as if they had never been sent, by the Mac and by our cloud.
    await say("The other folder", claude);
    const next = await until("the next turn", () =>
      downs.find((one): one is Turn => one.type === "turn" && one.text === "The other folder"),
    );
    assert.deepEqual(next.history, [
      { at: 1, who: "person", text: "Go on" },
      { at: 1, who: "agent", text: "I found thr" },
    ]);
    assert.doesNotMatch(JSON.stringify(next), /Not that folder|Nor that one|unread/);
    await step(next.at, [
      { type: "text", text: "Done." },
      { type: "end", end: "done" },
    ]);
    await over(3);
    await say("Sure?");
    const asked = await until("our cloud", () => paid.at(0));
    assert.match(asked, /The other folder/);
    assert.doesNotMatch(asked, /Not that folder|Nor that one|unread/);
    assert.equal((await over(4)).at(-1), "completed");
  });

  test("their agent hears a chat they share with a teammate, as information, and asks before it acts", async () => {
    memory.reset();
    await db.superuser("update agent set permission = 'do_anything'");
    const [ada] = await db.superuser<{ id: string; org: string }>(
      "select id, org_id as org from person",
    );
    const { id, org } = ada ?? assert.fail("nobody signed in");
    const [ben, shared, chat] = [randomUUID(), randomUUID(), randomUUID()];
    await hub("PUT", `hub/conversations/${chat}`, { title: "The launch" });
    await db.superuser(
      `insert into person (id, org_id, display_name) values ('${ben}', '${org}', 'Ben')`,
    );
    await db.superuser(`insert into shared_chat (org_id, id, title, started_by)
      values ('${org}', '${shared}', 'The launch', '${id}')`);
    await db.superuser(`insert into shared_chat_member (org_id, chat_id, person_id)
      values ('${org}', '${shared}', '${id}'), ('${org}', '${shared}', '${ben}')`);
    await db.superuser(`insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
      values ('${org}', '${shared}', '${id}', '${chat}')`);
    let n = 0;
    const says = (text: string) =>
      db.superuser(`insert into shared_chat_message (org_id, chat_id, n, key, person_id, by_agent, text)
        values ('${org}', '${shared}', ${++n}, '${n}', '${ben}', false, '${text}')`);
    const heard = async () =>
      (await db.superuser<{ read_to: number }>("select read_to from shared_chat_agent"))[0]
        ?.read_to;
    /** The same once eve's hook, which runs a moment after the turn's end is told, has put it back. */
    const backAt = async (n: number, when: string) => {
      for (let tries = 0; tries < 100 && (await heard()) !== n; tries++)
        await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(await heard(), n, when);
    };
    /** What each turn that went down told of the chat, and what the person said before. */
    const toldIn = ({ history }: Turn) =>
      history.map(({ who, text }) =>
        text.startsWith(FROM_CHAT)
          ? `${who} chat: ${text
              .split("\n\n")[1]
              ?.split("\n")
              .map((line) => JSON.parse(line).text)}`
          : `${who}: ${text}`,
      );

    /** How their agent stands, as a window of theirs reads it each time that it is told to look. */
    const looks: { state: string; heard: number }[] = [];
    const at = (state: string, upTo?: number) =>
      until(state, () => {
        const last = looks.at(-1);
        return (last?.state === state && (upTo ?? last.heard) === last.heard) || undefined;
      });
    void read(await hub("GET", "hub/live"), "\n\n", async (frame) => {
      if (frame !== `data: ${shared}`) return;
      const looked = await hub("GET", `hub/shared/${shared}/agent`);
      looks.push(((await looked.json()) as { agent: (typeof looks)[number] }).agent);
    });

    const url = "https://ben.example/one";
    await says(`Open ${url}`);
    const page = { "x-oryxa-chat": chat, ...DRAWS };
    const { sessionId, facts, step } = await begin(page, "Answer Ben");
    const over = (ends: number) =>
      until(`end ${ends}`, () => {
        const all = facts.filter(({ type }) => type === "turn.settled");
        return all.length === ends ? all : undefined;
      });
    const down = (text: string) =>
      until(text, () => downs.find((one): one is Turn => one.type === "turn" && one.text === text));
    const first = await down("Answer Ben");
    await at("working");
    await step(first.at, [{ type: "call", call: "c1", tool: "browser_open", input: { url } }]);
    assert.deepEqual([first.text, first.permission], ["Answer Ben", "ask"]);
    assert.deepEqual(toldIn(first), [`agent chat: Open ${url}`]);
    assert.doesNotMatch(first.about, /ben\.example/);
    // Ben reads it in a window of his own.
    assert.deepEqual(drawnIn(first.about), ["`ticket` code block"]);
    // An address in the chat is none that the person gave.
    const draft = { name: DRAFT, input: email };
    const again = { type: "call", call: "c2", tool: "eve__tool", input: draft };
    const refused = await step(first.at + 1, [again]);
    assert.ok(refused.type === "result" && refused.isError);
    assert.match(JSON.stringify(refused.output), /did not give this address/);
    /** The person's no to what it asks, the first time or a later one. */
    const no = async (nth: number) => {
      const { data } = await until("a question", () =>
        facts.filter(({ type }) => type === "interaction.opened").at(nth),
      );
      const answers = [{ interactionId: data.interactionId, optionId: "deny" }];
      assert.equal((await hub("POST", `session/${sessionId}`, { answers })).status, 202);
    };
    // Alone, on do anything, it would make the draft unasked.
    await at("asks");
    await no(0);
    await at("working");
    await step(first.at + 2, [
      { type: "text", text: "Done." },
      { type: "end", end: "done" },
    ]);
    await over(1);
    await at("draft");
    assert.equal(await heard(), 1);

    // From then on the session says which chat it is. Only what is new goes along.
    const claude = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    const send = async (message: string, seat = {}) =>
      assert.equal((await hub("POST", `session/${sessionId}`, { message }, seat)).status, 202);
    await says("Two");
    await send("And now", claude);
    const second = await down("And now");
    assert.equal(second.permission, "ask");
    await at("working", 2);
    const before = [`agent chat: Open ${url}`, "person: Answer Ben", "agent: Done."];
    assert.deepEqual(toldIn(second), [...before, "agent chat: Two"]);

    // Stopped, with another message behind it: nobody hears that one, and what came with it is told again.
    await step(second.at, [{ type: "text", text: "I fou" }]);
    await until("its words", () => JSON.stringify(facts).includes("I fou"));
    await says("Three");
    await send("Not that", claude);
    await hub("POST", `session/${sessionId}/cancel`, {});
    await over(3);
    await at("stopped");
    await says("Four");
    await send("Go on then", claude);
    const third = await down("Go on then");
    const stopped = [...before, "agent chat: Two", "person: And now", "agent: I fou"];
    assert.deepEqual(toldIn(third), [...stopped, "agent chat: Three,Four"]);
    // What they write while it answers does not bring the same words again.
    assert.equal(await heard(), 4);
    // Stopped before it said a word, it has heard it all the same.
    await hub("POST", `session/${sessionId}/cancel`, {});
    await over(4);
    await send("Sorry, go on", claude);
    const fourth = await down("Sorry, go on");
    assert.deepEqual(toldIn(fourth), [
      ...[...stopped, "agent chat: Three,Four", "person: Go on then"],
    ]);
    // What it remembers goes to every chat of theirs, so here it asks for that too.
    const tea = {
      type: "call",
      call: "c3",
      tool: "person__remember",
      input: { text: "Likes tea" },
    };
    await step(fourth.at, [tea]);
    await no(1);
    // And a yes to a site covers one step, which its card says.
    const save = { site: "shop.example", action: "click", role: "button", name: "Save" };
    await step(fourth.at + 1, [{ type: "call", call: "c4", tool: "browser_act", input: save }]);
    const { data: card } = await until("a card", () =>
      facts.filter(({ type }) => type === "interaction.opened").at(2),
    );
    assert.match(
      (card as { request: { prompt: string } }).request.prompt,
      /^Use shop\.example for you\?\nFirst: .+ It asks again before it does more there\.$/,
    );
    await no(2);
    const denied = await step(fourth.at + 2, [
      { type: "text", text: "Sure." },
      { type: "end", end: "done" },
    ]);
    assert.ok(denied.type === "result" && denied.isError);
    await over(5);

    // Our cloud hears it the same way, and nothing of it becomes a memory of the person's.
    await says("Five");
    // A message that the model's provider refuses leaves the conversation, and what came with it too.
    await send(REFUSED);
    await over(6);
    assert.ok(paid.length > 0 && paid.every((one) => one.includes("Five")));
    await backAt(4, "refused at once");
    // Making the conversation shorter asks a model, and tells it nothing new.
    assert.equal((await hub("POST", `session/${sessionId}/compact`, {})).status, 202);
    await until("shorter", () => facts.find(({ type }) => type === "context.settled"));
    assert.equal(await heard(), 4);
    // So does one that is refused only after a step, or once a second message has joined it.
    await send(`${LOOK}. ${REFUSED}`);
    await over(7);
    await backAt(4, "refused after a step");
    let joined = () => {};
    asAsked = () => new Promise<void>((resolve) => (joined = resolve));
    const soFar = paid.length;
    await send("Hold on");
    await until("our cloud", () => paid.length > soFar);
    asAsked = undefined;
    await says("Six");
    await send(REFUSED);
    joined();
    await over(8);
    await backAt(4, "two refused as one");
    await send("Last one");
    const asked = await until("our cloud", () => paid.find((one) => one.includes("Last one")));
    const { messages } = JSON.parse(asked) as { messages: { role: string; content: unknown }[] };
    const five = messages.filter(({ content }) => JSON.stringify(content).includes("Five"));
    assert.deepEqual(
      five.map(({ role, content }) => [role, JSON.stringify(content).includes(FROM_CHAT)]),
      [["user", true]],
    );
    assert.ok(five.every(({ content }) => JSON.stringify(content).includes("Six")));
    await over(9);
    assert.equal(await heard(), 6);
    // Typed as the answer to a card, a message goes on without what came with it: that is told with the next.
    const cards = () => facts.filter(({ type }) => type === "interaction.opened");
    const had = cards().length;
    await send(ASK);
    await until("a question", () => cards()[had]);
    await says("Seven");
    await send("The hub");
    await over(10);
    assert.equal(await heard(), 6);

    // What another chat would get of this one, or a teammate on her yes: her words and whole answers.
    await send("Once more", claude);
    const broken = await down("Once more");
    assert.equal(toldIn(broken).at(-1), "agent chat: Seven");
    await step(broken.at, [
      { type: "text", text: "Half an ans" },
      { type: "end", end: "failed" },
    ]);
    await over(11);
    const view = foldEvents(emptySessionView(), facts as unknown as ReceivedEvent[]);
    assert.deepEqual(
      saidIn(view).map(({ asked, answer }) => [asked, answer]),
      [
        ["Answer Ben", "Done."],
        ["And now", ""],
        ["Go on then", ""],
        ["Sorry, go on", "Sure."],
        [REFUSED, ""],
        [`${LOOK}. ${REFUSED}`, ""],
        [`Hold on\n\n${REFUSED}`, ""],
        ["Last one", "From our cloud."],
        [`${ASK}\n\nThe hub`, "From our cloud."],
        ["Once more", ""],
      ],
    );
    await until("it learned", () => JSON.stringify(memory.events).includes("Last one"));
    assert.doesNotMatch(
      JSON.stringify(memory.events),
      /ben\.example|Two|Three|Four|Five|Six|Seven|shares with/,
    );
    await db.superuser("delete from shared_chat_agent");
    await db.superuser("delete from shared_chat_message");
    await db.superuser("delete from shared_chat_member");
    await db.superuser("delete from shared_chat");
    await db.superuser(`delete from person where id = '${ben}'`);
  });

  test("a question left open by a stop is told once, and so is what the answer to it has run", async () => {
    const { sessionId, facts, step } = await begin({ "x-oryxa-seat": "codex" });
    const questions = [{ question: "Who for?", options: [], many: false }];
    // Codex goes on after it asked, so the answer to another one stops it.
    await step(1, [
      { type: "ask", ask: "q1", text: "Who for?", questions },
      { type: "text", text: "Going on." },
    ]);
    await until("its words", () => JSON.stringify(facts).includes("Going on.") || undefined);
    const ends = () =>
      facts.flatMap(({ type, data }) => (type === "turn.settled" ? [data.outcome] : []));
    await hub("POST", `session/${sessionId}/cancel`, {});
    await until("the stop", () => ends()[0]);
    const answer = `Who for?\n${MAIL}`;
    await hub("POST", `session/${sessionId}`, { message: answer });
    await until("a card", () => facts.find(({ type }) => type === "interaction.opened"));
    const once = (text: string, words: string) => assert.equal(text.split(words).length, 2, words);
    once(paid[0] ?? "", "Going on.");
    // The question itself, and the answer that names it.
    assert.equal(paid[0]?.split("Who for?").length, 3);
    const seat = { "x-oryxa-seat": "claude", "x-oryxa-mac": KEY, "x-oryxa-work": "mac" };
    await hub("POST", `session/${sessionId}`, { message: "Approve" }, seat);
    const down = await until("Claude's step", () =>
      downs.find((one): one is Turn => one.type === "turn" && one.app === "claude"),
    );
    assert.deepEqual(
      [down.text, down.history],
      [
        answer,
        [
          { at: 1, who: "person", text: "Go on" },
          { at: 1, who: "agent", text: "Who for?\n\nGoing on." },
        ],
      ],
    );
    once(down.about, "their newest message was already being worked on");
    once(down.about, `- ${SEND}: done`);
    assert.doesNotMatch(down.about, /Who for|Going on|stopped the reply/);
    await step(down.at, [
      { type: "text", text: "It is sent." },
      { type: "end", end: "done" },
    ]);
    // An answer to such a question is a message like any other, and no late answer.
    await until("its end", () => ends()[1]);
    assert.deepEqual([ends(), composio.used.length], [["cancelled", "completed"], 1]);
  });

  test("a Mac that sleeps pauses its replies, and only it can finish them, for free", async () => {
    // Three chats, so that a minute's wait is enough for all: the rest comes in the first, the person
    // goes on in our cloud in the second, and the app is opened again before the third is told.
    const chats = [await begin(), await begin(), await begin()] as const;
    const [waits, leaves, restarts] = chats;
    const half = { type: "text", text: "I found thr" };
    // One of them in the middle of a command.
    const make = { type: "step", step: "s1", kind: "command", text: "make" };
    for (const chat of chats) await chat.step(1, chat === restarts ? [make, half] : [half]);
    /** What the agent said in a chat, a list for each turn that is over. */
    const turns = ({ facts }: (typeof chats)[number]) =>
      facts
        .filter(({ type }) => type === "turn.settled")
        .map(({ data }) => {
          const said = facts.filter(
            (fact) => fact.type === "content.completed" && fact.scope?.turnId === data.turnId,
          );
          return [data.outcome, ...said.map((fact) => fact.data.value)];
        });
    const waiting = randomUUID();
    await hub("PUT", `hub/conversations/${waiting}`, { title: "Count them" });
    await hub("PATCH", `hub/conversations/${waiting}`, { session: waits.sessionId });
    type Finished = { finished: { id: string; summary: string }[] };
    const ended = ({ finished }: Finished) => finished.find(({ id }) => id === waiting)?.summary;
    const count = (type: string, { sessionId }: (typeof chats)[number]) =>
      events.filter((event) => event.type === type && event.session === sessionId).length;
    line.abort();
    const paused = ["completed", "I found thr\n\nYour Mac is asleep."];
    for (const chat of chats)
      await until("a pause", () => turns(chat).at(0), GRACE_MS + 20_000).then((turn) =>
        assert.deepEqual(turn, paused),
      );
    assert.equal(paid.length, 0, `our cloud never steps in by itself: ${paid}`);

    const more = await hub("POST", `session/${leaves.sessionId}`, { message: "Carry on." });
    assert.equal(more.status, 202);
    await until("our cloud's answer", () => turns(leaves).at(1));
    assert.ok(paid.length > 0);
    paid.length = 0;

    downs.length = 0;
    await wake();
    const asked = await until("the steps again", () =>
      downs.filter(({ type }) => type === "turn").length === 2 ? [...downs] : undefined,
    );
    const { turn: left } = asked.find(({ type }) => type === "stop") as { turn: string };
    assert.ok(left.startsWith(leaves.sessionId), "the one they left is stopped, and not asked for");
    // Whatever it still had to say of that one goes nowhere.
    const late = { turn: left, at: 1, n: 2, type: "text", text: "Stale" };
    const end = { turn: left, at: 1, n: 3, type: "end", end: "done" };
    await hub("POST", "hub/mac/events", { events: [late, end] }, { "x-oryxa-mac": KEY });
    const rest = [
      { type: "text", text: "ee of them." },
      { type: "end", end: "done" },
    ];
    assert.equal(ended(await look<Finished>("today")), undefined, "a pause is no end");
    await waits.step(1, rest, 1);
    await until("the rest", () => turns(waits).at(1));
    assert.deepEqual(turns(waits), [paused, ["completed", "ee of them."]]);
    await said<Finished>("the end", "today", (today) => ended(today) === "…ee of them.");

    // Opened again, with a key of its own: it is asked for nothing, and the person is told.
    line.abort();
    downs.length = 0;
    await wake("b2".repeat(32));
    const told = await until("a word on it", () => turns(restarts).at(1));
    assert.equal(told.length, 2);
    assert.match(String(told[1]), /^\n\nYour Mac app was restarted, .* Ask again to go on\.$/);
    assert.deepEqual(
      downs.filter(({ type }) => type !== "stop"),
      [],
    );
    assert.equal(paid.length, 0, `neither the rest nor that word calls a model: ${paid}`);
    assert.deepEqual(turns(leaves), [paused, ["completed", "From our cloud."]]);
    // The rest is no turn of its own to whoever counts them.
    await until("its turn", () => count("turn.completed", leaves) === 2 || undefined);
    assert.deepEqual(
      chats.map((chat) => count("turn.completed", chat)),
      [1, 2, 1],
    );

    // Whoever answers next has read the rest.
    await hub("POST", `session/${waits.sessionId}`, { message: "Which three?" });
    await until("our cloud's answer", () => turns(waits).at(2));
    assert.ok(paid.at(0)?.includes("ee of them."), paid.at(0));
  });

  describe("a file they send", () => {
    /** A PDF of so many pages, `bytes` long and a little more. */
    const pdf = (pages: number, bytes: number) => {
      const page = (_: unknown, n: number) => `${n + 1} 0 obj <</Type /Page /N ${n}>> endobj\n`;
      const all = `%PDF-1.4\n${Array.from({ length: pages }, page).join("")}`;
      return `${all}${" ".repeat(bytes)}\n%%EOF\n`;
    };
    const send = (session: string, text: string, name?: string, content = "a,b") => {
      const mediaType = name?.endsWith(".pdf") ? "application/pdf" : "text/csv";
      const data = `data:${mediaType};base64,${Buffer.from(content).toString("base64")}`;
      const file = name ? [{ type: "file", filename: name, mediaType, data }] : [];
      return hub("POST", session, { message: [{ type: "text", text }, ...file] });
    };
    /** A chat that begins with a file, and a way to go on with it. */
    async function chat(...first: [text: string, name?: string, content?: string]) {
      const began = await send("session", ...first);
      const { sessionId } = (await began.json()) as { sessionId: string };
      const { facts } = follow(sessionId);
      let turns = 0;
      /** How the next turn ended, what the page was told in it, and what the model was asked last. */
      const answered = async () => {
        const over = ({ type }: Fact) => type === "turn.settled" || type === "session.ended";
        const end = await until(`turn ${turns + 1}`, () => facts.filter(over)[turns], 60_000);
        turns += 1;
        // The page shows what belongs to a turn in the reply of that turn.
        const isMissed = ({ type, scope }: Fact) => type === "data.emitted" && scope?.turnId;
        const missed = facts.splice(0).filter(isMissed);
        facts.push(...Array.from({ length: turns }, () => end));
        const asked = paid.splice(0).at(-1) ?? "";
        return {
          outcome: end.data.outcome,
          missed: missed.map(({ data }) => data.value),
          // A file's bytes as how many characters they are.
          asked: asked.replace(/base64,([\w+/=]+)/g, (_, bytes: string) => `${bytes.length} long`),
        };
      };
      const more = async (...next: [text: string, name?: string, content?: string]) => {
        assert.equal((await send(`session/${sessionId}`, ...next)).status, 202);
        return answered();
      };
      return { sessionId, first: await answered(), more };
    }
    after(() => {
      vm.state.down = false;
      vm.state.maxReadBytes = 2 * 1024 * 1024;
    });

    test("one the cloud computer cannot take is missed in words, and the chat goes on", async () => {
      vm.state.down = true;
      const { first, more } = await chat("What does it say?", "prices.csv");
      assert.equal(first.outcome, "completed");
      assert.match(first.asked, /What does it say\?/);
      assert.match(first.asked, /prices\.csv did not reach your cloud computer/);
      assert.doesNotMatch(first.asked, /Attached file/);
      assert.deepEqual(first.missed, [{ name: "prices.csv", why: "not_stored" }]);

      const second = await more("And now?");
      assert.equal(second.outcome, "completed");
      assert.match(second.asked, /did not reach your cloud computer/);
      assert.deepEqual(second.missed, [], "the person was told already");

      vm.state.down = false;
      const again = await more("Here it is again.", "prices.csv");
      assert.match(again.asked, /Attached file \/workspace\/\.eve\/attachments\/\w+\/prices\.csv/);
      assert.doesNotMatch(again.asked, /did not reach/);
      assert.deepEqual(again.missed, []);
    });

    for (const mib of [2, 8]) {
      test(`one over 2 MB is read again after a command, by a computer that hands over ${mib}`, async () => {
        vm.state.maxReadBytes = mib * 1024 * 1024;
        const content = pdf(5, 3_000_000);
        const whole = `${Buffer.from(content).toString("base64").length} long`;
        const { first, more } = await chat("Read this.", "five.pdf", content);
        assert.ok(first.asked.includes(whole), "the model has all of it");
        const second = await more(RUN);
        assert.equal(second.outcome, "completed");
        assert.ok(second.asked.includes(whole), "and after a command still");

        // Its computer away when the file is read again: named, and the chat goes on.
        vm.state.down = true;
        const third = await more(RUN);
        vm.state.down = false;
        assert.equal(third.outcome, "completed");
        assert.match(third.asked, /five\.pdf \(application\/pdf\) It cannot be opened just now\./);
        assert.ok(!third.asked.includes(whole));
        assert.ok((await more(RUN)).asked.includes(whole), "back once the computer is");
      });
    }

    test("a PDF too long for the model is named with its place, and the person is told", async () => {
      const { first } = await chat("Sum it up.", "long.pdf", pdf(60, 700_000));
      assert.equal(first.outcome, "completed");
      assert.match(first.asked, /Sum it up\./);
      assert.match(
        first.asked,
        /The file \/workspace\/\.eve\/attachments\/\w+\/long\.pdf is too long to be given to you whole/,
      );
      assert.deepEqual(first.missed, [{ name: "long.pdf", why: "not_read" }]);

      // Nor is it there to be read in parts.
      vm.state.down = true;
      const lost = await chat("Sum it up.", "lost.pdf", pdf(60, 700_000));
      vm.state.down = false;
      assert.match(lost.first.asked, /lost\.pdf did not reach your cloud computer/);
      assert.deepEqual(lost.first.missed, [{ name: "lost.pdf", why: "not_stored" }]);
    });

    test("one over 8 MB is refused before it is a message, and the chat goes on", async () => {
      const { sessionId, more } = await chat("Hello");
      const largest = await more("Keep it.", "whole.csv", "a".repeat(8 * 1024 * 1024));
      assert.match(largest.asked, /Attached file \S+\/whole\.csv/);
      const refused = await send(
        `session/${sessionId}`,
        "Read it.",
        "big.csv",
        "a".repeat(9_000_000),
      );
      assert.equal(refused.status, 413);
      assert.match(((await refused.json()) as { error: string }).error, /big\.csv/);
      assert.equal((await more("Still there?")).outcome, "completed");
    });
  });
});
