// One look: what is waiting, today's brief, and what the agent finished lately.
import { frameChanged } from "./frame.ts";
import { hub } from "./hub.ts";
import type { OpenItem } from "./inbox.ts";

/** When the morning brief comes, as HH:MM, and on which days, 0 for Sunday; null for every day. */
export type Schedule = {
  time: string;
  days: number[] | null;
  /** What it looks at first, as the person told their agent. */
  focus?: string;
  /** Why it will not come at that time: their quiet hours, or their main agent is off. */
  skipped?: "quiet" | "off";
  /** Today's is due, and no Mac app of theirs is open to make it. */
  waits?: true;
};

export type Today = {
  /** Newest first. */
  waiting: OpenItem[];
  brief: {
    conversationId: string;
    items: string[];
    /** They have looked at the main chat since it was said there. An older hub does not say. */
    read?: true;
  } | null;
  /** Today's did not work; its chat, unless it failed before it had one. */
  failed: { conversationId: string | null } | null;
  /** Null when none is set; "unavailable" on a hub that cannot send any. */
  schedule: Schedule | null | "unavailable";
  /** The person's own, "" until they have one. */
  timeZone: string;
  /** From their own calendar, when Google Calendar is connected. An older hub does not say. */
  calendar?: {
    /** The next one today, by its title. */
    next?: { title: string; at: string; until: string };
    /** When they are next free today, for an hour or more in their working hours. */
    free?: { at: string; until: string };
  };
  /** Conversations and jobs, by the last thing said in each. An older hub does not say whose each is. */
  finished: { id: string; title: string; agent?: string; summary: string; at: string }[];
};

export const loadToday = () => hub<Today>("GET", "today");

/** Sets when the brief comes, on the days it has, or stops it. `timeZone` becomes theirs if they have none. */
export async function saveBrief(time: string | null, timeZone?: string): Promise<void> {
  await hub("PUT", "brief", { time, timeZone });
  if (timeZone) frameChanged();
}
