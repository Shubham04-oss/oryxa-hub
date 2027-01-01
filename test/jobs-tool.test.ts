// The tool `jobs` in a real hub (ORY-432): what an agent on the person's own plan begins, corrects, stops
// and looks at, and what its jobs may not.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DO_JOB, FROM_AGENT, FROM_ITSELF, JOBS_NOW } from "#lib/session-view.ts";
import { type Turn, until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";
import { HOTELS, type JobHub, jobHub, NOTES, resultsIn } from "./job-hub.ts";
import { STAND_IN_SECRET, startVmStandIn } from "./vm-stand-in.ts";

const START = { action: "start", title: "Three hotels in Lisbon", brief: "Compare three hotels." };
const toolsOf = (turn: Turn) => turn.tools.map(({ name }) => name);

describe("the tool jobs", needsDatabase, () => {
  let jobs: JobHub;
  let vm: Awaited<ReturnType<typeof startVmStandIn>>;
  before(async () => {
    vm = await startVmStandIn();
    Object.assign(process.env, { HUB_SANDBOX_URL: vm.url, HUB_SANDBOX_SECRET: STAND_IN_SECRET });
    jobs = await jobHub();
    await jobs.begin();
  });
  after(async () => {
    await jobs?.close();
    await vm?.close();
  });
  const it = (name: string, run: () => Promise<void>) =>
    test(name, async (t) => {
      t.after(() => t.passed || console.error(jobs.hub.printed()));
      await run();
    });

  it("a job begins at once with their own words, and the chat that asked is told", async () => {
    const WROTE =
      "Compare three hotels in Lisbon, as on https://hotels.example. And what's on today?";
    const asked = await jobs.asks(WROTE);
    assert.ok(toolsOf(asked).includes("jobs"));
    const begun = await jobs.call(asked, "jobs", START);
    const { id, ...row } = await jobs.jobOf(START.title);
    assert.deepEqual(begun.output, { id, title: START.title, state: "working" });
    assert.equal(row.state, "working");

    const work = await jobs.mac.next("the job");
    assert.equal(work.session, row.session);
    assert.equal(work.text, DO_JOB);
    assert.deepEqual(
      work.history.map(({ who, text }) => [who, text]),
      [
        ["person", WROTE],
        ["agent", `${FROM_AGENT}\n\n${START.brief}`],
      ],
    );
    assert.equal(work.app, "claude");
    assert.equal(work.work, "cloud");
    // The chat goes on meanwhile, and is told once it is free.
    await jobs.mac.say(work, "Hotel Alma is the best.");
    await jobs.jobIs(START.title, { state: "done" });
    await jobs.mac.say(begun, "On the hotels now. Today: the review at 11.");
    assert.match(await jobs.told(START.title), /ended="done">\nHotel Alma is the best\.\n/);

    // Its card has a place, and it is in no list of chats.
    const main = await jobs.main();
    const { jobs: listed } = await jobs.hub.read<{ jobs: object[] }>(
      `conversations/${main.id}/jobs`,
    );
    const [turn] = asked.turn.split(".").slice(-1);
    assert.partialDeepStrictEqual(listed, [
      { id, title: START.title, state: "done", askedSession: main.session, askedTurn: turn },
    ]);
    const { conversations } = await jobs.hub.read<{ conversations: { id: string }[] }>(
      "conversations",
    );
    assert.ok(!conversations.some((chat) => chat.id === id));
    assert.deepEqual(jobs.hub.asked, []);

    // Our cloud's model has none, and is not told that how they stand has changed. Their own plan is, right after.
    const title = "Hotels by the sea";
    await jobs.hub.db.superuser(`update conversation set title = '${title}' where id = '${id}'`);
    assert.equal((await jobs.hub.write(main.session, "What is new?", "cloud")).status, 202);
    const paid = await until("our cloud's model to be asked", () => jobs.hub.asked.pop());
    const tools = (JSON.parse(paid) as { tools: object[] }).tools.map((one) => JSON.stringify(one));
    const has = (tool: string) => tools.some((one) => one.includes(`"name":"${tool}"`));
    assert.deepEqual([has("read_page"), has("jobs")], [true, false]);
    assert.ok(!paid.includes(title));
    const next = await jobs.asks("And now?");
    assert.ok(next.history.some(({ text }) => text.startsWith(JOBS_NOW) && text.includes(title)));
    await jobs.mac.say(next, "Nothing.");
  });

  it("what they picked for a message answers the work it begins, the telling of it and a routine too", async () => {
    const { hub, mac } = jobs;
    const plan = ({ app, model, effort }: Turn) => [app, model, effort];
    // And what the page draws that it came from, but for a routine, which is read in any window for months.
    const draws = ({ about }: Turn) => about.includes("`ticket` code block");
    const pick = {
      ...{ "x-oryxa-model": "claude-haiku-4-5", "x-oryxa-effort": "low" },
      "x-oryxa-draws": "mail, ticket",
    };
    const haiku = ["claude", "claude-haiku-4-5", "low"];
    const main = await jobs.main();
    assert.equal((await hub.write(main.session, "Sort my post", "claude", pick)).status, 202);
    const asked = await mac.next("their message");
    assert.deepEqual(plan(asked), haiku);
    const begun = await jobs.call(asked, "jobs", { ...START, title: "Post" });
    const { id } = begun.output as { id: string };
    const work = await mac.next("the job");
    assert.deepEqual([...plan(work), draws(work)], [...haiku, true]);
    // Set by that same message: it is theirs each time that it comes, also once it was changed.
    await hub.db.superuser("update agent set permission = 'do_anything'");
    const set = { action: "set", kind: "task", text: "Read my post", cron: "0 12 * * *" };
    const had = hub.clocks.length;
    const made = await jobs.call(begun, "eve__tool", { name: "schedules", input: set });
    const clock = await until("its clock", () => hub.clocks[had]);
    const { one } = made.output as { one: { id: string } };
    const change = { ...{ action: "change", id: one.id, was: set.text }, cron: "0 13 * * *" };
    const text = "Read my post and sort it";
    const changed = await jobs.call(made, "eve__tool", {
      name: "schedules",
      input: { ...change, text },
    });
    assert.partialDeepStrictEqual(changed.output, { status: "on", one: { text } });
    await hub.db.superuser("update agent set permission = 'ask'");
    await mac.say(changed, "On it.");

    await mac.say(work, "Sorted.");
    const told = await mac.next("the main chat to be told");
    assert.deepEqual([told.session, ...plan(told), draws(told)], [main.session, ...haiku, true]);
    await mac.say(told, "It is sorted.");
    await jobs.isTold("Post");
    // Its next step is the same job's, whatever they have picked by then.
    const more = await jobs.call(await jobs.asks("And the letters"), "jobs", {
      ...{ action: "tell", id, words: "The letters too." },
    });
    await mac.say(more, "Told it.");
    const again = await mac.next("its next step");
    assert.deepEqual([...plan(again), draws(again)], [...haiku, true]);
    await mac.say(again, "Sorted too.");
    await jobs.told("Post");
    // What they write there is from a page that says neither.
    assert.equal((await hub.write(again.session, "Thanks")).status, 202);
    const thanks = await mac.next("their thanks");
    assert.deepEqual([...plan(thanks), draws(thanks)], ["claude", undefined, undefined, false]);
    await mac.say(thanks, "You are welcome.");

    jobs.ticks.set(text, clock.Target.Input);
    const routine = await jobs.run(text);
    assert.deepEqual([...plan(routine), draws(routine)], [...haiku, false]);
    await mac.say(routine, "Nothing new.");
    const last = await mac.next("the main chat to be told of it");
    assert.deepEqual([...plan(last), draws(last)], [...haiku, false]);
    await mac.say(last, "Nothing new.");
    // One that was set with nothing picked goes by that app's own default.
    const plain = await jobs.run(NOTES);
    assert.deepEqual(plan(plain), ["claude", undefined, undefined]);
    await mac.say(plain, "Sorted.");
    await jobs.told(NOTES);
  });

  it("a job says how far it is, in counts, and its card and a look have the last of them", async () => {
    const asked = await jobs.asks("Sort my receipts");
    const begun = await jobs.call(asked, "jobs", { ...START, title: "Receipts" });
    const { id } = begun.output as { id: string };
    const work = await jobs.mac.next("the job");
    assert.match(work.text, /`jobs`, `progress`/);
    const main = await jobs.main();
    const listed = async () =>
      (
        await jobs.hub.read<{ jobs: { id: string; progress?: object }[] }>(
          `conversations/${main.id}/jobs`,
        )
      ).jobs.find((job) => job.id === id) ?? assert.fail("it is not listed");
    assert.ok(!("progress" in (await listed())));
    const first = await jobs.call(work, "jobs", { action: "progress", done: 0, of: 37 });
    assert.deepEqual(first.output, { done: 0, of: 37 });
    let step = await jobs.call(first, "jobs", { action: "progress", done: 31, of: 37 });
    const wrongs: Record<string, string | number>[] = [
      { done: 38, of: 37 },
      { done: 5 },
      { done: 0.5, of: 1 },
      { done: 1, of: 2, id },
    ];
    for (const wrong of wrongs) {
      step = await jobs.call(step, "jobs", { action: "progress", ...wrong });
      assert.equal(step.isError, true, JSON.stringify(wrong));
    }
    assert.deepEqual((await listed()).progress, { done: 31, of: 37 });
    // The chat that asked is no job, and has no count of its own.
    const none = await jobs.call(begun, "jobs", { action: "progress", done: 1, of: 2 });
    assert.partialDeepStrictEqual(none.output, { status: "refused" });
    const look = await jobs.call(none, "jobs", { action: "look", id });
    assert.partialDeepStrictEqual(look.output, {
      state: "working",
      progress: { done: 31, of: 37 },
    });
    await jobs.mac.say(step, "Sorted.");
    await jobs.mac.say(look, "On it.");
    await jobs.told("Receipts");
    assert.deepEqual((await listed()).progress, { done: 31, of: 37 }, "where it ended");
    // More work is another count.
    const words = "Now those of November";
    const more = await jobs.call(await jobs.asks("And November?"), "jobs", {
      action: "tell",
      id,
      words,
    });
    const again = await jobs.mac.next("its next step");
    assert.ok(!("progress" in (await listed())));
    await jobs.mac.say(again, "Sorted too.");
    await jobs.mac.say(more, "On it.");
    await jobs.told("Receipts");
  });

  it("an address that they gave is theirs in the job too, and one that only an agent wrote is not", async () => {
    const [theirs, other] = ["https://menu.example/a?table=2", "https://other.example/b"];
    // What a reply that they stopped had said comes with their next message, and is no word of theirs.
    const stopped = await jobs.asks("What is on the menu?");
    await jobs.mac.tell(stopped, [{ type: "text", text: `See ${other}` }]);
    await jobs.cancel(stopped.session);
    await jobs.kept(stopped);
    const wrote = `Look at ${theirs} and book it`;
    const asked = await jobs.asks(wrote);
    const begun = await jobs.call(asked, "jobs", {
      ...{ ...START, title: "A dinner", browser: true, brief: `Book it, also see ${other}` },
    });
    const { id } = begun.output as { id: string };
    await jobs.mac.say(begun, "On it.");
    const work = await jobs.mac.next("the job");
    assert.deepEqual([work.history[0]?.who, work.history[0]?.text], ["person", wrote]);
    const no = await jobs.opens(work, other);
    assert.match(String(no.output), /The person did not give this address/);
    const yes = await jobs.opens(no, theirs);
    assert.ok(String(yes.output).startsWith(`The page at ${theirs}`));
    // And what they write later, which comes with a correction.
    const later = "https://menu.example/c";
    const words = `They mean another page: ${other}`;
    const more = await jobs.call(await jobs.asks(`No, ${later}`), "jobs", {
      ...{ action: "tell", id, words },
    });
    await jobs.mac.say(more, "Told it.");
    const again = await jobs.mac.next("the correction");
    const still = await jobs.opens(again, other);
    assert.match(String(still.output), /The person did not give this address/);
    const last = await jobs.opens(still, later);
    assert.equal(last.isError, false);
    await jobs.mac.say(last, "Booked.");
    await jobs.told("A dinner");
  });

  it("a file that they attached is told to the job, by its name and its place", async () => {
    const data = `data:text/csv;base64,${btoa("Alma,140")}`;
    const file = { type: "file", filename: "quotes.csv", mediaType: "text/csv", data };
    const wrote = { type: "text", text: "Compare the quotes in this file" };
    const line =
      /^\(They attached "quotes\.csv"\. .+ on their cloud computer: \/workspace\/\S+\/quotes\.csv\)$/;
    for (const [title, message] of [
      ["Quotes", [wrote, file]],
      ["Only a file", [file]],
    ] as const) {
      const { session } = await jobs.main();
      assert.equal((await jobs.hub.write(session, message)).status, 202);
      const asked = await jobs.mac.next("their message with a file");
      const begun = await jobs.call(asked, "jobs", { ...START, title });
      await jobs.mac.say(begun, "On it.");
      const work = await jobs.mac.next("the job");
      const [theirs] = work.history;
      const [place = "", ...words] = (theirs?.text ?? "").split("\n\n").reverse();
      assert.deepEqual([theirs?.who, words], ["person", title === "Quotes" ? [wrote.text] : []]);
      assert.match(place, line);
      await jobs.mac.say(work, "Alma is cheaper.");
      await jobs.told(title);
    }
  });

  it("a document that a job writes is on its card, and is named and can be read as they are told", async () => {
    const title = "Plan the trip";
    const begun = await jobs.call(await jobs.asks("Plan our trip"), "jobs", { ...START, title });
    const work = await jobs.mac.next("the job");
    // It has the rules for one, and none that speak of a job which writes it.
    assert.match(work.about, /write it with `document`/);
    assert.doesNotMatch(work.about, /A long one is a job's work/);
    const text = "# Monday\n\nThe train at nine.";
    const wrote = await jobs.call(work, "document", { action: "write", title: "Lisbon", text });
    const { id, version } = wrote.output as { id: string; version: number };
    await jobs.mac.say(begun, "On the plan now.");
    await jobs.mac.say(wrote, "Three days, by train.");
    const turn = await jobs.mac.next("the main chat to be told");
    const document = { id, title: "Lisbon", version };
    assert.ok(resultsIn(turn).includes(` documents=${JSON.stringify([document])}>\nThree days`));
    const { jobs: listed } = await jobs.hub.read<{ jobs: { title: string }[] }>(
      `conversations/${(await jobs.main()).id}/jobs`,
    );
    assert.partialDeepStrictEqual(
      listed.find((job) => job.title === title),
      { documents: [document] },
    );
    let step = await jobs.call(turn, "document", { action: "read", id });
    assert.partialDeepStrictEqual(step, { isError: false, output: { document, text } });
    for (const input of [
      { action: "write", title: "Lisbon again", text },
      { action: "edit", id, text },
    ] as Record<string, string>[]) {
      step = await jobs.call(step, "document", input);
      assert.equal(step.isError, true, input.action);
    }
    const { documents } = await jobs.hub.read<{ documents: object[] }>("documents");
    assert.partialDeepStrictEqual(documents, [document]);
    assert.equal(documents.length, 1);
    await jobs.mac.say(step, "Your plan is ready: three days, by train.");
    await jobs.isTold(title);
  });

  it("a job has no jobs, and neither has a scheduled run or a chat for a shared one", async () => {
    const asked = await jobs.asks("Look for trains");
    const begun = await jobs.call(asked, "jobs", { ...START, title: "Trains" });
    const work = await jobs.mac.next("the job");
    const inside = await jobs.call(work, "jobs", { ...START, title: "One more" });
    assert.equal(inside.isError, true);
    assert.match(String(inside.output), /^This is a job itself/);
    await jobs.mac.say(inside, "Two trains.");
    await jobs.mac.say(begun, "On it.");
    await jobs.told("Trains");

    const task = await jobs.run(NOTES);
    assert.doesNotMatch(task.about, /# Jobs/);
    const run = await jobs.call(task, "jobs", { ...START, title: "One more" });
    assert.match(String(run.output), /^A scheduled run has no jobs/);
    await jobs.mac.say(run, "Sorted.");
    await jobs.told(NOTES);

    const { id, session } = await jobs.chat();
    // One that it began before it was shared is not told of there, though it has changed since.
    assert.equal((await jobs.hub.write(session, "Look for buses")).status, 202);
    const own = await jobs.mac.next("their message in a chat of their own");
    const buses = await jobs.call(own, "jobs", { ...START, title: "Buses" });
    await jobs.mac.say(await jobs.mac.next("its job"), "Two buses.");
    await jobs.mac.say(buses, "On it.");
    const back = await jobs.mac.next("that chat to be told");
    const notes = (turn: Turn) => turn.history.filter(({ text }) => text.startsWith(JOBS_NOW));
    assert.equal(notes(back).length, 1);
    await jobs.mac.say(back, "There are two.");
    await jobs.isTold("Buses");
    await jobs.hub.db.superuser("update conversation set title = 'Coaches' where title = 'Buses'");
    await jobs.shares(id);
    assert.equal((await jobs.hub.write(session, "And flights")).status, 202);
    const shared = await jobs.mac.next("their message there");
    assert.equal(notes(shared).length, 1);
    assert.doesNotMatch(shared.about, /# Jobs/);
    const there = await jobs.call(shared, "jobs", { ...START, title: "One more" });
    assert.match(String(there.output), /^Not in a chat that works for a shared one/);
    await jobs.mac.say(there, "Then here.");
    assert.equal((await jobs.titled("One more")).length, 0);
  });

  it("only the one job that was given the browser has it, and the rest are told who", async () => {
    const asked = await jobs.asks("Book a table, a taxi and a room");
    assert.ok(toolsOf(asked).includes("browser_open"));
    const table = await jobs.call(asked, "jobs", { ...START, title: "A table", browser: true });
    const first = await jobs.mac.next("the first");
    assert.ok(toolsOf(first).includes("browser_open"));
    // The second that needs it waits in line, and one that does not goes ahead of it.
    const taxi = await jobs.call(table, "jobs", { ...START, title: "A taxi", browser: true });
    assert.partialDeepStrictEqual(taxi.output, {
      state: "in_line",
      waits_for: 'the browser, which this job has: "A table"',
    });
    const room = await jobs.call(taxi, "jobs", { ...START, title: "A room" });
    const other = await jobs.mac.next("the one without");
    for (const tool of ["browser_open", "browser_look", "browser_act", "computer"])
      assert.ok(!toolsOf(other).includes(tool), tool);
    // What else is at work is told as what it is: data, and no word of theirs.
    const beside = other.history.find(({ text }) => text.includes('["A table"]'));
    assert.equal(beside?.who, "agent");
    // Nor is it taken from under it by the chat.
    const look = await jobs.call(room, "browser_look", {});
    assert.equal(look.isError, true);
    assert.match(String(look.output), /"A table"/);
    await jobs.mac.say(look, "On all three.");
    await jobs.mac.say(other, "A room is found.");
    await jobs.told("A room");
    // In a chat that works for a shared one it hears so too, and not what the job is.
    const { id, session } = await jobs.chat();
    await jobs.shares(id);
    assert.equal((await jobs.hub.write(session, "Open the menu")).status, 202);
    const shared = await jobs.call(await jobs.mac.next("their message there"), "browser_look", {});
    assert.match(String(shared.output), /has the browser now\. Tell them that/);
    assert.doesNotMatch(String(shared.output), /table/i);
    await jobs.mac.say(shared, "It is busy.");

    // One that waits for an answer keeps it.
    await jobs.ask(first, "For two?");
    await jobs.jobIs("A table", { state: "asking" });
    await jobs.nothingComes("the second still waits for the browser");
    assert.equal((await jobs.hub.write((await jobs.jobOf("A table")).session, "Yes")).status, 202);
    await jobs.mac.say(await jobs.mac.next("their answer"), "Booked for two.");
    await jobs.told("A table");
    const second = await jobs.mac.next("the second");
    assert.ok(toolsOf(second).includes("browser_open"));
    await jobs.mac.say(second, "The taxi is booked.");
    await jobs.told("A taxi");
  });

  it("another agent of theirs does a job by its own rules, and only their main one gives it any", async () => {
    type Made = { agent: { id: string } };
    const make = async (name: string) =>
      ((await (await jobs.hub.post("agents", { name })).json()) as Made).agent.id;
    const change = (id: string, set: object) =>
      fetch(`${jobs.hub.url}/eve/v1/hub/agents/${id}`, {
        ...{ method: "PATCH", headers: jobs.hub.headers, body: JSON.stringify(set) },
      });
    const clerk = { id: await make("Clerk"), name: "Clerk" };
    const lease = {
      ...{ action: "start", title: "The lease", agent: clerk },
      brief: "Sum up https://law.example/lease",
    };
    const asked = await jobs.asks("Let Clerk look at the lease");
    assert.match(asked.about, /"Clerk" \(id .+with `jobs`/);
    const begun = await jobs.call(asked, "jobs", lease);
    const { id } = begun.output as { id: string };
    const work = await jobs.mac.next("Clerk");
    assert.match(work.about, /You are called "Clerk"/);
    assert.doesNotMatch(work.about, /# Jobs|other agents/);
    assert.equal(work.permission, "ask");
    // Nobody gave it that address: the Mac app opens one from the person's own words unasked.
    assert.deepEqual(
      work.history.map(({ who, text }) => [who, text.includes("law.example")]),
      [
        ["person", false],
        ["agent", true],
      ],
    );
    // Told more, it is named, so that a card can say whose job that is.
    const unnamed = await jobs.call(begun, "jobs", { action: "tell", id, words: "In a line." });
    assert.ok(
      String(unnamed.output).endsWith(
        ` Name it: ${JSON.stringify({ agent: clerk, title: "The lease" })}`,
      ),
    );
    const tell = {
      ...{ action: "tell", id, words: "In one line." },
      ...{ agent: clerk, title: "The lease" },
    };
    const named = await jobs.call(unnamed, "jobs", tell);
    assert.partialDeepStrictEqual(named.output, { id, state: "working" });
    await jobs.mac.say(await jobs.mac.next("Clerk again"), "It ends in May.");

    type Listed = { agents: { id: string; name: string }[] };
    const { agents } = await jobs.hub.read<Listed>("agents");
    const self = agents.find(({ id }) => id !== clerk.id);
    assert.ok(self);
    let step = named;
    const refused = async (agent: typeof clerk, why: RegExp) => {
      step = await jobs.call(step, "jobs", { ...lease, title: "Refused", agent });
      assert.equal(step.isError, true);
      assert.match(String(step.output), why);
    };
    await refused({ id: clerk.id, name: "Lawyer" }, /^They have no such agent/);
    // By the name that it goes by while it has none.
    await refused({ id: self.id, name: "Atlas" }, /^That is you/);
    assert.equal((await change(clerk.id, { state: "paused" })).status, 200);
    await refused(clerk, /^"Clerk" is off/);
    assert.equal((await change(clerk.id, { state: "idle" })).status, 200);
    await jobs.mac.say(step, "Clerk is on it.");
    await jobs.told("The lease");

    // One that may change things alone does so only after a yes, for what it is told later too.
    assert.equal((await change(clerk.id, { permission: "do_anything" })).status, 200);
    const card = async (input: object, optionId: string, says: string[]) => {
      const answer = jobs.call(await jobs.asks("And the other lease"), "jobs", input as never);
      const [one] = await until("the card", async () => {
        const { open } = await jobs.hub.read<{ open: { id: string; prompt: string }[] }>("inbox");
        return open.length > 0 && open;
      });
      assert.equal(jobs.mac.left(), 0, "nothing before the yes");
      assert.deepEqual(one?.prompt.split("\n"), [
        ...["Give one of your agents this work?", "Agent: Clerk"],
        ...["Permission: may change things without asking you", ...says],
        "With it goes: your newest message here",
      ]);
      assert.ok((await jobs.hub.post(`inbox/${one?.id}`, { optionId })).ok);
      const done = await answer;
      assert.equal(done.isError, optionId === "deny");
      return done;
    };
    const sum = "Work: Sum up https://law.example/lease";
    const no1 = await card({ ...lease, title: "Refused" }, "deny", ["Job: Refused", sum]);
    await jobs.mac.say(no1, "Then not.");
    const title = "Another lease";
    const its = [`Job: ${title}`, "Browser: may open pages, click and type there"];
    const yes = await card({ ...lease, title, browser: true }, "approve", [...its, sum]);
    const free = await jobs.mac.next("Clerk, alone");
    assert.equal(free.permission, "do_anything");
    await jobs.mac.say(yes, "On it.");
    const other = (await jobs.jobOf(title)).id;
    // The card says which job it is and what that has, so neither can be named wrong.
    for (const wrong of [{ title }, { browser: true }] as Record<string, string | true>[]) {
      const input = { ...tell, id: other, ...wrong };
      const named = await jobs.call(await jobs.asks("In a line"), "jobs", input);
      assert.match(String(named.output), /Name it: .+"title":"Another lease","browser":true\}$/);
      await jobs.mac.say(named, "Then so.");
    }
    const right = { ...tell, id: other, title, browser: true };
    const more = await card(right, "approve", [...its, "Work: In one line."]);
    await jobs.mac.say(await jobs.mac.next("Clerk, told more"), "In June.");
    await jobs.mac.say(more, "Told it.");
    await jobs.told(title);
    assert.equal((await jobs.titled("Refused")).length, 0);

    // It has jobs of its own in a chat of theirs with it, and gives no other agent any.
    const { session } = await jobs.chat(clerk.id);
    assert.equal((await jobs.hub.write(session, "Look into it")).status, 202);
    const there = await jobs.mac.next("their message there");
    const tutor = { id: await make("Tutor"), name: "Tutor" };
    const no = await jobs.call(there, "jobs", { ...START, title: "Refused", agent: tutor });
    assert.match(String(no.output), /^Only their main agent/);
    const mine = await jobs.call(no, "jobs", { ...START, title: "Its own" });
    const inside = await jobs.mac.next("its own job");
    assert.match(inside.about, /You are called "Clerk"/);
    // No main agent had a hand in it.
    assert.deepEqual(inside.history.at(-1), {
      ...{ ...inside.history.at(-1), who: "agent", text: `${FROM_ITSELF}\n\n${START.brief}` },
    });
    await jobs.mac.say(mine, "On it.");
    await jobs.mac.say(inside, "Alma.");
    const back = await jobs.mac.next("that chat to be told");
    assert.equal(back.session, session);
    await jobs.mac.say(back, "Alma it is.");
    await jobs.isTold("Its own");
  });

  it("what it cannot take is refused, and so is a job that another chat began", async () => {
    const begun = await jobs.call(await jobs.asks("Look for boats"), "jobs", {
      ...{ ...START, title: "Boats" },
    });
    const { id } = begun.output as { id: string };
    const work = await jobs.mac.next("the job");
    await jobs.mac.say(begun, "On it.");
    const { session } = await jobs.chat();
    assert.equal((await jobs.hub.write(session, "And the boats?")).status, 202);
    let step = await jobs.mac.next("their message there");
    const answers = async (input: object) => {
      const down = await jobs.call(step, "jobs", input as never);
      step = { ...step, at: down.at };
      return down;
    };
    for (const input of [
      { action: "start", title: "Refused" },
      { ...START, title: "Refused", id },
      { ...START, title: "x".repeat(81) },
      { ...START, title: "Refused", seat: "codex" },
      { action: "tell", id },
      { action: "look" },
      { action: "stop" },
      { action: "stop", id, all: true },
    ])
      assert.equal((await answers(input)).isError, true, JSON.stringify(input));
    for (const input of [
      { action: "look", id },
      { action: "tell", id, words: "Stop looking." },
    ])
      assert.partialDeepStrictEqual((await answers(input)).output, { status: "refused" });
    for (const input of [
      { action: "stop", id },
      { action: "stop", all: true },
    ])
      assert.deepEqual((await answers(input)).output, { stopped: [] });
    await jobs.mac.say(step, "Those are for the other chat.");
    await jobs.jobIs("Boats", { state: "working" });
    assert.equal((await jobs.titled("Refused")).length, 0);
    await jobs.mac.say(work, "One boat.");
    await jobs.told("Boats");
  });

  it("a fourth waits in line, and the chat still answers", async () => {
    let step: { turn: string; at: number } = await jobs.asks("Four things");
    const works = [];
    for (const title of ["One", "Two", "Three", "Four"]) {
      const begun = await jobs.call(step, "jobs", { ...START, title });
      const { state } = begun.output as { state: string };
      assert.equal(state, title === "Four" ? "in_line" : "working", title);
      if (state === "working") works.push(await jobs.mac.next(title));
      step = begun;
    }
    await jobs.mac.say(step, "On three of them.");
    await jobs.nothingComes("there is no place for it");
    // Two that a clock began make it five, the most there are for everyone.
    const tasks = [await jobs.run(NOTES), await jobs.run(HOTELS)];
    await jobs.mac.say(await jobs.asks("Are you there?"), "I am.");
    for (const task of tasks) await jobs.mac.say(task, "Nothing new.");
    await jobs.toldInParts(NOTES, HOTELS);
    const [one, two, three] = works;
    assert.ok(one && two && three);
    // One that asks holds no place.
    await jobs.ask(one, "Which one?");
    const four = await jobs.mac.next("the one in line");
    assert.match(four.history.at(-1)?.text ?? "", /Compare three hotels/);
    const { session } = await jobs.jobOf("One");
    assert.equal((await jobs.hub.write(session, "The first")).status, 202);
    const all = [await jobs.mac.next("the answered one"), two, three, four];
    await Promise.all(all.map((turn, n) => jobs.mac.say(turn, `Result ${n}.`)));
    for (const title of ["One", "Two", "Three", "Four"]) await jobs.jobIs(title, { state: "done" });
    await jobs.toldInParts("One", "Two", "Three", "Four");
  });

  it("one in line does not begin while its agent is off, and does once that is on again", async () => {
    type Listed = { agents: { id: string; kind: string }[] };
    const { agents } = await jobs.hub.read<Listed>("agents");
    const main = agents.find(({ kind }) => kind === "main");
    const turns = async (state: "paused" | "idle") => {
      const init = { method: "PATCH", headers: jobs.hub.headers, body: JSON.stringify({ state }) };
      assert.ok((await fetch(`${jobs.hub.url}/eve/v1/hub/agents/${main?.id}`, init)).ok);
    };
    let step: { turn: string; at: number } = await jobs.asks("Four more things");
    const works = [];
    for (const title of ["Five", "Six", "Seven", "Eight"]) {
      step = await jobs.call(step, "jobs", { ...START, title });
      if (title !== "Eight") works.push(await jobs.mac.next(title));
    }
    await jobs.mac.say(step, "On three of them.");
    await turns("paused");
    for (const work of works) await jobs.mac.say(work, "Done.");
    for (const title of ["Five", "Six", "Seven"]) await jobs.jobIs(title, { state: "done" });
    await jobs.nothingComes("nothing runs for an agent that is off");
    await jobs.jobIs("Eight", { state: "in_line" });
    await turns("idle");
    // An open page asks how they stand, which looks again.
    const { id } = await jobs.main();
    await jobs.hub.read(`conversations/${id}/jobs`);
    const given: Turn[] = [];
    while (given.length < 2)
      given.push(await jobs.mac.next("the last job, and the chat to be told"));
    const [last, told] = given.sort((a, b) => +(b.text === DO_JOB) - +(a.text === DO_JOB));
    assert.ok(last && told);
    assert.equal(last.text, DO_JOB);
    await jobs.mac.say(last, "Done.");
    await jobs.mac.say(told, "Three are done.");
    await jobs.toldInParts("Eight");
  });

  it("beyond ten open ones no more is begun", async () => {
    const asked = await jobs.asks("One more");
    const main = await jobs.main();
    await jobs.hub.db.superuser(
      `with own as (select org_id, person_id from conversation where id = '${main.id}'),
            chats as (insert into conversation (org_id, person_id, id, title, kind)
                      select org_id, person_id, gen_random_uuid(), 'Many', 'job'
                        from own, generate_series(1, 10) returning org_id, person_id, id)
       insert into job (org_id, person_id, conversation_id, asked_in, state, seat, work)
       select org_id, person_id, id, '${main.id}', 'asking', 'claude', 'mac' from chats`,
    );
    const no = await jobs.call(asked, "jobs", { ...START, title: "Too many" });
    assert.partialDeepStrictEqual(no.output, { status: "refused" });
    assert.equal((await jobs.titled("Too many")).length, 0);
    await jobs.hub.db.superuser("update job set state = 'stopped' where state = 'asking'");
    await jobs.mac.say(no, "That is too many.");
  });
});
