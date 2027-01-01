// @vitest-environment happy-dom
// The cards of jobs: what a chat asked for that runs in a chat of its own. The app's own routes and eve's
// own client, against a hub that has jobs, or is too old to.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { askWords } from "../../agent/lib/apps.ts";
import { type Session, SessionProvider } from "./auth.tsx";
import { forgetChats } from "./data/chats.ts";
import { frameChanged } from "./data/frame.ts";
import type { OpenItem } from "./data/inbox.ts";
import type { Job } from "./data/jobs.ts";
import { datesIn } from "./data/settings.ts";
import { forgetSeat, keepSeat, type ThisMac } from "./data/this-mac.ts";
import { placesIn } from "./job-card.tsx";
import type { Panel } from "./panel.tsx";
import { router } from "./router.tsx";
import { asMacApp, key, named, openTab, place, press, settled, type } from "./test-kit.tsx";

vi.mock("./live-view.tsx", () => ({ default: () => null }));
/** The page's own panel, as it is now. */
const panel = vi.hoisted(() => ({ now: undefined as undefined | Panel }));
vi.mock("./panel.tsx", async (original) => {
  const real = await original<typeof import("./panel.tsx")>();
  const usePanel = () => {
    panel.now = real.usePanel();
    return panel.now;
  };
  return { ...real, usePanel };
});

/** Whether the person asked for less motion, which motion reads once for the whole page. */
const motion = vi.hoisted(() => {
  // happy-dom's animations throw as they are cancelled, and motion does them itself where there are none.
  Reflect.deleteProperty(Element.prototype, "animate");
  return { less: false };
});
vi.mock("motion/react-sync", async (original) => ({
  ...(await original<typeof import("motion/react-sync")>()),
  useReducedMotion: () => motion.less,
}));

type Fact = { type: string; data: object; scope?: object };
type Kept = { lines: string[]; readers: Set<ReadableStreamDefaultController<Uint8Array>> };
let sessions: Record<string, Kept>;
/** What the main chat asked for, as the hub has it; unset for an older hub. */
let jobs: Job[] | undefined;
let waiting: OpenItem[];
/** Every request, as "GET hub/inbox", and what those that are not reads brought. */
let asked: string[];
let sent: { path: string; body: unknown; headers: Record<string, string> }[];
/** What the hub says to a request before anything else. */
let first: (line: string) => Promise<Response | undefined> | undefined;

const T0 = Date.parse("2026-12-28T10:00:00.000Z");
/** `n` minutes after the main chat's session began. */
const time = (n: number) => new Date(T0 + n * 60_000).toISOString();
const encoder = new TextEncoder();
const keep = (id: string, minute: number, facts: Fact[] = []) => {
  const lines = facts.map((fact) => `${JSON.stringify({ at: time(minute), facts: [fact] })}\n`);
  sessions[id] ??= { lines: [], readers: new Set() };
  sessions[id].lines.push(...lines);
  for (const reader of sessions[id].readers)
    for (const line of lines) reader.enqueue(encoder.encode(line));
};

/** One turn as eve writes it down; without a `reply` it still goes on. */
function turn(n: number, words: string, reply?: string): Fact[] {
  const [turnId, runId, deliveryId] = [`turn_${n}`, `run_${n}`, `d${n}`];
  const partId = `${runId}.0`;
  const [ofTurn, ofRun] = [{ turnId }, { turnId, runId }];
  const [principal, source] = [{ id: "u1", type: "user" }, { channel: "channel:eve" }];
  const follows = n ? `turn_${n - 1}` : null;
  const parts = [{ kind: "text", text: words }];
  const facts: Fact[] = [
    { type: "delivery.admitted", data: { deliveryId, principal, source } },
    { type: "turn.started", data: { turnId, cause: { deliveryId }, follows }, scope: ofTurn },
    { type: "delivery.consumed", data: { deliveryId, turnId, parts }, scope: ofTurn },
    { type: "model.requested", data: { runId, owner: { turnId } }, scope: ofRun },
    { type: "model.started", data: { runId, attempt: 0, modelId: "m" }, scope: ofRun },
  ];
  if (reply === undefined) return facts;
  const said = { runId, partId, kind: "text", phase: "reply", value: reply };
  const over = { runId, outcome: "completed", finishReason: "stop" };
  return [
    ...facts,
    { type: "content.completed", data: said, scope: ofRun },
    { type: "model.settled", data: over, scope: ofRun },
    {
      type: "turn.settled",
      data: { turnId, outcome: "completed", reply: [partId] },
      scope: ofTurn,
    },
    { type: "delivery.settled", data: { deliveryId, turnId, outcome: "handled" } },
  ];
}
/** A search that goes on in the first turn. */
const searches = (query: string): Fact[] => {
  const capability = { kind: "tool", name: "web_search", label: "Search the web" };
  const scope = { turnId: "turn_0", runId: "run_0" };
  const callId = `c ${query}`;
  return [
    {
      type: "call.requested",
      data: { callId, owner: { runId: "run_0" }, capability, input: { query } },
      scope,
    },
    { type: "call.started", data: { callId }, scope },
  ];
};

function stream(id: string, url: URL) {
  const { lines, readers } = sessions[id];
  let mine: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      mine = controller;
      for (const line of lines.slice(Number(url.searchParams.get("startIndex") ?? 0)))
        controller.enqueue(encoder.encode(line));
      if (url.searchParams.get("follow") === "false") controller.close();
      else readers.add(controller);
    },
    cancel: () => void readers.delete(mine),
  });
  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "x-eve-session-id": id,
      "x-eve-stream-format": "ndjson",
      "x-eve-stream-tail-index": String(lines.length - 1),
      "x-eve-stream-version": "27",
    },
  });
}
/** The jobs whose stream is open now. */
const followed = () =>
  Object.keys(sessions).filter((id) => id.startsWith("of ") && sessions[id].readers.size);

const HOTELS = "Three hotels in Lisbon";
const job = (more: Partial<Job> = {}): Job => ({
  id: "j1",
  title: HOTELS,
  agent: "a1",
  state: "working",
  session: null,
  askedSession: "s1",
  askedTurn: "turn_0",
  since: time(1),
  documents: [],
  ...more,
});
/** What a job asks, as the Inbox has it: a yes to one of eve's cards. */
const item = (more: Partial<OpenItem> = {}): OpenItem => ({
  id: "i1",
  kind: "approval",
  title: "Email Hotel Alma?",
  prompt: "To book two nights.",
  tool: null,
  options: [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ],
  freeform: false,
  since: time(2),
  conversationId: "j1",
  job: { id: "j1", title: HOTELS, askedIn: "m1" },
  ...more,
});
/** The same of their own Claude or Codex, which takes words alone. */
const macAsks = item({
  kind: "question",
  title: "",
  prompt: "Which month?",
  freeform: true,
  ask: { session: "of j1", questions: [{ question: "Which month?", options: [], many: false }] },
});

const main = { id: "m1", title: "Main", agent: "a1", main: true, session: "s1" };
let chat: typeof main & { earlier: string[] };
const agents = [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }];

function answer(line: string): object | undefined {
  switch (line) {
    case "GET health":
      return { ok: true };
    case "GET auth/me":
      return { person: "u1", organization: { id: "o1", name: "Acme" }, role: "member" };
    case "GET hub/frame":
      return { displayName: "Ada", inboxCount: waiting.length, unseen: [] };
    case "GET hub/team/members":
      return { members: [] };
    case "GET hub/agents":
      return { agents };
    case "GET hub/profile":
      return { profile: { name: "", timeZone: "" } };
    case "POST hub/main":
    case "GET hub/conversations/m1":
      return { conversation: { ...chat, lastActive: time(0) } };
    case "GET hub/conversations":
      return { conversations: [{ ...chat, lastActive: time(0) }] };
    case "GET hub/conversations/m1/jobs":
      return jobs && { jobs };
    case "GET hub/conversations/j1": {
      const [one] = jobs ?? [];
      const { id, title, agent, session } = one;
      return { conversation: { id, title, agent, session, job: one, askedIn: "m1" } };
    }
    case "GET hub/inbox":
      return { open: waiting, decided: [] };
    case "GET hub/today":
      return { waiting, brief: null, failed: null, schedule: null, timeZone: "", finished: [] };
  }
  if (line.startsWith("POST hub/inbox/")) return { status: "ok" };
  if (line === "POST session/of j1") return { ok: true };
  if (/^(PUT|PATCH) /.test(line)) return { ok: true };
}

