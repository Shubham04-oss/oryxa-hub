// Questions the agent asks, with choices: tickets where each has one, else a card with a list for each
// question. Our cloud's agent asks one, through eve. The person's own Claude or Codex asks one or more, which their next message
// answers in plain words: nothing waits for them on the Mac, and the conversation holds it all.

import { Checkbox } from "@base-ui/react/checkbox";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { EveMessage } from "eve/react";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import type { Ticket } from "./data/inbox.ts";
import { AgentText } from "./markdown.tsx";
import { AskRow } from "./parts/cards.tsx";
import { Stamp } from "./parts/stamp.tsx";
import { areTickets, askOf, type TicketChoice, Tickets } from "./parts/ticket.tsx";
import { Answering, AroundIt } from "./results/result.tsx";
import { field, plural, type Row, YOU_DECIDE } from "./tool-row.tsx";
import { type Answer, type AnswerState, Button, Closed, Icon } from "./ui.tsx";
import { oneLine } from "./words.ts";

export type Ask = {
  question: string;
  /** Optional short tag/category pill shown above the question. */
  header?: string;
  /** The rest of what it asks, when it asks in more than one line. */
  line?: string;
  options: readonly { label: string; description?: string; preview?: string; ticket?: Ticket }[];
  /** More than one may be picked. */
  many?: boolean;
  /** Masks the freeform input (e.g. Codex `isSecret` questions). */
};
const keyOf = ({ question, options, many }: Ask) => JSON.stringify([question, options, many]);
/** What the person says to one question: the options picked, by their place, and their own words. */
export type Said = { picked: readonly number[]; own: string };
/** For one on the message box, which can move to another place on the page: what they said so far. */
export type OnBox = { said?: readonly Said[]; onSaid(said: readonly Said[]): void };
const NOTHING: Said = { picked: [], own: "" };

type QuestionsProps = {
  asks: readonly Ask[];
  /** How option previews are formatted; HTML is always rendered as escaped text, never raw HTML. */
  previewFormat?: "markdown" | "html";
  /** Picked for the person until they say something else. */
  initial?: readonly Said[];
  /** Only a choice will do: no words of their own, and no leaving it to the agent. */
  strict?: boolean;
  /** The most characters of their own words that will be taken. */
  most?: number;
  /** Whoever is to hear the answer can't yet, and a line above the box says why. */
  waits?: boolean;
  onBox?: OnBox;
  state?: AnswerState;
  onAnswer(said?: readonly Said[]): void;
};

/** Several questions, answered together. Nothing said means that the agent decides. */
export function Questions(props: QuestionsProps) {
  const [only, ...more] = props.asks;
  const { options, many } = only ?? {};
  if (options && !many && !more.length && areTickets(options))
    return <ChooseTicket {...props} ask={only} choices={options} />;
  return <Choose {...props} />;
}

/** The mark of whose question it is, where that is known. */
function Asker() {
  const { agent } = useContext(AroundIt);
  return agent && <Stamp agent={agent} size="s" state="Needs you" />;
}

const plain = (words = "") => words.replace(/\s+/g, " ").trim();

/** The words of the picked ticket that are cut off there, which has one line for each of them. */
function useCutWords(at: number) {
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: another ticket has other words.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => {
      const all = [...el.querySelectorAll(".tickets > [data-checked] .cut")];
      setCut(
        all
          .filter((one) => one.scrollWidth > one.clientWidth + 1)
          .map((one) => one.textContent)
          .join(", "),
      );
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [at]);
  return [box, cut] as const;
}

