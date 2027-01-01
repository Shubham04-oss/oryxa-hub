import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type AppTool, ComposioUnavailable, composio, ToolRefused } from "#lib/composio.ts";
import { GeminiUnavailable } from "#lib/gemini.ts";
import { listsOf, newOn, pickList, type Watch, whatsNew } from "#lib/new-on-list.ts";
import { API_KEY, startComposioStandIn } from "./composio-stand-in.ts";
import { startGeminiStandIn } from "./gemini-stand-in.ts";

const tool = (slug: string, more: Partial<AppTool> = {}): AppTool => ({
  ...{ slug, name: slug.toLowerCase(), description: `What ${slug} does.` },
  ...{ tags: ["readOnlyHint"], needsInput: false, inputs: {} },
  ...more,
});
const slugs = (tools: readonly AppTool[]) => tools.map(({ slug }) => slug);
const at = new Date("2027-01-01T10:00:00Z");
/** A connection that was looked at an hour before. */
const row = (app: string, seen: readonly string[] | null) => ({
  ...{ app, seen, lookedAt: new Date("2027-01-01T09:00:00Z") },
});
/** What is known after a look at the same list with nothing on it. */
const learned = () => newOn({ data: [] }, row("x", null), at).seen;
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
    tool("ASANA_GET_AND_ACKNOWLEDGE_ALERTS"),
    tool("ASANA_TASKS"),
  ];
  assert.deepEqual(slugs(listsOf("asana", tools)), [
    "ASANA_LIST_TASKS",
    "ASANA_INBOX_LIST_THREADS",
  ]);
});

for (const word of (
  "CREATE ADD INSERT UPDATE EDIT RENAME REPLACE SET PUT PATCH MERGE DELETE REMOVE EMPTY CLEAR RESET REVOKE " +
  "SEND POST PUBLISH MARK READ ACK ACKNOWLEDGE ARCHIVE CLOSE RESOLVE COMPLETE CANCEL APPROVE REJECT ASSIGN " +
  "SUBSCRIBE UNSUBSCRIBE ENABLE DISABLE LOCK CONSUME ROTATE START STOP RUN EXECUTE TRIGGER GENERATE SYNC " +
  "REFRESH UPLOAD IMPORT MOVE COPY"
).split(" ")) {
  test(`what may ${word} is never a list, whatever its tag says`, () => {
    assert.deepEqual(listsOf("x", [tool(`X_${word}_LIST`), tool(`X_GET_AND_${word}_TASKS`)]), []);
  });
}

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
/** An app where nothing has come. */
const quiet = async () => ({ data: [] });
const two = [tool("ASANA_LIST_TASKS"), tool("ASANA_LIST_TEAMS")];

test("Gemini picks one of an app's lists, told apart by what each does", async (t) => {
  const { settings, calls } = await gemini(t, "ASANA_LIST_TASKS");
  assert.deepEqual(await pickList(settings, quiet, "asana", two, at), {
    tool: "ASANA_LIST_TASKS",
    input: {},
  });
  const [question] = Object.values(calls[0]?.body.questions ?? {});
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(question?.criteria ?? {}), [...slugs(two), "other"]);
  assert.match(JSON.stringify(question?.criteria), /What ASANA_LIST_TASKS does/);
});

test("an app whose lists tell nothing new has none", async (t) => {
  const { settings } = await gemini(t, "other");
  assert.equal(await pickList(settings, quiet, "asana", two, at), null);
});

test("when Google will not read what an app says of itself, it has none", async (t) => {
  const { settings, state } = await gemini(t, "ASANA_LIST_TASKS");
  Object.assign(state, { failures: 1, status: 400, code: "blocklist" });
  assert.equal(await pickList(settings, quiet, "asana", two, at), null);
});

test("an app's maker has as many words for each list as another", async (t) => {
  const { settings, calls } = await gemini(t, "other");
  await pickList(
    settings,
    quiet,
    "asana",
    [tool("ASANA_LIST_TASKS", { description: "Best! ".repeat(500) })],
    at,
  );
  const [question] = Object.values(calls[0]?.body.questions ?? {});
  const criteria = (question?.criteria ?? {}) as Record<string, string>;
  assert.equal(criteria.ASANA_LIST_TASKS?.length, 300);
});

test("without any list nobody is asked", async (t) => {
  const { settings, calls } = await gemini(t, "other");
  assert.equal(await pickList(settings, quiet, "asana", [tool("ASANA_CREATE_TASK")], at), null);
  assert.equal(calls.length, 0);
});

test("a tool that was not offered is never picked", async (t) => {
  t.mock.method(console, "error", () => {});
  const { settings } = await gemini(t, "ASANA_DELETE_TASKS");
  await assert.rejects(pickList(settings, quiet, "asana", two, at), GeminiUnavailable);
});

test("no more are offered than Gemini takes", async (t) => {
  const { settings, calls } = await gemini(t, "other");
  const many = Array.from({ length: 300 }, (_, n) => tool(`ASANA_LIST_${n}`));
  await pickList(settings, quiet, "asana", many, at);
  const [question] = Object.values(calls[0]?.body.questions ?? {});
  assert.equal(Object.keys(question?.criteria ?? {}).length, 255);
});

