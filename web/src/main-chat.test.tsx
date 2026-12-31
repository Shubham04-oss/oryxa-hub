// @vitest-environment happy-dom
// The main chat: the one that is always there, over as many of eve's sessions as it takes. The app's own
// routes and eve's own client, against a hub that has it, or is too old to.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import { boxOf, forgetChats } from "./data/chats.ts";
import { router } from "./router.tsx";
import { asMacApp, key, named, press, type } from "./test-kit.tsx";

vi.mock("./live-view.tsx", () => ({ default: () => null }));

type Fact = { type: string; data: object; scope?: object };
type Line = { path: string; body?: Record<string, unknown>; headers: Headers };
/** One of eve's sessions: what it has written down, who reads along, and why it takes nothing more. */
type Kept = {
  facts: Fact[];
  readers: Set<ReadableStreamDefaultController<Uint8Array>>;
  over?: "session_stranded" | "session_not_active";
};

let sessions: Record<string, Kept>;
/** The main chat as the hub has it; unset for an older hub. */
let main: { id: string; session: string; earlier: string[] } | undefined;
/** Every request that is not a read. */
let sent: Line[];
/** What each session was given: `s1: words`, refused ones included. */
let said: string[];
/** The hub does not answer these. */
let down: (path: string) => boolean;
/** How far eve gets with a message that it takes. */
let hears: "answers" | "waits";
let unseen: object[];
let shared: boolean;

const encoder = new TextEncoder();
const at = "2026-12-28T07:46:38.800Z";
const lineOf = (fact: Fact) => encoder.encode(`${JSON.stringify({ at, facts: [fact] })}\n`);

/** One turn as eve writes it down; without a `reply` it still goes on. */
function turn(n: number, asked: readonly string[], reply?: string, ids = asked.map(() => "")) {
  const [turnId, runId] = [`turn_${n}`, `run_${n}`];
  const partId = `${runId}.0`;
  const [ofTurn, ofRun] = [{ turnId }, { turnId, runId }];
  const principal = { id: "u1", type: "user" };
  const source = { channel: "channel:eve" };
  const deliveries = ids.map((id, i) => id || `d${n}_${i}`);
  const [first] = deliveries;
  const facts: Fact[] = [
    ...deliveries.map((deliveryId) => ({
      type: "delivery.admitted",
      data: { deliveryId, principal, source },
    })),
    {
      type: "turn.started",
      data: { turnId, cause: { deliveryId: first }, follows: n ? `turn_${n - 1}` : null },
      scope: ofTurn,
    },
    ...asked.map((text, i) => ({
      type: "delivery.consumed",
      data: { deliveryId: deliveries[i], turnId, parts: [{ kind: "text", text }] },
      scope: ofTurn,
    })),
    { type: "model.requested", data: { runId, owner: { turnId } }, scope: ofRun },
    { type: "model.started", data: { runId, attempt: 0, modelId: "m" }, scope: ofRun },
  ];
  if (reply === undefined) return facts;
  return [
    ...facts,
    {
      type: "content.completed",
      data: { runId, partId, kind: "text", phase: "reply", value: reply },
      scope: ofRun,
    },
    {
      type: "model.settled",
      data: { runId, outcome: "completed", finishReason: "stop" },
      scope: ofRun,
    },
    {
      type: "turn.settled",
      data: { turnId, outcome: "completed", reply: [partId] },
      scope: ofTurn,
    },
    ...deliveries.map((deliveryId) => ({
      type: "delivery.settled",
      data: { deliveryId, turnId, outcome: "handled" },
    })),
  ];
}
const ENDED: Fact = { type: "session.ended", data: { outcome: "completed" } };

const keep = (id: string, facts: Fact[] = []) => {
  sessions[id] = { facts, readers: new Set() };
};
/** eve writes these down, and every page that reads along gets them. */
const writes = (id: string, facts: Fact[]) => {
  const { facts: all, readers } = sessions[id];
  all.push(...facts);
  for (const reader of readers) for (const fact of facts) reader.enqueue(lineOf(fact));
};

