// @vitest-environment happy-dom
// Every date and time the app writes: one form, by the clock of the time zone in the person's profile.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Person, type Session, SessionProvider } from "./auth.tsx";
import { loadTimeZone, timeZoneNow } from "./data/frame.ts";
import { awayOf, datesIn, daysIn } from "./data/settings.ts";
import { comesBack } from "./data/this-mac.ts";
import { AppFrame } from "./frame.tsx";
import { lineOf, useLooks } from "./own-app.tsx";
import { AuditTab } from "./pages/activity.tsx";
import { MemoryTab } from "./pages/memory.tsx";
import { TeamTab } from "./pages/team.tsx";
import { draw, noop, press, ready } from "./test-kit.tsx";

// The morning of the 23rd where the person lives, and still the 22nd for whoever runs this.
const at = "2026-12-22T20:14:00.000Z";
const zone = "Pacific/Auckland";

/** Has the hub say that this is their zone, and the app read it. */
const live = (timeZone: string) => {
  vi.stubGlobal("fetch", async () => Response.json({ profile: { timeZone } }));
  return act(async () => void (await loadTimeZone()));
};

const session = { status: "signed-in", person: { id: "p1" } } as unknown as Session;

function Limit({ until }: { until: string }) {
  useLooks(undefined);
  return lineOf("claude", { status: "limit", until });
}

beforeEach(() => void vi.useFakeTimers({ now: Date.parse(at) + 3_600_000, toFake: ["Date"] }));
afterEach(async () => {
  await live("");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a date", () => {
  it("has its year once that is not this one, by their own calendar", () => {
    const when = (now: string) => datesIn(zone, Date.parse(now)).when(Date.parse(at));
    expect(when("2026-12-31T10:00:00Z")).toBe("23 Dec, 09:14");
    expect(when("2026-12-31T12:00:00Z")).toBe("23 Dec 2026, 09:14");
    expect(datesIn(zone).day(Date.parse(at))).toBe("23 Dec");
    expect(datesIn(zone).time(Date.parse("2026-12-22T11:05:00Z"))).toBe("00:05");
  });

  it("says a day as someone would, by their own midnight", () => {
    const day = daysIn(zone, Date.parse(at));
    const said = (iso: string) => day(Date.parse(iso));
    // Midnight there is 11:00 UTC.
    expect(said("2026-12-22T11:00:00Z")).toBe("Today");
    expect(said("2026-12-22T10:59:00Z")).toBe("Yesterday");
    expect(said("2026-12-23T11:00:00Z")).toBe("Tomorrow");
    expect(said("2026-12-20T00:00:00Z")).toBe("Sunday");
    expect(said("2026-12-28T00:00:00Z")).toBe("Monday");
    expect(said("2026-12-16T00:00:00Z")).toBe("16 December");
    expect(said("2027-01-03T00:00:00Z")).toBe("3 January 2027");
    expect(said("")).toBe("");
  });

  it("until which somebody is away is said as the reader has it, and no more once it begins where they are", () => {
    const away = (awayUntil?: string, timeZone = "Europe/London", now = "2026-12-31T05:20:00Z") =>
      awayOf({ awayUntil, timeZone }, "Asia/Kolkata", Date.parse(now));
    expect(away("2027-01-04")).toBe("until Monday");
    expect(away("2027-01-01")).toBe("until tomorrow");
    expect(away("2027-01-12")).toBe("until 12 January 2027");
    expect([away("2026-12-31"), away(""), away()]).toEqual([undefined, undefined, undefined]);
    // Monday has begun for the reader, and for them only later.
    expect(away("2027-01-04", "Europe/London", "2027-01-03T20:00:00Z")).toBe("until today");
    expect(away("2027-01-04", "Europe/London", "2027-01-04T00:00:00Z")).toBeUndefined();
    // Nobody knows where they are: as the hub has it.
    expect(away("2027-01-04", "", "2027-01-03T23:59:00Z")).toBe("until today");
  });

  it("keeps to the clock on the wall when summer time starts and ends", () => {
    const { when } = datesIn("America/New_York");
    expect(
      [
        // It starts on 8 March: from 2:00 to 3:00 there is nothing.
        "2026-03-08T06:59:00Z",
        "2026-03-08T07:00:00Z",
        // It ends on 1 November: from 1:00 to 2:00 is there twice.
        "2026-11-01T05:30:00Z",
        "2026-11-01T06:30:00Z",
        "2026-11-01T07:00:00Z",
        // The last hour of a day is another day's when the clocks are an hour ahead.
        "2026-03-08T04:30:00Z",
        "2026-03-09T04:30:00Z",
      ].map((at) => when(Date.parse(at))),
    ).toEqual([
      ...["8 Mar, 01:59", "8 Mar, 03:00"],
      ...["1 Nov, 01:30", "1 Nov, 01:30", "1 Nov, 02:00"],
      ...["7 Mar, 23:30", "9 Mar, 00:30"],
    ]);
  });

  it("is by this browser's clock where the zone is not set, or not known here", () => {
    const here = datesIn(Intl.DateTimeFormat().resolvedOptions().timeZone).when(Date.parse(at));
    for (const unknown of [undefined, "", "Mars/Olympus"])
      expect(datesIn(unknown).when(Date.parse(at))).toBe(here);
  });

  it("is nothing where there is none", () => {
    expect(datesIn(zone).day(Number.NaN)).toBe("");
    expect(datesIn(zone).when(Number.NaN)).toBe("");
  });
});

