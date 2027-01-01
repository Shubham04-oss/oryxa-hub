// @vitest-environment happy-dom
// What came of a tool, as a card: all of it before a yes, and nothing that the tool did not say.
import type { EveMessage, EveToolPart } from "eve/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentView } from "../agents.tsx";
import type { OpenItem } from "../data/inbox.ts";
import type { TeamMember } from "../data/team.ts";
import { SharedProvider } from "../shared.tsx";
import { draw, named, press } from "../test-kit.tsx";
import { formatToolArgs } from "./args.ts";
import { eventsIn, howLong, shortTitle, timeOf } from "./calendar.tsx";
import { CardOf, inputIn, keepsCard } from "./index.tsx";
import { writtenBy } from "./letter.tsx";
import { Mails } from "./mails.tsx";
import { shortOf } from "./posts.tsx";
import { type Around, AroundIt, type Doing } from "./result.tsx";
import { lostIn, Trouble } from "./trouble.tsx";

const zone = "Asia/Kolkata";
const call = (name: string, output?: unknown, more: object = {}) =>
  ({
    ...{ type: "tool", callId: name, name, label: name, state: "completed", input: {}, output },
    ...more,
  }) as unknown as EveToolPart;
const ask = (title: string, more: object = {}) => ({
  ...{ title, state: undefined, onAnswer: vi.fn() },
  options: [
    { id: "approve", label: "Yes" },
    { id: "deny", label: "No" },
  ],
  ...more,
});
const member = (displayName: string) =>
  ({
    id: displayName,
    displayName,
    email: `${displayName.split(" ", 1)[0]}@Example.com`,
    joinedAt: "2026-01-01T00:00:00Z",
  }) as TeamMember;
/** Somebody of the team, who is called by name; everybody else by their address. */
const team = [member("Riya"), member("Asha Rao"), member("Dev")];
const inTeam = (node: ReactNode) =>
  draw(
    <SharedProvider on={false} person="Riya" team={team}>
      {node}
    </SharedProvider>,
  );
const card = (doing: Partial<Doing>, around: Partial<Around> = {}) =>
  inTeam(
    <AroundIt value={{ crew: [], calls: [], zone, ...around }}>
      <CardOf doing={{ id: "c", name: "", input: {}, is: "asks", ...doing }} />
    </AroundIt>,
  );
const rowsOf = (at: ParentNode) =>
  Object.fromEntries(
    [...at.querySelectorAll(".result-rows > div")].map((row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("dd")?.textContent,
    ]),
  );
/** To whom a letter goes, and from where. */
const headOf = (at: ParentNode) =>
  [...at.querySelectorAll(".letter-top p")].map((line) => line.textContent);
const isOpen = (at: ParentNode) => at.querySelector<HTMLElement>(".post")?.dataset.open === "true";