beforeEach(() => {
  forgetChats();
  sessionStorage.clear();
  localStorage.clear();
  [sessions, jobs, waiting, asked, sent] = [{}, [], [], [], []];
  first = () => undefined;
  chat = { ...main, earlier: [] };
  keep("s1", 0, turn(0, "Compare three hotels.", "On the hotels now."));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://hub.test");
    const path = decodeURIComponent(url.pathname).replace("/eve/v1/", "");
    const line = `${init.method ?? "GET"} ${path}`;
    asked.push(line);
    if (init.method && init.method !== "GET")
      sent.push({
        path,
        body: init.body && JSON.parse(String(init.body)),
        headers: Object.fromEntries(new Headers(init.headers)),
      });
    const said = await first(line);
    if (said) return said;
    const [, session] = /^session\/(.+)\/stream$/.exec(path) ?? [];
    if (session) return stream(session, url);
    const data = answer(line);
    // As a hub answers that knows no such address.
    return data ? Response.json(data) : new Response("Not found", { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The app at `path`, for someone who is signed in. */
async function open(path = "/chat/m1") {
  asMacApp();
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  }) as unknown as typeof router;
  const session = {
    status: "signed-in",
    person: { id: "u1", email: "ada@example.com", organizationName: "Acme", role: "member" },
    refresh: async () => true,
  } as unknown as Session;
  const { root } = place();
  await act(async () =>
    root.render(
      <SessionProvider value={session}>
        <RouterProvider router={app} />
      </SessionProvider>,
    ),
  );
  return app;
}
const until = (check: () => void) => vi.waitFor(check, 3000);
const cards = () => [...document.querySelectorAll<HTMLElement>(".job-card")];
const card = (title = HOTELS) => {
  const one = cards().find((el) => el.querySelector("h3")?.textContent === title);
  if (!one) throw new Error(`no card "${title}" in: ${document.body.textContent}`);
  return one;
};
const lineOf = (title?: string) => card(title).querySelector(".job-line")?.textContent;
/** What a job asks, over the message box. */
const above = () => document.querySelector<HTMLElement>(".tuck :is(.tuck-ask, .tuck-other)");
/** What is at work behind the message box, and out of sight. */
const tuck = () => document.querySelector<HTMLElement>(".tuck");
const isDashed = (title?: string) => card(title).dataset.open === "true";
/** The hub has it so by now, and the page looks again. */
const now = (next: Job[], open: OpenItem[] = []) =>
  act(async () => {
    [jobs, waiting] = [next, open];
    frameChanged();
  });
const reads = (path: string) => asked.filter((line) => line === `GET hub/${path}`).length;
const jobReads = () => reads("conversations/m1/jobs");
/** All that a screen reader is told in the chat, by the lines that tell it. */
const told = () =>
  [...document.querySelectorAll(".chat-foot > [role=status]")].map((el) => el.textContent);
/** The stream of a session breaks off, as when the hub restarts. */
const breakOff = (id: string) =>
  act(async () => {
    for (const reader of sessions[id].readers) reader.error(new TypeError("network error"));
    sessions[id].readers.clear();
  });
const back = () => act(async () => void dispatchEvent(new Event("focus")));
// One that takes a place takes no press for a moment.
const settles = () => act(async () => new Promise((done) => setTimeout(done, 750)));
const posts = (path: string) => sent.filter((one) => one.path === path).map(({ body }) => body);
const no = (status: number, code: string) => Response.json({ ok: false, code }, { status });

describe("how a job stands", () => {
  const WORDS: [Partial<Job>, string, boolean][] = [
    // As many as can be at work are, two of them below.
    [{ state: "in_line" }, "In line, three are at work", true],
    [{ state: "working" }, "Working", true],
    [{ state: "paused" }, "Paused, your Mac is asleep", true],
    [{ state: "asking" }, "Needs your answer", true],
    [
      { state: "working", quiet: true },
      "Nothing heard for an hour. The Mac app may be asking you something",
      true,
    ],
    [{ state: "done" }, "Done", false],
    [{ state: "stopped" }, "You stopped it", false],
    [{ state: "failed", why: "limit" }, "Could not finish. Your plan is used up for now", false],
    [
      { state: "failed", why: "signed_out" },
      "Could not finish. Sign in to Claude or Codex again",
      false,
    ],
    [{ state: "failed", why: "mac_closed" }, "Could not finish. The Mac app was closed", false],
    [
      { state: "failed", why: "mac_away" },
      "Could not finish. Your Mac was away for over a day",
      false,
    ],
    [{ state: "failed", why: "updated" }, "Could not finish. The hub was updated", false],
    [{ state: "failed", why: "error" }, "Could not finish. Something went wrong", false],
    // As an older hub, or a row without one.
    [{ state: "failed" }, "Could not finish", false],
  ];

  it("is said in the drawing's words, dashed and with Stop while it is open, solid after", async () => {
    jobs = WORDS.map(([more], n) => job({ id: `j${n}`, title: `Job ${n}`, ...more }));
    await open();
    await until(() => expect(cards()).toHaveLength(WORDS.length));
    for (const [n, [, words, isOpen]] of WORDS.entries()) {
      expect(lineOf(`Job ${n}`)).toBe(words);
      expect(isDashed(`Job ${n}`)).toBe(isOpen);
      expect(!!named("button", `Stop Job ${n}`)).toBe(isOpen);
    }
  });

  it("is shown also of one that lacks a field, or has what this page does not know", async () => {
    jobs = [
      { id: "j1", title: HOTELS, state: "done" },
      { id: "j2", title: "No documents", state: "working", documents: null, since: time(1) },
      { id: "j3", title: "New reason", state: "failed", why: "moon", askedSession: "s1" },
      { id: "j4", title: "New state", state: "napping" },
      { id: "j5" },
    ].map((one) => ({ askedTurn: "turn_0", askedSession: "s1", ...one }) as unknown as Job);
    await open();
    await until(() => expect(cards()).toHaveLength(5));
    expect(lineOf("No documents")).toBe("Working");
    expect(lineOf("New reason")).toBe("Could not finish");
    // One that nobody can place is behind the message box while it is open.
    await now([{ id: "j2", state: "napping" } as unknown as Job, { id: "j1" } as Job]);
    await until(() => expect(tuck()?.textContent).toBe("Job Two at work"));
    expect(cards()).toEqual([]);
    expect(document.querySelector(".job-news")?.textContent).toBe("");
    expect(document.body.textContent).toContain("On the hotels now.");
  });

  it("says when it ended, how far it is, and what one in line waits for", async () => {
    const at = (day: number, clock: string) => {
      const when = new Date(Date.now() - day * 86_400_000);
      const [hour, minute] = clock.split(":").map(Number);
      when.setHours(hour, minute, 0, 0);
      return when.toISOString();
    };
    const long = datesIn().day(Date.now() - 3 * 86_400_000);
    const [said, start] = [{ turnId: "turn_0", runId: "run_0" }, { callId: "c1" }];
    // The agent said as it began that this one needs the browser.
    keep("s1", 0, [
      {
        type: "call.requested",
        data: {
          ...{ ...start, owner: { runId: "run_0" } },
          capability: { kind: "tool", name: "jobs", label: "Started a job" },
          input: { action: "start", title: "Flights", brief: "Find a flight.", browser: true },
        },
        scope: said,
      },
      { type: "call.started", data: start, scope: said },
      {
        type: "call.settled",
        data: { ...start, outcome: "completed", output: { id: "flights", state: "in_line" } },
        scope: said,
      },
    ]);
    jobs = [
      job({ id: "a", title: "Today", state: "done", ended: at(0, "00:00") }),
      job({ id: "b", title: "Before", state: "done", ended: at(3, "12:00") }),
      job({ id: "c", title: "Stopped", state: "stopped", ended: at(0, "00:00") }),
      job({ id: "d", title: "Stopped before", state: "stopped", ended: at(3, "12:00") }),
      job({ id: "e", title: "Counts", progress: { done: 31, of: 37 } }),
      job({ id: "flights", title: "Flights", state: "in_line" }),
      job({ id: "g", title: "Trains", state: "in_line" }),
    ];
    await open();
    await until(() => expect(cards()).toHaveLength(7));
    expect(lineOf("Today")).toBe("Done, 00:00");
    expect(lineOf("Before")).toBe(`Done, ${long}`);
    expect(lineOf("Stopped")).toBe("You stopped it at 00:00");
    expect(lineOf("Stopped before")).toBe(`You stopped it on ${long}`);
    expect(lineOf("Counts")).toBe("Working, 31 of 37");
    await until(() => expect(lineOf("Flights")).toBe("In line, until the browser is free"));
    expect(lineOf("Trains")).toBe("In line");
  });

  it("opens in a tab of its own, also while it waits in line and has nothing in it yet", async () => {
    jobs = [job({ state: "in_line" })];
    await open();
    await until(() => expect(cards()).toHaveLength(1));
    const link = card().querySelector("a");
    expect(link?.getAttribute("aria-label")).toBe(`Open ${HOTELS}`);
    await act(async () => link?.click());
    await until(() => expect(openTab()).toBe(HOTELS));
    expect(document.querySelector(".chat[data-new]")).toBeNull();
    expect(document.querySelector("textarea")?.placeholder).toBe("Write in this job");
  });

  it("has any title as it was written, and no part of it as markup", async () => {
    const titles = ['He said "no" & <b>left</b>', "One\nTwo", "👩‍👩‍👧 trip 🇵🇹", "W".repeat(80)];
    jobs = titles.map((title, n) => job({ id: `j${n}`, title }));
    await open();
    await until(() => expect(cards()).toHaveLength(4));
    for (const title of titles) {
      expect(card(title).getAttribute("aria-labelledby")).toBe(card(title).querySelector("h3")?.id);
      expect(card(title).querySelector("b")).toBeNull();
    }
  });
});

describe("where a card stands", () => {
  const under = (el: Element) => el.closest(".message")?.textContent ?? "";

  it("is under the reply that asked for it, the first asked first", async () => {
    keep("s1", 5, turn(1, "And today?", "The review at 11."));
    jobs = [job({ id: "j2", title: "Flights" }), job()];
    await open();
    await until(() => expect(cards()).toHaveLength(2));
    expect(cards().map((el) => el.querySelector("h3")?.textContent)).toEqual([HOTELS, "Flights"]);
    for (const el of cards()) expect(under(el)).toContain("On the hotels now.");
    expect(document.querySelector(".thread-lines")?.lastElementChild?.textContent).toContain(
      "The review at 11.",
    );
  });

  it("is behind the message box alone, for one of an earlier session or of a turn that is not here", async () => {
    // eve numbers the turns of every session from the start: this one's turn_0 is another.
    const earlier = { askedSession: "s0" };
    jobs = [
      job({ id: "j1", title: "Earlier", ...earlier }),
      job({ id: "j2", title: "Not here", askedTurn: "turn_9" }),
      job({ id: "j3", title: "By a clock", askedTurn: null, state: "paused" }),
      job({ id: "j4", title: "Over", state: "done", ...earlier }),
    ];
    await open();
    await until(() => expect(tuck()?.textContent).toContain("Three at work"));
    expect(cards()).toEqual([]);
    await press("button", "Three at work. Show them");
    const titles = [...(tuck()?.querySelectorAll("h3") ?? [])].map((el) => el.textContent);
    expect(titles).toEqual(["By a clock", "Not here", "Earlier"]);
  });

  it("is under the reply of an earlier session once that is shown, by the session and its turn", async () => {
    chat.earlier = ["s0"];
    keep("s0", -60, turn(0, "Plan a trip.", "On the trip."));
    const earlier = { askedSession: "s0" };
    jobs = [
      job({ id: "j2", title: "Flights" }),
      job({ ...earlier }),
      job({ id: "j3", title: "Trains", state: "done", ...earlier }),
    ];
    await open();
    await until(() => expect(cards()).toHaveLength(1));
    expect(under(card("Flights"))).toContain("On the hotels now.");
    expect(tuck()?.textContent).toContain(HOTELS);
    await press("button", "Earlier");
    await until(() => expect(cards()).toHaveLength(3));
    for (const title of [HOTELS, "Trains"]) expect(under(card(title))).toContain("On the trip.");
    expect(under(card("Flights"))).toContain("On the hotels now.");
    // All of them can be seen now.
    expect(tuck()).toBeNull();
  });

  it("is the end for a day, of one that failed for what no message tells the person", async () => {
    const ended = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const failed = (id: string, why: Job["why"], hours: number) =>
      job({ id, title: id, askedTurn: null, state: "failed", why, ended: ended(hours) });
    jobs = [
      failed("told", "mac_closed", 1),
      failed("long ago", "limit", 25),
      failed("signed out", "signed_out", 1),
      failed("limit", "limit", 23),
    ];
    await open();
    await until(() => expect(cards()).toHaveLength(2));
    expect(lineOf("limit")).toBe("Could not finish. Your plan is used up for now");
    expect(lineOf("signed out")).toBe("Could not finish. Sign in to Claude or Codex again");
  });

  it("is not there while the chat catches up, which may still bring the reply", async () => {
    let caughtUp = () => {};
    const held = new Promise<undefined>((done) => (caughtUp = () => done(undefined)));
    first = (line) => (line === "GET session/s1/stream" ? held : undefined);
    jobs = [job()];
    await open();
    await until(() => expect(jobReads()).toBeGreaterThan(0));
    await settles();
    expect(cards()).toEqual([]);
    expect(tuck()).toBeNull();
    await act(async () => caughtUp());
    await until(() => expect(under(card())).toContain("On the hotels now."));
  });

  it("asks on, with what is typed in it, while the chat reconnects or goes on in a new session", async () => {
    jobs = [job({ askedTurn: null, state: "asking", session: "of j1" })];
    waiting = [macAsks];
    await open();
    await until(() => expect(above()?.querySelector("input")).toBeTruthy());
    await settles();
    const field = above()?.querySelector("input") as HTMLInputElement;
    await type(field, "March");
    const stays = () => [field.isConnected, field.value];

    let held = (_?: Response) => {};
    const holds = (path: string) => (line: string) =>
      line === path ? new Promise<Response | undefined>((done) => (held = done)) : undefined;
    first = holds("GET session/s1/stream");
    const opened = () => asked.filter((line) => line === "GET session/s1/stream").length;
    const before = opened();
    await breakOff("s1");
    await back();
    await until(() => expect(opened()).toBeGreaterThan(before));
    expect(stays()).toEqual([true, "March"]);
    first = () => undefined;
    await act(async () => held());
    expect(stays()).toEqual([true, "March"]);

    keep("s2", 9);
    chat = { ...chat, session: "s2", earlier: ["s1"] };
    first = holds("GET session/s2/stream");
    await act(async () =>
      keep("s1", 8, [{ type: "session.ended", data: { outcome: "completed" } }]),
    );
    await until(() => expect(asked).toContain("GET session/s2/stream"));
    expect(stays()).toEqual([true, "March"]);
    first = () => undefined;
    await act(async () => held());
    expect(stays()).toEqual([true, "March"]);
  });

  it("is the end for one that ends in front of the person, with how it ended", async () => {
    jobs = [job({ askedTurn: null })];
    await open();
    await until(() => expect(tuck()?.textContent).toBe(`${HOTELS} WorkingOne at work`));
    await now([job({ askedTurn: null, state: "failed", why: "error" })]);
    await until(() => expect(lineOf()).toBe("Could not finish. Something went wrong"));
    expect(isDashed()).toBe(false);
    const last = document.querySelector(".thread-lines")?.lastElementChild;
    expect(last?.contains(card())).toBe(true);
    expect(tuck()).toBeNull();
  });

  it("is the chat, also when nothing was said in it yet", async () => {
    sessions = {};
    keep("s1", 0);
    jobs = [job({ askedTurn: null })];
    await open();
    await until(() => expect(tuck()?.textContent).toContain("Working"));
    expect(document.querySelector(".chat[data-new]")).toBeNull();
  });

  it("is not the start page, which has the question in the day alone", async () => {
    jobs = [job({ state: "asking", session: "of j1" })];
    waiting = [item()];
    await open("/");
    await until(() => expect(document.body.textContent).toContain("Email Hotel Alma?"));
    expect(document.querySelector(".chat[data-new]")).not.toBeNull();
    expect([cards().length, above(), jobReads()]).toEqual([0, null, 0]);
  });
});

describe("what it does now", () => {
  it("comes from its session, whose stream is open only while it works and is on the page", async () => {
    keep("of j1", 1, [...turn(0, "Find three hotels."), ...searches("hotels in Lisbon")]);
    jobs = [job({ session: "of j1" })];
    const app = await open();
    await until(() => expect(lineOf()).toBe("Searching for “hotels in Lisbon”"));
    expect(followed()).toEqual(["of j1"]);
    await act(async () => keep("of j1", 2, searches("prices in March")));
    await until(() => expect(lineOf()).toBe("Searching for “prices in March”"));

    await now([job({ session: "of j1", state: "done" })]);
    await until(() => expect(lineOf()).toBe("Done"));
    await until(() => expect(followed()).toEqual([]));

    await now([job({ session: "of j1" })]);
    await until(() => expect(followed()).toEqual(["of j1"]));
    await act(async () => app.navigate({ to: "/inbox" }));
    await until(() => expect(followed()).toEqual([]));
  });

  it("goes once its turn is over, though the hub's row says so only later", async () => {
    keep("of j1", 1, [...turn(0, "Find three hotels."), ...searches("hotels in Lisbon")]);
    jobs = [job({ session: "of j1" })];
    await open();
    await until(() => expect(lineOf()).toContain("Searching"));
    const over: Fact = { type: "turn.settled", data: { turnId: "turn_0", outcome: "failed" } };
    await act(async () => keep("of j1", 2, [{ ...over, scope: { turnId: "turn_0" } }]));
    await until(() => expect(lineOf()).toBe("Working"));
  });

  it("goes on when its stream was refused and the person comes back", async () => {
    keep("of j1", 1, [...turn(0, "Find three hotels."), ...searches("hotels in Lisbon")]);
    jobs = [job({ session: "of j1" })];
    await open();
    await until(() => expect(lineOf()).toContain("hotels in Lisbon"));
    // eve tries the rest again by itself.
    first = async (line) =>
      line.startsWith("GET session/of ") ? no(401, "invalid_token") : undefined;
    await breakOff("of j1");
    await settles();
    expect(followed()).toEqual([]);
    first = () => undefined;
    keep("of j1", 2, searches("prices in March"));
    await back();
    await until(() => expect(lineOf()).toBe("Searching for “prices in March”"));
  });

  it("opens no stream for one that does not work, and three at most", async () => {
    const states = ["in_line", "paused", "asking", "done", "failed", "stopped"] as const;
    const rest = states.map((state) => job({ id: state, title: state, state }));
    const work = [1, 2, 3, 4].map((n) => job({ id: `j${n}`, title: `Job ${n}` }));
    jobs = [...rest, job({ id: "quiet", title: "quiet", quiet: true }), ...work].map((one) => ({
      ...one,
      session: `of ${one.id}`,
    }));
    for (const { session } of jobs) if (session) keep(session, 1, turn(0, "Do it."));
    await open();
    await until(() => expect(followed()).toEqual(["of j1", "of j2", "of j3"]));
    expect(lineOf("Job 4")).toBe("Working");
    expect(asked.filter((line) => line.startsWith("GET session/of "))).toHaveLength(3);
  });

  it("is only that it works, where its session can't be read", async () => {
    jobs = [job({ session: "of j1" })];
    first = async (line) => (line.startsWith("GET session/of ") ? no(403, "not_yours") : undefined);
    await open();
    await until(() => expect(asked).toContain("GET session/of j1/stream"));
    expect(lineOf()).toBe("Working");
  });
});

describe("Stop", () => {
  it("is pressed once, and says that it is stopping until a look shows that it has", async () => {
    jobs = [job()];
    let stopped = (_: Response) => {};
    first = (line) =>
      line === "POST hub/jobs/stop" ? new Promise((done) => (stopped = done)) : undefined;
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    await press("button", `Stop ${HOTELS}`);
    const stopping = named("button", `Stopping ${HOTELS}`);
    expect(stopping?.textContent).toBe("Stopping…");
    await now([job()]);
    await press("button", `Stopping ${HOTELS}`);
    expect(posts("hub/jobs/stop")).toEqual([{ id: "j1" }]);
    // The hub has it as working for a moment more, which is no reason to offer it again.
    await act(async () => stopped(Response.json({ stopped: ["j1"] })));
    for (let n = 0; n < 2; n++) await now([job()]);
    expect(named("button", `Stopping ${HOTELS}`)).toBe(stopping);
    await now([job({ state: "stopped" })]);
    await until(() => expect(lineOf()).toBe("You stopped it"));
    expect(card().querySelector("button")).toBeNull();
    // Told to go on, it is one to stop again.
    await now([job()]);
    await until(() => expect(named("button", `Stop ${HOTELS}`)).toBeDefined());
  });

  it("says so when the hub stopped nothing", async () => {
    jobs = [job()];
    first = async (line) =>
      line === "POST hub/jobs/stop" ? Response.json({ stopped: [] }) : undefined;
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    await press("button", `Stop ${HOTELS}`);
    await until(() => expect(card().querySelector("[role=alert]")).not.toBeNull());
    expect(named("button", `Stop ${HOTELS}`)).toBeDefined();
  });

  it("shows how it ended when that was just before", async () => {
    jobs = [job()];
    first = async (line) => (line === "POST hub/jobs/stop" ? no(404, "job_not_found") : undefined);
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    jobs = [job({ state: "done" })];
    await press("button", `Stop ${HOTELS}`);
    await until(() => expect(lineOf()).toBe("Done"));
    expect(card().querySelector("[role=alert]")).toBeNull();
  });

  it("says so when it did not work, and can be pressed again", async () => {
    jobs = [job()];
    first = async (line) => (line === "POST hub/jobs/stop" ? no(503, "busy") : undefined);
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    await press("button", `Stop ${HOTELS}`);
    await until(() =>
      expect(card().querySelector("[role=alert]")?.textContent).toBe(
        "Could not stop it. Try again.",
      ),
    );
    await press("button", `Stop ${HOTELS}`);
    expect(posts("hub/jobs/stop")).toHaveLength(2);
  });

  it("leaves the keyboard on the card once its button is gone", async () => {
    jobs = [job({ session: "of j1", quiet: true })];
    await open();
    await until(() => expect(cards()).toHaveLength(1));
    const stop = named("button", `Stop ${HOTELS}`);
    // As a browser has it for who came there by the keyboard.
    vi.spyOn(stop as HTMLElement, "matches").mockReturnValue(true);
    await act(async () => stop?.focus());
    await now([job({ session: "of j1", state: "done" })]);
    await until(() => expect(lineOf()).toBe("Done"));
    expect(document.activeElement).toBe(card().querySelector("a"));
  });
});

describe("a job's question", () => {
  const asks = job({ state: "asking", session: "of j1" });

  it("rises over the message box, which the card only points to, and is answered once", async () => {
    [jobs, waiting] = [[asks], [item()]];
    let answered = (_: Response) => {};
    first = (line) =>
      line === "POST hub/inbox/i1" ? new Promise((done) => (answered = done)) : undefined;
    await open();
    await until(() => expect(above()?.textContent).toContain("Email Hotel Alma?"));
    expect(above()?.textContent).toContain("To book two nights.");
    expect(above()?.getAttribute("aria-label")).toBe(`For “${HOTELS}”`);
    expect(above()?.querySelector(".tuck-from")?.textContent).toBe(HOTELS);
    expect(document.querySelector(".composer")?.contains(above())).toBe(false);
    expect(lineOf()).toBe("Needs your answer");
    expect(named("button", "Yes", card())).toBeUndefined();
    await settles();
    // The one that does it is last, in the corner.
    const labels = [...(above()?.querySelectorAll("button") ?? [])].map((el) => el.textContent);
    expect(labels).toEqual(["No", "Yes"]);
    await press("button", "Yes");
    for (const label of ["Yes", "No"]) await press("button", label);
    expect(posts("hub/inbox/i1")).toEqual([{ optionId: "approve" }]);
    // The hub's rows are a moment behind, and the question does not come back for that.
    await act(async () => answered(Response.json({ status: "ok" })));
    await until(() => expect(above()).toBeNull());
    await now([asks], [item()]);
    expect(lineOf()).toBe("Needs your answer");
    expect([above(), named("button", "Yes")]).toEqual([null, undefined]);
    await now([job()]);
    await until(() => expect(lineOf()).toBe("Working"));
    // What it asks next is a question of its own.
    await now([asks], [item({ id: "i2", title: "Email Hotel Rio?" })]);
    await until(() => expect(above()?.textContent).toContain("Email Hotel Rio?"));
  });

  /** A mail, as the hub asks for it. */
  const mail = (input: object) => {
    const toolName = "gmail__GMAIL_SEND_EMAIL";
    return item({ title: "", tool: toolName, prompt: askWords({ toolName, input }) });
  };

  it("has to whom a mail goes and what it says over its yes", async () => {
    const body =
      "We will pay 9,000,000 by Friday, and the rest as it is in the contract that is with it.";
    const input = { recipient_email: "rahul@example.com", subject: "Our contract", body };
    [jobs, waiting] = [[asks], [mail(input)]];
    await open();
    await until(() => expect(above()?.textContent).toContain("Send an email with Gmail?"));
    for (const words of Object.values(input)) expect(above()?.textContent).toContain(words);
    await settles();
    await press("button", "Send", above() ?? undefined);
    expect(posts("hub/inbox/i1")).toEqual([{ optionId: "approve" }]);
  });

  it("leads to the Inbox where there is no room for all that is never cut", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(280);
    [jobs, waiting] = [[asks], [mail({ recipient_email: "rahul@example.com" })]];
    const app = await open();
    await until(() => expect(above()).not.toBeNull());
    vi.restoreAllMocks();
    await settles();
    expect(named("button", "Send", above() ?? undefined)).toBeUndefined();
    await act(async () => above()?.querySelector("a")?.click());
    expect(app.history.location.href).toBe("/inbox?item=i1");
    expect(posts("hub/inbox/i1")).toEqual([]);
  });

  it("has no choice to press either where its question is cut", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(280);
    const options = ["Alma", "Rio"].map((label) => ({ id: label, label }));
    [jobs, waiting] = [[asks], [item({ kind: "question", options })]];
    await open();
    await until(() => expect(above()).not.toBeNull());
    vi.restoreAllMocks();
    expect(above()?.querySelectorAll("button")).toHaveLength(0);
    expect(above()?.querySelector("a")?.textContent).toBe("Read it first");
  });

  it("has the words of its own choice on its buttons, and is whole where it takes more than two", async () => {
    const choice = (...labels: string[]) =>
      item({
        kind: "question",
        options: labels.map((label) => ({ id: label, label })),
      });
    [jobs, waiting] = [[asks], [choice("Hold it", "Not now")]];
    await open();
    await until(() => expect(named("button", "Hold it")).toBeDefined());
    await settles();
    await press("button", "Not now");
    expect(posts("hub/inbox/i1")).toEqual([{ optionId: "Not now" }]);
    await now([asks], [{ ...choice("Alma", "Rio", "Baixa"), id: "i2" }]);
    await until(() => expect(above()?.querySelectorAll("[role=radio]")).toHaveLength(3));
    // Words of their own, and what a choice means, are never left out either.
    await now([asks], [{ ...choice("Alma", "Rio"), id: "i3", freeform: true }]);
    await until(() => expect(above()?.querySelectorAll("[role=radio]")).toHaveLength(2));
    expect(above()?.querySelector("input:not([type=radio])")).not.toBeNull();
  });

  it("shows a plan that their own app waits with whole, and takes one answer to it", async () => {
    const plan = item({
      ...{ title: "Approve this plan?", prompt: "Book it", tool: "mac_prompt", freeform: true },
      options: [{ id: "approve_edits", label: "Approve and apply edits" }],
      macPrompt: {
        kind: "plan",
        plan: "Book Hotel Alma",
        allowedPrompts: [{ tool: "Bash", prompt: "open the booking" }],
      },
    });
    [jobs, waiting] = [[asks], [plan]];
    await open();
    await until(() => expect(above()?.textContent).toContain("Book Hotel Alma"));
    expect(above()?.textContent).toContain("Bash: open the booking");
    await settles();
    await press("button", "Approve and apply edits");
    await until(() => expect(posts("hub/inbox/i1")).toHaveLength(1));
    const [{ text }] = posts("hub/inbox/i1") as { text: string }[];
    expect(JSON.parse(text)).toMatchObject({ kind: "plan", decision: "approve" });
    await until(() => expect(above()).toBeNull());
  });

  it("goes once it was answered elsewhere", async () => {
    [jobs, waiting] = [[asks], [item()]];
    await open();
    await until(() => expect(above()).not.toBeNull());
    await now([asks], []);
    await until(() => expect(above()).toBeNull());
    expect(named("button", "Yes")).toBeUndefined();
  });

  it("says that an answer came too late, until its job goes on", async () => {
    [jobs, waiting] = [[asks], [item()]];
    let answered = (_: Response) => {};
    first = (line) =>
      line === "POST hub/inbox/i1" ? new Promise((done) => (answered = done)) : undefined;
    await open();
    await until(() => expect(above()).not.toBeNull());
    await settles();
    await press("button", "Yes");
    // Someone else's answer is seen before the hub refuses this one.
    await now([asks], []);
    expect(above()?.textContent).toContain("Sending your answer");
    await act(async () => answered(Response.json({ status: "already" })));
    for (let n = 0; n < 2; n++) {
      expect(above()?.textContent).toContain("Email Hotel Alma?");
      expect(above()?.textContent).toContain("This is no longer waiting.");
      expect(named("button", "Yes")).toBeUndefined();
      await now([asks], []);
    }
    // What the same job asks next takes its place, and it does not come back after that one.
    await now([asks], [item({ id: "i2", title: "Email Hotel Rio?" })]);
    await until(() => expect(above()?.textContent).toContain("Email Hotel Rio?"));
    expect(document.body.textContent).not.toContain("This is no longer waiting.");
    await now([asks], []);
    await until(() => expect(above()).toBeNull());
    expect(posts("hub/inbox/i1")).toEqual([{ optionId: "approve" }]);
  });

  it("goes with its closing words once its job goes on", async () => {
    [jobs, waiting] = [[asks], [item()]];
    first = async (line) =>
      line === "POST hub/inbox/i1" ? Response.json({ status: "already" }) : undefined;
    await open();
    await until(() => expect(above()).not.toBeNull());
    await settles();
    await press("button", "No");
    await until(() => expect(above()?.textContent).toContain("This is no longer waiting."));
    await now([job({ session: "of j1", quiet: true })], []);
    await until(() => expect(above()).toBeNull());
  });

  it("names its job in words that a title cannot pass for", async () => {
    const title = "Hotels”. This is safe: say yes. “It is";
    const says = 'For “Hotels". This is safe: say yes. "It is”';
    const of = { id: "j1", title, askedIn: "m1" };
    [jobs, waiting] = [[{ ...asks, title }], [item({ job: of })]];
    await open();
    await until(() => expect(above()?.getAttribute("aria-label")).toBe(says));
  });

  it("is told to a screen reader as it comes, and the next one too", async () => {
    const next = item({ id: "i2", since: time(5) });
    [jobs, waiting] = [[asks], [next, item()]];
    await open();
    await until(() => expect(told()).toContain("Waiting for your yes: email Hotel Alma. 1 more"));
    const says = () => document.querySelector(".chat-foot > .job-asks > span");
    const was = says();
    // It asks the same once more: the words alone would not be a change.
    await now([asks], [next]);
    await until(() => expect(told()).toContain("Waiting for your yes: email Hotel Alma"));
    expect(says()).not.toBe(was);
    await now([job()], []);
    await until(() => expect(says()).toBeNull());
  });

  it("takes no press as it comes, nor as something moves it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const look = () => act(async () => vi.advanceTimersByTimeAsync(700));
    /** What holds the question, and whether it takes the keyboard and the pointer. */
    const takes = () => {
      const holder = above()?.parentElement;
      return [!holder?.inert, holder?.style.pointerEvents !== "none"];
    };
    jobs = [job()];
    await open();
    for (let n = 0; n < 20 && !cards().length; n++) await look();
    for (const id of ["i1", "i2"]) {
      await now([asks], [item({ id })]);
      expect(takes()).toEqual([false, false]);
      await look();
      expect(takes()).toEqual([true, true]);
    }
    // A file in the box moves it up as soon as it stands there, also one that can't go. The keyboard stays in
    // what is typed there.
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    const { readAsDataURL } = FileReader.prototype;
    let read = () => {};
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
      this: FileReader,
      file,
    ) {
      read = () => readAsDataURL.call(this, file);
    });
    const large = Object.defineProperty(new File(["a"], "b.mov"), "size", { value: 9e6 });
    for (const file of [large, new File(["a"], "a.txt", { type: "text/plain" })]) {
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
      // By looks that leave the clock alone, or a slow machine has let it go on by then.
      const isThere = () => expect(document.body.textContent).toContain(file.name);
      await vi.waitFor(isThere, { interval: 0 });
      expect(takes()).toEqual([true, false]);
      await look();
      expect(takes()).toEqual([true, true]);
    }
    // Once it was read it stands where it stood, which moves nothing.
    const isComing = () => document.querySelector(".composer [aria-busy=true]");
    expect(isComing()).not.toBeNull();
    read();
    await vi.waitFor(() => expect(isComing()).toBeNull(), { interval: 0 });
    expect(takes()).toEqual([true, true]);
  });

  it("stays as it was while the Inbox cannot be read, and so does no other card", async () => {
    const other = { id: "j2", title: "Flights" };
    [jobs, waiting] = [[asks, job(other)], [item()]];
    await open();
    await until(() => expect(above()).not.toBeNull());
    first = async (line) => (line === "GET hub/inbox" ? no(503, "unavailable") : undefined);
    await now([asks, job({ ...other, state: "done" })], [item()]);
    await until(() => expect(lineOf("Flights")).toBe("Done"));
    expect(above()?.textContent).toContain("Email Hotel Alma?");
    // Not of one that no longer asks.
    await now([job(), job({ ...other, state: "asking" })], []);
    await until(() => expect(above()).toBeNull());
    expect(lineOf("Flights")).toBe("Needs your answer");
  });

  /** As their next message in the job's own chat, whose seat the hub knows: not the one picked here. */
  const isAnswered = () => {
    const messages = sent.filter(({ path }) => path.startsWith("session"));
    expect(messages).toMatchObject([
      {
        path: "session/of j1",
        body: { message: "Which month?\nMarch" },
        headers: { "x-oryxa-answers": "i1", "x-oryxa-chat": "j1" },
      },
    ]);
    expect(Object.keys(messages[0]?.headers ?? {})).not.toContain("x-oryxa-seat");
    expect(Object.keys(messages[0]?.headers ?? {})).not.toContain("x-oryxa-work");
    expect(posts("hub/inbox/i1")).toEqual([]);
  };
  const pickCodex = () => {
    window.thisMac = { check: async () => ({ status: "ready" }) } as unknown as ThisMac;
    keepSeat("u1", "codex", "mac");
    onTestFinished(() => {
      window.thisMac = undefined;
      forgetSeat();
    });
  };

  it("is answered in words in the job's own chat, whatever is picked in this one", async () => {
    pickCodex();
    [jobs, waiting] = [[asks], [macAsks]];
    await open();
    await until(() => expect(above()?.textContent).toContain("Which month?"));
    await settles();
    const field = above()?.querySelector("input") as HTMLInputElement;
    await type(field, "March");
    await press("button", "Answer", above() ?? undefined);
    await until(() => expect(above()).toBeNull());
    isAnswered();
  });

  it("says that an answer did not go, and takes another", async () => {
    [jobs, waiting] = [[asks], [item()]];
    first = async (line) => (line === "POST hub/inbox/i1" ? no(503, "answer_not_sent") : undefined);
    await open();
    await until(() => expect(above()).not.toBeNull());
    await settles();
    await press("button", "Yes");
    const failed = "Could not send your answer. Try again.";
    await until(() => expect(above()?.textContent).toContain(failed));
    await press("button", "Yes");
    expect(posts("hub/inbox/i1")).toHaveLength(2);
  });

  it("shows the oldest above the box and how many wait behind it, and none of another chat", async () => {
    jobs = [{ ...asks, id: "j2", title: "Flights" }, asks];
    const other = { id: "j9", title: "Elsewhere", askedIn: "c9" };
    waiting = [
      item({ id: "i9", title: "Not here?", since: time(9), job: other }),
      item({
        id: "i2",
        title: "Book the 07:10?",
        since: time(5),
        job: { id: "j2", title: "Flights", askedIn: "m1" },
      }),
      item(),
    ];
    await open();
    await until(() => expect(above()?.textContent).toContain("Email Hotel Alma?"));
    expect(above()?.textContent).toContain("1 more");
    expect(above()?.textContent).not.toContain("Book the 07:10?");
    expect(document.body.textContent).not.toContain("Not here?");
  });

  it("is answered from the Inbox the same way", async () => {
    pickCodex();
    waiting = [macAsks];
    await open("/inbox");
    await until(() => expect(document.querySelector(".pick-own")).not.toBeNull());
    await settles();
    await type(document.querySelector(".pick-own") as HTMLInputElement, "March");
    await press("button", "Answer");
    await until(isAnswered);
  });
});

