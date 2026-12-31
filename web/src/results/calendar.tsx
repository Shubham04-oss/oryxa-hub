// A change in the calendar, with the line of its day: what else is on it, where the event was and where it
// goes. What the chat has not read of the calendar is not there.
import type { EveToolPart } from "eve/react";
import { type CSSProperties, type ReactNode, useContext } from "react";
import { datesIn } from "../data/settings.ts";
import { useShared } from "../shared.tsx";
import { answerOf, field, type Is } from "../tool-row.tsx";
import type { IconName } from "../ui.tsx";
import { formatToolArgs } from "./args.ts";
import { ArgRows, AroundIt, type Doing, Facts, Result } from "./result.tsx";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Guest = { email: string; name?: string; isRoom: boolean; isSelf: boolean };
export type CalendarEvent = {
  id?: string;
  title: string;
  from: number;
  to: number;
  guests: readonly Guest[];
};

const words = (value: unknown, key: string) => {
  const found = field(value, key);
  return typeof found === "string" ? found : "";
};

function guestsIn(value: unknown): Guest[] {
  const all = field(value, "attendees");
  if (!Array.isArray(all)) return [];
  return all.flatMap((one) => {
    const email = typeof one === "string" ? one : words(one, "email");
    if (!email) return [];
    return {
      email,
      name: words(one, "displayName") || undefined,
      isRoom: field(one, "resource") === true || email.endsWith("@resource.calendar.google.com"),
      isSelf: field(one, "self") === true,
    };
  });
}

