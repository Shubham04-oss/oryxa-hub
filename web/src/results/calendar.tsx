// A change in the calendar, with the line of its day: what else is on it, where the event was and where it
// goes. What the chat has not read of the calendar is not there.

import type { EveToolPart } from "eve/react";
import { type CSSProperties, type ReactNode, useContext } from "react";
import { datesIn } from "../data/settings.ts";
import { useShared } from "../shared.tsx";
import { answerOf, field, type Is } from "../tool-row.tsx";
import type { IconName } from "../ui.tsx";
import { inWords, upper } from "../words.ts";
import { formatToolArgs, plainly } from "./args.ts";
import { ArgRows, AroundIt, type Doing, Facts, Result } from "./result.tsx";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Guest = { email: string; isRoom: boolean; isSelf: boolean };
type Span = { from: number; to: number };
/** Whole days, as the calendar has them: `after` is the first that is not one of them any more. */
type Days = { first: string; after: string };
type CalendarEvent = {
  id?: string;
  title: string;
  span?: Span;
  days?: Days;
  guests: readonly Guest[];
  /** The series that it is one day of, by its id, or that it is itself. */
  series?: string;
};

const words = (value: unknown, key: string) => {
  const found = field(value, key);
  return typeof found === "string" ? found : "";
};

const ROOMS = "@resource.calendar.google.com";
/** The guests of an event that the calendar gave. */
function guestsIn(value: unknown): Guest[] {
  const all = field(value, "attendees");
  if (!Array.isArray(all)) return [];
  return all.flatMap((one) => {
    const email = words(one, "email");
    if (!email) return [];
    const isRoom = field(one, "resource") === true || email.endsWith(ROOMS);
    return { email, isRoom, isSelf: field(one, "self") === true };
  });
}

/** Whom a call invites. The Inbox has the hub's words for them: a list with commas, or JSON. */
function invitesIn(given: unknown): readonly unknown[] {
  let all = given;
  if (typeof given === "string")
    try {
      all = JSON.parse(given);
    } catch {
      all = given.split(/,\s*/);
    }
  return Array.isArray(all) ? all : [];
}
const addressOf = (one: unknown) => (typeof one === "string" ? one : words(one, "email"));
/**
 * What the call says of them besides the address is the agent's word alone: nobody is a room, or the person,
 * by that.
 */
const invited = (one: unknown): Guest[] => {
  const email = addressOf(one);
  return email ? [{ email, isRoom: email.endsWith(ROOMS), isSelf: false }] : [];
};
/** One to a line, the address first and then all that is said of them, which cannot pass for another. */
const asLine = (one: unknown) =>
  [
    addressOf(one),
    ...Object.entries(typeof one === "string" ? {} : Object(one))
      .filter(([key]) => key !== "email")
      .map(([key, value]) => `${key} ${JSON.stringify(value)}`),
  ].join(", ");