/** One of a few tickets, and the row that asks for the picked one. */
function ChooseTicket(
  props: QuestionsProps & { ask: Ask; choices: readonly (TicketChoice & { ticket: Ticket })[] },
) {
  const { ask, choices, state, onAnswer, onBox } = props;
  const { agent, over = "" } = useContext(AroundIt);
  const { question, line: more } = ask;
  const isSaid = [question, more].every((words) => plain(over).includes(plain(words)));
  // The agent puts first what it would take.
  const [given] = onBox?.said ?? props.initial ?? [];
  const [at, setAt] = useState(given?.picked[0] ?? 0);
  const { title, line, yes, no } = askOf(choices[at]);
  const [box, cut] = useCutWords(at);
  const isOver = state === "sent" || state === "already";
  const held = state === "sending" || props.waits;
  return (
    <div className="choose-ticket" ref={box} aria-busy={state === "sending" || undefined}>
      {/* A ticket says what it is, and only the question what it is for and what comes of it. */}
      {!isSaid && (
        <div className="pick-words-of selectable">
          <h2>{question}</h2>
          {more && <p>{more}</p>}
        </div>
      )}
      <Tickets
        label={[question, more].filter(Boolean).join(" ")}
        choices={choices}
        picked={at}
        onPick={
          isOver
            ? undefined
            : (next) => {
                setAt(next);
                onBox?.onSaid([{ picked: [next], own: "" }]);
              }
        }
      />
      <AskRow
        label={`${agent?.name ?? "Your agent"} asks you`}
        title={title}
        line={[line, cut].filter(Boolean).join(" ")}
        stamp={<Asker />}
      >
        {isOver ? (
          <Closed state={state} />
        ) : (
          <>
            {!props.strict && (
              <Button
                size={36}
                waiting={held}
                onClick={() => onAnswer([{ picked: [], own: `${no}.` }])}
              >
                {no}
              </Button>
            )}
            <Button
              kind="do"
              size={36}
              waiting={held}
              onClick={() => onAnswer([{ picked: [at], own: "" }])}
            >
              {yes}
            </Button>
          </>
        )}
      </AskRow>
      <Answering state={state} />
    </div>
  );
}

/** Questions in words, each with a list of choices or a field. */
function Choose(props: QuestionsProps) {
  const { asks, strict, previewFormat } = props;
  const [given, setGiven] = useState(props.onBox?.said ?? props.initial ?? []);
  const [focused, setFocused] = useState<Record<number, number>>({});
  const said = asks.map((_, n) => given[n] ?? NOTHING);
  const put = (n: number, now: Said) => {
    const next = said.with(n, now);
    setGiven(next);
    props.onBox?.onSaid(next);
  };
  const focusOption = (n: number, at: number | undefined) =>
    setFocused((now) => {
      if (at === undefined) {
        if (!(n in now)) return now;
        const { [n]: _, ...rest } = now;
        return rest;
      }
      return now[n] === at ? now : { ...now, [n]: at };
    });
  const formId = useId();
  const busy = props.state === "sending";
  const held = busy || props.waits;
  const whole = !held && said.every(({ picked, own }) => picked.length > 0 || own.trim());
  const all = asks.map((ask, n) => {
    const { question, header, line, options, many } = ask;
    const { picked, own } = said[n];
    const titleId = `${formId}${n}`;
    const focusedAt = focused[n];
    const previewAt =
      focusedAt !== undefined && options[focusedAt]?.preview
        ? focusedAt
        : (picked.findLast((at) => Boolean(options[at]?.preview)) ??
          options.findIndex((option) => Boolean(option.preview)));
    const previewOption = previewAt >= 0 ? options[previewAt] : undefined;
    const rows = options.map((option, at) => {
      return (
        // biome-ignore lint/a11y/noLabelWithoutControl: the mark is the control.
        <label
          // biome-ignore lint/suspicious/noArrayIndexKey: two options can have one label.
          key={at}
          className="pick-row"
          onMouseEnter={() => option.preview && focusOption(n, at)}
          onFocus={() => option.preview && focusOption(n, at)}
        >
          <span className="pick-words">
            <span>{nameOf(option, at)}</span>
            {option.description && <span>{option.description}</span>}
          </span>
          {many ? (
            <Checkbox.Root
              className="pick-mark"
              checked={picked.includes(at)}
              onCheckedChange={(on) => {
                if (option.preview) focusOption(n, at);
                const rest = picked.filter((other) => other !== at);
                put(n, { picked: on ? [...rest, at].sort((a, b) => a - b) : rest, own });
              }}
            >
              <Icon name="check" size={11} />
            </Checkbox.Root>
          ) : (
            <Radio.Root value={at} className="pick-mark">
              <Icon name="check" size={11} />
            </Radio.Root>
          )}
        </label>
      );
    });
    return (
      <fieldset
        key={keyOf(ask)}
        className="pick-question"
        aria-labelledby={many ? `${titleId} ${titleId}-any` : titleId}
      >
        <div className="pick-head">
          <div className="pick-words-of">
            {header && <span className="pick-header">{header}</span>}
            <h2 id={titleId}>{question}</h2>
            {line && <p>{line}</p>}
          </div>
          {many && (
            <span id={`${titleId}-any`} className="pick-any">
              Pick any
            </span>
          )}
        </div>
        <div className="pick-list">
          {options.length > 0 &&
            (many ? (
              <div>{rows}</div>
            ) : (
              <RadioGroup
                aria-labelledby={titleId}
                value={picked[0] ?? null}
                // One answer: picking one replaces the person's own words, and the other way round.
                onValueChange={(at) => {
                  if (at === null) return;
                  focusOption(n, options[at]?.preview ? at : undefined);
                  put(n, { picked: [at], own: "" });
                }}
              >
                {rows}
              </RadioGroup>
            ))}
          {!strict && (
            <input
              className="pick-own"
              aria-label={`Your own answer to: ${question}`}
              placeholder={options.length ? "Or say it in your own words" : "Your answer"}
              maxLength={props.most}
              value={own}
              onChange={(event) => put(n, { picked: many ? picked : [], own: event.target.value })}
            />
          )}
        </div>
        {previewOption?.preview && (
          <section
            className="pick-preview"
            aria-label={`Preview: ${nameOf(previewOption, previewAt)}`}
          >
            <span className="caption">Preview: {nameOf(previewOption, previewAt)}</span>
            {previewFormat === "html" ? (
              <pre className="pick-preview-code">{previewOption.preview}</pre>
            ) : (
              <div className="message-body selectable pick-preview-md">
                <AgentText text={previewOption.preview} />
              </div>
            )}
          </section>
        )}
      </fieldset>
    );
  });
  return (
    <form
      className="post choose"
      data-open="true"
      aria-label="Your agent asks you"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (whole) props.onAnswer(said);
      }}
    >
      <Asker />
      <div className="choose-all">
        {all}
        {props.state === "sent" || props.state === "already" ? (
          <Closed state={props.state} />
        ) : (
          <div className="result-acts">
            {!strict && (
              <Button size={36} waiting={held} onClick={() => props.onAnswer()}>
                You decide
              </Button>
            )}
            <Button type="submit" kind="do" size={36} waiting={!whole}>
              Answer
            </Button>
          </div>
        )}
        <Answering state={props.state} />
      </div>
    </form>
  );
}