function stream(id: string, url: URL) {
  const session = sessions[id];
  const follows = url.searchParams.get("follow") !== "false";
  if (follows && session.over === "session_stranded")
    return Response.json({ ok: false, code: session.over, eveVersion: "1.18.0" }, { status: 409 });
  const from = Number(url.searchParams.get("startIndex") ?? 0);
  let mine: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      mine = controller;
      for (const fact of session.facts.slice(from)) controller.enqueue(lineOf(fact));
      if (follows) session.readers.add(controller);
      else controller.close();
    },
    cancel: () => void session.readers.delete(mine),
  });
  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "x-eve-session-id": id,
      "x-eve-stream-format": "ndjson",
      "x-eve-stream-tail-index": String(session.facts.length - 1),
      "x-eve-stream-version": "27",
    },
  });
}

/** What the hub does with a message to a session: eve refuses one that is over, and writes down the rest. */
function take(id: string, message: unknown) {
  const words = typeof message === "string" ? message : JSON.stringify(message);
  said.push(`${id}: ${words}`);
  const session = sessions[id];
  if (session.over) return Response.json({ ok: false, code: session.over }, { status: 409 });
  const deliveryId = `m${said.length}`;
  const n = session.facts.filter(({ type }) => type === "turn.started").length;
  const facts =
    hears === "answers"
      ? turn(n, [words], `Heard: ${words}`, [deliveryId])
      : turn(n, [words], undefined, [deliveryId]).slice(0, 1);
  setTimeout(() => writes(id, facts));
  return Response.json({ ok: true, sessionId: id, deliveryId });
}

