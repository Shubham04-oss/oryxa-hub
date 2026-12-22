// One conversation with a local agent, and the questions it waits on. The window (window.ts) is its
// only caller.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import type { Driver, Question, Session, Status, TurnEvent } from "./driver.ts";

/** What the page is told: what the agent does, and the questions that open and close meanwhile. */
export type AgentEvent =
  TurnEvent | { type: "ask"; id: string; question: Question } | { type: "answered"; id: string };

export type LocalAgent = ReturnType<typeof localAgent>;

export function localAgent(driver: Driver, folder: string, show: (event: AgentEvent) => void) {
  let session: Session | undefined;
  const waiting = new Map<string, (yes: boolean) => void>();

  const answer = (id: string, yes: boolean) => waiting.get(id)?.(yes);
  const sayNo = () => {
    for (const id of waiting.keys()) answer(id, false);
  };
  const ask = (question: Question) =>
    new Promise<boolean>((resolve) => {
      const id = randomUUID();
      waiting.set(id, (yes) => {
        waiting.delete(id);
        show({ type: "answered", id });
        resolve(yes);
      });
      show({ type: "ask", id, question });
    });

  return {
    status: (): Promise<Status> => driver.check(),
    signIn: () => driver.signIn(),
    answer,

    send(text: string) {
      try {
        mkdirSync(folder, { recursive: true });
      } catch {
        // No workspace to work in.
        return show({ type: "end", end: "failed" });
      }
      session ??= driver.open({ folder, emit: show, ask });
      session.send(text);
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
