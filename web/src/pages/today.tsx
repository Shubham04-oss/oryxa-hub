// The day, under the box of a new chat: what waits on the person, today's brief and when it comes, and
// what their agents finished lately. A part with nothing in it is left out.
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { isCode } from "../data/auth.ts";
import { frameChanges, useTimeZone } from "../data/frame.ts";
import { type OpenItem, useAnswers } from "../data/inbox.ts";
import { datesIn, timeIn } from "../data/settings.ts";
import { loadToday, type Schedule, saveBrief, type Today } from "../data/today.ts";
import { cityOf } from "../day.tsx";
import { AgentText } from "../markdown.tsx";
import { useFocusKept } from "../panel.tsx";
import { byDay } from "../sessions.tsx";
import {
  type Answer,
  type AnswerState,
  Button,
  Empty,
  IconButton,
  type Load,
  Loading,
  Notice,
  useFresh,
  waited,
} from "../ui.tsx";
import { OpenItemCard, useKeyboardKept, useShown } from "./inbox.tsx";

export function YourDay() {
  const [load, retry, refresh] = useFresh(loadToday);
  const { states, respond } = useAnswers(refresh);
  // Settings opens over this page, and quiet hours changed there say whether the brief comes.
  useEffect(() => {
    frameChanges.addEventListener("change", refresh);
    return () => frameChanges.removeEventListener("change", refresh);
  }, [refresh]);
  return (
    <YourDayView load={load} retry={retry} refresh={refresh} states={states} onAnswer={respond} />
  );
}

export function YourDayView(props: {
  load: Load<Today>;
  retry: () => void;
  /** Reads it again without a blank page. */
  refresh: () => void;
  states: Record<string, AnswerState>;
  onAnswer: (item: OpenItem, answer: Answer) => void;
}) {
  const { load } = props;
  const [place, kept] = useKeyboardKept();
  // Nothing to try again: this hub has no day for them.
  if (load.state === "not-available") return null;
  return (
    <section className="your-day" aria-label="Your day" ref={place} tabIndex={-1} {...kept}>
      {load.state === "loading" && <Loading />}
      {load.state === "unreachable" && (
        <Notice quiet={{ label: "Try again", onPick: props.retry }}>
          Could not load your day.
        </Notice>
      )}
      {load.state === "ready" && (
        <>
          <Waiting items={load.data.waiting} states={props.states} onAnswer={props.onAnswer} />
          <Brief today={load.data} refresh={props.refresh} />
          <Finished chats={load.data.finished} />
        </>
      )}
    </section>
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
  // Once here it stays: a second press on Yes must not land on what would move up into its place.
  const [stays, setStays] = useState(false);
  if (item && !stays) setStays(true);
  const total = items.length;
  // -1 for one answered elsewhere: it is shown, and no longer one of them.
  const at = item ? items.indexOf(item) : 0;
  const others = at < 0 ? total : total - 1;
  const [place, kept] = useKeyboardKept();
  const step = (by: number) => show(items[(Math.max(at, by < 0 ? 0 : -1) + by + total) % total]);
  if (!item && !stays) return null;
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
        {item && (
          <Link to="/inbox" className="see-all">
            See all
          </Link>
        )}
      </div>
      {item ? (
        <OpenItemCard
          key={item.id}
          item={item}
          behind={others}
          // Previous and Next are higher than the heading they stand beside.
          moved={others > 0}
          state={props.states[item.id]}
          onAnswer={(given) => props.onAnswer(item, given)}
        />
      ) : (
        <Empty>Nothing needs you.</Empty>
      )}
    </section>
  );
}

