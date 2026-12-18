// What is waiting on you, today's brief, and what your agents did since you last looked.
import { Link } from "@tanstack/react-router";
import { loadToday, type Today, todayIsStandIn } from "../data/today.ts";
import {
  type Answer,
  type AnswerState,
  Empty,
  type Load,
  Loaded,
  StandIn,
  useLoad,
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
    <>
      <h1>Today {todayIsStandIn && <StandIn />}</h1>
      <Loaded load={props.load} retry={props.retry}>
        {(today) => (
          <>
            <section aria-labelledby="waiting-heading">
              <h2 id="waiting-heading">Waiting on you</h2>
              {today.waiting.length === 0 ? (
                <Empty>Nothing needs you.</Empty>
              ) : (
                <>
                  {today.waiting.map((item) => (
                    <OpenItemCard
                      key={item.id}
                      item={item}
                      state={props.states[item.id]}
                      onAnswer={(a) => props.onAnswer(item.id, a)}
                    />
                  ))}
                  <Link to="/inbox">See all</Link>
                </>
              )}
            </section>
            <section aria-labelledby="brief-heading">
              <h2 id="brief-heading">Today's brief</h2>
              {today.brief ? (
                <>
                  <p className="muted">{today.brief.date}</p>
                  <ul>
                    {today.brief.items.map((item) => (
                      <li key={item.href + item.text}>
                        <a href={item.href}>{item.text}</a>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>
                  No brief yet. It arrives at {today.briefTime}.{" "}
                  {/* Schedules is not built yet, so changing the time leads nowhere for now. */}
                  <button type="button" disabled aria-describedby="brief-later">
                    Change the time
                  </button>{" "}
                  <span id="brief-later" className="muted">
                    Schedules arrive later.
                  </span>
                </p>
              )}
            </section>
            <section aria-labelledby="since-heading">
              <h2 id="since-heading">Since you last looked</h2>
              {today.firstDay ? (
                <Empty>Your first day: nothing has happened yet.</Empty>
              ) : today.finished.length === 0 ? (
                <Empty>Nothing new.</Empty>
              ) : (
                <ul className="plain">
                  {today.finished.map((item) => (
                    <li key={item.id}>
                      {item.agent}: {item.what}{" "}
                      <span className="muted">{new Date(item.at).toLocaleString()}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </Loaded>
    </>
  );
}
