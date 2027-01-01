/// <reference lib="esnext.temporal" />
// What the Home page says of the person's own calendar (agent/lib/calendar.ts): what is next, when they are
// free, and nothing at all rather than a wait or a wrong word.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, mock, test } from "node:test";
import { SESSION_COOKIE, sessions } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { calendarOf, restOfDay } from "#lib/calendar.ts";
import type { CalendarEvent } from "#lib/composio.ts";
import { completeConnect, disconnectApp, startConnect } from "#lib/connections.ts";
import { hubHandlers } from "#lib/hub-routes.ts";
import { startComposioStandIn } from "./composio-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";

describe("the rest of a day", () => {
  const ZONE = "Asia/Kolkata";
  const at = (time: string) =>
    Temporal.PlainDateTime.from(`2026-12-31T${time}`).toZonedDateTime(ZONE);
  const event = (from: string, to: string, more: Partial<CalendarEvent> = {}): CalendarEvent => ({
    summary: `${from} to ${to}`,
    start: { dateTime: at(from).toString({ timeZoneName: "never" }) },
    end: { dateTime: at(to).toString({ timeZoneName: "never" }) },
    ...more,
  });
  const HOURS = { from: "09:00", to: "18:00" };
  const time = (moment = "") =>
    Temporal.Instant.from(moment).toZonedDateTimeISO(ZONE).toPlainTime().toString().slice(0, 5);
  /** What is next, by its title, and when they are free, as they would read it. */
  function rest(
    now: string,
    events: CalendarEvent[],
    hours: Parameters<typeof restOfDay>[2] = HOURS,
  ) {
    const { next, free } = restOfDay(events, at(now), hours);
    return [next?.title, free && `${time(free.at)} to ${time(free.until)}`];
  }

  test("free is the first whole hour in their working hours that nothing takes", () => {
    const [review, lunch] = [event("11:30", "12:30"), event("12:30", "14:00")];
    assert.deepEqual(rest("10:15", []), [undefined, "10:15 to 18:00"]);
    assert.deepEqual(rest("07:00", []), [undefined, "09:00 to 18:00"]);
    assert.deepEqual(rest("10:15", [review]), ["11:30 to 12:30", "10:15 to 11:30"]);
    // One is on, and what is between it and the next is too short.
    const now = event("10:00", "11:00");
    // In any order that the calendar has them.
    assert.deepEqual(rest("10:15", [lunch, review, now]), ["11:30 to 12:30", "14:00 to 18:00"]);
    assert.deepEqual(rest("10:31", [review]), ["11:30 to 12:30", "12:30 to 18:00"]);
    // A short one inside a long one ends nothing.
    const long = event("10:00", "15:00");
    assert.deepEqual(rest("10:15", [long, event("10:30", "10:45")]), [
      "10:30 to 10:45",
      "15:00 to 18:00",
    ]);
    assert.deepEqual(rest("10:15", [event("10:00", "17:30")]), [undefined, undefined]);
    assert.deepEqual(rest("17:30", [event("19:00", "21:00")]), ["19:00 to 21:00", undefined]);
    assert.deepEqual(rest("10:15", [event("19:00", "21:00")]), [
      "19:00 to 21:00",
      "10:15 to 18:00",
    ]);
  });

  test("without working hours nobody knows when they are free", () => {
    for (const hours of [
      { from: null, to: null },
      { from: "09:00", to: null },
      // Over midnight, which today has no end of.
      { from: "22:00", to: "06:00" },
    ])
      assert.deepEqual(rest("10:15", [event("11:30", "12:30")], hours), [
        "11:30 to 12:30",
        undefined,
      ]);
  });

  const mine = (responseStatus: string) => ({ attendees: [{ self: true, responseStatus }] });

  test("nothing is said of free time on a day that an all-day event takes, such as leave", () => {
    const days = (from: string, to: string, more: Partial<CalendarEvent> = {}): CalendarEvent => ({
      ...{ summary: "Leave", start: { date: from }, end: { date: to }, ...more },
    });
    const meeting = event("11:30", "12:30");
    const leave = days("2026-12-31", "2027-01-01");
    // What they go to all the same is still next.
    for (const taken of [
      leave,
      days("2026-12-24", "2027-01-04"),
      { ...leave, ...mine("accepted") },
    ])
      assert.deepEqual(rest("10:15", [taken, meeting]), ["11:30 to 12:30", undefined]);
    for (const none of [
      days("2026-12-30", "2026-12-31"),
      days("2027-01-01", "2027-01-02"),
      { ...leave, transparency: "transparent" },
      { ...leave, eventType: "workingLocation" },
      { ...leave, status: "cancelled" },
      { ...leave, ...mine("declined") },
    ])
      assert.deepEqual(rest("10:15", [none]), [undefined, "10:15 to 18:00"], JSON.stringify(none));
  });

  test("what they declined, and notes on the day, make nobody busy", () => {
    for (const none of [
      event("11:00", "17:00", mine("declined")),
      event("11:00", "17:00", { status: "cancelled" }),
      event("11:00", "17:00", { eventType: "workingLocation" }),
    ])
      assert.deepEqual(rest("10:15", [none]), [undefined, "10:15 to 18:00"]);
    // Somebody else's no is not theirs, and an invitation they have not answered still stands there.
    const others = { attendees: [{ responseStatus: "declined" }] };
    for (const some of [mine("accepted"), mine("needsAction"), others, {}])
      assert.deepEqual(rest("10:15", [event("10:30", "18:00", some)]), [
        "10:30 to 18:00",
        undefined,
      ]);
    // Shown as free, or a mark in time: it is next, and takes no time.
    for (const some of [
      event("11:00", "17:00", { transparency: "transparent" }),
      event("11:00", "11:00"),
    ])
      assert.deepEqual(rest("10:15", [some])[1], "10:15 to 18:00");
  });

  test("a title is one short line", () => {
    const titled = (summary?: string) => rest("10:15", [event("11:00", "12:00", { summary })])[0];
    assert.equal(titled("Review\n\u0007 with  Asha"), "Review with Asha");
    assert.equal(titled("x".repeat(300))?.length, 120);
    for (const none of [undefined, "", " \n"]) assert.equal(titled(none), "(No title)");
  });
});