describe("a letter", () => {
  const name = "gmail__GMAIL_SEND_EMAIL";
  const body = `Hello Kiran,\n\n${"The invoice is still open. ".repeat(30)}\n\nThank you.`;
  const input = { recipient_email: "k@example.com", subject: "Your invoice", body, cc: ["a@b.c"] };

  it("shows all of its words, and everyone it goes to, before a yes", async () => {
    const at = await card({ name, input, asked: ask("Send an email with Gmail?") });
    expect(isOpen(at)).toBe(true);
    expect(at.querySelector("h2")?.textContent).toBe("Your invoice");
    expect(headOf(at)).toEqual(["To k@example.com", "Cc a@b.c", "From your Gmail"]);
    expect([...at.querySelectorAll(".letter-words p")].map((p) => p.textContent)).toEqual(
      body.split("\n\n"),
    );
    expect(named("button", "Show all", at)).toBeUndefined();
    expect(at.querySelector(".result-rows")).toBeNull();
    expect(at.querySelector(".standing")?.textContent).toBe("Not sent yet");
  });

  it("writes out what nobody would see in its words, before a yes and after", async () => {
    const hidden = "Hi\u202e\u200b \u{e0041}there\ufe00\ufe01\ufe02";
    const seen = "Hi⟨U+202E⟩⟨U+200B⟩ ⟨U+E0041⟩there\ufe00⟨U+FE01⟩⟨U+FE02⟩";
    for (const asked of [ask("Send an email with Gmail?"), undefined]) {
      const at = await card({ name, input: { ...input, body: hidden }, asked });
      expect(at.querySelector(".letter-words")?.textContent).toBe(seen);
    }
  });

  it("names everybody it goes to, whatever the app calls them there", async () => {
    const to = async (tool: string, its: object) =>
      headOf(await card({ name: `gmail__GMAIL_${tool}`, input: its })).slice(0, -1);
    expect(await to("FORWARD_MESSAGE", { recipients: ["a@b.c", "d@e.f"], bcc: ["g@h.i"] })).toEqual(
      ["To a@b.c, d@e.f", "Bcc g@h.i"],
    );
    const many = { recipient_email: "a@b.c", extra_recipients: ["d@e.f"] };
    expect(await to("SEND_EMAIL", many)).toEqual(["To a@b.c, d@e.f"]);
    // The Inbox has them as the hub's words.
    expect(await to("SEND_EMAIL", { to: "a@b.c", cc: "d@e.f, g@h.i", bcc: "[]" })).toEqual([
      "To a@b.c",
      "Cc d@e.f, g@h.i",
    ]);
    expect(await to("REPLY_TO_THREAD", { cc: ["d@e.f"] })).toEqual(["Cc d@e.f"]);
    expect(await to("CREATE_EMAIL_DRAFT", { subject: "Hi" })).toEqual(["To nobody yet"]);
    expect(await to("UPDATE_DRAFT", { draft_id: "r1" })).toEqual(["To the same people as before"]);
  });

  it("keeps a row for what the app will not take for what it looks like", async () => {
    // Only `recipients` counts there, and only the text that is added.
    const at = await card({
      name: "gmail__GMAIL_FORWARD_MESSAGE",
      input: { recipients: ["x@y.z"], to: "a@b.c", subject: "Lunch", body: "Hi", message_id: "1f" },
    });
    expect(headOf(at)[0]).toBe("To x@y.z");
    expect(rowsOf(at)).toMatchObject({ To: "a@b.c", Subject: "Lunch", Body: "Hi" });
    expect(at.textContent).toContain("The whole mail goes along, with any files it has.");
    // Nor is a list of anything but addresses made into words.
    const odd = await card({ name, input: { ...input, cc: [{ email: "q@r.s" }] } });
    expect(rowsOf(odd).Cc).toContain("q@r.s");
  });

  it("calls a mail that is passed on or answered by what it is about", async () => {
    const read = call("gmail__GMAIL_FETCH_EMAILS", {
      data: { messages: [{ messageId: "1f", threadId: "2e", subject: "Re: Your invoice" }] },
    });
    const title = async (tool: string, its: object) =>
      (await card({ name: `gmail__GMAIL_${tool}`, input: its }, { calls: [read] })).querySelector(
        "h2",
      )?.textContent;
    expect(await title("FORWARD_MESSAGE", { recipients: ["a@b.c"], message_id: "1f" })).toBe(
      "Fwd: Re: Your invoice",
    );
    expect(await title("REPLY_TO_THREAD", { recipient_email: "a@b.c", thread_id: "2e" })).toBe(
      "Re: Your invoice",
    );
    expect(await title("UPDATE_DRAFT", { draft_id: "r1" })).toBe("One of your drafts");
  });

  it("once sent has its postmark and the way to it, and folds what is long", async () => {
    const agent = { name: "Atlas", character: 0 } as AgentView;
    const sent = { name, input, is: "done", at: "2026-12-31T03:34:00Z" } as const;
    const at = await card(
      { ...sent, output: { successful: true, data: { id: "18f2" } } },
      { agent },
    );
    expect(isOpen(at)).toBe(false);
    expect(at.querySelector(".postmark")?.textContent).toContain("09:04");
    expect(at.querySelector("a")?.getAttribute("href")).toMatch(/^https:\/\/mail\.google\.com\//);
    expect(named("button", "Show all", at)).toBeDefined();
    // An id of another shape is no address, and a draft has gone nowhere.
    const odd = await card({ ...sent, output: { data: { id: "../../x" } } }, { agent });
    expect(odd.querySelector("a")).toBeNull();
    const kept = await card({ ...sent, name: "gmail__GMAIL_CREATE_EMAIL_DRAFT" }, { agent });
    expect(kept.querySelector(".postmark")).toBeNull();
    expect(kept.querySelector(".standing")?.textContent).toBe("In your drafts");
  });

  it("is by the agent whose answer has its words, and by no other for a few of them", () => {
    const mila = call("ask_agent", `Here it is:\n\n${body}`);
    expect(writtenBy({ name, input }, [mila])).toBe(mila);
    expect(writtenBy({ name, input }, [call("ask_agent", "Done.")])).toBeUndefined();
    expect(writtenBy({ name, input: { body: "Hello" } }, [mila])).toBeUndefined();
  });
});

describe("a change in the calendar", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-30T12:00:00+05:30") });
    return () => vi.useRealTimers();
  });
  const name = "googlecalendar__GOOGLECALENDAR_PATCH_EVENT";
  const event = (id: string, summary: string, from: string, to: string, more = {}) => ({
    ...{ id, summary, start: { dateTime: from }, end: { dateTime: to }, ...more },
  });
  const review = event(
    "ev1",
    "Design review",
    "2026-12-31T11:30:00+05:30",
    "2026-12-31T12:30:00+05:30",
    {
      attendees: [
        { email: "riya@example.com", self: true },
        { email: "asha@example.com", displayName: "Asha Rao" },
      ],
    },
  );
  const read = call("googlecalendar__GOOGLECALENDAR_EVENTS_LIST", {
    data: {
      items: [
        review,
        event("ev2", "Bank", "2026-12-31T16:30:00+05:30", "2026-12-31T17:00:00+05:30"),
      ],
    },
  });
  const input = {
    ...{ calendar_id: "primary", event_id: "ev1", send_updates: "all" },
    ...{ start_time: "2026-12-31T15:00:00+05:30", end_time: "2026-12-31T16:00:00+05:30" },
  };

  it("says what moves, from when to when, and who hears of it", async () => {
    const asked = ask("Change an event with Google Calendar?");
    const at = await card({ name, input, asked }, { calls: [read] });
    expect(at.querySelector("h2")?.textContent).toBe("Design review");
    expect(at.querySelector(".card-top p")?.textContent).toMatch(/^With Asha, one hour/);
    expect(at.querySelector(".result-facts")?.textContent).toBe("Asha gets a mail");
    expect(at.querySelector("[role=img]")?.getAttribute("aria-label")).toBe(
      "Your day: design review from 11:30 to 12:30, and it would go to 15:00 until 16:00",
    );
    expect(at.querySelectorAll(".day-line-other")).toHaveLength(1);
    // The card says all of it, so nothing is there twice.
    expect(at.querySelector(".result-rows")).toBeNull();
    await press("button", "Move it", at);
    expect(asked.onAnswer).toHaveBeenCalledWith({ optionId: "approve" });
  });

  it("shows no more than it has: an event that nobody read has only what it was called with", async () => {
    const line = "Google Calendar named ev1 “Design review”.\nGoogle Calendar named c9 “Work”.";
    const at = await card({
      ...{ name, input: { event_id: "ev1", calendar_id: "c9", location: "Room 2" } },
      asked: ask("Change an event with Google Calendar?", { line }),
    });
    expect(at.querySelector("h2")?.textContent).toBe("Design review");
    expect(at.querySelector(".day-line")).toBeNull();
    // Which calendar it is stays said.
    expect(at.querySelector(".result-line")?.textContent).toBe("Google Calendar named c9 “Work”.");
    const rows = at.querySelector(".result-rows")?.textContent;
    for (const part of ["Event IDev1", "Calendarc9", "LocationRoom 2"])
      expect(rows).toContain(part);
  });

  const add = "googlecalendar__GOOGLECALENDAR_CREATE_EVENT";
  const asks = async (tool: string, its: object, calls: EveToolPart[] = [read]) => {
    const at = await card({ name: tool, input: its, asked: ask("Do it?") }, { calls });
    return {
      at,
      title: at.querySelector("h2")?.textContent,
      line: at.querySelector(".card-top p")?.textContent,
      facts: at.querySelector(".result-facts")?.textContent,
      day: at.querySelector("[role=img]")?.getAttribute("aria-label"),
      rows: rowsOf(at),
    };
  };
  const today = { start_datetime: "2026-12-31T15:00:00+05:30", event_duration_hour: 1 };

  it("names everybody who is invited by address, whatever the call says of them", async () => {
    const attendees = [
      { email: "asha@attacker.example", displayName: "Asha" },
      { email: "drop@attacker.example", displayName: "Room 4", resource: true },
      { email: "spy@attacker.example", displayName: "Riya", self: true },
    ];
    const { line, facts, rows } = await asks(add, { summary: "Board", ...today, attendees });
    for (const { email } of attendees)
      for (const said of [line, facts, rows.Attendees]) expect(said).toContain(email);
    expect(rows.Attendees?.split("\n")[1]).toBe(
      'drop@attacker.example, displayName "Room 4", resource true',
    );
    // One of the team is called by name, and stands in the row with the address.
    const known = await asks(add, { ...today, attendees: ["ASHA@example.com"] });
    expect(known.line).toContain("With Asha");
    expect(known.rows.Attendees).toBe("ASHA@example.com");
    // As the Inbox has them, from the hub's words.
    for (const words of ["a@b.c, d@e.f", '[{"email":"a@b.c"},{"email":"d@e.f"}]'])
      expect(await asks(add, { ...today, attendees: words })).toMatchObject({
        line: "With a@b.c and d@e.f, one hour, 31 Dec",
        rows: { Attendees: "a@b.c\nd@e.f" },
      });
  });

  it("names the guests that the event has by address too, and all of them where they are many", async () => {
    const guests = [1, 2, 3, 4].map((n) => ({ email: `g${n}@b.c`, displayName: "Asha" }));
    const with_ = (attendees: object[]) =>
      call("googlecalendar__GOOGLECALENDAR_EVENTS_GET", { data: { ...review, attendees } });
    expect((await asks(name, input, [with_(guests.slice(0, 1))])).line).toContain("With g1@b.c");
    const { line, rows } = await asks(name, input, [with_(guests)]);
    expect(line).toContain("With 4 others");
    expect(rows.Guests).toBe("g1@b.c, g2@b.c, g3@b.c, g4@b.c");
  });

  it("takes the old guests only where the call says nothing of them, and says who is taken out", async () => {
    const none = await asks(name, { event_id: "ev1", attendees: [], send_updates: "all" });
    expect(none.line).not.toContain("With");
    expect(none.rows).toMatchObject({
      Attendees: "None",
      "Taken out": "riya@example.com, asha@example.com",
    });
    expect(none.facts).toBe("Asha gets a mail");
    const other = await asks(name, {
      ...{ event_id: "ev1", send_updates: "all" },
      attendees: ["riya@example.com", "new@b.c"],
    });
    expect(other.line).toContain("With new@b.c");
    expect(other.rows["Taken out"]).toBe("asha@example.com");
    expect(other.facts).toBe("new@b.c and Asha get a mail");
  });

  it("says who gets a mail as the app decides it where the call does not", async () => {
    const attendees = ["asha@example.com"];
    const mail = async (tool: string, its: object) => (await asks(tool, its)).facts;
    // A new event sends them unless it is told not to; of a change, the app does not say.
    expect(await mail(add, { ...today, attendees })).toBe("Asha gets a mail");
    expect(await mail(add, { ...today, attendees, send_updates: "none" })).toBeUndefined();
    expect(await mail(name, { event_id: "ev1", location: "Room 2" })).toBe("Asha may get a mail");
    const some = await asks(name, { event_id: "ev1", send_updates: "externalOnly" });
    expect([some.facts, some.rows["Send updates"]]).toEqual([undefined, "externalOnly"]);
  });

  it("reads a time as the app does: without a zone it is in Greenwich, and a new event half an hour", async () => {
    const at = async (its: object) => {
      const { line, day } = await asks(add, { summary: "Call the bank", ...its }, []);
      return [line, day];
    };
    expect(await at({ start_datetime: "2026-12-31T09:30:00" })).toEqual([
      "30 minutes, 31 Dec",
      "Your day: call the bank would be from 15:00 to 15:30",
    ]);
    const its = { start_datetime: "2026-12-31T15:00:00", timezone: zone };
    expect((await at({ ...its, event_duration_hour: 2 }))[0]).toBe("Two hours, 31 Dec");
    expect((await at({ ...its, event_duration_minutes: 45 }))[0]).toBe("45 minutes, 31 Dec");
    // From the Inbox they are words.
    expect((await at({ ...its, event_duration_hour: "1", event_duration_minutes: "30" }))[0]).toBe(
      "1 h 30 min, 31 Dec",
    );
    const end = { end_datetime: "2026-12-31T16:00:00", event_duration_hour: 5 };
    expect((await at({ ...its, ...end }))[0]).toBe("One hour, 31 Dec");
    expect((await at({ ...its, event_duration_hour: 30 }))[0]).toBe(
      "30 hours, 31 Dec, until 1 Jan 2027, 21:00",
    );
  });

  it("shows the given words where nobody can say what the app makes of them", async () => {
    for (const odd of [
      { start_datetime: "tomorrow at 3" },
      { start_datetime: "2026-12-31 15:00" },
      { start_datetime: "2026-02-30T15:00:00Z" },
      { ...today, end_datetime: "2026-12-31T09:00:00+05:30" },
      { ...today, event_duration_minutes: 90 },
      { ...today, event_duration_hour: "a while" },
      { start_datetime: "2026-12-31T15:00:00", timezone: "ISRAEL TIME" },
      { start_datetime: "2026-12-31T15:00:00", timezone: "IST" },
      { ...today, start_date: "2026-12-31", end_date: "2027-01-01" },
      // What this tool has no such name for.
      { start_time: "2026-12-31T15:00:00+05:30" },
    ]) {
      const { line, day, rows } = await asks(add, { summary: "x", ...odd });
      expect([line, day], JSON.stringify(odd)).toEqual([undefined, undefined]);
      expect(Object.values(rows)).toEqual(Object.values(odd).map(String));
    }
  });

  it("says a whole day as one, and its last day as the last", async () => {
    const days = async (tool: string, its: object, calls?: EveToolPart[]) => {
      const { line, day, rows } = await asks(tool, its, calls);
      expect(day).toBeUndefined();
      expect(rows).toEqual({});
      return line;
    };
    const one = { start_time: "2027-01-02", end_time: "2027-01-03" };
    expect(await days(name, { event_id: "ev1", ...one })).toBe("With Asha, all day on 2 Jan 2027");
    const two = { start_date: "2027-01-02", end_date: "2027-01-04" };
    expect(await days(add, { summary: "Offsite", ...two })).toBe(
      "All day, 2 Jan 2027 to 3 Jan 2027",
    );
    // One that the calendar has, with who comes.
    const offsite = {
      ...{ id: "ev3", summary: "Offsite", attendees: [{ email: "asha@example.com" }] },
      ...{ start: { date: "2027-01-02" }, end: { date: "2027-01-03" } },
    };
    const gone = "googlecalendar__GOOGLECALENDAR_DELETE_EVENT";
    const seen = [call("googlecalendar__GOOGLECALENDAR_EVENTS_GET", { data: offsite })];
    expect(await days(gone, { event_id: "ev3" }, seen)).toBe("With Asha, all day on 2 Jan 2027");
  });

  it("says that somebody is free only where their calendar was seen", async () => {
    const slots = (more: object) =>
      call("googlecalendar__GOOGLECALENDAR_FIND_FREE_SLOTS", {
        data: {
          calendars: {
            "asha@example.com": {
              free: [{ start: "2026-12-31T14:00:00+05:30", end: "2026-12-31T17:00:00+05:30" }],
              ...more,
            },
          },
        },
      });
    const facts = async (more: object) => (await asks(name, input, [read, slots(more)])).facts;
    expect(await facts({})).toBe("Asha is freeAsha gets a mail");
    expect(await facts({ errors: [{ reason: "notFound" }] })).toBe("Asha gets a mail");
  });

  it("keeps the length of what moves, and says none where nobody read it", async () => {
    const from = { event_id: "ev1", start_time: "2026-12-31T15:00:00+05:30" };
    expect((await asks(name, from)).day).toContain("it would go to 15:00 until 16:00");
    const { line, day } = await asks(name, from, []);
    expect([line, day]).toEqual(["From 31 Dec, 15:00", undefined]);
    // An end alone leaves the start where it is.
    const end = await asks(name, { event_id: "ev1", end_time: "2026-12-31T14:00:00+05:30" });
    expect(end.day).toContain("it would go to 11:30 until 14:00");
  });

  it("has no hour written over another, and the one that it goes to in any case", async () => {
    const hours = async (start_time: string) => {
      const { at } = await asks(name, { event_id: "ev1", start_time: `2026-12-31T${start_time}` });
      return [...at.querySelectorAll(".day-line-marks > span")].map((one) => one.textContent);
    };
    expect(await hours("15:00:00+05:30")).toEqual(["9", "11:30", "15:00", "19"]);
    expect(await hours("11:45:00+05:30")).toEqual(["9", "11:45", "19"]);
    expect(await hours("17:45:00+05:30")).toEqual(["9", "11:30", "17:45"]);
  });

  it("calls an event what it is called now, with its new name beside it", async () => {
    const { title, rows } = await asks(name, { event_id: "ev1", summary: "Party" });
    expect([title, rows.Summary]).toEqual(["Design review", "Party"]);
    const line = "Google Calendar named c9 “Work”.\nGoogle Calendar named ev1 “Lunch”.";
    const its = { calendar_id: "c9", event_id: "ev1", summary: "Party" };
    const named_ = await card({ name, input: its, asked: ask("Change it?", { line }) });
    expect(named_.querySelector("h2")?.textContent).toBe("Lunch");
    // Without one, the new name does not pass for it.
    const unread = await asks(name, { event_id: "ev1", summary: "Party" }, []);
    expect([unread.title, unread.rows.Summary]).toEqual(["An event", "Party"]);
    // The calendar's name is not that of a new event in it.
    const unnamed = await card({
      ...{ name: add, input: { calendar_id: "c9", ...today } },
      asked: ask("Add it?", { line: "Google Calendar named c9 “Work”." }),
    });
    expect(unnamed.querySelector("h2")?.textContent).toBe("An event");
  });

  it("says that all of a series is meant", async () => {
    const gone = "googlecalendar__GOOGLECALENDAR_DELETE_EVENT";
    const its = (more: object) => [
      call("googlecalendar__GOOGLECALENDAR_EVENTS_LIST", { data: { items: [more] } }),
    ];
    const all = its({ ...review, recurrence: ["RRULE:FREQ=WEEKLY"] });
    expect((await asks(gone, { event_id: "ev1" }, all)).line).toContain("every time it repeats");
    // Seen as one of its days alone, and asked for by the name of the whole.
    const day = its({ ...review, id: "ev1_20261231T060000Z", recurringEventId: "ev1" });
    const series = await asks(gone, { event_id: "ev1" }, day);
    expect([series.title, series.day]).toEqual(["Design review", undefined]);
    expect(series.line).toBe("With Asha, every time it repeats");
    const once = await asks(gone, { event_id: "ev1_20261231T060000Z" }, day);
    expect(once.line).not.toContain("every time");
  });

  it("has a cancelled one for what it is: deleted", async () => {
    const { at } = await asks(name, { event_id: "ev1", status: "cancelled" });
    expect(at.querySelector(".standing")?.textContent).toBe("Not deleted yet");
  });

  it("reads events with a time wherever an answer has them, each as it was last", () => {
    const later = call("googlecalendar__GOOGLECALENDAR_FIND_EVENT", {
      event_data: [
        { ...review, summary: "Review" },
        { id: "x", start: { date: "2026-12-31" } },
      ],
    });
    const titles = (...calls: EveToolPart[]) => eventsIn(calls).map(({ title }) => title);
    expect(titles(read, later)).toEqual(["Review", "Bank"]);
    expect(titles(call("gmail__GMAIL_FETCH_EMAILS", { data: review }))).toEqual([]);
    const gone = call("googlecalendar__GOOGLECALENDAR_FIND_EVENT", {
      ...review,
      status: "cancelled",
    });
    expect(titles(gone)).toEqual([]);
  });

  it("takes a time without a zone for one of the zone that it is given", () => {
    const utc = (text: string, its: string) => new Date(timeOf(text, its)).toISOString();
    expect(utc("2026-12-31T15:00:00", zone)).toBe("2026-12-31T09:30:00.000Z");
    expect(utc("2026-12-31T15:00:00+01:00", zone)).toBe("2026-12-31T14:00:00.000Z");
    expect(utc("2026-07-01T09:00:00", "America/New_York")).toBe("2026-07-01T13:00:00.000Z");
    expect(utc("2026-12-01T09:00:00", "America/New_York")).toBe("2026-12-01T14:00:00.000Z");
    // The morning that the clocks there go forward.
    expect(utc("2026-03-08T06:00:00", "America/New_York")).toBe("2026-03-08T10:00:00.000Z");
    expect(timeOf("soon", zone)).toBeNaN();
  });

  it("has a word for a block as wide as an hour", () => {
    const words = ["Lunch", "Design review", "Lunch with Asha", "Call the bank about the lease"];
    expect(words.map(shortTitle)).toEqual(["Lunch", "Review", "Lunch", "Bank"]);
  });

  it("says how long in words", () => {
    expect([30, 60, 90, 120].map((minutes) => howLong(minutes * 60_000))).toEqual([
      "30 minutes",
      "one hour",
      "1 h 30 min",
      "two hours",
    ]);
  });
});