const agents = [
  { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" },
  { id: "a2", kind: "specialist", name: "Scout", permission: "ask", state: "idle" },
];
const oneChat = () => ({ id: main?.id, title: "Hello", agent: "a1", main: true, ...main });
const other = { id: "c1", title: "Acme renewal", agent: "a1", lastActive: "2026-12-29T10:00:00Z" };

/** `POST main`, as the plan has it: a session that is over is followed by the next one, once. */
function mainChat(body: { over?: string } = {}) {
  if (!main) return undefined;
  if (body.over === main.session && sessions[main.session].over) {
    const next = `s${main.earlier.length + 2}`;
    keep(next, [{ type: "session.started", data: { runtime: { agent: "hub" } } }]);
    main = { ...main, session: next, earlier: [...main.earlier, main.session] };
  }
  return { conversation: { ...oneChat(), lastActive: at } };
}

function answer(path: string, method: string, body: Record<string, unknown> | undefined) {
  if (method === "POST" && path === "hub/main") return mainChat(body);
  if (method === "PUT" || method === "PATCH") return { ok: true };
  switch (path) {
    case "health":
      return { ok: true };
    case "auth/me":
      return { person: "u1", organization: { id: "o1", name: "Acme" }, role: "member" };
    case "hub/frame":
      return { displayName: "Ada", inboxCount: 0, unseen, ...(shared && { shared }) };
    case "hub/shared":
      return { chats: [] };
    case "hub/team/members":
      return {
        members: ["Ada", "Bo"].map((displayName, i) => ({
          ...{ id: `u${i + 1}`, displayName, title: "", email: null, role: "member" },
          ...{ timeZone: "", status: "active", joinedAt: at, removedAt: null },
        })),
      };
    case "hub/agents":
      return { agents };
    case "hub/profile":
      return { profile: { name: "", timeZone: "" } };
    case "hub/conversations":
      return { conversations: [other, ...(main ? [{ ...oneChat(), lastActive: at }] : [])] };
    case "hub/conversations/c1":
      return { conversation: { ...other, session: "c1s" } };
    case "hub/today":
      return { waiting: [], brief: null, failed: null, schedule: null, timeZone: "", finished: [] };
  }
  return main && path === `hub/conversations/${main.id}` ? { conversation: oneChat() } : undefined;
}

beforeEach(() => {
  forgetChats();
  sessionStorage.clear();
  localStorage.clear();
  [sent, said, unseen] = [[], [], []];
  sessions = {};
  keep("s1", turn(0, ["A train to Goa?"], "The 07:10."));
  keep("c1s", turn(0, ["The renewal?"], "Due in May."));
  main = { id: "m1", session: "s1", earlier: [] };
  down = () => false;
  hears = "answers";
  shared = false;
  vi.stubGlobal(
    "EventSource",
    class {
      close() {}
    },
  );
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://hub.test");
    const path = url.pathname.replace("/eve/v1/", "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") sent.push({ path, body, headers: new Headers(init.headers) });
    if (down(path)) throw new TypeError("Failed to fetch");
    const [, id, rest] = /^session(?:\/([\w-]+))?(\/stream)?$/.exec(path) ?? [];
    if (id && rest) return stream(id, url);
    if (id) return take(id, body.message);
    if (path === "session") {
      keep("new");
      return take("new", body.message);
    }
    const data = answer(path, method, body);
    return data
      ? Response.json(data)
      : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The app at `path`, for someone who is signed in. */
async function open(path: string) {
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
const start = () => document.querySelector(".chat[data-new]");
const box = () => document.querySelector(".composer textarea") as HTMLTextAreaElement;
const thread = () => document.querySelector(".thread")?.textContent ?? "";
/** The person's own words in the chat, each once. */
const mine = () =>
  [...document.querySelectorAll(".thread .message-mine")].map(({ textContent }) => textContent);
const asked = (path: string) => sent.filter((one) => one.path === path).map(({ body }) => body);
const until = (check: () => void) => vi.waitFor(check);
const reads = (words: string) => until(() => expect(thread()).toContain(words));
const write = async (words: string) => {
  await until(() => expect(box()).not.toBeNull());
  await type(box(), words);
  await key(box(), "Enter");
};
const never = () => {
  for (const words of ["can’t continue", "has ended"])
    expect(document.querySelector("main")?.textContent).not.toContain(words);
};

describe("the start page", () => {
  it("is the main chat's own box, and its first message goes there and opens it", async () => {
    const app = await open("/");
    await until(() => expect(start()).not.toBeNull());
    // As the Mac app's Quick ask looks for it.
    expect(app.history.location.pathname).toBe("/chat/m1");
    expect(start()?.querySelector(".composer textarea")).toBe(box());
    expect(box().disabled).toBe(false);
    expect(document.querySelector("h1")?.textContent).toBe("What do you need?");
    expect(document.querySelector(".your-day")).not.toBeNull();
    expect(document.body.textContent).not.toContain("The 07:10.");
    const field = box();
    await write("Move lunch.");
    await reads("Heard: Move lunch.");
    expect(start()).toBeNull();
    expect(document.querySelector(".your-day")).toBeNull();
    expect(mine()).toEqual(["A train to Goa?", "Move lunch."]);
    expect(said).toEqual(["s1: Move lunch."]);
    expect(app.history.location.href).toBe("/chat/m1");
    expect(box()).toBe(field);
    expect(field.value).toBe("");
  });

  it("takes a message at once, and sends it when the chat has been read", async () => {
    let let_: () => void = () => {};
    const gate = new Promise<void>((done) => {
      let_ = done;
    });
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).includes("/session/s1/stream")) await gate;
      return usual(url, init);
    });
    await open("/");
    await write("Move lunch.");
    expect(mine()).toEqual(["Move lunch."]);
    expect(said).toEqual([]);
    let_();
    await reads("Heard: Move lunch.");
    expect(mine()).toEqual(["A train to Goa?", "Move lunch."]);
    expect(said).toEqual(["s1: Move lunch."]);
  });

  it("does not count what has come in the main chat as looked at", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const at = "2026-12-30T09:00:00.000Z";
    unseen = [
      {
        ...{ conversationId: "m1", agent: "a1", name: "Main", turn: "turn_0", at },
        ...{ failed: false, long: false },
      },
    ];
    const app = await open("/");
    await until(() => expect(start()).not.toBeNull());
    await until(() => expect(document.querySelector(".session-dot")).not.toBeNull());
    expect(asked("hub/conversations/m1/seen")).toEqual([]);
    // Nor with Settings open over it.
    await act(async () => app.navigate({ to: "/settings" }));
    expect(asked("hub/conversations/m1/seen")).toEqual([]);
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "m1" } }));
    await reads("The 07:10.");
    expect(asked("hub/conversations/m1/seen")).toEqual([{ at }]);
    expect(document.querySelector(".session-dot")).toBeNull();
  });

  it("begins a chat of its own, as before, where the hub has no main chat", async () => {
    main = undefined;
    const app = await open("/");
    await until(() => expect(start()).not.toBeNull());
    const { pathname } = app.history.location;
    expect(pathname).toMatch(/^\/chat\/[0-9a-f-]{36}$/);
    await write("Hello");
    await reads("Heard: Hello");
    expect(said).toEqual(["new: Hello"]);
    const [begun] = sent.filter(({ path }) => path === "session");
    expect(begun.headers.get("x-oryxa-chat")).toBe(pathname.replace("/chat/", ""));
    expect(document.body.textContent).not.toContain("Main chat");
  });

  it("says that the hub cannot be reached, and begins no other chat in its place", async () => {
    down = (path) => path === "hub/main";
    const app = await open("/");
    await until(() =>
      expect(document.querySelector("main")?.textContent).toContain("Cannot reach the hub."),
    );
    expect(box()).toBeNull();
    down = () => false;
    await press("button", "Try again", document.querySelector("main") as Element);
    await until(() => expect(start()).not.toBeNull());
    expect(app.history.location.pathname).toBe("/chat/m1");
  });
});