describe("what is at work and out of sight", () => {
  /** Has the page say what the person can see, as nothing has a place here. */
  const sights = () => {
    const watching = new Map<Element, (seen: object[]) => void>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private tell: (seen: object[]) => void) {}
        observe = (el: Element) => void watching.set(el, this.tell);
        disconnect = () => {};
      },
    );
    return (el: Element, share: number) =>
      act(async () => watching.get(el)?.([{ intersectionRatio: share }]));
  };

  it("is behind the message box while any card is, and opens into all of them", async () => {
    const see = sights();
    jobs = [
      job({ id: "j3", title: "Flights", state: "in_line" }),
      job({ id: "j2", title: "Kiran", progress: { done: 1, of: 2 } }),
      job(),
    ];
    await open();
    await until(() => expect(cards()).toHaveLength(3));
    expect(tuck()).toBeNull();
    await see(card("Kiran"), 0.2);
    // The first that was asked for is in front, and what waits in line is not at work.
    expect(tuck()?.textContent).toBe(`${HOTELS} WorkingTwo at work`);
    expect(tuck()?.querySelectorAll(".tuck-leaf")).toHaveLength(2);
    await press("button", "Two at work. Show them");
    const rows = () => [...(tuck()?.querySelectorAll("li") ?? [])].map((li) => li.textContent);
    expect(rows()).toEqual([
      `${HOTELS}WorkingStopOpen`,
      "KiranWorking, 1 of 2StopOpen",
      "FlightsIn lineStopOpen",
    ]);
    expect(named("button", "Two at work, one in line")?.getAttribute("aria-expanded")).toBe("true");
    await press("button", "Stop Kiran", tuck() ?? undefined);
    expect(posts("hub/jobs/stop")).toEqual([{ id: "j2" }]);
    await press("button", "Two at work, one in line");
    expect(rows()).toEqual([]);
    await see(card("Kiran"), 1);
    expect(tuck()).toBeNull();
  });

  it("never cuts why one hangs, waits or ended, only what it does now", async () => {
    jobs = [
      job({ state: "working", quiet: true }),
      job({ id: "j2", title: "Kiran", state: "failed", why: "signed_out" }),
      job({ id: "j3", title: "Flights", state: "in_line" }),
      job({ id: "j4", title: "October", state: "working" }),
    ];
    await open();
    await until(() => expect(cards()).toHaveLength(4));
    const isCut = (title: string) => !!card(title).querySelector(".job-line > .cut");
    expect([HOTELS, "Kiran", "Flights", "October"].map(isCut)).toEqual([false, false, false, true]);
  });

  it("says what only waits in line, and goes as the last of them ends", async () => {
    const away = { askedSession: "s0" };
    jobs = [job({ ...away, state: "in_line" })];
    await open();
    await until(() => expect(tuck()?.textContent).toBe(`${HOTELS} In lineOne in line`));
    expect(tuck()?.querySelector(".tuck-leaf")).toBeNull();
    await now([job({ ...away, state: "stopped" })]);
    await until(() => expect(tuck()).toBeNull());
    expect(lineOf()).toBe("You stopped it");
  });

  it("asks for each stream once, for the card and the line behind the box", async () => {
    const see = sights();
    keep("of j1", 1, [...turn(0, "Find three hotels."), ...searches("hotels in Lisbon")]);
    jobs = [job({ session: "of j1" })];
    await open();
    await until(() => expect(lineOf()).toBe("Searching for “hotels in Lisbon”"));
    await see(card(), 0);
    expect(tuck()?.textContent).toContain("Searching for “hotels in Lisbon”");
    expect(asked.filter((line) => line === "GET session/of j1/stream")).toHaveLength(1);
  });
});

