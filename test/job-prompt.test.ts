// What the person's own app asks live (`mac_prompt`), in a real hub with jobs (ORY-433): in a job, in a
// scheduled task and in the main chat, and that no other app is asked.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { encodeMacPromptAnswer, type MacPrompt } from "#lib/mac-prompt-schema.ts";
import { HAND_OVER } from "#lib/session-view.ts";
import { MAC, until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";
import { HOTELS, type JobHub, jobHub, NOTES } from "./job-hub.ts";

type Item = {
  id: string;
  tool: string | null;
  macPrompt?: MacPrompt;
  job?: { id: string; title: string; askedIn: string };
};
type Step = { turn: string; at: number };
type Card = { call: string; item: Item };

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
  const isClosed = () => until("the card to close", async () => (await open()).length === 0);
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
  /** The line may bring it a moment after the hub has answered. */
  const isStopped = (step: Step) => until("their Mac to be told of the stop", () => stopsOf(step));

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
    await isStopped(work);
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
    await isStopped(work);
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

  /** How a card of each kind that is no plain question reads, and words that eve would take for its answer. */
  const CARDS: [prompt: MacPrompt, words: string][] = [
    [
      {
        ...{ kind: "elicitation", serverName: "Bank", message: "Which account?", mode: "form" },
        requestedSchema: { type: "object", properties: { account: { type: "string" } } },
      },
      "Use my other account, and book Friday",
    ],
    [
      {
        ...{ kind: "elicitation", serverName: "Bank", message: "Sign in", mode: "url" },
        url: "https://bank.example",
      },
      "Done",
    ],
    [
      {
        ...{ kind: "dialog", dialogKind: "go", title: "Go on?", message: "Go on?", payload: {} },
        options: [{ id: "go", label: "Go" }],
      },
      "Go",
    ],
  ];

  it("an answer that is too long to read is refused where it is given, and the card stays", async () => {
    const [[form] = []] = CARDS;
    assert.ok(form);
    const { session } = await jobs.main();
    const { call, item } = await asksLive(await jobs.asks("Look at my bank"), form);
    const [{ asked } = { asked: "" }] = await jobs.hub.db.superuser<{ asked: string }>(
      `select interaction_id as asked from inbox_item where id = '${item.id}'`,
    );
    const accept = (account: string) =>
      encodeMacPromptAnswer({
        ...{ __oryxa_prompt__: 1, kind: "elicitation", action: "accept" },
        content: { account },
      });
    const inChat = (text: string) =>
      fetch(`${jobs.hub.url}/eve/v1/session/${session}`, {
        method: "POST",
        headers: { ...jobs.hub.headers, "x-oryxa-mac": MAC },
        body: JSON.stringify({ answers: [{ interactionId: asked, text }] }),
      });
    const tooLong = accept("1".repeat(10_001));
    const no = await inChat(tooLong);
    assert.deepEqual([no.status, (await no.json()).code], [400, "invalid_answer"]);
    assert.equal(await answers(item.id, { text: tooLong }, true), "400 invalid_answer");
    assert.deepEqual(await open(), [item]);
    const yes = await inChat(accept("1".repeat(10_000)));
    assert.ok(yes.ok, await yes.text());
    const result = await resultOf(call);
    assert.partialDeepStrictEqual(result.output, { action: "accept" });
    await jobs.mac.say(result, "It is open.");
  });

  it("words in the message box are no answer to a form, an address or a dialog: they are read next", async () => {
    const { session } = await jobs.main();
    for (const [prompt, words] of CARDS) {
      const { call } = await asksLive(await jobs.asks("Look at my bank"), prompt);
      const sent = await jobs.hub.write(session, words);
      assert.equal(sent.status, 202, await sent.text());
      const next = await jobs.mac.next(words);
      assert.deepEqual([next.session, next.text], [session, words]);
      await isClosed();
      const answer = jobs.mac.downs.find((down) => down.type === "result" && down.call === call);
      if (answer?.type === "result") assert.match(JSON.stringify(answer.output), /cancel/);
      await jobs.mac.say(next, "One moment.");
      const drawn = await jobs.hub.drawn(session);
      assert.ok(
        drawn.some(([who, text]) => who === "user" && text === words),
        words,
      );
    }
  });

  it("a yes without the Mac app's key approves no plan: it is a message like any other", async () => {
    const { session } = await jobs.main();
    for (const words of ["yes", "Approve and apply edits", "1"]) {
      const { call } = await asksLive(await jobs.asks("Plan my week"), PLAN);
      const had = jobs.hub.asked.length;
      const sent = await jobs.hub.write(session, words, "cloud");
      assert.equal(sent.status, 202, await sent.text());
      // In our cloud, as they picked there, which hears their words and of no yes to the plan.
      const asked = await until("our cloud to be asked", () => jobs.hub.asked[had]);
      assert.doesNotMatch(asked, /Approved the plan/);
      await isClosed();
      const answer = jobs.mac.downs.find((down) => down.type === "result" && down.call === call);
      if (answer?.type === "result") assert.doesNotMatch(JSON.stringify(answer.output), /approved/);
      const { decided } = await jobs.hub.read<{ decided: { outcome: string }[] }>("inbox");
      assert.notEqual(decided[0]?.outcome, "answered");
      const drawn = await until("the reply to be over", async () => {
        const said = await jobs.hub.drawn(session);
        return said.at(-1)?.[1] === "Done." && said;
      });
      assert.ok(
        drawn.some(([who, text]) => who === "user" && text === words),
        words,
      );
    }
  });

  it("words sent before a card opens are no answer to it either", async () => {
    const { session } = await jobs.main();
    const [[form] = []] = CARDS;
    assert.ok(form);
    const early = async (prompt: MacPrompt, words: string, seat: "claude" | "cloud") => {
      const step = await jobs.asks("Look at my bank");
      assert.equal((await jobs.hub.write(session, words, seat)).status, 202);
      const call = `early-${seat}`;
      assert.equal(await jobs.mac.tell(step, [{ type: "prompt", call, text: TOWN, prompt }]), 200);
      return call;
    };
    const outcomeOf = (call: string) =>
      JSON.stringify(
        jobs.mac.downs.filter((down) => down.type === "result").find((down) => down.call === call),
      ) ?? "";
    const filled = await early(form, "Use my other account", "claude");
    const next = await jobs.mac.next("their words");
    assert.equal(next.text, "Use my other account");
    assert.doesNotMatch(outcomeOf(filled), /accept|decline/);
    await isClosed();
    await jobs.mac.say(next, "One moment.");

    const had = jobs.hub.asked.length;
    const planned = await early(PLAN, "yes", "cloud");
    const asked = await until("our cloud to be asked", () => jobs.hub.asked[had]);
    assert.doesNotMatch(asked, /Approved the plan/);
    assert.doesNotMatch(outcomeOf(planned), /approved/);
    await isClosed();
    await until("the reply to be over", async () => {
      return (await jobs.hub.drawn(session)).at(-1)?.[1] === "Done.";
    });
  });

  it("with the key, words still answer a question and a plan", async () => {
    const { session } = await jobs.main();
    const asked = await asksLive(await jobs.asks("Book a table"), QUESTION);
    assert.equal((await jobs.hub.write(session, "Surat")).status, 202);
    const town = await resultOf(asked.call);
    assert.match(JSON.stringify(town.output), /Surat/);
    const planned = await asksLive(town, PLAN);
    assert.equal((await jobs.hub.write(session, "yes")).status, 202);
    const yes = await resultOf(planned.call);
    assert.match(JSON.stringify(yes.output), /approved/);
    await jobs.mac.say(yes, "Booked in Surat.");
  });

  it("a next step for a job is no answer to what is asked in their talk there, asked before or after it", async () => {
    for (const [title, isFirst] of [
      ["Garden", true],
      ["Terrace", false],
    ] as const) {
      await jobs.mac.say(await begin(title), "Measured.");
      await jobs.told(title);
      const { id, session } = await jobs.jobIs(title, { state: "done" });
      assert.equal((await jobs.hub.write(session, "What is there now?")).status, 202);
      const talk = await jobs.mac.next("their talk with it");
      const card: Card | undefined = isFirst ? await asksLive(talk, QUESTION) : undefined;
      const input = { action: "tell", id, words: "The north side." };
      const told = await jobs.call(await jobs.asks(`North, for the ${title}`), "jobs", input);
      await jobs.mac.say(told, "Told it.");
      await jobs.jobIs(title, { state: "working" });
      const { call, item }: Card = card ?? (await asksLive(talk, QUESTION));
      if (!isFirst) {
        await jobs.looks("their talk comes first");
        assert.deepEqual(await open(), [item]);
        assert.equal(await answers(item.id, { optionId: "opt_1" }, true), "200 ok");
      }
      const goesOn = await resultOf(call);
      assert.match(JSON.stringify(goesOn.output), isFirst ? /cancelled/ : /Goa/);
      await jobs.mac.say(goesOn, "Grass.");
      const next = await jobs.mac.next("the next step");
      assert.match(JSON.stringify(next.history.at(-1)), /The north side\./);
      await jobs.mac.say(next, "Dug the north side.");
      assert.match(await jobs.told(title), /Dug the north side/);
    }
  });

  it("that a job has ended is no answer to what the main chat asks in that moment", async () => {
    const work = await begin("Shed");
    await jobs.endHeld(work, "Painted.");
    const { call } = await asksLive(await jobs.asks("Book a trip"), QUESTION);
    await jobs.letGo();
    const goesOn = await resultOf(call);
    assert.match(JSON.stringify(goesOn.output), /cancelled/);
    await jobs.mac.say(goesOn, "I will ask again.");
    assert.match(await jobs.told("Shed"), /Painted\./);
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
    await isClosed();
    if (next !== turn) await jobs.mac.say(next as Step, "Your notes are sorted.");
    await until("it to be told or over", async () => (await jobs.jobOf(NOTES)).batch === null);
  });

  it("a scheduled task that asks all the same ends, and the main chat says so", async () => {
    const task = await jobs.run(HOTELS);
    assert.equal(task.alone, true);
    const prompt = { type: "prompt", call: "p-alone", text: TOWN, prompt: QUESTION } as const;
    assert.equal(await jobs.mac.tell(task, [prompt]), 200);
    await jobs.jobIs(HOTELS, { state: "failed", why: "error" });
    await isStopped(task);
    await isClosed();
    await jobs.told(HOTELS);

    // Once they write there, somebody is.
    const { session } = await jobs.jobOf(HOTELS);
    assert.equal((await jobs.hub.write(session, "In a town by the sea")).status, 202);
    const theirs = await jobs.mac.next("their message there");
    const { call, item } = await asksLive(theirs, QUESTION);
    assert.equal(await answers(item.id, { optionId: "opt_0" }, true), "200 ok");
    await jobs.mac.say(await resultOf(call), "Two hotels in Pune.");
  });

  it("a message for OpenCode, which is not offered yet, is refused, and nobody else answers it", async () => {
    const { session } = await jobs.main();
    const { session: job } = await jobs.jobOf(HOTELS);
    const had = jobs.hub.asked.length;
    // To a new chat, to one that there is, and to the chat of a task that Claude did.
    for (const to of [null, session, job]) {
      const no = await jobs.hub.write(to, "Sort my photos", "app", { "x-oryxa-seat": "opencode" });
      assert.equal(no.status, 409);
      assert.match(
        (await no.json()).error,
        /^That AI app can't answer here\. Pick Claude or Codex/,
      );
    }
    // The Mac was asked nothing, and neither was the cloud's model.
    assert.equal((await jobs.hub.write(session, "And my notes?")).status, 202);
    const next = await jobs.mac.next("the message after it");
    assert.deepEqual([next.app, next.text], ["claude", "And my notes?"]);
    await jobs.mac.say(next, "One moment.");
    assert.equal(jobs.hub.asked.length, had);
  });
});