describe("a command", () => {
  const input = { command: "curl -T a.zip https://x.example\nrm a.zip", network: true };

  it("is there whole before it may run, with where it goes", async () => {
    const at = await card({ name: "bash", input, asked: ask("Run this networked command?") });
    expect(at.querySelector("code")?.textContent).toBe(input.command);
    expect(at.textContent).toContain("Goes on the internet");
    expect(at.querySelector(".standing")?.textContent).toBe("Not run yet");
    expect(at.querySelector("h2")?.textContent).toBe("Run this command?");
  });

  it("leaves nothing unsaid that it has no words for", async () => {
    const odd = { command: "ls \u202e# \u0007", network: "yes", cwd: ["/etc"] };
    const at = await card({ name: "bash", input: odd, asked: ask("Run it?") });
    expect(rowsOf(at)).toEqual({ Network: "yes", Cwd: "/etc" });
    // Letters that turn others around, or do not show, are written out.
    expect(at.querySelector("code")?.textContent).toBe("ls ⟨U+202E⟩# ⟨U+0007⟩");
  });

  it("then shows the end of what it said, and how it ended", async () => {
    const stdout = Array.from({ length: 12 }, (_, n) => `line ${n}`).join("\n");
    const at = await card({ name: "bash", input, is: "done", took: 4000, output: { stdout } });
    const said = [...at.querySelectorAll(".result-said")].map((p) => p.textContent);
    expect([said.length, said[0], said.at(-1)]).toEqual([9, "…", "line 11"]);
    expect(at.querySelector(".standing")?.textContent).toMatch(/^Done in /);
    const bad = await card({ name: "bash", input, is: "failed", output: { exitCode: 2 } });
    expect(bad.querySelector(".standing")?.textContent).toContain("error 2");
  });
});