/** The one question eve asks at a time, whose answer is a choice's id or the person's own words. */
export function Choice(props: {
  title: string;
  line?: string;
  options: readonly { id: string; label: string; description?: string; ticket?: Ticket }[];
  /** The option picked for the person until they pick. */
  initial?: string;
  freeform: boolean;
  onBox?: OnBox;
  state?: AnswerState;
  onAnswer(answer: Answer): void;
}) {
  const { title, line, options } = props;
  const initial = options.findIndex(({ id }) => id === props.initial);
  return (
    <Questions
      asks={[{ question: title, line, options }]}
      initial={initial < 0 ? undefined : [{ picked: [initial], own: "" }]}
      strict={!props.freeform}
      onBox={props.onBox}
      state={props.state}
      onAnswer={(said) => {
        if (!said) return props.onAnswer({ text: YOU_DECIDE });
        const [{ picked, own }] = said;
        props.onAnswer(picked.length ? { optionId: options[picked[0]].id } : { text: own.trim() });
      }}
    />
  );
}

/** What a choice is called: a model may leave it blank. */
export const nameOf = ({ label }: { label: string }, at: number) =>
  oneLine(label) || `Choice ${at + 1}`;

/**
 * The person's answers as their next message: each question on a line, its answer on the next. Leaving
 * it to the agent names the questions too, since it may ask another before it reads this.
 */
export const inWords = (asks: readonly Ask[], said?: readonly Said[]) =>
  asks
    .map(({ question, options }, n) => {
      const { picked, own } = said?.[n] ?? { picked: [], own: YOU_DECIDE };
      const names = picked.map((at) => nameOf(options[at], at));
      return `${oneLine(question)}\n${[...names, oneLine(own)].filter(Boolean).join(", ")}`;
    })
    .join("\n\n");

