// One conversation with a local agent, the questions it waits on, and the files the person gives it.
// The window (window.ts) is its only caller.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { Agent, Answers, Choice, Driver, Question, Session, TurnEvent } from "./driver.ts";

/** What the page is told: what the agent does, and the questions that open and close meanwhile. */
export type AgentEvent =
  | TurnEvent
  | { type: "ask"; id: string; question: Question }
  | { type: "choose"; id: string; choices: Choice[] }
  | { type: "answered"; id: string };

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

/** `agentNow` is the agent as the person has it set up at this moment. */
export function localAgent(
  driver: Driver,
  folder: string,
  agentNow: () => Agent,
  show: (event: AgentEvent) => void,
) {
  let session: Session | undefined;
  const waiting = new Map<string, (answer: unknown) => void>();

  /** Shows a question and waits for its answer, which is the caller's to check. */
  const wait = (question: (id: string) => AgentEvent) =>
    new Promise<unknown>((resolve) => {
      const id = randomUUID();
      waiting.set(id, (answer) => {
        waiting.delete(id);
        show({ type: "answered", id });
        resolve(answer);
      });
      show(question(id));
    });
  const answer = (id: string, said: unknown) => waiting.get(id)?.(said);
  const sayNo = () => {
    for (const id of waiting.keys()) answer(id, false);
  };

  return {
    answer,

    send(text: string, files: readonly Attached[] = []) {
      let said = text;
      try {
        mkdirSync(folder, { recursive: true });
        const names = files.map((file) => JSON.stringify(save(folder, file)));
        if (names.length) said += `\n\nI put these files in your workspace: ${names.join(", ")}`;
      } catch {
        // No workspace to work in, or no room in it.
        return show({ type: "end", end: "failed" });
      }
      session ??= driver.open({
        folder,
        emit: show,
        ask: async (question) => (await wait((id) => ({ type: "ask", id, question }))) === true,
        choose: async (choices) =>
          answersIn(await wait((id) => ({ type: "choose", id, choices })), choices),
      });
      session.send(said, agentNow());
    },

    /** Cuts the reply short; every question it was waiting on is a no. */
    stop() {
      sayNo();
      session?.stop();
    },

    /** Starts a new conversation. What the old one made in the workspace stays. */
    reset() {
      sayNo();
      session?.close();
      session = undefined;
    },
  };
}
