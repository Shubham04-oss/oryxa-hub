/// <reference lib="esnext.temporal" />
// What is next today in the person's own Google Calendar and when they are free, for their own Home
// (docs/design.md, section 8). Only read, and in this process's memory for some minutes: no row, event or
// log has any of it.
import { setTimeout as sleep } from "node:timers/promises";
import type { Person } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import {
  type CalendarEvent,
  type ComposioSettings,
  ComposioUnavailable,
  composio,
} from "#lib/composio.ts";
import { transaction } from "#lib/db.ts";
import { isValidTimeZone } from "#lib/scheduler.ts";

/** The page waits no longer. What comes later is there for the next look. */
const WAITS_MS = 2_000;
const KEPT_MS = 5 * 60_000;
/** Until it is asked again after it could not be read. */
const AGAIN_MS = 60_000;
/** Less than this is no free time to speak of. */
const FREE_MS = 60 * 60_000;

type Span = { at: string; until: string };
export type Calendar = { next?: { title: string } & Span; free?: Span };
type Timed = { title: string; start: number; end: number; busy: boolean };

/** Whether the person goes to it. Where they work is a note on the day, and nothing to go to. */
const isTheirs = ({ status, eventType, attendees }: CalendarEvent) =>
  status !== "cancelled" &&
  eventType !== "workingLocation" &&
  !attendees?.some((one) => one.self && one.responseStatus === "declined");

/** Whether a whole-day one, such as leave, takes all of this day. Its `end` is the day after its last. */
const takesDay = (events: readonly CalendarEvent[], today: string) =>
  events.some(
    (one) =>
      isTheirs(one) &&
      one.transparency !== "transparent" &&
      one.start.date !== undefined &&
      one.start.date <= today &&
      (one.end.date ?? "") > today,
  );

/** The ones with a time that the person goes to, the earliest first. */
const timed = (events: readonly CalendarEvent[]): Timed[] =>
  events
    .filter(isTheirs)
    .flatMap(({ start, end, summary, transparency }) => {
      // An all-day one has a date alone.
      if (!start.dateTime || !end.dateTime) return [];
      const [from, to] = [Date.parse(start.dateTime), Date.parse(end.dateTime)];
      const title = cleanText(summary ?? "", 120) || "(No title)";
      return [{ title, start: from, end: to, busy: transparency !== "transparent" && to > from }];
    })
    .sort((a, b) => a.start - b.start);

const span = (from: number, to: number): Span => ({
  at: new Date(from).toISOString(),
  until: new Date(to).toISOString(),
});

/** What is still to come of this day. `from` and `to` are their working hours, if they have set any. */
export function restOfDay(
  events: readonly CalendarEvent[],
  now: Temporal.ZonedDateTime,
  { from, to }: { from: string | null; to: string | null },
): Calendar {
  const all = timed(events);
  const next = all.find(({ start }) => start > now.epochMilliseconds);
  const calendar: Calendar = {
    ...(next && { next: { title: next.title, ...span(next.start, next.end) } }),
  };
  if (!from || !to || takesDay(events, now.toPlainDate().toString())) return calendar;
  const clock = (time: string) => now.withPlainTime(time).epochMilliseconds;
  let free = Math.max(now.epochMilliseconds, clock(from));
  let until = clock(to);
  for (const { start, end, busy } of all) {
    if (!busy) continue;
    if (start - free >= FREE_MS) {
      until = Math.min(until, start);
      break;
    }
    free = Math.max(free, end);
  }
  return { ...calendar, ...(until - free >= FREE_MS && { free: span(free, until) }) };
}

/** By the connection, which is one person's, and the day. */
const kept = new Map<string, Promise<CalendarEvent[]>>();

async function read(person: Person, settings: ComposioSettings): Promise<Calendar | undefined> {
  const [me] = await transaction(person, (query) =>
    query<{
      connection: string;
      session: string;
      zone: string | null;
      from: string | null;
      to: string | null;
    }>(
      `select c.id as connection, c.session_id as session, p.time_zone as zone,
              to_char(pr.work_start, 'HH24:MI') as "from", to_char(pr.work_end, 'HH24:MI') as "to"
         from connection c join person p on p.id = c.person_id
              left join profile pr on pr.person_id = p.id
        where c.app = 'googlecalendar' and c.connected_at is not null and c.removed_at is null`,
    ),
  );
  // Without their zone nobody knows which day it is there.
  if (!me?.zone || !isValidTimeZone(me.zone)) return undefined;
  const now = Temporal.Now.zonedDateTimeISO(me.zone);
  const key = `${me.connection} ${now.toPlainDate()}`;
  let events = kept.get(key);
  if (!events) {
    const [from, to] = [now, now.add({ days: 1 })].map((day) =>
      day.startOfDay().toInstant().toString(),
    ) as [string, string];
    events = composio(settings).listEvents(me.session, from, to);
    kept.set(key, events);
    const forget = (ms: number) => void setTimeout(() => kept.delete(key), ms).unref();
    events.then(
      () => forget(KEPT_MS),
      () => forget(AGAIN_MS),
    );
  }
  return restOfDay(await events, now, me);
}

/** Nothing where it is not connected, and on any failure: the page goes on without it. Never throws. */
export const calendarOf = (person: Person, settings: ComposioSettings) =>
  Promise.race([
    sleep(WAITS_MS, undefined, { ref: false }),
    read(person, settings).catch((error: unknown) => {
      // Composio's own failures are in the log already, by their kind alone.
      if (!(error instanceof ComposioUnavailable))
        console.error("calendar not read", { error: error instanceof Error ? error.name : "" });
      return undefined;
    }),
  ]);
