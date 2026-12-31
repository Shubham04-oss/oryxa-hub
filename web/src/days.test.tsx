// @vitest-environment happy-dom
// The days of a chat: which one a time is on, what it is called, and the way to another.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dateIn } from "./data/settings.ts";
import { DayLine, DayPick } from "./days.tsx";
import { draw, press, render } from "./test-kit.tsx";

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

  it("can be gone to from the one that is read", async () => {
    const onPick = vi.fn();
    const days = [
      { id: "2026-12-31", name: "Today", what: "Compare three hotels" },
      { id: "2026-12-30", name: "Yesterday", what: "" },
    ];
    const page = await draw(<DayPick days={days} now="2026-12-30" onPick={onPick} />);
    await press("button", "The day you read: Yesterday", page);
    const rows = [...document.querySelectorAll("[role=menuitemradio]")];
    expect(rows.map((row) => row.textContent)).toEqual(["TodayCompare three hotels", "Yesterday"]);
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    await press("menuitemradio", "TodayCompare three hotels");
    expect(onPick).toHaveBeenCalledExactlyOnceWith("2026-12-31");
  });
});
