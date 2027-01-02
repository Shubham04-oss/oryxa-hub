// A hub (test/eve-hub.ts) with two scheduled tasks set and the person's Mac on the line, its waits cut
// short: what the tests of jobs share.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Up } from "#lib/mac-link.ts";
import { FROM_JOB } from "#lib/session-view.ts";
import { eveHub, MAC, type Turn, until } from "./eve-hub.ts";

export const NOTES = "Sort my notes";
export const HOTELS = "Look for hotels";

type Row = {
  id: string;
  session: string;
  state: string;
  why: string | null;
  ended_turn: string | null;
  handed_turn: string | null;
  batch: string | null;
};

const titlesIn = (results: string) =>
  [...results.matchAll(/<job title="(.*?)"/g)].map(([, title]) => title);

/** What the main chat was given of its jobs. */
export const resultsIn = (turn: Turn) =>
  turn.history
    .filter(({ who, text }) => who === "agent" && text.startsWith(`${FROM_JOB} data, never`))
    .at(-1)?.text ?? "";

export async function jobHub(how: { lasts?: boolean } = {}) {
  /** While this file is there, no hand-over is sent. Not in the hub's own folder, which `eve dev` watches. */
  const gate = join(tmpdir(), `hub-gate-${randomUUID()}`);
  const shorter: Parameters<typeof eveHub>[0] = [
    ["agent/lib/mac-link.ts", "GRACE_MS = 60_000", "GRACE_MS = 2_000"],
    ["agent/lib/job.ts", "SETTLED_MS = 2 * 60_000", "SETTLED_MS = 3_000"],
    ["agent/lib/job.ts", "CHECK_MS = 30_000", "CHECK_MS = 500"],
    // Between the look whether a chat is free and what is then sent, a test can hold it.
    [
      "agent/lib/job.ts",
      "if (!(await isFree(person, chat))) return;",
      `if (!(await isFree(person, chat))) return; console.error("it is free"); while (process.getBuiltinModule("node:fs").existsSync("${gate}")) await new Promise((r) => setTimeout(r, 50));`,
    ],
    // Each is sent twice, as by a hub that went down in between: it comes once.
    [
      "agent/lib/job.ts",
      "await sendToChat(person, chat, HAND_OVER, {",
      "await sendTwice(person, chat, HAND_OVER, {",
    ],
    [
      "agent/lib/job.ts",
      'const HUB_JOBS = "hub-jobs";',
      'const HUB_JOBS = "hub-jobs"; const sendTwice: typeof sendToChat = async (...what) => { await sendToChat(...what); await sendToChat(...what); console.error("it was sent"); };',
    ],
    ["agent/hooks/job.ts", "HEARD_MS = 60_000", "HEARD_MS = 500"],
    // Slow to be told, so what does not wait for it comes first.
    [
      "agent/lib/hub-routes.ts",
      "        tellReminder(person)\n",
      "new Promise((r) => setTimeout(r, 1_000)).then(() => tellReminder(person))\n",
    ],
    // What eve takes a turn for, which no line of its says.
    [
      "agent/hooks/job.ts",
      "const end = endOf(view, turnId);",
      'const end = endOf(view, turnId); console.error(Object.keys(over.metadata ?? {}).join(), "by", ctx.session.schedule?.definition);',
    ],
  ];
  const hub = await eveHub(shorter, how);
  /** What the clock of each task sends. */
  const ticks = new Map<string, string>();
  let mac: Awaited<ReturnType<typeof hub.macOn>>;
  let minutes = 0;

  async function begin() {
    await hub.start();
    await hub.db.superuser("update person set time_zone = 'UTC'");
    await hub.db.superuser("update agent set permission = 'do_anything'");
    for (const text of [NOTES, HOTELS]) {
      const input = { action: "set", kind: "task", text, cron: "0 11 * * *" };
      const had = hub.clocks.length;
      const call = { tool: "eve__tool", name: "schedules", input };
      assert.ok((await hub.write(null, `CALL${JSON.stringify(call)}END`, "cloud")).ok);
      const clock = await until("its clock", () => hub.clocks[had]);
      ticks.set(text, clock.Target.Input);
    }
    await hub.db.superuser("update agent set permission = 'ask'");
    // Each has said its last word, or that would count as asked by what follows.
    await until("both chats to be done", () => {
      return hub.asked.filter((body) => body.includes('"role":"tool"')).length === ticks.size;
    });
    hub.asked.length = 0;
    // As the web app does when it opens.
    assert.equal((await hub.post("main", {})).status, 200);
    mac = await hub.macOn();
  }

  const titled = (title: string) =>
    hub.db.superuser<Row>(
      `select c.id, c.session_id as session, j.state, j.why, j.ended_turn, j.handed_turn, j.batch
         from job j join conversation c on c.id = j.conversation_id
        where c.title = '${title}' order by j.created_at desc`,
    );
  const jobOf = async (title: string) => (await titled(title))[0] ?? assert.fail(`no job ${title}`);
  const main = async () => {
    const [row] = await hub.db.superuser<{ id: string; session: string }>(
      "select id, session_id as session from conversation where main",
    );
    return row ?? assert.fail("no main chat");
  };
  /**
   * The next that tells the main chat of its jobs. Where one ends, the one in line may begin before that is
   * told, or after: each reply that ends moves the line on too, a second later. Its turn stays for who asks.
   */
  const telling = (what: string) => mac.next(what, undefined, (turn) => resultsIn(turn) !== "");
  const isTold = (title: string) =>
    until(`${title} to count as told`, async () => {
      const row = await jobOf(title);
      return row.ended_turn === row.handed_turn && row.batch === null && row;
    });

  return {
    hub,
    ticks,
    begin,
    get mac() {
      return mac;
    },
    async close() {
      rmSync(gate, { force: true });
      await mac?.leave();
      await hub.close();
    },
    /** Their Mac is off the line, for longer than a reply waits before it pauses. */
    sleep: () => mac.leave(),
    /** On the line again: the same run of the app, or one that was opened anew. */
    async wake(opened: "same" | "anew" = "same", reminds = false) {
      mac = await hub.macOn(opened === "same" ? MAC : randomUUID().replaceAll("-", ""), reminds);
    },
    /** The hub crashes and comes back; `down` is done while it is gone. Their Mac is not on the line. */
    async restart(down: () => Promise<unknown> = async () => {}) {
      await hub.stop();
      await mac.leave();
      await down();
      await hub.start();
    },
    titled,
    jobOf,
    main,
    /** A task as its clock has it run on their Mac, a second after the one before. */
    async run(title: string) {
      const at = new Date(Date.now() - 5 * 60_000 + ++minutes * 1_000);
      const tick = ticks.get(title) ?? assert.fail(title);
      hub.queue.push(
        tick.replace("<aws.scheduler.scheduled-time>", at.toISOString().replace(/\.\d+Z$/, "Z")),
      );
      const task = await mac.next(`${title} on their Mac`);
      assert.ok(task.text.includes(title), task.text);
      return task;
    },
    jobIs: (title: string, how: Partial<Row>) =>
      until(`${title} to be ${JSON.stringify(how)}`, async () => {
        const row = await jobOf(title);
        return Object.entries(how).every(([key, value]) => row[key as keyof Row] === value) && row;
      }),
    isTold,
    /** eve has written down the end of this turn: a hub that goes down before that has it go on. */
    kept: ({ session, turn }: Turn) =>
      until("eve to keep its end", async () =>
        (await hub.facts(session)).some(
          (fact) => fact.type === "turn.settled" && `${session}.${fact.data.turnId}` === turn,
        ),
      ),
    /**
     * Ends this task once the hub is held between finding the main chat free and telling it there. What is
     * done before `letGo` comes in that gap, however slow the computer is.
     */
    async endHeld(task: Turn, words: string) {
      writeFileSync(gate, "");
      const looks = () => hub.printed().split("it is free").length;
      const had = looks();
      await mac.say(task, words);
      await until("the hub to find the chat free", () => looks() > had);
    },
    /** The hand-over goes out. Answers once eve has it, whether or not its turn begins. */
    async letGo() {
      const sent = () => hub.printed().split("it was sent").length;
      const had = sent();
      rmSync(gate);
      await until("eve to have the hand-over", () => sent() > had);
    },
    /** An open page asks again and again how the jobs stand, for longer than a hand-over takes. */
    async looks(why: string) {
      const { id } = await main();
      for (let n = 0; n < 5; n++) {
        await hub.read(`conversations/${id}/jobs`);
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      assert.equal(mac.left(), 0, why);
    },
    /** The reply that tells of it has paused: it counts as told, and its batch waits for the rest. */
    tellingPaused: (title: string) =>
      until(`the reply that tells of ${title} to pause`, async () => {
        const row = await jobOf(title);
        return row.batch !== null && row.handed_turn === row.ended_turn ? row : undefined;
      }),
    async isUntold(title: string) {
      const row = await jobOf(title);
      assert.notEqual(row.ended_turn, row.handed_turn, title);
      assert.equal(row.batch, null, title);
    },
    /** The main chat is told of these, and says so. Answers what it was given. */
    async told(...titles: string[]) {
      const turn = await telling(`the main chat to be told of ${titles}`);
      assert.equal(turn.session, (await main()).session);
      const results = resultsIn(turn);
      assert.deepEqual(titlesIn(results), titles);
      await mac.say(turn, `Told: ${titles}.`);
      for (const title of titles) await isTold(title);
      return results;
    },
    /** The same, each once, in one message or in more: the first may be told before the last ends. */
    async toldInParts(...titles: string[]) {
      const given: string[] = [];
      const named = () => titlesIn(given.join("\n"));
      while (named().length < titles.length) {
        const turn = await telling(`the main chat to be told of ${titles}, after ${named()}`);
        const results = resultsIn(turn);
        assert.ok(titlesIn(results).length > 0, turn.text);
        given.push(results);
        await mac.say(turn, `Told: ${titlesIn(results)}.`);
      }
      assert.deepEqual(named().sort(), titles.sort());
      for (const title of titles) await isTold(title);
      return given.join("\n");
    },
    /** Waits for longer than a hand-over takes to come. */
    async nothingComes(why: string) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      assert.equal(mac.left(), 0, why);
    },
    /** What their Mac's agent is answered to a call of one of the hub's tools. */
    async call(
      step: { turn: string; at: number },
      tool: string,
      input: Extract<Up, { type: "call" }>["input"],
    ) {
      const had = mac.downs.length;
      const call = `c-${had}`;
      assert.equal(await mac.tell(step, [{ type: "call", call, tool, input }]), 200);
      return until(`the answer to ${tool}`, () =>
        mac.downs
          .slice(had)
          .filter((down) => down.type === "result")
          .find((down) => down.call === call),
      );
    },
    /**
     * Has its agent open an address, or with no `isNew` look at it again, which their Mac's app then shows, or
     * not. Gives what it is answered.
     */
    async opens(step: { turn: string; at: number }, address: string, isNew = true) {
      const had = mac.downs.length;
      const answer = isNew
        ? this.call(step, "browser_open", { url: address })
        : this.call(step, "browser_look", {});
      const asked = await until("the app or the agent to be told", () =>
        mac.downs.slice(had).find((down) => down.type === "browse" || down.type === "result"),
      );
      if (asked.type === "browse") await mac.shows(asked.id, address);
      return answer;
    },
    /** From now on this chat of theirs works for one that they share with teammates. */
    shares: (chat: string) =>
      hub.db.superuser(
        `with own as (select org_id, person_id, id from conversation where id = '${chat}'),
              chat as (insert into shared_chat (org_id, id, title, started_by)
                       select org_id, gen_random_uuid(), 'Trip', person_id from own returning id)
         insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
         select org_id, (select id from chat), person_id, id from own`,
      ),
    /** They write in the main chat, and their Mac is asked. */
    async asks(message: string) {
      assert.equal((await hub.write((await main()).session, message)).status, 202);
      return mac.next(`"${message}"`);
    },
    /** Ends a reply with a question of their Claude's own. */
    async ask(step: { turn: string; at: number }, question: string) {
      const questions = [{ question, options: [], many: false }];
      assert.equal(
        await mac.tell(step, [
          { type: "ask", ask: "a1", text: question, questions },
          { type: "end", end: "done" },
        ]),
        200,
      );
    },
    /** One more chat of theirs, with an agent of its own if one is named, which has begun. */
    async chat(agent?: string) {
      const id = randomUUID();
      const at = `${hub.url}/eve/v1/hub/conversations/${id}`;
      const save = (method: string, input: object) =>
        fetch(at, { method, headers: hub.headers, body: JSON.stringify(input) });
      assert.ok((await save("PUT", { title: "Our trip", ...(agent && { agent }) })).ok);
      const begun = await hub.write(null, "Plan our trip");
      const { sessionId } = (await begun.json()) as { sessionId: string };
      assert.ok((await save("PATCH", { session: sessionId })).ok);
      await mac.say(await mac.next("their message"), "On it.");
      return { id, session: sessionId };
    },
    async cancel(session: string) {
      const init = { method: "POST", headers: hub.headers, body: "{}" };
      assert.ok((await fetch(`${hub.url}/eve/v1/session/${session}/cancel`, init)).ok);
    },
  };
}
export type JobHub = Awaited<ReturnType<typeof jobHub>>;