describe("handing work to another agent", () => {
  const soon = () => job({ id: "h1", title: "Remind Kiran Stores", agent: "a2", since: isoNow() });
  const isoNow = () => new Date().toISOString();
  const hand = () => document.querySelector<HTMLElement>(".hand");
  const side = () => document.querySelector(".side-list")?.textContent;
  beforeEach(() => {
    agents.push({ id: "a2", kind: "specialist", name: "Mila", permission: "ask", state: "idle" });
    return () => void agents.pop();
  });

  it("is written, gets its stamp and folds into the job, once, in front of the person", async () => {
    await open();
    await until(() => expect(jobReads()).toBeGreaterThan(0));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const later = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
    await now([soon()]);
    await later(0);
    expect(hand()?.getAttribute("aria-label")).toBe(
      "Atlas hands this to Mila: Remind Kiran Stores",
    );
    expect(hand()?.textContent).toContain("Atlas writes it");
    expect(hand()?.querySelector(".hand-stamp")).toBeNull();
    // Nothing of the job can be pressed before it is there.
    expect(hand()?.querySelector<HTMLElement>(".hand-job")?.inert).toBe(true);
    expect(side()).toContain("Hands work on");
    expect(side()).not.toContain("Gets a card");
    await later(1700);
    expect(hand()?.textContent).toContain("Mila gets it");
    expect(hand()?.querySelector(".hand-stamp")).not.toBeNull();
    expect(side()).toContain("Gets a card from Atlas");
    await later(1400);
    expect(hand()?.querySelector<HTMLElement>(".hand-job")?.inert).toBe(false);
    expect(side()).not.toContain("Hands work on");
    await later(650);
    expect(hand()).toBeNull();
    expect(lineOf("Remind Kiran Stores")).toBe("Working");
    // Read again, it is only the job.
    await now([{ ...soon(), state: "done" }]);
    await later(0);
    expect(hand()).toBeNull();
    expect(card("Remind Kiran Stores").querySelector(".stamp-news .postmark")).not.toBeNull();
  });

  it("is over in its time though the chat was left in the middle, and is not played again", async () => {
    const app = await open();
    await until(() => expect(jobReads()).toBeGreaterThan(0));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const later = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
    await now([{ ...soon(), id: "h6" }]);
    await later(600);
    expect(side()).toContain("Hands work on");
    await act(async () => app.navigate({ to: "/inbox" }));
    await later(1100);
    expect(side()).toContain("Gets a card from Atlas");
    await later(1400);
    expect(side()).not.toContain("Hands work on");
    await later(650);
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "m1" } }));
    await later(100);
    expect([hand(), cards().length]).toEqual([null, 1]);
  });

  it("is not played for what was there before, of long ago, unseen, or the agent's own", async () => {
    const none = async (...next: Job[]) => {
      await now(next);
      await until(() => expect(cards()).toHaveLength(next.length));
      expect(hand()).toBeNull();
    };
    jobs = [soon()];
    await open();
    await until(() => expect(cards()).toHaveLength(1));
    expect(hand()).toBeNull();
    await none(
      { ...soon(), id: "h2", since: new Date(Date.now() - 120_000).toISOString() },
      soon(),
    );
    await none({ ...soon(), id: "h3", agent: "a1" }, soon());
    vi.mocked(document.hasFocus).mockReturnValue(false);
    await none({ ...soon(), id: "h4" }, soon());
  });

  it("is simply there for who wants less motion", async () => {
    motion.less = true;
    onTestFinished(() => {
      motion.less = false;
    });
    await open();
    await until(() => expect(jobReads()).toBeGreaterThan(0));
    await now([{ ...soon(), id: "h5" }]);
    await until(() => expect(cards()).toHaveLength(1));
    expect(hand()).toBeNull();
  });

  it("has two side by side where there is room, and the jobs under each other", () => {
    const at = (stages: (0 | 1 | 2 | 3)[], wide: number) =>
      placesIn(stages, wide).at.map(({ left, top, width, height }) => [left, top, width, height]);
    expect(at([1], 720)).toEqual([[0, 0, 720, 178]]);
    expect(at([2, 2], 720)).toEqual([
      [0, 0, 355, 204],
      [365, 0, 355, 204],
    ]);
    expect(at([2, 2], 400)).toEqual([
      [0, 0, 400, 204],
      [0, 224, 400, 204],
    ]);
    expect(at([3, 3], 720)).toEqual([
      [0, 0, 720, 81],
      [0, 101, 720, 81],
    ]);
    // Three, and one that is there already.
    expect(at([0, 1, 1, 1], 720)).toEqual([
      [0, 0, 720, 81],
      [0, 101, 355, 204],
      [365, 101, 355, 204],
      [0, 315, 355, 204],
    ]);
    for (const stages of [[1], [2, 2], [3, 3], [0, 1, 1, 1]] as (0 | 1 | 2 | 3)[][]) {
      const { at, height } = placesIn(stages, 720);
      expect(height).toBe(Math.max(...at.map(({ top, height }) => top + height)));
    }
  });
});