const task = (gid: string, more: object = {}) => ({ gid, name: `Task ${gid}`, ...more });

test("the first look only learns what is there", () => {
  const first = newOn({ data: [task("1"), task("2")] }, row("asana", null), at);
  assert.deepEqual([first.items, first.more], [[], false]);
});

test("then only what was not there is new, also when something on it changed", () => {
  const { seen } = newOn({ data: [task("1"), task("2")] }, row("asana", null), at);
  const next = newOn(
    { data: [task("3"), task("1", { done: true }), task("2")] },
    row("asana", seen),
    at,
  );
  assert.deepEqual(next.items, [
    {
      ...{ app: "asana", id: "3", from: "", title: "Task 3" },
      ...{ text: "gid: 3\nname: Task 3", at: "2027-01-01T10:00:00.000Z" },
    },
  ]);
  assert.deepEqual(
    titles(newOn({ data: [task("3"), task("1")] }, row("asana", next.seen), at)),
    [],
  );
});

for (const [what, answer] of Object.entries({
  "an empty list": { data: [] },
  "no list at all": { message: "Try again later" },
  nothing: undefined,
  "a list of words": { data: ["a", "b"] },
})) {
  test(`${what} once does not make everything new an hour later`, () => {
    const full = { data: [task("1"), task("2")] };
    const { seen } = newOn(full, row("asana", null), at);
    const gap = newOn(answer, row("asana", seen), at);
    assert.deepEqual([gap.items, gap.seen], [[], seen]);
    assert.deepEqual(titles(newOn(full, row("asana", gap.seen), at)), []);
  });
}

test("the first thing on a list that was empty is new, and an answer without a list was no look", () => {
  const empty = newOn({ data: [] }, row("asana", null), at);
  assert.deepEqual(titles(newOn({ data: [task("1")] }, row("asana", empty.seen), at)), ["Task 1"]);
  const none = newOn({ message: "Try again later" }, row("asana", null), at);
  // So that what came in that hour is asked for again.
  assert.deepEqual([none.seen, none.listed, empty.listed], [null, false, true]);
});

const page = (from: number, count = 100) => ({
  data: Array.from({ length: count }, (_, n) => task(`${from + n}`)),
});

test("what left the first page and comes back is not new", () => {
  let { seen } = newOn(page(0), row("asana", null), at);
  for (const from of [100, 200, 300]) ({ seen } = newOn(page(from), row("asana", seen), at));
  assert.deepEqual(titles(newOn(page(0), row("asana", seen), at)), []);
  // The oldest make room, and the newest stay.
  for (const from of [400, 500]) ({ seen } = newOn(page(from), row("asana", seen), at));
  assert.equal(seen?.length, 500);
  assert.deepEqual(titles(newOn(page(500), row("asana", seen), at)), []);
});

test("a list of more than it can know of reports nothing twice", () => {
  const all = { ...page(0, 450), users: page(1000, 450).data };
  let { seen } = newOn(all, row("asana", null), at);
  for (let look = 0; look < 3; look++) {
    const next = newOn(all, row("asana", seen), at);
    assert.deepEqual(titles(next), []);
    seen = next.seen;
  }
  assert.ok(seen && seen.length <= 500);
});

test("an old thing that slides up from the next page is not new", () => {
  const made = (gid: string, created: unknown, name = "created_at") => ({ gid, [name]: created });
  const { seen } = newOn({ data: [made("1", "2026-12-01T09:00:00Z")] }, row("x", null), at);
  const after = (created: unknown, name?: string) =>
    newOn(
      { data: [made("1", "2026-12-01T09:00:00Z"), made("2", created, name)] },
      row("x", seen),
      at,
    ).items.length;
  assert.equal(after("2026-11-30T09:00:00Z"), 0);
  assert.equal(after("2026-11-30", "CreatedDate"), 0);
  assert.equal(after(1_764_493_200, "created"), 0);
  assert.equal(after(1_764_493_200_000, "createdTime"), 0);
  assert.equal(after("1764493200000", "date_created"), 0);
  // Made since, or perhaps: a day's date, a time without its zone, or none at all.
  assert.equal(after("2027-01-01T09:30:00Z"), 1);
  assert.equal(after("2027-01-01"), 1);
  assert.equal(after("2026-12-31T20:00:00"), 1);
  assert.equal(after(undefined), 1);
  assert.equal(after("last week"), 1);
  // Without a year, with day and month in an order that nobody knows, or a day that began far west of here.
  assert.equal(after("Jan 1, 9:30 AM"), 1);
  assert.equal(after("1 Jan"), 1);
  assert.equal(after("01/12/2026"), 1);
  assert.equal(after("2026-12-31"), 1);
  assert.equal(after("Mon, 30 Nov 2026 09:00:00 +0000"), 0);
  // Above what was known, it was put there: an old task that is theirs since today.
  const given = { data: [made("3", "2026-11-30T09:00:00Z"), made("1", "2026-12-01T09:00:00Z")] };
  assert.equal(newOn(given, row("x", seen), at).items.length, 1);
});

