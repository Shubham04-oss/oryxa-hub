// Everything waiting for the person's yes, no or answer, then what they already decided.
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { inWords, Questions } from "../choice.tsx";
import { frameChanged, useTimeZone } from "../data/frame.ts";
import { answer, type Inbox, loadInbox, type OpenItem } from "../data/inbox.ts";
import { datesIn } from "../data/settings.ts";
import { useFocusKept } from "../panel.tsx";
import {
  type Answer,
  type AnswerState,
  Empty,
  inView,
  type Load,
  Loaded,
  useFresh,
  waited,
} from "../ui.tsx";
import { type Asked, PromptCard, wordsOf } from "./chat.tsx";

/** Answering, shared by Inbox and the day under a new chat: busy while sending, then the list and the count follow. */
export function useAnswers(refresh: () => void) {
  const [states, setStates] = useState<Record<string, AnswerState>>({});
  const set = (id: string, state: AnswerState) => setStates((s) => ({ ...s, [id]: state }));
  const respond = (item: OpenItem, given: Answer) => {
    const { id } = item;
    set(id, "sending");
    answer(item, given).then(
      (result) => {
        set(id, result === "already" ? "already" : "sent");
        refresh();
        frameChanged();
      },
      () => set(id, "failed"),
    );
  };
  return { states, respond };
}

/**
 * The item in front: the one picked, or else the newest. It stays until it is gone, so a newer one
 * never takes its place under a click. One answered elsewhere stays until another is picked, for the
 * person to read that.
 */
export function useShown(items: readonly OpenItem[], states: Record<string, AnswerState>) {
  const [shown, show] = useState<OpenItem>();
  const gone = shown && states[shown.id] === "already" ? shown : undefined;
  const item = items.find(({ id }) => id === shown?.id) ?? gone ?? items[0];
  if (item && item !== shown) show(item);
  return [item, show] as const;
}

/** Where the keyboard goes when what it was on is answered and gone: the heading of the list. */
export function useKeyboardKept() {
  const place = useRef<HTMLElement>(null);
  return [place, useFocusKept(() => place.current?.focus())] as const;
}

/** An item as the chat has it, so both say the same. */
const askedBy = ({ id, kind, title, prompt, tool, options, freeform }: OpenItem): Asked => ({
  request: { kind, title: title || undefined, prompt, options, allowFreeform: freeform },
  call: tool ? { callId: id, name: tool } : undefined,
});

// Long enough to see that the card is another one, or moved, short enough not to be in the way.
const SEEN_MS = 700;

/** Key it by its item: one that takes another's place takes no click meant for that one. */
export function OpenItemCard(props: {
  item: OpenItem;
  /** How many wait behind it, for the edges of the next two. */
  behind?: number;
  /** Changes with whatever moves the card on the page: a press meant for what was there is not for it. */
  moved?: string | boolean;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
}) {
  const { item } = props;
  const [held, setHeld] = useState<"new" | "moved" | undefined>("new");
  const [moved, setMoved] = useState(props.moved);
  if (moved !== props.moved) {
    setMoved(props.moved);
    setHeld(held ?? "moved");
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts again with every move.
  useEffect(() => {
    const soon = setTimeout(() => setHeld(undefined), SEEN_MS);
    return () => clearTimeout(soon);
  }, [props.moved]);
  return (
    <div className="section">
      <div
        className="deck"
        data-more={Math.min(props.behind ?? 0, 2)}
        // Not when it moved: that would take the keyboard from words being typed in it.
        inert={held === "new"}
        style={{ pointerEvents: held && "none" }}
      >
        {item.ask ? (
          <Questions
            asks={item.ask.questions}
            state={props.state}
            onAnswer={(said) => props.onAnswer({ text: inWords(item.ask?.questions ?? [], said) })}
          />
        ) : (
          <PromptCard prompt={askedBy(item)} state={props.state} onAnswer={props.onAnswer} />
        )}
      </div>
      <p className="caption">
        {props.state !== "already" && `Waiting ${waited(item.since)}. `}
        {item.conversationId && (
          <Link to="/chat/$id" params={{ id: item.conversationId }} className="see-all">
            Open the chat
          </Link>
        )}
      </p>
    </div>
  );
}

export function InboxPage() {
  const [load, retry, refresh] = useFresh(loadInbox);
  const { states, respond } = useAnswers(refresh);
  return <InboxView load={load} retry={retry} states={states} onAnswer={respond} />;
}

export function InboxView(props: {
  load: Load<Inbox>;
  retry: () => void;
  states: Record<string, AnswerState>;
  onAnswer: (item: OpenItem, answer: Answer) => void;
}) {
  return (
    <div className="page wide">
      <h1>Inbox</h1>
      <Loaded load={props.load} retry={props.retry}>
        {(inbox) => <Items inbox={inbox} states={props.states} onAnswer={props.onAnswer} />}
      </Loaded>
    </div>
  );
}

function Items(props: {
  inbox: Inbox;
  states: Record<string, AnswerState>;
  onAnswer: (item: OpenItem, answer: Answer) => void;
}) {
  const { open, decided } = props.inbox;
  const dates = datesIn(useTimeZone());
  const [item, show] = useShown(open, props.states);
  const [place, kept] = useKeyboardKept();
  const detail = useRef<HTMLDivElement>(null);
  const [picks, setPicks] = useState(0);
  // In a small window it is under the list, which may be longer than the page is high.
  const pick = (one: OpenItem) => {
    flushSync(() => {
      show(one);
      setPicks(picks + 1);
    });
    inView(detail.current);
  };
  return (
    <div className="split" {...kept}>
      <div className="split-list">
        <section aria-labelledby="open-heading" ref={place} tabIndex={-1}>
          <h2 id="open-heading" className="list-heading">
            Open {open.length > 0 && <span className="needs-count">{open.length}</span>}
          </h2>
          {open.length === 0 ? (
            <Empty>Nothing is waiting.</Empty>
          ) : (
            <ul className="list">
              {open.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    className="list-row"
                    aria-pressed={one.id === item?.id}
                    onClick={() => pick(one)}
                  >
                    <span className="dot" aria-hidden="true" />
                    <span className="list-row-text">
                      <span className="list-row-top">
                        <span className="trunc">{wordsOf(askedBy(one)).title}</span>
                        <span className="caption">{waited(one.since)}</span>
                      </span>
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
          {decided.length === 0 ? (
            <Empty>Nothing decided yet.</Empty>
          ) : (
            <ul className="list">
              {decided.map((done) => (
                <li key={done.id} className="list-row decided">
                  <span className="list-row-text">
                    <span className="list-row-top">
                      <span className="trunc">{done.title}</span>
                      <span className="caption" title={dates.when(Date.parse(done.at))}>
                        {waited(done.at)} ago
                      </span>
                    </span>
                    {done.choice && <span className="caption trunc">You chose: {done.choice}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {item && (
        <div className="split-detail" ref={detail}>
          <OpenItemCard
            key={item.id}
            item={item}
            // Into view, or with the list above it.
            moved={`${picks} ${open.length}`}
            state={props.states[item.id]}
            onAnswer={(given) => props.onAnswer(item, given)}
          />
        </div>
      )}
    </div>
  );
}