describe("among the other chats", () => {
  it("stands first, as Main chat, though another was written in since", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    const list = document.querySelector(".sessions") as HTMLElement;
    const titles = [...list.querySelectorAll(".session-title")].map((e) => e.textContent);
    expect(titles).toEqual(["Main chat", "Acme renewal"]);
    // Above the days, which fold.
    expect(list.querySelector("section")?.textContent).not.toContain("Main chat");
    expect(document.querySelector(".app-title")?.textContent).toBe("Main chat");
  });

  it("New chat begins a separate one", async () => {
    const app = await open("/chat/m1");
    await reads("The 07:10.");
    await act(async () => document.querySelector<HTMLElement>(".new-chat")?.click());
    expect(app.history.location.pathname).toMatch(/^\/chat\/[0-9a-f-]{36}$/);
    await write("A big topic");
    await reads("Heard: A big topic");
    expect(said).toEqual(["new: A big topic"]);
  });

  it("cannot be shared", async () => {
    shared = true;
    const app = await open("/chat/m1");
    await reads("The 07:10.");
    expect(named("button", "Invite a teammate")).toBeUndefined();
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "c1" } }));
    await reads("Due in May.");
    expect(named("button", "Invite a teammate")).toBeDefined();
  });
});

describe("when eve takes nothing more in its session", () => {
  it.each(["session_stranded", "session_not_active"] as const)(
    "a message refused with %s goes once, in the next one",
    async (over) => {
      await open("/chat/m1");
      await reads("The 07:10.");
      const field = box();
      await act(async () => field.focus());
      sessions.s1.over = over;
      await write("And back?");
      await reads("Heard: And back?");
      expect(said).toEqual(["s1: And back?", "s2: And back?"]);
      expect(asked("hub/main")).toEqual([{ over: "s1" }]);
      // One chat all along: what was said before stays, and so do the box and the keyboard.
      expect(mine()).toEqual(["A train to Goa?", "And back?"]);
      expect(thread()).toContain("The 07:10.");
      expect([box(), document.activeElement, field.value]).toEqual([field, field, ""]);
      never();
      // It is the hub's to note, and the next one goes there straight away.
      expect(sent.some(({ path, body }) => path === "hub/conversations/m1" && body?.session)).toBe(
        false,
      );
      await write("Book it.");
      await reads("Heard: Book it.");
      expect(said.slice(2)).toEqual(["s2: Book it."]);
      expect(mine()).toEqual(["A train to Goa?", "And back?", "Book it."]);
    },
  );

  it("goes on by itself as it is opened, showing what was said last", async () => {
    sessions.s1.over = "session_stranded";
    await open("/chat/m1");
    await reads("The 07:10.");
    await until(() => expect(asked("hub/main")).toEqual([{ over: "s1" }]));
    never();
    await write("And back?");
    await reads("Heard: And back?");
    expect(said).toEqual(["s2: And back?"]);
  });

  it("two messages go on in their order", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    sessions.s1.over = "session_not_active";
    await write("One");
    await write("Two");
    await reads("Heard: Two");
    expect(said.filter((one) => one.startsWith("s2"))).toEqual(["s2: One", "s2: Two"]);
    expect(mine()).toEqual(["A train to Goa?", "One", "Two"]);
    expect(asked("hub/main")).toEqual([{ over: "s1" }]);
  });

  it("has the words in the box again when the hub cannot begin the next one", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    sessions.s1.over = "session_not_active";
    down = (path) => path === "hub/main";
    await write("And back?");
    const foot = () => document.querySelector(".chat-foot")?.textContent;
    await until(() => expect(foot()).toContain("Cannot reach your agent."));
    expect(box().value).toBe("And back?");
    never();
    down = () => false;
    await press("button", "Try again", document.querySelector(".chat-foot") as Element);
    await reads("Heard: And back?");
    expect(said.filter((one) => one.startsWith("s2"))).toEqual(["s2: And back?"]);
    expect([box().value, foot()?.includes("Cannot reach")]).toEqual(["", false]);
  });

  it("goes on in the same one when the hub says that it still works", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    sessions.s1.over = "session_not_active";
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/hub/main")) sessions.s1.over = undefined;
      return usual(url, init);
    });
    await write("And back?");
    await reads("Heard: And back?");
    expect(said).toEqual(["s1: And back?", "s1: And back?"]);
    expect(mine()).toEqual(["A train to Goa?", "And back?"]);
    never();
  });

  it("asks the hub no more than once when the next one is refused as well", async () => {
    sessions.s1.over = "session_stranded";
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const response = await usual(url, init);
      for (const id of Object.keys(sessions)) sessions[id].over = "session_stranded";
      return response;
    });
    await open("/chat/m1");
    await until(() =>
      expect(document.querySelector(".chat-foot")?.textContent).toContain(
        "Cannot reach your agent.",
      ),
    );
    await act(() => new Promise((done) => setTimeout(done, 100)));
    expect(asked("hub/main")).toEqual([{ over: "s1" }]);
    never();
  });

  it("follows another window into the next one, with what was said there", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    // The other window had the hub begin it.
    keep("s2", turn(0, ["From the other window"], "Said there."));
    main = { id: "m1", session: "s2", earlier: ["s1"] };
    sessions.s1.over = "session_not_active";
    writes("s1", [ENDED]);
    await reads("Said there.");
    expect(asked("hub/main")).toEqual([{ over: "s1" }]);
    expect(Object.keys(sessions).sort()).toEqual(["c1s", "s1", "s2"]);
    expect(mine()).toEqual(["A train to Goa?", "From the other window"]);
    await write("And here");
    await reads("Heard: And here");
    expect(said).toEqual(["s2: And here"]);
  });

  it.each([
    ["as eve notes that", [{ deliveryId: "m1", outcome: "failed" }]],
    ["though eve had no time to note that", []],
  ])("gives back what the last one took in and nobody heard, %s", async (_, settled) => {
    await open("/chat/m1");
    await reads("The 07:10.");
    hears = "waits";
    await write("Book it.");
    await until(() => expect(sessions.s1.facts.at(-1)?.type).toBe("delivery.admitted"));
    sessions.s1.over = "session_not_active";
    writes("s1", [...settled.map((data) => ({ type: "delivery.settled", data })), ENDED]);
    await until(() => expect(box().value).toBe("Book it."));
    expect(mine()).toEqual(["A train to Goa?"]);
    expect(said).toEqual(["s1: Book it."]);
  });

  it.each([
    ["was heard there, is not said again", true, ""],
    ["was not heard there, is in the box", false, "Book it."],
  ] as const)("what %s, for one who comes back later", async (_, isHeard, left) => {
    const app = await open("/chat/m1");
    await reads("The 07:10.");
    hears = "waits";
    await write("Book it.");
    await until(() => expect(boxOf("u1", "m1", false).now().out[0]?.deliveryId).toBeDefined());
    await act(async () => app.navigate({ to: "/inbox" }));
    if (isHeard) writes("s1", turn(1, ["Book it."], "Booked.", ["m1"]).slice(1));
    // The hub went on without them, for a reminder.
    keep("s2", turn(0, [], "Call Priya.", ["r1"]));
    main = { id: "m1", session: "s2", earlier: ["s1"] };
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "m1" } }));
    await reads("Call Priya.");
    await until(() => expect(boxOf("u1", "m1", false).now().out).toEqual([]));
    expect([mine(), box().value]).toEqual([[], left]);
    expect(said).toEqual(["s1: Book it."]);
  });
});

