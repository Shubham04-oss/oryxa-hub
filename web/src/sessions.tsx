// The panel's list of the person's conversations, by the day each was last active.
import { Collapsible } from "@base-ui/react/collapsible";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ChatSummary } from "./data/chats.ts";
import { Empty, Icon } from "./ui.tsx";

export type Day = "Today" | "Yesterday" | "Earlier";
export type Session = { id: string; title: string; at: string };

/**
 * `chats`, newest first, under the days that have any. Days and times are the person's own: in
 * their time zone it can already be tomorrow. Without one, this browser's.
 */
export function byDay(
  chats: readonly ChatSummary[],
  now: number,
  timeZone?: string,
): { day: Day; sessions: Session[] }[] {
  // Swedish writes a date as 2026-12-22, which sorts and is read back as it stands.
  const date = new Intl.DateTimeFormat("sv", { timeZone });
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, timeStyle: "short" });
  const short = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" });
  const today = date.format(now);
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const days: { day: Day; sessions: Session[] }[] = [
    { day: "Today", sessions: [] },
    { day: "Yesterday", sessions: [] },
    { day: "Earlier", sessions: [] },
  ];
  for (const { id, title, lastActive } of chats) {
    const when = Date.parse(lastActive);
    const on = date.format(when);
    // A hub whose clock runs ahead of this one is still today.
    const n = on >= today ? 0 : on === yesterday ? 1 : 2;
    const year = on.slice(0, 4);
    const at =
      // Less than nothing too: the list can be newer than the last tick of `useNow`.
      now - when < 60_000
        ? "Now"
        : n < 2
          ? time.format(when)
          : year === today.slice(0, 4)
            ? short.format(when)
            : `${short.format(when)} ${year}`;
    days[n]?.sessions.push({ id, title, at });
  }
  return days.filter(({ sessions }) => sessions.length > 0);
}

/** The time now, again every minute: a window left open must not say "Today" tomorrow. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function Sessions(props: {
  /** Unset until the hub answers. */
  chats?: readonly ChatSummary[];
  chatId?: string;
  timeZone?: string;
  folded: ReadonlySet<Day>;
  onFold: (day: Day, folded: boolean) => void;
}) {
  const now = useNow();
  if (!props.chats) return null;
  if (props.chats.length === 0) return <Empty>No conversations yet.</Empty>;
  return (
    <div className="sessions">
      {byDay(props.chats, now, props.timeZone).map(({ day, sessions }) => (
        <Collapsible.Root
          key={day}
          render={<section aria-label={day} />}
          open={!props.folded.has(day)}
          onOpenChange={(open) => props.onFold(day, !open)}
        >
          <Collapsible.Trigger className="session-day">
            {day}
            <Icon name="chevron" />
          </Collapsible.Trigger>
          <Collapsible.Panel render={<ul />}>
            {sessions.map((session) => (
              <li key={session.id}>
                <Link
                  to="/chat/$id"
                  params={{ id: session.id }}
                  className="session"
                  aria-current={session.id === props.chatId ? "page" : undefined}
                >
                  <span className="session-icon">
                    <Icon name="chat" size={15} />
                  </span>
                  <span className="session-title trunc">{session.title}</span>
                  <span className="session-at">{session.at}</span>
                </Link>
              </li>
            ))}
          </Collapsible.Panel>
        </Collapsible.Root>
      ))}
    </div>
  );
}
