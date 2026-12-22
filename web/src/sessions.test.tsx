// Which day a conversation was on, and when, as the person's own clock says it.
import { describe, expect, it } from "vitest";
import { byDay } from "./sessions.tsx";

const chat = (lastActive: string) => ({ id: lastActive, title: lastActive, lastActive });
const list = (now: string, timeZone: string, ...chats: string[]) =>
  byDay(chats.map(chat), Date.parse(now), timeZone).map(({ day, sessions }) => [
    day,
    ...sessions.map(({ at }) => at),
  ]);

describe("the person's conversations by day", () => {
  it("says Now, the time, or the date, and leaves out a day with none", () => {
    expect(
      list(
        "2026-12-22T14:00:30Z",
        "UTC",
        "2026-12-22T14:00:00Z",
        "2026-12-22T13:59:00Z",
        "2026-12-22T00:00:00Z",
        "2026-12-20T23:59:59Z",
        "2025-12-31T10:00:00Z",
      ),
    ).toEqual([
      ["Today", "Now", "13:59", "00:00"],
      ["Earlier", "20 Dec", "31 Dec 2025"],
    ]);
  });

  it("goes by the person's time zone, where it can already be tomorrow", () => {
    const chats = ["2026-12-22T18:45:00Z", "2026-12-22T18:15:00Z", "2026-12-21T18:15:00Z"];
    // 00:30 on the 23rd in Kolkata; still the evening of the 22nd in UTC.
    expect(list("2026-12-22T19:00:00Z", "Asia/Kolkata", ...chats)).toEqual([
      ["Today", "00:15"],
      ["Yesterday", "23:45"],
      ["Earlier", "21 Dec"],
    ]);
    expect(list("2026-12-22T19:00:00Z", "UTC", ...chats)).toEqual([
      ["Today", "18:45", "18:15"],
      ["Yesterday", "18:15"],
    ]);
  });

  it("yesterday holds across a month, a year and a clock going back", () => {
    expect(list("2027-01-01T08:00:00Z", "UTC", "2026-12-31T22:00:00Z")).toEqual([
      ["Yesterday", "22:00"],
    ]);
    // 25 October 2026 had 25 hours in London.
    expect(list("2026-10-26T00:30:00Z", "Europe/London", "2026-10-24T23:30:00Z")).toEqual([
      ["Yesterday", "00:30"],
    ]);
  });

  it("one the hub dates ahead of this clock is today's, and now", () => {
    expect(list("2026-12-22T23:59:50Z", "UTC", "2026-12-23T00:00:10Z")).toEqual([["Today", "Now"]]);
  });
});
