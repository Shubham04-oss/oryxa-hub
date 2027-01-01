import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type AppTool, ComposioUnavailable, composio } from "#lib/composio.ts";
import { GeminiUnavailable } from "#lib/gemini.ts";
import { listsOf, newOn, pickList } from "#lib/new-on-list.ts";
import { API_KEY, startComposioStandIn } from "./composio-stand-in.ts";
import { startGeminiStandIn } from "./gemini-stand-in.ts";

const tool = (slug: string, more: Partial<AppTool> = {}): AppTool => ({
  ...{ slug, name: slug.toLowerCase(), description: `What ${slug} does.` },
  ...{ tags: ["readOnlyHint"], needsInput: false },
  ...more,
});
const slugs = (tools: readonly AppTool[]) => tools.map(({ slug }) => slug);
const at = new Date("2027-01-01T10:00:00Z");
const titles = ({ items }: ReturnType<typeof newOn>) => items.map(({ title }) => title);

test("only what both its tag and its name say is a list can be one", () => {
  const tools = [
    tool("ASANA_LIST_TASKS"),
    tool("ASANA_INBOX_LIST_THREADS"),
    tool("ASANA_LIST_PROJECTS", { tags: ["readOnlyHint", "destructiveHint"] }),
    tool("ASANA_LIST_TEAMS", { tags: [] }),
    tool("ASANA_LIST_COMMENTS", { needsInput: true }),
    tool("ASANA_CREATE_LIST"),
    tool("ASANA_MARK_NOTIFICATIONS_READ"),
    tool("ASANA_GET_OR_CREATE_TAG"),
    tool("ASANA_TASKS"),
  ];
  assert.deepEqual(slugs(listsOf("asana", tools)), [
    "ASANA_LIST_TASKS",
    "ASANA_INBOX_LIST_THREADS",
  ]);
});

test("an app's own name says nothing of what its tools do", () => {
  const tools = [tool("LIST_MONK_CAMPAIGNS"), tool("LIST_MONK_GET_CAMPAIGNS")];
  assert.deepEqual(slugs(listsOf("list_monk", tools)), ["LIST_MONK_GET_CAMPAIGNS"]);
  assert.deepEqual(slugs(listsOf("run_log", [tool("RUN_LOG_LIST_EVENTS")])), [
    "RUN_LOG_LIST_EVENTS",
  ]);
});

const gemini = async (t: TestContext, list: unknown) => {
  const standIn = await startGeminiStandIn();
  t.after(() => standIn.close());
  standIn.state.answer = () => ({ list });
  return standIn;
};
const two = [tool("ASANA_LIST_TASKS"), tool("ASANA_LIST_TEAMS")];

test("Gemini picks one of an app's lists, told apart by what each does", async (t) => {
  const { settings, calls } = await gemini(t, "ASANA_LIST_TASKS");
  assert.equal(await pickList(settings, "asana", two), "ASANA_LIST_TASKS");
  const [question] = Object.values(calls[0]?.body.questions ?? {});
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(question?.criteria ?? {}), [...slugs(two), "other"]);
  assert.match(JSON.stringify(question?.criteria), /What ASANA_LIST_TASKS does/);
});

test("an app whose lists tell nothing new has none", async (t) => {
  const { settings } = await gemini(t, "other");
  assert.equal(await pickList(settings, "asana", two), null);
});

test("without any list nobody is asked", async (t) => {
  const { settings, calls } = await gemini(t, "other");
  assert.equal(await pickList(settings, "asana", [tool("ASANA_CREATE_TASK")]), null);
  assert.equal(calls.length, 0);
});

test("a tool that was not offered is never picked", async (t) => {
  t.mock.method(console, "error", () => {});
  const { settings } = await gemini(t, "ASANA_DELETE_TASKS");
  await assert.rejects(pickList(settings, "asana", two), GeminiUnavailable);
});

test("no more are offered than Gemini takes", async (t) => {
  const { settings, calls } = await gemini(t, "other");
  const many = Array.from({ length: 300 }, (_, n) => tool(`ASANA_LIST_${n}`));
  await pickList(settings, "asana", many);
  const [question] = Object.values(calls[0]?.body.questions ?? {});
  assert.equal(Object.keys(question?.criteria ?? {}).length, 255);
});