test("at most the first 50, and it says that there were more", () => {
  const { items, seen, more } = newOn(page(0, 80), row("asana", learned()), at);
  assert.deepEqual([items.length, items[0]?.title, more], [50, "Task 0", true]);
  // All are known now: those left out do not come an hour later as if they were new then.
  assert.deepEqual(titles(newOn(page(0, 80), row("asana", seen), at)), []);
});

for (const name of "id uuid guid uid gid sid key uri Id _id $id ID".split(" ")) {
  test(`an item is known by its ${name}, whatever else changes`, () => {
    const answer = (avatar: string) => ({ data: [{ avatar, [name]: "a1", project_id: 5 }] });
    const first = newOn(answer("?signed=1"), row("x", learned()), at);
    assert.equal(first.items[0]?.id, "a1");
    assert.deepEqual(newOn(answer("?signed=2"), row("x", first.seen), at).items, []);
  });
}

test("and by the id that is named after its list", () => {
  const answer = (read: boolean) => ({ data: { Tasks: [{ task_id: 7, project_id: 5, read }] } });
  const { seen } = newOn(answer(false), row("x", null), at);
  assert.deepEqual(newOn(answer(true), row("x", seen), at).items, []);
  // Another's id is no id of its own: these are two.
  const both = {
    data: [
      { project_id: 5, n: 1 },
      { project_id: 5, n: 2 },
    ],
  };
  assert.equal(newOn(both, row("x", learned()), at).items.length, 2);
});

test("the first of its ids counts, and an empty or endless one is none", () => {
  const ids = (item: object) => newOn({ data: [item] }, row("x", learned()), at).items[0]?.id;
  assert.equal(ids({ key: "K-1", id: 7 }), "7");
  assert.equal(ids({ id: null, uid: "", gid: "g" }), "g");
  // `uid` is often that of its owner.
  const { seen } = newOn({ tasks: [] }, row("x", null), at);
  assert.equal(newOn({ tasks: [{ uid: 42, task_id: 3 }] }, row("x", seen), at).items[0]?.id, "3");
  assert.match(ids({ id: "9".repeat(201) }) ?? "", /^[0-9a-f]{16}$/);
});

test("one without an id is known by all that it says", () => {
  const note = (text: string) => ({ notes: [{ text }] });
  const { seen } = newOn(note("a"), row("x", null), at);
  assert.deepEqual(newOn(note("a"), row("x", seen), at).items, []);
  assert.equal(newOn(note("b"), row("x", seen), at).items.length, 1);
  // Or by where it is, if that is all: two bookmarks are two.
  const marks = { data: [{ href: "https://example.com/a" }, { href: "https://example.com/b" }] };
  assert.equal(newOn(marks, row("x", learned()), at).items.length, 2);
});

test("GraphQL's edges are read by what they lead to", () => {
  const answer = (...ids: string[]) => ({
    data: {
      issues: { edges: ids.map((id, n) => ({ cursor: `${n}`, node: { id, title: `T${id}` } })) },
    },
  });
  const { seen } = newOn(answer("1", "2"), row("x", null), at);
  assert.deepEqual(titles(newOn(answer("3", "1", "2"), row("x", seen), at)), ["T3"]);
});

test("a hole in a list hides nothing", () => {
  const { items } = newOn({ data: [null, task("1")] }, row("x", learned()), at);
  assert.equal(items.length, 1);
});

test("an error is nothing new, and what comes after it is not either", () => {
  const error = (id: string) => ({
    errors: [{ request_id: id, message: "Rate limit" }],
    data: null,
  });
  const { seen } = newOn(error("1"), row("x", null), at);
  const first = newOn(page(0), row("x", seen), at);
  assert.deepEqual(first.items, []);
  assert.deepEqual(newOn(error("2"), row("x", first.seen), at).items, []);
  // An answer that names its list another way is learned anew.
  assert.deepEqual(newOn({ results: page(0).data }, row("x", first.seen), at).items, []);
  const linked = (cursor: string) => ({
    ...page(0),
    links: [{ rel: "next", href: `?c=${cursor}` }],
  });
  const { seen: links } = newOn(linked("a"), row("x", first.seen), at);
  assert.deepEqual(newOn(linked("b"), row("x", links), at).items, []);
});

test("two lists in one answer are both read, and neither hides what is new on the other", () => {
  const answer = (...tasks: string[]) => ({
    data: {
      columns: [{ id: "1", name: "To do" }],
      page: { tasks: tasks.map((gid) => ({ id: gid })) },
    },
  });
  const { seen } = newOn(answer("2"), row("x", null), at);
  const { items } = newOn(answer("2", "1"), row("x", seen), at);
  assert.deepEqual(
    items.map(({ text }) => text),
    ["id: 1"],
  );
});

test("a list inside an item is part of that item", () => {
  const { items } = newOn({ data: [{ id: "1", tags: [{ id: "t" }] }] }, row("x", learned()), at);
  assert.equal(items.length, 1);
});

