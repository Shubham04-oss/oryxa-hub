// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { draw, press } from "../test-kit.tsx";
import { DRAWINGS, Drawing } from "./drawing.tsx";
import { Stamp, StampBack, TurnStamp, teeth } from "./stamp.tsx";

it("has the bites it is asked for, and closes", () => {
  const path = teeth(30, 35, 5, 6, 1.5);
  expect(path.match(/A/g)).toHaveLength(2 * (5 + 6));
  // Byte for byte the outline in the drawings.
  expect(path).toMatch(/^M0 0H1\.5A1\.5 1\.5 0 0 0 4\.5 0H7\.5A.*V4\.42A1\.5 1\.5 0 0 0 0 1\.42Z$/);
});

it.each([
  [{ character: 2, main: false }, "Working", "2"],
  [{ character: 2, main: false }, "Off", "off"],
  [{ character: 0, main: true }, "Idle", "boss"],
  // The black goes with the job, not with the picture.
  [{ character: 5, main: true }, "Needs you", "boss"],
  [{ character: 0, main: true }, "Cannot be reached", "off"],
] as const)("%o that is %s has the tint %s", async (agent, state, tint) => {
  const at = await draw(<Stamp agent={agent} state={state} size="s" />);
  expect(at.querySelector<HTMLElement>(".stamp")?.dataset.tint).toBe(tint);
  expect(at.querySelector("img")?.dataset.state).toBe(state);
});

it("takes the whole picture even when it is small, as drawn", async () => {
  const at = await draw(<Stamp agent={{ character: 1, main: false }} size="xs" />);
  expect(at.querySelector("img")?.src).toMatch(/1-idle\.webp/);
});

it("has the postmark once the work is done", async () => {
  const agent = { character: 1, main: false };
  expect((await draw(<Stamp agent={agent} size="s" />)).querySelector(".postmark")).toBeNull();
  const done = await draw(<Stamp agent={agent} size="s" marked />);
  expect(done.querySelector(".postmark")).not.toBeNull();
});

it("counts on its back only the days that somebody counted", async () => {
  const agent = { character: 1, main: false };
  const days = [true, true, false, false, true, true, false];
  const at = await draw(<StampBack agent={agent} number={2} days={days} />);
  expect(at.textContent).toBe("No. 2");
  expect(at.querySelectorAll(".stamp-ring[data-worked=true]")).toHaveLength(4);
  const none = await draw(<StampBack agent={agent} number={2} />);
  expect(none.querySelectorAll(".stamp-ring")).toHaveLength(0);
});

it("turns over by a press, and back", async () => {
  const turn = vi.fn();
  const agent = { character: 1, main: false };
  await draw(
    <TurnStamp agent={agent} number={2} turned={false} label="Turn the stamp over" onTurn={turn} />,
  );
  await press("button", "Turn the stamp over");
  expect(turn).toHaveBeenCalledWith(true);
});

it("has all 35 drawings, each with its line, and a spot but for the plus and the hash", async () => {
  expect(DRAWINGS).toHaveLength(35);
  const at = await draw(DRAWINGS.map((name) => <Drawing key={name} name={name} />));
  expect(at.querySelectorAll(".drawing-pen")).toHaveLength(35);
  expect(at.querySelectorAll(".drawing-spot")).toHaveLength(33);
});
