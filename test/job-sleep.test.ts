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
    for (const window of ["cloud", "codex"] as const) {
      const refused = await jobs.hub.write(session, "Pune", window);
      assert.equal(refused.status, 409, window);
      assert.partialDeepStrictEqual(await refused.json(), { code: "mac_not_connected" });
    }
    await jobs.jobIs(HOTELS, { state: "asking" });
    await jobs.wake();
    // The task was set for their Claude, whatever this window has.
    assert.equal((await jobs.hub.write(session, "Pune", "cloud")).status, 202);
    const answer = await jobs.mac.next("their answer");
    assert.deepEqual([answer.app, answer.text], ["claude", "Pune"]);
    assert.equal((await jobs.hub.write(session, "By the sea", "codex")).status, 202);
    const more = await jobs.mac.next("what they add");
    assert.deepEqual([more.app, more.text.includes("By the sea")], ["claude", true]);
    await jobs.mac.say(more, "One hotel.");
    await jobs.told(HOTELS);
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

  it("and is told again when they went on without that rest, or it never comes", async () => {
    for (const how of ["went on", "opened anew"]) {
      await jobs.mac.say(await jobs.run(NOTES), `Sorted 8 notes (${how}).`);
      await jobs.mac.tell(await jobs.mac.next("the main chat to be told"), [...half]);
      await jobs.sleep();
      await jobs.tellingPaused(NOTES);
      if (how === "went on") {
        await jobs.wake();
        await jobs.mac.next("the step again");
        const { session } = await jobs.main();
        assert.equal((await jobs.hub.write(session, "What is new?")).status, 202);
        const theirs = await jobs.mac.next("their message");
        await jobs.mac.say(theirs, "Let me see.");
      } else await jobs.wake("anew");
      const turn = await jobs.mac.next("the main chat to be told again");
      assert.ok(resultsIn(turn).includes(how));
      await jobs.mac.say(turn, "Your notes are sorted.");
      await jobs.isTold(NOTES);
    }
    await jobs.nothingComes("it was told");
  });
});
