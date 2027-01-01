// The Inbox: what waits for the person's yes, no or answer, one at a time. A sentence says what it is about,
// the box under it changes it in words, and on the right stands all of it with its buttons, over what else
// waits and what they already decided.
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type AgentView, useAgents } from "../agents.tsx";
import { askedBy, ItemQuestion, waitingFor, wordsOf } from "../asked.tsx";
import { useSession } from "../auth.tsx";
import { calledIn } from "../data/agents.ts";
import { useTimeZone } from "../data/frame.ts";
import {
  type DecidedItem,
  type Inbox,
  loadInbox,
  type OpenItem,
  useAnswers,
} from "../data/inbox.ts";
import { MAC_PROMPT_TOOL } from "../data/mac-prompt.ts";
import { BesideSheet, Desk, DeskHead, DeskWho } from "../desk.tsx";
import { useLast } from "../last.ts";
import { useNow } from "../now.ts";
import { useFocusKept, usePlan } from "../panel.tsx";
import { PostRow } from "../parts/cards.tsx";
import { Stamp } from "../parts/stamp.tsx";
import { Pile } from "../pile.tsx";
import { plainly } from "../results/args.ts";
import { inputIn } from "../results/index.tsx";
import { AroundIt } from "../results/result.tsx";
import { useTabs } from "../tabs.tsx";
import { actLabel } from "../tool-row.tsx";
import { type Answer, type AnswerState, type Load, useHeld, waited } from "../ui.tsx";
import { Sentence, type Word } from "../who.tsx";
import { quoted } from "../words.ts";
import { ToAgent, ToAsker } from "../write-to.tsx";

/**
 * The item in front: the one picked, or else `first`, or the newest. It stays until it is gone, so a newer
 * one never takes its place under a click. One answered elsewhere stays until another is picked, for the
 * person to read that.
 */
function useShown(items: readonly OpenItem[], states: Record<string, AnswerState>, first?: string) {
  const [shown, show] = useState<OpenItem>();
  const gone = shown && states[shown.id] === "already" ? shown : undefined;
  const wanted = shown ? shown.id : first;
  const item = items.find(({ id }) => id === wanted) ?? gone ?? items[0];
  if (item && item !== shown) show(item);
  return [item, show] as const;
}

/** What was chosen, as it goes on from "You said": the button's word small, and a question's choice as it is. */
export const chosen = ({ choice, tool }: DecidedItem) => {
  if (tool === "ask_question" || tool === MAC_PROMPT_TOOL) return quoted(choice, 60);
  const said = actLabel({ id: choice.toLowerCase(), label: choice }, tool);
  return said.charAt(0).toLowerCase() + said.slice(1);
};

/** More than this is no headline, and its card has all of it. */
const LONG = 140;

/** What the page says of an item: what is asked, and one thing more. Its card has all of it. */
export function aboutItem(item: OpenItem, chat?: string): { asks: string; more?: string } {
  const isQuestion = item.kind === "question" && !item.ask;
  // A question's own words, where it has a title besides, by which the list calls it.
  const asked = askedBy(isQuestion && item.prompt ? { ...item, title: "" } : item);
  const mail = item.tool === "gmail__GMAIL_SEND_EMAIL" ? inputIn(item.prompt) : undefined;
  const to = mail?.recipient_email;
  const isToOne = !mail?.cc && !mail?.bcc && !mail?.extra_recipients;
  const { title, line = "" } = wordsOf(asked);
  const [question, ...others] = item.ask?.questions ?? [];
  let asks = plainly(question ? question.question : title);
  if (others.length) asks = `${others.length + 1} questions for you.`;
  else if (to && isToOne) asks = `Send this to ${plainly(to)}?`;
  if (asks.length > LONG)
    asks = item.kind === "approval" ? "Shall it do this?" : "What do you say?";
  // A question's second line belongs to it. Of anything else, only what it is for.
  if (isQuestion && line && line.length <= LONG && !line.includes("\n"))
    return { asks, more: line };
  const its = item.job?.title ?? chat;
  return { asks, ...(its && { more: `It is for ${quoted(its)}.` }) };
}

/** What a list calls it: its own title, or what is asked. */
export const titleOf = (item: OpenItem) => plainly(item.title) || aboutItem(item).asks;

