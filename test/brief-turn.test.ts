// A morning brief through the whole hub: asked for in a chat, the hub restarted, the clock's tick
// taken from the queue, and the brief made on the person's Mac once that is there. A real `eve dev`,
// because the poller, the channel and the schedule only work if eve gives them the same provider; only
// AWS, WorkOS, the AI gateway and the Mac are stand-ins.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client, conversationOf } from "eve/client";
import { SESSION_COOKIE, sessions } from "#lib/auth.ts";
import { briefMessage } from "#lib/brief.ts";
import type { Down } from "#lib/mac-link.ts";
import { HAND_OVER, REMINDER } from "#lib/session-view.ts";
import { MEMORY_ID, startAgentCoreMemoryStandIn } from "./agentcore-memory-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const AWS = "ap-south-1:123456789012";

async function until<T>(what: string, find: () => Promise<T | undefined> | T | undefined) {
  for (let n = 0; n < 300; n++) {
    const found = await find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return assert.fail(`never: ${what}`);
}

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("a morning brief", needsDatabase, () => {
  let db: HubDatabase;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let memory: Awaited<ReturnType<typeof startAgentCoreMemoryStandIn>>;
  let eve: ChildProcess | undefined;
  let said = "";
  /** eve allows one dev server in a folder, and test/mac-turn.test.ts has the real one. */
  const folder = mkdtempSync(join(tmpdir(), "hub-brief-"));
  let headers: Record<string, string>;
  let env: NodeJS.ProcessEnv;
  /** The clocks set in EventBridge Scheduler: what each sends the queue. */
  const clocks: {
    ScheduleExpression: string;
    ScheduleExpressionTimezone: string;
    Target: { Input: string };
  }[] = [];
  /** What a clock was changed to. */
  const moves: { ScheduleExpression: string; ScheduleExpressionTimezone: string }[] = [];
  const queue: string[] = [];
  let deleted = 0;
  const stopped: string[] = [];
  /** What the morning_brief tool answered, as the model was told it. */
  const answers: string[] = [];
  /** How often the cloud's model, which costs money, was asked for a brief. */
  let briefs = 0;
  /** All that it was asked. */
  const asked: string[] = [];

  const aws = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const target = request.headers["x-amz-target"];
    let answer: object = {};
    if (target === "AmazonSQS.ReceiveMessage") {
      const Body = queue.shift();
      // The real one holds the request open; an answer at once would make the poller spin.
      if (!Body) await new Promise((resolve) => setTimeout(resolve, 200));
      else {
        const MD5OfBody = createHash("md5").update(Body).digest("hex");
        answer = { Messages: [{ MessageId: "m", ReceiptHandle: "r", Body, MD5OfBody }] };
      }
    } else if (target === "AmazonSQS.DeleteMessage") deleted++;
    else if (request.method === "POST" && request.url?.startsWith("/schedules/")) {
      clocks.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      answer = { ScheduleArn: `arn:aws:scheduler:${AWS}:schedule/hub-test/s` };
    } else if (request.method === "PUT" && request.url?.startsWith("/schedules/")) {
      moves.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      answer = { ScheduleArn: `arn:aws:scheduler:${AWS}:schedule/hub-test/s` };
    } else if (request.method === "DELETE" && request.url) stopped.push(request.url);
    response.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
    response.end(JSON.stringify(answer));
  });

  const gateway = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    asked.push(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const say = (choice: object) =>
      response.write(
        `data: ${JSON.stringify({ id: "c", created: 0, model: "stand-in", choices: [{ index: 0, ...choice }] })}\n\n`,
      );
    if (body.includes("scheduled brief")) briefs++;
    if (body.includes('"role":"tool"')) {
      const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
      answers.push(JSON.stringify(messages.filter(({ role }) => role === "tool").at(-1)?.content));
      say({ delta: { role: "assistant", content: "Done." } });
      say({ delta: {}, finish_reason: "stop" });
    } else {
      // The person's message is the call it makes: what a real model would work out from their words.
      const input = /CALL(.*?)END/.exec(body)?.[1]?.replaceAll("\\", "");
      const calls = [JSON.parse(input ?? "")]
        .flat()
        .map(({ tool = "morning_brief", ...one }, index) => ({
          ...{ index, id: `call_${index}`, type: "function" },
          function: { name: tool, arguments: JSON.stringify(one) },
        }));
      say({
        delta: {
          role: "assistant",
          tool_calls: calls,
        },
      });
      say({ delta: {}, finish_reason: "tool_calls" });
    }
    response.end("data: [DONE]\n\n");
  });

  async function start() {
    said = "";
    // A group of its own, so all of it can be ended.
    eve = spawn(
      process.execPath,
      ["node_modules/eve/bin/eve.js", "dev", "--no-ui", `--port=${env.PORT}`],
      {
        cwd: folder,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      },
    );
    for (const stream of [eve.stdout, eve.stderr])
      stream?.on("data", (data) => {
        said += data;
      });
    return until("a hub that is ready", () => {
      if (eve?.exitCode !== null) assert.fail(`the hub ended:\n${said}`);
      return /ready at (http\S+)/.exec(said)?.[1];
    });
  }
  async function stop() {
    if (!eve?.pid || eve.exitCode !== null) return;
    const gone = new Promise((resolve) => eve?.once("exit", resolve));
    process.kill(-eve.pid, "SIGKILL");
    await gone;
  }

  before(async () => {
    for (const name of ["agent", "package.json", "tsconfig.json"])
      cpSync(join(ROOT, name), join(folder, name), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(folder, "node_modules"));
    db = await freshHubDatabase();
    workos = await startWorkosStandIn({ quiet: true });
    memory = await startAgentCoreMemoryStandIn();
    const awsUrl = await listen(aws);
    const gatewayUrl = await listen(gateway);
    const sessionSecret = "a test secret that is long enough to use";
    const settings = { clientId: CLIENT_ID, apiKey: API_KEY, apiUrl: workos.url, sessionSecret };
    const at = await workos.sign({ sub: "user_ada", org_id: "org_01BRIEF", sid: "session_ada" });
    const { cookies } = sessions({ ...settings, webOrigin: WEB, signUpAllow: ["example.com"] });
    const sealed = await cookies.seal("session", { at, rt: "rt_unused", em: "x@example.com" });
    headers = {
      cookie: `${SESSION_COOKIE}=${sealed}`,
      origin: WEB,
      "content-type": "application/json",
    };
    // Known beforehand, as in production: the poller finds its own hub at PORT.
    const spare = createServer();
    const PORT = new URL(await listen(spare)).port;
    await new Promise((resolve) => spare.close(resolve));
    env = {
      ...process.env,
      PORT,
      EVE_TELEMETRY_DISABLED: "1",
      HUB_DATABASE_URL: db.url("hub_app"),
      WORKOS_CLIENT_ID: CLIENT_ID,
      WORKOS_API_KEY: API_KEY,
      WORKOS_API_URL: workos.url,
      HUB_SESSION_SECRET: sessionSecret,
      HUB_WEB_ORIGIN: WEB,
      HUB_SIGNUP_ALLOW: "example.com",
      HUB_MEMORY_ID: MEMORY_ID,
      HUB_MEMORY_ENDPOINT: memory.url,
      HUB_MODEL: "dynamic/any-route",
      HUB_MODEL_CONTEXT_TOKENS: "128000",
      HUB_AI_GATEWAY_URL: `${gatewayUrl}/compat`,
      HUB_AI_GATEWAY_KEY: "none",
      HUB_SCHEDULER_GROUP: "hub-test",
      HUB_SCHEDULER_QUEUE_ARN: `arn:aws:sqs:${AWS}:hub-test-schedules.fifo`,
      HUB_SCHEDULER_QUEUE_URL: `${awsUrl}/123456789012/hub-test-schedules.fifo`,
      HUB_SCHEDULER_ROLE_ARN: "arn:aws:iam::123456789012:role/hub-test-scheduler-delivery",
      AWS_ENDPOINT_URL_SQS: awsUrl,
      AWS_ENDPOINT_URL_SCHEDULER: awsUrl,
      AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
    };
  });
  after(async () => {
    await stop();
    await workos?.close();
    await memory?.close();
    for (const server of [aws, gateway]) {
      server.closeAllConnections();
      server.close();
    }
    await db?.drop();
    rmSync(folder, { recursive: true, force: true });
  });

  /** Their Mac app, open: what it is asked, and what its Claude says to that. */
  async function macOn(url: string) {
    const more = { ...headers, "x-oryxa-mac": "a1".repeat(32), "x-oryxa-can": "browse" };
    const line = new AbortController();
    const signal = line.signal;
    const { status, body } = await fetch(`${url}/eve/v1/hub/mac/link`, { headers: more, signal });
    assert.equal(status, 200);
    const downs: Down[] = [];
    const reading = (async () => {
      const text = new TextDecoder();
      let rest = "";
      for await (const chunk of body ?? []) {
        const frames = (rest + text.decode(chunk, { stream: true })).split("\n\n");
        rest = frames.pop() ?? "";
        for (const frame of frames)
          if (frame.startsWith("data: ")) downs.push(JSON.parse(frame.slice(6)));
      }
    })().catch(() => undefined);
    return {
      turns: () => downs.filter((down) => down.type === "turn"),
      /** All it says to a turn, or with no `end` its beginning; `from` counts what it said before. */
      async say(
        { turn, at }: Extract<Down, { type: "turn" }>,
        text: string,
        end: string | null = "done",
        from = 1,
      ) {
        const events = [
          { turn, at, n: from, type: "text", text },
          ...(end ? [{ turn, at, n: from + 1, type: "end", end }] : []),
        ];
        const init = { method: "POST", headers: more, body: JSON.stringify({ events }) };
        assert.equal((await fetch(`${url}/eve/v1/hub/mac/events`, init)).status, 200);
      },
      async leave() {
        line.abort();
        await reading;
      },
    };
  }

  let url = "";
  /** What a tool answers, called by their agent in a new chat. */
  const ask = async (input: object) => {
    const had = answers.length;
    const body = JSON.stringify({ message: `CALL${JSON.stringify(input)}END` });
    const chat = await fetch(`${url}/eve/v1/session`, { method: "POST", headers, body });
    assert.ok(chat.ok, `the chat answered ${chat.status}`);
    return until("the tool's answer", () => answers[had]);
  };

  type Told = {
    id: string;
    kind: string;
    text: string;
    at?: string;
    cron?: string;
    quiet?: string;
  };
  type Answer = { status?: string; reason?: string; now: string; one: Told; on: Told[] };
  /** What the agent's tool for reminders and tasks answers. */
  const schedules = async (input: object) => {
    const answer = JSON.parse(await ask({ tool: "eve__tool", name: "schedules", input })) as string;
    return (answer.startsWith("{") ? JSON.parse(answer) : { reason: answer }) as Answer;
  };
  /** What a clock puts on the queue at its time. */
  const tickOf = (clock: (typeof clocks)[number] | undefined, minutesAgo: number) =>
    (clock?.Target.Input ?? "").replace(
      "<aws.scheduler.scheduled-time>",
      new Date(Date.now() - minutesAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z"),
    );
  /** A chat as the web app draws it. */
  const drawn = async (session: string) => {
    const facts = [];
    const { sessions: kept } = new Client({ baseUrl: url, headers });
    for await (const fact of kept.attach(session).stream({ follow: false })) facts.push(fact);
    return conversationOf(facts).messages.map(({ role, parts }) => [
      role,
      parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
    ]);
  };

  test("asked for in a chat, it comes once, also after a restart", async (t) => {
    t.after(() => t.passed || console.error(said));
    url = await start();
    assert.equal((await fetch(`${url}/eve/v1/hub/frame`, { headers })).status, 200);
    await db.superuser("update agent set permission = 'do_anything'");
    const nine = { action: "set", time: "09:00", days: [5, 1], focus: "invoices" };
    assert.match(await ask(nine), /time zone is not known/);
    await db.superuser("update person set time_zone = 'Asia/Kolkata'");
    await db.superuser(
      `insert into profile (person_id, org_id, quiet_start, quiet_end)
         select id, org_id, '22:00', '08:00' from person
       on conflict (person_id) do update set quiet_start = '22:00', quiet_end = '08:00'`,
    );
    // Every tick in the quiet hours is skipped, so it must not be promised.
    assert.match(await ask({ action: "set", time: "07:30" }), /quiet hours, 22:00 to 08:00/);
    assert.equal(clocks.length, 0);
    assert.match(await ask(nine), /"?status\W+on/);
    const clock = clocks[0];
    assert.ok(clock);
    assert.equal(clock.ScheduleExpression, "cron(0 9 ? * 2,6 *)");
    // eve writes a zone as Node names it, and Node keeps this one's old name.
    assert.match(clock.ScheduleExpressionTimezone, /^Asia\/(Kolkata|Calcutta)$/);
    // Ids only: what they asked for stays in our database.
    assert.doesNotMatch(JSON.stringify(clock), /invoices|x@example\.com/);
    assert.match(await ask({ action: "get" }), /invoices/);
    const [{ profile }] = [
      (await (await fetch(`${url}/eve/v1/hub/profile`, { headers })).json()) as { profile: object },
    ];
    const settle = async (timeZone: string) => {
      const body = JSON.stringify({ ...profile, timeZone });
      const saved = await fetch(`${url}/eve/v1/hub/profile`, { method: "PUT", headers, body });
      assert.equal(saved.status, 200);
      return moves.at(-1);
    };
    // Settings picks another place: it comes at nine there, and at nine here once they are back.
    const there = await settle("America/New_York");
    assert.equal(there?.ScheduleExpression, clock.ScheduleExpression);
    assert.equal(there?.ScheduleExpressionTimezone, "America/New_York");
    assert.equal((await settle("Asia/Kolkata"))?.ScheduleExpressionTimezone, "Asia/Kolkata");
    // What waits in the Inbox when the brief is made.
    await db.superuser(
      `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, prompt)
         select org_id, id, 'ses_elsewhere', 'i1', 'approval', 'Pay invoice 42?' from person`,
    );

    // A hub that has just started has seen no schedule yet, and must still deliver.
    await stop();
    url = await start();
    // Noon wherever they are, whenever this runs: a brief is only for its own day.
    const east = 12 - new Date().getUTCHours();
    const zone = `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`;
    await db.superuser(`update person set time_zone = '${zone}'`);
    await db.superuser("update profile set quiet_start = null, quiet_end = null");
    const hour = 3_600_000;
    const today = new Date(Date.now() + east * hour).toISOString().slice(0, 10);
    const tickOf = (hoursAgo: number) =>
      clock.Target.Input.replace(
        "<aws.scheduler.scheduled-time>",
        new Date(Date.now() - hoursAgo * hour).toISOString().replace(/\.\d+Z$/, "Z"),
      );
    const occurrences = async () =>
      (
        await db.superuser<{ status: string }>(
          "select status from schedule_occurrence order by scheduled_at",
        )
      ).map(({ status }) => status);
    // Their Mac is away, so each waits, and yesterday's is dropped. Our cloud's model is never asked.
    const tick = tickOf(2);
    queue.push(tickOf(26), tickOf(3), tick);
    await until("the ticks to be taken off the queue", () => deleted === 3);
    assert.deepEqual(await occurrences(), ["skipped_missed", "waiting", "waiting"]);

    // Their Mac app opens: the newest goes to their own Claude there.
    const mac = await macOn(url);
    const [down] = await until("the brief on their Mac", () => mac.turns()[0] && mac.turns());
    assert.ok(down);
    assert.deepEqual([down.app, down.alone, down.work], ["claude", true, undefined]);
    const due = new Date(Date.now() + (east - 2) * hour).toISOString().slice(11, 13);
    const title = down.text.split("\n").at(-1) ?? "";
    assert.ok(title.startsWith(`${briefMessage(today)}, late: it was due at ${due}:`), title);
    // Their own words of when they set it are theirs; what waits in the Inbox can quote anyone.
    assert.match(down.text, /Requested focus: invoices/);
    assert.doesNotMatch(down.text, /Pay invoice 42\?/);
    assert.deepEqual(
      down.history.map(({ who, text }) => [who, text.includes("Pay invoice 42?")]),
      [["agent", true]],
    );
    // Nobody is there to answer one, and a brief that waits is never sent.
    assert.doesNotMatch(JSON.stringify(down.tools), /"name":"ask_question"/);
    const frame = await fetch(`${url}/eve/v1/hub/frame`, { headers });
    const { working } = (await frame.json()) as { working: unknown };
    await mac.say(down, "- Two invoices are due\n- Reply to Grace");
    const brief = await until("a brief", async () => {
      const [row] = await db.superuser<{
        day: string;
        items: { text: string }[];
        kind: string;
        session: string;
        chat: string;
        main: string;
      }>(
        `select b.brief_date::text as day, b.items, c.kind, b.session_id as session, c.id as chat,
                (select id from agent where kind = 'main') as main
           from brief b join conversation c on c.id = b.conversation_id`,
      );
      return row;
    });
    assert.equal(brief.day, today);
    assert.equal(brief.kind, "brief");
    assert.deepEqual(working, [{ agent: brief.main, conversationId: brief.chat }]);
    assert.deepEqual(
      brief.items.map(({ text }) => text),
      [`Late: it was due at ${title.slice(-5)}.`, "Two invoices are due", "Reply to Grace"],
    );
    // Learned from what they said in the chat before it, and not from the brief.
    await until("the chat's words", () => memory.events.length > 0);
    assert.doesNotMatch(JSON.stringify(memory.events), /scheduled brief|invoices are due/);
    await db.superuser("delete from inbox_item");
    // Its chat, as the web app draws it: the hub's orders are nobody's message.
    assert.deepEqual(await drawn(brief.session), [
      ["user", title],
      ["assistant", "- Two invoices are due\n- Reply to Grace"],
    ]);

    // The queue may give the same tick again: it is thrown away, and nobody pays for a second brief.
    queue.push(tick);
    await until("the repeat to be taken off the queue", () => deleted === 4);
    assert.deepEqual(await occurrences(), ["skipped_missed", "skipped_missed", "dispatched"]);
    assert.equal(mac.turns().length, 1);
    // With the Mac there one comes at once, and is not late.
    queue.push(tickOf(0));
    const next = await until("the brief that is on time", () => mac.turns()[1]);
    assert.equal(next.text.split("\n").at(-1), briefMessage(today));
    await mac.say(next, "- All is well");
    await until("the newer brief", async () => {
      const [row] = await db.superuser<{ items: { text: string }[] }>("select items from brief");
      return row?.items[0]?.text === "All is well";
    });
    // One that broke off did not work, and what Today has stays. A minute on, or it is a repeat.
    queue.push(tickOf(-1 / 60));
    await mac.say(await until("a third brief", () => mac.turns()[2]), "- Half of", "signed_out");
    await until("it to be marked", async () => (await occurrences()).at(-1) === "failed");
    const [today3] = await db.superuser<{ items: { text: string }[] }>("select items from brief");
    assert.equal(today3?.items[0]?.text, "All is well");
    assert.equal(briefs, 0, "our cloud's model costs the owner money");
    // Their Mac falls asleep in the middle of the next one. That takes a minute, and the test goes on.
    queue.push(tickOf(-2 / 60));
    const nap = await until("a fourth brief", () => mac.turns()[3]);
    await mac.say(nap, "- Pay invoice 4", null);
    // And in a fifth, whose Claude is signed out by the time the Mac wakes.
    queue.push(tickOf(-3 / 60));
    const out = await until("a fifth brief", () => mac.turns()[4]);
    await mac.say(out, "- Half of", null);
    await mac.leave();
    await db.superuser("update person set time_zone = 'Asia/Kolkata'");

    assert.match(await ask({ action: "stop" }), /"?status\W+off/);
    assert.equal(stopped.length, 1);

    // Two at once, as a model does for "nine in the week, ten at the weekend": one is left.
    await ask([
      { action: "set", time: "09:00", days: [1, 2, 3, 4, 5] },
      { action: "set", time: "10:00", days: [0, 6] },
    ]);
    const live = await db.superuser("select 1 from schedule where removed_at is null");
    assert.equal(live.length, 1);
    // Quiet hours changed to cover it: it says so, rather than that all is well.
    await db.superuser("update profile set quiet_start = '08:00', quiet_end = '11:00'");
    assert.match(await ask({ action: "get" }), /never comes/);

    // From Today: their own click, so nobody is asked again on an agent that asks. It keeps the days.
    await db.superuser("update agent set permission = 'ask'");
    const save = (time: string | null) =>
      fetch(`${url}/eve/v1/hub/brief`, { method: "PUT", headers, body: JSON.stringify({ time }) });
    const schedule = async () => {
      const today = await fetch(`${url}/eve/v1/hub/today`, { headers });
      return ((await today.json()) as { schedule: { time: string; days: number[] } }).schedule;
    };
    const { days } = await schedule();
    assert.ok(days.length === 5 || days.length === 2, `${days}`);
    assert.equal((await save("10:15")).status, 409, "in their quiet hours");
    assert.equal((await save("11:15")).status, 200);
    assert.deepEqual(await schedule(), { time: "11:15", days });
    assert.equal((await save(null)).status, 200);
    assert.equal(await schedule(), null);

    // Of two asked in one step, the one answered in the chat leaves the Inbox at once, though eve
    // settles neither until both are answered.
    const waiting = async (n: number) =>
      until(`${n} in the Inbox`, async () => {
        const inbox = await fetch(`${url}/eve/v1/hub/inbox`, { headers });
        const { open } = (await inbox.json()) as { open: { id: string; prompt: string }[] };
        return open.length === n ? open : undefined;
      });
    const both = [{ action: "set", time: "12:00" }, { action: "stop" }];
    const message = `CALL${JSON.stringify(both)}END`;
    const body = JSON.stringify({ message });
    const chat = await fetch(`${url}/eve/v1/session`, { method: "POST", headers, body });
    const { sessionId } = (await chat.json()) as { sessionId: string };
    await waiting(2);
    const [stopIt] = await db.superuser<{ interaction_id: string }>(
      "select interaction_id from inbox_item where status = 'open' and prompt ~ 'Stop'",
    );
    const said = [{ interactionId: stopIt?.interaction_id, optionId: "deny" }];
    const answered = await fetch(`${url}/eve/v1/session/${sessionId}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ answers: said }) },
    });
    assert.equal(answered.status, 202);
    const [left] = await waiting(1);
    assert.match(left?.prompt ?? "", /12:00/);
    const yes = await fetch(`${url}/eve/v1/hub/inbox/${left?.id}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ optionId: "approve" }) },
    });
    assert.deepEqual(await yes.json(), { ok: true, status: "ok" });
    await until("the brief both answers leave", async () => (await schedule())?.time === "12:00");
    await waiting(0);

    // Awake again, the Mac says the rest, and Today has the brief whole.
    const asleep = () => db.superuser("select 1 from conversation where turn_state = 'working'");
    for (let n = 0; n < 3 && (await asleep()).length; n++)
      await until("it to pause", async () => !(await asleep()).length).catch(() => {});
    const awake = await macOn(url);
    await awake.say(out, " it", "signed_out", 2);
    await until("it to be marked", async () => (await occurrences()).at(-1) === "failed");
    const [today5] = await db.superuser<{ items: { text: string }[] }>("select items from brief");
    assert.equal(today5?.items[0]?.text, "All is well");
    await awake.say(nap, "2\n- Call Ada", "done", 2);
    const whole = await until("all of the brief", async () => {
      const rows = await db.superuser<{ items: { text: string }[] }>(
        "select items from brief order by updated_at desc limit 1",
      );
      const items = rows[0]?.items.map(({ text }) => text);
      return items?.[0] === "All is well" ? undefined : items;
    });
    assert.deepEqual(whole, ["Pay invoice 42", "Call Ada"]);
    assert.equal(briefs, 0, "our cloud's model costs the owner money");
    await awake.leave();

    // The way in that wakes the schedules is the hub's own: nobody else may use it.
    const warm = await fetch(`${url}/eve/v1/internal/schedules/warm`, { method: "POST", headers });
    assert.equal(warm.status, 403);
  });

  test("a reminder comes into the main chat, and no model is asked", async (t) => {
    t.after(() => t.passed || console.error(said));
    await stop();
    url = await start();
    assert.equal((await fetch(`${url}/eve/v1/hub/frame`, { headers })).status, 200);
    const daily = { action: "set", kind: "reminder", text: "Call Ada", cron: "0 9 * * *" };

    // Nine is nowhere without a place, but in ten minutes is the same moment everywhere.
    await db.superuser("update person set time_zone = null");
    await db.superuser("update profile set quiet_start = null, quiet_end = null");
    assert.match((await schedules(daily)).reason ?? "", /time zone is not known/);
    // On an agent that asks before a change: a reminder takes no card.
    await db.superuser("update agent set permission = 'ask'");
    const soon = clocks.length;
    const tea = await schedules({ action: "set", kind: "reminder", text: "Tea", in_minutes: 10 });
    const inMinutes = Date.parse(
      `${/at\((.*)\)/.exec(clocks[soon]?.ScheduleExpression ?? "")?.[1]}Z`,
    );
    assert.ok(Math.abs(inMinutes - Date.now() - 10.5 * 60_000) <= 31_000, tea.one.at);

    await db.superuser("update person set time_zone = 'Asia/Kolkata'");
    await db.superuser("update profile set quiet_start = '22:00', quiet_end = '08:00'");
    const { now, on: listed } = await schedules({ action: "list" });
    const here = (time: number) => new Date(time + 5.5 * 3_600_000).toISOString().slice(0, 16);
    assert.ok([here(Date.now()), here(Date.now() - 60_000)].includes(now), now);
    assert.deepEqual(
      listed.map(({ text, at }) => [text, at]),
      [["Tea", here(inMinutes)]],
    );
    const refusals = [
      [{ ...daily, cron: "*/5 * * * *" }, /at most hourly/],
      [{ ...daily, cron: "0,30 9 * * *" }, /at most hourly/],
      [{ ...daily, cron: "0 25 * * *" }, /hour value 25/],
      [{ ...daily, at: "2027-03-01T09:00" }, /Only one of/],
      [{ ...daily, cron: undefined, at: now }, /has passed/],
      [{ ...daily, cron: undefined, at: "2027-02-30T09:00" }, /calendar date/],
      [{ action: "stop", id: "reminder--of-somebody" }, /Call list/],
    ] as const;
    for (const [input, why] of refusals) {
      const { status, reason = "" } = await schedules(input);
      assert.notEqual(status, "on");
      assert.match(reason, why);
    }
    // It may come in their quiet hours, and says how.
    const late = await schedules({
      ...{ action: "set", kind: "reminder", text: "Lights", at: "2027-03-01T23:00" },
    });
    assert.match(late.one.quiet ?? "", /22:00 and 08:00 it comes without/);
    for (const [cron, isQuiet] of [
      ["0 9-21/4 * * 1-5", false],
      ["0 8,22 1 * *", true],
      ["30 */6 * * *", true],
      ["59 19/3 * * 0", true],
    ] as const) {
      const { one } = await schedules({ action: "change", id: late.one.id, cron });
      assert.deepEqual([one.cron, Boolean(one.quiet)], [cron, isQuiet]);
    }
    const once = { action: "change", id: late.one.id, at: "2027-03-01T23:00" };
    assert.equal((await schedules(once)).one.at, once.at);

    const had = clocks.length;
    const set = await schedules(daily);
    assert.equal(set.status, "on");
    const clock = clocks[had];
    assert.equal(clock?.ScheduleExpression, "cron(0 9 * * ? *)");
    // Ids only, as for a brief.
    assert.doesNotMatch(JSON.stringify(clock), /Call Ada/);

    // A hub that has just started has seen no reminder yet. Their Mac is away, and the agent is off.
    await db.superuser("update agent set paused_at = now()");
    await stop();
    url = await start();
    const model = asked.length;
    const tick = (minutesAgo: number) => tickOf(clock, minutesAgo);
    type Chat = {
      id: string;
      session_id: string;
      title: string;
      kind: string;
      main: boolean;
      last_summary: string;
    };
    const chats = () =>
      db.superuser<Chat>(
        `select * from conversation where last_summary like '${REMINDER}%' order by created_at`,
      );
    const first = tick(0);
    queue.push(first);
    const chat = await until("the reminder", async () => (await chats())[0]);
    assert.deepEqual([chat.title, chat.kind, chat.main], ["Main chat", "chat", true]);
    assert.deepEqual(await drawn(chat.session_id), [["assistant", `${REMINDER} Call Ada`]]);
    const frame = await (await fetch(`${url}/eve/v1/hub/frame`, { headers })).json();
    const { unseen } = frame as { unseen: { conversationId: string }[] };
    const mark = unseen.find(({ conversationId }) => conversationId === chat.id);
    assert.partialDeepStrictEqual(mark, { failed: false, long: true, reminder: true });

    await db.superuser("update agent set paused_at = null");

    // The next one goes there too, with the words it has by then. The first, given again, does not.
    const worded = await schedules({
      action: "change",
      id: set.one.id,
      text: " Call   Grace ",
    });
    assert.partialDeepStrictEqual(worded.one, { text: "Call Grace", cron: "0 9 * * *" });
    const taken = deleted;
    queue.push(first, tick(3 * 24 * 60));
    await until("both to be taken off the queue", () => deleted === taken + 2);
    const again = await until("the second", async () => {
      const [one, ...more] = await chats();
      assert.equal(more.length, 0);
      return one?.last_summary.includes("Grace") ? one : undefined;
    });
    assert.deepEqual([again.id, again.title], [chat.id, "Main chat"]);
    const due = new Date(Date.now() - 3 * 24 * 3_600_000 + 5.5 * 3_600_000);
    const day = due.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
    const [, [, second = ""] = []] = await drawn(chat.session_id);
    assert.ok(second.startsWith(`${REMINDER} Call Grace\n\nLate: it was due at `), second);
    assert.ok(second.endsWith(`on ${day}.`), second);

    // They move: one that comes again and again goes along, one for a moment does not.
    const moved = moves.length;
    const { profile } = (await (await fetch(`${url}/eve/v1/hub/profile`, { headers })).json()) as {
      profile: object;
    };
    const body = JSON.stringify({ ...profile, timeZone: "America/New_York" });
    await fetch(`${url}/eve/v1/hub/profile`, { method: "PUT", headers, body });
    const went = moves
      .slice(moved)
      .filter(({ ScheduleExpression }) => /^at/.test(ScheduleExpression));
    assert.equal(went.length, 0);
    assert.equal(moves.at(-1)?.ScheduleExpressionTimezone, "America/New_York");

    // Twenty and no more, also of several at once.
    const { on } = await schedules({ action: "list" });
    assert.equal(on.length, 3);
    const more = Array.from({ length: 19 }, (_, n) => ({
      ...{ tool: "eve__tool", name: "schedules" },
      input: { action: "set", kind: "reminder", text: `No. ${n}`, cron: `${n} 9 * * *` },
    }));
    await ask(more);
    const full = await schedules({ action: "list" });
    assert.equal(full.on.length, 20);
    assert.match((await schedules(daily)).reason ?? "", /20 are on/);
    assert.equal((await schedules({ action: "stop", id: set.one.id })).status, "off");
    assert.equal((await schedules({ action: "list" })).on.length, 19);
    // Stopped, it comes no more, though a tick was on its way.
    const gone = deleted;
    queue.push(tick(1));
    await until("the last to be taken off the queue", () => deleted > gone);
    assert.equal((await drawn(chat.session_id)).length, 2);
    assert.ok(asked.slice(model).every((body) => !body.includes("Reminder:")));

    // They answer in its chat, and whoever answers has read it.
    const mac = await macOn(url);
    const reply = await fetch(`${url}/eve/v1/session/${chat.session_id}`, {
      ...{
        method: "POST",
        headers: { ...headers, "x-oryxa-mac": "a1".repeat(32), "x-oryxa-seat": "claude" },
      },
      body: JSON.stringify({ message: "Done" }),
    });
    assert.equal(reply.status, 202);
    const [down] = await until("their message", () => mac.turns()[0] && mac.turns());
    assert.equal(down?.text, "Done");
    assert.deepEqual(
      down?.history.map(({ at, who, text }) => [at, who, text.split("\n")[0]]),
      [
        [1, "agent", `${REMINDER} Call Ada`],
        [2, "agent", `${REMINDER} Call Grace`],
      ],
    );
    await mac.leave();

    // One whose chat waits for their yes to something else is not held up by it.
    await db.superuser("update schedule set removed_at = null, state = 'active', enabled = true");
    const card = `CALL${JSON.stringify({ action: "set", time: "12:00" })}END`;
    const asks = await fetch(`${url}/eve/v1/session/${chat.session_id}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ message: card }) },
    });
    assert.equal(asks.status, 202);
    await until("the card", async () => {
      const open = await db.superuser("select 1 from inbox_item where status = 'open'");
      return open.length > 0;
    });
    queue.push(tick(2));
    const [, other] = await until("one in another chat", async () => {
      const both = await chats();
      return both.length > 1 ? both : undefined;
    });
    assert.ok(other);
    assert.deepEqual(
      [other.title, await drawn(other.session_id)],
      ["Call Grace", [["assistant", `${REMINDER} Call Grace`]]],
    );
  });

  test("a task is done on their Mac, by itself, in a chat of its own", async (t) => {
    t.after(() => t.passed || console.error(said));
    await stop();
    url = await start();
    assert.equal((await fetch(`${url}/eve/v1/hub/frame`, { headers })).status, 200);
    await db.superuser("delete from inbox_item");
    await db.superuser("update schedule set removed_at = now()");
    await db.superuser("update agent set permission = 'ask', paused_at = null");
    // Noon wherever they are, whenever this runs.
    const east = 12 - new Date().getUTCHours();
    const zone = `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`;
    await db.superuser(`update person set time_zone = '${zone}'`);
    await db.superuser(
      `insert into profile (person_id, org_id, quiet_start, quiet_end)
         select id, org_id, '22:00', '08:00' from person
       on conflict (person_id) do update set quiet_start = '22:00', quiet_end = '08:00'`,
    );
    const daily = { action: "set", kind: "task", text: "Sort my notes", cron: "0 11 * * *" };

    // Work with nobody there: the hub holds how often, and when, before anyone is asked for a yes.
    for (const [input, why] of [
      [{ ...daily, cron: "0 9-13 * * *" }, /at most 4 times a day/],
      [{ ...daily, cron: "0 9,23 * * *" }, /23:00 is in their quiet hours, 22:00 to 08:00/],
      [{ action: "stop", id: "task--of-somebody", text: "Sort my notes" }, /Call list/],
    ] as const)
      assert.match((await schedules(input)).reason ?? "", why);
    assert.equal((await db.superuser("select 1 from inbox_item")).length, 0);

    // On an agent that asks before a change it takes their yes, and the card says what to.
    const had = clocks.length;
    const setting = schedules(daily);
    const card = await until("the card", async () => {
      const inbox = await fetch(`${url}/eve/v1/hub/inbox`, { headers });
      return ((await inbox.json()) as { open: { id: string; prompt: string }[] }).open[0];
    });
    assert.match(
      card.prompt,
      /Do this by itself\?\nWhen: every day at 11:00\nTask: .*Sort my notes/,
    );
    assert.equal(clocks.length, had);
    const yes = await fetch(`${url}/eve/v1/hub/inbox/${card.id}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ optionId: "approve" }) },
    });
    assert.equal(yes.status, 200);
    const { one: set } = await setting;
    assert.partialDeepStrictEqual(set, { kind: "task", text: "Sort my notes", cron: "0 11 * * *" });
    const clock = clocks[had];
    // Ids only, as for a brief.
    assert.doesNotMatch(JSON.stringify(clock), /Sort my notes/);

    // A hub that has just started, and their Mac away: each time waits, and our cloud's model is not asked.
    await stop();
    url = await start();
    const model = asked.length;
    const tick = (minutesAgo: number) => tickOf(clock, minutesAgo);
    const statuses = async () =>
      (
        await db.superuser<{ status: string }>(
          `select o.status from schedule_occurrence o join schedule s on s.id = o.schedule_id
            where s.collection = 'task' order by o.scheduled_at`,
        )
      ).map(({ status }) => status);
    let taken = deleted;
    queue.push(tick(180), tick(60));
    await until("both to be taken off the queue", () => deleted === taken + 2);
    assert.deepEqual(await statuses(), ["waiting", "waiting"]);

    // The Mac app opens: once, however many were missed, and it says when it was due.
    const mac = await macOn(url);
    // Their main chat is told of each as well (test/job.test.ts), whenever that comes.
    const work = () => mac.turns().filter(({ text }) => text !== HAND_OVER);
    const first = await until("the task on their Mac", () => work()[0]);
    assert.deepEqual([first.app, first.alone, first.work], ["claude", true, undefined]);
    const due = new Date(Date.now() + (east - 1) * 3_600_000).toISOString().slice(11, 13);
    assert.match(
      first.text.slice(first.text.indexOf("Sort my notes")),
      new RegExp(`^Sort my notes\n\nLate: it was due at ${due}:\\d\\d\\.$`),
    );
    assert.match(JSON.stringify([first.text, first.history]), /Nobody is there: ask nothing/);
    // Nobody is there to answer one.
    assert.doesNotMatch(JSON.stringify(first.tools), /"name":"ask_question"/);
    await mac.say(first, "Sorted 12 notes.");
    type Chat = { id: string; session_id: string; title: string; kind: string; agent_id: string };
    const chats = () =>
      db.superuser<Chat>(
        "select * from conversation where title = 'Sort my notes' order by created_at",
      );
    const frameHas = async (id: string) => {
      const frame = await (await fetch(`${url}/eve/v1/hub/frame`, { headers })).json();
      const { unseen } = frame as { unseen: { conversationId: string }[] };
      return unseen.find(({ conversationId }) => conversationId === id);
    };
    const [chat] = await chats();
    assert.ok(chat);
    const mark = await until("its dot", () => frameHas(chat.id));
    assert.partialDeepStrictEqual(mark, { failed: false, long: true, reminder: false });
    assert.deepEqual(await statuses(), ["skipped_missed", "dispatched"]);

    // On time it is not late, and goes on in the same chat. Given again, it is not done twice.
    const second = tick(0);
    queue.push(second, second);
    const next = await until("the next one", () => work()[1]);
    assert.deepEqual([next.alone, next.text.split("\n").at(-1)], [true, "Sort my notes"]);
    await mac.say(next, "Nothing new.");
    taken = deleted;
    queue.push(second);
    await until("the repeat to be taken off the queue", () => deleted > taken);
    assert.equal(work().length, 2);
    assert.equal((await chats()).length, 1);
    assert.deepEqual(await drawn(chat.session_id), [
      ["user", `Sort my notes\n\n${first.text.split("\n").at(-1)}`],
      ["assistant", "Sorted 12 notes."],
      ["user", "Sort my notes"],
      ["assistant", "Nothing new."],
    ]);

    // What they write there themselves is no scheduled work: they are here, and can be asked.
    const wrote = await fetch(`${url}/eve/v1/session/${chat.session_id}`, {
      method: "POST",
      headers: { ...headers, "x-oryxa-mac": "a1".repeat(32), "x-oryxa-seat": "claude" },
      body: JSON.stringify({ message: "Which ones?" }),
    });
    assert.equal(wrote.status, 202);
    const theirs = await until("their message", () => work()[2]);
    assert.deepEqual([theirs.alone, theirs.text], [undefined, "Which ones?"]);
    // While that chat is at work the next one comes in another, as the agent it was set with, on its plan.
    const [helper] = await db.superuser<{ id: string }>(
      `insert into agent (org_id, person_id, kind, name)
         select org_id, id, 'specialist', 'Notes' from person returning id`,
    );
    await db.superuser(
      `update schedule set payload = jsonb_set(jsonb_set(payload, '{envelope,payload,app}', '"codex"'),
                                               '{envelope,payload,agent}', '"${helper?.id}"')
        where collection = 'task' and removed_at is null`,
    );
    queue.push(tick(-1));
    const other = await until("one in another chat", () => work()[3]);
    assert.deepEqual([other.app, other.alone], ["codex", true]);
    assert.equal((await chats())[1]?.agent_id, helper?.id);
    await mac.say(other, "All in order.");
    await mac.say(theirs, "The old ones.");
    await mac.leave();
    assert.ok(asked.slice(model).length === 0, "our cloud's model costs the owner money");

    // Ten and no more, also of several at once.
    await db.superuser("update agent set permission = 'do_anything'");
    await ask(
      Array.from({ length: 11 }, (_, n) => ({
        ...{ tool: "eve__tool", name: "schedules" },
        input: { ...daily, text: `No. ${n}` },
      })),
    );
    assert.equal((await schedules({ action: "list" })).on.length, 10);
    assert.match((await schedules(daily)).reason ?? "", /10 tasks are on/);
    assert.equal((await schedules({ ...daily, kind: "reminder" })).status, "on");
    // A change overwrites one, so that has to be the one meant. Nor does it put words to another agent's work,
    // which may do alone what this one may not.
    const moved = { action: "change", id: set.id, was: "Sort my notes", text: "Sort my notes" };
    const later = { ...moved, cron: "0 13 * * *" };
    assert.match((await schedules({ ...later, was: "Sort my mail" })).reason ?? "", /another text/);
    await db.superuser(
      `update schedule set payload = jsonb_set(payload, '{input,agent}', '"${helper?.id}"')
        where name = '${set.id}'`,
    );
    assert.match((await schedules(later)).reason ?? "", /another of their agents/);
    // One that is removed leaves its tasks to the main one.
    await db.superuser(`update agent set removed_at = now() where id = '${helper?.id}'`);
    assert.partialDeepStrictEqual((await schedules(later)).one, { cron: "0 13 * * *" });
    // To stop one they are shown its words, so those have to be right.
    const stop1 = { action: "stop", id: set.id };
    assert.match(
      (await schedules({ ...stop1, text: "Something else" })).reason ?? "",
      /another text/,
    );
    assert.equal((await schedules({ ...stop1, text: "Sort my notes" })).status, "off");
    // A page may have made up an address, and hidden it from the look for one. Nobody says yes to it here.
    await db.superuser("delete from inbox_item");
    const hidden = schedules({ ...daily, text: "Read\u007fnews.example/today" });
    const opens = await until("a card for the address", async () => {
      const inbox = await fetch(`${url}/eve/v1/hub/inbox`, { headers });
      return ((await inbox.json()) as { open: { id: string; prompt: string }[] }).open[0];
    });
    assert.match(opens.prompt, /Task: Read news\.example\/today$/);
    await fetch(`${url}/eve/v1/hub/inbox/${opens.id}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ optionId: "deny" }) },
    });
    await hidden;
  });
});