const task = (gid: string, more: object = {}) => ({ gid, name: `Task ${gid}`, ...more });

test("the first look only learns what is there", () => {
  const first = newOn({ data: [task("1"), task("2")] }, "asana", null, at);
  assert.deepEqual([first.items, first.seen?.length, first.more], [[], 2, false]);
});

test("then only what was not there is new, also when something on it changed", () => {
  const { seen } = newOn({ data: [task("1"), task("2")] }, "asana", null, at);
  const next = newOn(
    { data: [task("3"), task("1", { done: true }), task("2")] },
    "asana",
    seen,
    at,
  );
  assert.deepEqual(next.items, [
    {
      ...{ app: "asana", id: "3", from: "", title: "Task 3" },
      ...{ text: '{"gid":"3","name":"Task 3"}', at: "2027-01-01T10:00:00.000Z" },
    },
  ]);
  assert.deepEqual(titles(newOn({ data: [task("3"), task("1")] }, "asana", next.seen, at)), []);
});

for (const [what, answer] of Object.entries({
  "an empty list": { data: [] },
  "no list at all": { message: "Try again later" },
  nothing: undefined,
  "a list of words": { data: ["a", "b"] },
})) {
  test(`${what} once does not make everything new an hour later`, () => {
    const full = { data: [task("1"), task("2")] };
    const { seen } = newOn(full, "asana", null, at);
    const gap = newOn(answer, "asana", seen, at);
    assert.deepEqual([gap.items, gap.seen], [[], seen]);
    assert.deepEqual(titles(newOn(full, "asana", gap.seen, at)), []);
  });
}

test("the first thing on a list that was empty is new, and an answer without a list was no look", () => {
  const empty = newOn({ data: [] }, "asana", null, at);
  assert.deepEqual(titles(newOn({ data: [task("1")] }, "asana", empty.seen, at)), ["Task 1"]);
  assert.equal(newOn({ message: "Try again later" }, "asana", null, at).seen, null);
});

test("what left the first page and comes back is not new", () => {
  const page = (from: number) => ({
    data: Array.from({ length: 100 }, (_, n) => task(`${from + n}`)),
  });
  let { seen } = newOn(page(0), "asana", null, at);
  for (const from of [100, 200, 300, 400]) ({ seen } = newOn(page(from), "asana", seen, at));
  assert.equal(seen?.length, 500);
  assert.deepEqual(titles(newOn(page(0), "asana", seen, at)), []);
  // The oldest make room, and the newest stay.
  ({ seen } = newOn(page(500), "asana", seen, at));
  assert.equal(seen?.length, 500);
  assert.deepEqual(titles(newOn(page(500), "asana", seen, at)), []);
  assert.equal(newOn(page(0), "asana", seen, at).items.length, 50);
});

test("at most the first 50, and it says that there were more", () => {
  const data = Array.from({ length: 80 }, (_, n) => task(`${n}`));
  const { items, seen, more } = newOn({ data }, "asana", [], at);
  assert.deepEqual([items.length, items[0]?.title, more], [50, "Task 0", true]);
  // All are seen: those left out are not told of an hour later as if they had just come.
  assert.equal(seen?.length, 80);
});

test("what an item is known by", () => {
  const ids = (item: object) => newOn({ data: [item] }, "x", [], at).items[0]?.id;
  assert.equal(ids({ key: "K-1", id: 7, number: 3 }), "7");
  assert.equal(ids({ number: 3, uid: "", gid: "g" }), "g");
  // One with nothing of the kind is known by all that it says.
  const note = (text: string) => ({ notes: [{ text }] });
  const { seen } = newOn(note("a"), "x", null, at);
  assert.deepEqual(newOn(note("a"), "x", seen, at).items, []);
  assert.equal(newOn(note("b"), "x", seen, at).items.length, 1);
});

test("two lists in one answer are both read, and neither hides what is new on the other", () => {
  const answer = (...tasks: string[]) => ({
    data: {
      columns: [{ id: "1", name: "To do" }],
      page: { tasks: tasks.map((gid) => ({ id: gid })) },
    },
  });
  const { seen } = newOn(answer("2"), "x", null, at);
  const { items } = newOn(answer("2", "1"), "x", seen, at);
  assert.deepEqual(
    items.map(({ text }) => text),
    ['{"id":"1"}'],
  );
});

