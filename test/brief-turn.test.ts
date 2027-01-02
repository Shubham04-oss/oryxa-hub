// A morning brief through the whole hub: asked for in a chat, the hub restarted, the clock's tick
// taken from the queue, and the brief made on the person's Mac once that is there. A real `eve dev`,
// because the poller, the channel and the schedule only work if eve gives them the same provider; only
// AWS, WorkOS, the AI gateway and the Mac are stand-ins.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { briefMessage } from "#lib/brief.ts";
import { BRIEF, HAND_OVER, JOBS_NOW, REMINDER } from "#lib/session-view.ts";
import { type Clock, type EveHub, eveHub, MAC, until } from "./eve-hub.ts";
import { needsDatabase } from "./hub-db.ts";

describe("a morning brief", needsDatabase, () => {
  let hub: EveHub;
  before(async () => {
    hub = await eveHub();
  });
  after(() => hub?.close());

  /** The message that has their agent make these calls, of the brief's tool where they name none. */
  const calling = (input: object) =>
    `CALL${JSON.stringify([input].flat().map((one) => ({ tool: "morning_brief", ...one })))}END`;
  /** Their Mac, on the line for as long as they ask for something there: what runs on it is set from it alone. */
  const atMac = async <Made>(work: () => Promise<Made>): Promise<Made> => {
    const mac = await hub.macOn();
    return work().finally(() => mac.leave());
  };
  /** What a tool answers, called by their agent in a new chat with our cloud's model. */
  const ask = async (input: object, from: "app" | "cloud" = "cloud") => {
    const had = hub.answers.length;
    const chat = await hub.write(null, calling(input), from);
    assert.ok(chat.ok, `the chat answered ${chat.status}`);
    return until("the tool's answer", () => hub.answers[had]);
  };
  const askThere = (input: object) => atMac(() => ask(input, "app"));
  /** How often the cloud's model, which costs money, was asked for a brief. */
  const briefs = () => hub.asked.filter((body) => body.includes("scheduled brief")).length;

  type Told = {
    id: string;
    kind: string;
    text: string;
    at?: string;
    cron?: string;
    quiet?: string;
  };
  type Answer = { status?: string; reason?: string; now: string; one: Told; on: Told[] };
  /** What the agent's tool for reminders and tasks answers. */
  const schedules = async (input: object) => {
    const call = { tool: "eve__tool", name: "schedules", input };
    const { action = "", kind = "", id = "" } = input as Record<string, string>;
    const isWork = /^(set|change)$/.test(action) && (kind === "task" || id.startsWith("task--"));
    const answer = JSON.parse(await (isWork ? askThere : ask)(call)) as string;
    return (answer.startsWith("{") ? JSON.parse(answer) : { reason: answer }) as Answer;
  };
  /** What a clock puts on the queue at its time. */
  const tickOf = (clock: Clock | undefined, minutesAgo: number) =>
    (clock?.Target.Input ?? "").replace(
      "<aws.scheduler.scheduled-time>",
      new Date(Date.now() - minutesAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z"),
    );

  test("asked for in a chat, it comes once, also after a restart", async (t) => {
    t.after(() => t.passed || console.error(hub.printed()));
    const { clocks, db, headers, memory, moves, queue, stopped, url } = hub;
    await hub.start();
    await db.superuser("update agent set permission = 'do_anything'");
    const nine = { action: "set", time: "09:00", days: [5, 1], focus: "invoices" };
    assert.match(await askThere(nine), /time zone is not known/);
    await db.superuser("update person set time_zone = 'Asia/Kolkata'");
    await db.superuser(
      `insert into profile (person_id, org_id, quiet_start, quiet_end)
         select id, org_id, '22:00', '08:00' from person
       on conflict (person_id) do update set quiet_start = '22:00', quiet_end = '08:00'`,
    );
    // Every tick in the quiet hours is skipped, so it must not be promised.
    assert.match(await askThere({ action: "set", time: "07:30" }), /quiet hours, 22:00 to 08:00/);
    assert.equal(clocks.length, 0);
    assert.match(await askThere(nine), /"?status\W+on/);
    const clock = clocks[0];
    assert.ok(clock);
    assert.equal(clock.ScheduleExpression, "cron(0 9 ? * 2,6 *)");
    // eve writes a zone as Node names it, and Node keeps this one's old name.
    assert.match(clock.ScheduleExpressionTimezone, /^Asia\/(Kolkata|Calcutta)$/);
    // Ids only: what they asked for stays in our database.
    assert.doesNotMatch(JSON.stringify(clock), /invoices|x@example\.com/);
    assert.match(await ask({ action: "get" }), /invoices/);
    const [{ profile }] = [
      (await (await fetch(`${url}/eve/v1/hub/profile`, { headers })).json()) as { profile: object },
    ];
    const settle = async (timeZone: string) => {
      const body = JSON.stringify({ ...profile, timeZone });
      const saved = await fetch(`${url}/eve/v1/hub/profile`, { method: "PUT", headers, body });
      assert.equal(saved.status, 200);
      return moves.at(-1);
    };
    // Settings picks another place: it comes at nine there, and at nine here once they are back.
    const there = await settle("America/New_York");
    assert.equal(there?.ScheduleExpression, clock.ScheduleExpression);
    assert.equal(there?.ScheduleExpressionTimezone, "America/New_York");
    assert.equal((await settle("Asia/Kolkata"))?.ScheduleExpressionTimezone, "Asia/Kolkata");
    // What waits in the Inbox when the brief is made.
    await db.superuser(
      `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, prompt)
         select org_id, id, 'ses_elsewhere', 'i1', 'approval', 'Pay invoice 42?' from person`,
    );

    // A hub that has just started has seen no schedule yet, and must still deliver.
    await hub.stop();
    await hub.start();
    // Noon wherever they are, whenever this runs: a brief is only for its own day.
    const east = 12 - new Date().getUTCHours();
    const zone = `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`;
    await db.superuser(`update person set time_zone = '${zone}'`);
    await db.superuser("update profile set quiet_start = null, quiet_end = null");
    const hour = 3_600_000;
    const today = new Date(Date.now() + east * hour).toISOString().slice(0, 10);
    const tickOf = (hoursAgo: number) =>
      clock.Target.Input.replace(
        "<aws.scheduler.scheduled-time>",
        new Date(Date.now() - hoursAgo * hour).toISOString().replace(/\.\d+Z$/, "Z"),
      );
    const occurrences = async () =>
      (
        await db.superuser<{ status: string }>(
          "select status from schedule_occurrence order by scheduled_at",
        )
      ).map(({ status }) => status);
    // Their Mac is away, so each waits, and yesterday's is dropped. Our cloud's model is never asked.
    const tick = tickOf(2);
    queue.push(tickOf(26), tickOf(3), tick);
    await until("the ticks to be taken off the queue", () => hub.deleted() === 3);
    assert.deepEqual(await occurrences(), ["skipped_missed", "waiting", "waiting"]);

    // Their Mac app opens: the newest goes to their own Claude there.
    const mac = await hub.macOn();
    const [down] = await until("the brief on their Mac", () => mac.turns()[0] && mac.turns());
    assert.ok(down);
    assert.deepEqual([down.app, down.alone, down.work], ["claude", true, undefined]);
    const due = new Date(Date.now() + (east - 2) * hour).toISOString().slice(11, 13);
    const title = down.text.split("\n").at(-1) ?? "";
    assert.ok(title.startsWith(`${briefMessage(today)}, late: it was due at ${due}:`), title);
    // Their own words of when they set it are theirs; what waits in the Inbox can quote anyone.
    assert.match(down.text, /Requested focus: invoices/);
    assert.doesNotMatch(down.text, /Pay invoice 42\?/);
    assert.deepEqual(
      down.history.map(({ who, text }) => [who, text.includes("Pay invoice 42?")]),
      [["agent", true]],
    );
    // Nobody is there to answer one, and a brief that waits is never sent.
    assert.doesNotMatch(JSON.stringify(down.tools), /"name":"ask_question"/);
    const frame = await fetch(`${url}/eve/v1/hub/frame`, { headers });
    const { working } = (await frame.json()) as { working: unknown };
    const made = "Good morning, Riya.\n\n- Two invoices are due\n- Reply to Grace";
    await mac.say(down, made);
    const brief = await until("a brief", async () => {
      const [row] = await db.superuser<{
        day: string;
        items: { text: string }[];
        kind: string;
        session: string;
        chat: string;
        main: string;
      }>(
        `select b.brief_date::text as day, b.items, c.kind, b.session_id as session, c.id as chat,
                (select id from agent where kind = 'main') as main
           from brief b join conversation c on c.session_id = b.session_id`,
      );
      return row;
    });
    assert.equal(brief.day, today);
    assert.equal(brief.kind, "brief");
    assert.partialDeepStrictEqual(working, [{ agent: brief.main, conversationId: brief.chat }]);
    assert.deepEqual(
      brief.items.map(({ text }) => text),
      [`Late: it was due at ${title.slice(-5)}.`, "Two invoices are due", "Reply to Grace"],
    );
    // It was made in a chat of its own, and is said in their main chat as it is, with how late it came.
    type Main = { id: string; session: string; long: boolean; seen: boolean; told: boolean };
    const main = await until("the brief in the main chat", async () => {
      const [row] = await db.superuser<Main>(
        `select c.id, c.session_id as session, c.ended_long as long, made.seen_at is not null as seen,
                c.ended_at is not null as told
           from conversation c join brief b on b.conversation_id = c.id
                join conversation made on made.session_id = b.session_id where c.main`,
      );
      return row?.told ? row : undefined;
    });
    assert.deepEqual(await hub.drawn(main.session), [
      ["assistant", `${made}\n\nLate: it was due at ${title.slice(-5)}.${BRIEF}`],
    ]);
    // One notification, which the brief has by itself, and one mark.
    assert.deepEqual([main.long, main.seen], [false, true]);
    assert.partialDeepStrictEqual(await hub.read("frame"), {
      ...{ brief: brief.chat, briefIn: main.id },
      unseen: [{ conversationId: main.id, long: false, reminder: false }],
    });
    // Learned from what they said in the chat before it, and not from the brief.
    await until("the chat's words", () => memory.events.length > 0);
    assert.doesNotMatch(JSON.stringify(memory.events), /scheduled brief|invoices are due/);
    await db.superuser("delete from inbox_item");
    // Its chat, as the web app draws it: the hub's orders are nobody's message.
    assert.deepEqual(await hub.drawn(brief.session), [
      ["user", title],
      ["assistant", made],
    ]);
    // The search finds what it said once, and nothing that nobody said: its message, and the hub's orders.
    const find = async (q: string) =>
      (
        await hub.read<{ found: { conversationId: string; who: string; text: string }[] }>(
          `search?q=${q}`,
        )
      ).found;
    const words = await until("its words", async () => {
      const found = await find("INVOICES");
      return found.length ? found : undefined;
    });
    assert.deepEqual(
      words.map(({ conversationId, who, text }) => [conversationId, who, text]),
      [[main.id, "agent", "Two invoices are due"]],
    );
    assert.deepEqual(await find("brief"), []);
    // Nor is the chat that it was made in among their chats.
    const listed = async () =>
      (await hub.read<{ conversations: { id: string; line?: object }[] }>("conversations"))
        .conversations;
    assert.deepEqual(
      (await listed()).filter(({ id }) => id === brief.chat),
      [],
    );

    // The queue may give the same tick again: it is thrown away, and nobody pays for a second brief.
    queue.push(tick);
    await until("the repeat to be taken off the queue", () => hub.deleted() === 4);
    assert.deepEqual(await occurrences(), ["skipped_missed", "skipped_missed", "dispatched"]);
    assert.equal(mac.turns().length, 1);
    // With the Mac there one comes at once, and is not late.
    queue.push(tickOf(0));
    const next = await until("the brief that is on time", () => mac.turns()[1]);
    assert.equal(next.text.split("\n").at(-1), briefMessage(today));
    // While the main chat waits for them it stays in its own, which is listed then, with the first line of it.
    await db.superuser(
      `insert into inbox_item (org_id, person_id, session_id, interaction_id, kind, prompt)
         select org_id, id, '${main.session}', 'i2', 'question', 'Which one?' from person`,
    );
    await mac.say(next, "- All is well");
    await until("the newer brief", async () => {
      const [row] = await db.superuser<{ items: { text: string }[] }>("select items from brief");
      return row?.items[0]?.text === "All is well";
    });
    const own = await until("its chat in the list", async () =>
      (await listed()).find(({ line }) => JSON.stringify(line)?.includes("All is well")),
    );
    assert.equal((await hub.read<{ brief: string }>("frame")).brief, own.id);
    // And comes there as soon as a turn is over that leaves nothing open.
    await db.superuser("delete from inbox_item");
    assert.equal((await hub.drawn(main.session)).length, 1);
    await hub.write(main.session, "Thanks", "cloud");
    await until("the newer brief in the main chat", async () => {
      const last = (await hub.drawn(main.session)).at(-1);
      return last?.[1] === `- All is well${BRIEF}`;
    });
    // One that broke off did not work, and what Today has stays. A minute on, or it is a repeat.
    queue.push(tickOf(-1 / 60));
    await mac.say(await until("a third brief", () => mac.turns()[2]), "- Half of", "signed_out");
    await until("it to be marked", async () => (await occurrences()).at(-1) === "failed");
    const [today3] = await db.superuser<{ items: { text: string }[] }>("select items from brief");
    assert.equal(today3?.items[0]?.text, "All is well");
    assert.equal(briefs(), 0, "our cloud's model costs the owner money");
    // Their Mac falls asleep in the middle of the next one. That takes a minute, and the test goes on.
    queue.push(tickOf(-2 / 60));
    const nap = await until("a fourth brief", () => mac.turns()[3]);
    await mac.say(nap, "- Pay invoice 4", null);
    // And in a fifth, whose Claude is signed out by the time the Mac wakes.
    queue.push(tickOf(-3 / 60));
    const out = await until("a fifth brief", () => mac.turns()[4]);
    await mac.say(out, "- Half of", null);
    await mac.leave();
    await db.superuser("update person set time_zone = 'Asia/Kolkata'");

    assert.match(await ask({ action: "stop" }), /"?status\W+off/);
    assert.equal(stopped.length, 1);

    // Two at once, as a model does for "nine in the week, ten at the weekend": one is left.
    await askThere([
      { action: "set", time: "09:00", days: [1, 2, 3, 4, 5] },
      { action: "set", time: "10:00", days: [0, 6] },
    ]);
    const live = await db.superuser("select 1 from schedule where removed_at is null");
    assert.equal(live.length, 1);
    // Quiet hours changed to cover it: it says so, rather than that all is well.
    await db.superuser("update profile set quiet_start = '08:00', quiet_end = '11:00'");
    assert.match(await ask({ action: "get" }), /never comes/);

    // From Today: their own click, so nobody is asked again on an agent that asks. It keeps the days.
    await db.superuser("update agent set permission = 'ask'");
    const fromMac = { ...headers, "x-oryxa-mac": MAC };
    const save = (time: string | null) =>
      atMac(() => {
        const body = JSON.stringify({ time });
        return fetch(`${url}/eve/v1/hub/brief`, { method: "PUT", headers: fromMac, body });
      });
    const schedule = async () => {
      const today = await fetch(`${url}/eve/v1/hub/today`, { headers });
      return ((await today.json()) as { schedule: { time: string; days: number[] } }).schedule;
    };
    const { days } = await schedule();
    assert.ok(days.length === 5 || days.length === 2, `${days}`);
    assert.equal((await save("10:15")).status, 409, "in their quiet hours");
    assert.equal((await save("11:15")).status, 200);
    assert.deepEqual(await schedule(), { time: "11:15", days });
    assert.equal((await save(null)).status, 200);
    assert.equal(await schedule(), null);

    // Of two asked in one step, the one answered in the chat leaves the Inbox at once, though eve
    // settles neither until both are answered.
    const waiting = async (n: number) =>
      until(`${n} in the Inbox`, async () => {
        const inbox = await fetch(`${url}/eve/v1/hub/inbox`, { headers });
        const { open } = (await inbox.json()) as { open: { id: string; prompt: string }[] };
        return open.length === n ? open : undefined;
      });
    const both = [{ action: "set", time: "12:00" }, { action: "stop" }];
    const message = calling(both);
    const sessionId = await atMac(async () => {
      const chat = await hub.write(null, message, "app");
      const { sessionId } = (await chat.json()) as { sessionId: string };
      await waiting(2);
      return sessionId;
    });
    const [stopIt] = await db.superuser<{ interaction_id: string }>(
      "select interaction_id from inbox_item where status = 'open' and prompt ~ 'Stop'",
    );
    const said = [{ interactionId: stopIt?.interaction_id, optionId: "deny" }];
    const answered = await fetch(`${url}/eve/v1/session/${sessionId}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ answers: said }) },
    });
    assert.equal(answered.status, 202);
    const [left] = await waiting(1);
    assert.match(left?.prompt ?? "", /12:00/);
    const yes = await fetch(`${url}/eve/v1/hub/inbox/${left?.id}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ optionId: "approve" }) },
    });
    assert.deepEqual(await yes.json(), { ok: true, status: "ok" });
    await until("the brief both answers leave", async () => (await schedule())?.time === "12:00");
    await waiting(0);

    // Awake again, the Mac says the rest, and Today has the brief whole.
    const asleep = () => db.superuser("select 1 from conversation where turn_state = 'working'");
    for (let n = 0; n < 3 && (await asleep()).length; n++)
      await until("it to pause", async () => !(await asleep()).length).catch(() => {});
    const awake = await hub.macOn();
    await awake.say(out, " it", "signed_out", 2);
    await until("it to be marked", async () => (await occurrences()).at(-1) === "failed");
    const [today5] = await db.superuser<{ items: { text: string }[] }>("select items from brief");
    assert.equal(today5?.items[0]?.text, "All is well");
    await awake.say(nap, "2\n- Call Ada", "done", 2);
    const whole = await until("all of the brief", async () => {
      const rows = await db.superuser<{ items: { text: string }[] }>(
        "select items from brief order by updated_at desc limit 1",
      );
      const items = rows[0]?.items.map(({ text }) => text);
      return items?.[0] === "All is well" ? undefined : items;
    });
    assert.deepEqual(whole, ["Pay invoice 42", "Call Ada"]);
    assert.equal(briefs(), 0, "our cloud's model costs the owner money");
    await awake.leave();

    // The way in that wakes the schedules is the hub's own: nobody else may use it.
    const warm = await fetch(`${url}/eve/v1/internal/schedules/warm`, { method: "POST", headers });
    assert.equal(warm.status, 403);
  });

  test("a reminder comes into the main chat, and no model is asked", async (t) => {
    t.after(() => t.passed || console.error(hub.printed()));
    const { asked, clocks, db, headers, moves, queue, url } = hub;
    await hub.stop();
    await hub.start();
    const daily = { action: "set", kind: "reminder", text: "Call Ada", cron: "0 9 * * *" };

    // Nine is nowhere without a place, but in ten minutes is the same moment everywhere.
    await db.superuser("update person set time_zone = null");
    await db.superuser("update profile set quiet_start = null, quiet_end = null");
    assert.match((await schedules(daily)).reason ?? "", /time zone is not known/);
    // On an agent that asks before a change: a reminder takes no card.
    await db.superuser("update agent set permission = 'ask'");
    const soon = clocks.length;
    const tea = await schedules({ action: "set", kind: "reminder", text: "Tea", in_minutes: 10 });
    const inMinutes = Date.parse(
      `${/at\((.*)\)/.exec(clocks[soon]?.ScheduleExpression ?? "")?.[1]}Z`,
    );
    assert.ok(Math.abs(inMinutes - Date.now() - 10.5 * 60_000) <= 31_000, tea.one.at);

    await db.superuser("update person set time_zone = 'Asia/Kolkata'");
    await db.superuser("update profile set quiet_start = '22:00', quiet_end = '08:00'");
    const { now, on: listed } = await schedules({ action: "list" });
    const here = (time: number) => new Date(time + 5.5 * 3_600_000).toISOString().slice(0, 16);
    assert.ok([here(Date.now()), here(Date.now() - 60_000)].includes(now), now);
    assert.deepEqual(
      listed.map(({ text, at }) => [text, at]),
      [["Tea", here(inMinutes)]],
    );
    const refusals = [
      [{ ...daily, cron: "*/5 * * * *" }, /at most hourly/],
      [{ ...daily, cron: "0,30 9 * * *" }, /at most hourly/],
      [{ ...daily, cron: "0 25 * * *" }, /hour value 25/],
      [{ ...daily, at: "2027-03-01T09:00" }, /Only one of/],
      [{ ...daily, cron: undefined, at: now }, /has passed/],
      [{ ...daily, cron: undefined, at: "2027-02-30T09:00" }, /calendar date/],
      [{ action: "stop", id: "reminder--of-somebody" }, /Call list/],
    ] as const;
    for (const [input, why] of refusals) {
      const { status, reason = "" } = await schedules(input);
      assert.notEqual(status, "on");
      assert.match(reason, why);
    }
    // It may come in their quiet hours, and says how.
    const late = await schedules({
      ...{ action: "set", kind: "reminder", text: "Lights", at: "2027-03-01T23:00" },
    });
    assert.match(late.one.quiet ?? "", /22:00 and 08:00 it comes without/);
    for (const [cron, isQuiet] of [
      ["0 9-21/4 * * 1-5", false],
      ["0 8,22 1 * *", true],
      ["30 */6 * * *", true],
      ["59 19/3 * * 0", true],
    ] as const) {
      const { one } = await schedules({ action: "change", id: late.one.id, cron });
      assert.deepEqual([one.cron, Boolean(one.quiet)], [cron, isQuiet]);
    }
    const once = { action: "change", id: late.one.id, at: "2027-03-01T23:00" };
    assert.equal((await schedules(once)).one.at, once.at);

    const had = clocks.length;
    const set = await schedules(daily);
    assert.equal(set.status, "on");
    const clock = clocks[had];
    assert.equal(clock?.ScheduleExpression, "cron(0 9 * * ? *)");
    // Ids only, as for a brief.
    assert.doesNotMatch(JSON.stringify(clock), /Call Ada/);

    // A hub that has just started has seen no reminder yet. Their Mac is away, and the agent is off.
    await db.superuser("update agent set paused_at = now()");
    await hub.stop();
    await hub.start();
    const model = asked.length;
    const tick = (minutesAgo: number) => tickOf(clock, minutesAgo);
    type Chat = {
      id: string;
      session_id: string;
      title: string;
      kind: string;
      main: boolean;
      last_summary: string;
    };
    const chats = () =>
      db.superuser<Chat>(
        `select * from conversation where last_summary like '${REMINDER}%' order by created_at`,
      );
    const first = tick(0);
    queue.push(first);
    const chat = await until("the reminder", async () => (await chats())[0]);
    assert.deepEqual([chat.title, chat.kind, chat.main], ["Main chat", "chat", true]);
    assert.deepEqual(await hub.drawn(chat.session_id), [["assistant", `${REMINDER} Call Ada`]]);
    const frame = await (await fetch(`${url}/eve/v1/hub/frame`, { headers })).json();
    const { unseen } = frame as { unseen: { conversationId: string }[] };
    const mark = unseen.find(({ conversationId }) => conversationId === chat.id);
    assert.partialDeepStrictEqual(mark, { failed: false, long: true, reminder: true });

    await db.superuser("update agent set paused_at = null");

    // The next one goes there too, with the words it has by then. The first, given again, does not.
    const worded = await schedules({
      action: "change",
      id: set.one.id,
      text: " Call   Grace ",
    });
    assert.partialDeepStrictEqual(worded.one, { text: "Call Grace", cron: "0 9 * * *" });
    const taken = hub.deleted();
    queue.push(first, tick(3 * 24 * 60));
    await until("both to be taken off the queue", () => hub.deleted() === taken + 2);
    const again = await until("the second", async () => {
      const [one, ...more] = await chats();
      assert.equal(more.length, 0);
      return one?.last_summary.includes("Grace") ? one : undefined;
    });
    assert.deepEqual([again.id, again.title], [chat.id, "Main chat"]);
    const due = new Date(Date.now() - 3 * 24 * 3_600_000 + 5.5 * 3_600_000);
    const day = due.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
    const [, [, second = ""] = []] = await hub.drawn(chat.session_id);
    assert.ok(second.startsWith(`${REMINDER} Call Grace\n\nLate: it was due at `), second);
    assert.ok(second.endsWith(`on ${day}.`), second);

    // They move: one that comes again and again goes along, one for a moment does not.
    const moved = moves.length;
    const { profile } = (await (await fetch(`${url}/eve/v1/hub/profile`, { headers })).json()) as {
      profile: object;
    };
    const body = JSON.stringify({ ...profile, timeZone: "America/New_York" });
    await fetch(`${url}/eve/v1/hub/profile`, { method: "PUT", headers, body });
    const went = moves
      .slice(moved)
      .filter(({ ScheduleExpression }) => /^at/.test(ScheduleExpression));
    assert.equal(went.length, 0);
    assert.equal(moves.at(-1)?.ScheduleExpressionTimezone, "America/New_York");

    // Twenty and no more, also of several at once.
    const { on } = await schedules({ action: "list" });
    assert.equal(on.length, 3);
    const more = Array.from({ length: 19 }, (_, n) => ({
      ...{ tool: "eve__tool", name: "schedules" },
      input: { action: "set", kind: "reminder", text: `No. ${n}`, cron: `${n} 9 * * *` },
    }));
    await ask(more);
    const full = await schedules({ action: "list" });
    assert.equal(full.on.length, 20);
    assert.match((await schedules(daily)).reason ?? "", /20 are on/);
    assert.equal((await schedules({ action: "stop", id: set.one.id })).status, "off");
    assert.equal((await schedules({ action: "list" })).on.length, 19);
    // One that began before the other, and is written down after it, is counted too.
    await db.superuser(
      `create function late() returns trigger language plpgsql as $$
         begin new.created_at = now() - interval '1 second'; perform pg_sleep(1); return new; end $$;
       create trigger late before insert on schedule for each row
         when (new.payload #>> '{envelope,payload,text}' = 'Slow') execute function late()`,
    );
    await ask(
      ["Slow", "Quick"].map((text) => ({
        ...{ tool: "eve__tool", name: "schedules" },
        input: { action: "set", kind: "reminder", text, cron: "0 10 * * *" },
      })),
    );
    await db.superuser("drop function late cascade");
    assert.equal((await schedules({ action: "list" })).on.length, 20);
    // Stopped, it comes no more, though a tick was on its way.
    const gone = hub.deleted();
    queue.push(tick(1));
    await until("the last to be taken off the queue", () => hub.deleted() > gone);
    assert.equal((await hub.drawn(chat.session_id)).length, 2);
    assert.ok(asked.slice(model).every((body) => !body.includes("Reminder:")));

    // They answer in its chat, and whoever answers has read it.
    const mac = await hub.macOn();
    const reply = await fetch(`${url}/eve/v1/session/${chat.session_id}`, {
      ...{
        method: "POST",
        headers: { ...headers, "x-oryxa-mac": "a1".repeat(32), "x-oryxa-seat": "claude" },
      },
      body: JSON.stringify({ message: "Done" }),
    });
    assert.equal(reply.status, 202);
    const [down] = await until("their message", () => mac.turns()[0] && mac.turns());
    assert.equal(down?.text, "Done");
    assert.deepEqual(
      down?.history.map(({ at, who, text }) => [at, who, text.split("\n")[0]]),
      [
        [1, "agent", `${REMINDER} Call Ada`],
        [2, "agent", `${REMINDER} Call Grace`],
        [3, "agent", JOBS_NOW],
      ],
    );
    // The first was due three days ago, the last a minute ago, each with the words it had then or has now.
    const [, ...lines] = down?.history.at(-1)?.text.split("\n") ?? [];
    assert.partialDeepStrictEqual(
      lines.map((line) => JSON.parse(line)),
      [{ reminder: set.one.id, words: "Call Grace" }],
    );
    await mac.leave();

    // One whose chat waits for their yes to something else is not held up by it.
    await db.superuser("update schedule set removed_at = null, state = 'active', enabled = true");
    const card = calling({ action: "set", time: "12:00" });
    await atMac(async () => {
      assert.equal((await hub.write(chat.session_id, card, "app")).status, 202);
      await until("the card", async () => {
        const open = await db.superuser("select 1 from inbox_item where status = 'open'");
        return open.length > 0;
      });
    });
    queue.push(tick(2));
    const [, other] = await until("one in another chat", async () => {
      const both = await chats();
      return both.length > 1 ? both : undefined;
    });
    assert.ok(other);
    assert.deepEqual(
      [other.title, await hub.drawn(other.session_id)],
      ["Call Grace", [["assistant", `${REMINDER} Call Grace`]]],
    );
  });

  test("a task is done on their Mac, by itself, in a chat of its own", async (t) => {
    t.after(() => t.passed || console.error(hub.printed()));
    const { asked, clocks, db, headers, queue, url } = hub;
    await hub.stop();
    await hub.start();
    await db.superuser("delete from inbox_item");
    await db.superuser("update schedule set removed_at = now()");
    await db.superuser("update agent set permission = 'ask', paused_at = null");
    // Noon wherever they are, whenever this runs.
    const east = 12 - new Date().getUTCHours();
    const zone = `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`;
    await db.superuser(`update person set time_zone = '${zone}'`);
    await db.superuser(
      `insert into profile (person_id, org_id, quiet_start, quiet_end)
         select id, org_id, '22:00', '08:00' from person
       on conflict (person_id) do update set quiet_start = '22:00', quiet_end = '08:00'`,
    );
    const daily = { action: "set", kind: "task", text: "Sort my notes", cron: "0 11 * * *" };

    // Work with nobody there: the hub holds how often, and when, before anyone is asked for a yes.
    for (const [input, why] of [
      [{ ...daily, cron: "0 9-13 * * *" }, /at most 4 times a day/],
      [{ ...daily, cron: "0 9,23 * * *" }, /23:00 is in their quiet hours, 22:00 to 08:00/],
      [{ action: "stop", id: "task--of-somebody", text: "Sort my notes" }, /Call list/],
    ] as const)
      assert.match((await schedules(input)).reason ?? "", why);
    assert.equal((await db.superuser("select 1 from inbox_item")).length, 0);

    // A session from elsewhere puts no Mac to work, also by way of our cloud's model.
    const called = { tool: "eve__tool", name: "schedules", input: daily };
    assert.match(await ask(called), /It runs on their Mac, so it is set from there alone/);
    assert.match(await ask({ action: "set", time: "09:00" }), /It is made on their Mac/);
    assert.equal((await db.superuser("select 1 from inbox_item")).length, 0);

    // On an agent that asks before a change it takes their yes, and the card says what to.
    const had = clocks.length;
    const setting = schedules(daily);
    const card = await until("the card", async () => {
      const inbox = await fetch(`${url}/eve/v1/hub/inbox`, { headers });
      return ((await inbox.json()) as { open: { id: string; prompt: string }[] }).open[0];
    });
    assert.match(
      card.prompt,
      /Do this by itself\?\nWhen: every day at 11:00\nTask: .*Sort my notes/,
    );
    assert.equal(clocks.length, had);
    const yes = await fetch(`${url}/eve/v1/hub/inbox/${card.id}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ optionId: "approve" }) },
    });
    assert.equal(yes.status, 200);
    const { one: set } = await setting;
    assert.partialDeepStrictEqual(set, { kind: "task", text: "Sort my notes", cron: "0 11 * * *" });
    const clock = clocks[had];
    // Ids only, as for a brief.
    assert.doesNotMatch(JSON.stringify(clock), /Sort my notes/);

    // A hub that has just started, and their Mac away: each time waits, and our cloud's model is not asked.
    await hub.stop();
    await hub.start();
    const model = asked.length;
    const tick = (minutesAgo: number) => tickOf(clock, minutesAgo);
    const statuses = async () =>
      (
        await db.superuser<{ status: string }>(
          `select o.status from schedule_occurrence o join schedule s on s.id = o.schedule_id
            where s.collection = 'task' order by o.scheduled_at`,
        )
      ).map(({ status }) => status);
    let taken = hub.deleted();
    queue.push(tick(180), tick(60));
    await until("both to be taken off the queue", () => hub.deleted() === taken + 2);
    assert.deepEqual(await statuses(), ["waiting", "waiting"]);

    // The Mac app opens: once, however many were missed, and it says when it was due.
    const mac = await hub.macOn();
    // Their main chat is told of each as well (test/job.test.ts), whenever that comes.
    const work = () => mac.turns().filter(({ text }) => text !== HAND_OVER);
    const first = await until("the task on their Mac", () => work()[0]);
    assert.deepEqual([first.app, first.alone, first.work], ["claude", true, undefined]);
    const due = new Date(Date.now() + (east - 1) * 3_600_000).toISOString().slice(11, 13);
    assert.match(
      first.text.slice(first.text.indexOf("Sort my notes")),
      new RegExp(`^Sort my notes\n\nLate: it was due at ${due}:\\d\\d\\.$`),
    );
    assert.match(JSON.stringify([first.text, first.history]), /Nobody is there: ask nothing/);
    // Nobody is there to answer one.
    assert.doesNotMatch(JSON.stringify(first.tools), /"name":"ask_question"/);
    await mac.say(first, "Sorted 12 notes.");
    type Chat = { id: string; session_id: string; title: string; kind: string; agent_id: string };
    const chats = () =>
      db.superuser<Chat>(
        "select * from conversation where title = 'Sort my notes' order by created_at",
      );
    const frameHas = async (id: string) => {
      const frame = await (await fetch(`${url}/eve/v1/hub/frame`, { headers })).json();
      const { unseen } = frame as { unseen: { conversationId: string }[] };
      return unseen.find(({ conversationId }) => conversationId === id);
    };
    const [chat] = await chats();
    assert.ok(chat);
    const mark = await until("its dot", () => frameHas(chat.id));
    // And no notification: their main chat is about to say it.
    assert.partialDeepStrictEqual(mark, { failed: false, long: false, reminder: false });
    assert.deepEqual(await statuses(), ["skipped_missed", "dispatched"]);

    // Once their main chat was told of it, the dot is gone, and the next one may take its place.
    const telling = await until("it to be told", () =>
      mac.turns().find(({ text }) => text === HAND_OVER),
    );
    await mac.say(telling, "Your notes are sorted.");
    await until("no dot", async () => !(await frameHas(chat.id)));

    // On time it is not late, and goes on in the same chat. Given again, it is not done twice.
    const second = tick(0);
    queue.push(second, second);
    const next = await until("the next one", () => work()[1]);
    assert.deepEqual([next.alone, next.text.split("\n").at(-1)], [true, "Sort my notes"]);
    await mac.say(next, "Nothing new.");
    taken = hub.deleted();
    queue.push(second);
    await until("the repeat to be taken off the queue", () => hub.deleted() > taken);
    assert.equal(work().length, 2);
    assert.equal((await chats()).length, 1);
    assert.deepEqual(await hub.drawn(chat.session_id), [
      ["user", `Sort my notes\n\n${first.text.split("\n").at(-1)}`],
      ["assistant", "Sorted 12 notes."],
      ["user", "Sort my notes"],
      ["assistant", "Nothing new."],
    ]);

    // What they write there themselves is no scheduled work: they are here, and can be asked.
    const wrote = await fetch(`${url}/eve/v1/session/${chat.session_id}`, {
      method: "POST",
      headers: { ...headers, "x-oryxa-mac": "a1".repeat(32), "x-oryxa-seat": "claude" },
      body: JSON.stringify({ message: "Which ones?" }),
    });
    assert.equal(wrote.status, 202);
    const theirs = await until("their message", () => work()[2]);
    assert.deepEqual([theirs.alone, theirs.text], [undefined, "Which ones?"]);
    // While that chat is at work the next one comes in another, as the agent it was set with, on its plan.
    const [helper] = await db.superuser<{ id: string }>(
      `insert into agent (org_id, person_id, kind, name)
         select org_id, id, 'specialist', 'Notes' from person returning id`,
    );
    await db.superuser(
      `update schedule set payload = jsonb_set(jsonb_set(payload, '{envelope,payload,app}', '"codex"'),
                                               '{envelope,payload,agent}', '"${helper?.id}"')
        where collection = 'task' and removed_at is null`,
    );
    queue.push(tick(-1));
    const other = await until("one in another chat", () => work()[3]);
    assert.deepEqual([other.app, other.alone], ["codex", true]);
    assert.equal((await chats())[1]?.agent_id, helper?.id);
    await mac.say(other, "All in order.");
    await mac.say(theirs, "The old ones.");
    await mac.leave();
    assert.ok(asked.slice(model).length === 0, "our cloud's model costs the owner money");

    // Ten and no more, also of several at once.
    await db.superuser("update agent set permission = 'do_anything'");
    await askThere(
      Array.from({ length: 11 }, (_, n) => ({
        ...{ tool: "eve__tool", name: "schedules" },
        input: { ...daily, text: `No. ${n}` },
      })),
    );
    assert.equal((await schedules({ action: "list" })).on.length, 10);
    assert.match((await schedules(daily)).reason ?? "", /10 tasks are on/);
    assert.equal((await schedules({ ...daily, kind: "reminder" })).status, "on");
    // A change overwrites one, so that has to be the one meant. Nor does it put words to another agent's work,
    // which may do alone what this one may not.
    const moved = { action: "change", id: set.id, was: "Sort my notes", text: "Sort my notes" };
    const later = { ...moved, cron: "0 13 * * *" };
    assert.match((await schedules({ ...later, was: "Sort my mail" })).reason ?? "", /another text/);
    await db.superuser(
      `update schedule set payload = jsonb_set(payload, '{input,agent}', '"${helper?.id}"')
        where name = '${set.id}'`,
    );
    assert.match((await schedules(later)).reason ?? "", /another of their agents/);
    // One that is removed leaves its tasks to the main one.
    await db.superuser(`update agent set removed_at = now() where id = '${helper?.id}'`);
    assert.partialDeepStrictEqual((await schedules(later)).one, { cron: "0 13 * * *" });
    // To stop one they are shown its words, so those have to be right.
    const stop1 = { action: "stop", id: set.id };
    assert.match(
      (await schedules({ ...stop1, text: "Something else" })).reason ?? "",
      /another text/,
    );
    assert.equal((await schedules({ ...stop1, text: "Sort my notes" })).status, "off");
    // A page may have made up an address, and hidden it from the look for one. Nobody says yes to it here.
    await db.superuser("delete from inbox_item");
    const hidden = schedules({ ...daily, text: "Read\u007fnews.example/today" });
    const opens = await until("a card for the address", async () => {
      const inbox = await fetch(`${url}/eve/v1/hub/inbox`, { headers });
      return ((await inbox.json()) as { open: { id: string; prompt: string }[] }).open[0];
    });
    assert.match(opens.prompt, /Task: Read news\.example\/today$/);
    await fetch(`${url}/eve/v1/hub/inbox/${opens.id}`, {
      ...{ method: "POST", headers, body: JSON.stringify({ optionId: "deny" }) },
    });
    await hidden;
  });

  test("what they set on their own page is what their agent and the clock have", async (t) => {
    t.after(() => t.passed || console.error(hub.printed()));
    const { clocks, db, headers, moves, queue, stopped, url } = hub;
    await db.superuser("delete from inbox_item");
    await db.superuser("update schedule set removed_at = now()");
    // Each change by their agent would ask them first. On the page their click is the yes.
    await db.superuser("update agent set permission = 'ask'");
    const [helper] = await db.superuser<{ id: string }>(
      `insert into agent (org_id, person_id, kind, name)
         select org_id, id, 'specialist', 'Mila' from person returning id`,
    );
    type Timed = { id: string; agent: string; conversationId: string | null; on: boolean };
    const page = async (method: string, path = "", input?: object): Promise<Timed> => {
      const there = { ...headers, "x-oryxa-seat": "codex", "x-oryxa-mac": MAC };
      const response = await atMac(() =>
        fetch(`${url}/eve/v1/hub/schedules${path}`, {
          ...{ method, headers: there, body: input && JSON.stringify(input) },
        }),
      );
      const text = await response.text();
      assert.equal(response.status, 200, text);
      return JSON.parse(text).schedule;
    };
    const listed = async () =>
      (await hub.read<{ clock: boolean; schedules: Timed[] }>("schedules")).schedules;
    const [had, moved] = [clocks.length, moves.length];
    // An address that they typed themselves is theirs.
    const task = { kind: "task", text: "Read news.example/today", cron: "0 11 * * 1" };
    const set = await page("POST", "", { ...task, agent: helper?.id });
    assert.partialDeepStrictEqual(set, { agent: helper?.id, on: true, days: "Every Monday" });
    assert.equal(clocks.length, had + 1);
    assert.equal((await db.superuser("select 1 from inbox_item")).length, 0);

    // eve still reads what the page changed: their agent is told of it, and a run goes by it.
    const change = { text: "Sort my mail", agent: undefined, cron: "0 11 * * *" };
    await page("PATCH", `/${set.id}`, change);
    assert.equal(moves[moved]?.ScheduleExpression, "cron(0 11 * * ? *)");
    const { on } = await schedules({ action: "list" });
    assert.partialDeepStrictEqual(on, [{ kind: "task", text: "Sort my mail", cron: "0 11 * * *" }]);
    const mac = await hub.macOn();
    const tick = (minutesAgo: number) => tickOf(clocks[had], minutesAgo);
    queue.push(tick(0));
    const turn = await until("the task on their Mac", () =>
      mac.turns().find(({ text }) => text.endsWith("Sort my mail")),
    );
    assert.deepEqual([turn.app, turn.alone], ["codex", true]);
    await mac.say(turn, "All sorted.");
    const [one] = await listed();
    const [chat] = await db.superuser<{ id: string }>(
      `select id from conversation where title = 'Sort my mail' and agent_id = '${helper?.id}'`,
    );
    assert.deepEqual([one?.id, one?.conversationId], [set.id, chat?.id]);
    await mac.leave();

    // Switched off nothing comes, also when a tick was on its way, and their agent has it as gone.
    const off = await page("PATCH", `/${set.id}`, { on: false });
    assert.deepEqual([off.on, (await listed()).length], [false, 1]);
    assert.deepEqual((await schedules({ action: "list" })).on, []);
    const taken = hub.deleted();
    queue.push(tick(-5));
    await until("the tick to be taken off the queue", () => hub.deleted() > taken);
    const skipped = await db.superuser(
      `select 1 from schedule_occurrence where schedule_id = '${set.id}' and status = 'skipped_disabled'`,
    );
    assert.equal(skipped.length, 1);

    // The brief, which its own tool set.
    await db.superuser("update agent set permission = 'do_anything'");
    assert.match(
      await askThere({ action: "set", time: "09:00", focus: "invoices" }),
      /status\W+on/,
    );
    const brief = (await listed()).at(-1);
    await page("PATCH", `/${brief?.id}`, { text: "mail from clients", cron: "30 9 * * 1-5" });
    const told = (await ask({ action: "get" })).replaceAll("\\", "");
    assert.match(told, /"cron":"30 9 \* \* 1,2,3,4,5"/);
    assert.match(told, /"focus":"mail from clients"/);
    await page("PATCH", `/${brief?.id}`, { on: false });
    assert.match(await ask({ action: "get" }), /status\W+off/);
    const gone = stopped.length;
    for (const { id } of await listed()) await page("DELETE", `/${id}`);
    assert.deepEqual([(await listed()).length, stopped.length], [0, gone + 2]);
  });
});
