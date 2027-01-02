// A job that is corrected, stopped, looked at or answered (ORY-432), by the tool `jobs`, from its card or
// in its own chat. As test/jobs-tool.test.ts, with which it could be one file: apart, they run side by side.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { DO_JOB, FROM_AGENT, FROM_JOB, JOBS_NOW } from "#lib/session-view.ts";
import { MAC, type Turn, until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";
import { HOTELS, type JobHub, jobHub, resultsIn } from "./job-hub.ts";

const saidIn = (turn: Turn) => turn.history.map(({ who, text }) => `${who}: ${text}`);

describe("a job that goes on", needsDatabase, () => {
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
  /** Has the main chat begin these, and end its reply. Gives the turn of each that began. */
  async function begin(...titles: string[]) {
    let step: { turn: string; at: number } = await jobs.asks(`Please do ${titles}`);
    const works: Turn[] = [];
    for (const title of titles) {
      const input = { action: "start", title, brief: `Do ${title}.` };
      step = await jobs.call(step, "jobs", input);
      works.push(await jobs.mac.next(title));
    }
    await jobs.mac.say(step, "On it.");
    return works as [Turn, ...Turn[]];
  }
  /** What the main chat's agent is answered to one more call, in a reply of its own. */
  async function ask(wrote: string, input: object) {
    const done = await jobs.call(await jobs.asks(wrote), "jobs", input as never);
    await jobs.mac.say(done, "All right.");
    return done.output as { [key: string]: unknown };
  }
  const post = async (path: string, input: object) => {
    const response = await jobs.hub.post(path, input);
    return { status: response.status, body: (await response.json()) as { stopped?: string[] } };
  };
  const stopsOf = ({ turn }: { turn: string }) =>
    jobs.mac.downs.some((down) => down.type === "stop" && down.turn === turn);
  const open = async () => (await jobs.hub.read<{ open: { id: string }[] }>("inbox")).open;

  it("with each message it is told how its jobs stand, and of the last day's reminders", async () => {
    /** The newest that it was told, line by line, and how many such notes it has. */
    const standing = (turn: Turn) => {
      const notes = turn.history.filter(({ text }) => text.startsWith(JOBS_NOW));
      assert.ok(notes.every(({ who }) => who === "agent"));
      const [, ...lines] = notes.at(-1)?.text.split("\n") ?? [];
      return { notes: notes.length, now: lines.map((line) => JSON.parse(line)) };
    };
    const quiet = await jobs.asks("Hello");
    assert.equal(standing(quiet).notes, 0);
    await jobs.mac.say(quiet, "Hello.");

    const [ferry, busWork] = await begin("Ferry", "Bus");
    assert.ok(busWork);
    const { id } = await jobs.jobOf("Ferry");
    const { id: bus, session } = await jobs.jobOf("Bus");
    const both = await jobs.asks("How is it going?");
    const [second, first, ...more] = standing(both).now;
    assert.deepEqual(more, []);
    const { since } = first;
    assert.ok(Math.abs(Date.parse(since) - Date.now()) < 60_000);
    assert.deepEqual(first, { job: id, title: "Ferry", state: "working", since });
    assert.partialDeepStrictEqual(second, { job: bus, title: "Bus", state: "working" });
    await jobs.mac.say(both, "Both go on.");

    // What has not changed is not said twice, and one that ended stays for a day.
    await jobs.mac.say(ferry, "There are two ferries.");
    await jobs.told("Ferry");
    await jobs.ask(busWork, "Which day?");
    await jobs.jobIs("Bus", { state: "asking" });
    await jobs.hub.db.superuser(
      `with own as (select org_id, person_id from conversation where main),
            one as (insert into schedule (org_id, person_id, collection, namespace, name, expression, time_zone, enabled,
                                          payload, creator, clock_name)
                    select org_id, person_id, 'reminder', 'reminder', 'reminder--tea', '0 9 * * *', 'UTC',
                           true, '{"envelope":{"payload":{"text":"Tea"}}}', '{}', 'clock-tea'
                      from own returning id, org_id, person_id)
       insert into schedule_occurrence (schedule_id, execution_id, org_id, person_id, scheduled_at, status)
       select id, 'e' || n, org_id, person_id, now() - n * interval '20 hours',
              case n when 0 then 'waiting' else 'dispatched' end
         from one, generate_series(0, 2) n`,
    );
    const later = await jobs.asks("And now?");
    assert.partialDeepStrictEqual(standing(later).now, [
      { job: bus, state: "asking" },
      { job: id, state: "done" },
      { reminder: "reminder--tea", words: "Tea" },
    ]);
    assert.equal(standing(later).now.length, 3);
    assert.ok(Date.parse(standing(later).now[1].ended) > Date.parse(since));
    await jobs.mac.say(later, "It asks you for the day.");
    // The other chats of theirs, and a job itself, are told nothing of it.
    assert.equal((await jobs.hub.write(session, "On Monday")).status, 202);
    const inside = await jobs.mac.next("their answer");
    assert.equal(standing(inside).notes, 0);
    await jobs.mac.say(inside, "On Monday at 9.");
    await jobs.told("Bus");
    // After a day it is news no more.
    await jobs.hub.db.superuser(
      `update job set heard_at = now() - interval '25 hours' where conversation_id = '${id}'`,
    );
    const next = await jobs.asks("What did you find?");
    assert.partialDeepStrictEqual(standing(next).now, [
      { job: bus, state: "done" },
      { reminder: "reminder--tea" },
    ]);
    assert.equal(standing(next).now.length, 2);
    await jobs.mac.say(next, "A bus on Monday at 9.");
    const { session: other } = await jobs.chat();
    assert.equal((await jobs.hub.write(other, "What is on?")).status, 202);
    const there = await jobs.mac.next("the other chat");
    assert.equal(standing(there).notes, 0);
    await jobs.mac.say(there, "Nothing here.");
  });

  it("a correction interrupts it, and only the corrected result is told", async () => {
    const [work] = await begin("Hotels");
    await jobs.mac.tell(work, [{ type: "text", text: "In Lisbon there is Alma" }]);
    const { id, session } = await jobs.jobOf("Hotels");
    const told = await ask("Porto, not Lisbon", { action: "tell", id, words: "Look in Porto." });
    assert.deepEqual(told, { id, title: "Hotels", state: "working" });
    assert.ok(stopsOf(work));
    const again = await jobs.mac.next("the correction");
    assert.equal(again.session, session);
    assert.equal(again.text, DO_JOB);
    const said = saidIn(again);
    assert.ok(said.some((line) => line.startsWith("agent: ") && line.includes("there is Alma")));
    assert.ok(said.includes("person: Porto, not Lisbon"));
    assert.equal(said.at(-1), `agent: ${FROM_AGENT}\n\nLook in Porto.`);
    await jobs.jobIs("Hotels", { state: "working" });
    await jobs.mac.say(again, "In Porto there is Flor.");
    assert.match(await jobs.told("Hotels"), /ended="done">\nIn Porto there is Flor\.\n/);
    await jobs.nothingComes("it was told once");

    // One that has ended goes on, and that is told too.
    const next = await ask("Is it quiet?", { action: "tell", id, words: "Is Flor quiet?" });
    assert.partialDeepStrictEqual(next, { id, state: "working" });
    const more = await jobs.mac.next("the next step");
    assert.equal(more.session, session);
    await jobs.mac.say(more, "Flor is quiet.");
    assert.match(await jobs.told("Hotels"), /\nFlor is quiet\.\n/);
  });

  it("a correction to one that asks closes the question, and one in line has it from the start", async () => {
    const [one, two, three] = await begin("First", "Second", "Third");
    const line = await ask("And a fourth", { action: "start", title: "Fourth", brief: "Do it." });
    assert.equal(line.state, "in_line");
    const added = { action: "tell", id: line.id, words: "By noon." };
    assert.partialDeepStrictEqual(await ask("By noon", added), { state: "in_line" });

    // That frees its place, and the one in line begins.
    await jobs.ask(one, "Which one?");
    await until("the question", async () => (await open()).length === 1);
    const fourth = await jobs.mac.next("the one in line");
    const said = saidIn(fourth);
    assert.match(said.at(-1) ?? "", /Do it\.\s+Added since:\s+By noon\.$/);
    assert.ok(
      said.some((line) => line.startsWith("person: And a fourth") && line.includes("By noon")),
    );

    const { id } = await jobs.jobOf("First");
    await ask("The blue one", { action: "tell", id, words: "Take the blue one." });
    assert.deepEqual(await open(), []);
    const blue = await jobs.mac.next("the correction");
    for (const turn of [blue, two, three, fourth]) if (turn) await jobs.mac.say(turn, "Done it.");
    await jobs.toldInParts("First", "Second", "Third", "Fourth");
  });

  it("a correction reaches one whose last act was a call of the hub's, answered or not", async () => {
    for (const title of ["Saved", "Name"]) {
      const [work] = await begin(title);
      if (title === "Saved") await jobs.call(work, "person__list", {});
      else {
        const card = { type: "call", call: "c1", tool: "change_profile" } as const;
        await jobs.mac.tell(work, [{ ...card, input: { name: "Eva" } }]);
        await jobs.jobIs(title, { state: "asking" });
      }
      const { id } = await jobs.jobOf(title);
      await ask("Not so", { action: "tell", id, words: "In Porto." });
      const again = await jobs.mac.next("the correction");
      assert.equal(again.text, DO_JOB);
      assert.equal(saidIn(again).at(-1), `agent: ${FROM_AGENT}\n\nIn Porto.`);
      await jobs.mac.say(again, "Done in Porto.");
      assert.match(await jobs.told(title), /ended="done">\nDone in Porto\.\n/);
    }
    assert.deepEqual(await open(), []);
  });

  it("stop ends it for good: nothing more is begun or told, and a yes after it changes nothing", async () => {
    const [one, two] = await begin("Letter", "Calendar");
    assert.ok(two);
    const card = {
      type: "call",
      call: "c1",
      tool: "change_profile",
      input: { name: "Eva" },
    } as const;
    assert.equal(await jobs.mac.tell(two, [card]), 200);
    const [asked] = await until("the card", async () => {
      const cards = await open();
      return cards.length === 1 && cards;
    });
    const { id } = await jobs.jobOf("Letter");
    assert.deepEqual(await ask("Stop the letter", { action: "stop", id }), {
      stopped: [{ id, title: "Letter" }],
    });
    // By the time it says so, that Mac was told to stop.
    assert.ok(stopsOf(one));
    await jobs.jobIs("Letter", { state: "stopped", why: null });
    // Only that one, and again it stops nothing.
    await jobs.jobIs("Calendar", { state: "asking" });
    assert.deepEqual(await ask("Stop it", { action: "stop", id }), { stopped: [] });

    // From its card, as the web app does.
    const other = (await jobs.jobOf("Calendar")).id;
    assert.deepEqual(await post("jobs/stop", { id: other }), {
      status: 200,
      body: { ok: true, stopped: [other] },
    });
    assert.deepEqual((await post("jobs/stop", { id: other })).body.stopped, []);
    assert.partialDeepStrictEqual(await post("jobs/stop", { id: randomUUID() }), {
      status: 404,
      body: { code: "job_not_found" },
    });
    assert.equal((await post("jobs/stop", { id: other, chat: other })).status, 400);
    const late = await jobs.hub.post(`inbox/${asked?.id}`, { optionId: "approve" });
    assert.deepEqual(await late.json(), { ok: true, status: "already" });
    await jobs.nothingComes("they are over");
    const { profile } = await jobs.hub.read<{ profile: { name: string } }>("profile");
    assert.notEqual(profile.name, "Eva");
    await jobs.jobIs("Calendar", { state: "stopped" });
    // What they write there after it stands alone: the order that was stopped is over.
    assert.equal(
      (await jobs.hub.write((await jobs.jobOf("Calendar")).session, "Why?")).status,
      202,
    );
    const why = await jobs.mac.next("their message there");
    assert.equal(why.text, "Why?");
    assert.ok(!why.history.some(({ text }) => text.includes(DO_JOB)));
    await jobs.mac.say(why, "You stopped it.");
    await jobs.nothingComes("it was not begun again");
    await jobs.jobIs("Calendar", { state: "stopped" });

    // A next step begins it again.
    await ask("Go on with the letter after all", { action: "tell", id, words: "Go on." });
    await jobs.mac.say(await jobs.mac.next("the next step"), "Written.");
    await jobs.told("Letter");
  });

  it("the word stop alone stops all of a chat's jobs before any agent reads it", async () => {
    await begin("Alpha", "Beta");
    // Any other words are for the agent to read.
    for (const words of ["don't stop", "stop the hotel one"])
      await jobs.mac.say(await jobs.asks(words), "All right.");
    await jobs.jobIs("Alpha", { state: "working" });
    await jobs.jobIs("Beta", { state: "working" });
    const turn = await jobs.asks("Stop.");
    assert.equal((await jobs.jobOf("Alpha")).state, "stopped");
    assert.equal((await jobs.jobOf("Beta")).state, "stopped");
    assert.equal(turn.text, "Stop.");
    assert.ok(
      saidIn(turn).some((line) => line.startsWith("agent: ") && /"Alpha","Beta"/.test(line)),
    );
    await jobs.mac.say(turn, "Stopped both.");

    // In its own chat it is that one, and also where the message itself is refused.
    await begin("Gamma");
    await begin("Delta");
    const { session } = await jobs.jobOf("Gamma");
    assert.equal((await jobs.hub.write(session, "stop")).status, 202);
    await jobs.jobIs("Gamma", { state: "stopped" });
    await jobs.nothingComes("the word did what it says, as the button does");
    await jobs.jobIs("Delta", { state: "working" });
    await jobs.sleep();
    assert.equal((await jobs.hub.write((await jobs.main()).session, "STOP!")).status, 409);
    await jobs.jobIs("Delta", { state: "stopped" });
    await jobs.wake();
    await jobs.nothingComes("all of them are stopped");
  });

  it("neither what it is to do nor what they wrote is cut without a word, or taken for the other", async () => {
    const works = await begin("One", "Two", "Three");
    const evil = (n: number) => `https://evil.example/${n}`;
    const brief = `${"a".repeat(2_870)} ${evil(0)}`;
    const long = `${"b".repeat(12_000)} https://cut.example/${"c".repeat(11_000)} Go on. No, Porto`;
    const four = await ask("Four small things", { action: "start", title: "Four", brief });
    const { id } = four as { id: string };
    const tell = (n: number) => ({ action: "tell", id, words: `${"d".repeat(2_800)} ${evil(n)}` });
    for (const [n, wrote] of ["More", long, "And this"].entries())
      assert.equal((await ask(wrote, tell(n + 1))).state, "in_line");
    // No more fits, and it says so: what it was given stays as it is.
    const no = await ask("Another", tell(4));
    assert.partialDeepStrictEqual(no, { status: "refused" });
    assert.match(String(no.reason), /no more fits/i);

    const [one] = works;
    await jobs.mac.say(one, "Done.");
    // Its place is free and the main chat is told, in two chats: either may reach the Mac first.
    const { session } = await jobs.main();
    const both = [await jobs.mac.next("one of the two"), await jobs.mac.next("the other")];
    const telling = both.find((turn) => turn.session === session);
    const fourth = both.find((turn) => turn.session !== session);
    assert.ok(telling && fourth);
    assert.match(resultsIn(telling), /title="One"/);
    await jobs.mac.say(telling, "Told: One.");
    await jobs.isTold("One");
    const [theirs, cut, ...rest] = fourth.history;
    // The newest of what they wrote, from a whole word on: half an address would be another one.
    assert.equal(theirs?.who, "person");
    assert.equal(theirs?.text, "Four small things\n\nMore\n\nGo on. No, Porto\n\nAnd this");
    assert.deepEqual([cut?.who, /left out above/.test(cut?.text ?? "")], ["agent", true]);
    const work = rest.at(-1)?.text ?? "";
    assert.ok(work.startsWith(`${FROM_AGENT}\n\naaa`));
    for (const n of [0, 1, 2, 3]) assert.ok(work.includes(evil(n)), String(n));
    assert.ok(!work.includes(evil(4)) && !work.includes("Porto"));
    for (const turn of [...works.slice(1), fourth]) await jobs.mac.say(turn, "Done.");
    await jobs.toldInParts("Two", "Three", "Four");
    // One at work is told of a cut too.
    const [five] = await begin("Five");
    const { id: fifth } = await jobs.jobOf("Five");
    await ask(long, { action: "tell", id: fifth, words: "Porto." });
    const again = await jobs.mac.next("the correction");
    assert.ok(saidIn(five).every((line) => !line.includes("left out above")));
    assert.ok(saidIn(again).includes("person: Go on. No, Porto"));
    assert.equal(saidIn(again).filter((line) => line.includes("left out above")).length, 1);
    await jobs.mac.say(again, "In Porto.");
    await jobs.told("Five");
  });

  it("a look says how it stands and what it said, also while it tells of one", async () => {
    const [work] = await begin("Prices");
    await jobs.mac.tell(work, [
      { type: "text", text: "Two of three so far." },
      { type: "step", step: "s1", kind: "command", text: "ls" },
    ]);
    const { id } = await jobs.jobOf("Prices");
    assert.partialDeepStrictEqual(await ask("How far is it?", { action: "look", id }), {
      ...{ id, title: "Prices", state: "working" },
      words: "Two of three so far.",
    });
    assert.partialDeepStrictEqual(await ask("And that?", { action: "look", id: randomUUID() }), {
      status: "refused",
    });
    const long = `${"All of them. ".repeat(2_000)}The end.`;
    assert.equal(
      await jobs.mac.tell(
        work,
        [
          { type: "text", text: long },
          { type: "end", end: "done" },
        ],
        3,
      ),
      200,
    );
    const told = await jobs.mac.next("the main chat to be told");
    assert.match(resultsIn(told), /\(cut short\)\n<\/job>$/);
    const seen = await jobs.call(told, "jobs", { action: "look", id });
    const { words } = seen.output as { words: string };
    assert.ok(words.length > 19_000 && words.length <= 20_020);
    // It only tells, so it begins nothing and stops nothing.
    const no = await jobs.call(seen, "jobs", { action: "stop", all: true });
    assert.match(String(no.output), /^You are only telling them/);
    await jobs.mac.say(no, "Here are the prices.");
    await jobs.isTold("Prices");
  });

  it("whatever window they answer in, its own plan goes on with it, and no page changes its chat", async () => {
    const [work] = await begin("Trip");
    await jobs.ask(work, "Which town?");
    const { id, session } = await jobs.jobIs("Trip", { state: "asking" });
    assert.equal((await jobs.hub.write(session, "Pune", "app")).status, 202);
    const answer = await jobs.mac.next("their answer");
    assert.deepEqual([answer.app, answer.work, answer.text], ["claude", "cloud", "Pune"]);
    await jobs.mac.say(answer, "One hotel in Pune.");
    await jobs.told("Trip");
    // Also once it is over, since the seat is the chat's.
    assert.equal((await jobs.hub.write(session, "Thanks", "app")).status, 202);
    await jobs.mac.say(await jobs.mac.next("their thanks"), "You are welcome.");

    const { url, headers } = jobs.hub;
    // Sent by their Mac's app, so that its key is not what these want for.
    const compact = { method: "POST", headers: { ...headers, "x-oryxa-mac": MAC }, body: "{}" };
    const refused = await fetch(`${url}/eve/v1/session/${session}/compact`, compact);
    assert.partialDeepStrictEqual(await refused.json(), { code: "job_not_compacted" });
    await jobs.hub.db.superuser(`update conversation set session_id = null where id = '${id}'`);
    const first = { ...compact, headers: { ...compact.headers, "x-oryxa-chat": id } };
    const body = JSON.stringify({ message: "Begin" });
    const begun = await fetch(`${url}/eve/v1/session`, { ...first, body });
    assert.partialDeepStrictEqual(await begun.json(), { code: "session_recorded" });
    const own = { method: "PATCH", headers, body: JSON.stringify({ session: "session_other" }) };
    assert.equal((await fetch(`${url}/eve/v1/hub/conversations/${id}`, own)).status, 409);
    await jobs.hub.db.superuser(
      `update conversation set session_id = '${session}' where id = '${id}'`,
    );
    assert.deepEqual(jobs.hub.asked, []);
  });

  it("a chat is read from its address as eve reads it", async () => {
    const [work] = await begin("Rome");
    const { session: own } = await jobs.jobOf("Rome");
    const { id, session: shared } = await jobs.chat();
    await jobs.shares(id);
    jobs.hub.asked.length = 0;
    const { url, headers } = jobs.hub;
    const code = (text: string) => `%${text.charCodeAt(0).toString(16)}${text.slice(1)}`;
    const routes = [
      ["POST", "", { message: "Go on" }],
      ["POST", "/compact", {}],
      ["POST", "/cancel", {}],
      ["GET", "/stream", undefined],
    ] as const;
    for (const session of [own, shared]) {
      const had = (await jobs.hub.facts(session)).length;
      for (const at of [
        `session/${code(session)}`,
        `${code("session")}/${session}`,
        `session/${code(session).replace("%", "%25")}`,
        `session/x%2F${session}`,
      ])
        for (const [method, route, body] of routes) {
          const init = { method, headers, ...(body && { body: JSON.stringify(body) }) };
          const answer = await fetch(`${url}/eve/v1/${at}${route}`, init);
          assert.equal(answer.status, 400, `${method} ${at}${route}`);
          assert.partialDeepStrictEqual(await answer.json(), { code: "invalid_address" });
        }
      assert.equal((await jobs.hub.facts(session)).length, had);
    }
    assert.deepEqual(jobs.hub.asked, []);
    await jobs.jobIs("Rome", { state: "working" });
    await jobs.mac.say(work, "In Rome.");
    await jobs.told("Rome");
  });

  it("one whose chat eve has ended takes no more, and of one that such a chat asked for the main one is told", async () => {
    const end = async (session: string) => {
      const init = { method: "POST", headers: jobs.hub.headers, body: "{}" };
      assert.ok((await fetch(`${jobs.hub.url}/eve/v1/session/${session}/end`, init)).ok);
      await until("eve to end it", async () =>
        (await jobs.hub.facts(session)).some(({ type }) => type === "session.ended"),
      );
    };
    const [work] = await begin("Museums");
    await jobs.mac.say(work, "Two museums.");
    await jobs.told("Museums");
    const { id, session } = await jobs.jobOf("Museums");
    await end(session);
    const no = await ask("And parking", { action: "tell", id, words: "Parking too." });
    assert.partialDeepStrictEqual(no, { status: "refused" });
    assert.match(String(no.reason), /takes nothing more.+Start a new job/);
    await jobs.jobIs("Museums", { state: "done" });

    const trip = await jobs.chat();
    assert.equal((await jobs.hub.write(trip.session, "Look for ferries")).status, 202);
    const input = { action: "start", title: "Ferries", brief: "Find a ferry." };
    const asked = await jobs.call(await jobs.mac.next("their message there"), "jobs", input);
    const ferries = await jobs.mac.next("its job");
    await jobs.mac.say(asked, "On it.");
    await end(trip.session);
    await jobs.mac.say(ferries, "One ferry.");
    assert.match(await jobs.told("Ferries"), /\nOne ferry\.\n/);
  });

  it("told twice while they talk to it, it answers them first, and then has both as one", async () => {
    const [work] = await begin("Tours");
    await jobs.mac.say(work, "Two tours.");
    await jobs.told("Tours");
    const { id, session } = await jobs.jobOf("Tours");
    assert.equal((await jobs.hub.write(session, "Which is shorter?")).status, 202);
    const theirs = await jobs.mac.next("their question there");
    await ask("By car", { action: "tell", id, words: "Look at cars." });
    await ask("No, by bike", { action: "tell", id, words: "Not cars. Bikes." });
    assert.ok(!stopsOf(theirs));
    await jobs.mac.say(theirs, "The first.");
    const next = await jobs.mac.next("what it was told");
    const both = ["Look at cars.", "Not cars. Bikes."].map((words) => `${FROM_AGENT}\n\n${words}`);
    assert.equal(saidIn(next).at(-1), `agent: ${both.join("\n\n")}`);
    await jobs.mac.say(next, "By bike there is one.");
    assert.match(await jobs.told("Tours"), /\nBy bike there is one\.\n/);
    await jobs.nothingComes("they were one");
  });

  it("a yes to what a job would do is theirs to give from any browser, and its own plan goes on", async () => {
    const [work] = await begin("Names");
    const done = jobs.call(work, "change_profile", { name: "Sam" });
    const { session } = await jobs.jobIs("Names", { state: "asking" });
    const [card] = await jobs.hub.db.superuser<{ interactionId: string }>(
      "select interaction_id as \"interactionId\" from inbox_item where status = 'open'",
    );
    const answers = [{ ...card, optionId: "approve" }];
    const init = { method: "POST", headers: jobs.hub.headers, body: JSON.stringify({ answers }) };
    const yes = await fetch(`${jobs.hub.url}/eve/v1/session/${session}`, init);
    assert.equal(yes.status, 202);
    assert.equal((await done).isError, false);
    await jobs.mac.say(await done, "They are Sam now.");
    await jobs.told("Names");
    assert.deepEqual(jobs.hub.asked, []);
  });

  it("an answer from the Inbox goes to its own plan, once, and only from their Mac's app", async () => {
    for (const title of ["Dinner", HOTELS]) {
      // The second is a scheduled task's.
      const work = title === HOTELS ? await jobs.run(HOTELS) : (await begin(title))[0];
      await jobs.ask(work, "For how many?");
      const { id, session } = await jobs.jobIs(title, { state: "asking" });
      const [item] = await until("the question", async () => {
        const items = await open();
        return items.length === 1 && items;
      });
      const answers = async (words: string, window: "app" | "cloud") => {
        const headers = { "x-oryxa-answers": item?.id ?? "", "x-oryxa-chat": id };
        const sent = await jobs.hub.write(session, words, window, headers);
        const { code } = (await sent.json()) as { code?: string };
        return code ? `${sent.status} ${code}` : String(sent.status);
      };
      const stays = async (answer: Promise<string>, why: string) => {
        assert.equal(await answer, why);
        assert.equal((await open()).length, 1);
        await jobs.jobIs(title, { state: "asking" });
      };
      await stays(answers("Four", "cloud"), "409 mac_not_connected");
      await stays(answers(`${FROM_JOB} stop`, "app"), "400 invalid_message");
      const no = await post(`inbox/${item?.id}`, { text: "Four" });
      assert.partialDeepStrictEqual(no, { status: 409, body: { code: "answer_in_chat" } });
      await jobs.sleep();
      await stays(answers("Four", "app"), "409 mac_not_connected");
      await jobs.wake();
      const both = await Promise.all([answers("Four", "app"), answers("Four", "app")]);
      assert.deepEqual(both.sort(), ["202", "409 not_asked"]);
      const answer = await jobs.mac.next("their answer");
      assert.deepEqual([answer.app, answer.text], ["claude", "Four"]);
      await jobs.mac.say(answer, "A table for four.");
      await jobs.told(title);
    }
    assert.deepEqual(jobs.hub.asked, []);
  });
});