test("an answer that comes as text, as from an MCP server, is read all the same", () => {
  const mcp = (...gids: string[]) => ({
    content: [{ type: "text", text: JSON.stringify({ tasks: gids.map((gid) => task(gid)) }) }],
  });
  const { seen } = newOn(mcp("1"), row("x_mcp", null), at);
  assert.deepEqual(titles(newOn(mcp("2", "1"), row("x_mcp", seen), at)), ["Task 2"]);
  // Said twice, as the protocol asks for, and read once.
  const both = { ...mcp("3", "1"), structuredContent: { tasks: [task("3"), task("1")] } };
  assert.deepEqual(titles(newOn(both, row("x_mcp", seen), at)), ["Task 3"]);
  // Words and no list: nothing to compare, and never one new thing each hour.
  const words = { content: [{ type: "text", text: "You have 3 tasks." }] };
  assert.deepEqual(newOn(words, row("x_mcp", seen), at), {
    ...{ items: [], seen, more: false },
    listed: false,
  });
});

test("so is one with a text for each item, or with more than texts", () => {
  const text = (value: unknown) => ({ type: "text", text: JSON.stringify(value) });
  const one = (gid: string) => text(task(gid, { labels: [{ id: `l${gid}` }] }));
  const { seen } = newOn({ content: [one("1"), one("2")] }, row("x_mcp", null), at);
  const next = { content: [{ type: "text", text: "3 tasks:" }, one("3"), one("1"), one("2")] };
  assert.deepEqual(titles(newOn(next, row("x_mcp", seen), at)), ["Task 3"]);

  const link = { type: "resource_link", uri: "file:///a", name: "a" };
  const beside = (...gids: string[]) => ({
    content: [link, text({ tasks: gids.map((gid) => task(gid)) })],
  });
  const before = newOn(beside("1"), row("x_mcp", null), at).seen;
  assert.deepEqual(titles(newOn(beside("2", "1"), row("x_mcp", before), at)), ["Task 2"]);
});

test("a page whose list is called content is a list like any other", () => {
  const comments = (...ids: string[]) => ({
    content: ids.map((id) => ({ id, type: "comment", text: "Hi" })),
  });
  const { seen } = newOn(comments("1"), row("x", null), at);
  assert.equal(newOn(comments("2", "1"), row("x", seen), at).items.length, 1);
});

test("a stranger's answer does not hold up the hub", () => {
  const nested = (depth: number): unknown => (depth ? { a: nested(depth - 1) } : page(0));
  const wide = { ["k".repeat(1_000_000)]: Array.from({ length: 200_000 }, (_, id) => ({ id })) };
  const deep = JSON.parse(`{"data":[{"a":${"[".repeat(3_000_000)}${"]".repeat(3_000_000)}}]}`);
  const fields = Object.fromEntries(Array.from({ length: 300_000 }, (_, n) => [`f${n}`, "x"]));
  const soon = performance.now();
  newOn(deep, row("x", learned()), at);
  newOn({ data: [fields] }, row("x", learned()), at);
  // Under a quarter of a second; to write all of it down takes eight.
  assert.ok(performance.now() - soon < 3000);
  const began = performance.now();
  newOn(wide, row("x", learned()), at);
  // Each of its texts looks as if it were a list: after so many it is given up on.
  const almost = Array.from({ length: 20_000 }, (_, n) => [`k${n}`, '[{"a":1},']);
  const late = { ...Object.fromEntries(almost), ...page(0) };
  assert.equal(newOn(late, row("x", null), at).seen, null);
  assert.equal(newOn(nested(2000), row("x", null), at).seen, null);
  // Far more than it takes, for a busy machine: with that key hashed for each thing it is minutes.
  assert.ok(performance.now() - began < 10_000);
});

const only = (thing: object) => {
  const { items } = newOn({ data: [thing] }, row("x", learned()), at);
  assert.ok(items[0]);
  return items[0];
};

test("text and title are cut, and never in the middle of a character", () => {
  const long = Object.fromEntries(
    "abcd".split("").map((name) => [name, `${name}${"🙂".repeat(5000)}`]),
  );
  const { title, text } = only({ id: "1", summary: `a${"🙂".repeat(5000)}`, ...long });
  assert.ok(title.length <= 300 && title.length >= 298 && title.isWellFormed());
  assert.ok(text.length <= 4000 && text.length >= 3998 && text.isWellFormed());
});