describe("what the hub begins in it", () => {
  it("shows without a reload", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    writes("s1", turn(1, [], "Call Priya.", ["r1"]));
    await reads("Call Priya.");
    expect(said).toEqual([]);
  });

  it("is never shown as the person's words, though theirs in the middle of it are", async () => {
    const handed = "From a job of theirs: “Three hotels in Lisbon” is done.\n\nHotel Alma, €140.";
    await open("/chat/m1");
    await reads("The 07:10.");
    writes("s1", turn(1, [handed, "And Porto?"], "Hotel Alma is the best."));
    await reads("Hotel Alma is the best.");
    expect(mine()).toEqual(["A train to Goa?", "And Porto?"]);
    expect(thread()).not.toContain("From a job of theirs");
  });
});

describe("Earlier", () => {
  // The list of chats has a day of that name.
  const earlier = () =>
    named("button", "Earlier", document.querySelector(".thread") as HTMLElement);
  beforeEach(() => {
    keep("s0", turn(0, ["The first thing?"], "Said first."));
    keep("s00", turn(0, ["The very first?"], "Said before all."));
    main = { id: "m1", session: "s1", earlier: ["s00", "s0"] };
  });

  it("reads the session before, one at a time, to look at only", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    expect(mine()).toEqual(["A train to Goa?"]);
    const above = document.querySelector(".thread-lines")?.firstElementChild;
    expect(above?.firstElementChild).toBe(earlier());
    // All of it at once is nothing for a screen reader to read out.
    expect(above?.getAttribute("aria-live")).toBe("off");
    await press("button", "Earlier", document.querySelector(".thread") as HTMLElement);
    await reads("Said first.");
    expect(mine()).toEqual(["The first thing?", "A train to Goa?"]);
    await press("button", "Earlier", document.querySelector(".thread") as HTMLElement);
    await reads("Said before all.");
    expect(mine()).toEqual(["The very first?", "The first thing?", "A train to Goa?"]);
    await until(() => expect(earlier()).toBeUndefined());
    expect(sent.filter(({ path }) => path.startsWith("session"))).toEqual([]);
  });

  it("still has the cards of what its replies gave: a document and a file", async () => {
    const ofRun = { turnId: "turn_0", runId: "run_0" };
    const gave = (callId: string, name: string, output: object): Fact[] => {
      const capability = { kind: "tool", name, label: name };
      const facts: [string, object][] = [
        ["call.requested", { owner: { runId: "run_0" }, capability, input: {} }],
        ["call.started", {}],
        ["call.settled", { outcome: "completed", output }],
      ];
      return facts.map(([type, data]) => ({ type, data: { callId, ...data }, scope: ofRun }));
    };
    const file = { path: "/workspace/fares.xlsx", name: "fares.xlsx", size: 9, sha256: "a" };
    const calls = [
      ...gave("c1", "document", { id: "d1", title: "Three trains", version: 2 }),
      ...gave("c2", "share_file", file),
    ];
    keep("s0", turn(0, ["The first thing?"], "Said first.").toSpliced(-3, 0, ...calls));
    await open("/chat/m1");
    await reads("The 07:10.");
    await press("button", "Earlier", document.querySelector(".thread") as HTMLElement);
    await reads("Said first.");
    const cards = [...document.querySelectorAll(".thread-earlier .ask")];
    expect(cards.map((card) => card.querySelector("h2")?.textContent)).toEqual([
      "Three trains",
      "fares.xlsx",
    ]);
    expect(cards[0].textContent).toContain("Version 2");
  });

  it("can be tried again when it did not load", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      String(url).includes("/session/s0/")
        ? Response.json({ ok: false, code: "forbidden" }, { status: 403 })
        : usual(url, init),
    );
    await press("button", "Earlier", document.querySelector(".thread") as HTMLElement);
    await reads("Could not load it. Try again.");
    vi.stubGlobal("fetch", usual);
    await press("button", "Earlier", document.querySelector(".thread") as HTMLElement);
    await reads("Said first.");
    expect(thread()).not.toContain("Could not load it.");
  });

  it("is open where nothing was said yet since: it is the same chat", async () => {
    keep("s1", [{ type: "session.started", data: { runtime: { agent: "hub" } } }]);
    await open("/chat/m1");
    await reads("Said first.");
    expect(start()).toBeNull();
    expect(mine()).toEqual(["The first thing?"]);
    expect(earlier()).toBeDefined();
  });
});