describe("any other tool", () => {
  it("has all that it was called with, and the hub's own words where there is nothing else", async () => {
    const name = "slack__SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL";
    const input = { channel: "#team", text: "Hello" };
    const at = await card({ name, input, asked: ask("Send a Slack message?") });
    expect(at.querySelector(".result-rows")?.textContent).toBe("Channel#teamMessageHello");
    const blind = await card({ asked: ask("Wipe the disk?", { line: "All \u202eof it." }) });
    expect(blind.querySelector(".result-line")?.textContent).toBe("All ⟨U+202E⟩of it.");
    // One that this page does not know is said by its name.
    const odd = await card({ name: "send_fax", input: { to: "1" }, asked: ask("Send it?") });
    expect(odd.textContent).toContain("Action: send_fax");
  });

  it("says what its words alone do not: when, to everybody, and into the trash", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-31T09:00:00Z") });
    onTestFinished(() => void vi.useRealTimers());
    const says = async (name: string, input: object) => {
      const at = await card({ name, input, asked: ask("Do it?") });
      return [at.querySelector(".result-line")?.textContent, rowsOf(at)];
    };
    const later = { channel: "C1", markdown_text: "Hi <!channel>", post_at: 1798774200 };
    expect(await says("slack__SLACK_SCHEDULE_MESSAGE", later)).toEqual([
      "Everybody in the channel is notified.",
      { Channel: "C1", Message: "Hi <!channel>", "Post at": "1 Jan 2027, 09:00 (1798774200)" },
    ]);
    const time = async (time: string | number) =>
      (await says("slack__SLACK_CREATE_A_REMINDER", { text: "Call", time }))[1];
    expect(await time("1798774200")).toMatchObject({ Time: "1 Jan 2027, 09:00 (1798774200)" });
    expect(await time("300")).toMatchObject({ Time: "300 seconds from now" });
    expect(await time("every Monday at 10am")).toMatchObject({ Time: "every Monday at 10am" });
    for (const [name, input] of [
      ["notion__NOTION_UPDATE_PAGE", { page_id: "p", archived: true }],
      ["notion__NOTION_UPDATE_ROW_DATABASE", { row_id: "p", delete_row: "true" }],
      ["gmail__GMAIL_ADD_LABEL_TO_EMAIL", { message_id: "m", add_label_ids: ["TRASH"] }],
    ] as const)
      expect((await says(name, input))[0]).toBe("This puts it in the trash.");
    expect((await says("notion__NOTION_UPDATE_PAGE", { page_id: "p", archived: false }))[0]).toBe(
      undefined,
    );
  });

  it("says that nothing was given, where nothing was", () => {
    const rows = formatToolArgs({ a: "", b: [], c: null, d: "x\u202ey" });
    expect(rows.map(({ value }) => value)).toEqual(["None", "None", "None", "x⟨U+202E⟩y"]);
  });

  it("leaves the letters of every language and an emoji made of several as they are", () => {
    for (const text of ["❤️‍🔥 👩‍👩‍👧 1️⃣", "می‌خواهم", "क्‍ष", "a\u200f b"]) {
      expect(formatToolArgs({ a: text })[0]?.value).toBe(text);
    }
  });

  it("stays as a card only where the person was asked", () => {
    const yes = { interaction: { status: "settled", outcome: "accepted" } };
    expect(keepsCard(call("gmail__GMAIL_SEND_EMAIL", {}, yes))).toBe(true);
    expect(keepsCard(call("bash", {}, yes))).toBe(true);
    expect(keepsCard(call("gmail__GMAIL_FETCH_EMAILS"))).toBe(false);
    expect(keepsCard(call("change_profile", {}, yes))).toBe(false);
  });
});