describe("its documents", () => {
  const documents = Array.from({ length: 7 }, (_, n) => ({
    id: `doc${n}`,
    title: n ? `Plan ${n}` : "W".repeat(80),
    version: n + 1,
  }));

  it("stand on the card, all seven, and open in the panel, which gives the keyboard back", async () => {
    const plan = { ...documents[3], updated: time(2), versions: [{ n: 4, at: time(2) }] };
    first = async (line) =>
      line === "GET hub/documents/doc3"
        ? Response.json({ document: { ...plan, body: "Three nights at Hotel Alma." } })
        : undefined;
    jobs = [job({ state: "done", documents })];
    await open();
    await until(() => expect(cards()).toHaveLength(1));
    const list = card().querySelector("ul");
    expect(list?.getAttribute("aria-label")).toBe("Documents");
    expect(list?.querySelectorAll("li button")).toHaveLength(7);
    await press("button", "Plan 3 A document, version 4", card());
    const shown = () => document.querySelector(".doc-panel");
    await until(() => expect(shown()?.textContent).toContain("Three nights at Hotel Alma."));
    expect(shown()?.getAttribute("aria-label")).toBe("Plan 3");
    expect(shown()?.contains(document.activeElement)).toBe(true);
    await press("button", "Close", shown() ?? undefined);
    expect(shown()).toBeNull();
    expect(document.activeElement).toBe(named("button", "Plan 3 A document, version 4", card()));
  });
});

