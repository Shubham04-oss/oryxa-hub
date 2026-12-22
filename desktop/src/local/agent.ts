// One conversation with a local agent: one turn at a time, and the questions it waits on. The
// window (window.ts) is its only caller.
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { Driver, End, Question, Result, Status, TurnEvent } from "./driver.ts";

/** What the page is told: a turn's events, and the questions that open and close during it. */
export type AgentEvent =
  | TurnEvent
  | { type: "ask"; id: string; question: Question }
  | { type: "answered"; id: string }
  | { type: "end"; end: End; until?: string };

export type LocalAgent = ReturnType<typeof localAgent>;

export function localAgent(driver: Driver, folder: string, show: (event: AgentEvent) => void) {
  let conversation: string | undefined;
  let running: AbortController | undefined;
  const waiting = new Map<string, (yes: boolean) => void>();

  /** Stops the turn; every question it was waiting on is a no. */
  function stop() {
    running?.abort();
    for (const id of waiting.keys()) answer(id, false);
  }

  function answer(id: string, yes: boolean) {
    waiting.get(id)?.(yes);
  }

  return {
    status: (): Promise<Status> => driver.check(),
    signIn: () => driver.signIn(),
    answer,
    stop,

    /** Runs one turn. Ignored while another runs: the page waits for its end. */
    async send(text: string): Promise<void> {
      if (running) return;
      const mine = new AbortController();
      running = mine;
      // A turn left behind by `reset` has nobody to show its last words to.
      const emit = (event: AgentEvent) => {
        if (running === mine) show(event);
      };
      const ask = (question: Question) =>
        new Promise<boolean>((resolve) => {
          if (mine.signal.aborted) return resolve(false);
          const id = randomUUID();
          waiting.set(id, (yes) => {
            waiting.delete(id);
            emit({ type: "answered", id });
            resolve(yes);
          });
          emit({ type: "ask", id, question });
        });
      let result: Result = { end: "failed" };
      try {
        await mkdir(folder, { recursive: true });
        result = await driver.run({
          text,
          folder,
          ...(conversation && { conversation }),
          signal: mine.signal,
          emit,
          ask,
        });
      } catch {
        // No workspace folder, or a driver that threw: the turn failed.
      }
      if (running !== mine) return;
      conversation = result.conversation ?? conversation;
      // Free before the end is shown, so a message sent on seeing it is taken.
      running = undefined;
      show({ type: "end", end: result.end, ...(result.until && { until: result.until }) });
    },

    /** Starts a new conversation. What the old one made in the workspace stays. */
    reset() {
      stop();
      running = undefined;
      conversation = undefined;
    },
  };
}
