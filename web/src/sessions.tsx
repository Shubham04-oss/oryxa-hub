// The panel's list of the person's conversations, by the day each was last active.
import { Collapsible } from "@base-ui/react/collapsible";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ChatSummary } from "./data/chats.ts";
import { datesIn } from "./data/settings.ts";
import { useFocusKept } from "./panel.tsx";
import type { Unseen } from "./seen.ts";
import { Button, Empty, Icon } from "./ui.tsx";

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
  const their = datesIn(timeZone, now);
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
    const at =
      // Less than nothing too: the list can be newer than the last tick of `useNow`.
      now - when < 60_000 ? "Now" : n < 2 ? their.time(when) : their.day(when);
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
  /** The chats to mark. */
  unseen: Unseen;
  /** Reads older ones; unset when these are all. */
  onOlder?: () => Promise<void>;
  chatId?: string;
  timeZone?: string;
  folded: ReadonlySet<Day>;
  onFold: (day: Day, folded: boolean) => void;
}) {
  const now = useNow();
  const [older, setOlder] = useState<"idle" | "loading" | "failed">("idle");
  // The button goes with the last of them.
  const list = useRef<HTMLDivElement>(null);
  const kept = useFocusKept(() =>
    [...(list.current?.querySelectorAll<HTMLElement>(".session") ?? [])].at(-1)?.focus(),
  );
  if (!props.chats) return null;
  if (props.chats.length === 0 && !props.onOlder) return <Empty>No chats yet.</Empty>;
  const showOlder = () => {
    setOlder("loading");
    props.onFold("Earlier", false);
    props.onOlder?.().then(
      () => setOlder("idle"),
      () => setOlder("failed"),
    );
  };
  const row = (session: Session) => (
    <li key={session.id}>
      <Link
        to="/chat/$id"
        params={{ id: session.id }}
        className="session"
        aria-current={session.id === props.chatId ? "page" : undefined}
      >
        <span className="session-title trunc">{session.title}</span>
        {props.unseen.some((one) => one.conversationId === session.id) && (
          <span className="session-dot" role="img" aria-label="Not seen yet" />
        )}
        <span className="session-at">{session.at}</span>
      </Link>
    </li>
  );
  const daysOf = (isMain: boolean) =>
    byDay(props.chats?.filter(({ main }) => !!main === isMain) ?? [], now, props.timeZone);
  // The main chat is above the days: it is of every day.
  const [first] = daysOf(true);
  return (
    <div className="sessions" ref={list} {...kept}>
      {first && <ul>{first.sessions.map(row)}</ul>}
      {daysOf(false).map(({ day, sessions }) => (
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
          <Collapsible.Panel render={<ul />}>{sessions.map(row)}</Collapsible.Panel>
        </Collapsible.Root>
      ))}
      {older === "failed" && (
        <p className="error" role="alert">
          Could not load older chats. Try again.
        </p>
      )}
      {props.onOlder && (
        <Button waiting={older === "loading"} onClick={showOlder}>
          Show older
        </Button>
      )}
    </div>
  );
}