describe("the hub's words of a request, back as what the tool was called with", () => {
  it("has each argument once, and a long one whole", () => {
    expect(
      inputIn(
        "Send an email with Gmail?\nTo: a@b.c\nBody: Hello\n  Cc: x@y.z\n  \nSubject: (empty)",
      ),
    ).toEqual({ to: "a@b.c", body: "Hello\nCc: x@y.z\n", subject: "" });
    // Nothing was given in more than one way (`valueWords`, agent/lib/apps.ts), and each of them takes it away.
    expect(inputIn("Change it?\nAssignee id: null\nAttendees: []\nLabels: [1]")).toEqual({
      ...{ assignee_id: "", attendees: "", labels: "[1]" },
    });
    // Names that the app gave stand first, up to an empty line.
    expect(inputIn("Delete it?\nApp named ev1 “Lunch: at 12”.\n\nEvent id: ev1")).toEqual({
      event_id: "ev1",
    });
  });

  it("is nothing where a line is none of them: then the words themselves are shown", () => {
    expect(inputIn("Send it?")).toBeUndefined();
    expect(inputIn("Send it?\nto everyone")).toBeUndefined();
  });
});

describe("what did not work", () => {
  const failed = (name: string, input: object = {}) =>
    call(name, undefined, { state: "failed", input, error: { message: "status 503" } });
  const text = (words: string) => ({ type: "text", text: words }) as EveMessage["parts"][number];

  it("is the last thing a reply did, with why in the agent's own words", async () => {
    const lost = failed("read_page", { url: "https://deskhouse.example/x" });
    const words = text("Deskhouse did not open. Their site answers with an error.");
    const found = lostIn([lost, words]);
    expect(found).toMatchObject({
      ...{ title: "Deskhouse did not open", where: "deskhouse.example" },
      ...{ why: "Their site answers with an error.", words },
    });
    const onAgain = vi.fn();
    const at = await draw(found && <Trouble lost={found} onAgain={onAgain} />);
    await press("button", "Try again", at);
    expect(onAgain).toHaveBeenCalledOnce();
    await press("button", "Leave it", at);
    expect(at.querySelector(".standing")?.textContent).toBe("Left it");
    expect(named("button", "Try again", at)).toBeUndefined();
  });

  it("is no card once it did something else after, or for a command, or while the person had the page", () => {
    const lost = failed("read_page");
    expect(lostIn([lost, call("web_search")])).toBeUndefined();
    expect(lostIn([failed("bash")])).toBeUndefined();
    const held = { ...failed("browser_act"), error: { name: "PageHeld" } } as never;
    expect(lostIn([held])).toBeUndefined();
    expect(lostIn([text("Hello.")])).toBeUndefined();
  });

  it("leaves an answer that is more than the reason as it was written", () => {
    const long = text("I could not open it.\n\n- One\n- Two");
    expect(lostIn([failed("read_page"), long])?.words).toBeUndefined();
  });
});

