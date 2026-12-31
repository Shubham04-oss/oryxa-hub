// What the person's own app asks live (`mac_prompt`), in a real hub with jobs (ORY-433): in a job, in a
// scheduled task and in the main chat, and what the third app, OpenCode, may not have yet.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { MacPrompt } from "#lib/mac-prompt-schema.ts";
import { HAND_OVER } from "#lib/session-view.ts";
import { MAC, type Turn, until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";
import { HOTELS, type JobHub, jobHub, NOTES } from "./job-hub.ts";

type Item = {
  id: string;
  tool: string | null;
  macPrompt?: MacPrompt;
  job?: { id: string; title: string; askedIn: string };
};
type Step = { turn: string; at: number };

const TOWN = "Which town?";
const QUESTION: MacPrompt = {
  kind: "question",
  questions: [
    {
      question: TOWN,
      options: [
        { label: "Pune", description: "Inland" },
        { label: "Goa", description: "By the sea" },
      ],
      many: false,
    },
  ],
};
const PLAN: MacPrompt = { kind: "plan", plan: "1. Look\n2. Book" };

describe("what their own app asks live, with jobs", needsDatabase, () => {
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

  /** Has the main chat begin one, and end its reply. Gives the turn that began. */
  async function begin(title: string) {
    const input = { action: "start", title, brief: `Do ${title}.` };
    const step = await jobs.call(await jobs.asks(`Please do ${title}`), "jobs", input);
    const work = await jobs.mac.next(title);
    await jobs.mac.say(step, "On it.");
    return work;
  }
  const open = async () => (await jobs.hub.read<{ open: Item[] }>("inbox")).open;
  let calls = 0;
  /** Its agent asks, and waits there for the answer. Gives the one item that waits for the person. */
  async function asksLive(step: Step, prompt: MacPrompt) {
    const call = `p${++calls}`;
    assert.equal(await jobs.mac.tell(step, [{ type: "prompt", call, text: TOWN, prompt }]), 200);
    const [item] = await until("its card", async () => {
      const items = await open();
      return items.length === 1 && items;
    });
    return { call, item: item ?? assert.fail() };
  }
  const answers = async (id: string, given: object, isFromMac: boolean) => {
    const headers = { ...jobs.hub.headers, ...(isFromMac && { "x-oryxa-mac": MAC }) };
    const sent = await fetch(`${jobs.hub.url}/eve/v1/hub/inbox/${id}`, {
      ...{ method: "POST", headers, body: JSON.stringify(given) },
    });
    const { code, status } = (await sent.json()) as { code?: string; status?: string };
    return `${sent.status} ${code ?? status}`;
  };
  const resultOf = (call: string) =>
    until("the answer on their Mac", () =>
      jobs.mac.downs.find((down) => down.type === "result" && down.call === call),
    ) as Promise<Step & { output: unknown }>;
  const stopsOf = ({ turn }: Step) =>
    jobs.mac.downs.some((down) => down.type === "stop" && down.turn === turn);

  it("a job that asks waits as asking, and goes on with the answer from their Mac's app alone", async () => {
    const work = await begin("Dinner");
    const { call, item } = await asksLive(work, QUESTION);
    const { id, session } = await jobs.jobIs("Dinner", { state: "asking" });
    const main = await jobs.main();
    assert.partialDeepStrictEqual(item, {
      ...{ tool: "mac_prompt", macPrompt: QUESTION },
      job: { id, title: "Dinner", askedIn: main.id },
    });
    // For longer than the hub takes to give up one that nobody works at.
    await jobs.looks("it waits for them");
    await jobs.looks("it still does");
    await jobs.jobIs("Dinner", { state: "asking" });

    // It goes to their own app, as an answer to what that asked in words does.
    assert.equal(await answers(item.id, { optionId: "opt_1" }, false), "409 mac_not_connected");
    const inChat = (headers: Record<string, string>) =>
      fetch(`${jobs.hub.url}/eve/v1/session/${session}`, {
        method: "POST",
        headers: { ...jobs.hub.headers, ...headers },
        body: JSON.stringify({ answers: [{ interactionId: asked, optionId: "opt_1" }] }),
      });
    const [{ asked } = { asked: "" }] = await jobs.hub.db.superuser<{ asked: string }>(
      `select interaction_id as asked from inbox_item where id = '${item.id}'`,
    );
    const no = await inChat({});
    assert.equal(no.status, 409);
    assert.partialDeepStrictEqual(await no.json(), { code: "mac_not_connected" });
    assert.deepEqual(await open(), [item]);
    await jobs.jobIs("Dinner", { state: "asking" });

    assert.equal(await answers(item.id, { optionId: "opt_1" }, true), "200 ok");
    const result = await resultOf(call);
    assert.match(JSON.stringify(result.output), /Goa/);
    await jobs.jobIs("Dinner", { state: "working" });
    assert.deepEqual(await open(), []);

    // And a plan, answered in the job's own chat.
    const plan = await asksLive(result, PLAN);
    await jobs.jobIs("Dinner", { state: "asking" });
    const [{ asked: planned } = { asked: "" }] = await jobs.hub.db.superuser<{ asked: string }>(
      `select interaction_id as asked from inbox_item where id = '${plan.item.id}'`,
    );
    const yes = await fetch(`${jobs.hub.url}/eve/v1/session/${session}`, {
      method: "POST",
      headers: { ...jobs.hub.headers, "x-oryxa-mac": MAC },
      body: JSON.stringify({ answers: [{ interactionId: planned, optionId: "approve_ask" }] }),
    });
    assert.ok(yes.ok, await yes.text());
    const approved = await resultOf(plan.call);
    assert.match(JSON.stringify(approved.output), /approved/);
    await jobs.mac.say(approved, "A table in Goa.");
    assert.match(await jobs.told("Dinner"), /ended="done">\nA table in Goa\.\n/);
  });

  it("stop ends one that asks: its card closes, and their Mac is told", async () => {
    const work = await begin("Letter");
    const { item } = await asksLive(work, PLAN);
    const { id } = await jobs.jobIs("Letter", { state: "asking" });
    const stopped = await jobs.hub.post("jobs/stop", { id });
    assert.deepEqual(await stopped.json(), { ok: true, stopped: [id] });
    assert.ok(stopsOf(work));
    assert.deepEqual(await open(), []);
    assert.equal(await answers(item.id, { optionId: "approve_ask" }, true), "200 already");
    await jobs.nothingComes("it is over");
    await jobs.jobIs("Letter", { state: "stopped", why: null });
  });

  it("a correction closes what it asks, and it goes on with that", async () => {
    const work = await begin("Calendar");
    await asksLive(work, QUESTION);
    const { id } = await jobs.jobIs("Calendar", { state: "asking" });
    const input = { action: "tell", id, words: "Delhi, not the coast." };
    const told = await jobs.call(await jobs.asks("In Delhi"), "jobs", input);
    await jobs.mac.say(told, "Told it.");
    const again = await jobs.mac.next("the correction");
    assert.ok(stopsOf(work));
    assert.deepEqual(await open(), []);
    await jobs.mac.say(again, "Planned in Delhi.");
    assert.match(await jobs.told("Calendar"), /Planned in Delhi/);
  });

  it("the main chat's own stays open while a job ends, and is told of that after the answer", async () => {
    const work = await begin("Names");
    const { call, item } = await asksLive(await jobs.asks("Book a trip"), QUESTION);
    await jobs.mac.say(work, "Twelve names.");
    await jobs.jobIs("Names", { state: "done" });
    await jobs.looks("their own reply waits for them");
    assert.deepEqual(await open(), [item]);
    await jobs.isUntold("Names");
    assert.equal(await answers(item.id, { text: "Surat" }, false), "409 mac_not_connected");
    assert.equal(await answers(item.id, { text: "Surat" }, true), "200 ok");
    const result = await resultOf(call);
    assert.match(JSON.stringify(result.output), /Surat/);
    await jobs.mac.say(result, "Booked in Surat.");
    await jobs.told("Names");
  });

  it("a reply that tells of a job asks nothing: it goes on without", async () => {
    await jobs.mac.say(await jobs.run(NOTES), "Sorted 3 notes.");
    const turn = await jobs.mac.next("the main chat to be told");
    assert.deepEqual([turn.text, turn.alone], [HAND_OVER, true]);
    const call = "p-told";
    const prompt = { type: "prompt", call, text: TOWN, prompt: QUESTION } as const;
    assert.equal(await jobs.mac.tell(turn, [prompt]), 200);
    const next = await until("it to go on or end", () => {
      const seen = jobs.mac.downs.find((down) => down.type === "result" && down.call === call);
      return seen ?? (stopsOf(turn) && turn);
    });
    assert.deepEqual(await open(), []);
    if (next !== turn) await jobs.mac.say(next as Step, "Your notes are sorted.");
    await until("it to be told or over", async () => (await jobs.jobOf(NOTES)).batch === null);
  });

  it("a scheduled task that asks all the same ends, and the main chat says so", async () => {
    const task = await jobs.run(HOTELS);
    assert.equal(task.alone, true);
    const prompt = { type: "prompt", call: "p-alone", text: TOWN, prompt: QUESTION } as const;
    assert.equal(await jobs.mac.tell(task, [prompt]), 200);
    await jobs.jobIs(HOTELS, { state: "failed", why: "error" });
    assert.ok(stopsOf(task));
    assert.deepEqual(await open(), []);
    await jobs.told(HOTELS);

    // Once they write there, somebody is.
    const { session } = await jobs.jobOf(HOTELS);
    assert.equal((await jobs.hub.write(session, "In a town by the sea")).status, 202);
    const theirs = await jobs.mac.next("their message there");
    const { call, item } = await asksLive(theirs, QUESTION);
    assert.equal(await answers(item.id, { optionId: "opt_0" }, true), "200 ok");
    await jobs.mac.say(await resultOf(call), "Two hotels in Pune.");
  });

  it("OpenCode begins no job and sets no task, and says so, and is told of those that there are", async () => {
    const { session } = await jobs.main();
    const asksOpenCode = async (words: string): Promise<Turn> => {
      assert.equal((await jobs.hub.write(session, words, "opencode")).status, 202);
      const turn = await jobs.mac.next(words);
      assert.equal(turn.app, "opencode");
      return turn;
    };
    const asked = await asksOpenCode("Sort my photos");
    const start = { action: "start", title: "Photos", brief: "Sort them." };
    const no = await jobs.call(asked, "jobs", start);
    assert.match(String(no.output), /OpenCode has no jobs yet/);
    assert.deepEqual(await jobs.titled("Photos"), []);
    const input = { action: "set", kind: "task", text: "Sort my photos", cron: "0 11 * * *" };
    const had = jobs.hub.clocks.length;
    const refused = await jobs.call(no, "eve__tool", { name: "schedules", input });
    assert.match(JSON.stringify(refused.output), /OpenCode does no tasks yet/);
    assert.equal(jobs.hub.clocks.length, had);
    // A reminder only says its words.
    const words = { action: "set", kind: "reminder", text: "Photos", cron: "0 11 * * *" };
    const set = await jobs.call(refused, "eve__tool", { name: "schedules", input: words });
    assert.equal(set.isError, false);
    await jobs.mac.say(set, "Sorted them here.");

    // What could not be told on the job's own plan comes on whichever answers them next, this one too.
    await jobs.mac.say(await jobs.run(NOTES), "Sorted 5 notes.");
    const first = await jobs.mac.next("the main chat to be told");
    assert.equal(first.app, "claude");
    assert.equal(await jobs.mac.tell(first, [{ type: "end", end: "signed_out" }]), 200);
    await until("it to be given up", async () => (await jobs.jobOf(NOTES)).batch === null);
    await jobs.mac.say(await asksOpenCode("And my notes?"), "One moment.");
    const turn = await jobs.mac.next("the main chat to be told");
    assert.deepEqual([turn.text, turn.app], [HAND_OVER, "opencode"]);
    await jobs.mac.say(turn, "Your notes are sorted.");
    await jobs.isTold(NOTES);
  });
});