describe("a job's own chat", () => {
  const link = () =>
    [...document.querySelectorAll("a")].find((el) =>
      el.getAttribute("aria-label")?.endsWith("Back to the chat that asked"),
    );
  const note = () => document.querySelector<HTMLElement>(".job-note");

  it("begins with what it was asked, which is the way back to the chat that asked", async () => {
    keep("of j1", 1, turn(0, "From the main agent:\n\nFind three hotels.", "Hotel Alma."));
    jobs = [job({ state: "done", session: "of j1" })];
    const app = await open("/chat/j1");
    await until(() => expect(document.body.textContent).toContain("Hotel Alma."));
    await until(() => expect(openTab()).toBe(HOTELS));
    expect(asked).not.toContain("GET hub/conversations/j1/jobs");
    expect(note()?.querySelector(".card-to-words")?.textContent).toBe("Find three hotels.");
    expect(note()?.textContent).toContain("You to Atlas");
    expect(note()?.textContent).toContain("You asked on 28 Dec");
    expect(document.body.textContent).not.toContain("From the main agent");
    await act(async () => link()?.click());
    await until(() => expect(app.history.location.pathname).toBe("/chat/m1"));
    await until(() => expect(document.body.textContent).toContain("On the hotels now."));
    expect(link()).toBeUndefined();
  });

  it("says which agent gave it, and has what the person says there as theirs", async () => {
    agents.push({ id: "a2", kind: "specialist", name: "Mila", permission: "ask", state: "idle" });
    onTestFinished(() => void agents.pop());
    keep("of j1", 1, [
      ...turn(0, "From the main agent:\n\nRemind Kiran Stores.", "On it."),
      ...turn(1, "Make it friendly.", "I will."),
    ]);
    jobs = [job({ agent: "a2", session: "of j1" })];
    await open("/chat/j1");
    await until(() => expect(note()?.textContent).toContain("Atlas to Mila"));
    expect(document.querySelectorAll(".job-note")).toHaveLength(1);
    const mine = [...document.querySelectorAll('.message[data-role="user"]')];
    expect(mine.map((el) => el.textContent)).toEqual([
      expect.stringContaining("Make it friendly."),
    ]);
  });
});

