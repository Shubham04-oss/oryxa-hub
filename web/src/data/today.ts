// One look: what is waiting, today's brief, and what the agent finished lately.
import { hub } from "./hub.ts";
import type { OpenItem } from "./inbox.ts";

/** When the morning brief comes, as HH:MM, and on which days, 0 for Sunday; null for every day. */
export type Schedule = { time: string; days: number[] | null };

export type Today = {
  /** Up to five, newest first. */
  waiting: OpenItem[];
  brief: { conversationId: string; items: string[] } | null;
  /** Null when none is set; "unavailable" on a hub that cannot send any. */
  schedule: Schedule | null | "unavailable";
  /** Conversations, by the last thing said in each. */
  finished: { id: string; title: string; summary: string; at: string }[];
};

export const loadToday = () => hub<Today>("GET", "today");

/** Sets when the brief comes, on the days it has, or stops it. */
export const saveBrief = (time: string | null) => hub<{ ok: true }>("PUT", "brief", { time });
