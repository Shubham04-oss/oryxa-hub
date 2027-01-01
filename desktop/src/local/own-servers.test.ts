import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname } from "node:path";
import { afterEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { MAY_HAVE_RUN } from "../../../agent/lib/about.ts";
import { shellValues } from "./common.ts";
import { standIn } from "./own-servers.stand-in.ts";
import { type OwnServer, ownServers } from "./own-servers.ts";

const program = fileURLToPath(new URL("./own-servers.stand-in.ts", import.meta.url));
const notRun = { output: "This action was not run.", isError: true };
const unknown = { output: MAY_HAVE_RUN, isError: true };
const signal = new AbortController().signal;
/** As settings name a variable of the shell's. */
const named = (name: string) => `\${${name}}`;

describe("the person's own MCP servers", () => {
  const open: { close: () => void }[] = [];
  const listening: HttpServer[] = [];
  afterEach(() => {
    for (const one of open.splice(0)) one.close();
    for (const one of listening.splice(0)) {
      one.closeAllConnections();
      one.close();
    }
  });

  const stdio = (more: Partial<Extract<OwnServer, { command: string }>> = {}): OwnServer => ({
    ...{ type: "stdio", command: process.execPath, args: [program], ...more },
  });
  function setUp(servers: Record<string, OwnServer>, waits = {}, folder = "/the/workspace") {
    const asked: (readonly string[])[] = [];
    const all = ownServers({
      folder: () => folder,
      path: async () => "/the/persons/bin:/usr/bin",
      async valuesOf(names) {
        asked.push(names);
        return new Map(Object.entries({ CITY: "Pune", EMPTY: "" }));
      },
      toJpeg: (data) => Buffer.from(`JPEG of ${data}`),
      waits,
    });
    open.push(all);
    const its = (name: string) => servers[name] ?? assert.fail(name);
    /** As own-tools.ts asks them, with the settings as they are now. */
    const own = {
      close: all.close,
      tools: (name: string, signal: AbortSignal) => all.tools(name, its(name), signal),
      call: (name: string, tool: string, input: unknown, signal: AbortSignal) =>
        all.call(name, its(name), tool, input, signal),
    };
    /** What the server says of itself: its input, environment, process and folder. */
    const where = async (name = "one", input = {}) =>
      JSON.parse((await own.call(name, "where", input, signal)).output);
    return { own, servers, asked, where };
  }

  test("one is started at its first use, once for all, and its tools are listed whole", async () => {
    const { own, where } = setUp({ one: stdio() });
    const [tools, a, b] = await Promise.all([own.tools("one", signal), where(), where()]);
    assert.deepEqual(
      tools.map(({ name }) => name),
      ["where", "long", "slow", "crash", "picture", "fails", "refuses", "more", "odd"],
    );
    assert.deepEqual(tools[0], {
      ...{ name: "where", description: "Does where", inputSchema: { type: "object" } },
      readOnlyHint: true,
    });
    assert.equal(tools[1]?.readOnlyHint, false);
    assert.equal(a.pid, b.pid);
    // The stand-in also has one whose name would read as another's.
    assert.ok(tools.every(({ name }) => !name.includes("\u202e")));
  });

  test("it has the person's own PATH and what its settings name, and nothing of the app's", async () => {
    process.env.OF_THE_APP = "secret";
    const { where } = setUp({ one: stdio({ env: { KEY: "k" } }) });
    const { env, cwd } = await where();
    delete process.env.OF_THE_APP;
    assert.deepEqual([env.PATH, env.KEY], ["/the/persons/bin:/usr/bin", "k"]);
    assert.equal(env.HOME, process.env.HOME);
    assert.equal(env.OF_THE_APP, undefined);
    // Not in the workspace: `npx` runs what it finds there, and the agent can write it.
    assert.equal(cwd, homedir());
    const placed = setUp({ one: stdio({ cwd: realpathSync(tmpdir()) }) });
    assert.equal((await placed.where()).cwd, realpathSync(tmpdir()));
  });

  test("one that runs from the workspace is not started: the agent could have written it", async () => {
    const inArgs = setUp({ one: stdio() }, {}, dirname(program)).own;
    const env = { NODE_OPTIONS: "--require /the/workspace/first.cjs" };
    const inEnv = setUp({ one: stdio({ env }) }).own;
    // `npx` runs what it finds in its folder, and `node` a file that is named from there.
    const within = setUp({ one: stdio({ cwd: "/the/workspace" }) }).own;
    const beside = setUp({ one: stdio({ args: ["workspace/it.js"], cwd: "/the" }) }).own;
    for (const own of [inArgs, inEnv, within, beside]) {
      const { output, isError } = await own.call("one", "where", {}, signal);
      assert.match(output, /^"one" runs from the folder that you work in/);
      assert.equal(isError, true);
      await assert.rejects(own.tools("one", signal), /the folder that you work in/);
    }
  });

  test("names of the shell's are filled in, and one that is missing is told by its name alone", async () => {
    const cursors = [named("env:CITY"), named("userHome")];
    const args = [program, named("CITY"), named("NOWHERE:-over there"), named("EMPTY"), "$CITY"];
    args.push(...cursors);
    const { own, asked, where, servers } = setUp({
      one: stdio({ args, env: { AT: `in ${named("CITY")}` } }),
    });
    const it = await where();
    assert.deepEqual(it.args.slice(2), ["Pune", "over there", "", "$CITY", "Pune", homedir()]);
    assert.equal(it.env.AT, "in Pune");
    assert.deepEqual([...(asked[0] ?? [])].sort(), ["CITY", "EMPTY", "NOWHERE", "userHome"]);
    servers.two = stdio({ env: { KEY: named("MY_KEY") } });
    const told = await own.call("two", "where", {}, signal);
    assert.match(told.output, /MY_KEY/);
    assert.equal(told.isError, true);
  });

  test("a name that its own settings set is its own to fill in, and one that may be unset is left out", async () => {
    // As `mcp-remote` documents it, so that the key is in no list of programs.
    const { where } = setUp({
      one: stdio({
        args: [program, `Authorization:${named("KEY")}`, named("env:CITY")],
        env: {
          ...{ KEY: `Bearer ${named("CITY")}`, CITY: "Mysuru", BLANK: "" },
          ...{ GONE: named("NOWHERE:-"), THERE: named("CITY:-") },
        },
      }),
    });
    const { args, env } = await where();
    // Cursor's own way names the shell's, whatever the program has.
    assert.deepEqual(args.slice(2), [`Authorization:${named("KEY")}`, "Pune"]);
    assert.deepEqual([env.KEY, env.THERE, env.BLANK], ["Bearer Pune", "Pune", ""]);
    assert.ok(!("GONE" in env));
  });

  test("the shell is asked for those names alone, whatever it prints first", async () => {
    const env = { ...process.env, SHELL: "/bin/bash", ORYXA_A: "one\ntwo", ORYXA_B: "" };
    const got = await shellValues(env, ["ORYXA_A", "ORYXA_B", "ORYXA_C"]);
    assert.deepEqual(
      [...got],
      [
        ["ORYXA_A", "one\ntwo"],
        ["ORYXA_B", ""],
      ],
    );
  });

  test("what goes in is what the tool gets, and what it says comes back in words", async () => {
    const { own, where } = setUp({ one: stdio() });
    const input = { query: "select 1", deep: { list: [1, null] } };
    assert.deepEqual((await where("one", input)).input, input);
    const say = (tool: string) => own.call("one", tool, {}, signal);
    assert.deepEqual(await say("fails"), { output: "No such table.", isError: true });
    const refused = await say("refuses");
    assert.match(refused.output, /There is no such city\./);
    assert.equal(refused.isError, true);
    assert.deepEqual(await say("odd"), { output: '{"rows":3}', isError: false });
    assert.deepEqual(await say("picture"), {
      output: "(Another picture is left out.)\na.txt: file:///a.txt\nwhat b says",
      isError: false,
      picture: Buffer.from("JPEG of PNG").toString("base64"),
    });
    const long = await say("long");
    assert.ok(long.output.length < 40_100);
    assert.match(long.output, /x\n\(The rest is left out: 50000 characters in all\.\)$/);
  });

  test("a server or a tool that is not there is said so, and nothing runs", async () => {
    const { own } = setUp({ one: stdio() });
    assert.deepEqual(await own.call("one", "drop", {}, signal), {
      output: '"one" has no tool named "drop".',
      isError: true,
    });
  });

  test("its list is read again once it says that it changed", async () => {
    const { own } = setUp({ one: stdio() });
    await own.call("one", "more", {}, signal);
    const names = (await own.tools("one", signal)).map(({ name }) => name);
    assert.ok(names.includes("newest"));
  });

  test("one that is slow to start, or can't, is given up and may start at the next use", async () => {
    const { own, servers } = setUp(
      { one: stdio({ env: { SLOW_START: "60000" } }) },
      { start: 300 },
    );
    const late = await own.call("one", "where", {}, signal);
    assert.deepEqual(late, { output: '"one" did not start in time.', isError: true });
    servers.one = stdio();
    servers.gone = stdio({ command: "no-such-program" });
    assert.match(
      (await own.call("gone", "where", {}, signal)).output,
      /no-such-program.*not found/,
    );
    // It answers nothing at all, and ends.
    servers.ends = stdio({ args: ["-e", ""] });
    assert.match((await own.call("ends", "where", {}, signal)).output, /"ends" did not start/);
  });

  test("one that ends in the middle of a call may have done it, and is started again at the next", async () => {
    const { own, where } = setUp({ one: stdio() });
    const first = await where();
    assert.deepEqual(await own.call("one", "crash", {}, signal), unknown);
    assert.notEqual((await where()).pid, first.pid);
  });

  test("a call ends with its time, or with the reply, and may have run", async () => {
    const { own, servers } = setUp({ one: stdio() }, { call: 300 });
    assert.deepEqual(await own.call("one", "slow", { ms: 60_000 }, signal), unknown);
    // Its settings may give it longer.
    servers.one = stdio({ timeout: 20_000 });
    const slow = await own.call("one", "slow", { ms: 600 }, signal);
    assert.deepEqual(slow, { output: "at last", isError: false });
    const stopped = new AbortController();
    const cut = own.call("one", "slow", { ms: 60_000 }, stopped.signal);
    setTimeout(() => stopped.abort(), 100);
    assert.deepEqual(await cut, unknown);
  });

  test("stopped before it was sent, nothing ran, and others go on waiting for the same start", async () => {
    const { own } = setUp({ one: stdio({ env: { SLOW_START: "300" } }) });
    const stopped = new AbortController();
    const [cut, other] = [
      own.call("one", "where", {}, stopped.signal),
      own.call("one", "odd", {}, signal),
    ];
    stopped.abort();
    assert.deepEqual(await cut, notRun);
    assert.equal((await other).isError, false);
    assert.deepEqual(await own.call("one", "odd", {}, stopped.signal), notRun);
  });

  const isThere = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const gone = async (pid: number, within = 3_000) => {
    for (let n = 0; n < within / 30 && isThere(pid); n++)
      await new Promise((r) => setTimeout(r, 30));
    return !isThere(pid);
  };

  test("it ends some time after its last use, never in the middle of one", async () => {
    const { own, where } = setUp({ one: stdio() }, { idle: 250 });
    const { pid } = await where();
    // Two at once, of which one is soon done.
    const [slow] = await Promise.all([own.call("one", "slow", { ms: 600 }, signal), where()]);
    assert.equal(slow.output, "at last");
    assert.equal((await where()).pid, pid);
    assert.ok(await gone(pid));
  });

  test("with other settings it is started anew, and the old one ends", async () => {
    const { servers, where } = setUp({ one: stdio() });
    const { pid } = await where();
    servers.one = stdio({ env: { KEY: "new" } });
    assert.equal((await where()).env.KEY, "new");
    assert.ok(await gone(pid));
  });

  test("they all end with the app, which waits for none that would rather stay", async () => {
    const { own, where } = setUp({ one: stdio({ env: { STAYS: "1" } }) });
    const { pid } = await where();
    own.close();
    // The SDK gives it two seconds, in which the app is gone.
    assert.ok(await gone(pid, 1_000));
  });

  async function listen(http: HttpServer) {
    listening.push(http);
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  }

  /** The same server on the web, which wants a key. */
  async function onTheWeb() {
    const sessions = new Map<string, StreamableHTTPServerTransport>();
    const state = { key: "Bearer Pune", fails: 0, forgetsAt: 0 };
    let posts = 0;
    const http = createServer(async (request, out) => {
      if (request.headers.authorization !== state.key) return void out.writeHead(401).end();
      if (state.fails) return void out.writeHead(state.fails).end("secret words");
      const id = request.headers["mcp-session-id"] as string | undefined;
      if (id && request.method === "POST" && ++posts === state.forgetsAt) sessions.clear();
      let transport = id ? sessions.get(id) : undefined;
      if (id && !transport) return void out.writeHead(404).end();
      if (!transport) {
        const fresh: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: (id) => void sessions.set(id, fresh),
        });
        await standIn().connect(fresh as Parameters<ReturnType<typeof standIn>["connect"]>[0]);
        transport = fresh;
      }
      await transport.handleRequest(request, out);
    });
    return { url: await listen(http), sessions, state };
  }

  test("one on the web gets the key of its settings, and a sign-in that it wants is said", async () => {
    const { url, state } = await onTheWeb();
    const headers = { Authorization: `Bearer ${named("CITY")}` };
    const { own, servers } = setUp({ web: { type: "http", url, headers } });
    const answer = { output: '{"rows":3}', isError: false };
    assert.deepEqual(await own.call("web", "odd", {}, signal), answer);
    servers.bare = { type: "http", url };
    const refused = await own.call("bare", "odd", {}, signal);
    assert.match(refused.output, /"bare" wants a sign-in/);
    // What it says of a fault may hold an address or a key.
    state.fails = 500;
    servers.down = { type: "http", url, headers };
    const down = () => own.call("down", "odd", {}, signal);
    assert.deepEqual(await down(), { output: '"down" did not start.', isError: true });
    state.fails = 0;
    assert.deepEqual(await down(), answer);
  });

  test("one of the older kind on the web gets its key too", async () => {
    let line: SSEServerTransport | undefined;
    const http = createServer(async (request, out) => {
      if (request.headers.authorization !== "Bearer Pune") return void out.writeHead(401).end();
      if (request.method === "POST") return void line?.handlePostMessage(request, out);
      line = new SSEServerTransport("/say", out);
      await standIn().connect(line);
    });
    const headers = { Authorization: `Bearer ${named("CITY")}` };
    const url = await listen(http);
    const { own } = setUp({ old: { type: "sse", url, headers }, bare: { type: "sse", url } });
    assert.equal((await own.call("old", "odd", {}, signal)).output, '{"rows":3}');
    assert.match((await own.call("bare", "odd", {}, signal)).output, /"bare" wants a sign-in/);
  });

  test("one on the web that forgot the session did not run the call, and the next begins a new one", async () => {
    const { url, sessions, state } = await onTheWeb();
    const headers = { Authorization: "Bearer Pune" };
    const { own } = setUp({ web: { type: "http", url, headers } });
    const odd = () => own.call("web", "odd", {}, signal);
    assert.equal((await odd()).isError, false);
    sessions.clear();
    assert.deepEqual(await odd(), notRun);
    assert.equal((await odd()).isError, false);
    state.fails = 502;
    assert.deepEqual(await odd(), unknown);
  });

  test("one on the web that forgot the session before it was asked for its list is not stuck", async () => {
    const { url, state } = await onTheWeb();
    const headers = { Authorization: "Bearer Pune" };
    const { own } = setUp({ web: { type: "http", url, headers } });
    state.forgetsAt = 2;
    assert.equal((await own.call("web", "odd", {}, signal)).output, '"web" did not start.');
    assert.equal((await own.call("web", "odd", {}, signal)).isError, false);
  });
});