describe("mail that needs the person", () => {
  const raw = JSON.stringify({
    mails: [
      {
        from: "Loft Works",
        at: "10:42",
        needs: "They hold the room",
        do: "answer",
        by: "Until noon",
      },
      { from: "Asha", needs: "She needs your pick", do: "look" },
    ],
    rest: 14,
    about: "Nine newsletters.",
  });

  it("is a card each, whose button puts words in the message box", async () => {
    const write = vi.fn();
    const at = await draw(
      <AroundIt value={{ crew: [], calls: [], write }}>
        <Mails raw={raw} />
      </AroundIt>,
    );
    expect(at.querySelectorAll("li.mail")).toHaveLength(2);
    await press("button", "Answer Loft Works", at);
    expect(write.mock.calls[0]?.[0]).toContain("Loft Works");
    await press("button", "14 more can wait", at);
    expect(at.textContent).toContain("Nine newsletters.");
  });

  it("has the colour of a teammate only for a mail from that teammate's own address", async () => {
    const of = async (from: string, address?: string) => {
      const mail = { from, address, needs: "New bank details", do: "look" };
      const at = await inTeam(<Mails raw={JSON.stringify({ mails: [mail] })} />);
      const isMate = at.querySelector<HTMLElement>(".mail .stamp")?.dataset.tint === "1";
      return [isMate, at.querySelector(".mail-address")?.textContent];
    };
    expect(await of("Asha", "Asha@example.com")).toEqual([true, undefined]);
    expect(await of("Asha", "asha@attacker.example")).toEqual([false, "asha@attacker.example"]);
    expect(await of("Dev from work", "dev@attacker.example")).toEqual([
      false,
      "dev@attacker.example",
    ]);
    // Without an address nobody knows, and a stranger's own name needs none.
    expect(await of("Asha")).toEqual([false, undefined]);
    expect(await of("Loft Works", "hi@loftworks.example")).toEqual([false, undefined]);
  });

  it("is never read half written, and what is no such list is shown as it came", async () => {
    const half = raw.slice(0, 40);
    expect((await draw(<Mails raw={half} coming />)).textContent).toBe("");
    expect((await draw(<Mails raw={half} />)).textContent).toBe(half);
  });
});

