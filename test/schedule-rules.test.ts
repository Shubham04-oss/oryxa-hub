import assert from "node:assert/strict";
import { test } from "node:test";
import { comesNext, dayWords } from "#lib/schedule-rules.ts";

test("the days that one comes on, as the page has them", () => {
  for (const [when, words] of [
    [{ at: "2026-12-31T17:00" }, "Today"],
    [{ at: "2027-01-01T09:00" }, "Tomorrow"],
    [{ at: "2027-01-07T09:00" }, "Thursday 7 January"],
    // It waits for their Mac since then.
    [{ at: "2026-12-30T09:00" }, "Wednesday 30 December"],
    [{ at: "2027-12-31T09:00" }, "Friday 31 December 2027"],
    [{ cron: "0 9 * * *" }, "Every day"],
    [{ cron: "0 9 * * 1-5" }, "Weekdays"],
    [{ cron: "0 9 * * 1" }, "Every Monday"],
    [{ cron: "0 9 * * 1,3" }, "Every Monday and Wednesday"],
    [{ cron: "0 9 * 12 1" }, "Every Monday in December"],
    [{ cron: "30 9 1 * *" }, "The 1st of each month"],
    [{ cron: "0 9 2,3,11,22 * *" }, "The 2nd, 3rd, 11th and 22nd of each month"],
    [{ cron: "0 9 1 1,7 *" }, "The 1st of January and July"],
    [{ cron: "0 * * * *" }, "Every hour"],
    [{ cron: "0 * * * 1-5" }, "Weekdays, every hour"],
    [{ cron: "0 8,17 * * *" }, "Every day, 2 times a day"],
  ] as const)
    assert.equal(dayWords(when, "2026-12-31"), words);
});

test("when one comes next, by the clocks where they are", () => {
  // 12:47 on a Thursday in Kolkata.
  const now = new Date("2026-12-31T07:17:00Z");
  const next = (cron: string, timezone = "Asia/Kolkata", from = now) =>
    comesNext({ type: "cron", cron, timezone }, from)?.toISOString().slice(0, 16);
  assert.equal(next("0 17 * * *"), "2026-12-31T11:30");
  assert.equal(next("0 9 * * *"), "2027-01-01T03:30");
  // Already this minute is over.
  assert.equal(next("47 12 * * *"), "2027-01-01T07:17");
  assert.equal(next("0 9,17 * * *"), "2026-12-31T11:30");
  assert.equal(next("0 10 * * 0"), "2027-01-03T04:30");
  assert.equal(next("30 9 1 * *"), "2027-01-01T04:00");
  assert.equal(next("0 9 31 * *"), "2027-01-31T03:30");
  assert.equal(next("0 9 29 2 *"), "2028-02-29T03:30");
  assert.equal(next("0 9 29 2 *", "UTC", new Date("2096-03-01T00:00:00Z")), "2104-02-29T09:00");
  assert.equal(next("0 9 30 2 *"), undefined);
  // It is still the day before there.
  assert.equal(
    next("0 1 * * 4", "America/New_York", new Date("2026-12-31T04:00:00Z")),
    "2026-12-31T06:00",
  );
  // Summer time begins on 28 March 2027 in London, where there is no 01:30 then: the clock skips it too.
  assert.equal(
    next("30 1 * * *", "Europe/London", new Date("2027-03-27T12:00:00Z")),
    "2027-03-29T00:30",
  );
  assert.equal(
    next("30 9 * * *", "Europe/London", new Date("2027-03-27T12:00:00Z")),
    "2027-03-28T08:30",
  );

  const once = comesNext({ type: "single", at: "2026-12-30T09:00", timezone: "Asia/Kolkata" }, now);
  assert.equal(once?.toISOString(), "2026-12-30T03:30:00.000Z");
});
