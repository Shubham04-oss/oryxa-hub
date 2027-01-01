// What came of a tool, as a card: an email, a change in the calendar, a command. Its edge is dashed until it
// has happened and solid once it has; how it stands is said in a word at its top or its foot.

import type { EveToolPart } from "eve/react";
import { createContext, type ReactNode, useContext, useId, useState } from "react";
import type { AgentView } from "../agents.tsx";
import type { AppId } from "../data/connections.ts";
import { AppMark } from "../parts/app-mark.tsx";
import { Post } from "../parts/cards.tsx";
import { Ring } from "../parts/controls.tsx";
import { Sign } from "../parts/sign.tsx";
import type { StampOf } from "../parts/stamp.tsx";
import type { Is } from "../tool-row.tsx";
import {
  type Answer,
  type AnswerState,
  Button,
  Closed,
  Icon,
  type IconName,
  type Option,
} from "../ui.tsx";
import { plainly } from "./args.ts";

/** What a card knows of the chat that it stands in. In the Inbox there is nothing around it. */
export type Around = {
  /** Whose chat it is, for the stamp of what it asks. */
  agent?: StampOf & { name: string; id?: string };
  /** The person's other agents, for what one of them wrote. */
  crew: readonly AgentView[];
  /** All that was called in the chat, the oldest first. */
  calls: readonly EveToolPart[];
  /** The person's time zone. */
  zone?: string;
  /** The words in sight right over what it asks: a question that they say is not there a second time. */
  over?: string;
  /** Puts words into the message box, for the person to finish or send. */
  write?(words: string): void;
};
export const AroundIt = createContext<Around>({ crew: [], calls: [] });

/** The question while it waits, and the way to answer it. */
export type Asked = {
  title: string;
  line?: string;
  options: readonly Option[];
  /** They may answer in their own words. */
  freeform?: boolean;
  state?: AnswerState;
  onAnswer(answer: Answer): void;
};

/** One call, as its card needs it. */
export type Doing = {
  id: string;
  /** The tool's. */
  name: string;
  input: unknown;
  output?: unknown;
  is: Is;
  /** When it was over, as ISO, and how long it took. */
  at?: string;
  took?: number;
  /** Why it did not work. */
  why?: string;
  /** Only while it asks. */
  asked?: Asked;
};

/** How it stands, in a word. */
export function Stands({ is, children }: { is: Is; children: ReactNode }) {
  return (
    <span className="standing" role="status">
      {is === "asks" && <span className="not-yet" />}
      {is === "works" && <Ring size={14} />}
      {is === "done" && <Icon name="check" size={13} pen={3} />}
      {is === "failed" && <Icon name="alert" size={14} pen={2.2} />}
      <span>{children}</span>
    </span>
  );
}

/** What can be answered: the yes last, and nothing once it is on its way elsewhere. */
export function Acts({ asked }: { asked: Asked }) {
  const { options, state, onAnswer } = asked;
  const { write } = useContext(AroundIt);
  const [text, setText] = useState("");
  const [yes, ...others] = options;
  const busy = state === "sending";
  if (state === "sent" || state === "already") return <Closed state={state} />;
  return (
    <div className="result-acts">
      {asked.freeform && (
        <form
          className="result-own"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && text.trim()) onAnswer({ text: text.trim() });
          }}
        >
          <input
            className="field"
            aria-label="Your answer"
            placeholder="Your answer"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" size={34} waiting={busy || !text.trim()}>
            Answer
          </Button>
        </form>
      )}
      {others.map(({ id, label }) => (
        <Button key={id} size={34} waiting={busy} onClick={() => onAnswer({ optionId: id })}>
          {label}
        </Button>
      ))}
      {yes && (
        <Button
          kind="do"
          size={34}
          // With a message box below, not called as the box's own button is, which sends something else.
          aria-label={write && yes.label === "Send" ? "Send it" : undefined}
          waiting={busy}
          onClick={() => onAnswer({ optionId: yes.id })}
        >
          {yes.label}
        </Button>
      )}
    </div>
  );
}

/** What is said of an answer that is on its way, or did not arrive. */
export function Answering({ state }: { state?: AnswerState }) {
  if (state === "sending")
    return (
      <p className="caption" role="status">
        Sending your answer
      </p>
    );
  if (state !== "failed") return null;
  return (
    <p className="error" role="alert">
      Could not send your answer. Try again.
    </p>
  );
}

/** Every argument that the card has not said in words of its own, so that nobody says yes to what is hidden. */
export type ArgRow = { key: string; label: string; value: string; code: boolean };
export function ArgRows({ rows }: { rows: readonly ArgRow[] }) {
  if (!rows.length) return null;
  return (
    <dl className="result-rows selectable">
      {rows.map((row) => (
        <div key={row.key}>
          <dt>{row.label}</dt>
          <dd>{row.code ? <pre>{row.value}</pre> : row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The card itself. */
export function Result(props: {
  is: Is;
  /** What kind of thing it is, for a screen reader: "A change in your calendar". */
  label: string;
  icon: IconName;
  /** Whose logo is in place of the icon. */
  app?: AppId;
  title: string;
  line?: ReactNode;
  /** How it stands. */
  word?: string;
  children?: ReactNode;
  /** Small things to know, at the foot. */
  facts?: ReactNode;
  asked?: Asked;
  /** Opens the rest of it, beside how it stands. */
  more?: ReactNode;
}) {
  const { is, asked } = props;
  const titleId = useId();
  return (
    <Post
      open={is === "asks" || is === "left"}
      className="result"
      aria-label={props.label}
      aria-busy={asked?.state === "sending" || undefined}
      aria-describedby={titleId}
    >
      <header className="card-top">
        <span className="round-place">
          {props.app ? (
            <AppMark app={props.app} size={22} />
          ) : (
            <Sign name={props.icon} size={18} pen={1.7} />
          )}
        </span>
        <div className="card-top-says">
          {/* Asked, it is said whole: that is what a yes is to. */}
          <h2 id={titleId} className={is === "asks" ? undefined : "cut"}>
            {plainly(props.title)}
          </h2>
          {props.line && <p className={is === "asks" ? undefined : "cut"}>{props.line}</p>}
        </div>
        {props.more}
        {props.word && <Stands is={is}>{props.word}</Stands>}
      </header>
      {props.children}
      {(props.facts || asked) && (
        <footer className="result-foot">
          {props.facts}
          {asked && <Acts asked={asked} />}
        </footer>
      )}
      <Answering state={asked?.state} />
    </Post>
  );
}

/** "Asha gets a mail", with what it is about before it; `pills` each lie in a well. */
export function Facts(props: {
  facts: readonly { icon: IconName; says: string }[];
  pills?: boolean;
}) {
  const { facts, pills } = props;
  if (!facts.length) return null;
  return (
    <ul className="result-facts" data-pills={pills}>
      {facts.map(({ icon, says }) => (
        <li key={says}>
          <Sign name={icon} size={14} pen={pills ? 2 : 2.2} />
          {says}
        </li>
      ))}
    </ul>
  );
}
