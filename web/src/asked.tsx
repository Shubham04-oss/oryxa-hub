// What an agent asks the person: its words, the card that it has in the chat, and the same for an item of the
// Inbox, wherever that is shown.
import type { openInteractions } from "eve/events";
import { Choice, inWords, type OnBox, Questions } from "./choice.tsx";
import { hub } from "./data/hub.ts";
import { type OpenItem, withTickets } from "./data/inbox.ts";
import { MAC_PROMPT_TOOL, macPromptIn } from "./data/mac-prompt.ts";
import type { JobAsks } from "./job-card.tsx";
import { MacPromptCard } from "./mac-prompt.tsx";
import { formatToolArgs } from "./results/args.ts";
import { CardOf, inputIn } from "./results/index.tsx";
import { actLabel, ChangeWords, describeAppTool, profileChanges } from "./tool-row.tsx";
import { type Answer, type AnswerState, useLoad } from "./ui.tsx";

type Prompt = ReturnType<typeof openInteractions>[number];
/** What a card asks, which the Inbox has too, without the rest of its turn. */
export type Asked = Pick<Prompt, "request" | "call">;
type AskedInput = Extract<Prompt["call"], { input?: unknown }>["input"];

/** What a tool is asked for with. The Inbox has only the hub's words for it, which say all of it too. */
export const inputOf = ({ request, call }: Asked): unknown =>
  call && !("input" in call) ? inputIn(request.prompt) : call?.input;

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

/** A question that takes one of a few words, as a job asks it. Whatever takes more is drawn whole. */
export function yesOrNo(item: OpenItem): JobAsks | undefined {
  const { options: all } = item;
  if (item.ask || item.macPrompt || item.freeform || !all.length || all.length > 2) return;
  if (all.some(({ description, ticket }) => description || ticket)) return;
  const asked = askedBy(item);
  const options = item.options.map((one) => ({
    ...one,
    label: actLabel(one, item.tool ?? undefined),
  }));
  return { ...wordsOf(asked), options };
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

/** What a screen reader is told as a question comes. */
export function waitingFor(prompt: Asked): string {
  const { title } = wordsOf(prompt);
  if (prompt.request.kind === "question") return `Waiting for your answer: ${title}`;
  return `Waiting for your yes: ${title.charAt(0).toLowerCase()}${title.slice(1).replace(/\?$/, "")}`;
}
