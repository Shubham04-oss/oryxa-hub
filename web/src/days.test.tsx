// @vitest-environment happy-dom
// The days of a chat: which one a time is on, what it is called, and the line where one begins.
import { describe, expect, it } from "vitest";
import { dateIn } from "./data/settings.ts";
import { DayLine } from "./days.tsx";
import { render } from "./test-kit.tsx";

const at = (iso: string) => Date.parse(iso);

describe("the days of a chat", () => {
  it("are those of the person's time zone, or of this computer for one it does not know", () => {
    const late = at("2026-12-30T20:00:00Z");
    expect(dateIn("Asia/Kolkata", late)).toBe("2026-12-31");
    expect(dateIn("America/New_York", late)).toBe("2026-12-30");
    expect(dateIn("Mars/Olympus", late)).toBe(dateIn(undefined, late));
  });

  it("begin with a line, which says the time only in a chat of one matter", async () => {
    const now = Date.now();
    expect(await render(<DayLine at={now} />)).toMatch(/>Today</);
    expect(await render(<DayLine at={now} time />)).toMatch(/>Today, \d\d:\d\d</);
  });
});