/** The row a message shows as when it is `inWords`, or none when the person wrote something else. */
function rowOf(text: string, asks: readonly Ask[]): Row | undefined {
  const row: Row = { says: "", live: false, steps: [], openable: false };
  const its = { icon: "chat", you: true } as const;
  const left = {
    ...row,
    says: "You left it to your agent",
    steps: [{ ...its, id: "left", text: "You left it to your agent" }],
  };
  if (text === YOU_DECIDE) return left;
  const answers = text.split("\n\n").map((answer) => answer.split("\n"));
  const whole =
    answers.length === asks.length &&
    answers.every(
      ([question, answer, ...more], n) =>
        question === oneLine(asks[n].question) && answer && !more.length,
    );
  if (!whole) return;
  if (answers.every(([, answer]) => answer === YOU_DECIDE)) return left;
  const steps = answers.map(([text, meta], n) => ({ ...its, id: `${n}`, text, meta }));
  return { ...row, says: `You answered ${plural(asks.length, "question")}`, steps, openable: true };
}

/** One call of a reply's that asks (`mac_ask`, agent/lib/mac-model.ts), without what it asked before. */
type Asking = { id: string; asks: Ask[] };

function asksIn(message: EveMessage): Asking[] {
  const known = new Set<string>();
  return message.parts.flatMap((part) => {
    // Checked by the hub (agent/lib/mac-link.ts); while it streams in, there may be none yet.
    const questions =
      part.type === "tool" && part.name === "mac_ask" && field(part.input, "questions");
    if (part.type !== "tool" || !Array.isArray(questions)) return [];
    // One asked twice wants one answer.
    const asks = (questions as Ask[]).filter((ask) => {
      const is = keyOf(ask);
      return !known.has(is) && known.add(is);
    });
    return [{ id: part.callId, asks }];
  });
}

/** A reply's parts without the words of what it asked, for the box or a row says those; but `kept`'s. */
function withoutWords(message: EveMessage, kept: readonly Asking[]) {
  let words = "";
  return message.parts.map((part) => {
    if (
      part.type === "tool" &&
      part.name === "mac_ask" &&
      !kept.some(({ id }) => id === part.callId)
    )
      // As the hub writes them.
      words = String(field(part.input, "text")).replace(/^\n+/, "");
    if (part.type !== "text" || !words || !part.text.startsWith(words)) return part;
    const text = part.text.slice(words.length).trimStart();
    words = "";
    return { ...part, text };
  });
}

type Mine = { text: string; files: readonly unknown[] };

/**
 * The conversation without the words of what the person's own Claude or Codex asked. `open` is the one
 * that waits; `rows` are the messages that answered one, those still `held` here included. A question
 * that anything else followed stays in words, where the person answered it.
 */
export function withAsks(messages: readonly EveMessage[], held: readonly Mine[] = []) {
  const shown = [...messages];
  const rows = new Map<EveMessage | Mine, Row>();
  /** What still waits for an answer, and in which message. */
  let waits = undefined as { at: number; asking: readonly Asking[] } | undefined;
  const follow = (message?: EveMessage | Mine, text = "") => {
    if (!waits) return;
    const { at, asking } = waits;
    waits = undefined;
    // Codex goes on while they answer, so it may have asked more since the card this answers.
    for (let n = asking.length; message && n > 0; n--) {
      const row = rowOf(
        text,
        asking.slice(0, n).flatMap(({ asks }) => asks),
      );
      if (!row) continue;
      rows.set(message, row);
      const rest = asking.slice(n);
      if (rest.some(({ asks }) => asks.length)) waits = { at, asking: rest };
      return;
    }
    shown[at] = { ...messages[at], parts: withoutWords(messages[at], asking) };
  };
  for (const [at, message] of messages.entries()) {
    if (message.role === "user") {
      // One that did not go through answers nothing.
      if (message.metadata?.status === "failed") continue;
      const texts = message.parts.map((part) => (part.type === "text" ? part.text : undefined));
      follow(message, texts.length === 1 ? texts[0] : undefined);
      continue;
    }
    const asking = asksIn(message);
    if (!asking.some(({ asks }) => asks.length)) continue;
    follow();
    waits = { at, asking };
    shown[at] = { ...message, parts: withoutWords(message, []) };
  }
  const [first] = held;
  if (first) follow(first, first.files.length ? undefined : first.text);
  const asking = waits?.asking ?? [];
  const asks = asking.flatMap(({ asks }) => asks);
  const open = waits && {
    id: asking[0].id,
    asks,
    /** The answer as the message to send. */
    words: (said?: readonly Said[]) => inWords(asks, said),
  };
  return { shown, rows, open };
}
