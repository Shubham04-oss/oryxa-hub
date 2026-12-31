// @vitest-environment happy-dom
// The days of a chat: which one a time is on, what it is called, and the way to another.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DayLine, DayPick, dayName, dayOf } from "./days.tsx";
import { draw, press, render } from "./test-kit.tsx";

const at = (iso: string) => Date.parse(iso);

describe("the days of a chat", () => {
  it("are those of the person's time zone, or of this computer for one it does not know", () => {
    const late = at("2026-12-30T20:00:00Z");
    expect(dayOf(late, "Asia/Kolkata")).toBe("2026-12-31");
    expect(dayOf(late, "America/New_York")).toBe("2026-12-30");
    expect(dayOf(late, "Mars/Olympus")).toBe(dayOf(late));
  });

  it("have the name that a person would call them by", () => {
    const now = at("2026-12-31T04:00:00Z");
    vi.useFakeTimers({ now, toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const name = (iso: string) => dayName(at(iso), "Asia/Kolkata");
    expect(name("2026-12-30T19:00:00Z")).toBe("Today");
    expect(name("2026-12-30T18:00:00Z")).toBe("Yesterday");
    expect(name("2026-12-28T06:00:00Z")).toBe("Monday");
    expect(name("2026-12-24T06:00:00Z")).toBe("24 Dec");
    // A clock that is ahead of this one.
    expect(name("2027-01-02T06:00:00Z")).not.toMatch(/Today|Yesterday|day$/);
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