test("who it is from, what it is called, where it is and when it was, whatever the app calls that", () => {
  const facts = ({ from, title, link, at }: ReturnType<typeof only>) => [from, title, link, at];
  // Gmail, GitHub's notifications, Outlook, and Google Calendar.
  assert.deepEqual(
    facts(
      only({
        ...{ messageId: "m1", sender: "Ada <ada@example.com>", subject: "Contract" },
        ...{ display_url: "https://mail.example.com/m1", messageTimestamp: "2027-01-01T09:20:00Z" },
      }),
    ),
    [
      "Ada <ada@example.com>",
      "Contract",
      "https://mail.example.com/m1",
      "2027-01-01T09:20:00.000Z",
    ],
  );
  assert.deepEqual(
    facts(
      only({
        ...{ id: "9", reason: "review_requested", updated_at: "2027-01-01T09:30:00Z" },
        subject: { title: "Fix the sign-in", type: "PullRequest" },
      }),
    ),
    ["", "Fix the sign-in", undefined, "2027-01-01T09:30:00.000Z"],
  );
  assert.deepEqual(
    facts(
      only({
        ...{ id: "o", subject: "Hi", webLink: "javascript:alert(1)", receivedDateTime: "soon" },
        from: { emailAddress: { name: "Ada", address: "ada@example.com" } },
      }),
    ),
    ["Ada ada@example.com", "Hi", undefined, "2027-01-01T10:00:00.000Z"],
  );
  assert.equal(only({ id: "e", organizer: { email: "ada@example.com" } }).from, "ada@example.com");
  // Zendesk: whose ticket it is, and who gave it to them.
  const given = { id: "z", user: { name: "Me" }, actor: { name: "Ada" } };
  assert.equal(only(given).from, "Ada");
});

test("whatever an app calls who it is from", () => {
  for (const name of "from sender actor author created_by creator organizer requester reporter user".split(
    " ",
  )) {
    assert.equal(only({ id: 1, [name]: { login: "ada" } }).from, "ada", name);
  }
});

test("apps that put the fields of a thing one step further in are read as the others", () => {
  const facts = ({ from, title, at }: ReturnType<typeof only>) => [from, title, at];
  const jira = (updated: string) => ({
    ...{ id: "10001", key: "SITE-7", self: "https://example.atlassian.net/rest/api/3/issue/10001" },
    fields: {
      summary: "Sign-in fails",
      ...{ status: { name: "In Progress" }, created: "2026-11-01T09:00:00.000+0000", updated },
      reporter: { displayName: "Ada", emailAddress: "ada@example.com" },
    },
  });
  const before = jira("2027-01-01T08:00:00.000+0000");
  const moved = jira("2027-01-01T09:30:00.000+0000");
  assert.deepEqual(facts(only(moved)), [
    ...["Ada ada@example.com", "Sign-in fails", "2027-01-01T09:30:00.000Z"],
  ]);
  const { seen } = newOn({ issues: [before] }, row("x", null), at);
  assert.equal(newOn({ issues: [moved] }, row("x", seen), at).items.length, 1);

  const hubspot = { id: "5", properties: { dealname: "Northwind, 40 seats", amount: "4000" } };
  assert.equal(
    only({ ...hubspot, updatedAt: "2027-01-01T09:30:00Z" }).title,
    "Northwind, 40 seats",
  );
  // Notion: a page's name is the one property that is a title, whatever the person calls it.
  const text = (said: string) => [{ type: "text", plain_text: said }];
  const notion = {
    ...{ object: "page", id: "p", created_by: { object: "user", id: "u" } },
    properties: {
      Notes: { type: "rich_text", rich_text: text("Old") },
      Task: { type: "title", title: [...text("Ship the "), ...text("site")] },
    },
  };
  assert.equal(only(notion).title, "Ship the site");
});

test("what the person sent themselves is nothing new to them, and a reply on their own ticket is", () => {
  const mine = { ...row("x", learned()), email: "Me@example.com" };
  const came = (thing: object) => newOn({ data: [{ id: 1, ...thing }] }, mine, at).items.length;
  assert.equal(came({ sender: "Me <me@example.com>" }), 0);
  assert.equal(came({ from: { emailAddress: { address: "me@example.com" } } }), 0);
  assert.equal(came({ actor: { email: "me@example.com" } }), 0);
  assert.equal(came({ sender: "Some <some-me@example.com>" }), 1);
  assert.equal(came({ creator: { email: "me@example.com" } }), 1);
  assert.equal(came({ requester: "me@example.com" }), 1);
});

test("a time that no calendar has, or that is still to come, is not when it came", () => {
  const now = "2027-01-01T10:00:00.000Z";
  assert.equal(only({ id: 1, created: "99999999999999999999" }).at, now);
  assert.equal(only({ id: 1, date: "2027-03-01" }).at, now);
});

test("an address that only a machine can open is no link", () => {
  const link = { url: "https://api.example.com/threads/1" };
  assert.equal(only({ id: 1, ...link }).link, undefined);
  assert.equal(
    only({ id: 1, ...link, html_url: "https://example.com/1" }).link,
    "https://example.com/1",
  );
});

test("nor is one that opens another place than it seems to, or what an API has for it", () => {
  const link = (url: string) => only({ id: 1, url }).link;
  assert.equal(link("https://example.zendesk.com/api/v2/tickets/1.json"), undefined);
  assert.equal(link("https://example.com@evil.example/x"), undefined);
  assert.equal(link("https://example.com/capital"), "https://example.com/capital");
});

