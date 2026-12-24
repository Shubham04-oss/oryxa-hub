// The agent as its person set it up on the hub, so the one on this Mac is the same agent.
import { setTimeout } from "node:timers/promises";
import { agentText, type MainAgent, type Profile, profileText } from "../../../agent/lib/about.ts";
import type { Agent } from "./driver.ts";

/** Before the hub has answered, or for someone not signed in to it: no name, and it asks. */
export const unknown: Agent = { about: "", permission: "ask", paused: false };

type Row = MainAgent & { kind: string; permission: string; state: string };

/** `get` reads one of the hub's data routes, as the signed-in person. */
export async function agentOnHub(get: (route: string) => Promise<unknown>): Promise<Agent> {
  const [{ agents }, { profile }] = (await Promise.all([get("agents"), get("profile")])) as [
    { agents: Row[] },
    { profile: Profile },
  ];
  const main = agents.find(({ kind }) => kind === "main");
  if (!main) return unknown;
  return {
    about: [agentText(main), profileText(profile)].filter(Boolean).join("\n\n"),
    // Anything but the hub's own word for it means asking.
    permission: main.permission === "do_anything" ? "do_anything" : "ask",
    paused: main.state === "paused",
  };
}

/**
 * The agent of whoever is signed in, as of the last `refresh`. A hub that refuses, can't be reached
 * or takes longer than `patience` leaves it `unknown`: what it said before may be about someone who
 * has signed out since. ponytail: so an outage also forgets that the agent is off.
 */
export function signedInAgent(get: (route: string) => Promise<unknown>, patience = 15_000) {
  let agent = unknown;
  let latest = 0;
  let pending: { promise: Promise<void>; done: () => void } | undefined;
  let cancel: AbortController | undefined;
  return {
    now: () => agent,
    /** Once the latest look at the hub begun by now is over. */
    settled: () => pending?.promise ?? Promise.resolve(),
    refresh() {
      const seq = ++latest;
      // Supersede any earlier look's timer so a fast newer refresh never waits behind a stalled one.
      cancel?.abort();
      const controller = new AbortController();
      cancel = controller;
      if (!pending) {
        let done = () => {};
        const promise = new Promise<void>((resolve) => {
          done = resolve;
        });
        pending = { promise, done };
      }
      const waiting = pending.promise;
      const late = setTimeout(patience, unknown, { ref: false, signal: controller.signal }).catch(
        () => unknown,
      );
      const read = agentOnHub(get).catch(() => unknown);
      void Promise.race([read, late])
        .finally(() => controller.abort())
        .then((next) => {
          if (seq !== latest) return;
          agent = next;
          const finished = pending;
          pending = undefined;
          finished?.done();
        });
      return waiting;
    },
  };
}
