// The tool `jobs` in a real hub (ORY-432): what an agent on the person's own plan begins, corrects, stops
// and looks at, and what its jobs may not.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DO_JOB, FROM_AGENT } from "#lib/session-view.ts";
import type { Turn } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";
import { HOTELS, type JobHub, jobHub, NOTES } from "./job-hub.ts";

const START = { action: "start", title: "Three hotels in Lisbon", brief: "Compare three hotels." };
const toolsOf = (turn: Turn) => turn.tools.map(({ name }) => name);

describe("the tool jobs", needsDatabase, () => {
  let jobs: JobHub;
  before(async () => {
    jobs = await jobHub();
    await jobs.begin();
  });
  after(() => jobs?.close());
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
    const run = await jobs.call(task, "jobs", { ...START, title: "One more" });
    assert.match(String(run.output), /^A scheduled run has no jobs/);
    await jobs.mac.say(run, "Sorted.");
    await jobs.told(NOTES);

    const { id, session } = await jobs.chat();
    await jobs.hub.db.superuser(
      `with own as (select org_id, person_id, id from conversation where id = '${id}'),
            chat as (insert into shared_chat (org_id, id, title, started_by)
                     select org_id, gen_random_uuid(), 'Trip', person_id from own returning id)
       insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
       select org_id, (select id from chat), person_id, id from own`,
    );
    assert.equal((await jobs.hub.write(session, "And flights")).status, 202);
    const shared = await jobs.mac.next("their message there");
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
    await jobs.told(NOTES, HOTELS);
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
    const told = await jobs.mac.next("the main chat to be told");
    await jobs.mac.say(told, "All done.");
    for (const title of ["One", "Two", "Three", "Four"]) await jobs.isTold(title);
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