/** "2026-12-31". A browser would make the 2nd of March of a 30th of February. */
const isDay = (text: string) => {
  const at = Date.parse(`${text}T00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(`${text}T`);
};
const daysOf = (first: string, after: string): Days | undefined =>
  isDay(first) && isDay(after) && first < after ? { first, after } : undefined;

/** Every event that the agent read in this chat, each as it was read last. */
export function eventsIn(calls: readonly EveToolPart[]): CalendarEvent[] {
  const events = new Map<string, CalendarEvent>();
  const look = (value: unknown, depth = 0) => {
    if (depth > 6 || typeof value !== "object" || value === null) return;
    const [start, end] = [field(value, "start"), field(value, "end")];
    const [from, to] = [start, end].map((one) => Date.parse(words(one, "dateTime")));
    const span = !Number.isNaN(from) && !Number.isNaN(to) ? { from, to } : undefined;
    const days = daysOf(words(start, "date"), words(end, "date"));
    if (span || days) {
      if (field(value, "status") === "cancelled") return;
      const [id, title] = [words(value, "id"), words(value, "summary")];
      const again = field(value, "recurrence");
      const series = Array.isArray(again) && again.length > 0 ? id : "";
      events.set(id || `${span?.from ?? days?.first} ${title}`, {
        ...{ id: id || undefined, title, span, days, guests: guestsIn(value) },
        series: series || words(value, "recurringEventId") || undefined,
      });
      return;
    }
    for (const inner of Object.values(value)) look(inner, depth + 1);
  };
  for (const { name, output } of calls)
    if (name.startsWith("googlecalendar__")) look(answerOf(output));
  return [...events.values()];
}

/** Whose calendar was seen to have nothing at that time, by their address. */
function freeAt(calls: readonly EveToolPart[], from: number, to: number): Set<string> {
  const free = new Set<string>();
  for (const { name, output } of calls) {
    if (!name.endsWith("_FIND_FREE_SLOTS")) continue;
    for (const [id, calendar] of Object.entries(field(answerOf(output), "calendars") ?? {})) {
      const slots = field(calendar, "free");
      const fits = (slot: unknown) =>
        Date.parse(words(slot, "start")) <= from && to <= Date.parse(words(slot, "end"));
      // One that the person may not see comes back with an error, and nothing in it.
      const isSeen = !(field(calendar, "errors") as unknown[] | undefined)?.length;
      if (isSeen && Array.isArray(slots) && slots.some(fits)) free.add(id);
      else free.delete(id);
    }
  }
  return free;
}

const MOMENT = /^([\d-]+)T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(z|[+-]\d\d:?\d\d)?$/i;
/**
 * The moment that an app is given, without its zone one of `zone`'s. Nothing for any other way to write one,
 * or for a day or a zone that there is not: nobody here knows what the app makes of it.
 */
export function timeOf(text: string, zone: string): number {
  const [, day = "", offset] = MOMENT.exec(text) ?? [];
  if (!isDay(day)) return Number.NaN;
  if (offset) return Date.parse(text);
  const there = clockIn(zone);
  if (!there) return Number.NaN;
  const utc = Date.parse(`${text}Z`);
  // What a clock there shows as it is that time in Greenwich says how far it is off, and once more for
  // a day on which that changes.
  const off = (at: number) => Date.parse(`${there(at)}Z`) - at;
  return utc - off(utc - off(utc));
}
/** "2026-12-31T15:00:00" on a clock of that zone. The apps take the names of places alone: no EST, no IST. */
function clockIn(zone: string): ((at: number) => string) | undefined {
  if (zone !== "UTC" && !zone.includes("/")) return undefined;
  const how = { dateStyle: "short", timeStyle: "medium", timeZone: zone } as const;
  try {
    const clock = new Intl.DateTimeFormat("sv-SE", how);
    return (at) => clock.format(at).replace(" ", "T");
  } catch {
    return undefined;
  }
}

/** What a call gives for it, in words; "" for nothing. */
const given = (input: unknown, key: string) => {
  const its = field(input, key);
  return its === undefined || its === null ? "" : String(its);
};
/** How long a new event is: half an hour where nobody says. Nothing for what the app does not take. */
function lengthIn(input: unknown): number | undefined {
  const hours = given(input, "event_duration_hour");
  const minutes = given(input, "event_duration_minutes") || (hours ? "0" : "30");
  if (!/^\d+$/.test(hours || "0") || !/^[1-5]?\d$/.test(minutes)) return undefined;
  return Number(hours) * HOUR + Number(minutes) * MINUTE || undefined;
}

/** `from` alone where nobody knows how long it is. */
type When = { span?: Span; days?: Days; from?: number };
/**
 * When a call puts an event, with what the app takes for what is not said (docs.composio.dev, Google
 * Calendar), or nothing where that is not certain: the call's own words are shown then.
 */
function whenIn(input: unknown, isNew: boolean, was?: CalendarEvent): When | undefined {
  const [start, end] = TIMES[isNew ? "add" : "change"].map((key) => given(input, key));
  const [first, after] = isNew ? WHOLE.map((key) => given(input, key)) : [start, end];
  if (!isNew && !start && !end) return was;
  const days = isNew && (start || end) ? undefined : daysOf(first, after);
  if (days) return { days };
  if (isNew && (first || after)) return undefined;
  const zone = given(input, "timezone") || "UTC";
  const from = start ? timeOf(start, zone) : was?.span?.from;
  if (from === undefined || Number.isNaN(from)) return undefined;
  const long = isNew ? lengthIn(input) : was?.span && was.span.to - was.span.from;
  const to = end ? timeOf(end, zone) : long && from + long;
  if (to === undefined) return isNew ? undefined : { from };
  return to > from ? { span: { from, to } } : undefined;
}
const WHOLE = ["start_date", "end_date"];
const TIMES = { add: ["start_datetime", "end_datetime"], change: ["start_time", "end_time"] };
const LENGTH = ["event_duration_hour", "event_duration_minutes"];
/** Two of them as one: whether it is another time. */
const asOne = ({ span, days, from }: When = {}) =>
  [span?.from ?? from, span?.to, days?.first, days?.after].join();

/** "one hour", "45 minutes", "1 h 30 min". */
export function howLong(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return `${minutes} minutes`;
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (rest) return `${hours} h ${rest} min`;
  return `${inWords(hours)} hour${hours === 1 ? "" : "s"}`;
}

const listed = (names: readonly string[]) => new Intl.ListFormat("en-GB").format(names);

type Act = "move" | "add" | "change" | "cut";
const WORDS: Record<Act, Record<Is, string>> = {
  move: {
    ...{ asks: "Not moved yet", works: "Moving", done: "Moved" },
    ...{ failed: "Did not work", left: "Not moved" },
  },
  add: {
    ...{ asks: "Not added yet", works: "Adding", done: "Added" },
    ...{ failed: "Did not work", left: "Not added" },
  },
  change: {
    ...{ asks: "Not changed yet", works: "Changing", done: "Changed" },
    ...{ failed: "Did not work", left: "Not changed" },
  },
  cut: {
    ...{ asks: "Not deleted yet", works: "Deleting", done: "Deleted" },
    ...{ failed: "Did not work", left: "Not deleted" },
  },
};
const ACTS: Record<string, Act> = {
  googlecalendar__GOOGLECALENDAR_CREATE_EVENT: "add",
  googlecalendar__GOOGLECALENDAR_PATCH_EVENT: "change",
  googlecalendar__GOOGLECALENDAR_DELETE_EVENT: "cut",
};
export const isCalendar = (name: string) => Object.hasOwn(ACTS, name);

export function CalendarChange({ doing }: { doing: Doing }) {
  const { calls, zone } = useContext(AroundIt);
  const { team, person } = useShared();
  const { id, name, input, is, asked } = doing;
  const isNew = ACTS[name] === "add";
  // As it was before this, which may itself have been read again since.
  const mine = calls.findIndex(({ callId }) => callId === id);
  const before = mine < 0 ? calls : calls.slice(0, mine);
  const events = eventsIn(before);
  const eventId = isNew ? "" : words(input, "event_id");
  const read = eventId ? events.find((event) => event.id === eventId) : undefined;
  const day = eventId && !read ? events.find(({ series }) => series === eventId) : undefined;
  // Of a series that was seen as one of its days alone, nobody knows when it began.
  const was = read ?? (day && { ...day, span: undefined, days: undefined });
  const goes = ACTS[name] === "cut" ? was : whenIn(input, isNew, was);
  const isMove = ACTS[name] === "change" && !!goes && goes !== was && asOne(goes) !== asOne(was);
  // So the calendar says that it is deleted.
  const isCut = ACTS[name] === "change" && words(input, "status") === "cancelled";
  const act = isCut ? "cut" : isMove ? "move" : ACTS[name];

  // One of the team is called by name, by that address alone: a name is whatever somebody wrote there.
  const mates = new Map(team?.map((one) => [one.email?.toLowerCase(), one]));
  const mateOf = ({ email }: Guest) => mates.get(email.toLowerCase());
  const nameOf = (guest: Guest) => {
    const name = mateOf(guest)?.displayName;
    const first = name?.split(" ", 1)[0];
    const same = team?.filter(({ displayName }) => displayName.split(" ", 1)[0] === first);
    return (same?.length === 1 ? first : name) || plainly(guest.email);
  };
  const called = (who: readonly Guest[]) =>
    who.length > 3 ? [`${who.length} others`] : who.map(nameOf);
  const isOther = (one: Guest) => !one.isSelf && !one.isRoom && mateOf(one)?.id !== person;
  const invites = field(input, "attendees");
  const isGiven = invites !== undefined && invites !== null;
  const named = invitesIn(invites);
  const all = isGiven ? named.flatMap(invited) : (was?.guests ?? []);
  const guests = all.filter(isOther);
  // The app takes those who are given for all of them.
  const stay = new Set(all.map(({ email }) => email.toLowerCase()));
  const out = (was?.guests ?? []).filter(({ email }) => !stay.has(email.toLowerCase()));

  const sends = field(input, "send_updates");
  const isUnsaid = sends === undefined || sends === null;
  // A new event tells them unless it is told not to. Of a change, the app does not say what it does.
  const isTold = isUnsaid ? isNew : [true, "true", "all"].includes(sends as string);
  const told = [...guests, ...out.filter(isOther)];
  const free =
    goes?.span && is === "asks" ? freeAt(before, goes.span.from, goes.span.to) : new Set<string>();
  const who = [
    ...guests.filter(({ email }) => free.has(email)).map(nameOf),
    ...(all.some(({ isRoom, email }) => isRoom && free.has(email)) ? ["the room"] : []),
  ];
  const facts: { icon: IconName; says: string }[] = [];
  if (who.length)
    facts.push({
      icon: "check",
      says: `${listed(who).replace(/^the/, "The")} ${who.length > 1 ? "are" : "is"} free`,
    });
  if (told.length && isTold && (is === "asks" || is === "done"))
    facts.push({
      icon: "mail",
      says:
        is === "done"
          ? `${listed(called(told))} got a mail about it`
          : `${listed(called(told))} ${told.length > 1 ? "get" : "gets"} a mail`,
    });
  if (told.length && isUnsaid && !isNew && is === "asks")
    facts.push({ icon: "mail", says: `${listed(called(told))} may get a mail` });
  if (is === "done" && all.some(({ isRoom }) => isRoom) && act === "move")
    facts.push({ icon: "check", says: "The room moved too" });

  const [now, next] = [was?.title || titleIn(asked?.line, eventId), words(input, "summary")];
  // Its new name is no name of it yet.
  const title = (isNew || is === "done" ? next || now : now) || "An event";
  const dates = datesIn(zone);
  const line = [
    guests.length > 0 && `With ${listed(called(guests))}`,
    ...sayWhen(goes, zone),
    was?.series === eventId && eventId && "every time it repeats",
    isNew && given(input, "recurrence") && "repeats",
  ].filter(Boolean);
  // All that the card does not say in its own way; an event that it knows needs no id beside its name.
  const shown = new Set([
    ...(goes ? [...TIMES[isNew ? "add" : "change"], ...(isNew ? [...WHOLE, ...LENGTH] : [])] : []),
    ...(goes && words(input, "timezone") === zone ? ["timezone"] : []),
    ...(was ? ["event_id"] : []),
    ...(isTold ? ["send_updates"] : []),
    ...(words(input, "calendar_id") === "primary" ? ["calendar_id"] : []),
    ...(next === title ? ["summary"] : []),
  ]);
  const addresses = (who: readonly Guest[]) => who.map(({ email }) => plainly(email)).join(", ");
  const rest = [
    ...formatToolArgs(input)
      .filter(({ key }) => !shown.has(key))
      .map((row) =>
        row.key === "attendees" && named.length > 0 && named.every(addressOf)
          ? { ...row, value: plainly(named.map(asLine).join("\n")), code: false }
          : row,
      ),
    ...(guests.length > 3 && !isGiven
      ? [{ key: "=guests", label: "Guests", value: addresses(guests), code: false }]
      : []),
    ...(out.length
      ? [{ key: "=out", label: "Taken out", value: addresses(out), code: false }]
      : []),
  ];
  const span = goes?.span;
  const others = events.flatMap((one) =>
    span && one.span && one !== read && !(one.series && one.series === eventId)
      ? dates.day(one.span.from) === dates.day(span.from)
        ? [{ id: one.id, ...one.span }]
        : []
      : [],
  );
  // What the app calls what is named by an id, but for the name that is the title here.
  const names = asked?.line
    ?.split("\n")
    .filter((one) => !one.includes(` named ${eventId} “${title}”`))
    .join("\n");
  const stays =
    is === "left" && was?.span && act === "move" ? `Stays at ${dates.time(was.span.from)}` : "";
  return (
    <Result
      is={is}
      label={asked?.title ?? "A change in your calendar"}
      app="googlecalendar"
      icon="calendar"
      title={title}
      line={line.length ? upper(line.join(", ")) : undefined}
      word={stays || WORDS[act][is]}
      facts={<Facts facts={facts} />}
      asked={asked && (act === "move" ? { ...asked, options: moves(asked.options) } : asked)}
    >
      {span && (
        <DayLine
          title={title}
          was={act === "move" ? was?.span : undefined}
          goes={span}
          others={others}
          is={is}
          act={act}
          zone={zone}
        />
      )}
      {names && <p className="result-line selectable">{plainly(names)}</p>}
      <ArgRows rows={rest} />
      {doing.why && <p className="result-line">{doing.why}</p>}
    </Result>
  );
}

/** How long it is, and which day where that is not today: the line of the day has the hours. */
function sayWhen({ span, days, from }: When = {}, zone?: string): string[] {
  const dates = datesIn(zone);
  if (span) {
    const [day, last] = [dates.day(span.from), dates.day(span.to)];
    return [
      howLong(span.to - span.from),
      ...(day === dates.day(Date.now()) ? [] : [day]),
      ...(day === last ? [] : [`until ${dates.when(span.to)}`]),
    ];
  }
  if (days) {
    // A day has no zone.
    const day = (date: string, less = 0) => datesIn("UTC").day(Date.parse(date) - less);
    const [first, last] = [day(days.first), day(days.after, 24 * HOUR)];
    return first === last ? [`all day on ${first}`] : ["all day", `${first} to ${last}`];
  }
  return from === undefined ? [] : [`from ${dates.when(from)}`];
}

const moves = (options: readonly { id: string; label: string }[]) =>
  options.map((one) =>
    one.id === "approve"
      ? { ...one, label: "Move it" }
      : one.id === "deny"
        ? { ...one, label: "Not now" }
        : one,
  );

/** What the hub was told that the event is called: "Google Calendar named ev1 “Team lunch”." */
const titleIn = (line = "", id = "") =>
  id ? line.split(` named ${id} “`)[1]?.split("”.", 1)[0] : undefined;

/** The name on a block as wide as an hour: all of it, or what it is: "Lunch" with somebody, a "Review". */
export function shortTitle(title: string): string {
  if (title.length <= 9) return title;
  const [what] = title.trim().split(/\s+(?:with|for|about|at|in|on|and)\s+/i, 1);
  return upper(what.split(/\s+/).at(-1) ?? "");
}

/** A day from 9 to 19, or longer where something is outside of that. */
function DayLine(props: {
  title: string;
  was?: Span;
  goes: Span;
  others: readonly (Span & { id?: string })[];
  is: Is;
  act: Act;
  zone?: string;
}) {
  const { goes, others, is, act, zone, title } = props;
  const dates = datesIn(zone);
  const hour = (at: number) => {
    const [h, m] = dates.time(at).split(":").map(Number);
    return h + m / 60;
  };
  // One that was on another day has no place on this line.
  const was =
    props.was && dates.day(props.was.from) === dates.day(goes.from) ? props.was : undefined;
  const span = ({ from, to }: Span) => {
    const start = hour(from);
    return { start, end: Math.min(24, start + (to - from) / HOUR) };
  };
  const spans = [goes, ...(was ? [was] : []), ...others].map(span);
  const lo = Math.min(9, ...spans.map(({ start }) => Math.floor(start)));
  const hi = Math.max(19, ...spans.map(({ end }) => Math.ceil(end)));
  const at = (h: number) => ((h - lo) / (hi - lo)) * 100;
  const place = (one: Span): CSSProperties => {
    const { start, end } = span(one);
    return { left: `${at(start)}%`, width: `${at(end) - at(start)}%` };
  };
  const isThere = is === "done" || (act !== "move" && act !== "add");
  const isGone = act === "cut" && is === "done";
  const [from, to] = [was, goes].map((one) => {
    if (!one) return 0;
    const { start, end } = span(one);
    return at((start + end) / 2) * 10;
  });
  // On the narrowest card "15:00" is an eighth of the line, and no hour is written over another.
  const WIDE = 13;
  const mark = at(span(goes).start);
  const marks = [was, goes].flatMap((one) => {
    const x = one ? at(span(one).start) : mark;
    return one && (one === goes || Math.abs(x - mark) > WIDE) ? [{ x, time: one.from }] : [];
  });
  const says = dates.time(goes.from);
  const until = dates.time(goes.to);
  const its = title.charAt(0).toLowerCase() + title.slice(1);
  const label = isThere
    ? `Your day: ${its} ${act === "cut" ? "from" : "is now from"} ${says} to ${until}`
    : was
      ? `Your day: ${its} from ${dates.time(was.from)} to ${dates.time(was.to)}, and it would go to ${says} until ${until}`
      : `Your day: ${its} would be from ${says} to ${until}`;
  return (
    <div className="day-line">
      {was && (
        <div className="day-line-way" data-is={is} aria-hidden="true">
          <svg
            width="100%"
            height="34"
            viewBox="0 0 1000 34"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d={way(from, to)} vectorEffect="non-scaling-stroke" />
          </svg>
          <svg
            width="12"
            height="10"
            viewBox="0 0 12 10"
            aria-hidden="true"
            style={{ left: `calc(${to / 10}% - 6px)` }}
          >
            <path d="M1.5 2L6 8L10.5 2" />
          </svg>
        </div>
      )}
      <div className="day-line-hours" role="img" aria-label={label}>
        {others.map((one) => (
          <span key={one.id ?? one.from} className="day-line-other" style={place(one)} />
        ))}
        {was && (
          <Block is={isThere ? "ghost" : "here"} style={place(was)}>
            {!isThere && shortTitle(title)}
          </Block>
        )}
        {!(was && is === "left") && (
          <Block is={isThere && !isGone ? "here" : "ghost"} style={place(goes)}>
            {isGone ? "" : isThere ? shortTitle(title) : "Here"}
          </Block>
        )}
      </div>
      <div className="day-line-marks" aria-hidden="true">
        {marks.every(({ x }) => x > 5) && <span style={{ left: 0 }}>{lo}</span>}
        {marks.map(({ x, time }) => (
          <span key={time} style={{ left: `min(${x}%, calc(100% - 36px))` }}>
            {dates.time(time)}
          </span>
        ))}
        {marks.every(({ x }) => x < 97 - WIDE) && <span data-end>{hi}</span>}
      </div>
    </div>
  );
}

const Block = (props: { is: "here" | "ghost"; style: CSSProperties; children?: ReactNode }) => (
  <span className="day-line-block" data-is={props.is} style={props.style}>
    <span className="cut">{props.children}</span>
  </span>
);

/** The way from one hour to the other, on a line of a thousand. */
function way(from: number, to: number): string {
  const back = to < from ? -1 : 1;
  const bend = Math.min(1, Math.abs(to - from) / 90) * back;
  return `M${from} 32C${from + 30 * bend} 2 ${to - 35 * bend} 2 ${to - 2 * back} 27`;
}
