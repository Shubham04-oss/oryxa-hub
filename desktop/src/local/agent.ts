// One conversation with a local agent, and the questions it waits on.
// It may move between AI apps: each keeps its own side open, so the person can switch at any message.
// Its caller is link.ts, for the hub's own chats.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { waitingOnMac } from "./common.ts";
import type {
  Agent,
  Answer,
  Answers,
  App,
  Choice,
  Driver,
  HubTool,
  MacPrompt,
  MacPromptOutcome,
  MacStatus,
  Opening,
  Pick,
  Picture,
  Question,
  Session,
  TurnEvent,
} from "./driver.ts";

/**
 * What the page is told: what the agent does, and the questions that open and close meanwhile. `by`
 * is the AI app it came from.
 */
export type AgentEvent = { by: App } & (
  | TurnEvent
  | { type: "ask"; id: string; question: Question }
  | { type: "choose"; id: string; choices: Choice[] }
  | { type: "answered"; id: string }
);

export type LocalAgent = ReturnType<typeof localAgent>;

/** Every question answered in words, or none: the page's answer to a choice, checked. */
export function answersIn(answer: unknown, choices: readonly Choice[]): Answers | undefined {
  const given = (typeof answer === "object" && answer) || {};
  const entries = choices.map(({ question }) => [question, (given as Answers)[question]] as const);
  const whole = entries.every(([, said]) => typeof said === "string" && said.trim());
  return whole ? (Object.fromEntries(entries) as Answers) : undefined;
}