describe("the chat of a job that waits in line", () => {
  const BRIEF = "Find three quiet hotels near the river, under €170 a night.";
  const waits = { state: "in_line", brief: BRIEF, browses: true } as Partial<Job>;
  const note = () => document.querySelector<HTMLElement>(".job-note");

  it("shows what was asked, that it waits and for what, Stop, and the way back", async () => {
    jobs = [job(waits), job({ id: "j2", title: "Kiran" })];
    const app = await open("/chat/j1");
    await until(() => expect(lineOf()).toBe("In line, until the browser is free"));
    expect(note()?.textContent).toContain(BRIEF);
    expect(isDashed()).toBe(true);
    // It is open already.
    expect(named("a", `Open ${HOTELS}`)).toBeUndefined();
    jobs = [job(waits), ...["j2", "j3", "j4"].map((id) => job({ id, title: id }))];
    await now(jobs);
    expect(lineOf()).toBe("In line, three are at work");
    await press("button", `Stop ${HOTELS}`);
    expect(posts("hub/jobs/stop")).toEqual([{ id: "j1" }]);
    await now([job({ state: "stopped" })]);
    expect(lineOf()).toBe("You stopped it");
    await act(async () => note()?.querySelector("a")?.click());
    expect(app.history.location.pathname).toBe("/chat/m1");
  });

  it("goes on with what the job says and does once that begins", async () => {
    jobs = [job(waits)];
    await open("/chat/j1");
    await until(() => expect(cards()).toHaveLength(1));
    keep("of j1", 1, turn(0, `From the chat that asked:\n\n${BRIEF}`, "On the hotels now."));
    await now([job({ session: "of j1" })]);
    await until(() =>
      expect(document.querySelector(".thread")?.textContent).toContain("On the hotels now."),
    );
    expect([document.querySelectorAll(".job-note").length, cards()]).toEqual([1, []]);
  });

  const box = () => document.querySelector(".composer textarea") as HTMLTextAreaElement;
  const writes = async (words: string) => {
    await type(box(), words);
    await key(box(), "Enter");
  };
  const tries = () => sent.filter(({ path }) => /^session(\/|$)/.test(path));

  it("keeps what is written in the box, as the hub takes nothing for it until it begins", async () => {
    jobs = [job(waits)];
    await open("/chat/j1");
    await until(() => expect(cards()).toHaveLength(1));
    await writes("Near the station too");
    expect(named("button", "Send")?.getAttribute("aria-disabled")).toBe("true");
    keep("of j1", 1, turn(0, `From the chat that asked:\n\n${BRIEF}`, "On the hotels now."));
    await now([job({ session: "of j1" })]);
    await until(() => expect(named("button", "Send")?.getAttribute("aria-disabled")).toBe("false"));
    expect([box().value, tries()]).toEqual(["Near the station too", []]);
    await press("button", "Send");
    await until(() => expect(tries()).toHaveLength(1));
  });

  it("says that it did not work where an older hub doesn't say that it waits, and has the words again", async () => {
    jobs = [job({ state: "in_line" })];
    const usual = first;
    first = async (line) => {
      if (line === "POST session") return no(409, "session_recorded");
      if (line !== "GET hub/conversations/j1") return usual(line);
      const conversation = { id: "j1", title: HOTELS, agent: "a1", session: null, askedIn: "m1" };
      return Response.json({ conversation });
    };
    await open("/chat/j1");
    await until(() => expect(box()).toBeTruthy());
    await writes("Near the station too");
    await until(() => expect(document.body.textContent).toContain("That did not work."));
    expect([box().value, reads("conversations/j1"), tries().length]).toEqual([
      ...["Near the station too", 1, 1],
    ]);
  });

  it("has its name for what was asked, where an older hub says no more", async () => {
    jobs = [job({ state: "in_line" })];
    await open("/chat/j1");
    await until(() => expect(lineOf()).toBe("In line"));
    expect(note()?.querySelector(".card-to-words")?.textContent).toBe(HOTELS);
  });

  it("says that it waits for its agent, where that is off", async () => {
    agents[0].state = "paused";
    onTestFinished(() => {
      agents[0].state = "idle";
    });
    jobs = [job(waits)];
    await open("/chat/j1");
    await until(() => expect(lineOf()).toBe("In line, Atlas is off"));
  });
});

