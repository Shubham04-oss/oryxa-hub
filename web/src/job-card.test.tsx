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
import { router } from "./router.tsx";
import { asMacApp, named, press, type } from "./test-kit.tsx";

vi.mock("./live-view.tsx", () => ({ default: () => null }));
/** What the Documents view was asked to open; unset where the panel has none. */
const panel = vi.hoisted(() => ({ opened: undefined as undefined | unknown[][] }));
vi.mock("./panel.tsx", async (original) => {
  const real = await original<typeof import("./panel.tsx")>();
  const openDocument = (...asked: unknown[]) => panel.opened?.push(asked);
  return {
    ...real,
    usePanel: () => ({ ...real.usePanel(), openDocument: panel.opened && openDocument }),
  };
});

type Fact = { type: string; data: object; scope?: object };
type Kept = { lines: string[]; readers: Set<ReadableStreamDefaultController<Uint8Array>> };
let sessions: Record<string, Kept>;
/** What the main chat asked for, as the hub has it; unset for an older hub. */
let jobs: Job[] | undefined;
let waiting: OpenItem[];
/** Every request, as "GET hub/inbox", and what those that are not reads brought. */
let asked: string[];
let sent: { path: string; body: unknown }[];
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

const chat = { id: "m1", title: "Main", agent: "a1", main: true, session: "s1", earlier: [] };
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
  if (/^(PUT|PATCH) /.test(line)) return { ok: true };
}

