// Today and Inbox, in each state: checked for the line that state must show.
import { describe, expect, it } from "vitest";
import type { OpenItem } from "./data/inbox.ts";
import { InboxView } from "./pages/inbox.tsx";
import { TodayView } from "./pages/today.tsx";
import { noop, ready, render, sharedStates } from "./test-kit.tsx";

const item: OpenItem = {
  id: "i1",
  who: "Your agent",
  what: "Delete the old draft.",
  why: "It is a duplicate.",
  action: "Delete one file.",
  touches: "drafts/old.md",
  since: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  options: [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ],
  freeform: false,
};

describe("today", () => {
  const today = (load: Parameters<typeof TodayView>[0]["load"]) =>
    render(<TodayView load={load} retry={noop} states={{}} onAnswer={noop} />);
  const data = {
    waiting: [],
    brief: null,
    briefTime: "09:00",
    finished: [],
    firstDay: false,
  };

  it("renders the shared states", () =>
    sharedStates((load) => <TodayView load={load} retry={noop} states={{}} onAnswer={noop} />));

  it("renders nothing needing you, no brief yet and nothing new", async () => {
    const html = await today(ready(data));
    expect(html).toContain("Nothing needs you.");
    expect(html).toContain("No brief yet. It arrives at 09:00.");
    expect(html).toContain("Change the time");
  });

  it("says so on the first day", async () => {
    expect(await today(ready({ ...data, firstDay: true }))).toContain("nothing has happened yet");
  });

  it("leads with what is waiting, then the brief, then what finished", async () => {
    const html = await today(
      ready({
        ...data,
        waiting: [item],
        brief: { date: "18 Dec", items: [{ text: "Two PRs merged", href: "/inbox" }] },
        finished: [{ id: "f", agent: "Your agent", what: "Filed notes.", at: item.since }],
      }),
    );
    const order = ["Delete the old draft.", "Two PRs merged", "Filed notes."].map((t) =>
      html.indexOf(t),
    );
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("See all");
  });

  it("shows the newest waiting item in front and how many wait", async () => {
    const older = { ...item, id: "i0", what: "Rename the folder." };
    const html = await today(ready({ ...data, waiting: [item, older] }));
    expect(html).toContain("Delete the old draft.");
    expect(html).not.toContain("Rename the folder.");
    expect(html).toContain("1 of 2");
    expect(html).toContain("Next");
  });
});

describe("inbox", () => {
  const inbox = (
    load: Parameters<typeof InboxView>[0]["load"],
    states: Parameters<typeof InboxView>[0]["states"] = {},
  ) => render(<InboxView load={load} retry={noop} states={states} onAnswer={noop} />);

  it("renders the shared states", () =>
    sharedStates((load) => <InboxView load={load} retry={noop} states={{}} onAnswer={noop} />));

  it("renders nothing open and nothing decided", async () => {
    const html = await inbox(ready({ open: [], decided: [] }));
    expect(html).toContain("Nothing is waiting.");
    expect(html).toContain("Nothing decided yet.");
  });

  it("describes the action in full before Approve, with how long it waited", async () => {
    const html = await inbox(ready({ open: [item], decided: [] }));
    expect(html.indexOf("drafts/old.md")).toBeLessThan(html.indexOf("Approve"));
    expect(html).toContain("Waiting 2 h");
  });

  it("renders sending, already answered and did not go through", async () => {
    const one = ready({ open: [item], decided: [] });
    expect(await inbox(one, { i1: "sending" })).toContain("Sending your answer");
    expect(await inbox(one, { i1: "already" })).toContain("Already answered.");
    expect(await inbox(one, { i1: "failed" })).toContain("Your answer did not go through.");
  });

  it("renders a decided item", async () => {
    const html = await inbox(
      ready({
        open: [],
        decided: [{ id: "d", what: "Send it.", choice: "Approve", at: item.since }],
      }),
    );
    expect(html).toContain("You chose: Approve.");
  });
});
