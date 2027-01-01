// Reminders and routines: what comes by itself, at a time the person or their agent set.

import { NotAvailable } from "../ui.tsx";
import { HubError, hubFetch, isCode } from "./auth.ts";
import { hub, signedIn } from "./hub.ts";
import { dateIn } from "./settings.ts";

/** A reminder only says its words. A task is done by an agent, and so is the morning brief. */
export type ScheduleKind = "reminder" | "task" | "brief";

export type Timed = {
  id: string;
  kind: ScheduleKind;
  /** What it says or does, in the person's words. */
  text: string;
  /** The agent that does it, by its id; the main one's for a reminder. */
  agent: string;
  /** Its own chat, once it has one. */
  conversationId: string | null;
  /** Once, at this moment; or again and again, by a cron in the person's own time zone. */
  at?: string;
  cron?: string;
  /** "Every Monday", "Weekdays", "Today": the days in words, without the time. */
  days: string;
  /** "09:00", in the person's own time zone. */
  time: string;
  /** When it comes next; null while it is switched off, or never comes for `quiet`. */
  next: string | null;
  on: boolean;
  /** Why it is on and does not come: its times are in the quiet hours, or its agent is off. An older hub says neither. */
  skipped?: "quiet" | "off";
};

export type Times = {
  /** False on a hub whose clock is not turned on: nothing would come. */
  clock: boolean;
  timeZone: string;
  schedules: readonly Timed[];
};

type NewTimed = { kind: "reminder" | "task"; text: string; agent?: string } & (
  | { at: string; cron?: undefined }
  | { cron: string; at?: undefined }
);
type TimedChange = Partial<Pick<Timed, "text" | "agent" | "on" | "at" | "cron">>;

const path = (id: string) => `schedules/${encodeURIComponent(id)}`;

const listeners = new Set<() => void>();

/** Calls back whenever this page changes one; returns the way to stop listening. */
export function onSchedulesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const schedulesChanged = () => {
  for (const listener of listeners) listener();
};

/** Removed here, and still with the hub until Undo is gone: each with the way to tell it at once. */
const leaving = new Map<string, () => Promise<void>>();

/** Throws NotAvailable on an older hub. */
export async function listSchedules(): Promise<Times> {
  try {
    const times = await hub<Times>("GET", "schedules");
    return { ...times, schedules: times.schedules.filter(({ id }) => !leaving.has(id)) };
  } catch (error) {
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  }
}

/** Tells the hub of one more that is on, and first of those just removed if there is no room otherwise. */
async function withRoom<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (!isCode(error, "too_many") || !leaving.size) throw error;
    await Promise.allSettled([...leaving.values()].map((tell) => tell()));
    return await send();
  }
}

/**
 * Refused with `too_many`, `too_often`, `in_quiet_hours`, `in_the_past`, `no_time_zone`, `clock_off` and
 * more (agent/lib/schedule-routes.ts). A routine is done on their own Claude, or with `onCodex` on that.
 */
export async function addSchedule(one: NewTimed, onCodex: boolean): Promise<Timed> {
  const headers = onCodex ? { "x-oryxa-seat": "codex" } : undefined;
  const { schedule } = await withRoom(() =>
    signedIn(() => hubFetch<{ schedule: Timed }>("POST", "/eve/v1/hub/schedules", one, headers)),
  );
  schedulesChanged();
  return schedule;
}

export async function changeSchedule(id: string, change: TimedChange): Promise<Timed> {
  const { schedule } = await withRoom(() => hub<{ schedule: Timed }>("PATCH", path(id), change));
  schedulesChanged();
  return schedule;
}

/**
 * Takes one off every list at once. The hub, which cannot bring one back, is told by `now`, or as the window
 * goes out of sight, and not at all after `undo`. `onTold` gets how that goes.
 */
export function removeSchedule(id: string, onTold: (going: Promise<void>) => void) {
  const now = async () => {
    if (leaving.get(id) !== now || going) return going;
    going = hub<void>("DELETE", path(id))
      .catch((error) => {
        // Gone already, from another window.
        if (!isCode(error, "schedule_not_found")) throw error;
      })
      .finally(() => {
        leaving.delete(id);
        schedulesChanged();
      });
    onTold(going);
    return going;
  };
  let going: Promise<void> | undefined;
  leaving.set(id, now);
  document.addEventListener("visibilitychange", () => void now().catch(() => {}), { once: true });
  schedulesChanged();
  return {
    now,
    undo: () => {
      if (going || !leaving.delete(id)) return;
      schedulesChanged();
    },
  };
}

