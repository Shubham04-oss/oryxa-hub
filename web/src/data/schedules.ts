// Reminders and routines: what comes by itself, at a time the person or their agent set.

import { NotAvailable } from "../ui.tsx";
import { HubError } from "./auth.ts";
import { hub } from "./hub.ts";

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
  /** When it comes next; null while it is switched off. */
  next: string | null;
  on: boolean;
};

export type Times = {
  /** False on a hub whose clock is not turned on: nothing would come. */
  clock: boolean;
  timeZone: string;
  schedules: readonly Timed[];
};

export type NewTimed = { kind: "reminder" | "task"; text: string; agent?: string } & (
  | { at: string; cron?: undefined }
  | { cron: string; at?: undefined }
);
export type TimedChange = Partial<Pick<Timed, "text" | "agent" | "on" | "at" | "cron">>;

const path = (id: string) => `schedules/${encodeURIComponent(id)}`;

/** Throws NotAvailable on an older hub. */
export async function listSchedules(): Promise<Times> {
  try {
    return await hub<Times>("GET", "schedules");
  } catch (error) {
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  }
}

/** Refused with `too_many`, `too_often`, `in_quiet_hours`, `in_the_past` or `clock_off`. */
export const addSchedule = async (one: NewTimed): Promise<Timed> =>
  (await hub<{ schedule: Timed }>("POST", "schedules", one)).schedule;

export const changeSchedule = async (id: string, change: TimedChange): Promise<Timed> =>
  (await hub<{ schedule: Timed }>("PATCH", path(id), change)).schedule;

export const removeSchedule = (id: string): Promise<void> => hub("DELETE", path(id));
