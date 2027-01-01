// What the person's reminders and tasks are held to, and the words for when they come: one set of rules for
// their agent's tool (agent/tools/schedules.ts) and for their own page (schedule-routes.ts).
/// <reference lib="esnext.temporal" />
import type { ScheduleExpression } from "eve/schedules";
import * as z from "zod";
import type { Person } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import { transaction } from "#lib/db.ts";
import {
  isQuietAt,
  localDateInTimeZone,
  localTimeInTimeZone,
  validateScheduleExpression,
} from "#lib/scheduler.ts";

/** The most that a person has on at once, and how many of them may be tasks. */
const MOST = 20;
const MOST_TASKS = 10;
/** How often one task comes in a day: each time is a turn on the person's own plan. */
export const MOST_A_DAY = 4;
/** The most characters that one has. */
export const MOST_WORDS = 1_000;

/** Its words, on one line from the start: what is looked at for an address, shown and kept is the same. */
export const words = z
  .string()
  .overwrite((text) => cleanText(text, Number.POSITIVE_INFINITY))
  .max(MOST_WORDS);

/** When one comes: in so many minutes, at a time where they are, or again and again by the clock there. */
export type When = { in_minutes?: number; at?: string; cron?: string };

/** The numbers from `min` to `max` that one field of a checked cron stands for. */
const numbersIn = (field: string, min: number, max: number) =>
  Array.from({ length: max - min + 1 }, (_, n) => min + n).filter((n) =>
    field.split(",").some((part) => {
      const [range = "", step] = part.split("/");
      const [from = min, to = step ? max : from] =
        range === "*" ? [min, max] : range.split("-").map(Number);
      return n >= from && n <= to && (n - from) % Number(step ?? 1) === 0;
    }),
  );

/** The times of day, HH:MM, that a checked cron with one minute comes at, on the days that it does. */
export function timesOf(cron: string) {
  const [minute = "", hours = ""] = cron.split(" ");
  const two = (n: number | string) => String(n).padStart(2, "0");
  return numbersIn(hours, 0, 23).map((hour) => `${two(hour)}:${two(minute)}`);
}

/** The dates, the months and the weekdays, from Sunday as 0, that a checked cron comes on. */
export function daysOf(cron: string) {
  const [, , dates = "", months = "", days = ""] = cron.split(" ");
  return {
    ...{ on: numbersIn(dates, 1, 31), of: numbersIn(months, 1, 12) },
    by: numbersIn(days, 0, 6),
  };
}

const and = (words: string[]) => new Intl.ListFormat("en-GB").format(words);
/** The first is a Sunday, and the first of a month that begins the year. */
const nameOf = (as: Intl.DateTimeFormatOptions, month: number, day: number) =>
  new Intl.DateTimeFormat("en-GB", { ...as, timeZone: "UTC" }).format(
    new Date(Date.UTC(2023, month, day)),
  );
const weekdays = (by: number[]) => and(by.map((day) => nameOf({ weekday: "long" }, 0, day + 1)));
const monthNames = (of: number[]) =>
  and(of.map((month) => nameOf({ month: "long" }, month - 1, 1)));
const isWeekdays = (by: number[]) => by.join() === "1,2,3,4,5";

/** When one comes, as its card says it. */
export function whenWords({ in_minutes, at, cron }: When) {
  if (in_minutes) {
    const [hours, days] = [Math.floor(in_minutes / 60), Math.floor(in_minutes / 1440)];
    const parts = Object.entries({ day: days, hour: hours % 24, minute: in_minutes % 60 });
    const words = parts.flatMap(([unit, n]) => (n ? [`${n} ${unit}${n === 1 ? "" : "s"}`] : []));
    return `in ${and(words)}`;
  }
  if (at) {
    const how = { dateStyle: "full", timeZone: "UTC" } as const;
    return `on ${new Intl.DateTimeFormat("en-GB", how).format(new Date(`${at}Z`))} at ${at.slice(11)}`;
  }
  if (!cron) return "";
  const { on, of, by } = daysOf(cron);
  const weekday = isWeekdays(by) ? "weekday" : weekdays(by);
  return [
    on.length < 31 ? `on day ${and(on.map(String))}` : `every ${by.length < 7 ? weekday : "day"}`,
    ...(of.length < 12 ? [`in ${monthNames(of)}`] : on.length < 31 ? ["of each month"] : []),
    `at ${and(timesOf(cron))}`,
  ].join(" ");
}

