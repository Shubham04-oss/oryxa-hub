// What is waiting on you, today's brief, and what your agents did since you last looked.
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { OpenItem } from "../data/inbox.ts";
import { loadToday, type Today, todayIsStandIn } from "../data/today.ts";
import {
  type Answer,
  type AnswerState,
  Empty,
  Icon,
  type Load,
  Loaded,
  Mascot,
  StandIn,
  useLoad,
  waited,
} from "../ui.tsx";
import { OpenItemCard, useAnswers } from "./inbox.tsx";

export function TodayPage() {
  const [load, retry] = useLoad(loadToday);
  const { states, respond } = useAnswers(retry);
  return <TodayView load={load} retry={retry} states={states} onAnswer={respond} />;
}

export function TodayView(props: {
  load: Load<Today>;
  retry: () => void;
  states: Record<string, AnswerState>;
  onAnswer: (id: string, answer: Answer) => void;
}) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>Today</h1>
        {todayIsStandIn && <StandIn />}
      </div>
      <Loaded load={props.load} retry={props.retry}>
        {(today) => (
          <>
            <Waiting items={today.waiting} states={props.states} onAnswer={props.onAnswer} />
            <section className="section" aria-labelledby="brief-heading">
              <h2 id="brief-heading">Today's brief</h2>
              {today.brief ? (
                <div className="card">
                  <p className="caption">{today.brief.date}</p>
                  <ul className="rows">
                    {today.brief.items.map((item) => (
                      <li key={item.href + item.text} className="row">
                        <a href={item.href}>{item.text}</a>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="card line">
                  <p>No brief yet. It arrives at {today.briefTime}.</p>
                  {/* Schedules is not built yet, so changing the time leads nowhere for now. */}
                  <button
                    type="button"
                    className="button small"
                    disabled
                    aria-describedby="brief-later"
                  >
                    Change the time
                  </button>
                  <span id="brief-later" className="caption">
                    Schedules arrive later.
                  </span>
                </div>
              )}
            </section>
            <section className="section" aria-labelledby="since-heading">
              <h2 id="since-heading">Since you last looked</h2>
              {today.firstDay ? (
                <Empty>Your first day: nothing has happened yet.</Empty>
              ) : today.finished.length === 0 ? (
                <Empty>Nothing new.</Empty>
              ) : (
                <ul className="card rows">
                  {today.finished.map((item) => (
                    <li key={item.id} className="row">
                      <Mascot size={22} />
                      <span className="row-main">
                        {item.agent}: {item.what}
                      </span>
                      <span className="caption" title={new Date(item.at).toLocaleString()}>
                        {waited(item.at)} ago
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

/** Up to five items, newest first, one card at a time; answering never leaves the page. */
function Waiting(props: {
  items: OpenItem[];
  states: Record<string, AnswerState>;
  onAnswer: (id: string, answer: Answer) => void;
}) {
  const [index, setIndex] = useState(0);
  const total = props.items.length;
  // An answered item leaves the list, so the place is kept within what is left.
  const at = Math.min(index, Math.max(0, total - 1));
  const item = props.items[at];
  const step = (by: number) => setIndex((at + by + total) % total);
  return (
    <section className="section" aria-labelledby="waiting-heading">
      <div className="section-head">
        <h2 id="waiting-heading">
          Waiting on you {total > 0 && <span className="needs-count">{total}</span>}
        </h2>
        {total > 1 && (
          <span className="deck-nav">
            <span className="caption" aria-live="polite">
              {at + 1} of {total}
            </span>
            <button type="button" className="icon-button" onClick={() => step(-1)}>
              <Icon name="back" />
              <span className="sr-only">Previous</span>
            </button>
            <button type="button" className="icon-button" onClick={() => step(1)}>
              <Icon name="forward" />
              <span className="sr-only">Next</span>
            </button>
          </span>
        )}
      </div>
      {item ? (
        <>
          <div className="deck" data-more={Math.min(total - 1, 2)}>
            <OpenItemCard
              key={item.id}
              item={item}
              state={props.states[item.id]}
              onAnswer={(a) => props.onAnswer(item.id, a)}
            />
          </div>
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
