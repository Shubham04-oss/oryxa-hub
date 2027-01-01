// What an agent asks the person: its words, the card that it has in the chat, and the same for an item of the
// Inbox, wherever that is shown.
import type { openInteractions } from "eve/events";
import { type ReactNode, useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { Choice, inWords, type OnBox, Questions } from "./choice.tsx";
import { hub } from "./data/hub.ts";
import { type OpenItem, withTickets } from "./data/inbox.ts";
import { MAC_PROMPT_TOOL, macPromptIn } from "./data/mac-prompt.ts";
import { MacPromptCard } from "./mac-prompt.tsx";
import { formatArgKey, formatToolArgs, plainly } from "./results/args.ts";
import { ARG, CardOf, inputIn, NOTHING, saysMore } from "./results/index.tsx";
import { saysAll } from "./results/plain.tsx";
import {
  actLabel,
  ChangeWords,
  describeAppTool,
  parseAppTool,
  profileChanges,
} from "./tool-row.tsx";
import { type Answer, type AnswerState, type Option, useHeld, useLoad } from "./ui.tsx";

type Prompt = ReturnType<typeof openInteractions>[number];
/** What a card asks, which the Inbox has too, without the rest of its turn. */
export type Asked = Pick<Prompt, "request" | "call">;
type AskedInput = Extract<Prompt["call"], { input?: unknown }>["input"];

/** How the hub asks for a command that goes on the internet (agent/tools/bash.ts). */
const RUNS =
  /^Run this networked command in your cloud computer(?: \(in (.+)\))?\?\n(?<command>[\s\S]+)$/;

/**
 * What a tool is asked for with. The Inbox has only the hub's words for it, and each tool's are written in
 * their own way: a command is there letter for letter, and only an app's arguments are one to a line.
 */
export function inputOf({ request, call }: Asked): unknown {
  if (!call || "input" in call) return call?.input;
  if (parseAppTool(call.name)) return inputIn(request.prompt);
  const runs = call.name === "bash" && RUNS.exec(request.prompt);
  if (!runs) return undefined;
  return { command: runs.groups?.command, cwd: runs[1], network: true };
}

/** A request's question, and under it what a yes means: eve's own title, or its first question. */
export function wordsOf(asked: Asked): { title: string; line?: string } {
  const {
    request: { title, prompt },
    call,
  } = asked;
  const appTool = call ? describeAppTool(call.name) : undefined;
  const hasRaw = (text?: string) => !!text && !!call && text.includes(call.name);
  if (appTool) {
    // A tool's raw name is no title. Under one it stays: what a yes covers is never left out.
    const hasArgs = formatToolArgs(inputOf(asked)).length > 0;
    // The arguments have a list of their own, so of the hub's words only the names an app gave are
    // left: they end in an empty line, which no argument can hold (agent/lib/apps.ts).
    const under = (text = "") =>
      (hasArgs ? text.slice(0, Math.max(0, text.indexOf("\n\n"))) : text) || undefined;
    if (title && !hasRaw(title)) return { title, line: under(prompt) };
    if (prompt) {
      const nl = prompt.indexOf("\n");
      const head = (nl === -1 ? prompt : prompt.slice(0, nl)).trim();
      const rest = nl === -1 ? "" : prompt.slice(nl + 1).trim();
      if (head && !hasRaw(head)) {
        if (nl !== -1) return { title: head, line: under(rest) };
        const [, asks, after] = /^(.*?\?)\s+([\s\S]+)$/.exec(head) ?? [];
        return asks ? { title: asks, line: under(after) } : { title: head };
      }
    }
    return { title: appTool.ask, line: under(prompt) };
  }
  if (title) return { title, line: prompt };
  const [, asks, rest] =
    /^(.*?\?)\s+([\s\S]+)$/.exec(prompt) ?? /^(.*)\n([\s\S]+)$/.exec(prompt) ?? [];
  return asks ? { title: asks, line: rest } : { title: prompt };
}

/** What the profile says now beside what a yes makes it. Without the hub's answer, only the new. */
function ProfileRows({ input }: { input: unknown }) {
  const [now] = useLoad(() => hub<{ profile: Record<string, string> }>("GET", "profile"));
  const changes = profileChanges(input, now.state === "ready" ? now.data.profile : undefined);
  return (
    <dl className="result-rows">
      {changes?.map((change) => (
        <div key={change.label}>
          <dt>{change.label}</dt>
          <dd>
            <ChangeWords {...change} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function PromptCard(props: {
  prompt: Asked;
  onBox?: OnBox;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
}) {
  const { request, call } = props.prompt;
  const macPrompt = call?.name === MAC_PROMPT_TOOL ? macPromptIn(call.input) : undefined;
  if (macPrompt) {
    return (
      <MacPromptCard
        prompt={macPrompt}
        onBox={props.onBox}
        state={props.state}
        onAnswer={props.onAnswer}
      />
    );
  }
  const { title, line } = wordsOf(props.prompt);
  const answering = { state: props.state, onAnswer: props.onAnswer };
  const options = withTickets(request.options ?? [], call);
  const freeform = request.allowFreeform ?? !options.length;
  if (request.kind === "question")
    return (
      <Choice
        title={title}
        line={line}
        options={options}
        initial={request.initialOptionId}
        freeform={freeform}
        onBox={props.onBox}
        {...answering}
      />
    );
  const name = call?.name ?? "";
  const input = inputOf(props.prompt);
  const profile = name === "change_profile" && profileChanges(input);
  return (
    <CardOf
      doing={{
        ...{ id: call?.callId ?? "", name, input, is: "asks" },
        asked: {
          ...{ title, line: profile ? undefined : line, freeform, ...answering },
          options: options.map((option) => ({ ...option, label: actLabel(option, name) })),
        },
      }}
    >
      {profile ? <ProfileRows input={input} /> : undefined}
    </CardOf>
  );
}

/** An item of the Inbox as the chat has it, so both say the same. */
export const askedBy = (item: OpenItem): Asked => ({
  request: {
    kind: item.kind,
    title: item.title || undefined,
    prompt: item.prompt,
    options: item.options,
    allowFreeform: item.freeform,
  },
  call: item.tool
    ? // What their own app asks live is drawn from all of it: a plan, a form (`PromptCard`).
      {
        callId: item.id,
        name: item.tool,
        ...(item.macPrompt && { input: item.macPrompt as unknown as AskedInput }),
      }
    : undefined,
});

/** What a question of a job covers, and the words on its buttons. The first does it. */
export type YesOrNo = Covers & { options: readonly Option[] };

/** A question that takes one of a few words, as a job asks it. Whatever takes more is drawn whole. */
export function yesOrNo(item: OpenItem): YesOrNo | undefined {
  const { options: all } = item;
  if (item.ask || item.macPrompt || item.freeform || !all.length || all.length > 2) return;
  if (needsItsCard(item)) return;
  if (all.some(({ description, ticket }) => description || ticket)) return;
  const options = all.map((one) => ({ ...one, label: actLabel(one, item.tool ?? undefined) }));
  return { ...covers(item), options };
}

/** What an item of the Inbox asks, wherever that is shown. */
export function ItemQuestion(props: {
  item: OpenItem;
  onBox?: OnBox;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
}) {
  const { item, onAnswer, ...rest } = props;
  if (!item.ask) return <PromptCard prompt={askedBy(item)} onAnswer={onAnswer} {...rest} />;
  const { questions } = item.ask;
  return (
    <Questions
      asks={questions}
      onAnswer={(said) => onAnswer({ text: inWords(questions, said) })}
      {...rest}
    />
  );
}

// ---- What a yes covers

/** All that a yes to an item covers, for every place that asks for one. */
export type Covers = {
  title: string;
  /** To whom, about what, when, for how much: never cut, wherever they are shown. */
  lines: readonly { name: string; value: string }[];
  /** The words that may be long: the letter itself, a command, the work of a job. */
  rest?: string;
};

/** Whether only its own card says what a yes to it does, which no list of its arguments has. */
export const needsItsCard = (item: OpenItem) =>
  !!item.tool && saysMore(item.tool, inputOf(askedBy(item)));

/** The arguments that are somebody's words. Any other stays a line, however long it is. */
const WORDS = new Set([
  ...["body", "message_body", "additional_text", "text", "markdown_text", "message", "comment"],
  ...["description", "content", "task", "work", "instructions", "before"],
]);
const ITSELF = new Set(["body", "message_body", "additional_text", "text", "message"]);
/** What an app calls the thing with an id: "Google Calendar named ev1 “Lunch”." */
const CALLED = /^([^“]+? named) (\S+ “.*”)\.$/;
const isLong = (words: string) => words.length > 120 || words.split("\n").length > 3;

/**
 * What a yes to this covers. Nothing that the hub asks is left out: what is no line with a name is in `rest`.
 * With neither of them the title says all of it.
 */
export function covers(asked: OpenItem): Covers {
  const item = { ...asked, title: plainly(asked.title), prompt: plainly(asked.prompt) };
  const { kind, prompt, tool, ask, macPrompt } = item;
  const { title, line } = wordsOf(askedBy(item));
  // These take more than a yes, and have a card of their own with all of it.
  if (ask || macPrompt) return { title, lines: [], rest: line || prompt || title };
  if (kind === "question") {
    const lines = item.options.flatMap(({ label, description, ticket }) => {
      const { picture: _, ...facts } = ticket ?? {};
      const value = description || Object.values(facts).join(", ");
      return value ? [{ name: label, value }] : [];
    });
    return { title, lines, rest: line };
  }
  const isApp = !!tool && !!parseAppTool(tool);
  let words = prompt.startsWith(title) ? prompt.slice(title.length) : prompt;
  // Under a title of its own the hub's question only says it once more: "Send an email with Gmail?"
  if (item.title && isApp) words = words.replace(/^[^\n]+\?(?=\n|$)/, "");
  words = words.replace(/^ *\n?/, "");
  // A command is no list of arguments, whatever it looks like, and the hub has a profile's in one line.
  if (tool === "bash" || tool === "change_profile")
    return { title, lines: [], rest: words || undefined };

  const parts: { key: string; name: string; value: string }[] = [];
  for (const one of words.split("\n")) {
    const arg = ARG.exec(one);
    const [, name = "", value = one] = arg ?? CALLED.exec(one) ?? [];
    const last = parts.at(-1);
    // The hub indents a line that goes on; words without a name go on until there is one.
    if (last?.name && one.startsWith("  ")) last.value += `\n${one.slice(2)}`;
    else if (last && !last.name && !name) last.value += `\n${one}`;
    else if (one) {
      const key = name.toLowerCase().replaceAll(" ", "_");
      parts.push({ key, name: isApp && arg ? formatArgKey(key) : name, value });
    }
  }
  const mayScroll = ({ key, value }: (typeof parts)[number]) =>
    !key || (WORDS.has(key) && (value.length > 80 || value.includes("\n")));
  // As on the letter's own card: it is from their own account, and has no markup.
  const saysNothing = ({ key, value }: (typeof parts)[number]) =>
    isApp && ["user_id me", "is_html false"].includes(`${key} ${value}`);
  const rest = parts.filter(mayScroll).map(({ key, name, value }, _, { length }) =>
    // The letter or the message itself needs no name before it.
    !key || (length === 1 && ITSELF.has(key)) ? value : `${name}: ${value}`,
  );
  const lines = parts
    .filter((part) => !mayScroll(part) && !saysNothing(part))
    .map(({ name, value }) => ({ name, value: isApp && NOTHING.has(value) ? "None" : value }));
  // Of a tool that this page does not know, its name is a part of what is asked.
  if (tool && !saysAll(tool)) lines.push({ name: "Action", value: tool });
  return { title, lines, rest: rest.join("\n\n") || undefined };
}

/** What a yes covers, on a card with little room: the lines whole, and under them the words, which scroll. */
export function Covered({ of: { lines, rest } }: { of: Covers }) {
  return (
    <>
      {lines.length > 0 && (
        <dl className="covers-lines selectable">
          {lines.map(({ name, value }, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two can be called the same.
            <div key={at}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {rest &&
        (isLong(rest) ? (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, by the keyboard too.
          <p className="covers-rest goes-on selectable" tabIndex={0}>
            {rest}
          </p>
        ) : (
          <p className="covers-rest selectable">{rest}</p>
        ))}
    </>
  );
}

/**
 * For the box that holds them, which ends somewhere (`.covers`): whether there is room in it for all that is
 * never cut. Where there is not, its button leads to the whole question in place of giving the yes.
 */
export function useFits() {
  const [fits, setFits] = useState(true);
  // For as long as the box is there, which can come later than its card.
  const box = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const read = () => setFits(el.scrollHeight <= el.clientHeight + 1);
    read();
    const watch = new ResizeObserver(read);
    // Its own size stays at its most while what is in it grows.
    for (const one of [el, ...el.children]) watch.observe(one);
    return () => watch.disconnect();
  }, []);
  return [box, fits] as const;
}

/**
 * For a question in a chat, where the end of all that is said stays in sight: one that is higher than the chat
 * is read from its beginning, so that nobody is at its buttons without having seen to whom it goes.
 */
export function fromItsStart(el: HTMLElement | null) {
  const thread = el?.closest(".thread");
  if (!el || !thread) return;
  // Words are faint so close to the chat's upper edge.
  const above = el.getBoundingClientRect().top - thread.getBoundingClientRect().top - 40;
  if (above < 0) thread.scrollBy(0, above);
}

/**
 * `useHeld` for a question in a chat, which also moves with all that comes and goes under the chat: a notice
 * that is over, a job that has ended. The chat is as much higher or lower then. `place` is the question's ref.
 */
export function useHeldInChat(moved: string) {
  const [moves, setMoves] = useState(0);
  const place = useCallback((el: HTMLElement | null) => {
    const thread = el?.closest(".thread");
    if (!thread) return;
    let high = thread.clientHeight;
    const watch = new ResizeObserver(() => {
      if (high === thread.clientHeight) return;
      high = thread.clientHeight;
      // Before the next picture, as that has it in its new place.
      flushSync(() => setMoves((n) => n + 1));
    });
    watch.observe(thread);
    return () => watch.disconnect();
  }, []);
  return [place, useHeld(`${moved} ${moves}`)] as const;
}

/** What waits for the person at the end of a chat. Key it by its question (`useHeld`). */
export function Asking(props: {
  /** Changes with whatever moves it while it is on the message box. */
  moved?: string;
  /** How many wait behind it. */
  more?: number;
  /** It is on the message box, and scrolls there. */
  isOnBox: boolean;
  children: ReactNode;
}) {
  const { moved = "", more = 0, isOnBox } = props;
  const [inChat, held] = useHeldInChat(moved);
  const place = useCallback(
    (el: HTMLElement | null) => {
      fromItsStart(el);
      return inChat(el);
    },
    [inChat],
  );
  return (
    <div className={isOnBox ? "asking rise-in goes-on" : "asking rise-in"} ref={place} {...held}>
      {props.children}
      {more > 0 && <p className="caption asking-more">{more} more</p>}
    </div>
  );
}

/** What a screen reader is told as a question comes. */
export function waitingFor(prompt: Asked): string {
  const { title } = wordsOf(prompt);
  if (prompt.request.kind === "question") return `Waiting for your answer: ${title}`;
  return `Waiting for your yes: ${title.charAt(0).toLowerCase()}${title.slice(1).replace(/\?$/, "")}`;
}
