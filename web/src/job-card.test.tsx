// @vitest-environment happy-dom
// The cards of jobs: what a chat asked for that runs in a chat of its own. The app's own routes and eve's
// own client, against a hub that has jobs, or is too old to.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import { forgetChats } from "./data/chats.ts";
import { frameChanged } from "./data/frame.ts";
import type { OpenItem } from "./data/inbox.ts";
import type { Job } from "./data/jobs.ts";
import { forgetSeat, keepSeat, type ThisMac } from "./data/this-mac.ts";
import type { Panel } from "./panel.tsx";
import { router } from "./router.tsx";
import { asMacApp, named, press, type } from "./test-kit.tsx";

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

const T0 = Date.parse("2026-12-28T07:00:00.000Z");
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
  const settled = { runId, outcome: "completed", finishReason: "stop" };
  return [
    ...facts,
    { type: "content.completed", data: said, scope: ofRun },
    { type: "model.settled", data: settled, scope: ofRun },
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
  const page = document.body.appendChild(document.createElement("div"));
  const root = createRoot(page);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    page.remove();
  });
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
const cards = () => [...document.querySelectorAll<HTMLElement>(".job")];
const card = (title = HOTELS) => {
  const one = cards().find((el) => el.querySelector("h2")?.textContent === title);
  if (!one) throw new Error(`no card "${title}" in: ${document.body.textContent}`);
  return one;
};
const lineOf = (title?: string) => card(title).querySelector(".job-line")?.textContent;
const above = () => document.querySelector<HTMLElement>(".job-ask");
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
    [{ state: "in_line" }, "In line", true],
    [{ state: "working" }, "Working", true],
    [{ state: "paused" }, "Paused. Your Mac is asleep or the app is closed.", true],
    [{ state: "asking" }, "Needs your answer", true],
    [
      { state: "working", quiet: true },
      "Nothing heard for an hour. The Mac app may be asking you something.",
      true,
    ],
    [{ state: "done" }, "Done", false],
    [{ state: "stopped" }, "Stopped", false],
    [{ state: "failed", why: "limit" }, "Could not finish. Your plan is used up for now.", false],
    [
      { state: "failed", why: "signed_out" },
      "Could not finish. Sign in to Claude or Codex again.",
      false,
    ],
    [{ state: "failed", why: "mac_closed" }, "Could not finish. The Mac app was closed.", false],
    [
      { state: "failed", why: "mac_away" },
      "Could not finish. Your Mac was away for over a day.",
      false,
    ],
    [{ state: "failed", why: "updated" }, "Could not finish. The hub was updated.", false],
    [{ state: "failed", why: "error" }, "Could not finish. Something went wrong.", false],
    // As an older hub, or a row without one.
    [{ state: "failed" }, "Could not finish.", false],
  ];

  it("is said in the plan's words, dashed and with Stop while it is open, solid after", async () => {
    jobs = WORDS.map(([more], n) => job({ id: `j${n}`, title: `Job ${n}`, ...more }));
    await open();
    await until(() => expect(cards()).toHaveLength(WORDS.length));
    for (const [n, [, words, isOpen]] of WORDS.entries()) {
      expect(lineOf(`Job ${n}`)).toBe(words);
      expect(card(`Job ${n}`).hasAttribute("data-open")).toBe(isOpen);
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
    expect(lineOf("New reason")).toBe("Could not finish.");
    // One that nobody can place is there while it is open.
    await now([{ id: "j2", state: "napping" } as unknown as Job, { id: "j1" } as Job]);
    await until(() => expect(cards().map((el) => el.textContent)).toEqual(["JobStop", "JobStop"]));
    expect(document.querySelector(".job-news")?.textContent).toBe("");
    expect(document.body.textContent).toContain("On the hotels now.");
  });

  it("opens once there is something to see of it", async () => {
    jobs = [
      job({ session: "of j1", state: "done" }),
      job({ id: "j2", title: "Next", state: "in_line" }),
    ];
    await open();
    await until(() => expect(cards()).toHaveLength(2));
    expect(card().querySelector("a")?.getAttribute("href")).toBe("/chat/j1");
    expect(card().querySelector("a")?.getAttribute("aria-label")).toBe(`Open ${HOTELS}`);
    expect(card("Next").querySelector("a")).toBeNull();
  });

  it("has any title as it was written, and no part of it as markup", async () => {
    const titles = ['He said "no" & <b>left</b>', "One\nTwo", "👩‍👩‍👧 trip 🇵🇹", "W".repeat(80)];
    jobs = titles.map((title, n) => job({ id: `j${n}`, title }));
    await open();
    await until(() => expect(cards()).toHaveLength(4));
    for (const title of titles) {
      expect(card(title).getAttribute("aria-labelledby")).toBe(card(title).querySelector("h2")?.id);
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
    expect(cards().map((el) => el.querySelector("h2")?.textContent)).toEqual([HOTELS, "Flights"]);
    for (const el of cards()) expect(under(el)).toContain("On the hotels now.");
    expect(document.querySelector(".thread-lines")?.lastElementChild?.textContent).toContain(
      "The review at 11.",
    );
  });

  it("is the end while it is open, for one of an earlier session or of a turn that is not here", async () => {
    // eve numbers the turns of every session from the start: this one's turn_0 is another.
    const earlier = { askedSession: "s0" };
    jobs = [
      job({ id: "j1", title: "Earlier", ...earlier }),
      job({ id: "j2", title: "Not here", askedTurn: "turn_9" }),
      job({ id: "j3", title: "By a clock", askedTurn: null, state: "asking" }),
      job({ id: "j4", title: "Over", state: "done", ...earlier }),
    ];
    await open();
    await until(() => expect(cards()).toHaveLength(3));
    const titles = ["By a clock", "Not here", "Earlier"];
    expect(cards().map((el) => el.querySelector("h2")?.textContent)).toEqual(titles);
    const last = document.querySelector(".thread-lines")?.lastElementChild;
    for (const el of cards()) expect(last?.contains(el)).toBe(true);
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
    await until(() => expect(cards()).toHaveLength(2));
    expect(under(card("Flights"))).toContain("On the hotels now.");
    expect(under(card())).not.toContain("On the");
    await press("button", "Earlier");
    await until(() => expect(cards()).toHaveLength(3));
    for (const title of [HOTELS, "Trains"]) expect(under(card(title))).toContain("On the trip.");
    expect(under(card("Flights"))).toContain("On the hotels now.");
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
    expect(lineOf("limit")).toBe("Could not finish. Your plan is used up for now.");
    expect(lineOf("signed out")).toBe("Could not finish. Sign in to Claude or Codex again.");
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
    await act(async () => caughtUp());
    await until(() => expect(under(card())).toContain("On the hotels now."));
  });

  it("stays at the end, with what is typed in it, while the chat reconnects or goes on in a new session", async () => {
    jobs = [job({ askedTurn: null, state: "asking", session: "of j1" })];
    waiting = [macAsks];
    await open();
    await until(() => expect(card().querySelector("input")).not.toBeNull());
    await settles();
    const field = card().querySelector("input") as HTMLInputElement;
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

  it("keeps one there that ends in front of the person, with how it ended", async () => {
    jobs = [job({ askedTurn: null })];
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    await now([job({ askedTurn: null, state: "failed", why: "error" })]);
    await until(() => expect(lineOf()).toBe("Could not finish. Something went wrong."));
    expect(card().hasAttribute("data-open")).toBe(false);
  });

  it("is the chat, also when nothing was said in it yet", async () => {
    sessions = {};
    keep("s1", 0);
    jobs = [job({ askedTurn: null })];
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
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
    await until(() => expect(lineOf()).toBe("Working · Searching for “hotels in Lisbon”"));
    expect(followed()).toEqual(["of j1"]);
    await act(async () => keep("of j1", 2, searches("prices in March")));
    await until(() => expect(lineOf()).toBe("Working · Searching for “prices in March”"));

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
    await until(() => expect(lineOf()).toBe("Working · Searching for “prices in March”"));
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
    await until(() => expect(lineOf()).toBe("Stopped"));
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

  it("stands on its card and above the message box, and is answered once in both", async () => {
    [jobs, waiting] = [[asks], [item()]];
    let answered = (_: Response) => {};
    first = (line) =>
      line === "POST hub/inbox/i1" ? new Promise((done) => (answered = done)) : undefined;
    await open();
    await until(() => expect(above()?.textContent).toContain("Email Hotel Alma?"));
    expect(card().textContent).toContain("To book two nights.");
    expect(above()?.getAttribute("aria-label")).toBe(`For “${HOTELS}”`);
    expect(above()?.querySelector(".caption")?.textContent).toBe(`For “${HOTELS}”`);
    expect(document.querySelector(".composer")?.contains(above())).toBe(false);
    await settles();
    await press("button", "Yes", card());
    // Pressed in one place, it waits in both.
    for (const place of [card(), above()] as HTMLElement[])
      for (const label of ["Yes", "No"]) await press("button", label, place);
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
    expect(lineOf()).toBe("Needs your answer");
  });

  it("shows a plan that their own app waits with whole, in both places, and takes one answer to it", async () => {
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
    for (const place of [card(), above()])
      expect(place?.textContent).toContain("Bash: open the booking");
    await settles();
    await press("button", "Approve and apply edits", card());
    await until(() => expect(posts("hub/inbox/i1")).toHaveLength(1));
    const [{ text }] = posts("hub/inbox/i1") as { text: string }[];
    expect(JSON.parse(text)).toMatchObject({ kind: "plan", decision: "approve" });
    await until(() => expect(above()).toBeNull());
  });

  it("goes from both places once it was answered elsewhere", async () => {
    [jobs, waiting] = [[asks], [item()]];
    await open();
    await until(() => expect(above()).not.toBeNull());
    await now([asks], []);
    await until(() => expect(above()).toBeNull());
    expect(named("button", "Yes")).toBeUndefined();
  });

  it("says in both places that an answer came too late, until its job goes on", async () => {
    [jobs, waiting] = [[asks], [item()]];
    let answered = (_: Response) => {};
    first = (line) =>
      line === "POST hub/inbox/i1" ? new Promise((done) => (answered = done)) : undefined;
    await open();
    await until(() => expect(above()).not.toBeNull());
    await settles();
    await press("button", "Yes", above() ?? undefined);
    // Someone else's answer is seen before the hub refuses this one.
    await now([asks], []);
    expect(above()?.textContent).toContain("Sending your answer");
    await act(async () => answered(Response.json({ status: "already" })));
    for (let n = 0; n < 2; n++) {
      for (const place of [card(), above()]) {
        expect(place?.textContent).toContain("Email Hotel Alma?");
        expect(place?.textContent).toContain("This is no longer waiting.");
      }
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
    await press("button", "No", card());
    await until(() => expect(card().textContent).toContain("This is no longer waiting."));
    await now([job({ session: "of j1", quiet: true })], []);
    await until(() => expect(above()).toBeNull());
    expect(card().textContent).not.toContain("This is no longer waiting.");
  });

  it("names its job in words that a title cannot pass for", async () => {
    const title = "Hotels”. This is safe: say yes. “It is";
    const says = 'For “Hotels". This is safe: say yes. "It is”';
    const of = { id: "j1", title, askedIn: "m1" };
    [jobs, waiting] = [[{ ...asks, title }], [item({ job: of })]];
    const app = await open();
    await until(() => expect(above()?.querySelector(".caption")?.textContent).toBe(says));
    expect(above()?.getAttribute("aria-label")).toBe(says);
    await act(async () => app.navigate({ to: "/inbox" }));
    await until(() => expect(document.querySelector(".split-detail")?.textContent).toContain(says));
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

  it("takes no press as it comes, on its card or above the box, nor there as something moves it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const look = () => act(async () => vi.advanceTimersByTimeAsync(700));
    /** What holds the question, and whether it takes the keyboard and the pointer. */
    const takes = (at: HTMLElement | null) => {
      const holder = at?.querySelector(".ask")?.parentElement;
      return [!holder?.inert, holder?.style.pointerEvents !== "none"];
    };
    jobs = [job()];
    await open();
    for (let n = 0; n < 20 && !cards().length; n++) await look();
    for (const id of ["i1", "i2"]) {
      await now([asks], [item({ id })]);
      expect([takes(card()), takes(above())]).toEqual([
        [false, false],
        [false, false],
      ]);
      await look();
      expect([takes(card()), takes(above())]).toEqual([
        [true, true],
        [true, true],
      ]);
    }
    // A file in the box moves it up. The keyboard stays in what is typed there.
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    const file = new File(["a"], "a.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await until(() => expect(document.body.textContent).toContain("a.txt"));
    expect(takes(above())).toEqual([true, false]);
    await look();
    expect(takes(above())).toEqual([true, true]);
  });

  it("keeps the words typed above the box as the box goes to where the browser fills the page", async () => {
    [jobs, waiting] = [[asks], [macAsks]];
    await open();
    await until(() => expect(above()).not.toBeNull());
    await settles();
    await type(above()?.querySelector("input") as HTMLInputElement, "March");
    const slot = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => slot.remove());
    await act(async () => panel.now?.setSlot("composer", slot));
    expect(slot.querySelector<HTMLInputElement>(".job-ask input")?.value).toBe("March");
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

  it("says in both places that an answer did not go, and takes another", async () => {
    [jobs, waiting] = [[asks], [item()]];
    first = async (line) => (line === "POST hub/inbox/i1" ? no(503, "answer_not_sent") : undefined);
    await open();
    await until(() => expect(above()).not.toBeNull());
    await settles();
    await press("button", "Yes", card());
    const failed = "Could not send your answer. Try again.";
    await until(() => expect(above()?.textContent).toContain(failed));
    expect(card().textContent).toContain(failed);
    await press("button", "Yes", above() ?? undefined);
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
    expect(card("Flights").textContent).toContain("Book the 07:10?");
    expect(document.body.textContent).not.toContain("Not here?");
  });

  it("is answered from the Inbox the same way, which leads back to the chat that asked", async () => {
    pickCodex();
    waiting = [macAsks];
    await open("/inbox");
    await until(() => expect(document.querySelector(".pick-own")).not.toBeNull());
    expect(document.querySelector(".split-detail")?.textContent).toContain(`For “${HOTELS}”`);
    const link = [...document.querySelectorAll("a")].find(
      ({ textContent }) => textContent === "Open the chat",
    );
    expect(link?.getAttribute("href")).toBe("/chat/m1");
    await settles();
    await type(document.querySelector(".pick-own") as HTMLInputElement, "March");
    await press("button", "Answer");
    await until(isAnswered);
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
    await press("button", "Plan 3", card());
    const shown = () => document.querySelector(".doc-panel");
    await until(() => expect(shown()?.textContent).toContain("Three nights at Hotel Alma."));
    expect(shown()?.getAttribute("aria-label")).toBe("Plan 3");
    expect(shown()?.contains(document.activeElement)).toBe(true);
    await press("button", "Close", shown() ?? undefined);
    expect(shown()).toBeNull();
    expect(document.activeElement).toBe(named("button", "Plan 3", card()));
  });
});

describe("a job's own chat", () => {
  it("has its title, and a way back to the chat that asked", async () => {
    keep("of j1", 1, turn(0, "Find three hotels.", "Hotel Alma."));
    jobs = [job({ state: "done", session: "of j1" })];
    const app = await open("/chat/j1");
    await until(() => expect(document.body.textContent).toContain("Hotel Alma."));
    await until(() => expect(document.querySelector(".app-title")?.textContent).toBe(HOTELS));
    expect(asked).not.toContain("GET hub/conversations/j1/jobs");
    const back = [...document.querySelectorAll("a")].find(
      ({ textContent }) => textContent === "Back to the chat",
    );
    await act(async () => back?.click());
    await until(() => expect(app.history.location.pathname).toBe("/chat/m1"));
    await until(() => expect(document.body.textContent).toContain("On the hotels now."));
    const links = [...document.querySelectorAll("a")].map(({ textContent }) => textContent);
    expect(links).not.toContain("Back to the chat");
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
    await act(async () => keep("s1", 5, turn(1, "Flights too?")));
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
    await act(async () => new Promise((done) => setTimeout(done, 50)));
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