describe("in the person's own time", () => {
  it("a memory says when it was saved", async () => {
    const saved = ready({ memories: [{ id: "m1", content: "Likes tea", createdAt: at }] });
    const page = await draw(
      <MemoryTab load={saved} retry={noop} onUpdate={noop} timeZone={zone} />,
    );
    expect(page.querySelector("time")?.textContent).toBe("23 December");
  });

  it("the Audit says when", async () => {
    const who = { personId: "p1", agentId: null, sessionId: null, turnId: null };
    const event = { ...who, id: "e1", occurredAt: at, type: "org.changed", data: {} };
    vi.stubGlobal("fetch", async () => Response.json({ events: [event], nextCursor: null }));
    const when = async (now: string) => {
      vi.setSystemTime(Date.parse(now));
      const page = await draw(<AuditTab timeZone={zone} />);
      return page.querySelector("tbody td")?.textContent;
    };
    expect(await when("2026-12-23T10:00:00Z")).toBe("Today, 09:14");
    // Tomorrow has begun there, and not yet for whoever runs this.
    expect(await when("2026-12-23T12:00:00Z")).toBe("Yesterday, 09:14");
    expect(await when("2026-12-24T12:00:00Z")).toBe("23 Dec, 09:14");
  });

  it("Team says which day someone was removed", async () => {
    const sam = { id: "p9", displayName: "Sam", title: "", email: null, role: "member" } as const;
    const gone = { ...sam, timeZone: "", status: "removed", joinedAt: at, removedAt: at } as const;
    await live(zone);
    vi.setSystemTime(Date.parse("2026-12-30T10:00:00Z"));
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json(url.includes("removed") ? { members: [gone] } : {}),
    );
    const owner = { id: "p1", role: "owner" } as Person;
    const page = await draw(<TeamTab person={owner} />);
    await press("button", "Show", page);
    expect(page.textContent).toContain("23 December");
  });

  it("is not that of whoever was signed in before", async () => {
    await live(zone);
    expect(timeZoneNow()).toBe(zone);
    // The next person's cannot be read.
    vi.stubGlobal("fetch", async () => Response.json({ ok: false }, { status: 500 }));
    await draw(
      <SessionProvider value={session}>
        <AppFrame />
      </SessionProvider>,
      "/today",
    );
    expect(timeZoneNow()).toBeUndefined();
  });

  it("a used-up plan says when it comes back, though the zone is known only later", async () => {
    const line = async (until: string) => {
      const page = await draw(
        <SessionProvider value={session}>
          <Limit until={until} />
        </SessionProvider>,
      );
      await live(zone);
      return page.textContent;
    };
    expect(await line("2026-12-24T20:14:00Z")).toBe("Used up. It starts again on Friday at 09:14.");
    await live("");
    expect(await line("2027-01-04T20:14:00Z")).toBe(
      "Used up. It starts again on 5 Jan 2027 at 09:14.",
    );
  });

  it("a plan that is back over a change of the clocks is by the clock then", async () => {
    await live("America/New_York");
    const said = (now: string, until: string) => comesBack(until, Date.parse(now));
    expect(said("2026-03-07T17:00:00Z", "2026-03-09T13:00:00Z")).toBe("Mon 09:00");
    expect(said("2026-10-31T16:00:00Z", "2026-11-02T14:00:00Z")).toBe("Mon 09:00");
    // Late on a Saturday, and early on the next, a day of 23 hours between: "Sat" would be today.
    expect(said("2026-03-08T04:30:00Z", "2026-03-14T04:10:00Z")).toBe("14 Mar, 00:10");
    expect(said("2026-11-01T03:30:00Z", "2026-11-07T05:10:00Z")).toBe("7 Nov, 00:10");
  });
});