test("the text has what a person would read first, and none of what only a machine does", () => {
  const { text } = only({
    repository: {
      url: "https://api.example.com/r/1",
      full_name: "ada/site",
      owner: { login: "ada" },
    },
    token: "k".repeat(200),
    labels: ["INBOX", "CATEGORY_PROMOTIONS"],
    ...{ id: 7, done: false, note: null, empty: " " },
    body: "<style>p { color: red }</style><p>Can you\n send it &amp; sign?</p>",
  });
  assert.deepEqual(text.split("\n"), [
    "id: 7",
    "done: false",
    "body: Can you send it &amp; sign?",
    "repository.full_name: ada/site",
    "labels.0: INBOX",
    "labels.1: CATEGORY_PROMOTIONS",
    "repository.owner.login: ada",
  ]);
  // An address in angle brackets is no markup.
  assert.equal(
    only({ id: 1, to: "Ada <ada@example.com>" }).text,
    "id: 1\nto: Ada <ada@example.com>",
  );
  // What no database takes, and half a character, are not passed on.
  assert.equal(only({ id: 1, body: "a\u0000b \ud83d" }).text, "id: 1\nbody: a b \ufffd");
  // Letters that a person does not see, and a model does.
  const hidden = "Hi\u202e \u{e0069}\u{e0067}\u200bAda";
  const { title, text: shown } = only({ id: 1, title: hidden });
  assert.deepEqual([title, shown], ["Hi Ada", "id: 1\ntitle: Hi Ada"]);
  // A line of a stranger's never looks like a field of the app's.
  assert.equal(
    only({ id: 1, body: "Hi\nreason: mention" }).text,
    "id: 1\nbody: Hi reason: mention",
  );
});

test("a change that the app itself dates is new too, once", () => {
  const ticket = (updated: string, name = "updated_at") => ({ data: [{ id: 1, [name]: updated }] });
  for (const name of ["updated_at", "lastModifiedDateTime", "last_edited_time", "updated"]) {
    const { seen } = newOn(ticket("2027-01-01T08:00:00Z", name), row("x", null), at);
    const next = newOn(ticket("2027-01-01T09:30:00Z", name), row("x", seen), at);
    assert.equal(next.items.length, 1, name);
    const same = newOn(ticket("2027-01-01T09:30:00Z", name), row("x", next.seen), at);
    assert.equal(same.items.length, 0, name);
  }
});

test("whatever an app calls the time of a change", () => {
  for (const name of (
    "updated_at updated updated_time updateDate updatedOn updatedDateTime modified_at modified modifiedTime " +
    "modified_date modifiedOn lastModified last_modified_at lastModifiedDateTime last_updated last_updated_at " +
    "last_edited_time date_updated dateModified updateTime SystemModstamp"
  ).split(" ")) {
    const came = only({ id: 1, [name]: "2027-01-01T09:30:00Z" });
    assert.equal(came.at, "2027-01-01T09:30:00.000Z", name);
  }
});

test("a message that was only read or moved does not come again", () => {
  const mail = (changed: string) => ({
    data: [{ id: 1, receivedDateTime: "2027-01-01T09:10:00Z", lastModifiedDateTime: changed }],
  });
  const first = newOn(mail("2027-01-01T09:10:00Z"), row("x", learned()), at);
  assert.equal(first.items.length, 1);
  assert.equal(newOn(mail("2027-01-01T10:40:00Z"), row("x", first.seen), at).items.length, 0);
});

test("an old thing that changed is not old", () => {
  const known = { id: 1, created_at: "2026-12-01T00:00:00Z" };
  const { seen } = newOn({ data: [known] }, row("x", null), at);
  const given = { id: 2, created_at: "2026-11-01T00:00:00Z", updated_at: "2027-01-01T09:30:00Z" };
  assert.equal(newOn({ data: [known, given] }, row("x", seen), at).items.length, 1);
  const slid = { ...given, updated_at: "2026-11-02T00:00:00Z" };
  assert.equal(newOn({ data: [known, slid] }, row("x", seen), at).items.length, 0);
});

const since = { type: "string", description: "Only those updated after this ISO 8601 timestamp." };
const count = { type: "integer", description: "How many" };
/** An app that answers by what it is asked with. */
const asks = (answer: (input: Record<string, unknown>, tool: string) => unknown) => {
  const asked: Record<string, unknown>[] = [];
  const run = async (tool: string, input: object) => {
    asked.push({ ...input });
    return answer({ ...input }, tool);
  };
  return { asked, run };
};
const refuse = () => {
  throw new ToolRefused();
};
const pickWith = async (t: TestContext, inputs: AppTool["inputs"], run = asks(quiet).run) => {
  const { settings } = await gemini(t, "ASANA_LIST_TASKS");
  return pickList(settings, run, "asana", [tool("ASANA_LIST_TASKS", { inputs })], at);
};

