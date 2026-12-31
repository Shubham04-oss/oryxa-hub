// How long the turn that runs has worked, and that nothing new came of it for a while.
import type { UseEveAgentSnapshot } from "eve/react";
import { useContext, useEffect, useReducer, useRef, useState } from "react";
import { hubNow } from "./data/auth.ts";
import { OpenAgent } from "./ui.tsx";

type Events = UseEveAgentSnapshot["events"];
/** In the hub's time: what it worked for until `from`, which is unset while it waits for the person. */
export type Timing = { worked: number; from?: number; heard: number };

const SHOWN_MS = 10_000;
const QUIET_MS = 2 * 60_000;
/** A hidden window's timers run once a minute, so a longer gap is a computer that slept. */
const SLEPT_MS = 90_000;

/** How a turn stands by eve's own times, or nothing when these events do not have its beginning. */
export function workIn(events: Events, turnId: string) {
  const first = events.findLastIndex((e) => e.type === "turn.started" && e.data.turnId === turnId);
  if (first < 0) return;
  let worked = 0;
  let from: number | undefined = Date.parse(events[first].meta.at);
  let [last, news, untimed] = [from, 0, false];
  const asked = new Set<string>();
  for (const event of events.slice(first)) {
    // What keeps the line to their Mac open is a blank thought (agent/lib/mac-model.ts).
    if (event.type === "content.delta" && !event.data.delta.trim()) continue;
    const at = Date.parse(event.meta.at);
    news++;
    last = at;
    // eve gives what streams the time of the fact before it.
    untimed = ["content.delta", "call.progress", "call.input"].includes(event.type);
    if (event.type === "turn.paused" && event.data.awaiting.length) {
      asked.clear();
      for (const { interactionId } of event.data.awaiting) asked.add(interactionId);
      if (from !== undefined) worked += Math.max(0, at - from);
      from = undefined;
    } else if (from === undefined) {
      if (event.type === "interaction.settled") asked.delete(event.data.interactionId);
      if (event.type === "model.requested") asked.clear();
      if (!asked.size) from = at;
    }
  }
  return { worked, from, last, news, untimed };
}

/** `workIn` of the turn that runs, and when it was last heard of: by this page, where eve has no time. */
export function useWork(events: Events, turnId: string | undefined): Timing | undefined {
  const heard = useRef({ news: "", at: 0 });
  const now = turnId === undefined ? undefined : workIn(events, turnId);
  if (!now) return;
  const news = `${turnId} ${now.news}`;
  if (heard.current.news !== news) heard.current = { news, at: now.untimed ? hubNow() : now.last };
  return { worked: now.worked, from: now.from, heard: heard.current.at };
}

/** "40 s", "2 min", "1 h 5 min". */
export function lasted(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** The time it has worked, once that is worth saying, and for how long nothing new came; every second. */
export function useTimes({ worked, from, heard }: Timing) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const [woke, setWoke] = useState(0);
  useEffect(() => {
    let before = Date.now();
    const timer = setInterval(() => {
      // Asleep, it heard nothing, so it can't say that there was nothing.
      if (Date.now() - before > SLEPT_MS) setWoke(hubNow());
      before = Date.now();
      tick();
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  if (from === undefined) return {};
  const now = hubNow();
  const ms = worked + Math.max(0, now - from);
  const quiet = now - Math.max(heard, woke);
  return {
    time: ms < SHOWN_MS ? undefined : lasted(ms),
    quiet: quiet < QUIET_MS ? undefined : Math.floor(quiet / 60_000),
  };
}

/** The time alone, at the end of a live row. Never read out: it changes every second. */
export function WorkTime({ work }: { work: Timing }) {
  const { time } = useTimes(work);
  return (
    time && (
      <span className="work-time" aria-hidden="true">
        {time}
      </span>
    )
  );
}

/** The live line of a turn that runs no step. `mayBeQuiet` unless something goes on that eve is silent on. */
export function Working({ work, mayBeQuiet }: { work: Timing; mayBeQuiet: boolean }) {
  const { time, quiet } = useTimes(work);
  const isAway = useContext(OpenAgent).state === "Cannot be reached";
  if (quiet && mayBeQuiet && !isAway)
    return (
      <>
        <span className="shimmer">Working.</span>{" "}
        <span className="work-time" aria-hidden="true">
          Nothing new for {quiet} minutes.
        </span>
        {/* The chat is read out as it changes, so these words stay as they are. */}
        <span className="sr-only">Nothing new for 2 minutes or more.</span>
      </>
    );
  return (
    <>
      <span className="shimmer">Working</span>
      {time && " "}
      {time && (
        <span className="work-time" aria-hidden="true">
          · {time}
        </span>
      )}
    </>
  );
}