const ordinal = new Intl.PluralRules("en", { type: "ordinal" });
const ENDS: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "st", two: "nd", few: "rd" };
const nth = (n: number) => `${n}${ENDS[ordinal.select(n)] ?? "th"}`;

/**
 * The days that one comes on, as the page has them beside its time: "Today", "Every Monday", "The 1st of
 * each month". `today` is the date where they are.
 */
export function dayWords({ at = "", cron }: Pick<When, "at" | "cron">, today: string): string {
  if (!cron) {
    const day = new Date(at.slice(0, 10));
    const away = (day.getTime() - Date.parse(today)) / 86_400_000;
    if (away === 0 || away === 1) return away ? "Tomorrow" : "Today";
    return new Intl.DateTimeFormat("en-GB", {
      ...{ weekday: "long", day: "numeric", month: "long", timeZone: "UTC" },
      ...(away > 364 && { year: "numeric" }),
    })
      .format(day)
      .replace(",", "");
  }
  const { on, of, by } = daysOf(cron);
  const isSome = of.length < 12;
  const every = isWeekdays(by) ? "Weekdays" : `Every ${by.length < 7 ? weekdays(by) : "day"}`;
  const days =
    on.length < 31
      ? `The ${and(on.map(nth))} of ${isSome ? monthNames(of) : "each month"}`
      : `${every}${isSome ? ` in ${monthNames(of)}` : ""}`;
  const often = timesOf(cron).length;
  if (often === 24) return days === "Every day" ? "Every hour" : `${days}, every hour`;
  return often > 1 ? `${days}, ${often} times a day` : days;
}

/** The moment that the clocks there show this; none where they skip it as summer time begins. */
function momentOf(at: string, zone: string) {
  const there = Temporal.PlainDateTime.from(at).toZonedDateTime(zone);
  return there.toPlainDateTime().equals(at) ? new Date(there.epochMilliseconds) : undefined;
}

/**
 * When it comes next, as the clock (EventBridge Scheduler) has it, which skips a time that the clocks there
 * do. For one that comes once its moment, also a past one. None for a day that there never is, 30 February. One
 * that repeats is not counted at the times of day that are `skipped`.
 */
export function comesNext(
  expression: ScheduleExpression,
  now = new Date(),
  skipped: (time: string) => boolean = () => false,
): Date | undefined {
  const { timezone = "UTC" } = expression;
  if (expression.type === "single") return momentOf(expression.at, timezone);
  const { on, of, by } = daysOf(expression.cron);
  const times = timesOf(expression.cron).filter((time) => !skipped(time));
  if (!times.length) return undefined;
  const today = Temporal.PlainDate.from(localDateInTimeZone(now, timezone));
  // The rarest day is 29 February, eight years apart around 2100.
  for (let ahead = 0; ahead <= 8 * 366; ahead++) {
    const day = today.add({ days: ahead });
    if (!on.includes(day.day) || !of.includes(day.month) || !by.includes(day.dayOfWeek % 7))
      continue;
    for (const time of times) {
      const moment = momentOf(`${day}T${time}`, timezone);
      if (moment && moment > now) return moment;
    }
  }
  return undefined;
}

/** eve makes a schedule's name of the one it is created with, and a caller cannot choose it. */
export const isTaskName = (name = "") => name.startsWith("task--");

/** Where they are, when they want quiet, and what they have on, the oldest first. */
export async function standing(person: Person) {
  const [row, on] = await transaction(person, async (query) => {
    const [row] = await query<{ zone: string | null; from: string | null; to: string | null }>(
      `select p.time_zone as zone, to_char(pr.quiet_start, 'HH24:MI') as "from",
              to_char(pr.quiet_end, 'HH24:MI') as "to"
         from person p left join profile pr on pr.person_id = p.id
        where p.id = $1`,
      [person.personId],
    );
    // eve's own list has every one that ever came, too.
    const on = await query<{ name: string }>(
      `select name from schedule
        where collection in ('reminder', 'task') and state = 'active' and removed_at is null
        order by created_at, id`,
    );
    return [row, on.map(({ name }) => name)] as const;
  });
  const local = (time: Date) =>
    `${localDateInTimeZone(time, row?.zone)}T${localTimeInTimeZone(time, row?.zone)}`;
  const { zone = null, from = null, to = null } = row ?? {};
  return { zone, from, to, on, local, now: local(new Date()) };
}
export type Standing = Awaited<ReturnType<typeof standing>>;