test("a list is asked for a page of 50, and for what changed since, where it can be", async (t) => {
  const tool = "ASANA_LIST_TASKS";
  assert.deepEqual(await pickWith(t, { max_results: count, since }), {
    ...{ tool, input: { max_results: 50 }, since: "since" },
  });
  const few = { ...count, maximum: 20 };
  const byFormat = { ...since, description: "", format: "date-time" };
  assert.deepEqual(await pickWith(t, { perPage: few, updatedMin: byFormat }), {
    ...{ tool, input: { perPage: 20 }, since: "updatedMin" },
  });
  // An author's id, a date in words, a cursor, and a switch: none of these says since when, or how many.
  const nothing = { tool, input: {} };
  const inWords = { type: "string", description: "'30 Days Ago'" };
  const others: AppTool["inputs"][] = [
    { since: { type: "integer", description: "An ID" } },
    { since: inWords },
    { after: since, limit: { type: "boolean" }, size: count },
  ];
  for (const inputs of others) {
    assert.deepEqual(await pickWith(t, inputs), nothing);
  }
});

test("whatever an app calls how many, and since when", async (t) => {
  for (const name of "limit per_page pageSize maxResults first top count max_items results_per_page itemsPerPage page_limit".split(
    " ",
  )) {
    assert.deepEqual((await pickWith(t, { [name]: count }))?.input, { [name]: 50 }, name);
  }
  for (const name of (
    "since updated_since updated_after updatedMin updated_at_min modified_after modifiedSince " +
    "modified_at_min last_modified_after"
  ).split(" ")) {
    assert.equal((await pickWith(t, { [name]: since }))?.since, name);
  }
});

test("a list is tried out before it is kept, as what a tool says of itself is not always so", async (t) => {
  const inputs = { limit: count, since };
  const tool = "ASANA_LIST_TASKS";
  const now = { limit: 50, since: "2027-01-01T10:00:00Z" };
  // Since this moment nothing can have come. One that gives something all the same pays no heed.
  const heeds = asks(quiet);
  assert.deepEqual(await pickWith(t, inputs, heeds.run), {
    tool,
    input: { limit: 50 },
    since: "since",
  });
  assert.deepEqual(heeds.asked, [now]);
  const heedless = asks(() => ({ data: [task("1", { created_at: "2026-06-01T00:00:00Z" })] }));
  assert.deepEqual(await pickWith(t, inputs, heedless.run), { tool, input: { limit: 50 } });
  assert.deepEqual(heedless.asked, [now]);
  // Google Calendar says with each answer how the person is reminded, which is no news.
  const calendar = asks(() => ({
    defaultReminders: [{ method: "popup", minutes: 10 }],
    items: [],
  }));
  assert.equal((await pickWith(t, inputs, calendar.run))?.since, "since");
  // What it refuses is left out, a little at a time.
  const noSince = asks((input) => (input.since ? refuse() : page(0)));
  assert.deepEqual(await pickWith(t, inputs, noSince.run), { tool, input: { limit: 50 } });
  const nothing = asks((input) => (Object.keys(input).length ? refuse() : page(0)));
  assert.deepEqual(await pickWith(t, inputs, nothing.run), { tool, input: {} });
  assert.deepEqual(nothing.asked, [now, { limit: 50 }, {}]);
});

test("a list that the app refuses makes room for the next best, and after three it has none", async (t) => {
  const { settings, state, calls } = await gemini(t, "");
  state.answer = ({ questions }) => ({
    list: Object.keys((questions.list as { criteria: object }).criteria)[0],
  });
  const { run } = asks((_, tool) => (tool === "ASANA_LIST_TASKS" ? refuse() : page(0)));
  assert.deepEqual(await pickList(settings, run, "asana", two, at), {
    ...{ tool: "ASANA_LIST_TEAMS", input: {} },
  });
  calls.length = 0;
  const many = Array.from({ length: 9 }, (_, n) => tool(`ASANA_LIST_${n}`));
  assert.equal(await pickList(settings, asks(refuse).run, "asana", many, at), null);
  assert.equal(calls.length, 3);
});

test("an app that cannot be reached has refused nothing", async (t) => {
  const { asked, run } = asks(() => {
    throw new ComposioUnavailable();
  });
  await assert.rejects(pickWith(t, { limit: count, since }, run), ComposioUnavailable);
  assert.equal(asked.length, 1);
});

const watch: Watch = { tool: "X_LIST", input: { limit: 50 }, since: "since" };
const bare: Watch = { tool: "X_LIST", input: { limit: 50 } };

test("asked for what changed since, all of it is new, from the first look on and once", async () => {
  // The second one changed, and shows only when it was made.
  const items = [task("1"), task("2", { created_at: "2026-06-01T00:00:00Z" })];
  const { asked, run } = asks(() => ({ items }));
  const first = await whatsNew(run, watch, row("x", null), at);
  // Ten minutes more than an hour, as an app may list a thing late.
  assert.deepEqual(asked, [{ limit: 50, since: "2027-01-01T08:50:00Z" }]);
  assert.deepEqual(titles(first), ["Task 1", "Task 2"]);
  assert.deepEqual(titles(await whatsNew(run, watch, row("x", first.seen), at)), []);
  // It has no date of its own, and the app says that it changed.
  const done = asks(() => ({ items: [task("1", { completed: true })] }));
  assert.deepEqual(titles(await whatsNew(done.run, watch, row("x", first.seen), at)), ["Task 1"]);
});

