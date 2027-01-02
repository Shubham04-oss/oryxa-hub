// @vitest-environment happy-dom
// The list of every chat: which day each was on, as the person's own clock says it, whose are shown, and
// what is at work.
import { useLocation } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type ChatSummary, onChatsChange } from "./data/chats.ts";
import { forgetJobs, type Job } from "./data/jobs.ts";
import { FrameView } from "./frame.tsx";
import { PanelProvider } from "./panel.tsx";
import { byDay } from "./sessions.tsx";
import { SharedProvider } from "./shared.tsx";
import { clear, draw, named, noop, press, ready, type } from "./test-kit.tsx";

const chat = (lastActive: string) => ({ id: lastActive, title: lastActive, lastActive });
const list = (now: string, timeZone: string, ...chats: string[]) =>
  byDay(chats.map(chat), Date.parse(now), timeZone).map(({ day, sessions }) => [
    day,
    ...sessions.map(({ at }) => at),
  ]);

describe("the person's conversations by day", () => {
  it("says Now, the time, the weekday or the date, and leaves out what has none", () => {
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
      ["This week", "Sun"],
      ["Earlier", "31 Dec 2025"],
    ]);
  });

  it("goes by the person's time zone, where it can already be tomorrow", () => {
    const chats = ["2026-12-22T18:45:00Z", "2026-12-22T18:15:00Z", "2026-12-21T18:15:00Z"];
    // 00:30 on the 23rd in Kolkata; still the evening of the 22nd in UTC.
    expect(list("2026-12-22T19:00:00Z", "Asia/Kolkata", ...chats)).toEqual([
      ["Today", "00:15"],
      ["This week", "Tue", "Mon"],
    ]);
    expect(list("2026-12-22T19:00:00Z", "UTC", ...chats)).toEqual([
      ["Today", "18:45", "18:15"],
      ["This week", "Mon"],
    ]);
  });

  it("a week is the six days before today, so that no weekday is there twice", () => {
    expect(
      list("2027-01-01T08:00:00Z", "UTC", "2026-12-26T00:00:00Z", "2026-12-25T23:59:59Z"),
    ).toEqual([
      ["This week", "Sat"],
      ["Earlier", "25 Dec 2026"],
    ]);
    // 25 October 2026 had 25 hours in London.
    expect(
      list("2026-10-26T00:30:00Z", "Europe/London", "2026-10-19T23:30:00Z", "2026-10-19T22:30:00Z"),
    ).toEqual([
      ["This week", "Tue"],
      ["Earlier", "19 Oct"],
    ]);
  });

  it("one the hub dates ahead of this clock is today's, and now", () => {
    expect(list("2026-12-22T23:59:50Z", "UTC", "2026-12-23T00:00:10Z")).toEqual([["Today", "Now"]]);
  });
});

let where: string;
function Where() {
  where = useLocation().pathname;
  return null;
}