export function InboxPage({ item }: { item?: string }) {
  const person = useSession().person?.id ?? "";
  const [load, retry, refresh] = useLast("inbox", person, loadInbox);
  const { states, respond } = useAnswers(refresh);
  return <InboxView first={item} {...{ load, retry, states }} onAnswer={respond} />;
}

function InboxView(props: {
  load: Load<Inbox>;
  retry: () => void;
  states: Record<string, AnswerState>;
  onAnswer: (item: OpenItem, answer: Answer) => void;
  /** Which is in front as it opens. */
  first?: string;
}) {
  const { load, states } = props;
  const { all, owner, of } = useAgents();
  const { chats } = useNow();
  const { talkTo } = useTabs();
  const navigate = useNavigate();
  const isOne = !!usePlan()?.desk?.one;
  const { open, decided } = load.state === "ready" ? load.data : { open: [], decided: [] };
  const [item, show] = useShown(open, states, props.first);
  const main = all?.find((agent) => agent.main) ?? of();
  const agentOf = (one: { agent?: string; conversationId?: string | null }) => {
    // An older hub names the chat alone.
    const its = one.agent ? owner(one.agent) : of(one.conversationId ?? undefined).id;
    return all?.find(({ id }) => id === its) ?? main;
  };
  const goTo = (chat?: string | null) =>
    chat && void navigate({ to: "/chat/$id", params: { id: chat } });

  const [isOut, setIsOut] = useState(false);
  const [at, setAt] = useState(0);
  const [picks, setPicks] = useState(0);
  const place = useRef<HTMLElement>(null);
  const kept = useFocusKept(() => place.current?.focus());
  const pick = (one: OpenItem) => {
    flushSync(() => {
      show(one);
      setPicks(picks + 1);
    });
    // The page of it, which is under the rows in a small window, begins with what is asked.
    place.current?.parentElement?.scrollTo(0, 0);
  };

  const agent = item ? agentOf(item) : main;
  const said = item && aboutItem(item, chatTitle(chats, item));
  const words: Word[] = said
    ? [{ says: said.more ? `${said.asks} ` : said.asks }, ...quiet(said.more)]
    : load.state === "ready"
      ? [
          {
            says: "All answered.",
            ...(decided.length > 0 && { onPick: () => setIsOut(!isOut), open: isOut }),
          },
          ...quiet(
            ` When an agent needs a yes, it asks here and in your chat with ${calledIn(main)}.`,
          ),
        ]
      : load.state === "unreachable"
        ? [
            { says: "Your Inbox is out of reach. " },
            { says: "Try again.", quiet: true, onPick: props.retry },
          ]
        : load.state === "not-available"
          ? [{ says: "Not available here." }]
          : [];
  const says = words.length > 0 && (
    <>
      <DeskWho
        agent={agent}
        state={item && states[item.id] !== "already" ? "Needs you" : "Idle"}
        line={item ? `${waited(item.since)} ago` : "Chief of staff"}
        // A job's question is in the chat that asked for it.
        onPick={() => (item ? goTo(item.job?.askedIn ?? item.conversationId) : talkTo(main))}
      />
      <Sentence words={words} />
    </>
  );
  return (
    <>
      <Desk
        head={<DeskHead title="Inbox" />}
        box={
          item ? (
            <ToAsker
              key={item.id}
              {...{ item, agent, state: states[item.id] }}
              onAnswer={(answer) => props.onAnswer(item, answer)}
            />
          ) : (
            <ToAgent key={main.id} agent={main} />
          )
        }
        beside={
          item && {
            ...{ label: "What it asks", beside: "sheet" },
            children: (
              <BesideSheet>
                <section
                  className="inbox-stack pop-in"
                  aria-label="What it asks"
                  ref={place}
                  tabIndex={-1}
                  {...kept}
                >
                  <p className="sr-only" role="status">
                    <span key={item.id}>{waitingFor(askedBy(item))}</span>
                  </p>
                  {isOne && <div className="inbox-says">{says}</div>}
                  <Asked
                    key={item.id}
                    item={item}
                    agent={agent}
                    says={said && [item.title, said.asks, said.more].join(" ")}
                    // Into view, with a row more or less around it, or with another line over it.
                    moved={`${picks} ${open.length} ${said?.more}`}
                    state={states[item.id]}
                    onAnswer={(answer) => props.onAnswer(item, answer)}
                  />
                  <ul className="inbox-rows">
                    {open
                      .filter(({ id }) => id !== item.id)
                      .map((one) => (
                        <Row
                          key={one.id}
                          open
                          title={titleOf(one)}
                          line={`${agentOf(one).name} asks`}
                          stamp={<Stamp agent={agentOf(one)} size="xs" state="Needs you" />}
                          onPick={() => pick(one)}
                        />
                      ))}
                    <Decided all={decided} agentOf={agentOf} onPick={goTo} />
                  </ul>
                </section>
              </BesideSheet>
            ),
          }
        }
      >
        {!(isOne && item) && says}
      </Desk>
      {!item && decided.length > 0 && (
        <Pile
          label="What you decided"
          cards={decided.slice(0, MOST).map((one) => ({
            ...{ id: one.id, title: one.title, from: saidOf(one) },
            small: <Stamp agent={agentOf(one)} size="xs" />,
            large: <Stamp agent={agentOf(one)} size="m" marked />,
            onPick: one.conversationId ? () => goTo(one.conversationId) : undefined,
          }))}
          {...{ at, onAt: setAt, out: isOut, isCalm: true, hasStamp: true }}
          onHide={() => setIsOut(false)}
        />
      )}
    </>
  );
}