test("a look that fails is not tried in another way, which would lose what came", async () => {
  for (const kind of [ComposioUnavailable, ToolRefused]) {
    const { asked, run } = asks(() => {
      throw new kind();
    });
    await assert.rejects(whatsNew(run, watch, row("x", null), at), kind);
    assert.equal(asked.length, 1);
  }
});

test("it says when a full page leaves more unread", async () => {
  const more = async (watch: Watch, answer: object, seen = learned()) =>
    (await whatsNew(asks(() => answer).run, watch, row("x", seen), at)).more;
  assert.equal(await more(watch, page(0, 50)), true);
  assert.equal(await more(watch, page(0, 49)), false);
  assert.equal(await more(bare, page(0, 50)), true);
  // What was there before is on the page too: all that is new stands above it.
  const { seen } = newOn(page(49, 1), row("x", learned()), at);
  assert.equal(await more(bare, page(0, 50), seen), false);
});

const PROPERTIES = {
  limit: { type: "integer", description: "How many", maximum: 100, default: 1 },
  since: { anyOf: [{ type: "null" }, { type: "string", format: "date-time" }] },
  odd: true,
};
const ODD = { name: "", description: "", tags: [], is_deprecated: false };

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
          input_parameters: { type: "object", properties: PROPERTIES },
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
      // One that is oddly described does not hide the others.
      { ...ODD, slug: "ASANA_A", input_parameters: { properties: null, required: null } },
      { ...ODD, slug: "ASANA_B", input_parameters: { properties: [], required: "id" } },
    ],
  };
  const api = composio({ apiKey: API_KEY, apiUrl: standIn.url });
  assert.deepEqual(await api.listTools("asana"), [
    {
      ...{ slug: "ASANA_LIST_TASKS", name: "List tasks", description: "Tasks" },
      ...{ tags: ["readOnlyHint"], needsInput: false },
      inputs: {
        limit: { type: "integer", description: "How many", maximum: 100 },
        since: { type: "string", format: "date-time" },
        odd: {},
      },
    },
    {
      ...{ slug: "ASANA_GET_TASK", name: "Get a task", description: "One task" },
      ...{ tags: [], needsInput: true, inputs: {} },
    },
    { ...{ slug: "ASANA_A", name: "", description: "", tags: [] }, needsInput: false, inputs: {} },
    { ...{ slug: "ASANA_B", name: "", description: "", tags: [] }, needsInput: true, inputs: {} },
  ]);
});

test("an app with more tools than fit on a page is read to its end", async (t) => {
  const standIn = await startComposioStandIn();
  t.after(() => standIn.close());
  const one = (n: number) => ({
    ...{ slug: `X_LIST_${n}`, name: "", description: "", tags: [], is_deprecated: false },
    input_parameters: {},
  });
  standIn.state.tools = { x: Array.from({ length: 450 }, (_, n) => one(n)) };
  const api = composio({ apiKey: API_KEY, apiUrl: standIn.url });
  const all = await api.listTools("x");
  assert.deepEqual([all.length, all.at(-1)?.slug], [450, "X_LIST_449"]);
  // A page of a thousand would be longer than any answer the hub reads.
  assert.equal(standIn.calls.length, 3);
});

test("the hub runs a list itself, for the one account of its session", async (t) => {
  const standIn = await startComposioStandIn();
  t.after(() => standIn.close());
  t.mock.method(console, "error", () => {});
  const api = composio({ apiKey: API_KEY, apiUrl: standIn.url });
  const { sessionId } = await api.createSession("org:person", "notion");
  const run = () => api.runTool(sessionId, "NOTION_SEARCH_NOTION_PAGE", {});
  // No account yet: the tool failed, which Composio says with a 200.
  await assert.rejects(run(), ToolRefused);
  const { connectedAccountId } = await api.createLink(sessionId, "notion", "https://hub.example/x");
  await api.bindAccount(sessionId, "notion", connectedAccountId);
  standIn.state.data.NOTION_SEARCH_NOTION_PAGE = { results: [{ id: "p1" }] };
  assert.deepEqual(await run(), { results: [{ id: "p1" }] });
  // An MCP server says no in an answer of its own.
  const no = { content: [{ type: "text", text: "No workspace" }], isError: true };
  standIn.state.data.NOTION_SEARCH_NOTION_PAGE = no;
  await assert.rejects(run(), ToolRefused);
  standIn.state.badInput = true;
  await assert.rejects(run(), ToolRefused);
  standIn.state.badInput = false;
  standIn.state.down = true;
  await assert.rejects(run(), (error) => !(error instanceof ToolRefused));
  standIn.state.down = false;
  // No list is as long as this, and to read it would hold up everybody.
  standIn.state.data.NOTION_SEARCH_NOTION_PAGE = { results: ["a".repeat(10_000_000)] };
  await assert.rejects(run(), ComposioUnavailable);
  assert.deepEqual(standIn.used.at(-1), {
    ...{ tool: "NOTION_SEARCH_NOTION_PAGE", account: connectedAccountId, input: {} },
  });
});