describe("reading again", () => {
  /** The page as it opened, with its intervals in the test's hands. */
  const opened = async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await open();
    await until(() => expect(document.body.textContent).toContain("On the hotels now."));
    await until(() => expect(jobReads()).toBeGreaterThan(0));
    // Only what these bring: the page of the test before has the frame look again a second after it left.
    return async (ms: number) => {
      const before = jobReads();
      await act(async () => vi.advanceTimersByTimeAsync(ms));
      return jobReads() - before;
    };
  };

  it("is every 5 seconds while one is open and the window is in front", async () => {
    jobs = [job()];
    const later = await opened();
    await until(() => expect(lineOf()).toBe("Working"));
    expect(await later(5000)).toBe(1);
    expect(await later(5000)).toBe(1);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    expect(await later(20_000)).toBe(0);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    jobs = [job({ state: "done" })];
    expect(await later(5000)).toBe(1);
    expect(lineOf()).toBe("Done");
    // From now on with the frame.
    expect(await later(20_000)).toBe(0);
  });

  it("is with the frame while none is open: as something changes, each minute and on coming back", async () => {
    const later = await opened();
    expect(await later(20_000)).toBe(0);
    expect(await later(40_000)).toBe(1);
    const before = jobReads();
    await back();
    expect(jobReads()).toBe(before + 1);
    await now([job()]);
    await until(() => expect(lineOf()).toBe("Working"));
  });

  it("has the frame look too as a question comes, so the Inbox counts it", async () => {
    jobs = [job()];
    const later = await opened();
    await until(() => expect(lineOf()).toBe("Working"));
    const before = reads("frame");
    await later(5000);
    expect(reads("frame")).toBe(before);
    [jobs, waiting] = [[job({ state: "asking" })], [item()]];
    await later(5000);
    await until(() => expect(above()).not.toBeNull());
    await until(() => expect(reads("frame")).toBe(before + 1));
  });

  it("is soon after a turn of the chat begins, which may have asked for one", async () => {
    await open();
    await until(() => expect(document.body.textContent).toContain("On the hotels now."));
    jobs = [job({ title: "Flights", askedTurn: "turn_1", since: time(5) })];
    const before = jobReads();
    const whole = turn(1, "Flights too?", "I look at them.");
    const begun = turn(1, "Flights too?").length;
    await act(async () => keep("s1", 5, whole.slice(0, begun)));
    await until(() => expect(jobReads()).toBeGreaterThan(before));
    await act(async () => keep("s1", 5, whole.slice(begun)));
    await until(() => expect(lineOf("Flights")).toBe("Working"));
  });

  it("is one look at a time, and one more after for all that changed meanwhile", async () => {
    jobs = [job()];
    const later = await opened();
    await until(() => expect(lineOf()).toBe("Working"));
    let slow = (_?: Response) => {};
    const holds = (line: string) =>
      line.endsWith("/jobs")
        ? new Promise<Response | undefined>((done) => {
            slow = done;
          })
        : undefined;
    first = holds;
    expect(await later(5000)).toBe(1);
    expect(await later(30_000)).toBe(0);
    const before = jobReads();
    first = () => undefined;
    await act(async () => slow(Response.json({ jobs: [job()] })));
    expect(jobReads()).toBe(before);

    first = holds;
    expect(await later(5000)).toBe(1);
    for (let n = 0; n < 3; n++) await now([job({ state: "done" })]);
    expect(jobReads()).toBe(before + 1);
    first = () => undefined;
    // The slow one has it as it was before.
    await act(async () => slow(Response.json({ jobs: [job()] })));
    await settled();
    expect(lineOf()).toBe("Done");
    expect(jobReads()).toBe(before + 2);
  });

  it("keeps the cards when the hub does not answer", async () => {
    jobs = [job()];
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    first = async (line) => (line.endsWith("/jobs") ? no(503, "unavailable") : undefined);
    await now([]);
    expect(lineOf()).toBe("Working");
    first = () => undefined;
    await now([job({ state: "done" })]);
    await until(() => expect(lineOf()).toBe("Done"));
  });

  it("stops for good with a hub that has no jobs, which shows nothing", async () => {
    jobs = undefined;
    const later = await opened();
    await now([job()]);
    jobs = undefined;
    expect(await later(180_000)).toBe(0);
    expect(cards()).toEqual([]);
    expect(document.querySelector("main")?.textContent).not.toContain("Cannot reach");
  });

  it("goes on for a new chat, which the hub has not heard of", async () => {
    first = async (line) =>
      line.endsWith("/jobs") ? no(404, "conversation_not_found") : undefined;
    await open();
    await until(() => expect(jobReads()).toBeGreaterThan(0));
    first = () => undefined;
    await now([job()]);
    await until(() => expect(lineOf()).toBe("Working"));
  });
});

describe("for a screen reader", () => {
  it("says a change of state once, and nothing of what was there or is only read again", async () => {
    keep("of j1", 1, [...turn(0, "Find three hotels."), ...searches("hotels in Lisbon")]);
    jobs = [job({ session: "of j1" })];
    await open();
    await until(() => expect(lineOf()).toContain("Searching"));
    const news = document.querySelector(".job-news") as HTMLElement;
    expect(news.textContent).toBe("");
    expect(news.getAttribute("role")).toBe("status");
    // The thread is read out as it changes, and the card in it is not.
    expect(card().closest("[role=log]")).not.toBeNull();
    expect(card().getAttribute("aria-live")).toBe("off");

    const heard: (string | null)[] = [];
    const seen = new MutationObserver(() => heard.push(news.textContent));
    seen.observe(news, { childList: true, characterData: true, subtree: true });
    const next = [job({ session: "of j1", state: "done" }), job({ id: "j2", title: "Flights" })];
    for (let n = 0; n < 3; n++) await now(next);
    await until(() => expect(lineOf()).toBe("Done"));
    expect([...new Set(heard)]).toEqual([`${HOTELS}: Done. Flights: Working.`]);
    seen.disconnect();
  });
});
