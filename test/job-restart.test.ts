// Jobs over a hub that goes down, and the check that finds the ones where nothing goes on (ORY-432). As
// test/job.test.ts, with which it could be one file: apart, they run side by side.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { MacPrompt } from "#lib/mac-prompt-schema.ts";
import { GO_ON, HAND_OVER } from "#lib/session-view.ts";
import { MAC, until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";
import { HOTELS, type JobHub, jobHub, NOTES, resultsIn } from "./job-hub.ts";

describe("jobs and a hub that goes down", needsDatabase, () => {
  let jobs: JobHub;
  before(async () => {
    jobs = await jobHub({ lasts: true });
    await jobs.begin();
  });
  after(() => jobs?.close());
  const it = (name: string, run: () => Promise<void>) =>
    test(name, async (t) => {
      t.after(() => t.passed || console.error(jobs.hub.printed()));
      await run();
    });
  const sql = (text: string) => jobs.hub.db.superuser(text);

  it("the hub as it is built and started for people finds the skills that we offer", async () => {
    const { ours } = await jobs.hub.read<{ ours: { name: string }[] }>("skills");
    assert.ok(ours.some(({ name }) => name === "weekly-report"));
  });

  it("one that was on its way, or was told, comes no second time", async () => {
    await jobs.mac.say(await jobs.run(NOTES), "Sorted 12 notes.");
    const turn = await jobs.mac.next("the main chat to be told");
    const { batch } = await jobs.jobOf(NOTES);
    await jobs.restart();
    await jobs.wake();
    // eve goes on with that turn by itself.
    const again = await jobs.mac.next("the step again");
    assert.equal(again.turn, turn.turn);
    await jobs.mac.say(again, "Your notes are sorted.");
    await jobs.isTold(NOTES);
    await jobs.kept(again);

    // Down between the end of that reply and the mark for it.
    await jobs.restart(() => sql(`update job set handed_turn = null, batch = '${batch}'`));
    await jobs.wake();
    await jobs.isTold(NOTES);
    await jobs.nothingComes("they were told in that reply");

    // Down between the mark and the message, which goes out now with the same id.
    const next = randomUUID();
    await jobs.restart(() => sql(`update job set handed_turn = null, batch = '${next}'`));
    await jobs.wake();
    const sent = await jobs.mac.next("the main chat to be told");
    assert.match(resultsIn(sent), /Sorted 12 notes\./);
    assert.equal((await jobs.jobOf(NOTES)).batch, next);
    await jobs.mac.say(sent, "Your notes are sorted.");
    await jobs.isTold(NOTES);
  });

  it("one that paused as the hub went down, before eve had that, ends in the same turn", async () => {
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [{ type: "text", text: "Half of them" }]);
    // eve takes a moment longer to write down whatever it does.
    await jobs.hub.world(
      `create function workflow.slow() returns trigger language plpgsql
         as $f$ begin perform pg_sleep(1.5); return new; end $f$;
       create trigger slow before insert on workflow.workflow_stream_chunks
         for each statement execute function workflow.slow()`,
    );
    await jobs.sleep();
    await jobs.jobIs(NOTES, { state: "paused" });
    await jobs.restart(() => jobs.hub.world("drop function workflow.slow cascade"));
    await jobs.wake();
    const again = await jobs.mac.next("the step again");
    assert.equal(again.turn, task.turn);
    await jobs.mac.say(again, "All 15 are sorted.");
    assert.match(await jobs.told(NOTES), /ended="done">\nAll 15 are sorted\.\n/);
  });

  type Items = { open: { id: string; macPrompt?: object }[] };
  const open = async () => (await jobs.hub.read<Items>("inbox")).open;
  /** Their app asks this in the chat of a job, and the hub goes down while it waits for the answer. */
  async function asksOver(call: string, prompt: MacPrompt) {
    const { session } = await jobs.jobOf(NOTES);
    assert.equal((await jobs.hub.write(session, "Now the old ones")).status, 202);
    const work = await jobs.mac.next("their message there");
    const asked = { type: "prompt", call, text: "Which year?", prompt } as const;
    assert.equal(await jobs.mac.tell(work, [asked]), 200);
    const [item] = await until("its card", async () => {
      const items = await open();
      return items.length === 1 && items;
    });
    await jobs.restart();
    await jobs.wake();
    return { session, work, item };
  }
  const resultOf = async (call: string) =>
    until("the answer on their Mac", () =>
      jobs.mac.downs.filter((down) => down.type === "result").find((down) => down.call === call),
    );

  it("one whose app waits with a question still asks it after a restart, and goes on with the answer", async () => {
    const questions = [{ question: "Which year?", options: [], many: false }];
    const { item } = await asksOver("p1", { kind: "question", questions });
    await jobs.looks("it waits for them");
    assert.deepEqual(await open(), [item]);
    const answer = await fetch(`${jobs.hub.url}/eve/v1/hub/inbox/${item?.id}`, {
      ...{ method: "POST", headers: { ...jobs.hub.headers, "x-oryxa-mac": MAC } },
      body: JSON.stringify({ text: "2019" }),
    });
    assert.deepEqual(await answer.json(), { ok: true, status: "ok" });
    const result = await resultOf("p1");
    assert.match(JSON.stringify(result.output), /2019/);
    await jobs.mac.say(result, "Sorted those of 2019.");
    assert.deepEqual(await open(), []);
    await jobs.nothingComes("that was no turn of the job's");
  });

  it("what was done on their Mac while the hub was down closes its card there", async () => {
    const address = { mode: "url", url: "https://notes.example" } as const;
    await asksOver("p2", {
      ...{ kind: "elicitation", serverName: "Notes", message: "Sign in", ...address },
    });
    const closes = async (call: string, key = MAC) => {
      const headers = { ...jobs.hub.headers, "x-oryxa-mac": key };
      const body = JSON.stringify({ call, reason: "completed" });
      const init = { method: "POST", headers, body };
      return (await fetch(`${jobs.hub.url}/eve/v1/hub/mac/prompt`, init)).status;
    };
    assert.equal(await closes("p2", "b2".repeat(32)), 409, "from no other Mac");
    assert.equal(await closes("p3"), 200, "one that nobody waits for");
    assert.equal((await open()).length, 1);
    await until("the hub to take it", async () => (await closes("p2")) === 200);
    const result = await resultOf("p2");
    assert.deepEqual(result.output, { kind: "elicitation", action: "accept" });
    await jobs.mac.say(result, "Signed in.");
    await until("the card to close", async () => (await open()).length === 0);
  });

  it("a stop after a restart tells their Mac, whose app still waits", async () => {
    const { session, work } = await asksOver("p4", { kind: "plan", plan: "1. Look" });
    await jobs.cancel(session);
    await until("the card to close", async () => (await open()).length === 0);
    await until("their Mac to be told", () =>
      jobs.mac.downs.some((down) => down.type === "stop" && down.turn === work.turn),
    );
  });

  it("one that was given up while its Mac was still at it goes on once that says so", async () => {
    const half = { type: "text", text: "Half of them" } as const;
    const whole = [
      half,
      { type: "text", text: " are sorted." },
      { type: "end", end: "done" },
    ] as const;
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [half]);
    await jobs.sleep();
    await jobs.jobIs(NOTES, { state: "paused" });
    await jobs.kept(task);
    await jobs.restart();
    await jobs.wake();
    // At a long command: it says nothing for longer than the check waits.
    await jobs.jobIs(NOTES, { state: "failed", why: "mac_closed" });
    assert.match(await jobs.told(NOTES), /could not finish: the Mac app was closed/);
    // The hub does not know that step any more: the app dials again, and is asked for all of it.
    const { turn, at } = task;
    assert.notEqual(await jobs.mac.tell({ turn, at }, [...whole]), 200);
    await jobs.sleep();
    await jobs.wake();
    const again = await until("the step again", () =>
      jobs.mac.downs.find((down) => down.type === "result" && down.turn === turn),
    );
    assert.ok("at" in again);
    assert.equal(await jobs.mac.tell({ turn, at: again.at }, [...whole]), 200);
    const on = await jobs.mac.next("it to go on");
    assert.deepEqual([on.session, on.text], [task.session, GO_ON]);
    await jobs.mac.say(on, "All 16 are sorted.");
    assert.match(await jobs.told(NOTES), /ended="done">\nAll 16 are sorted\.\n/);
  });

  it("a hand-over whose rest came as the hub went down is not told again", async () => {
    await jobs.mac.say(await jobs.run(NOTES), "Sorted 17 notes.");
    const turn = await jobs.mac.next("the main chat to be told");
    await jobs.mac.tell(turn, [{ type: "text", text: "Your notes" }]);
    await jobs.sleep();
    const { batch, id } = await jobs.tellingPaused(NOTES);
    await jobs.wake();
    const again = await jobs.mac.next("the step again");
    const end = [
      { type: "text", text: " are sorted." },
      { type: "end", end: "done" },
    ] as const;
    assert.equal(await jobs.mac.tell(again, [...end], 2), 200);
    await jobs.isTold(NOTES);
    // Down between the end of that rest and the mark for it.
    await jobs.restart(() =>
      sql(`update job set batch = '${batch}' where conversation_id = '${id}'`),
    );
    await jobs.wake();
    await jobs.isTold(NOTES);
    await jobs.nothingComes("they have heard all of it");
  });

  it("the check finds an end that was missed, and one where nothing goes on", async () => {
    await jobs.mac.say(await jobs.run(NOTES), "Sorted 13 notes.");
    await jobs.told(NOTES);
    await jobs.mac.say(await jobs.run(HOTELS), "Three hotels.");
    await jobs.told(HOTELS);
    const notes = await jobs.jobOf(NOTES);
    await jobs.restart(async () => {
      await sql("update job set state = 'working', heard_at = now() - interval '2 hours'");
      const missed = "ended_turn = null, handed_turn = null";
      await sql(`update job set ${missed} where conversation_id = '${notes.id}'`);
      // eve knows of no other turn of it: the hub was gone before that began.
    });
    const chat = await jobs.main();
    // A hub that has just started looks at none: eve has not taken up yet what ran.
    await jobs.hub.read(`conversations/${chat.id}/jobs`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal((await jobs.jobOf(HOTELS)).state, "working");
    // Nothing was heard of them for more than an hour.
    const listed = await jobs.hub.read<{ jobs: object[] }>(`conversations/${chat.id}/jobs`);
    assert.partialDeepStrictEqual(
      listed.jobs.map((one) => (one as { quiet?: true }).quiet),
      [true, true],
    );
    await until("both to be found", async () => {
      await jobs.hub.read(`conversations/${chat.id}/jobs`);
      // One after the other, in whatever order the database has them.
      const now = await Promise.all([jobs.jobOf(NOTES), jobs.jobOf(HOTELS)]);
      return now.every(({ state }) => state !== "working");
    });
    assert.partialDeepStrictEqual(await jobs.jobOf(NOTES), {
      ...{ state: "done", why: null, ended_turn: notes.ended_turn },
    });
    assert.partialDeepStrictEqual(await jobs.jobOf(HOTELS), { state: "failed", why: "error" });
    await jobs.wake();
    const results = await jobs.told(NOTES, HOTELS);
    assert.match(results, /ended="done">\nSorted 13 notes\.\n/);
    assert.match(results, /ended="could not finish: something went wrong">\nIt left no words\.\n/);
  });

  it("a paused one ends when its app was opened anew, or its Mac stays away for a day", async () => {
    const half = [{ type: "text", text: "Half of them" }] as const;
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [...half]);
    await jobs.sleep();
    await jobs.jobIs(NOTES, { state: "paused" });
    await jobs.kept(task);
    await jobs.restart();
    await jobs.wake("anew");
    await jobs.jobIs(NOTES, { state: "failed", why: "mac_closed" });
    assert.match(await jobs.told(NOTES), /the Mac app was closed">\nHalf of them\n/);

    await jobs.mac.tell(await jobs.run(NOTES), [...half]);
    await jobs.sleep();
    await jobs.jobIs(NOTES, { state: "paused" });
    const { id } = await jobs.main();
    const look = () => jobs.hub.read(`conversations/${id}/jobs`);
    // Under a day it is waited for.
    await sql("update job set heard_at = now() - interval '23 hours' where state = 'paused'");
    await look();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await jobs.jobIs(NOTES, { state: "paused" });
    await sql("update job set heard_at = now() - interval '25 hours' where state = 'paused'");
    await look();
    await jobs.jobIs(NOTES, { state: "failed", why: "mac_away" });
    await jobs.wake("anew");
    assert.match(await jobs.told(NOTES), /their Mac was away for over a day">\nHalf of them\n/);
  });

  it("what was stopped stays so over a restart, and what is in line begins once", async () => {
    // Paused, so that eve has nothing to go on with, and only their Mac still speaks of it.
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [{ type: "text", text: "Half of them" }]);
    await jobs.sleep();
    const { id } = await jobs.jobIs(NOTES, { state: "paused" });
    assert.equal((await jobs.hub.post("jobs/stop", { id })).status, 200);
    await jobs.restart();
    await jobs.wake();
    const late = [
      { type: "text", text: " are sorted." },
      { type: "end", end: "done" },
    ] as const;
    assert.equal(await jobs.mac.tell(task, [...late], 2), 200);
    await jobs.nothingComes("it was stopped");
    await jobs.jobIs(NOTES, { state: "stopped" });

    let step: { turn: string; at: number } = await jobs.asks("Four things");
    for (const title of ["One", "Two", "Three", "Four"]) {
      step = await jobs.call(step, "jobs", { action: "start", title, brief: "Do it." });
      if (title !== "Four") await jobs.mac.next(title);
    }
    await jobs.mac.say(step, "On three of them.");
    await jobs.nothingComes("the fourth waits in line");
    // The hub went down with the stop, before eve was told of it.
    await jobs.restart(() =>
      sql(
        "update job set state = 'stopped' where conversation_id = (select id from conversation where title = 'One')",
      ),
    );
    await jobs.jobIs("Four", { state: "in_line" });
    await jobs.wake();
    const works = ["Two", "Three", "Four"];
    // The first may be told before the last begins.
    let given = "";
    while (!works.every((title) => given.includes(`"${title}"`))) {
      const turn = await jobs.mac.next("what goes on, the one in line, and what came of them");
      if (turn.session === (await jobs.jobOf("One")).session) continue;
      if (turn.text === HAND_OVER) given += resultsIn(turn);
      await jobs.mac.say(turn, "Done it.");
    }
    assert.ok(!given.includes('"One"'));
    for (const title of works) await jobs.isTold(title);
    const { session } = await jobs.jobIs("One", { state: "stopped" });
    const ends = (await jobs.hub.facts(session)).filter(({ type }) => type === "turn.settled");
    assert.match(JSON.stringify(ends.at(-1)), /"outcome":"cancelled"/);
  });

  it("after an upgrade of eve the main chat hears of what broke off, and of another chat's", async () => {
    // As if another version had begun all that is there.
    const upgrade = () =>
      jobs.hub.world(
        `update workflow.workflow_runs set attributes = attributes || '{"$eve.version": "1.0.0"}'`,
      );
    await jobs.mac.say(await jobs.run(NOTES), "Sorted 14 notes.");
    const turn = await jobs.mac.next("the main chat to be told");
    const { batch } = await jobs.jobOf(NOTES);
    await jobs.mac.say(turn, "Your notes are sorted.");
    await jobs.isTold(NOTES);
    await jobs.kept(turn);
    // Down between the end of that reply, which was in the session before, and the mark for it.
    await jobs.restart(async () => {
      await upgrade();
      await sql(
        `update job set handed_turn = null, batch = '${batch}' where ended_turn is not null`,
      );
    });
    const before = await jobs.main();
    await jobs.wake();
    await jobs.isTold(NOTES);
    await jobs.nothingComes("they were told in that reply");

    const trip = await jobs.chat();
    const hotels = await jobs.run(HOTELS);
    await jobs.mac.say(hotels, "Four hotels.");
    const told = await jobs.mac.next("the main chat to be told");
    await jobs.kept(hotels);
    await jobs.run(NOTES);
    await jobs.restart(async () => {
      await upgrade();
      await sql(
        `update job set asked_in = '${trip.id}', asked_session = 's1', asked_turn = 'turn_1'
          where state = 'done'`,
      );
    });
    await jobs.wake();
    await jobs.jobIs(NOTES, { state: "failed", why: "updated" });
    const chat = await jobs.main();
    assert.equal(chat.id, before.id);
    assert.notEqual(chat.session, told.session);
    // In one message or in two, as the end of the one is found a moment after the other is told.
    let given = "";
    while (!/Sort my notes/.test(given) || !/Look for hotels/.test(given)) {
      const next = await jobs.mac.next("the main chat to be told of both");
      assert.equal(next.session, (await jobs.main()).session);
      given += resultsIn(next);
      await jobs.mac.say(next, "Told.");
    }
    assert.match(given, /<job title="Look for hotels" ended="done">\nFour hotels\./);
    assert.match(given, /<job title="Sort my notes" ended="could not finish: the hub was updated/);
    for (const title of [NOTES, HOTELS]) await jobs.isTold(title);
    await jobs.nothingComes("both were told");
    // Its chat takes nothing more, so the agent is told to begin a new one.
    const { id } = await jobs.jobOf(HOTELS);
    const tell = { action: "tell", id, words: "Only quiet ones." };
    const no = await jobs.call(await jobs.asks("Only quiet ones"), "jobs", tell);
    assert.match(JSON.stringify(no.output), /refused.+the hub was updated since.+Start a new job/);
    await jobs.jobIs(HOTELS, { state: "done" });
    await jobs.mac.say(no, "Then anew.");
  });
});
