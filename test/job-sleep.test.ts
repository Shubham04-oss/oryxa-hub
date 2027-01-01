// A job, or the reply that tells of one, whose Mac falls asleep in the middle (ORY-432), and what a job
// asks. As test/job.test.ts, with which it could be one file: apart, they run side by side.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { GO_ON } from "#lib/session-view.ts";
import { until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";
import { HOTELS, type JobHub, jobHub, NOTES, resultsIn } from "./job-hub.ts";

const half = [{ type: "text", text: "Half of them" }] as const;
const rest = (text: string) =>
  [
    { type: "text", text },
    { type: "end", end: "done" },
  ] as const;

describe("a job and a Mac that sleeps", needsDatabase, () => {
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
  const open = async () =>
    (await jobs.hub.read<{ open: { id: string; job?: object; ask?: object }[] }>("inbox")).open;

  it("one that slept goes on with the hub's tools once its rest has come, and only that is told", async () => {
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [...half]);
    await jobs.sleep();
    const { session, id } = await jobs.jobIs(NOTES, { state: "paused", why: null });
    await jobs.wake();
    const again = await jobs.mac.next("the step again");
    assert.equal(again.turn, task.turn);
    await jobs.nothingComes("the rest is not there yet");
    assert.equal(await jobs.mac.tell(again, [...rest(" are sorted.")], 2), 200);

    const on = await jobs.mac.next("it to go on");
    assert.equal(on.session, session);
    assert.equal(on.text, GO_ON);
    assert.ok(on.tools.length > 0);
    await jobs.jobIs(NOTES, { state: "working" });
    // Its own words from before are there, and none of that is told as what came of it.
    assert.match(JSON.stringify(on.history), /Half of them/);
    // No clock began this turn, so it may ask, and the Inbox says for which job.
    const call = {
      type: "call",
      call: "c1",
      tool: "change_profile",
      input: { name: "Ada" },
    } as const;
    assert.equal(await jobs.mac.tell(on, [call]), 200);
    await jobs.jobIs(NOTES, { state: "asking" });
    const [card] = await until("the card", async () => {
      const cards = await open();
      return cards.length === 1 && cards;
    });
    const chat = await jobs.main();
    assert.deepEqual(card?.job, { id, title: NOTES, askedIn: chat.id });
    const frame = await jobs.hub.read<{ waiting: object[] }>("frame");
    assert.partialDeepStrictEqual(frame.waiting, [{ conversationId: id, askedIn: chat.id }]);
    await jobs.nothingComes("it waits for their yes");
    assert.equal((await jobs.hub.post(`inbox/${card?.id}`, { optionId: "approve" })).status, 200);
    await jobs.jobIs(NOTES, { state: "working" });
    const answer = await until("its answer", () =>
      jobs.mac.downs.filter((down) => down.type === "result").at(-1),
    );
    await jobs.mac.say(answer, "All 12 are sorted.");
    assert.match(await jobs.told(NOTES), /ended="done">\nAll 12 are sorted\.\n/);
    await jobs.nothingComes("it was told");
  });

  it("a question at its end is asked, and their next message there answers it", async () => {
    await jobs.ask(await jobs.run(HOTELS), "Which town?");
    const { session, id } = await jobs.jobIs(HOTELS, { state: "asking" });
    const [item] = await until("the question", async () => {
      const items = await open();
      return items.length === 1 && items;
    });
    const chat = await jobs.main();
    assert.deepEqual(item?.job, { id, title: HOTELS, askedIn: chat.id });
    // Nor does the check take it for one where nothing goes on.
    await jobs.nothingComes("it waits for them");
    await jobs.hub.db.superuser("update job set heard_at = now() - interval '1 hour'");
    await jobs.hub.read(`conversations/${chat.id}/jobs`);
    await jobs.nothingComes("it still waits for them");
    await jobs.jobIs(HOTELS, { state: "asking" });

    assert.equal((await jobs.hub.write(session, "Pune")).status, 202);
    const answer = await jobs.mac.next("their answer");
    assert.equal(answer.text, "Pune");
    await jobs.jobIs(HOTELS, { state: "working" });
    const working = async () =>
      (await jobs.hub.read<{ working: { conversationId: string }[] }>("frame")).working;
    assert.partialDeepStrictEqual(await working(), [{ conversationId: id, askedIn: chat.id }]);
    await jobs.mac.say(answer, "Two hotels in Pune.");
    assert.match(await jobs.told(HOTELS), /ended="done">\nTwo hotels in Pune\.\n/);

    // What they write there once it is over is answered there, and is no news for the main chat.
    const over = await jobs.jobOf(HOTELS);
    assert.equal((await jobs.hub.write(session, "Thanks")).status, 202);
    await jobs.mac.say(await jobs.mac.next("their thanks"), "You are welcome.");
    await jobs.nothingComes("that was no turn of the job's");
    assert.deepEqual(await jobs.jobOf(HOTELS), over);
  });

  it("their own plan goes on with it from any window, and never our cloud's model", async () => {
    await jobs.ask(await jobs.run(HOTELS), "Which town?");
    const { session } = await jobs.jobIs(HOTELS, { state: "asking" });
    jobs.hub.asked.length = 0;
    await jobs.sleep();
    const isRefused = async (window: "app" | "cloud" | "codex") => {
      const refused = await jobs.hub.write(session, "Pune", window);
      assert.equal(refused.status, 409, window);
      assert.partialDeepStrictEqual(await refused.json(), { code: "mac_not_connected" });
    };
    for (const window of ["app", "cloud", "codex"] as const) await isRefused(window);
    await jobs.jobIs(HOTELS, { state: "asking" });
    await jobs.wake();
    // Nor from elsewhere while it is there: only that Mac's own app puts it to work.
    await isRefused("cloud");
    await jobs.nothingComes("what was refused");
    // The task was set for their Claude on the Mac, whatever this window has.
    const page = "https://pune.example/hotels";
    assert.equal((await jobs.hub.write(session, page, "app")).status, 202);
    const answer = await jobs.mac.next("their answer");
    assert.deepEqual([answer.app, answer.work, answer.text], ["claude", undefined, page]);
    // It shows pages where it is answered, as any other chat does.
    const shown = await jobs.opens(answer, page);
    assert.ok(String(shown.output).startsWith(`The page at ${page}`), String(shown.output));
    const again = await jobs.opens(shown, page, false);
    assert.ok(String(again.output).startsWith(`The page at ${page}`), String(again.output));
    // That was the Mac's own Browser, and not the screen of their cloud computer.
    const { working } = await jobs.hub.read<{ working: object[] }>("frame");
    assert.deepEqual([working.length, "computer" in (working[0] ?? {})], [1, false]);
    assert.equal((await jobs.hub.write(session, "By the sea", "codex")).status, 202);
    const more = await jobs.mac.next("what they add");
    assert.deepEqual(
      [more.app, more.work, more.text.includes("By the sea")],
      ["claude", undefined, true],
    );
    await jobs.mac.say(more, "One hotel.");
    await jobs.told(HOTELS);
    // Also once it is over.
    assert.equal((await jobs.hub.write(session, "Thanks", "app")).status, 202);
    const thanks = await jobs.mac.next("their thanks");
    assert.deepEqual([thanks.app, thanks.text], ["claude", "Thanks"]);
    await jobs.mac.say(thanks, "You are welcome.");
    await isRefused("cloud");
    await jobs.sleep();
    assert.equal((await jobs.hub.write(session, "And in May?", "app")).status, 409);
    await jobs.wake();
    assert.deepEqual(jobs.hub.asked, []);
  });

  it("they can go on in place of one that paused", async () => {
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [...half]);
    await jobs.sleep();
    const { session } = await jobs.jobIs(NOTES, { state: "paused" });
    await jobs.wake();
    await jobs.mac.next("the step again");
    assert.equal((await jobs.hub.write(session, "Only the new ones")).status, 202);
    await jobs.mac.say(await jobs.mac.next("their message"), "Three new ones.");
    assert.match(await jobs.told(NOTES), /\nThree new ones\.\n/);
  });

  it("one that was stopped while it paused stays so, whatever its Mac still says", async () => {
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [...half]);
    await jobs.sleep();
    const { id } = await jobs.jobIs(NOTES, { state: "paused" });
    const stopped = await jobs.hub.post("jobs/stop", { id });
    assert.deepEqual(await stopped.json(), { ok: true, stopped: [id] });
    await jobs.wake();
    assert.equal(await jobs.mac.tell(task, [...rest(" are sorted.")], 2), 200);
    await jobs.nothingComes("it was stopped");
    await jobs.jobIs(NOTES, { state: "stopped", why: null });
  });

  it("one that is in line begins once a Mac is there", async () => {
    const asked = await jobs.asks("Look for trains, then sleep");
    await jobs.mac.leave();
    // The reply pauses, so nothing more is asked of it. Its job was put in line without a Mac.
    const main = await jobs.main();
    await jobs.hub.db.superuser(
      `with own as (select org_id, person_id from conversation where id = '${main.id}'),
            chat as (insert into conversation (org_id, person_id, id, title, kind)
                     select org_id, person_id, gen_random_uuid(), 'Trains', 'job' from own
                     returning org_id, person_id, id)
       insert into job (org_id, person_id, conversation_id, asked_in, state, seat, work, brief)
       select org_id, person_id, id, '${main.id}', 'in_line', 'claude', 'mac',
              '{"brief":"Find a train.","said":"Look for trains","cut":false}' from chat`,
    );
    await jobs.wake();
    const again = await jobs.mac.next("the paused step again");
    assert.equal(again.turn, asked.turn);
    const work = await jobs.mac.next("the job");
    assert.equal(work.session, (await jobs.jobIs("Trains", { state: "working" })).session);
    assert.deepEqual(
      work.history.map(({ who, text }) => [who, text]),
      [
        ["person", "Look for trains"],
        ["agent", "From the main agent:\n\nFind a train."],
      ],
    );
    await jobs.mac.say(again, "On it.");
    await jobs.mac.say(work, "At nine.");
    await jobs.told("Trains");
  });

  it("one that goes on after a sleep is over once they stop it: what they write next is theirs", async () => {
    const task = await jobs.run(HOTELS);
    await jobs.mac.tell(task, [...half]);
    await jobs.sleep();
    const { session } = await jobs.jobIs(HOTELS, { state: "paused" });
    await jobs.wake();
    await jobs.mac.tell(await jobs.mac.next("the step again"), [...rest(" of it.")], 2);
    assert.equal((await jobs.mac.next("it to go on")).text, GO_ON);
    await jobs.cancel(session);
    await jobs.jobIs(HOTELS, { state: "stopped" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal((await jobs.hub.write(session, "Why did that take so long?")).status, 202);
    const theirs = await jobs.mac.next("their message");
    assert.equal(theirs.text, "Why did that take so long?");
    assert.ok(!JSON.stringify(theirs).includes(JSON.stringify(GO_ON).slice(1, -1)));
    await jobs.mac.say(theirs, "The Mac slept.");
    await jobs.nothingComes("it was stopped");
    await jobs.jobIs(HOTELS, { state: "stopped" });
  });

  it("while the agent is off a job does not go on, and it does once that is on", async () => {
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [...half]);
    await jobs.sleep();
    await jobs.jobIs(NOTES, { state: "paused" });
    await jobs.wake();
    const again = await jobs.mac.next("the step again");
    await jobs.hub.db.superuser("update agent set paused_at = now()");
    assert.equal(await jobs.mac.tell(again, [...rest(" are sorted.")], 2), 200);
    await jobs.looks("their agent is off");
    await jobs.jobIs(NOTES, { state: "in_line" });
    await jobs.hub.db.superuser("update agent set paused_at = null");
    const { id } = await jobs.main();
    const on = await until("it to go on", async () => {
      await jobs.hub.read(`conversations/${id}/jobs`);
      return jobs.mac.turns().find(({ text }) => text === GO_ON);
    });
    jobs.mac.takeAll();
    await jobs.mac.say(on, "All of them are sorted.");
    await jobs.told(NOTES);
  });

  it("one whose Mac app was opened anew has broken off, and that is told", async () => {
    const task = await jobs.run(NOTES);
    await jobs.mac.tell(task, [...half]);
    await jobs.sleep();
    await jobs.jobIs(NOTES, { state: "paused" });
    await jobs.wake("anew");
    await jobs.jobIs(NOTES, { state: "failed", why: "mac_closed" });
    assert.match(
      await jobs.told(NOTES),
      /ended="could not finish: the Mac app was closed">\nHalf of them\n\nYour Mac app was restarted, /,
    );
  });

  it("while no Mac is there nothing is told, and all of it once one is", async () => {
    const [notes, hotels] = [await jobs.run(NOTES), await jobs.run(HOTELS)];
    // Both ends in one breath, and the Mac is gone before the hub tells of them.
    await Promise.all([
      jobs.mac.say(notes, "Nothing new."),
      jobs.mac.say(hotels, "Nothing found."),
    ]);
    await jobs.sleep();
    await jobs.jobIs(HOTELS, { state: "done" });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await jobs.isUntold(NOTES);
    await jobs.isUntold(HOTELS);
    await jobs.wake();
    await jobs.told(NOTES, HOTELS);
  });

  it("as the Mac comes on the line, a reminder is told before what came of a job", async () => {
    await jobs.mac.say(await jobs.run(NOTES), "Nothing new.");
    await jobs.sleep();
    await jobs.jobIs(NOTES, { state: "done" });
    // Telling them takes the mark of the reminder off that chat.
    await jobs.hub.db.superuser(
      "update conversation set ended_reminder = true, ended_turn = 'r1', ended_at = now(), seen_at = null where main",
    );
    // By then neither the end of the job has them told, nor the check after the line before.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    await jobs.wake("same", true);
    await until("the reminder", () => jobs.mac.downs.some(({ type }) => type === "reminder"));
    await jobs.told(NOTES);
  });

  it("a hand-over that paused counts once its rest has come", async () => {
    await jobs.mac.say(await jobs.run(NOTES), "Sorted 7 notes.");
    const turn = await jobs.mac.next("the main chat to be told");
    await jobs.mac.tell(turn, [...half]);
    await jobs.sleep();
    const paused = await jobs.tellingPaused(NOTES);
    await jobs.wake();
    const again = await jobs.mac.next("the step again");
    assert.equal(again.turn, turn.turn);
    await jobs.nothingComes("the rest is still to come");
    assert.equal((await jobs.jobOf(NOTES)).batch, paused.batch);
    assert.equal(await jobs.mac.tell(again, [...rest(" are sorted.")], 2), 200);
    await jobs.isTold(NOTES);
    await jobs.nothingComes("it was told");
  });

  it("a task that comes again while its last result is still being told loses neither", async () => {
    const first = await jobs.run(NOTES);
    await jobs.mac.say(first, "The bank wrote.");
    await jobs.mac.tell(await jobs.mac.next("the main chat to be told"), [...half]);
    await jobs.sleep();
    await jobs.tellingPaused(NOTES);
    await jobs.wake();
    await jobs.mac.next("the step again");
    const second = await jobs.run(NOTES);
    assert.notEqual(second.session, first.session);
    await jobs.mac.say(second, "Nothing new.");
    await jobs.jobIs(NOTES, { session: second.session, state: "done" });
    // The rest of what told them of the first never comes.
    await jobs.sleep();
    await jobs.wake("anew");
    const given = await jobs.toldInParts(NOTES, NOTES);
    assert.match(given, /The bank wrote\./);
    assert.match(given, /Nothing new\./);
    // For the next test the app is the one it was.
    await jobs.sleep();
    await jobs.wake();
  });

  it("and is told again when they went on without that rest, or it never comes", async () => {
    for (const how of ["went on", "went on, and that paused too", "opened anew"]) {
      await jobs.mac.say(await jobs.run(NOTES), `Sorted 8 notes (${how}).`);
      await jobs.mac.tell(await jobs.mac.next("the main chat to be told"), [...half]);
      await jobs.sleep();
      await jobs.tellingPaused(NOTES);
      if (how !== "opened anew") {
        await jobs.wake();
        await jobs.mac.next("the step again");
        const { session } = await jobs.main();
        assert.equal((await jobs.hub.write(session, "What is new?")).status, 202);
        const theirs = await jobs.mac.next("their message");
        if (how === "went on") await jobs.mac.say(theirs, "Let me see.");
        else {
          await jobs.mac.tell(theirs, [{ type: "text", text: "Let me" }]);
          await jobs.sleep();
          await new Promise((resolve) => setTimeout(resolve, 3_000));
          await jobs.wake();
          const later = await jobs.mac.next("that step again");
          // The rest of their reply is not that of the one that told them.
          assert.equal(await jobs.mac.tell(later, [...rest(" see.")], 2), 200);
        }
      } else await jobs.wake("anew");
      const turn = await jobs.mac.next("the main chat to be told again");
      assert.ok(resultsIn(turn).includes(how));
      await jobs.mac.say(turn, "Your notes are sorted.");
      await jobs.isTold(NOTES);
    }
    await jobs.nothingComes("it was told");
  });
});