test("a list inside an item is part of that item", () => {
  const { items } = newOn({ data: [{ id: "1", tags: [{ id: "t" }] }] }, "x", [], at);
  assert.equal(items.length, 1);
});

test("an answer that comes as text, as from an MCP server, is read all the same", () => {
  const mcp = (...gids: string[]) => ({
    content: [{ type: "text", text: JSON.stringify({ tasks: gids.map((gid) => task(gid)) }) }],
  });
  const { seen } = newOn(mcp("1"), "x_mcp", null, at);
  assert.deepEqual(titles(newOn(mcp("2", "1"), "x_mcp", seen, at)), ["Task 2"]);
  // Said twice, as the protocol asks for, and read once.
  const both = { ...mcp("3", "1"), structuredContent: { tasks: [task("3"), task("1")] } };
  assert.deepEqual(titles(newOn(both, "x_mcp", seen, at)), ["Task 3"]);
  // Words and no list: nothing to compare, and never one new thing each hour.
  const words = { content: [{ type: "text", text: "You have 3 tasks." }] };
  assert.deepEqual(newOn(words, "x_mcp", seen, at), { items: [], seen, more: false });
});

test("the text is cut, and never in the middle of a character", () => {
  const item = { id: "1", notes: "🙂".repeat(5000) };
  const text = newOn({ data: [item] }, "x", [], at).items[0]?.text ?? "";
  assert.ok(text.length <= 4000 && text.length >= 3998);
  assert.ok(text.isWellFormed());
});

test("an app's tools, as Composio lists them", async (t) => {
  const standIn = await startComposioStandIn();
  t.after(() => standIn.close());
  standIn.state.tools = {
    asana: [
      {
        ...{
          slug: "ASANA_LIST_TASKS",
          name: "List tasks",
          description: "Tasks",
          tags: ["readOnlyHint"],
        },
        ...{
          input_parameters: { type: "object", properties: { limit: {} } },
          is_deprecated: false,
        },
      },
      {
        ...{ slug: "ASANA_GET_TASK", name: "Get a task", description: "One task", tags: [] },
        ...{ input_parameters: { type: "object", required: ["id"] }, is_deprecated: false },
      },
      {
        ...{ slug: "ASANA_LIST_OLD", name: "Old", description: "", tags: [] },
        ...{ input_parameters: {}, is_deprecated: true },
      },
    ],
  };
  const api = composio({ apiKey: API_KEY, apiUrl: standIn.url });
  assert.deepEqual(await api.listTools("asana"), [
    {
      ...{ slug: "ASANA_LIST_TASKS", name: "List tasks", description: "Tasks" },
      ...{ tags: ["readOnlyHint"], needsInput: false },
    },
    {
      ...{ slug: "ASANA_GET_TASK", name: "Get a task", description: "One task" },
      ...{ tags: [], needsInput: true },
    },
  ]);
});

test("the hub runs a list itself, for the one account of its session", async (t) => {
  const standIn = await startComposioStandIn();
  t.after(() => standIn.close());
  t.mock.method(console, "error", () => {});
  const api = composio({ apiKey: API_KEY, apiUrl: standIn.url });
  const { sessionId } = await api.createSession("org:person", "notion");
  const run = () => api.runTool(sessionId, "NOTION_SEARCH_NOTION_PAGE", {});
  // No account yet: the tool failed, which Composio says with a 200.
  await assert.rejects(run(), ComposioUnavailable);
  const { connectedAccountId } = await api.createLink(sessionId, "notion", "https://hub.example/x");
  await api.bindAccount(sessionId, "notion", connectedAccountId);
  standIn.state.data.NOTION_SEARCH_NOTION_PAGE = { results: [{ id: "p1" }] };
  assert.deepEqual(await run(), { results: [{ id: "p1" }] });
  assert.deepEqual(standIn.used.at(-1), {
    ...{ tool: "NOTION_SEARCH_NOTION_PAGE", account: connectedAccountId, input: {} },
  });
});
