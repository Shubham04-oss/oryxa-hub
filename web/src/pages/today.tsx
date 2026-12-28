// What is waiting on you, today's brief and when it comes, and what your agent finished lately.
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { isCode } from "../data/auth.ts";
import { useTimeZone } from "../data/frame.ts";
import type { OpenItem } from "../data/inbox.ts";
import { datesIn } from "../data/settings.ts";
import { loadToday, type Schedule, saveBrief, type Today } from "../data/today.ts";
import { cityOf } from "../day.tsx";
import { AgentText } from "../markdown.tsx";
import {
  type Answer,
  type AnswerState,
  Button,
  Empty,
  IconButton,
  type Load,
  Loaded,
  useFresh,
  waited,
} from "../ui.tsx";
import { OpenItemCard, useAnswers, useKeyboardKept, useShown } from "./inbox.tsx";

export function TodayPage() {
  const [load, retry, refresh] = useFresh(loadToday);
  const { states, respond } = useAnswers(refresh);
  return (
    <TodayView load={load} retry={retry} refresh={refresh} states={states} onAnswer={respond} />
  );
}

const noBrief = (schedule: Today["schedule"]) => {
  if (schedule === "unavailable") return "Morning briefs are not switched on yet.";
  if (!schedule) return "No morning brief is set.";
  return schedule.skipped ? "No brief today." : "No brief yet today.";
};

