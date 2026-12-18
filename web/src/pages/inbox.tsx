// Everything waiting for the person's yes, no or answer, then what they already decided.
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { answer, type Inbox, inboxIsStandIn, loadInbox, type OpenItem } from "../data/inbox.ts";
import {
  type Answer,
  type AnswerState,
  ApprovalCard,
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
    <ApprovalCard
      who={item.who}
      what={item.what}
      why={item.why}
      waited={waited(item.since)}
      detail={
        <dl>
          <dt>Exact action</dt>
          <dd>{item.action}</dd>
          <dt>What it touches</dt>
          <dd>{item.touches}</dd>
        </dl>
      }
      options={item.options}
      freeform={item.freeform}
      state={props.state}
      onAnswer={props.onAnswer}
    >
      {item.conversationId && (
        <Link to="/chat/$id" params={{ id: item.conversationId }}>
          Open the conversation
        </Link>
      )}
    </ApprovalCard>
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
  return (
    <>
      <h1>Inbox {inboxIsStandIn && <StandIn />}</h1>
      <Loaded load={props.load} retry={props.retry}>
        {(inbox) => (
          <>
            <section aria-labelledby="open-heading">
              <h2 id="open-heading">Open</h2>
              {inbox.open.length === 0 ? (
                <Empty>Nothing is waiting.</Empty>
              ) : (
                inbox.open.map((item) => (
                  <OpenItemCard
                    key={item.id}
                    item={item}
                    state={props.states[item.id]}
                    onAnswer={(a) => props.onAnswer(item.id, a)}
                  />
                ))
              )}
            </section>
            <section aria-labelledby="decided-heading">
              <h2 id="decided-heading">Decided</h2>
              {inbox.decided.length === 0 ? (
                <Empty>Nothing decided yet.</Empty>
              ) : (
                <ul className="plain">
                  {inbox.decided.map((item) => (
                    <li key={item.id}>
                      {item.what} You chose: {item.choice}.{" "}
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
