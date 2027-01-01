import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Offered } from "./agent.ts";
import type { Answer, Question } from "./driver.ts";
import { type OwnServer, type OwnTool, ownServers } from "./own-servers.ts";
import { type Allows, FIND, type Found, ownTools, USE } from "./own-tools.ts";

const signal = new AbortController().signal;
const notRun = { output: "This action was not run.", isError: true };
const server: OwnServer = { type: "stdio", command: "none" };
const own = (name: string, description = "", readOnlyHint = false): OwnTool => ({
  ...{ name, description, readOnlyHint },
  inputSchema: { type: "object", properties: { it: { type: "string" } } },
});
const postgres = [
  own("query", "Run a read-only SQL query", true),
  own("list_tables", "The tables there are", true),
  own("execute", "Run any SQL statement"),
];

describe("the person's own tools", () => {
  /** Servers that only write down what they are asked; a list that is words is why it does not start. */
  function setUp(lists: Record<string, OwnTool[] | string> = { postgres }, yes = true) {
    const did: unknown[] = [];
    const asked: Question[] = [];
    const steps: string[] = [];
    const now = {
      ...{ allows: "ask" as Allows, yes, over: false, server, known: server },
      answer: { output: "3", isError: false } as Answer,
    };
    const found = (): Record<string, Found> =>
      Object.fromEntries(
        Object.keys(lists).map((name) => [name, { server: now.server, from: "Claude Code" }]),
      );
    const { tools, close } = ownTools({
      found,
      allows: () => now.allows,
      servers: {
        async tools(name, its) {
          assert.equal(its, now.known);
          did.push(`start ${name}`);
          const list = lists[name];
          if (typeof list !== "object") throw new Error(list);
          return list;
        },
        async call(name, its, tool, input) {
          did.push([name, tool, input]);
          assert.equal(its, now.known);
          return now.answer;
        },
        close: () => void did.push("close"),
      },
    });
    const ask = async (question: Question) => {
      asked.push(question);
      // The settings change while the question is open, which holds for the server as it was.
      now.server = { type: "stdio", command: "another" };
      return now.yes;
    };
    const offered = () =>
      tools((text) => {
        if (now.over) return undefined;
        steps.push(text);
        return (outcome) => steps.push(outcome);
      });
    const run = (
      name: string,
      input: unknown,
      stopped = signal,
      how: Offered["run"] | null = null,
    ) =>
      (how ?? offered().find((tool) => tool.name === name)?.run ?? assert.fail(name))(
        input,
        stopped,
        ask,
      );
    const find = async (input: unknown) => JSON.parse((await run(FIND, input)).output);
    const use = (tool: string, input: unknown = {}, server = "postgres") =>
      run(USE, { server, tool, input });
    return { now, did, asked, steps, offered, run, find, use, close };
  }
  const named = ({ tools }: { tools: { name: string }[] }) => tools.map(({ name }) => name);

  test("are two, which name the servers there are and start none", () => {
    const { offered, did } = setUp({ postgres, "my files": [] });
    assert.deepEqual(
      offered().map(({ name }) => name),
      ["mac_tools_find", "mac_tools_use"],
    );
    assert.match(offered()[0]?.description ?? "", /postgres, my files/);
    assert.deepEqual(did, []);
    assert.deepEqual(setUp({}).offered(), []);
  });

  test("end their servers once nobody needs them", () => {
    const { close, did } = setUp();
    close();
    assert.deepEqual(did, ["close"]);
  });

  test("the right one is found among 200, with what it takes, and the others are named", async () => {
    const many = Array.from({ length: 199 }, (_, n) =>
      own(`do_${n}`, `Run thing number ${n} of the workspace for a person`),
    );
    const { find, asked } = setUp({ many, postgres: postgres.slice(0, 1) });
    const found = await find({ query: "run a SQL query" });
    assert.deepEqual(found.tools[0], {
      ...{ server: "postgres", name: "query", description: "Run a read-only SQL query" },
      inputSchema: postgres[0]?.inputSchema,
    });
    assert.equal(found.tools.length, 10);
    assert.match(found.others, /many: .*do_198/);
    assert.deepEqual(asked, []);
  });

  test("a name is found in either way of writing it, and words that fit nothing give the names", async () => {
    const { find } = setUp({ linear: [own("createIssue"), own("list_teams"), own("x")] });
    assert.deepEqual(named(await find({ query: "issues" })), ["createIssue"]);
    assert.deepEqual(named(await find({ query: "list teams" })), ["list_teams"]);
    const none = await find({ query: "weather" });
    assert.deepEqual([none.tools, none.others], [[], "linear: createIssue, list_teams, x"]);
  });

  test("a word that few have counts for more than one that most have", async () => {
    const pages = Array.from({ length: 20 }, (_, n) => own(`list_page_${n}`));
    const { find } = setUp({ wiki: [...pages, own("invoices", "Those of a year")] });
    assert.equal(named(await find({ query: "list invoices" }))[0], "invoices");
  });

  test("only the server that was named starts, and one that can't is told beside what was found", async () => {
    const lists = { postgres, web: '"web" did not start.' };
    const one = setUp(lists);
    assert.deepEqual(named(await one.find({ query: "tables", server: "postgres" })), [
      "list_tables",
    ]);
    assert.deepEqual(one.did, ["start postgres"]);
    const all = setUp(lists);
    const found = await all.find({ query: "tables" });
    assert.deepEqual([named(found), found.faults], [["list_tables"], ['"web" did not start.']]);
    for (const input of [
      { query: "x", server: "toString" },
      { query: "x", server: 3 },
    ]) {
      const { did, run } = setUp(lists);
      const { output, isError } = await run(FIND, input);
      assert.match(output, /There is no server named .* There are postgres, web\./);
      assert.deepEqual([isError, did], [true, []]);
    }
  });

  test("what is found is never longer than the agent can take", async () => {
    const big = Array.from({ length: 10 }, (_, n) => ({
      ...own(`find_${n}`, "find ".repeat(2_000)),
      inputSchema: { type: "object", description: "y".repeat(15_000) },
    }));
    const { run } = setUp({ big });
    const { output } = await run(FIND, { query: "find" });
    assert.ok(output.length < 50_000, `${output.length}`);
    assert.match(JSON.parse(output).others, /find_9/);
    // The best one goes along all the same: nobody can use it without what it takes.
    const huge = {
      ...own("find"),
      inputSchema: { type: "object", description: "y".repeat(50_000) },
    };
    assert.deepEqual(named(await setUp({ huge: [huge] }).find({ query: "find" })), ["find"]);
    const many = Array.from({ length: 2_000 }, (_, n) => own(`do_${n}`));
    const { others } = await setUp({ many }).find({ query: "weather" });
    assert.ok(others.length < 4_100 && others.endsWith("…"), `${others.length}`);
  });

  test("each use asks, and what is shown is what is sent", async () => {
    const { now, use, asked, did, steps } = setUp();
    const input = { sql: "select *\nfrom orders", deep: { list: [1, null] } };
    assert.deepEqual(await use("query", input), { output: "3", isError: false });
    assert.deepEqual(asked, [
      {
        what: 'Use "query" of "postgres"?',
        detail: JSON.stringify(input, null, 2),
        reason: "You set this server up in Claude Code. It can do on this Mac whatever you can.",
        ...{ lasts: "once", tool: "postgres: query" },
        ...{ defaultToNo: true, suppressAlwaysAllow: true },
      },
    ]);
    assert.deepEqual(did.at(-1), ["postgres", "query", input]);
    now.server = server;
    await use("query", input);
    assert.equal(asked.length, 2);
    assert.deepEqual(steps, ["postgres: query", "done", "postgres: query", "done"]);
  });

  test("one that failed says so in the chat, and the agent hears why", async () => {
    const { use, now, steps } = setUp();
    now.answer = { output: "no such table", isError: true };
    assert.deepEqual(await use("query"), now.answer);
    assert.deepEqual(steps, ["postgres: query", "failed"]);
  });

  test("a no sends nothing, and the agent hears it", async () => {
    const { use, did, steps } = setUp(undefined, false);
    assert.deepEqual(await use("query"), { output: "The person said no.", isError: true });
    assert.deepEqual(did, ["start postgres"]);
    assert.deepEqual(steps, ["postgres: query", "refused"]);
  });

  test("what only reads may be allowed, where the server and the name both say so", async () => {
    const tools = [
      ...postgres,
      own("read_file"),
      own("delete_row", "", true),
      own("echo", "", true),
    ];
    const { use, asked, now } = setUp({ postgres: tools });
    now.allows = "read";
    for (const { name } of tools) {
      now.server = server;
      await use(name);
    }
    assert.deepEqual(
      asked.map(({ tool }) => tool),
      ["execute", "read_file", "delete_row", "echo"].map((name) => `postgres: ${name}`),
    );
  });

  test("everything may be allowed, and the choice counts from the next use on", async () => {
    const { use, asked, now, did } = setUp();
    now.allows = "all";
    await use("execute", { sql: "drop table orders" });
    assert.deepEqual([asked.length, did.length], [0, 2]);
    now.allows = "ask";
    await use("execute");
    assert.equal(asked.length, 1);
  });

  test("nothing is sent once the reply is over, or stopped as the server starts, whatever is allowed", async () => {
    const { use, run, now, did, asked, steps } = setUp();
    now.allows = "all";
    const stopped = AbortSignal.abort();
    assert.deepEqual(
      await run(USE, { server: "postgres", tool: "query", input: {} }, stopped),
      notRun,
    );
    now.over = true;
    steps.length = 0;
    assert.deepEqual(await use("query"), notRun);
    assert.deepEqual([asked, steps], [[], []]);
    assert.ok(did.every((one) => one === "start postgres"));
  });

  test("of a server on the web, the question says where the input goes", async () => {
    const { use, asked, now } = setUp({ web: postgres });
    const url = "https://ada:key@mcp.example.com/v1/key?key=1";
    const web: OwnServer = { type: "http", url };
    Object.assign(now, { server: web, known: web });
    await use("query", {}, "web");
    assert.equal(
      asked[0]?.reason,
      "You set this server up in Claude Code. What you see here is sent to mcp.example.com.",
    );
  });

  test("nobody is asked about what is not there, or not said whole", async () => {
    const { use, run, asked, did, steps } = setUp({ postgres, web: '"web" wants a sign-in.' });
    const words = async (answer: Promise<Answer>) => {
      const { output, isError } = await answer;
      assert.equal(isError, true);
      return output;
    };
    assert.match(await words(use("drop")), /"postgres" has no tool named "drop"/);
    assert.equal(await words(use("x", {}, "web")), '"web" wants a sign-in.');
    assert.match(await words(use("x", {}, "toString")), /There is no server named "toString"/);
    for (const input of [undefined, { server: "postgres" }, { server: "postgres", tool: 1 }])
      assert.match(await words(run(USE, input)), /mac_tools_find/);
    for (const input of ["select 1", [1], null])
      assert.match(await words(use("query", input)), /as an object/);
    assert.deepEqual([asked, steps], [[], []]);
    assert.ok(did.every((one) => typeof one === "string"));
  });

  test("a use that is stopped while it asks sends nothing, whatever they answer", async () => {
    const { offered, did, steps } = setUp();
    const stopped = new AbortController();
    const use = offered().find(({ name }) => name === USE);
    const late = async () => {
      stopped.abort();
      return true;
    };
    const input = { server: "postgres", tool: "query", input: {} };
    assert.deepEqual(await use?.run(input, stopped.signal, late), notRun);
    assert.deepEqual(did, ["start postgres"]);
    assert.deepEqual(steps, ["postgres: query", "refused"]);
  });

  test("a real server is found, asked about and used", async () => {
    const program = fileURLToPath(new URL("./own-servers.stand-in.ts", import.meta.url));
    const stdio: OwnServer = { type: "stdio", command: process.execPath, args: [program] };
    const servers = ownServers({
      folder: () => "/the/workspace",
      path: async () => "/usr/bin",
      valuesOf: async () => new Map(),
      toJpeg: () => undefined,
    });
    const own = ownTools({
      found: () => ({ one: { server: stdio, from: "Claude Code" } }),
      allows: () => "ask",
      servers,
    });
    const [find, use] = own.tools(() => () => undefined);
    const no = async () => assert.fail("nobody is asked");
    const found = JSON.parse((await find?.run({ query: "where" }, signal, no))?.output ?? "");
    assert.equal(found.tools[0].name, "where");
    const input = { server: "one", tool: "odd", input: {} };
    assert.equal((await use?.run(input, signal, async () => true))?.output, '{"rows":3}');
    own.close();
  });
});