export function TodayView(props: {
  load: Load<Today>;
  retry: () => void;
  /** Reads it again without a blank page. */
  refresh: () => void;
  states: Record<string, AnswerState>;
  onAnswer: (item: OpenItem, answer: Answer) => void;
}) {
  const dates = datesIn(useTimeZone());
  return (
    <div className="page">
      <h1>Today</h1>
      <Loaded load={props.load} retry={props.retry}>
        {({ waiting, brief, failed, schedule, timeZone, finished }) => (
          <>
            <Waiting items={waiting} states={props.states} onAnswer={props.onAnswer} />
            <section className="section" aria-labelledby="brief-heading">
              <h2 id="brief-heading">Today’s brief</h2>
              {brief ? (
                <>
                  <ul className="card rows">
                    {brief.items.map((text) => (
                      <li key={text} className="row">
                        <div className="row-main">
                          <AgentText text={text} />
                        </div>
                      </li>
                    ))}
                  </ul>
                  <Link to="/chat/$id" params={{ id: brief.conversationId }} className="see-all">
                    Open the brief
                  </Link>
                </>
              ) : failed ? (
                <Failed chat={failed.conversationId} />
              ) : (
                <Empty>{noBrief(schedule)}</Empty>
              )}
              {schedule !== "unavailable" && (
                <BriefTime
                  key={schedule?.time}
                  schedule={schedule}
                  timeZone={timeZone}
                  refresh={props.refresh}
                />
              )}
            </section>
            <section className="section" aria-labelledby="finished-heading">
              <h2 id="finished-heading">Recently finished</h2>
              {finished.length === 0 ? (
                <Empty>Nothing finished in the last week.</Empty>
              ) : (
                <ul className="card rows">
                  {finished.map((chat) => (
                    <li key={chat.id} className="row">
                      <span className="row-main">
                        <Link to="/chat/$id" params={{ id: chat.id }}>
                          {chat.title}
                        </Link>
                        <span className="caption finished-words">{chat.summary}</span>
                      </span>
                      <span className="caption" title={dates.when(Date.parse(chat.at))}>
                        {waited(chat.at)} ago
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </Loaded>
    </div>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WHY = { quiet: "that is in your quiet hours", off: "your main agent is off" };

const comesAt = ({ time, days, skipped }: Schedule, timeZone: string) => {
  const at = timeZone ? `${time} ${cityOf(timeZone)} time` : time;
  const when = `${at}${days ? ` on ${days.map((day) => DAYS[day]).join(", ")}` : ", every day"}`;
  return skipped
    ? `It is set for ${when}, but ${WHY[skipped]}, so it will not come.`
    : `It comes at ${when}.`;
};

function Failed({ chat }: { chat: string | null }) {
  return (
    <>
      <Empty>Today’s brief did not work. You can ask your agent for one in a new chat.</Empty>
      {chat && (
        <Link to="/chat/$id" params={{ id: chat }} className="see-all">
          Open its chat
        </Link>
      )}
    </>
  );
}

/** When the brief comes: set, moved or stopped. Its days are changed by asking the agent. */
function BriefTime(props: { schedule: Schedule | null; timeZone: string; refresh: () => void }) {
  const { schedule, timeZone, refresh } = props;
  // This computer's, while the person has none; a hub behind this page says nothing of theirs.
  const here = timeZone === "" ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined;
  const [time, setTime] = useState(schedule?.time ?? "09:00");
  const [state, setState] = useState<"idle" | "saving" | "refused" | "failed">("idle");
  const saving = state === "saving";
  const save = (next: string | null) => {
    setState("saving");
    saveBrief(next, next === null ? undefined : here).then(
      () => {
        setState("idle");
        refresh();
      },
      (error) => setState(isCode(error, "brief_refused") ? "refused" : "failed"),
    );
  };
  return (
    <form
      className="card line"
      onSubmit={(event) => {
        event.preventDefault();
        save(time);
      }}
    >
      <p>
        {schedule ? comesAt(schedule, timeZone) : "A short list of what needs you, sent every day."}
        {!schedule &&
          here &&
          ` Your time zone is not set, so this computer’s is used: ${cityOf(here)}.`}
        {schedule?.focus && ` It looks at this first: ${schedule.focus}`}
      </p>
      <input
        type="time"
        className="field brief-time"
        aria-label="When your brief comes"
        value={time}
        onChange={(event) => setTime(event.target.value)}
      />
      <Button type="submit" small waiting={saving || !time || time === schedule?.time}>
        {schedule ? "Change the time" : "Turn on"}
      </Button>
      {schedule && (
        <Button small waiting={saving} onClick={() => save(null)}>
          Turn off
        </Button>
      )}
      {(state === "refused" || state === "failed") && (
        <p className="error" role="alert">
          {state === "refused"
            ? "That is in your quiet hours. Pick another time, or change them in Settings."
            : "That did not save. Try again."}
        </p>
      )}
    </form>
  );
}

/** What waits, one card at a time, the newest first; answering never leaves the page. */
function Waiting(props: {
  items: OpenItem[];
  states: Record<string, AnswerState>;
  onAnswer: (item: OpenItem, answer: Answer) => void;
}) {
  const { items } = props;
  const [item, show] = useShown(items, props.states);
  const total = items.length;
  // -1 for one answered elsewhere: it is shown, and no longer one of them.
  const at = item ? items.indexOf(item) : 0;
  const others = at < 0 ? total : total - 1;
  const [place, kept] = useKeyboardKept();
  const step = (by: number) => show(items[(Math.max(at, by < 0 ? 0 : -1) + by + total) % total]);
  return (
    <section
      className="section"
      aria-labelledby="waiting-heading"
      ref={place}
      tabIndex={-1}
      {...kept}
    >
      <div className="section-head">
        <h2 id="waiting-heading">
          Waiting on you {total > 0 && <span className="needs-count">{total}</span>}
        </h2>
        {others > 0 && (
          <span className="deck-nav">
            {at >= 0 && (
              <span className="caption" aria-live="polite">
                {at + 1} of {total}
              </span>
            )}
            <IconButton label="Previous" icon="back" onClick={() => step(-1)} />
            <IconButton label="Next" icon="forward" onClick={() => step(1)} />
          </span>
        )}
      </div>
      {item ? (
        <>
          <OpenItemCard
            key={item.id}
            item={item}
            behind={others}
            // Previous and Next are higher than the heading they stand beside.
            moved={others > 0}
            state={props.states[item.id]}
            onAnswer={(given) => props.onAnswer(item, given)}
          />
          <Link to="/inbox" className="see-all">
            See all
          </Link>
        </>
      ) : (
        <Empty>Nothing needs you.</Empty>
      )}
    </section>
  );
}
