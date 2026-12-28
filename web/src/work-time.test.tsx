// @vitest-environment happy-dom
// How long a turn has worked and when it was last heard of, from eve's own events, and how that is said.
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { hubFetch, hubNow } from "./data/auth.ts";
import { draw } from "./test-kit.tsx";
import { type AgentState, OpenAgent } from "./ui.tsx";
import { lasted, Working, WorkTime, workIn } from "./work-time.tsx";

type Events = Parameters<typeof workIn>[0];
const START = Date.parse("2026-12-28T10:00:00.000Z");
const S = 1000;
const MIN = 60 * S;

/** One event, so many ms after the turn began. */
const event = (after: number, type: string, data: object = {}) =>
  ({
    type,
    data,
    meta: { at: new Date(START + after).toISOString() },
  }) as unknown as Events[number];
const began = event(0, "turn.started", { turnId: "t1" });
const paused = (after: number, ...ids: string[]) =>
  event(after, "turn.paused", {
    turnId: "t1",
    awaiting: ids.map((interactionId) => ({ interactionId })),
  });
const answered = (after: number, interactionId: string) =>
  event(after, "interaction.settled", { interactionId, outcome: "accepted" });
const written = (after: number, delta: string) =>
  event(after, "content.delta", { partId: "p", delta });
const read = (...events: Events[number][]) => workIn(events, "t1");

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  onTestFinished(() => void vi.useRealTimers());
});

it("says a time in seconds, then minutes, then hours and minutes", () => {
  const said = [10 * S, 59_999, MIN, 2 * MIN + 59 * S, 60 * MIN, 65 * MIN].map(lasted);
  expect(said).toEqual(["10 s", "59 s", "1 min", "2 min", "1 h", "1 h 5 min"]);
});

it("counts from the turn's own beginning, and not while it waits for an answer", () => {
  const before = event(-9 * MIN, "turn.started", { turnId: "t0" });
  expect(read(before)).toBeUndefined();
  expect(read(before, began)).toMatchObject({ worked: 0, from: START });
  // Said twice, and one of the two answered: it still waits.
  const asks = [began, paused(5 * S, "i1", "i2"), paused(9 * S, "i1", "i2"), answered(MIN, "i1")];
  expect(read(...asks)).toMatchObject({ worked: 5 * S, from: undefined });
  const goesOn = [...asks, answered(2 * MIN, "i2")];
  expect(read(...goesOn)).toMatchObject({ worked: 5 * S, from: START + 2 * MIN });
  expect(read(...goesOn, paused(3 * MIN, "i3"), event(4 * MIN, "model.requested"))).toMatchObject({
    worked: MIN + 5 * S,
    from: START + 4 * MIN,
  });
});

it("a blank thought, which only keeps the Mac's line open, is nothing new", () => {
  const quiet = read(began, event(3 * S, "model.started"));
  expect(quiet).toMatchObject({ last: START + 3 * S, news: 2 });
  expect(read(began, event(3 * S, "model.started"), written(3 * S, " "))).toEqual(quiet);
  // One with words is, though eve gives it no time of its own.
  expect(read(began, written(0, "So"), written(0, " "))).toMatchObject({ news: 2, untimed: true });
});

const work = { worked: 0, from: START, heard: START };
const say = async (
  more: Partial<Parameters<typeof Working>[0]> = {},
  state: AgentState = "Working",
) => {
  const at = await draw(
    <OpenAgent value={{ character: 0, state }}>
      <Working work={work} mayBeQuiet {...more} />
    </OpenAgent>,
  );
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  const seen = () => {
    const copy = at.cloneNode(true) as HTMLElement;
    for (const el of copy.querySelectorAll(".sr-only")) el.remove();
    return copy.textContent;
  };
  /** What a screen reader hears. */
  const heard = () => {
    const copy = at.cloneNode(true) as HTMLElement;
    for (const el of copy.querySelectorAll("[aria-hidden]")) el.remove();
    return copy.textContent?.trim();
  };
  return { wait, seen, heard };
};

it("says how long after ten seconds, to the eye alone", async () => {
  const { wait, seen, heard } = await say({ mayBeQuiet: false });
  await wait(9 * S);
  expect(seen()).toBe("Working");
  await wait(S);
  expect(seen()).toBe("Working · 10 s");
  await wait(30 * S);
  expect(seen()).toBe("Working · 40 s");
  await wait(5 * MIN);
  expect(seen()).toBe("Working · 5 min");
  expect(heard()).toBe("Working");
});

it("says that nothing is new after two minutes, by the minute, and once to a screen reader", async () => {
  const { wait, seen, heard } = await say();
  await wait(2 * MIN - S);
  expect(seen()).toBe("Working · 1 min");
  await wait(S);
  expect(seen()).toBe("Working. Nothing new for 2 minutes.");
  const once = heard();
  expect(once).toBe("Working. Nothing new for 2 minutes or more.");
  await wait(MIN);
  expect(seen()).toBe("Working. Nothing new for 3 minutes.");
  expect(heard()).toBe(once);
});

it("does not say so when the hub can't be reached, nor of the time this computer slept", async () => {
  const away = await say({}, "Cannot be reached");
  await away.wait(3 * MIN);
  expect(away.seen()).toBe("Working · 3 min");
  vi.setSystemTime(START);
  const { wait, seen } = await say();
  vi.setSystemTime(START + 47 * MIN);
  await wait(S);
  expect(seen()).toBe("Working · 47 min");
  await wait(2 * MIN);
  expect(seen()).toBe("Working. Nothing new for 2 minutes.");
});

it("shows no time while it still waits, or of an event ahead of the clock", async () => {
  expect((await say({ work: { ...work, from: undefined, worked: MIN } })).seen()).toBe("Working");
  const ahead = START + 30 * S;
  expect((await say({ work: { worked: 0, from: ahead, heard: ahead } })).seen()).toBe("Working");
});

it("goes by the hub's clock, however wrong this computer's is", async () => {
  const answers = (date?: string) =>
    vi.stubGlobal("fetch", async () => Response.json({}, { headers: date ? { date } : {} }));
  onTestFinished(() => void vi.unstubAllGlobals());
  answers(new Date(START - 180 * MIN).toUTCString());
  await hubFetch("GET", "/x");
  expect(hubNow()).toBe(START - 180 * MIN);
  // An answer without one changes nothing.
  answers();
  await hubFetch("GET", "/x");
  expect(hubNow()).toBe(START - 180 * MIN);
  answers(new Date(START).toUTCString());
  await hubFetch("GET", "/x");
  expect(hubNow()).toBe(START);
});

it("its timer goes with it", async () => {
  await draw(<WorkTime work={work} />);
  expect(vi.getTimerCount()).toBe(1);
});
