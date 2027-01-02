// The hub killed in the middle of a reply, as a deploy may do, and started again: a real build of it on
// the Postgres store, as in production, since `eve dev` keeps its conversations in memory. Only WorkOS and
// the AI gateway are stand-ins.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "eve/client";
import pg from "pg";
import { SESSION_COOKIE, sessions } from "#lib/auth.ts";
import { hubPort } from "./eve-hub.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EVE = "node_modules/eve/bin/eve.js";

async function until<T>(what: string, find: () => Promise<T | undefined> | T | undefined) {
  for (let n = 0; n < 600; n++) {
    const found = await find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return assert.fail(`never: ${what}`);
}

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

describe("a hub that is started again", needsDatabase, () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-restart-"));
  let db: HubDatabase;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let eve: ChildProcess | undefined;
  let env: NodeJS.ProcessEnv;
  let headers: Record<string, string>;
  let url = "";
  /** What the model was asked. It answers only what has "Again" in it, and nothing while it `hangs`. */
  const asked: string[] = [];
  let hangs = false;
  const gateway = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const words = Buffer.concat(chunks).toString("utf8");
    asked.push(words);
    if (hangs || !words.includes("Again")) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const [delta, finish_reason] = [{ role: "assistant", content: "Yes." }, "stop"];
    const choices = [{ index: 0, delta, finish_reason }];
    const answer = { id: "c", created: 0, model: "stand-in", choices };
    response.end(`data: ${JSON.stringify(answer)}\n\ndata: [DONE]\n\n`);
  });

  const hub = (method: string, path: string, body?: object, more = {}, at = url) =>
    fetch(`${at}/eve/v1/${path}`, {
      method,
      headers: { ...headers, "content-type": "application/json", ...more },
      body: body && JSON.stringify(body),
    });

  /** A copy of the hub at this address. */
  async function copyAt(at: string) {
    let said = "";
    // A group of its own, so all of it can be ended.
    const copy = spawn(process.execPath, [EVE, "start", "--host", "127.0.0.1"], {
      ...{ cwd: folder, detached: true, stdio: ["ignore", "pipe", "pipe"] },
      env: { ...env, PORT: new URL(at).port },
    });
    for (const stream of [copy.stdout, copy.stderr])
      stream?.on("data", (data) => {
        said += data;
      });
    await until("a hub that answers", () => {
      if (copy.exitCode !== null) assert.fail(`the hub ended:\n${said}`);
      return hub("GET", "hub/frame", undefined, {}, at).then(
        ({ ok }) => ok || undefined,
        () => undefined,
      );
    });
    return copy;
  }
  async function start() {
    eve = await copyAt(url);
  }
  async function kill(copy = eve) {
    if (!copy?.pid || copy.exitCode !== null) return;
    const gone = new Promise((resolve) => copy.once("exit", resolve));
    process.kill(-copy.pid, "SIGKILL");
    await gone;
  }
  /** What an upgrade comes to: eve goes on with no session that another version of it began. */
  async function upgrade() {
    await kill();
    const store = new pg.Client(env.WORKFLOW_POSTGRES_URL);
    await store.connect();
    const older = JSON.stringify({ "$eve.version": "1.0.0" });
    await store.query("update workflow.workflow_runs set attributes = attributes || $1", [older]);
    await store.end();
    await start();
  }

  before(async () => {
    for (const name of ["agent", "package.json", "tsconfig.json"])
      cpSync(join(ROOT, name), join(folder, name), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(folder, "node_modules"));
    execFileSync(process.execPath, [EVE, "build"], { cwd: folder, stdio: "pipe" });
    db = await freshHubDatabase();
    await db.superuser(`create database ${db.name}_eve owner hub_eve`);
    workos = await startWorkosStandIn({ quiet: true });
    const sessionSecret = "a test secret that is long enough to use";
    const settings = { clientId: CLIENT_ID, apiKey: API_KEY, apiUrl: workos.url, sessionSecret };
    const at = await workos.sign({ sub: "user_ada", org_id: "org_01RESTART", sid: "session_ada" });
    const { cookies } = sessions({ ...settings, webOrigin: WEB, signUpAllow: ["example.com"] });
    const sealed = await cookies.seal("session", { at, rt: "rt_unused", em: "x@example.com" });
    headers = { cookie: `${SESSION_COOKIE}=${sealed}`, origin: WEB };
    url = `http://127.0.0.1:${await hubPort()}`;
    env = {
      ...process.env,
      EVE_TELEMETRY_DISABLED: "1",
      WORKFLOW_POSTGRES_URL: `${db.url("hub_eve")}_eve`,
      // How long what the killed one held stays held.
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "3",
      HUB_DATABASE_URL: db.url("hub_app"),
      WORKOS_CLIENT_ID: CLIENT_ID,
      WORKOS_API_KEY: API_KEY,
      WORKOS_API_URL: workos.url,
      HUB_SESSION_SECRET: sessionSecret,
      HUB_WEB_ORIGIN: WEB,
      HUB_SIGNUP_ALLOW: "example.com",
      HUB_MODEL: "dynamic/any-route",
      HUB_MODEL_CONTEXT_TOKENS: "128000",
      HUB_AI_GATEWAY_URL: `http://127.0.0.1:${await listen(gateway)}/compat`,
      HUB_AI_GATEWAY_KEY: "none",
    };
    const setup = "node_modules/@workflow/world-postgres/bin/setup.js";
    execFileSync(process.execPath, [setup], { cwd: folder, env, stdio: "pipe" });
    await start();
  });
  after(async () => {
    await kill();
    await workos?.close();
    gateway.closeAllConnections();
    gateway.close();
    await db?.superuser(`drop database if exists ${db.name}_eve with (force)`);
    await db?.drop();
    rmSync(folder, { recursive: true, force: true });
  });

  test("tells an agent again what teammates said, where the reply it cut off is then stopped", async () => {
    const [ada] = await db.superuser<{ id: string; org: string }>(
      "select id, org_id as org from person",
    );
    const { id, org } = ada ?? assert.fail("nobody signed in");
    const [ben, shared, chat] = [randomUUID(), randomUUID(), randomUUID()];
    await hub("PUT", `hub/conversations/${chat}`, { title: "The launch" });
    await db.superuser(`
      insert into person (id, org_id, display_name) values ('${ben}', '${org}', 'Ben');
      insert into shared_chat (org_id, id, title, started_by)
        values ('${org}', '${shared}', 'The launch', '${id}');
      insert into shared_chat_member (org_id, chat_id, person_id)
        values ('${org}', '${shared}', '${id}'), ('${org}', '${shared}', '${ben}');
      insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
        values ('${org}', '${shared}', '${id}', '${chat}');
      insert into shared_chat_message (org_id, chat_id, n, key, person_id, by_agent, text)
        values ('${org}', '${shared}', 1, '1', '${ben}', false, 'On the 14th')`);

    const began = await hub("POST", "session", { message: "When?" }, { "x-oryxa-chat": chat });
    const { sessionId } = (await began.json()) as { sessionId: string };
    await until("the model", () => asked.length > 0 || undefined);
    assert.match(asked[0] ?? "", /On the 14th/);
    await kill();
    await start();
    assert.equal((await hub("POST", `session/${sessionId}/cancel`, {})).ok, true);
    const session = new Client({ baseUrl: url, headers }).sessions.attach(sessionId);
    for await (const { type } of session.stream()) if (type === "turn.settled") break;
    // eve keeps the message of a step that it never finished, and not what came with it.
    assert.equal((await hub("POST", `session/${sessionId}`, { message: "Again" })).status, 202);
    const again = await until("the model again", () => asked.find((one) => one.includes("Again")));
    assert.match(again, /On the 14th/);
  });

  test("the main chat goes on once eve is upgraded, and its next session knows what was said", async () => {
    type Main = { id: string; session: string; earlier: string[] };
    const main = async (body: object) =>
      ((await (await hub("POST", "hub/main", body)).json()) as { conversation: Main }).conversation;
    const { id, session } = await main({});
    const turns = new Map<string, number>();
    const say = async (to: string, message: string) => {
      const had = asked.length;
      assert.equal((await hub("POST", `session/${to}`, { message })).status, 202);
      const chat = new Client({ baseUrl: url, headers }).sessions.attach(to);
      const words = await until("the model", () => asked[had]);
      // Until this one is over, and not only the one before it.
      let left = (turns.get(to) ?? 0) + 1;
      turns.set(to, left);
      for await (const { type } of chat.stream())
        if (type === "turn.settled" && --left === 0) return words;
    };
    await say(session, "Again: my cat is called Fig");
    await upgrade();
    const refused = await hub("POST", `session/${session}`, { message: "Again?" });
    const { code } = (await refused.json()) as { code: string };
    assert.deepEqual([refused.status, code], [409, "session_stranded"]);

    const [next, same] = await Promise.all([main({ over: session }), main({ over: session })]);
    assert.deepEqual(same, next);
    assert.deepEqual([next.id, next.earlier], [id, [session]]);
    assert.notEqual(next.session, session);
    // The page still shows them the one before.
    const before = new Client({ baseUrl: url, headers }).sessions.attach(session);
    const shown: string[] = [];
    for await (const event of before.stream({ follow: false })) shown.push(JSON.stringify(event));
    assert.match(shown.join("\n"), /my cat is called Fig/);
    const first = (await say(next.session, "Again: what is my cat called?")) ?? "";
    assert.match(first, /From earlier in this same chat\..*my cat is called Fig.*Yes\./);
    assert.ok(first.indexOf("Fig") < first.indexOf("what is my cat called?"));
    const second = (await say(next.session, "Again, please")) ?? "";
    assert.equal(second.split("my cat is called Fig").length, 2, "told once");
  });

  test("an agent goes on in a shared chat once eve is upgraded, in one session for two copies of the hub", async () => {
    const [ada] = await db.superuser<{ id: string; org: string }>(
      "select id, org_id as org from person",
    );
    const { id, org } = ada ?? assert.fail("nobody signed in");
    const [ben, shared, chat] = [randomUUID(), randomUUID(), randomUUID()];
    await hub("PUT", `hub/conversations/${chat}`, { title: "The launch" });
    const says = (n: number, text: string) =>
      db.superuser(`
        insert into shared_chat_message (org_id, chat_id, n, key, person_id, by_agent, text)
          values ('${org}', '${shared}', ${n}, '${n}', '${ben}', false, '${text}');
        update shared_chat set last_n = ${n} where id = '${shared}'`);
    await db.superuser(`
      insert into person (id, org_id, display_name) values ('${ben}', '${org}', 'Ben');
      insert into shared_chat (org_id, id, title, started_by)
        values ('${org}', '${shared}', 'The launch', '${id}');
      insert into shared_chat_member (org_id, chat_id, person_id)
        values ('${org}', '${shared}', '${id}'), ('${org}', '${shared}', '${ben}');
      insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
        values ('${org}', '${shared}', '${id}', '${chat}')`);
    await says(1, "On the 14th");
    const inChat = { "x-oryxa-chat": chat };
    const began = await hub("POST", "session", { message: "Again: answer Ben" }, inChat);
    const { sessionId: before } = (await began.json()) as { sessionId: string };
    const client = new Client({ baseUrl: url, headers });
    for await (const { type } of client.sessions.attach(before).stream())
      if (type === "turn.settled") break;
    await says(2, "Or on the 20th");
    hangs = true;
    await hub("POST", `session/${before}`, { message: "And now?" }, inChat);
    const agent = async () =>
      (
        await db.superuser<{ read_to: number }>(
          `select read_to from shared_chat_agent where chat_id = '${shared}'`,
        )
      )[0]?.read_to;
    await until("it has heard that", async () => (await agent()) === 2 || undefined);

    env.HUB_SHARED_CHAT_ORGS = org;
    await upgrade();
    hangs = false;
    const second = `http://127.0.0.1:${await hubPort()}`;
    const copy = await copyAt(second);
    try {
      type Chat = { session: string; past: string[] };
      const open = async (at: string) => {
        const read = await hub("GET", `hub/conversations/${chat}`, undefined, {}, at);
        return ((await read.json()) as { conversation: Chat }).conversation;
      };
      const [one, other] = await Promise.all([open(url), open(second)]);
      assert.deepEqual(other, one);
      assert.deepEqual(one.past, [before]);
      assert.notEqual(one.session, before);
      assert.equal(await agent(), 1, "what it was being told is new again");

      const send = async (at: string, words: string) => {
        const answer = { conversation: chat, turn: "turn_0", words };
        const sent = await hub("POST", `hub/shared/${shared}/answers`, answer, {}, at);
        return { status: sent.status, n: ((await sent.json()) as { n?: number }).n };
      };
      assert.equal((await send(url, "No.")).status, 409);
      const sent = { status: 200, n: 3 };
      assert.deepEqual(await Promise.all([send(url, "Yes."), send(second, "Yes.")]), [sent, sent]);

      const went = { message: "Again: what did he say?" };
      assert.equal((await hub("POST", `session/${one.session}`, went, inChat)).status, 202);
      const words = await until("the model", () =>
        asked.find((one) => one.includes("what did he say?")),
      );
      assert.match(words, /From earlier in this same chat\..*answer Ben.*Yes\./);
      assert.match(words, /Or on the 20th/);
      assert.doesNotMatch(words, /On the 14th/, "that it had heard");
      const stands = await until("the next answer", async () => {
        const read = await hub("GET", `hub/shared/${shared}/agent`);
        const { agent } = (await read.json()) as { agent: { state: string; turn?: string } };
        return agent.state === "draft" ? agent : undefined;
      });
      assert.equal(stands.turn, "turn_0.1");
    } finally {
      await kill(copy);
    }
  });
});