function Brief({ today, refresh }: { today: Today; refresh: () => void }) {
  const { brief, failed, schedule, timeZone } = today;
  const chat = brief?.conversationId ?? failed?.conversationId;
  return (
    <section className="section" aria-labelledby="brief-heading">
      <div className="section-head">
        <h2 id="brief-heading">Today’s brief</h2>
        {chat && (
          <Link to="/chat/$id" params={{ id: chat }} className="see-all">
            {brief ? "Open the brief" : "Open its chat"}
          </Link>
        )}
      </div>
      {brief ? (
        <ul className="quiet-rows">
          {brief.items.map((text) => (
            <li key={text}>
              <div className="row-main">
                <AgentText text={text} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        failed && <p>Today’s brief did not work. You can ask your agent for one here.</p>
      )}
      {schedule === "unavailable" ? (
        <p className="brief-when">Morning briefs are not switched on yet.</p>
      ) : (
        <BriefTime schedule={schedule} timeZone={timeZone} refresh={refresh}>
          {/* Said only where nothing above says it. */}
          {schedule &&
            !brief &&
            !failed &&
            (schedule.skipped
              ? "No brief today. "
              : schedule.waits
                ? "It waits until the Mac app is open. "
                : "No brief yet today. ")}
        </BriefTime>
      )}
    </section>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WHY = { quiet: "that is in your quiet hours", off: "your main agent is off" };

/** This computer's time zone. */
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The hub gives the days in order: "Mon to Fri", or "Mon, Wed" where there are gaps. */
function daysIn(days: number[] | null) {
  if (!days) return "every day";
  const names = days.map((day) => DAYS[day]);
  const inARow = days.length > 2 && days[days.length - 1] - days[0] === days.length - 1;
  return inARow ? `${names[0]} to ${names.at(-1)}` : names.join(", ");
}

function comesAt({ time, days, skipped, focus }: Schedule, timeZone: string) {
  // The city only where this computer's clock says another time. By the clock, as a zone has two names.
  const now = Date.now();
  const isHere = timeIn(timeZone, now) === timeIn("", now);
  const at = isHere ? time : `${time} ${cityOf(timeZone)} time`;
  const when = `${at}, ${daysIn(days)}`;
  const comes = skipped
    ? `It is set for ${when}, but ${WHY[skipped]}, so it will not come.`
    : `Comes at ${when}.`;
  return focus ? `${comes} It looks at this first: ${focus}` : comes;
}

/** When one comes that is turned on without a time. */
const START = "09:00";

/** When the brief comes: set, moved or stopped. Its days are changed by asking the agent. */
function BriefTime(props: {
  schedule: Schedule | null;
  timeZone: string;
  refresh: () => void;
  /** What is said before it. */
  children: ReactNode;
}) {
  const { schedule, timeZone, refresh } = props;
  // This computer's, while the person has none; a hub behind this page says nothing of theirs.
  const zone = timeZone === "" ? here() : undefined;
  // What the field says; unset while it is not there.
  const [time, setTime] = useState<string>();
  const [state, setState] = useState<"idle" | "saving" | "refused" | "failed">("idle");
  const [was, setWas] = useState(schedule?.time);
  if (was !== schedule?.time) {
    setWas(schedule?.time);
    setTime(undefined);
    setState("idle");
  }
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const kept = useFocusKept(() => button.current?.focus());
  const saving = state === "saving";
  const save = (next: string | null) => {
    setState("saving");
    saveBrief(next, next === null ? undefined : zone).then(
      () => {
        setState("idle");
        refresh();
      },
      (error) => {
        const isRefused = isCode(error, "brief_refused");
        setState(isRefused ? "refused" : "failed");
        // Not focused: the person may be writing by now.
        if (isRefused && next) setTime(next);
      },
    );
  };
  return (
    <form
      className="brief-when"
      onSubmit={(event) => {
        event.preventDefault();
        if (!schedule || (time && time !== schedule.time)) return save(time ?? START);
        // Asked to change it, or saved as it was.
        flushSync(() => setTime(time ? undefined : schedule.time));
        field.current?.focus();
      }}
      {...kept}
    >
      <p>
        {props.children}
        {schedule
          ? comesAt(schedule, timeZone)
          : `No morning brief is set. It can come at ${START}, every day.`}
        {!schedule &&
          zone &&
          ` Your time zone is not set, so this computer’s is used: ${cityOf(zone)}.`}
      </p>
      <span className="brief-acts">
        {time !== undefined && (
          <input
            type="time"
            className="field brief-time"
            aria-label="When your brief comes"
            ref={field}
            value={time}
            onChange={(event) => setTime(event.target.value)}
          />
        )}
        {/* One button all along, so that the keyboard keeps its place on it. */}
        <Button type="submit" small waiting={saving || time === ""} ref={button}>
          {!schedule ? "Turn on" : time === undefined ? "Change the time" : "Save"}
        </Button>
        {schedule && (
          <Button small waiting={saving} onClick={() => save(null)}>
            Turn off
          </Button>
        )}
      </span>
      {(state === "refused" || state === "failed") && (
        <p className="error" role="alert">
          {state === "refused"
            ? "That is in your quiet hours. Pick another time, or change them in Settings."
            : "Could not save. Try again."}
        </p>
      )}
    </form>
  );
}

function Finished({ chats }: { chats: Today["finished"] }) {
  const zone = useTimeZone();
  const dates = datesIn(zone);
  if (!chats.length) return null;
  return (
    <section className="section" aria-labelledby="finished-heading">
      <div className="section-head">
        <h2 id="finished-heading">Recently finished</h2>
      </div>
      <ul className="quiet-rows">
        {chats.map(({ id, title, summary, at }) => {
          const [on] = byDay([{ id, title, lastActive: at }], Date.now(), zone);
          return (
            <li key={id}>
              <span className="row-main">
                <Link to="/chat/$id" params={{ id }}>
                  {title}
                </Link>
                <span className="caption">{summary}</span>
              </span>
              <span className="caption" title={dates.when(Date.parse(at))}>
                {on?.day === "Yesterday" ? on.day : `${waited(at)} ago`}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