// ---- When one comes, as the person sets it

/**
 * How often, as the page offers it: `some` is some days of the week, and `own` a time that only their agent
 * can set, such as twice a day, which the page leaves as it is.
 */
export type Every = "once" | "hour" | "day" | "work" | "some" | "week" | "month" | "own";
export type Rule = {
  every: Every;
  /** For `once`: YYYY-MM-DD. */
  date: string;
  /** For `week` and `some`: 0 is Sunday. */
  days: readonly number[];
  /** For `month`. */
  day: number;
  /** HH:MM */
  time: string;
};

const WORK = [1, 2, 3, 4, 5];

/** "1-5" or "1,3,5" as numbers; unset for what the page does not offer. */
function daysIn(field: string): number[] | undefined {
  const days = field.split(",").flatMap((part) => {
    const [, from, to = from] = /^([0-6])(?:-([0-6]))?$/.exec(part) ?? [];
    if (!from) return [Number.NaN];
    return Array.from({ length: Number(to) - Number(from) + 1 }, (_, i) => Number(from) + i);
  });
  return days.every(Number.isInteger) ? days.toSorted() : undefined;
}

/** What it has now, for the page to change. `today` is the date where the person is. */
export function ruleOf({ at, cron = "", time }: Timed, today: string): Rule {
  const rule = {
    every: "own",
    date: today && dayAfter(today, 1),
    days: [1],
    day: 1,
    time,
  } satisfies Rule;
  if (at) return { ...rule, every: "once", date: at.slice(0, 10), time: at.slice(11, 16) };
  const [minute = "", hour = "", day = "", month = "", week = ""] = cron.split(" ");
  if (!/^\d+$/.test(minute) || month !== "*") return rule;
  if (`${hour} ${day} ${week}` === "* * *") return { ...rule, every: "hour" };
  if (!/^\d+$/.test(hour)) return rule;
  const its = { ...rule, time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}` };
  if (/^\d+$/.test(day) && week === "*") return { ...its, every: "month", day: Number(day) };
  const days = week === "*" ? [] : daysIn(week);
  if (day !== "*" || !days) return rule;
  const some = days.join() === WORK.join() ? "work" : days.length === 1 ? "week" : "some";
  return { ...its, days: days.length ? days : [1], every: days.length ? some : "day" };
}

/** The same for the hub; nothing where it stays as it is. */
export function whenOf(rule: Rule): { at: string } | { cron: string } | undefined {
  const { every, date, days, day, time } = rule;
  if (every === "own") return undefined;
  if (every === "once") return { at: `${date}T${time}` };
  if (every === "hour") return { cron: "0 * * * *" };
  const [hour, minute] = time.split(":").map(Number);
  const on = { day: "*", work: "1-5", week: days[0], some: days.toSorted().join(), month: "*" }[
    every
  ];
  return { cron: `${minute} ${hour} ${every === "month" ? day : "*"} * ${on}` };
}

/** The date so many days after another. */
export const dayAfter = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

/** "Today", "Tomorrow", "Saturday 2 January", so many of them, two weeks unless said, and the one it has. */
export function datesFrom(today: string, own: string, many = 14): { id: string; name: string }[] {
  const days = Array.from({ length: many }, (_, ahead) => dayAfter(today, ahead));
  const near: Record<string, string> = { [today]: "Today", [dayAfter(today, 1)]: "Tomorrow" };
  const writer = new Intl.DateTimeFormat("en-GB", {
    ...{ weekday: "long", day: "numeric", month: "long", timeZone: "UTC" },
  });
  // Some browsers write a comma after the weekday.
  return [...new Set([...days, own])].toSorted().map((date) => ({
    id: date,
    name: near[date] ?? writer.format(new Date(date)).replace(",", ""),
  }));
}

export const DAYS = ["Today", "Tomorrow", "Later", "Switched off"] as const;

/** Under which of those one stands. One that is due already waits for the person's Mac, and is today's. */
export function dayOf({ on, next }: Timed, today: string, zone: string): (typeof DAYS)[number] {
  if (!on) return "Switched off";
  const date = next ? dateIn(zone, Date.parse(next)) : "";
  if (date && date <= today) return "Today";
  return date === dayAfter(today, 1) ? "Tomorrow" : "Later";
}

/** What comes by itself soonest, of all that is on. */
export const soonest = (schedules: readonly Timed[]): Timed[] =>
  schedules
    .filter(({ on, next }) => on && next)
    .toSorted((a, b) => Date.parse(a.next ?? "") - Date.parse(b.next ?? ""));