/** Every event with a time that the agent read in this chat, each as it was read last. */
export function eventsIn(calls: readonly EveToolPart[]): CalendarEvent[] {
  const events = new Map<string, CalendarEvent>();
  const look = (value: unknown, depth = 0) => {
    if (depth > 6 || typeof value !== "object" || value === null) return;
    const [from, to] = ["start", "end"].map((key) =>
      Date.parse(words(field(value, key), "dateTime")),
    );
    if (!Number.isNaN(from) && !Number.isNaN(to)) {
      if (field(value, "status") === "cancelled") return;
      const [id, title] = [words(value, "id"), words(value, "summary")];
      events.set(id || `${from} ${title}`, {
        ...{ id: id || undefined, title, from, to, guests: guestsIn(value) },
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
      if (Array.isArray(slots) && slots.some(fits)) free.add(id);
      else free.delete(id);
    }
  }
  return free;
}

/** A time that may come without its zone, which is then `zone`, or this browser's own. */
export function timeOf(text: string, zone?: string): number {
  if (!text || /(?:z|[+-]\d\d:?\d\d)$/i.test(text) || !/T\d/.test(text)) return Date.parse(text);
  const [there, utc] = [zoned(zone), Date.parse(`${text}Z`)];
  // What a clock there shows as it is that time in Greenwich says how far it is off.
  const off = Date.parse(`${there(utc)}Z`) - utc;
  return utc - off;
}
/** "2026-12-31T15:00:00" on a clock of that zone. */
const zoned = (zone?: string) => {
  const how = { dateStyle: "short", timeStyle: "medium" } as const;
  const write = (timeZone?: string) => new Intl.DateTimeFormat("sv-SE", { ...how, timeZone });
  let clock = write();
  try {
    clock = write(zone);
  } catch {
    // one that this browser does not know
  }
  return (at: number) => clock.format(at).replace(" ", "T");
};

const NUMBERS = ["", "one", "two", "three", "four", "five", "six"];
/** "one hour", "45 minutes", "1 h 30 min". */
export function howLong(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return `${minutes} minutes`;
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (rest) return `${hours} h ${rest} min`;
  return `${NUMBERS[hours] ?? hours} hour${hours === 1 ? "" : "s"}`;
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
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
  const { faces, person } = useShared();
  const { id, name, input, is, asked } = doing;
  const its = words(input, "timezone") || zone;
  // As it was before this, which may itself have been read again since.
  const mine = calls.findIndex(({ callId }) => callId === id);
  const before = mine < 0 ? calls : calls.slice(0, mine);
  const events = eventsIn(before);
  const eventId = words(input, "event_id");
  const was = eventId ? events.find((event) => event.id === eventId) : undefined;
  const from = timeOf(words(input, "start_time") || words(input, "start_datetime"), its);
  const long =
    Number(field(input, "event_duration_hour") ?? 0) * HOUR +
    Number(field(input, "event_duration_minutes") ?? 0) * MINUTE;
  const until = timeOf(words(input, "end_time") || words(input, "end_datetime"), its);
  const to = Number.isNaN(until) ? from + (long || (was ? was.to - was.from : HOUR)) : until;
  const isTimed = !Number.isNaN(from) && to > from;
  const isMove = ACTS[name] === "change" && isTimed && (!was || was.from !== from || was.to !== to);
  const act = isMove ? "move" : ACTS[name];
  const goes = isTimed ? { from, to } : was;

  const nameOf = (guest: Guest) => {
    const local = guest.email.split("@", 1)[0].split(/[.+_]/, 1)[0];
    return guest.name?.split(" ", 1)[0] || upper(local);
  };
  const given = guestsIn(input);
  const all = given.length ? given : (was?.guests ?? []);
  const me = faces.get(person)?.name;
  const guests = all.filter((one) => !one.isSelf && !one.isRoom && (!me || one.name !== me));
  const names = guests.length > 3 ? [`${guests.length} others`] : guests.map(nameOf);
  const hasRoom = all.some(({ isRoom }) => isRoom);
  const isTold = [true, "all"].includes(field(input, "send_updates") as string);
  const free = goes && is === "asks" ? freeAt(before, goes.from, goes.to) : new Set<string>();
  const who = [
    ...guests.filter(({ email }) => free.has(email)).map(nameOf),
    ...(all.some(({ isRoom, email }) => isRoom && free.has(email)) ? ["the room"] : []),
  ];
  const facts: { icon: IconName; says: string }[] = [];
  if (who.length)
    facts.push({
      icon: "check",
      says: `${upper(listed(who))} ${who.length > 1 ? "are" : "is"} free`,
    });
  if (names.length && isTold && (is === "asks" || is === "done"))
    facts.push({
      icon: "mail",
      says:
        is === "done"
          ? `${listed(names)} got a mail about it`
          : `${listed(names)} ${names.length > 1 || guests.length > 3 ? "get" : "gets"} a mail`,
    });
  if (is === "done" && hasRoom && act === "move")
    facts.push({ icon: "check", says: "The room moved too" });

  const title = words(input, "summary") || was?.title || titleIn(asked?.line) || "An event";
  const dates = datesIn(zone);
  const day = goes && dates.day(goes.from);
  const isToday = day === dates.day(Date.now());
  const line = [
    names.length > 0 && `With ${listed(names)}`,
    goes && howLong(goes.to - goes.from),
    goes && !isToday && day,
  ].filter(Boolean);
  // All that the card does not say in its own way; an event that it knows needs no id beside its name.
  const shown = new Set([
    ...(isTimed ? ["start_time", "start_datetime", "end_time", "end_datetime", "timezone"] : []),
    ...(isTimed ? ["event_duration_hour", "event_duration_minutes"] : []),
    ...(was ? ["event_id"] : []),
    ...(given.length > 0 && guests.length <= 3 && given.every(({ name }) => name)
      ? ["attendees"]
      : []),
    ...(isTold || !field(input, "send_updates") ? ["send_updates"] : []),
    ...(words(input, "calendar_id") === "primary" ? ["calendar_id"] : []),
    ...(was && words(input, "summary") !== was.title ? [] : ["summary"]),
  ]);
  const rest = formatToolArgs(input).filter(({ key }) => !shown.has(key));
  const same = goes
    ? events.filter((one) => one !== was && dates.day(one.from) === dates.day(goes.from))
    : [];
  // What the app calls what is named by an id, but for the name that is the title here.
  const called = asked?.line
    ?.split("\n")
    .filter((one) => !one.includes(` named ${eventId} “${title}”`))
    .join("\n");
  const stays = is === "left" && was && act === "move" ? `Stays at ${dates.time(was.from)}` : "";
  return (
    <Result
      is={is}
      label={asked?.title ?? "A change in your calendar"}
      icon="calendar"
      title={title}
      line={line.length ? upper(line.join(", ")) : undefined}
      word={stays || WORDS[act][is]}
      facts={<Facts facts={facts} />}
      asked={asked && (act === "move" ? { ...asked, options: moves(asked.options) } : asked)}
    >
      {goes && (
        <DayLine
          title={title}
          was={act === "move" ? was : undefined}
          goes={goes}
          others={same}
          is={is}
          act={act}
          zone={zone}
        />
      )}
      {called && <p className="result-line selectable">{called}</p>}
      <ArgRows rows={rest} />
      {doing.why && <p className="result-line">{doing.why}</p>}
    </Result>
  );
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
const titleIn = (line = "") => /named \S+ “([^”]+)”/.exec(line)?.[1];

/** The name on a block as wide as an hour: all of it, or what it is: "Lunch" with somebody, a "Review". */
export function shortTitle(title: string): string {
  if (title.length <= 9) return title;
  const [what] = title.trim().split(/\s+(?:with|for|about|at|in|on|and)\s+/i, 1);
  return upper(what.split(/\s+/).at(-1) ?? "");
}

type Span = { from: number; to: number };

/** A day from 9 to 19, or longer where something is outside of that. */
function DayLine(props: {
  title: string;
  was?: Span;
  goes: Span;
  others: readonly CalendarEvent[];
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
  const marks = [was, goes].flatMap((one) => (one ? [at(span(one).start)] : []));
  const free = (x: number) => marks.every((mark) => Math.abs(mark - x) > 5);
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
        {free(0) && <span style={{ left: 0 }}>{lo}</span>}
        {[was, goes].map(
          (one, index) =>
            one && (
              <span key={index ? "goes" : "was"} style={{ left: `${at(span(one).start)}%` }}>
                {dates.time(one.from)}
              </span>
            ),
        )}
        {free(97) && <span data-end>{hi}</span>}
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
