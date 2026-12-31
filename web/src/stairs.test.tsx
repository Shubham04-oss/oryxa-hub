// @vitest-environment happy-dom
// The staircase: as drawn at its own size, and whole at every other.
import { expect, it } from "vitest";
import { roomOf } from "./room.ts";
import { Says, Stairs, stairsOf } from "./stairs.tsx";
import { render } from "./test-kit.tsx";

it("is the drawing's, line for line, in a window of 920 by 680", () => {
  const room = roomOf(920, 680);
  // SignIn and SignUp: "stairs" in the drawings.
  expect(stairsOf(room, 0).outline).toBe(
    "M416.0 14.0 Q416 0 430.0 0.0 L886.0 0.0 Q904 0 904.0 18.0 L904.0 646.0 Q904 664 886.0 664.0 L18.0 664.0 Q0 664 0.0 646.0 L0.0 590.0 Q0 578 12.0 578.0 L127.0 578.0 Q139 578 139.0 566.0 L139.0 483.0 Q139 471 151.0 471.0 L265.0 471.0 Q277 471 277.0 459.0 L277.0 364.0 Q277 352 289.0 352.0 L404.0 352.0 Q416 352 416.0 340.0 Z",
  );
  const { on, left, right } = stairsOf(room, 6);
  expect([left, right]).toEqual([476, 56]);
  // The key on the second stair of SignUp, and Atlas on that of SignWrong.
  expect(on(1, 40, -3)).toEqual({ x: 92, y: 507, size: 40 });
  expect(on(1, 78, 7)).toEqual({ x: 73, y: 479, size: 78 });
  // The first of the three on SignIn.
  expect(stairsOf(room, 0).on(0, 92, 9)).toEqual({ x: 31.5, y: 503, size: 92 });
});

it("leaves the words their room, and stands in the window with all that is on it", () => {
  for (const w of [380, 520, 639, 640, 760, 899, 900, 1000, 1280, 1720, 2560])
    for (const h of [480, 680, 1100, 1440])
      for (const count of [0, 4, 5, 6]) {
        const room = roomOf(w, h);
        const { left, right, on, outline } = stairsOf(room, count);
        expect(w - left - right, `${w}x${h}`).toBeGreaterThanOrEqual(316);
        expect(outline).not.toContain("NaN");
        if (room.size === "tiny") continue;
        const places = count
          ? [...Array(count).keys()].map((i) => on(i, 78, 7))
          : [on(0, 92, 9), on(1, 100, 10), on(2, 132, 8)];
        for (const { x, y, size } of places) {
          expect(x, `${w}x${h}`).toBeGreaterThan(0);
          expect(x + size, `${w}x${h}`).toBeLessThan(left);
          expect(y, `${w}x${h}`).toBeGreaterThan(32);
        }
      }
});

it("says which step it is only where it counts them", async () => {
  const says = <Says title={["Name", "your team"]} />;
  const steps = ["mail", "code", "team"] as const;
  const counted = await render(
    <Stairs steps={steps} at={2} counted>
      {says}
    </Stairs>,
  );
  expect(counted.replace(/<[^>]+>/g, "")).toContain("OryxaStep 3 of 3Name your team");
  expect(counted.match(/data-at="\w+"/g)).toEqual([
    'data-at="done"',
    'data-at="done"',
    'data-at="here"',
  ]);
  expect(await render(<Stairs>{says}</Stairs>)).not.toContain("Step");
});