/** What was asked, for whoever is not shown the choices themselves. */
export const inWords = (choices: readonly Choice[]) =>
  choices
    .map(({ question, options }) =>
      [
        question,
        ...options.map(({ label, description }) =>
          description ? `- ${label}: ${description}` : `- ${label}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");

/**
 * What a yes allows, as it really is: a character that would hide or reorder part of it is written
 * out, and a gap that would push the rest out of view is counted.
 */
const inFull = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, (c) =>
      c === "\n" || c === "\t" ? c : `\\u{${c.codePointAt(0)?.toString(16)}}`,
    )
    .replace(/\n(?:[^\S\n]*\n){3,}/g, (gap) => `\n⋯ ${gap.split("\n").length - 2} empty lines ⋯\n`);

/** What a call of a hub's tool comes to that never reached the hub. */
export const NOT_RUN: Answer = { output: "This action was not run.", isError: true };

/** A tool for the agent: one of the hub's, or one of this Mac's, which may ask the person here first. */
export type Offered = Omit<HubTool, "run"> & {
  run: (input: unknown, signal: AbortSignal, ask: Opening["ask"]) => Promise<Answer>;
};

/** An app's side of a conversation. The one with the hub's tools only (`Opening.only`) is another. */
type Side = App | `${App} only`;
/** `hub` is the agent in the cloud, where a chat of the hub's may also go on. */
export type Said = { who: "person" | "hub" | Side; text: string; pictures?: readonly Picture[] };

/** How much of what it missed an app is told, from the end: enough to go on, not a whole history. */
const most = 30_000;
/** How much of one that is cut short is its beginning, which may say whose words it is. */
const beginning = 1_000;

/** Of the pictures that it missed, the newest: each takes some of what its model can hold. */
export const MOST_PICTURES = 20;

/** What was said while an app was away, for it to read ahead of the person's next message. */
export function missed(said: readonly Said[]): string {
  if (said.length === 0) return "";
  const lines: string[] = [];
  let room = most;
  for (const { who, text } of [...said].reverse()) {
    const line = `${who === "person" ? "Them" : "The other"}: ${text}`;
    if (line.length <= room) lines.unshift(line);
    else if (room > beginning)
      lines.unshift(`${line.slice(0, beginning)}…${line.slice(beginning - room)}`);
    room -= line.length + 2;
    if (room <= 0) break;
  }
  if (lines.length < said.length) lines.unshift("…");
  // A cut may fall inside a character, such as an emoji.
  const told = lines.join("\n\n").toWellFormed();
  return `(Since you last answered, this conversation went on with another assistant, whose files may be on another computer. What was said:\n\n${told}\n\nNow they are asking you.)\n\n`;
}

/**
 * `agentNow` is the agent as the person has it set up at this moment, and `tools` are those it is given at
 * this moment, where there are any. With `cloud`, its commands and files are the cloud computer's.
 */
export function localAgent(
  drivers: Record<App, Driver>,
  folder: string,
  agentNow: () => Agent,
  show: (event: AgentEvent) => void,
  tools?: () => readonly Offered[],
  cloud = false,
  onPrompt?: Opening["prompt"],
  takesPlans?: Opening["takesPlans"],
  alone?: Opening["alone"],
) {
  /** Each app's side of the conversation, how much of `said` it has seen, and its tools' names. */
  const sides = new Map<Side, { session: Session; seen: number; offered: string }>();
  /** The one that the newest message went to. */
  let asked: Side | undefined;
  const said: Said[] = [];
  const waiting = new Map<string, { who: Side; finish: (answer: unknown) => void }>();
  const prompts = new Map<AbortController, Side>();

  /** Shows a question and waits for its answer, which is the caller's to check. */
  const wait = (by: App, who: Side, question: (id: string) => AgentEvent, signal?: AbortSignal) =>
    new Promise<unknown>((resolve) => {
      if (signal?.aborted) return resolve(false);
      const id = randomUUID();
      const onAbort = () => finish(false);
      const finish = (answer: unknown) => {
        if (!waiting.delete(id)) return;
        signal?.removeEventListener("abort", onAbort);
        show({ by, type: "answered", id });
        resolve(answer);
      };
      waiting.set(id, { who, finish });
      signal?.addEventListener("abort", onAbort, { once: true });
      show(question(id));
    });
  const answer = (id: string, words: unknown) => waiting.get(id)?.finish(words);
  /** A no to all that waits, or to what one side asked. */
  const sayNo = (side?: Side) => {
    for (const [id, { who }] of [...waiting]) if (!side || who === side) answer(id, false);
    for (const [controller, who] of [...prompts]) {
      if (side && who !== side) continue;
      prompts.delete(controller);
      controller.abort("cancelled");
    }
  };

  /** Sanitizes untrusted text fields on a local approval question before Electron renders them. */
  const sanitizeQuestion = (question: Question): Question => ({
    ...question,
    what: inFull(question.what),
    detail: inFull(question.detail),
    ...(question.blockedPath && { blockedPath: inFull(question.blockedPath) }),
    ...(question.reason && { reason: inFull(question.reason) }),
    ...(question.warning && { warning: inFull(question.warning) }),
  });

  const open = (by: App, who: Side): Session => {
    const only = who !== by;
    /**
     * Of any other than the one asked last nothing counts: what it left running may end, and wake it, while
     * that one answers.
     */
    const counts = () => who === asked;
    // One with the hub's tools only has nothing to ask: all that it may do, it may do without a yes.
    const ask: Opening["ask"] = async (question, signal) =>
      counts() &&
      !only &&
      (await wait(
        by,
        who,
        (id) => ({ by, type: "ask", id, question: sanitizeQuestion(question) }),
        signal,
      )) === true;
    /** For a tool of this Mac's: the chat says meanwhile what it waits for, as the drivers have it say. */
    const askForTool: Opening["ask"] = async (question, signal) => {
      const tell = (status: MacStatus) => counts() && show({ by, type: "status", status });
      tell(waitingOnMac(question.tool));
      const yes = await ask(question, signal);
      if (!waiting.size) tell({ kind: "clear" });
      return yes;
    };
    return drivers[by].open({
      folder,
      emit(event) {
        if (event.type === "text") {
          const last = said.at(-1);
          if (last?.who === who) last.text += event.text;
          else said.push({ who, text: event.text });
        }
        if (!counts()) return;
        // A reply that broke off wants no more answers.
        if (event.type === "end" && event.end !== "done") sayNo(who);
        show({ by, ...event });
      },
      ask,
      async choose(choices) {
        if (!counts() || only) return undefined;
        // Theirs to know as well, should the person switch before they answer.
        said.push({ who, text: `${inWords(choices)}\n\n` });
        const answers = answersIn(
          await wait(by, who, (id) => ({ by, type: "choose", id, choices })),
          choices,
        );
        for (const [question, answer] of Object.entries(answers ?? {}))
          said.push({ who: "person", text: `(Asked: ${question}) ${answer}` });
        return answers;
      },
      ...(takesPlans && !only && { takesPlans }),
      ...(onPrompt &&
        !only && {
          async prompt(prompt: MacPrompt, text: string, signal?: AbortSignal) {
            if (signal?.aborted || !counts()) return undefined;
            // Record Q&A and plan prompts in `said` so switching apps preserves context; never record
            // MCP elicitation form values which may hold credentials or secrets.
            if (prompt.kind === "question" || prompt.kind === "plan") {
              said.push({ who, text: `${text}\n\n` });
            }
            const localAbort = new AbortController();
            prompts.set(localAbort, who);
            const combined = signal
              ? AbortSignal.any([signal, localAbort.signal])
              : localAbort.signal;
            let outcome: MacPromptOutcome | undefined;
            try {
              outcome = await onPrompt(prompt, text, combined);
            } finally {
              prompts.delete(localAbort);
            }
            if (outcome?.kind === "question" && outcome.answers) {
              for (const [q, a] of Object.entries(outcome.answers))
                said.push({ who: "person", text: `(Asked: ${q}) ${a}` });
            } else if (outcome?.kind === "plan") {
              if (outcome.status === "approved") {
                said.push({ who: "person", text: "Approved the plan." });
              } else if (outcome.status === "rejected") {
                said.push({
                  who: "person",
                  text: outcome.feedback
                    ? `Requested plan changes: ${outcome.feedback}`
                    : "Requested plan changes.",
                });
              }
            }
            return outcome;
          },
        }),
      ...(tools && {
        tools: () =>
          tools().map((tool) => ({
            ...tool,
            run: async (input, signal) =>
              counts() ? tool.run(input, signal, askForTool) : NOT_RUN,
          })),
      }),
      cloud,
      ...(only && { only }),
      ...(alone && { alone }),
    });
  };

  return {
    answer,

    /** What was said elsewhere in this conversation, told to an app with the next message to it. */
    catchUp: (elsewhere: readonly Said[]) => void said.push(...elsewhere),

    /**
     * `to` is the app the person picked for this message, and `pick` its model. With `only` it goes to an
     * agent beside the app's other one, which has the hub's tools and nothing else.
     */
    send(to: App, text: string, pictures: readonly Picture[] = [], pick?: Pick, only = false) {
      const now = agentNow();
      if (now.paused) return show({ by: to, type: "end", end: "off" });
      try {
        mkdirSync(folder, { recursive: true });
      } catch {
        // No workspace to work in.
        return show({ by: to, type: "end", end: "failed" });
      }
      const who: Side = only ? `${to} only` : to;
      // One answers at a time: two would change the same files.
      asked = who;
      for (const [side, { session }] of sides) {
        if (side === who) continue;
        sayNo(side);
        session.stop();
      }

      const offered = (tools?.() ?? [])
        .map(({ name }) => name)
        .sort()
        .join();
      const known = sides.get(who);
      // Say they connected an app since. Its new side is told all that was said, its own words too,
      // and what the old one left running ends with it.
      const outgrown = known && drivers[to].keepsTools && known.offered !== offered;
      if (outgrown) {
        sayNo(who);
        known.session.close();
      }
      const side = known && !outgrown ? known : { session: open(to, who), seen: 0, offered };
      sides.set(who, side);
      const news = side === known ? said.slice(side.seen).filter((one) => one.who !== who) : said;
      const before = missed(news);
      // ponytail: kept in memory while the chat is open here, for the other app, should they switch.
      const all = [...news.flatMap(({ pictures = [] }) => pictures), ...pictures];
      said.push({ who: "person", text, pictures });
      side.seen = said.length;
      side.session.send(text, now, before, pick, all.slice(-MOST_PICTURES));
    },

    /** Cuts the reply short; every question it was waiting on is a no. */
    stop() {
      sayNo();
      for (const { session } of sides.values()) session.stop();
    },

    /** Starts a new conversation. What the old one made in the workspace stays. */
    reset() {
      sayNo();
      for (const { session } of sides.values()) session.close();
      sides.clear();
      said.length = 0;
    },
  };
}
