// The whole hub in a real `eve dev`, for what only holds if eve, the hub and the Mac's line meet: AWS, WorkOS,
// memory, the AI gateway and the person's Mac are stand-ins.
import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, conversationOf } from "eve/client";
import { SESSION_COOKIE, sessions } from "#lib/auth.ts";
import type { Down, Seat, Up } from "#lib/mac-link.ts";
import { MEMORY_ID, startAgentCoreMemoryStandIn } from "./agentcore-memory-stand-in.ts";
import { as, freshHubDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const AWS = "ap-south-1:123456789012";
/** The key of the app's run on their Mac. */
export const MAC = "a1".repeat(32);

export type Turn = Extract<Down, { type: "turn" }>;
type Told<Event> = Event extends unknown ? Omit<Event, "turn" | "at" | "n"> : never;
type End = Extract<Up, { type: "end" }>["end"];
export type Clock = {
  ScheduleExpression: string;
  ScheduleExpressionTimezone: string;
  Target: { Input: string };
};

export async function until<T>(
  what: string,
  find: () => Promise<T | undefined | false> | T | undefined | false,
  ms = 30_000,
): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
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

/**
 * A port that a hub has to itself, also while it is built, or down for a moment. The system gives the ports
 * from 32768 on to whoever asks for any, as the other test files do meanwhile, so it is one below those. Each
 * file is a process of its own, whose number keeps two of them apart, each with one more for a hub beside its own.
 */
export async function hubPort(): Promise<string> {
  for (let port = 20_000 + (process.pid % 6_000) * 2; ; port++) {
    const spare = createServer();
    const isFree = await new Promise<boolean>((resolve) => {
      spare.once("error", () => resolve(false));
      spare.listen(port, "127.0.0.1", () => resolve(true));
    });
    await new Promise((resolve) => spare.close(resolve));
    if (isFree) return String(port);
  }
}

/**
 * A hub of its own, not yet started, with one person. `shorter` are the waits to cut, as the file, the words
 * there and what stands in their place: it runs from a copy. `lasts` runs it as in production, built and
 * with its chats in Postgres: under `eve dev` they are gone when it restarts. `more` are settings of its own.
 */
export async function eveHub(
  shorter: [file: string, from: string, to: string][] = [],
  { lasts = false, more = {} }: { lasts?: boolean; more?: NodeJS.ProcessEnv } = {},
) {
  // eve allows one dev server in a folder.
  const folder = mkdtempSync(join(tmpdir(), "eve-hub-"));
  for (const name of ["agent", "skills", "package.json", "tsconfig.json"])
    cpSync(join(ROOT, name), join(folder, name), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(folder, "node_modules"));
  for (const [file, from, to] of shorter) {
    const text = readFileSync(join(folder, file), "utf8");
    assert.equal(text.split(from).length, 2, `${from} in ${file}`);
    writeFileSync(join(folder, file), text.replace(from, to));
  }

  /** The clocks set in EventBridge Scheduler: what each sends the queue. */
  const clocks: Clock[] = [];
  /** What a clock was changed to. */
  const moves: Clock[] = [];
  const stopped: string[] = [];
  const queue: string[] = [];
  let deleted = 0;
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
    else if (request.method === "DELETE" && request.url) stopped.push(request.url);
    else if (request.url?.startsWith("/schedules/")) {
      const to = request.method === "POST" ? clocks : moves;
      to.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      answer = { ScheduleArn: `arn:aws:scheduler:${AWS}:schedule/hub-test/s` };
    }
    response.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
    response.end(JSON.stringify(answer));
  });

  /** All that our cloud's model, which costs money, was asked. */
  const asked: string[] = [];
  /** What its tools answered, as it was told that. */
  const answers: string[] = [];
  // It makes the call that the message has, `CALL{…}END`, or each of several, and is done.
  const gateway = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    asked.push(body);
    const input = /CALL(.*?)END/.exec(body)?.[1]?.replaceAll("\\", "");
    response.writeHead(200, { "content-type": "text/event-stream" });
    const say = (choice: object) =>
      response.write(
        `data: ${JSON.stringify({ id: "c", created: 0, model: "stand-in", choices: [{ index: 0, ...choice }] })}\n\n`,
      );
    if (body.includes('"role":"tool"')) {
      const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
      answers.push(JSON.stringify(messages.filter(({ role }) => role === "tool").at(-1)?.content));
    }
    if (!input || body.includes('"role":"tool"')) {
      say({ delta: { role: "assistant", content: "Done." } });
      say({ delta: {}, finish_reason: "stop" });
    } else {
      const tool_calls = [JSON.parse(input)].flat().map(({ tool, ...one }, index) => ({
        ...{ index, id: `call_${index}`, type: "function" },
        function: { name: tool, arguments: JSON.stringify(one) },
      }));
      say({ delta: { role: "assistant", tool_calls } });
      say({ delta: {}, finish_reason: "tool_calls" });
    }
    response.end("data: [DONE]\n\n");
  });

  const db = await freshHubDatabase();
  const world = new URL(process.env.HUB_TEST_DATABASE_URL ?? "");
  world.pathname = `/${db.name}_world`;
  if (lasts) await db.superuser(`create database ${db.name}_world`);
  const workos = await startWorkosStandIn({ quiet: true });
  const memory = await startAgentCoreMemoryStandIn();
  const [awsUrl, gatewayUrl] = [await listen(aws), await listen(gateway)];
  const sessionSecret = "a test secret that is long enough to use";
  const settings = { clientId: CLIENT_ID, apiKey: API_KEY, apiUrl: workos.url, sessionSecret };
  const at = await workos.sign({ sub: "user_ada", org_id: "org_01HUB", sid: "session_ada" });
  const { cookies } = sessions({ ...settings, webOrigin: WEB, signUpAllow: ["example.com"] });
  const sealed = await cookies.seal("session", { at, rt: "rt_unused", em: "x@example.com" });
  const headers: Record<string, string> = {
    cookie: `${SESSION_COOKIE}=${sealed}`,
    origin: WEB,
    "content-type": "application/json",
  };
  // Known beforehand, as in production: the poller finds its own hub at PORT.
  const PORT = await hubPort();
  const url = `http://127.0.0.1:${PORT}`;
  const env = {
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
    WORKFLOW_POSTGRES_URL: world.href,
    // What a hub that went down was at is taken up so soon.
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "5",
    ...more,
  };
  const run = promisify(execFile);
  const node = (...args: string[]) => run(process.execPath, args, { cwd: folder, env });
  if (lasts) {
    await node("node_modules/eve/bin/eve.js", "build");
    await node("node_modules/@workflow/world-postgres/bin/setup.js");
  }

  /** One process of this hub, not yet started. */
  function processAt(port: string) {
    let eve: ChildProcess | undefined;
    let printed = "";
    const call = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${port}/eve/v1/hub/${path}`, { headers, ...init });
    async function start() {
      printed = "";
      const how = lasts ? ["start", "--host=127.0.0.1"] : ["dev", "--no-ui"];
      const args = ["node_modules/eve/bin/eve.js", ...how, `--port=${port}`];
      // A group of its own, so all of it can be ended.
      eve = spawn(process.execPath, args, {
        ...{ cwd: folder, detached: true, stdio: ["ignore", "pipe", "pipe"] },
        env: { ...env, PORT: port },
      });
      for (const stream of [eve.stdout, eve.stderr])
        stream?.on("data", (data) => {
          printed += data;
        });
      await until("a hub that is ready", () => {
        if (eve?.exitCode !== null) assert.fail(`the hub ended:\n${printed}`);
        return /ready at http|Listening on/.test(printed);
      });
      // Makes the person, who signs in for the first time.
      assert.equal((await call("frame")).status, 200);
    }
    /** At once, as a crash does, or in order, as a deploy does. */
    async function stop(signal: "SIGKILL" | "SIGTERM" = "SIGKILL") {
      if (!eve?.pid || eve.exitCode !== null || eve.signalCode) return;
      const gone = new Promise((resolve) => eve?.once("exit", resolve));
      process.kill(signal === "SIGKILL" ? -eve.pid : eve.pid, signal);
      await gone;
    }
    return { start, stop, call, printed: () => printed };
  }
  const first = processAt(PORT);
  const { start, stop, call } = first;
  let second: ReturnType<typeof processAt> | undefined;

  return {
    db,
    memory,
    clocks,
    moves,
    stopped,
    queue,
    /** How many were taken off the queue for good. */
    deleted: () => deleted,
    asked,
    answers,
    headers,
    url,
    printed: first.printed,
    call,
    /** Another process of the same hub beside it, not yet started: only where the hub `lasts`. */
    async beside() {
      second ??= processAt(await hubPort());
      return second;
    },
    /** Asks the store of eve's own, where the hub `lasts`. */
    world: (sql: string) => as(world.href, async (client) => (await client.query(sql)).rows),
    start,
    stop,
    async close() {
      await stop();
      await second?.stop();
      await workos.close();
      await memory.close();
      for (const server of [aws, gateway]) {
        server.closeAllConnections();
        server.close();
      }
      if (lasts) await db.superuser(`drop database ${db.name}_world with (force)`);
      await db.drop();
      rmSync(folder, { recursive: true, force: true });
    },
    /** What one of the hub's own routes answers. */
    async read<Answer>(path: string): Promise<Answer> {
      const response = await call(path);
      assert.equal(response.status, 200, path);
      return (await response.json()) as Answer;
    },
    post: (path: string, input: object) =>
      call(path, { method: "POST", body: JSON.stringify(input) }),
    /** A message of theirs, from their Mac's window, which `app` has set to our cloud, or from any browser. */
    write(
      session: string | null,
      message: string | readonly object[],
      seat: Seat | "app" | "cloud" = "claude",
      more: Record<string, string> = {},
    ) {
      const here = {
        ...(seat !== "cloud" && { "x-oryxa-mac": MAC }),
        ...(seat !== "cloud" && seat !== "app" && { "x-oryxa-seat": seat }),
        ...more,
      };
      return fetch(`${url}/eve/v1/session${session ? `/${session}` : ""}`, {
        method: "POST",
        headers: { ...headers, ...here },
        body: JSON.stringify({ message }),
      });
    },
    /** What eve keeps of a session, as the web app reads it. */
    async facts(session: string) {
      const facts = [];
      const { sessions: kept } = new Client({ baseUrl: url, headers });
      for await (const fact of kept.attach(session).stream({ follow: false })) facts.push(fact);
      return facts;
    },
    /** A chat as the web app draws it. */
    async drawn(session: string) {
      return conversationOf(await this.facts(session)).messages.map(({ role, parts }) => [
        role,
        parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
      ]);
    },
    /** Their Mac app, open: what it is asked, and what its Claude or Codex says to that. */
    async macOn(key = MAC, reminds = false, looks = false) {
      const more = {
        ...{ ...headers, "x-oryxa-mac": key, "x-oryxa-can": "browse" },
        ...(reminds && { "x-oryxa-reminder": "notice" }),
        ...(looks && { "x-oryxa-only": "hub" }),
      };
      const line = new AbortController();
      const link = { headers: more, signal: line.signal };
      const { status, body } = await fetch(`${url}/eve/v1/hub/mac/link`, link);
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
      const turns = () => downs.filter((down) => down.type === "turn");
      const taken = new Set<Turn>();
      const left = () => turns().filter((turn) => !taken.has(turn));
      /** All that is told of one step, in order; `from` counts what was told of it before. */
      const tell = async (step: { turn: string; at: number }, events: Told<Up>[], from = 1) => {
        const { turn, at } = step;
        const all = events.map((event, index) => ({ turn, at, n: from + index, ...event }));
        const init = { method: "POST", headers: more, body: JSON.stringify({ events: all }) };
        return (await fetch(`${url}/eve/v1/hub/mac/events`, init)).status;
      };
      return {
        downs,
        turns,
        tell,
        /** The next that it is asked to begin which nobody took yet, or the next such one: others stay. */
        async next(what: string, ms?: number, isIt: (turn: Turn) => boolean = () => true) {
          const turn = await until(what, () => left().find(isIt), ms);
          taken.add(turn);
          return turn;
        },
        /** How many it was asked to begin which nobody took. */
        left: () => left().length,
        /** Takes all that it was asked so far. */
        takeAll() {
          for (const turn of left()) taken.add(turn);
        },
        /** All it says to a step, or with no `end` its beginning. */
        async say(
          step: { turn: string; at: number },
          text: string,
          end: End | null = "done",
          from = 1,
        ) {
          const events: Told<Up>[] = [{ type: "text", text }];
          if (end) events.push({ type: "end", end });
          assert.equal(await tell(step, events, from), 200);
        },
        /** What its Browser shows for a step that it was sent. */
        async shows(id: string, address: string) {
          const page = { url: address, title: "A page", text: "Hello", truncated: false };
          const init = { method: "POST", headers: more, body: JSON.stringify({ id, page }) };
          assert.equal((await fetch(`${url}/eve/v1/hub/mac/page`, init)).status, 200);
        },
        async leave() {
          line.abort();
          await reading;
        },
      };
    },
  };
}
export type EveHub = Awaited<ReturnType<typeof eveHub>>;