const quiet = (says?: string): Word[] => (says ? [{ says, quiet: true }] : []);
const saidOf = (one: DecidedItem) =>
  one.choice ? `You said ${chosen(one)}, ${waited(one.at)} ago` : `Answered, ${waited(one.at)} ago`;
/** What the chat that asks is called, if it is on their list. The main one is called nothing. */
const chatTitle = (chats: ReturnType<typeof useNow>["chats"], { conversationId }: OpenItem) =>
  chats?.find(({ id, main }) => id === conversationId && !main)?.title;

/** All that it asks. Key it by its item: one that takes another's place takes no click meant for that one. */
function Asked(props: {
  item: OpenItem;
  agent: AgentView;
  /** What the page says of it beside or over its card, and what it is called in the list. */
  says?: string;
  /** Changes with whatever moves it on the page: a press meant for what was there is not for it. */
  moved: string;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
}) {
  const held = useHeld(props.moved);
  const { all: crew = [] } = useAgents();
  const zone = useTimeZone();
  return (
    <div className="inbox-asked" {...held}>
      <AroundIt value={{ agent: props.agent, crew, calls: [], zone, over: props.says }}>
        <ItemQuestion item={props.item} state={props.state} onAnswer={props.onAnswer} />
      </AroundIt>
    </div>
  );
}

function Row(props: {
  open?: boolean;
  title: string;
  line: string;
  stamp: ReactNode;
  /** Unset where there is nothing to open. */
  onPick?(): void;
}) {
  return (
    <li className="inbox-row">
      {props.onPick && (
        <button
          type="button"
          className="pile-press"
          aria-label={props.title}
          onClick={props.onPick}
        />
      )}
      <PostRow
        as="div"
        slim
        raised
        open={!!props.open}
        title={props.title}
        line={props.line}
        stamp={props.stamp}
      >
        {props.open && <span className="dot" />}
      </PostRow>
    </li>
  );
}

/** As many as are drawn beside a card, and one more is not hidden behind a button. */
const FEW = 3;
const MOST = 6;

function Decided(props: {
  all: readonly DecidedItem[];
  agentOf(one: DecidedItem): AgentView;
  onPick(chat?: string | null): void;
}) {
  const { all } = props;
  const [isAll, setIsAll] = useState(false);
  const shown = isAll || all.length <= FEW ? all : all.slice(0, FEW - 1);
  return (
    <>
      {shown.map((one) => (
        <Row
          key={one.id}
          title={one.title}
          line={saidOf(one)}
          stamp={<Stamp agent={props.agentOf(one)} size="xs" />}
          onPick={one.conversationId ? () => props.onPick(one.conversationId) : undefined}
        />
      ))}
      {shown.length < all.length && (
        <li>
          <button type="button" className="inbox-more" onClick={() => setIsAll(true)}>
            {`${all.length - shown.length} more that you decided`}
          </button>
        </li>
      )}
    </>
  );
}
