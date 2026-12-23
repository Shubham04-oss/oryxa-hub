// Everything waiting for the person's yes, no or answer, then what they already decided.
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { answer, type Inbox, inboxIsStandIn, loadInbox, type OpenItem } from "../data/inbox.ts";
import {
  type Answer,
  type AnswerState,
  AskCard,
  Empty,
  type Load,
  Loaded,
  StandIn,
  useLoad,
  waited,
} from "../ui.tsx";

/** Answering, shared by Inbox and Today: busy while sending, then the list reloads. */
export function useAnswers(reload: () => void) {
  const [states, setStates] = useState<Record<string, AnswerState>>({});
  const set = (id: string, state: AnswerState) => setStates((s) => ({ ...s, [id]: state }));
  const respond = (id: string, given: Answer) => {
    set(id, "sending");
    answer(id, given).then(
      (result) => {
        set(id, result === "already" ? "already" : "idle");
        if (result === "ok") reload();
      },
      () => set(id, "failed"),
    );
  };
  return { states, respond };
}

export function OpenItemCard(props: {
  item: OpenItem;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
}) {
  const { item } = props;
  return (
    <AskCard
      icon="chat"
      title={item.what}
      line={`Why: ${item.why}`}
      detail={
        <>
          <dl className="detail">
            <dt>Exact action</dt>
            <dd>{item.action}</dd>
            <dt>What it touches</dt>
            <dd>{item.touches}</dd>
          </dl>
          <p className="caption">
            {item.who}. Waiting {waited(item.since)}.
          </p>
          {item.conversationId && (
            <Link to="/chat/$id" params={{ id: item.conversationId }} className="see-all">
              Open the conversation
            </Link>
          )}
        </>
      }
      options={item.options}
      freeform={item.freeform}
      state={props.state}
      onAnswer={props.onAnswer}
    />
  );
}

export function InboxPage() {
  const [load, retry] = useLoad(loadInbox);
  const { states, respond } = useAnswers(retry);
  return <InboxView load={load} retry={retry} states={states} onAnswer={respond} />;
}

export function InboxView(props: {
  load: Load<Inbox>;
  retry: () => void;
  states: Record<string, AnswerState>;
  onAnswer: (id: string, answer: Answer) => void;
}) {
  const [picked, setPicked] = useState<string>();
  return (
    <div className="page wide">
      <div className="page-head">
        <h1>Inbox</h1>
        {inboxIsStandIn && <StandIn />}
      </div>
      <Loaded load={props.load} retry={props.retry}>
        {(inbox) => {
          // The picked item, or the newest one once it is answered or before any is picked.
          const item = inbox.open.find((i) => i.id === picked) ?? inbox.open[0];
          return (
            <div className="split">
              <div className="split-list">
                <section aria-labelledby="open-heading">
                  <h2 id="open-heading" className="list-heading">
                    Open{" "}
                    {inbox.open.length > 0 && (
                      <span className="needs-count">{inbox.open.length}</span>
                    )}
                  </h2>
                  {inbox.open.length === 0 ? (
                    <Empty>Nothing is waiting.</Empty>
                  ) : (
                    <ul className="list">
                      {inbox.open.map((open) => (
                        <li key={open.id}>
                          <button
                            type="button"
                            className="list-row"
                            aria-pressed={open.id === item?.id}
                            onClick={() => setPicked(open.id)}
                          >
                            <span className="dot" aria-hidden="true" />
                            <span className="list-row-text">
                              <span className="list-row-top">
                                <strong className="trunc">{open.who}</strong>
                                <span className="caption">{waited(open.since)}</span>
                              </span>
                              <span className="trunc">{open.what}</span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section aria-labelledby="decided-heading">
                  <h2 id="decided-heading" className="list-heading">
                    Decided
                  </h2>
                  {inbox.decided.length === 0 ? (
                    <Empty>Nothing decided yet.</Empty>
                  ) : (
                    <ul className="list">
                      {inbox.decided.map((done) => (
                        <li key={done.id} className="list-row decided">
                          <span className="list-row-text">
                            <span className="list-row-top">
                              <span className="trunc">{done.what}</span>
                              <span className="caption" title={new Date(done.at).toLocaleString()}>
                                {waited(done.at)} ago
                              </span>
                            </span>
                            <span className="caption">You chose: {done.choice}.</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
              {item && (
                <div className="split-detail">
                  <OpenItemCard
                    item={item}
                    state={props.states[item.id]}
                    onAnswer={(a) => props.onAnswer(item.id, a)}
                  />
                </div>
              )}
            </div>
          );
        }}
      </Loaded>
    </div>
  );
}