/** When it comes: a time that is counted in minutes is kept in UTC. */
export function expressionOf({ in_minutes, at, cron }: When, zone: string | null) {
  const timezone = zone ?? "UTC";
  if (cron) return { type: "cron", cron, timezone } satisfies ScheduleExpression;
  if (at) return { type: "single", at, timezone } satisfies ScheduleExpression;
  if (!in_minutes) return undefined;
  const moment = new Date((Math.ceil(Date.now() / 60_000) + in_minutes) * 60_000);
  return {
    ...{ type: "single", at: moment.toISOString().slice(0, 16), timezone: "UTC" },
  } satisfies ScheduleExpression;
}

/** Its time as they read a clock, and the times of day that it comes at. */
export function timeOf(expression: ScheduleExpression, { zone, local }: Standing) {
  const { timezone = "UTC" } = expression;
  if (expression.type === "cron")
    return {
      time: { cron: expression.cron, time_zone: timezone },
      times: timesOf(expression.cron),
    };
  const time =
    timezone === "UTC"
      ? { at: local(new Date(`${expression.at}Z`)), time_zone: zone ?? "UTC" }
      : { at: expression.at, time_zone: timezone };
  return { time, times: [time.at.slice(11)] };
}

/** Why one cannot be: by a code, which the page has its own words for, and as their agent is told. */
export type Refusal = {
  code:
    | "no_time_zone"
    | "in_the_past"
    | "invalid_schedule"
    | "too_often"
    | "in_quiet_hours"
    | "too_many";
  reason: string;
};

/** Whether a checked cron comes more than once an hour, or as a task more than so often a day. */
export const isTooOften = (cron: string, isTask: boolean) =>
  !/^\d+ /.test(cron) || (isTask && timesOf(cron).length > MOST_A_DAY);

/** Why it cannot come then. A task does nothing in their quiet hours, and nor does their brief. */
export function badTime(when: When, isTask: boolean, state: Standing): Refusal | undefined {
  const { at, cron } = when;
  const { zone, now, from, to } = state;
  if ((at || cron) && !zone)
    return {
      code: "no_time_zone",
      reason: "Their time zone is not known. Ask for it, and save it with change_profile.",
    };
  if (at && at <= now)
    return { code: "in_the_past", reason: `${at} has passed: where they are it is ${now}.` };
  const expression = expressionOf(when, zone);
  try {
    if (expression) validateScheduleExpression(expression);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "That is no time.";
    return { code: "invalid_schedule", reason };
  }
  if (cron && isTooOften(cron, isTask))
    return {
      code: "too_often",
      reason: `A reminder comes at most hourly, a task at most ${MOST_A_DAY} times a day.`,
    };
  // A reminder comes in them without a notification. What is due then as a task is skipped, as a brief is.
  const quiet =
    isTask &&
    expression &&
    timeOf(expression, state).times.find((time) => isQuietAt(time, from, to));
  if (quiet)
    return {
      code: "in_quiet_hours",
      reason: `${quiet} is in their quiet hours, ${from} to ${to}, when no task is done.`,
    };
  return undefined;
}

/** Why there is no room for one more beside those that are on. */
export function noRoom(isTask: boolean, on: readonly string[]): Refusal | undefined {
  const full = (most: string) => ({
    ...{ code: "too_many" as const },
    reason: `${most} are on, which is the most. They can stop one first.`,
  });
  if (on.length >= MOST) return full(`${MOST}`);
  return isTask && on.filter(isTaskName).length >= MOST_TASKS
    ? full(`${MOST_TASKS} tasks`)
    : undefined;
}

/** Whoever counts them and adds one holds this (`oneAtATime`), or several at once would go over the most. */
export const countedKey = (person: Person) => `schedules:${person.personId}`;