describe("the tool", () => {
  const SEPARATE = "Show separate chats";
  const agent = (id: string, name: string, kind = "specialist") => ({
    ...{ id, name, kind, job: "", instructions: "", permission: "ask", state: "idle" },
  });
  const agents = [agent("a1", "Atlas", "main"), agent("a2", "Mila")];
  // One moment for all of them: two a millisecond apart would change places.
  const started = new Date().toISOString();
  const now = () => started;
  const chat = (id: string, title: string, of = "a1", more = {}): ChatSummary => ({
    ...{ id, title, agent: of, lastActive: now() },
    ...more,
  });
  const chats = [
    chat("m1", "Main chat", "a1", { main: true }),
    chat("c1", "Train to Mumbai"),
    chat("c2", "Invoice reminder", "a2"),
    chat("c3", "Notes", "a1", { lastActive: "2026-01-05T10:00:00Z" }),
  ];
  const words = (text: string, who: "you" | "agent" = "agent") => ({ line: { who, text } });
  const job = (id: string, title: string, more: Partial<Job> = {}): Job => ({
    ...{ id, title, agent: "a1", state: "working", session: null, askedSession: null },
    ...{ askedTurn: null, since: now(), documents: [] },
    ...more,
  });
  let jobs: Job[];
  let shared: object[];
  beforeEach(() => {
    [jobs, shared] = [[], []];
    vi.stubGlobal(
      "EventSource",
      class extends EventTarget {
        close() {}
      },
    );
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("/eve/v1/hub/", "");
      if (path === "agents") return Response.json({ agents });
      if (path === "conversations/m1/jobs") return Response.json({ jobs });
      if (path === "shared") return Response.json({ chats: shared });
      if (path.startsWith("shared/"))
        return Response.json({ chat: { id: "s1" }, people: [], messages: [] });
      return new Response("", { status: 404 });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    forgetJobs();
  });

  type Props = Parameters<typeof FrameView>[0];
  const person = { id: "u1", email: "ada@example.com", organizationName: "Acme", role: "member" };
  const team = ["Ada", "Ben"].map((displayName, n) => ({
    ...{ id: `u${n + 1}`, displayName, title: "", email: null, role: "member", timeZone: "" },
    ...{ status: "active", joinedAt: `2026-0${n + 1}-01`, removedAt: null },
  })) as Props["team"];
  const open = async (props: Partial<Props> = {}, at = "/chat/m1", shares = false) => {
    const frame = { displayName: "Ada", inboxCount: 0 };
    await draw(
      <SharedProvider on={shares} person="u1" team={team} chats={chats}>
        <AgentsProvider chats={chats}>
          <PanelProvider>
            <FrameView
              person={{ ...person, standIn: false }}
              frame={ready(frame)}
              reachable
              onRetry={noop}
              {...{ chats, team }}
              {...props}
            >
              <Where />
            </FrameView>
          </PanelProvider>
        </AgentsProvider>
      </SharedProvider>,
      at,
    );
    onTestFinished(() => localStorage.clear());
    await press("button", "Chats");
  };
  /** Each group by its name, with what its rows say. */
  const groups = () =>
    Object.fromEntries(
      [...document.querySelectorAll(".chats-list section")].map((el) => [
        el.getAttribute("aria-label"),
        [...el.querySelectorAll(".chat-row-words")].map((row) =>
          [...row.children].map(({ textContent }) => textContent).join(" | "),
        ),
      ]),
    );
  const search = (words: string) =>
    type(document.querySelector("[aria-label='Search every chat']") as HTMLInputElement, words);

  it("has the one long chat alone, with the separate ones behind a button", async () => {
    await open();
    expect(groups()).toEqual({ "Always here": ["Atlas | Your one long chat"] });
    await press("button", SEPARATE);
    expect(Object.keys(groups())).toEqual(["Always here", "Today", "Earlier"]);
    expect(named("button", SEPARATE)).toBeUndefined();
  });

  it("shows a separate one that is open, works, waits or has something new all the same", async () => {
    const all = ["c1", "c4", "c5", "c6", "c7", "c8", "c9"].map((id) => chat(id, `Chat ${id}`));
    const frame = { displayName: "Ada", inboxCount: 1 };
    const at = (conversationId: string) => ({ agent: "a1", conversationId });
    await open(
      {
        chats: [chats[0], ...all],
        frame: ready({
          ...frame,
          unseen: [
            { ...at("c6"), name: "Atlas", turn: "t1", at: now(), failed: false, long: false },
          ],
          // What the jobs of a separate chat do and ask is said nowhere else here.
          working: [at("c4"), { ...at("j1"), askedIn: "c7" }],
          waiting: [
            { ...at("c5"), kind: "approval" },
            { ...at("j2"), kind: "approval", askedIn: "c8" },
          ],
        }),
      } as Partial<Props>,
      "/chat/c1",
    );
    expect(groups().Today).toEqual([
      "Chat c1",
      "Chat c4 | Working",
      "Chat c5 | Needs your yes",
      "Chat c6",
      "Chat c7",
      "Chat c8",
    ]);
    await press("button", SEPARATE);
    expect(groups().Today).toHaveLength(7);
  });

  it("has those of the open one's agent, or of whichever is picked, until another one's is opened", async () => {
    await open();
    await press("button", SEPARATE);
    expect(groups()).toEqual({
      "Always here": ["Atlas | Your one long chat"],
      Today: ["Train to Mumbai"],
      Earlier: ["Notes"],
    });
    await press("tab", "Chats with Mila");
    expect(groups()).toEqual({ Today: ["Invoice reminder"] });
    expect(named("tab", "Chats with Mila")?.getAttribute("aria-selected")).toBe("true");
    await act(async () =>
      document.querySelector<HTMLElement>('.chat-row[href="/chat/c2"]')?.click(),
    );
    expect(where).toBe("/chat/c2");
    await act(async () => document.querySelector<HTMLElement>(".side-list button")?.click());
    expect(Object.keys(groups())).toContain("Always here");
  });

  it("looks through all of them by name, and says when there is none", async () => {
    await open();
    await search("  IN ");
    expect(groups()).toEqual({ Today: ["Train to Mumbai", "Invoice reminder"] });
    expect(document.querySelector(".chats-whose [aria-selected=true]")).toBeNull();
    await search("atlas");
    expect(groups()).toEqual({ "Always here": ["Atlas | Your one long chat"] });
    await search("passport");
    expect(document.querySelector(".chats-list")?.textContent).toBe(
      "No chat is called “passport”.",
    );
    await press("tab", "Chats with Mila");
    expect(groups()).toEqual({ Today: ["Invoice reminder"] });
    expect(document.querySelector<HTMLInputElement>("[type=search]")?.value).toBe("");
  });

  it("says when they cannot be read, and tries again", async () => {
    const onChatsAgain = vi.fn();
    await open({ chats: undefined, onChatsAgain });
    expect(document.querySelector(".chats-list")?.textContent).toContain("Cannot reach the hub.");
    await press("button", "Try again");
    expect(onChatsAgain).toHaveBeenCalledOnce();
  });

  it("keeps those that were read before the hub went away", async () => {
    await open({ onChatsAgain: noop });
    expect(document.querySelector(".chats-list")?.textContent).not.toContain("Cannot reach");
    await press("button", SEPARATE);
    expect(groups().Earlier).toEqual(["Notes"]);
  });

  it("reads on by itself for a name that is on no page yet", async () => {
    const counted: boolean[] = [];
    const onOlder = vi.fn(async (counts: (one: ChatSummary) => boolean) => {
      counted.push(counts(chat("c9", "My passport", "a2")), counts(chat("c8", "Else")));
    });
    await open({ onOlder });
    await search("passport");
    expect(document.querySelector(".chats-list")?.textContent).not.toContain("No chat");
    await vi.waitFor(() => expect(onOlder).toHaveBeenCalled());
    expect(counted.slice(0, 2)).toEqual([true, false]);
  });

  it("has what is at work for the main chat over the days, with how each stands", async () => {
    jobs = [
      job("j3", "Flights to Lisbon", { state: "in_line" }),
      job("j2", "Remind Kiran", { agent: "a2", state: "asking" }),
      job("j1", "Three hotels", { progress: { done: 2, of: 3 } }),
      job("j0", "Over", { state: "done" }),
    ];
    const frame = { displayName: "Ada", inboxCount: 1 };
    const works = [{ agent: "a1", conversationId: "c1", progress: { done: 31, of: 37 } }];
    await open({ frame: ready({ ...frame, working: works }) }, "/chat/c3");
    await vi.waitFor(() =>
      expect(groups()["At work"]).toEqual([
        "Three hotels | Working, 2 of 3",
        "Flights to Lisbon | In line",
      ]),
    );
    expect(groups().Today).toEqual(["Train to Mumbai | Working, 31 of 37", "Over | Done"]);
    await press("tab", "Chats with Mila");
    expect(groups()["At work"]).toEqual(["Remind Kiran | Needs your answer"]);
  });

  it("says under each what was said last in it, unless it works or waits, and nothing for an older hub", async () => {
    const said = [
      chats[0],
      chat("c1", "Train to Mumbai", "a1", words("Friday, two to choose from")),
      chat("c4", "Lunch", "a1", words("Book it", "you")),
      chat("c5", "Invoices", "a1", words("Nine sent")),
      chat("c6", "Gift", "a1", words("Ordered")),
      chats[3],
    ];
    const waiting = [{ id: "i1", kind: "approval" as const, agent: "Atlas", conversationId: "c5" }];
    const working = [{ agent: "a1", conversationId: "c6" }];
    await open(
      { chats: said, frame: ready({ displayName: "Ada", inboxCount: 1, waiting, working }) },
      "/chat/c3",
    );
    // Without the jobs of the test before.
    await vi.waitFor(() => expect(groups()["At work"]).toBeUndefined());
    await press("button", SEPARATE);
    expect(groups()).toEqual({
      "Always here": ["Atlas | Your one long chat"],
      Today: [
        "Train to Mumbai | Friday, two to choose from",
        "Lunch | You: Book it",
        "Invoices | Needs your yes",
        "Gift | Working",
      ],
      Earlier: ["Notes"],
    });
  });

  it("reads the list again as it opens, and as another one works", async () => {
    const read = vi.fn();
    onTestFinished(onChatsChange(read));
    await open();
    expect(read).toHaveBeenCalledOnce();
  });

  it("has the jobs that are over by when they ended, with what each came to", async () => {
    const ended = (day: string) => ({ ended: `${day}T10:00:00Z` });
    jobs = [
      job("j4", "Flights", { state: "failed", why: "mac_closed", ...ended("2026-01-04") }),
      job("j3", "Hotels", {
        ...{ state: "done", ...ended("2026-01-06") },
        ...words("Alma is the best of the three."),
      }),
      job("j2", "Kiran", { agent: "a2", state: "done", ...ended("2026-01-06") }),
    ];
    await open({}, "/chat/c3");
    await vi.waitFor(() =>
      expect(groups().Earlier).toEqual([
        "Hotels | Alma is the best of the three.",
        "Notes",
        "Flights | Could not finish. The Mac app was closed",
      ]),
    );
    expect(document.querySelector('.chat-row[href="/chat/j3"]')).not.toBeNull();
    await press("tab", "Chats with Mila");
    // An older hub does not say what it came to.
    expect(groups().Earlier).toEqual([expect.stringMatching(/^Kiran \| Done, 6 Jan/)]);
  });

  it("says on a chat, and on the one that is always there, that it waits for a yes", async () => {
    const waiting = ["c1", "m1"].map((conversationId, n) => ({
      ...{ id: `i${n}`, kind: n ? ("question" as const) : ("approval" as const) },
      ...{ agent: "Atlas", conversationId },
    }));
    await open({ frame: ready({ displayName: "Ada", inboxCount: 2, waiting }) }, "/chat/c3");
    await vi.waitFor(() =>
      expect(groups()).toMatchObject({
        "Always here": ["Atlas | Needs your answer"],
        Today: ["Train to Mumbai | Needs your yes"],
      }),
    );
  });

  it("has the chats that people share beside those of the agents, and none where there are none", async () => {
    await open();
    expect(named("tab", "Chats with Teammates")).toBeUndefined();
    clear();
    shared = [{ id: "s1", title: "Launch plan", lastActive: now(), agent: null, asked: true }];
    await open({}, "/chat/m1", true);
    await press("tab", "Chats with Teammates");
    await vi.waitFor(() => expect(groups()).toEqual({ Today: ["Launch plan | Asks your agent"] }));
    expect(document.querySelector(".chat-row")?.getAttribute("href")).toBe("/shared/s1");
    await search("launch");
    expect(groups()).toEqual({ Today: ["Launch plan | Asks your agent"] });
    clear();
    const people = ["Ada", "Ben", "Cy"].map((name, n) => ({ id: `u${n + 1}`, name }));
    shared = [{ ...shared[0], asked: false, people }];
    await open({}, "/chat/m1", true);
    await press("tab", "Chats with Teammates");
    await vi.waitFor(() => expect(groups()).toEqual({ Today: ["Launch plan | You, Ben and Cy"] }));
  });
});