describe("their own calendar", needsDatabase, () => {
  let db: HubDatabase;
  let standIn: Awaited<ReturnType<typeof startComposioStandIn>>;
  let dir: string;
  const cwd = process.cwd();
  before(async () => {
    db = await freshHubDatabase();
    standIn = await startComposioStandIn();
    // The local event log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "calendar-"));
    process.chdir(dir);
  });
  after(async () => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
    await standIn.close();
    await db.drop();
  });
  afterEach(() => {
    Object.assign(standIn.state, { down: false, slow: 0, data: {} });
    standIn.used.length = 0;
  });

  const LIST = "GOOGLECALENDAR_EVENTS_LIST";
  // Where it is about ten in the morning now, whenever this runs.
  const east = ((10 - new Date().getUTCHours() + 36) % 24) - 12;
  const ZONE = `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`;
  const today = () => Temporal.Now.zonedDateTimeISO(ZONE);
  const moment = (time: string) =>
    new Date(today().withPlainTime(time).epochMilliseconds).toISOString();
  const REVIEW = {
    ...{ kind: "calendar#event", id: "ev1", summary: "Design review", status: "confirmed" },
    ...{ start: { dateTime: moment("13:00") }, end: { dateTime: moment("14:00") } },
  };
  const has = (...items: object[]) => {
    standIn.state.data = { [LIST]: { kind: "calendar#events", items } };
  };

  let people = 0;
  async function someone(app?: "googlecalendar" | "gmail", zone = ZONE): Promise<Person> {
    const person = await personFor("org_01CAL", `user_${++people}`);
    await db.superuser(
      `update person set time_zone = nullif('${zone}', '') where id = '${person.personId}'`,
    );
    await db.superuser(
      `update profile set work_start = '09:00', work_end = '18:00' where person_id = '${person.personId}'`,
    );
    if (app) {
      const { url } = await startConnect(person, app, standIn.settings, WEB);
      await completeConnect(person, standIn.finish(url), standIn.settings);
    }
    return person;
  }
  const look = (person: Person) => calendarOf(person, standIn.settings);
  /** What the hub logged while `work` ran. */
  async function logged(work: () => Promise<unknown>) {
    const log = mock.method(console, "error", () => {});
    try {
      await work();
      return log.mock.calls.map((call) => call.arguments);
    } finally {
      log.mock.restore();
    }
  }

  test("is read for today where they are, no more of it than is needed, and once in some minutes", async () => {
    has(REVIEW);
    const ada = await someone("googlecalendar");
    const calendar = await look(ada);
    assert.deepEqual(calendar?.next, {
      ...{ title: "Design review", at: REVIEW.start.dateTime, until: REVIEW.end.dateTime },
    });
    assert.equal(calendar?.free?.until, REVIEW.start.dateTime);
    const [{ input } = { input: undefined }] = standIn.used;
    const midnight = today().startOfDay();
    assert.deepEqual(input, {
      calendarId: "primary",
      timeMin: midnight.toInstant().toString(),
      timeMax: midnight.add({ days: 1 }).toInstant().toString(),
      ...{ singleEvents: true, maxAttendees: 1 },
      fields:
        "kind,items(summary,status,eventType,transparency,start,end,attendees(self,responseStatus))",
    });
    has();
    assert.deepEqual((await look(ada))?.next, calendar?.next);
    assert.equal(standIn.used.length, 1);

    // Nobody else's, and gone with the connection.
    assert.equal(await look(await someone()), undefined);
    // Google may leave out a list that is empty.
    standIn.state.data = { [LIST]: { kind: "calendar#events" } };
    const free = await look(await someone("googlecalendar"));
    assert.deepEqual(free && Object.keys(free), ["free"]);
    // A day of leave, as Google has one.
    const [date, next] = [today(), today().add({ days: 1 })].map((day) => `${day.toPlainDate()}`);
    has({ summary: "Leave", eventType: "default", start: { date }, end: { date: next } });
    assert.deepEqual(await look(await someone("googlecalendar")), {});
    await disconnectApp(ada, "googlecalendar", standIn.settings);
    assert.equal(await look(ada), undefined);
  });

  test("is not asked for without the app, or without the zone that says which day it is", async () => {
    has(REVIEW);
    for (const person of [
      await someone(),
      await someone("gmail"),
      await someone("googlecalendar", ""),
    ])
      assert.equal(await look(person), undefined);
    assert.deepEqual(standIn.used, []);
  });

  test("is left out when it cannot be read, and the log says only that", async () => {
    has(REVIEW);
    const [ada, ben, cleo] = [
      await someone("googlecalendar"),
      await someone("googlecalendar"),
      await someone("googlecalendar"),
    ];
    standIn.state.down = true;
    const down = await logged(async () => assert.equal(await look(ada), undefined));
    assert.deepEqual(down, [["composio: unavailable:", "HttpError 503"]]);
    standIn.state.down = false;
    // Not at every look of an open page.
    const again = await logged(async () => assert.equal(await look(ada), undefined));
    assert.deepEqual([again, standIn.used], [[], []]);

    // Their sign-in at Google is over: the tool says so in an answer of its own.
    const accounts = new Map(standIn.accounts);
    standIn.accounts.clear();
    const refused = await logged(async () => assert.equal(await look(ben), undefined));
    for (const [id, account] of accounts) standIn.accounts.set(id, account);
    // Half of a day would say that they are free when they are not.
    has(REVIEW, { summary: "Secret", start: { dateTime: "soon" }, end: {} });
    const strange = await logged(async () => assert.equal(await look(cleo), undefined));
    standIn.state.data = { [LIST]: { response: { items: [REVIEW] } } };
    const dora = await someone("googlecalendar");
    const other = await logged(async () => assert.equal(await look(dora), undefined));
    assert.deepEqual(refused, [["composio: unavailable:", "ToolRefused"]]);
    for (const one of [strange, other])
      assert.deepEqual(one, [["composio: unavailable:", "ZodError"]]);
  });

  test("the page waits two seconds for it at most, and the next look has it", async () => {
    has(REVIEW);
    const ada = await someone("googlecalendar");
    standIn.state.slow = 2_600;
    const began = performance.now();
    assert.equal(await look(ada), undefined);
    const took = performance.now() - began;
    assert.ok(took > 1_500 && took < 2_500, `${took} ms`);
    assert.equal((await look(ada))?.next?.title, "Design review");
    assert.equal(standIn.used.length, 1);
  });

  test("is part of today, on the person's own page", async () => {
    has(REVIEW);
    await someone("googlecalendar");
    const workos = await startWorkosStandIn({ quiet: true });
    const settings = {
      ...{ clientId: CLIENT_ID, apiKey: API_KEY, apiUrl: workos.url, webOrigin: WEB },
      ...{ sessionSecret: "a test secret that is long enough to use", signUpAllow: [] },
    };
    try {
      const sub = `user_${people}`;
      const at = await workos.sign({ sub, org_id: "org_01CAL", sid: `session_${sub}` });
      const sealed = await sessions(settings).cookies.seal("session", {
        at,
        rt: "rt",
        em: "x@y.z",
      });
      const headers = { cookie: `${SESSION_COOKIE}=${sealed}`, origin: WEB };
      const today = async (composio: typeof standIn.settings | null) => {
        const request = new Request("http://127.0.0.1:3000/eve/v1/hub/today", { headers });
        const context = { params: {}, waitUntil: () => {} };
        return (await hubHandlers(settings, composio).today(request, context)).json();
      };
      assert.partialDeepStrictEqual(await today(standIn.settings), {
        timeZone: ZONE,
        calendar: { next: { title: "Design review" } },
      });
      assert.ok(!("calendar" in ((await today(null)) as object)));
    } finally {
      await workos.close();
    }
  });
});