beforeEach(() => {
  forgetChats();
  sessionStorage.clear();
  localStorage.clear();
  [sessions, jobs, waiting, asked, sent] = [{}, [], [], [], []];
  first = () => undefined;
  panel.opened = undefined;
  keep("s1", 0, turn(0, "Compare three hotels.", "On the hotels now."));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://hub.test");
    const path = decodeURIComponent(url.pathname).replace("/eve/v1/", "");
    const line = `${init.method ?? "GET"} ${path}`;
    asked.push(line);
    if (init.method && init.method !== "GET")
      sent.push({ path, body: init.body && JSON.parse(String(init.body)) });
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
const jobReads = () => asked.filter((line) => line === "GET hub/conversations/m1/jobs").length;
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
    const earlier = { since: time(-60) };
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

  it("keeps one there that ends in front of the person, with how it ended", async () => {
    jobs = [job({ askedTurn: null })];
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    await now([job({ askedTurn: null, state: "failed", why: "limit" })]);
    await until(() => expect(lineOf()).toBe("Could not finish. Your plan is used up for now."));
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
  it("is pressed once, and says that it is stopping until the hub says so", async () => {
    jobs = [job()];
    let stopped = (_: Response) => {};
    first = (line) =>
      line === "POST hub/jobs/stop" ? new Promise((done) => (stopped = done)) : undefined;
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    await press("button", `Stop ${HOTELS}`);
    const stopping = named("button", `Stopping ${HOTELS}`);
    expect(stopping?.textContent).toBe("Stopping…");
    // Read again meanwhile, the hub still has it as working.
    await now([job()]);
    expect(named("button", `Stopping ${HOTELS}`)).toBe(stopping);
    await press("button", `Stopping ${HOTELS}`);
    expect(posts("hub/jobs/stop")).toEqual([{ id: "j1" }]);
    jobs = [job({ state: "stopped" })];
    await act(async () => stopped(Response.json({ stopped: ["j1"] })));
    await until(() => expect(lineOf()).toBe("Stopped"));
    expect(card().querySelector("button")).toBeNull();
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
  // One that takes a place takes no press for a moment.
  const settles = () => act(async () => new Promise((done) => setTimeout(done, 750)));

  it("stands on its card and above the message box, and is answered once in both", async () => {
    [jobs, waiting] = [[asks], [item()]];
    let answered = (_: Response) => {};
    first = (line) =>
      line === "POST hub/inbox/i1" ? new Promise((done) => (answered = done)) : undefined;
    await open();
    await until(() => expect(above()?.textContent).toContain("Email Hotel Alma?"));
    expect(card().textContent).toContain("To book two nights.");
    expect(above()?.getAttribute("aria-label")).toBe(HOTELS);
    expect(document.querySelector(".composer")?.contains(above())).toBe(false);
    await settles();
    await press("button", "Yes", card());
    // Pressed in one place, it waits in both.
    for (const place of [card(), above()] as HTMLElement[])
      for (const label of ["Yes", "No"]) await press("button", label, place);
    expect(posts("hub/inbox/i1")).toEqual([{ optionId: "approve" }]);
    // The hub's row is a moment behind its Inbox, and the question does not come back for that.
    await act(async () => answered(Response.json({ status: "ok" })));
    await until(() => expect(above()).toBeNull());
    expect(lineOf()).toBe("Working");
    expect(named("button", "Yes")).toBeUndefined();
    await now([job()]);
    await until(() => expect(lineOf()).toBe("Working"));
    // What it asks next is a question of its own.
    await now([asks], [item({ id: "i2", title: "Email Hotel Rio?" })]);
    await until(() => expect(above()?.textContent).toContain("Email Hotel Rio?"));
    expect(lineOf()).toBe("Needs your answer");
  });

  it("goes from both places once it was answered elsewhere", async () => {
    [jobs, waiting] = [[asks], [item()]];
    first = async (line) =>
      line === "POST hub/inbox/i1" ? Response.json({ status: "already" }) : undefined;
    await open();
    await until(() => expect(above()).not.toBeNull());
    await settles();
    await press("button", "No", above() ?? undefined);
    await until(() => expect(above()).toBeNull());
    expect(named("button", "Yes")).toBeUndefined();
    expect(posts("hub/inbox/i1")).toEqual([{ optionId: "deny" }]);
  });

  it("is answered in words through the hub, never by a message of this page's", async () => {
    [jobs, waiting] = [[asks], [macAsks]];
    await open();
    await until(() => expect(above()?.textContent).toContain("Which month?"));
    await settles();
    const field = above()?.querySelector("input") as HTMLInputElement;
    await type(field, "March");
    await press("button", "Answer", above() ?? undefined);
    await until(() => expect(above()).toBeNull());
    expect(posts("hub/inbox/i1")).toEqual([{ text: "Which month?\nMarch" }]);
    expect(sent.filter(({ path }) => path.startsWith("session"))).toEqual([]);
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
    await until(() => expect(posts("hub/inbox/i1")).toEqual([{ text: "Which month?\nMarch" }]));
    expect(sent.filter(({ path }) => path.startsWith("session"))).toEqual([]);
  });
});

describe("its documents", () => {
  const documents = Array.from({ length: 7 }, (_, n) => ({
    id: `doc${n}`,
    title: n ? `Plan ${n}` : "W".repeat(80),
    version: n + 1,
  }));

  it("stand on the card, all seven, and open beside the chat", async () => {
    panel.opened = [];
    jobs = [job({ state: "done", documents })];
    await open();
    await until(() => expect(cards()).toHaveLength(1));
    const list = card().querySelector("ul");
    expect(list?.getAttribute("aria-label")).toBe("Documents");
    expect(list?.querySelectorAll("li button")).toHaveLength(7);
    await press("button", "Plan 3", card());
    expect(panel.opened).toEqual([
      ["doc3", { title: "Plan 3", opener: named("button", "Plan 3", card()) }],
    ]);
  });

  it("are only named where nothing can open them yet", async () => {
    jobs = [job({ state: "done", documents })];
    await open();
    await until(() => expect(card().textContent).toContain("Plan 6"));
    expect(card().querySelector("ul button")).toBeNull();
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

  it("is with the frame while none is open", async () => {
    const later = await opened();
    expect(await later(20_000)).toBe(0);
    await now([job()]);
    await until(() => expect(lineOf()).toBe("Working"));
  });

  it("is soon after a turn of the chat begins, which may have asked for one", async () => {
    await open();
    await until(() => expect(document.body.textContent).toContain("On the hotels now."));
    jobs = [job({ title: "Flights", askedTurn: "turn_1", since: time(5) })];
    await act(async () => keep("s1", 5, turn(1, "Flights too?")));
    await until(() => expect(lineOf("Flights")).toBe("Working"));
  });

  it("keeps the cards when the hub does not answer, and never puts an older answer over a newer", async () => {
    jobs = [job()];
    await open();
    await until(() => expect(lineOf()).toBe("Working"));
    const late: ((is: Response) => void)[] = [];
    first = (line) =>
      line.endsWith("/jobs") ? new Promise((done) => void late.push(done)) : undefined;
    await now([job()]);
    await now([job()]);
    await act(async () => late[1](Response.json({ jobs: [job({ state: "done" })] })));
    await until(() => expect(lineOf()).toBe("Done"));
    await act(async () => late[0](Response.json({ jobs: [job()] })));
    expect(lineOf()).toBe("Done");
    first = async (line) => (line.endsWith("/jobs") ? no(503, "unavailable") : undefined);
    await now([]);
    expect(lineOf()).toBe("Done");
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
  const told = () => document.querySelector(".job-news")?.textContent;

  it("says a change of state once, and nothing of what was there or is only read again", async () => {
    keep("of j1", 1, [...turn(0, "Find three hotels."), ...searches("hotels in Lisbon")]);
    jobs = [job({ session: "of j1" })];
    await open();
    await until(() => expect(lineOf()).toContain("Searching"));
    expect(told()).toBe("");
    const news = document.querySelector(".job-news") as HTMLElement;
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
