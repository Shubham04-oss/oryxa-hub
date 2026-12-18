// One look: what is waiting, today's brief, and what the agents did since the last look.
import { type OpenItem, open } from "./inbox.ts";
import { hoursAgo, pause } from "./stand-in.ts";

export type Today = {
  /** Up to five, newest first. */
  waiting: OpenItem[];
  brief: { date: string; items: { text: string; href: string }[] } | null;
  /** When the brief arrives, as HH:MM. */
  briefTime: string;
  finished: { id: string; agent: string; what: string; at: string }[];
  firstDay: boolean;
};

export const todayIsStandIn = true;

export async function loadToday(): Promise<Today> {
  await pause();
  return {
    waiting: open().slice(0, 5),
    brief: null,
    briefTime: "09:00",
    finished: [
      { id: "f1", agent: "Your agent", what: "Summarised yesterday's notes.", at: hoursAgo(3) },
    ],
    firstDay: false,
  };
}
