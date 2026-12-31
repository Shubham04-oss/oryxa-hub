// One conversation with a local agent, the questions it waits on, and the files the person gives it.
// It may move between AI apps: each keeps its own side open, so the person can switch at any message.
// Its caller is link.ts, for the hub's own chats.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type {
  Agent,
  Answers,
  App,
  Choice,
  Driver,
  HubTool,
  MacPrompt,
  MacPromptOutcome,
  Opening,
  Question,
  Session,
  TurnEvent,
} from "./driver.ts";

/**
 * What the page is told: what the agent does, and the questions that open and close meanwhile. `by`
 * is the AI app it came from, which may still be finishing after the person switched to another.
 */
export type AgentEvent = { by: App } & (
  | TurnEvent
  | { type: "ask"; id: string; question: Question }
  | { type: "choose"; id: string; choices: Choice[] }
  | { type: "answered"; id: string }
);

/** A file the person attached. */
export type Attached = { name: string; data: Uint8Array };

export type LocalAgent = ReturnType<typeof localAgent>;

/** Puts a file in the workspace under its own name, or the next free one: never over another. */
function save(folder: string, { name, data }: Attached): string {
  // A name only, and never a hidden file, which could be some program's settings.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
  const clean = basename(name.replace(/[\u0000-\u001f\\:]/g, "")).replace(/^\.+/, "") || "file";
  const end = extname(clean);
  for (let n = 1; ; n++) {
    const free = n === 1 ? clean : `${clean.slice(0, clean.length - end.length)} ${n}${end}`;
    try {
      writeFileSync(join(folder, free), data, { flag: "wx" });
      return free;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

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
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) =>
      c === "\n" || c === "\t" ? c : `\\u{${c.codePointAt(0)?.toString(16)}}`,
    )
    .replace(/\n(?:[^\S\n]*\n){3,}/g, (gap) => `\n⋯ ${gap.split("\n").length - 2} empty lines ⋯\n`);

/** `hub` is the agent in the cloud, where a chat of the hub's may also go on. */
export type Said = { who: "person" | "hub" | App; text: string };

/** How much of what it missed an app is told, from the end: enough to go on, not a whole history. */
const most = 30_000;
/** How much of one that is cut short is its beginning, which may say whose words it is. */
const beginning = 1_000;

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
 * `agentNow` is the agent as the person has it set up at this moment, and `tools` are the hub's at
 * this moment, where it has any. With `cloud`, its commands and files are the cloud computer's.
 */
export function localAgent(
  drivers: Record<App, Driver>,
  folder: string,
  agentNow: () => Agent,
  show: (event: AgentEvent) => void,
  tools?: () => readonly HubTool[],
  cloud = false,
  onPrompt?: Opening["prompt"],
  takesPlans?: Opening["takesPlans"],
) {
  /** Each app's side of the conversation, how much of `said` it has seen, and its tools' names. */
  const sides = new Map<App, { session: Session; seen: number; offered: string }>();
  const said: Said[] = [];
  const waiting = new Map<string, (answer: unknown) => void>();
  const prompts = new Set<AbortController>();

  /** Shows a question and waits for its answer, which is the caller's to check. */
  const wait = (by: App, question: (id: string) => AgentEvent, signal?: AbortSignal) =>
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
      waiting.set(id, finish);
      signal?.addEventListener("abort", onAbort, { once: true });
      show(question(id));
    });
  const answer = (id: string, words: unknown) => waiting.get(id)?.(words);
  const sayNo = () => {
    for (const id of [...waiting.keys()]) answer(id, false);
    for (const controller of [...prompts]) {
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

  const open = (by: App): Session =>
    drivers[by].open({
      folder,
      emit(event) {
        if (event.type === "text") {
          const last = said.at(-1);
          if (last?.who === by) last.text += event.text;
          else said.push({ who: by, text: event.text });
        }
        // A reply that broke off wants no more answers.
        if (event.type === "end" && event.end !== "done") sayNo();
        show({ by, ...event });
      },
      ask: async (question, signal) =>
        (await wait(
          by,
          (id) => ({ by, type: "ask", id, question: sanitizeQuestion(question) }),
          signal,
        )) === true,
      async choose(choices) {
        // Theirs to know as well, should the person switch before they answer.
        said.push({ who: by, text: `${inWords(choices)}\n\n` });
        const answers = answersIn(
          await wait(by, (id) => ({ by, type: "choose", id, choices })),
          choices,
        );
        for (const [question, answer] of Object.entries(answers ?? {}))
          said.push({ who: "person", text: `(Asked: ${question}) ${answer}` });
        return answers;
      },
      ...(takesPlans && { takesPlans }),
      ...(onPrompt && {
        async prompt(prompt: MacPrompt, text: string, signal?: AbortSignal) {
          if (signal?.aborted) return undefined;
          // Record Q&A and plan prompts in `said` so switching apps preserves context; never record
          // MCP elicitation form values which may hold credentials or secrets.
          if (prompt.kind === "question" || prompt.kind === "plan") {
            said.push({ who: by, text: `${text}\n\n` });
          }
          const localAbort = new AbortController();
          prompts.add(localAbort);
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
            const secretQuestions = new Set(
              prompt.kind === "question"
                ? prompt.questions.filter((q) => q.secret).map((q) => q.question)
                : [],
            );
            // A plain-text chat reply copies the full text to every question; drop all if any is secret.
            if (!(secretQuestions.size > 0 && outcome.status === "replied_in_chat")) {
              for (const [q, a] of Object.entries(outcome.answers)) {
                if (!secretQuestions.has(q))
                  said.push({ who: "person", text: `(Asked: ${q}) ${a}` });
              }
            }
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
      ...(tools && { tools }),
      cloud,
    });

  return {
    answer,

    /** What was said elsewhere in this conversation, told to an app with the next message to it. */
    catchUp: (elsewhere: readonly Said[]) => void said.push(...elsewhere),

    /** `to` is the app the person picked for this message. */
    send(to: App, text: string, files: readonly Attached[] = []) {
      const now = agentNow();
      if (now.paused) return show({ by: to, type: "end", end: "off" });
      let message = text;
      try {
        mkdirSync(folder, { recursive: true });
        const names = files.map((file) => JSON.stringify(save(folder, file)));
        if (names.length) message += `\n\nI put these files in your workspace: ${names.join(", ")}`;
      } catch {
        // No workspace to work in, or no room in it.
        return show({ by: to, type: "end", end: "failed" });
      }
      // One answers at a time: two would change the same files.
      const others = [...sides].filter(([app]) => app !== to);
      if (others.length) sayNo();
      for (const [, { session }] of others) session.stop();

      const offered = (tools?.() ?? [])
        .map(({ name }) => name)
        .sort()
        .join();
      const known = sides.get(to);
      // Say they connected an app since. Its new side is told all that was said, its own words too,
      // and what the old one left running ends with it.
      const outgrown = known && drivers[to].keepsTools && known.offered !== offered;
      if (outgrown) {
        sayNo();
        known.session.close();
      }
      const side = known && !outgrown ? known : { session: open(to), seen: 0, offered };
      sides.set(to, side);
      const news = side === known ? said.slice(side.seen).filter(({ who }) => who !== to) : said;
      const before = missed(news);
      said.push({ who: "person", text: message });
      side.seen = said.length;
      side.session.send(message, now, before);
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

/**
 * The same agent, whose messages go once `ready`: the hub has said whose agent it is, and whether it
 * is on. Stopping or starting over cancels any message still waiting, so it never writes files or
 * starts a driver once the hub answers.
 */
export function sendingAfter(
  ready: () => Promise<void>,
  agent: LocalAgent,
  show: (event: AgentEvent) => void = () => {},
): LocalAgent {
  let generation = 0;
  const queued = new Set<{ by: App }>();
  const cancel = (emitStop: boolean) => {
    generation++;
    const apps = emitStop ? new Set([...queued].map(({ by }) => by)) : undefined;
    queued.clear();
    if (apps) {
      for (const by of apps) show({ by, type: "end", end: "stopped" });
    }
  };
  return {
    ...agent,
    send(to, text, files) {
      const mine = generation;
      const entry = { by: to };
      queued.add(entry);
      return ready().then(() => {
        queued.delete(entry);
        if (mine !== generation) return;
        agent.send(to, text, files);
      });
    },
    stop() {
      cancel(true);
      agent.stop();
    },
    reset() {
      cancel(false);
      agent.reset();
    },
  };
}
