// Questions the agent asks, with choices, as the design canvas draws them (Choice). Our cloud's agent
// asks one, through eve. The person's own Claude or Codex asks one or more, which their next message
// answers in plain words: nothing waits for them on the Mac, and the conversation holds it all.
import { Checkbox } from "@base-ui/react/checkbox";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { EveMessage } from "eve/react";
import { useId, useState } from "react";
import { field, plural, type Row, YOU_DECIDE } from "./tool-row.tsx";
import { type Answer, type AnswerState, Button, Closed, Icon } from "./ui.tsx";

type Ask = {
  question: string;
  /** The rest of what it asks, when it asks in more than one line. */
  line?: string;
  options: readonly { label: string; description?: string }[];
  /** More than one may be picked. */
  many?: boolean;
};
/** What the person says to one question: the options picked, by their place, and their own words. */
type Said = { picked: readonly number[]; own: string };
const NOTHING: Said = { picked: [], own: "" };

/** Several questions, answered together. Nothing said means that the agent decides. */
export function Questions(props: {
  asks: readonly Ask[];
  /** Picked for the person until they say something else. */
  initial?: readonly Said[];
  /** Only a choice will do: no words of their own, and no leaving it to the agent. */
  strict?: boolean;
  state?: AnswerState;
  onAnswer(said?: readonly Said[]): void;
}) {
  const { asks, strict } = props;
  const [given, setGiven] = useState(props.initial ?? []);
  const said = asks.map((_, n) => given[n] ?? NOTHING);
  const put = (n: number, now: Said) => setGiven(said.with(n, now));
  const formId = useId();
  const busy = props.state === "sending";
  const whole = !busy && said.every(({ picked, own }) => picked.length > 0 || own.trim());
  return (
    <form
      className="ask pick"
      aria-label="Your agent asks you"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (whole) props.onAnswer(said);
      }}
    >
      {asks.map(({ question, line, options, many }, n) => {
        const { picked, own } = said[n];
        const titleId = `${formId}${n}`;
        const rows = options.map((option, at) => {
          return (
            // biome-ignore lint/a11y/noLabelWithoutControl: the mark is the control.
            // biome-ignore lint/suspicious/noArrayIndexKey: two options can have one label.
            <label key={at} className="pick-row">
              <span className="pick-words">
                <span>{option.label}</span>
                {option.description && <span>{option.description}</span>}
              </span>
              {many ? (
                <Checkbox.Root
                  className="pick-mark"
                  checked={picked.includes(at)}
                  onCheckedChange={(on) => {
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
            key={question}
            className="pick-question"
            aria-labelledby={many ? `${titleId} ${titleId}-any` : titleId}
          >
            <div className="pick-head">
              <div className="ask-words">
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
                    onValueChange={(at) => at !== null && put(n, { picked: [at], own: "" })}
                  >
                    {rows}
                  </RadioGroup>
                ))}
              {!strict && (
                <input
                  className="pick-own"
                  aria-label={`Your own answer to: ${question}`}
                  placeholder={options.length ? "Or say it in your own words" : "Your answer"}
                  value={own}
                  onChange={(event) =>
                    put(n, { picked: many ? picked : [], own: event.target.value })
                  }
                />
              )}
            </div>
          </fieldset>
        );
      })}
      {props.state === "sent" || props.state === "already" ? (
        <Closed state={props.state} />
      ) : (
        <div className="ask-buttons">
          <Button type="submit" kind="do" waiting={!whole}>
            Answer
          </Button>
          {!strict && (
            <Button waiting={busy} onClick={() => props.onAnswer()}>
              You decide
            </Button>
          )}
        </div>
      )}
      {busy && (
        <p className="caption" role="status">
          Sending your answer
        </p>
      )}
      {props.state === "failed" && (
        <p className="error" role="alert">
          Your answer did not go through. Try again.
        </p>
      )}
    </form>
  );
}

/** The one question eve asks at a time, whose answer is a choice's id or the person's own words. */
export function Choice(props: {
  title: string;
  line?: string;
  options: readonly { id: string; label: string; description?: string }[];
  /** The option picked for the person until they pick. */
  initial?: string;
  freeform: boolean;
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
      state={props.state}
      onAnswer={(said) => {
        if (!said) return props.onAnswer({ text: YOU_DECIDE });
        const [{ picked, own }] = said;
        props.onAnswer(picked.length ? { optionId: options[picked[0]].id } : { text: own.trim() });
      }}
    />
  );
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The person's answers as their next message: each question on a line, its answer on the next. */
const inWords = (asks: readonly Ask[], said?: readonly Said[]) =>
  said
    ? asks
        .map(({ question, options }, n) => {
          const { picked, own } = said[n];
          const labels = picked.map((at) => oneLine(options[at].label));
          return `${oneLine(question)}\n${[...labels, oneLine(own)].filter(Boolean).join(", ")}`;
        })
        .join("\n\n")
    : YOU_DECIDE;

/** The row a message shows as when it is `inWords`, or none when the person wrote something else. */
function rowOf(text: string, asks: readonly Ask[]): Row | undefined {
  const row: Row = { says: "", live: false, stack: ["chat"], steps: [], openable: false };
  if (text === YOU_DECIDE) return { ...row, says: "You left it to your agent" };
  const answers = text.split("\n\n").map((answer) => answer.split("\n"));
  const whole =
    answers.length === asks.length &&
    answers.every(
      ([question, answer, ...more], n) =>
        question === oneLine(asks[n].question) && answer && !more.length,
    );
  if (!whole) return;
  const steps = answers.map(([text, meta], n) => ({
    id: `${n}`,
    icon: "chat" as const,
    text,
    meta,
  }));
  return { ...row, says: `You answered ${plural(asks.length, "question")}`, steps, openable: true };
}

/** What a reply asked (`mac_ask`, agent/lib/mac-model.ts), and its parts without the same in words. */
function askedIn(message: EveMessage) {
  const asks: Ask[] = [];
  let id: string | undefined;
  /** The words that come next, which the card says instead. */
  let words = "";
  const parts = message.parts.map((part) => {
    if (part.type === "text" && words && part.text.startsWith(words)) {
      const text = part.text.slice(words.length).trimStart();
      words = "";
      return { ...part, text };
    }
    // Checked by the hub (agent/lib/mac-link.ts); while it streams in, there may be none yet.
    const questions =
      part.type === "tool" && part.name === "mac_ask" && field(part.input, "questions");
    if (part.type !== "tool" || !Array.isArray(questions)) return part;
    id ??= part.callId;
    words = String(field(part.input, "text")).trimStart();
    // One asked twice wants one answer.
    for (const ask of questions as Ask[])
      if (!asks.some(({ question }) => question === ask.question)) asks.push(ask);
    return part;
  });
  return id && asks.length ? { id, asks, parts } : undefined;
}

type Mine = { text: string; files: readonly unknown[] };

/**
 * The conversation with what the person's own Claude or Codex asked as a card. `open` is the one that
 * waits, in the message `at`; `rows` are the messages that answered one, those still `held` here
 * included. A question that anything else followed stays in words, where the person answered it.
 */
export function withAsks(messages: readonly EveMessage[], held: readonly Mine[] = []) {
  const shown = [...messages];
  const rows = new Map<EveMessage | Mine, Row>();
  type Open = {
    id: string;
    at: number;
    asks: readonly Ask[];
    /** The answer as the message to send. */
    words: (said?: readonly Said[]) => string;
  };
  let open: Open | undefined;
  const follow = (message?: EveMessage | Mine, text = "") => {
    if (!open) return;
    const row = message && rowOf(text, open.asks);
    if (message && row) rows.set(message, row);
    else shown[open.at] = messages[open.at];
    open = undefined;
  };
  for (const [at, message] of messages.entries()) {
    if (message.role === "user") {
      // One that did not go through answers nothing.
      if (message.metadata?.status === "failed") continue;
      const texts = message.parts.map((part) => (part.type === "text" ? part.text : undefined));
      follow(message, texts.length === 1 ? texts[0] : undefined);
      continue;
    }
    const asked = askedIn(message);
    if (!asked) continue;
    follow();
    const { id, asks, parts } = asked;
    open = { id, at, asks, words: (said) => inWords(asks, said) };
    shown[at] = { ...message, parts };
  }
  const [first] = held;
  if (first) follow(first, first.files.length ? undefined : first.text);
  return { shown, rows, open: open as Open | undefined };
}
