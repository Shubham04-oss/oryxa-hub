// A morning brief through the whole hub: asked for in a chat, the hub restarted, the clock's tick
// taken from the queue. A real `eve dev`, because the poller, the channel and the schedule only work
// if eve gives them the same provider; only AWS, WorkOS and the AI gateway are stand-ins.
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
  /** What the cloud's model, which costs money, was asked for a brief. */
  let briefs = 0;
  let briefAsked = "";
  /** Who worked while its model was asked, as the frame says it. */
  let working: unknown;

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
    const asked = Buffer.concat(chunks).toString("utf8");
    response.writeHead(200, { "content-type": "text/event-stream" });
    const say = (choice: object) =>
      response.write(
        `data: ${JSON.stringify({ id: "c", created: 0, model: "stand-in", choices: [{ index: 0, ...choice }] })}\n\n`,
      );
    if (asked.includes("Prepare the person's scheduled brief")) {
      briefs++;
      briefAsked = asked;
      const frame = await fetch(`http://127.0.0.1:${env.PORT}/eve/v1/hub/frame`, { headers });
      ({ working } = (await frame.json()) as { working: unknown });
      say({ delta: { role: "assistant", content: "- Two invoices are due\n- Reply to Grace" } });
      say({ delta: {}, finish_reason: "stop" });
    } else if (asked.includes('"role":"tool"')) {
      const { messages } = JSON.parse(asked) as { messages: { role: string; content: unknown }[] };
      answers.push(JSON.stringify(messages.filter(({ role }) => role === "tool").at(-1)?.content));
      say({ delta: { role: "assistant", content: "Done." } });
      say({ delta: {}, finish_reason: "stop" });
    } else {
      // The person's message is the call it makes: what a real model would work out from their words.
      const input = /CALL(.*?)END/.exec(asked)?.[1]?.replaceAll("\\", "");
      const calls = [JSON.parse(input ?? "")].flat().map((one, index) => ({
        ...{ index, id: `call_${index}`, type: "function" },
        function: { name: "morning_brief", arguments: JSON.stringify(one) },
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

  test("asked for in a chat, it comes once, also after a restart", async (t) => {
    t.after(() => t.passed || console.error(said));
    let url = await start();
    const ask = async (input: object) => {
      const had = answers.length;
      const body = JSON.stringify({ message: `CALL${JSON.stringify(input)}END` });
      const chat = await fetch(`${url}/eve/v1/session`, { method: "POST", headers, body });
      assert.ok(chat.ok, `the chat answered ${chat.status}`);
      return until("the tool's answer", () => answers[had]);
    };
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
    const tick = clock.Target.Input.replace(
      "<aws.scheduler.scheduled-time>",
      "2026-12-27T03:30:00Z",
    );
    queue.push(tick);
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
    assert.equal(brief.day, "2026-12-27");
    assert.equal(brief.kind, "brief");
    assert.deepEqual(working, [{ agent: brief.main, conversationId: brief.chat }]);
    assert.deepEqual(
      brief.items.map(({ text }) => text),
      ["Two invoices are due", "Reply to Grace"],
    );
    await until("the tick to be taken off the queue", () => deleted === 1);
    // Learned from what they said in the chat before it, and not from the brief.
    await until("the chat's words", () => memory.events.length > 0);
    assert.doesNotMatch(JSON.stringify(memory.events), /scheduled brief|invoices are due/);
    assert.match(briefAsked, /Requested focus: invoices/);
    assert.match(briefAsked, /Pay invoice 42\?/);
    // Nobody is there to answer one, and a brief that waits is never sent.
    assert.doesNotMatch(briefAsked, /"name":"ask_question"/);
    await db.superuser("delete from inbox_item");
    // Its chat, as the web app draws it: the hub's orders are nobody's message.
    const facts = [];
    const { sessions: kept } = new Client({ baseUrl: url, headers });
    for await (const fact of kept.attach(brief.session).stream({ follow: false })) facts.push(fact);
    const drawn = conversationOf(facts).messages.map(({ role, parts }) => [
      role,
      parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
    ]);
    assert.deepEqual(drawn, [
      ["user", "My brief for 27 December"],
      ["assistant", "- Two invoices are due\n- Reply to Grace"],
    ]);

    // The queue may give the same tick again: it is thrown away, and nobody pays for a second brief.
    queue.push(tick);
    await until("the repeat to be taken off the queue", () => deleted === 2);
    assert.equal(briefs, 1);
    const occurrences = await db.superuser("select status from schedule_occurrence");
    assert.deepEqual(occurrences, [{ status: "dispatched" }]);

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

    // The way in that wakes the schedules is the hub's own: nobody else may use it.
    const warm = await fetch(`${url}/eve/v1/internal/schedules/warm`, { method: "POST", headers });
    assert.equal(warm.status, 403);
  });
});