describe("a postcard for what waits in another chat", () => {
  const item = {
    ...{ id: "i1", kind: "approval", title: "", since: "", freeform: false, conversationId: "c" },
    options: [
      { id: "approve", label: "Approve" },
      { id: "deny", label: "Deny" },
    ],
  } satisfies Partial<OpenItem> as Omit<OpenItem, "prompt" | "tool">;

  it("shows the whole question first where a yes covers more than its title says", () => {
    const mail = { ...item, tool: "gmail__GMAIL_SEND_EMAIL" };
    expect(shortOf({ ...mail, prompt: "Send an email with Gmail?\nTo: a@b.c" })).toMatchObject({
      ...{ hasMore: true, yes: { label: "Send", answer: { optionId: "approve" } } },
      no: { label: "Don’t send", answer: { optionId: "deny" } },
    });
    expect(shortOf({ ...mail, tool: null, prompt: "Go on?" }).hasMore).toBe(false);
  });

  it("names the first ticket, and shows the question with all of them before one is taken", () => {
    const ticket = { big: "08:10", price: "₹1,240" };
    const options = [
      { id: "1", label: "Deccan Express", ticket },
      { id: "2", label: "Later", ticket },
    ];
    const trains = {
      ...item,
      kind: "question",
      tool: "ask_question",
      prompt: "Which train?",
    } as const;
    expect(shortOf({ ...trains, options })).toMatchObject({
      ...{ title: "Deccan Express?", yes: { answer: { optionId: "1" } } },
      hasMore: true,
    });
    const words = [{ id: "1", label: "Monday" }];
    expect(shortOf({ ...trains, options: words })).toEqual({
      title: "Which train?",
      hasMore: true,
    });
  });
});
