// @vitest-environment happy-dom
// The main chat: the one that is always there, over as many of eve's sessions as it takes. The app's own
// routes and eve's own client, against a hub that has it, or is too old to.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import { askMain } from "./data/ask.ts";
import { boxOf, forgetChats } from "./data/chats.ts";
import { keepSeat, keptLikes, type ThisMac } from "./data/this-mac.ts";
import { router } from "./router.tsx";
import { asMacApp, key, named, openTab, pickSeat, place, press, type } from "./test-kit.tsx";

vi.mock("./live-view.tsx", () => ({ default: () => null }));

type Fact = { type: string; data: object; scope?: object };
type Line = { path: string; body?: Record<string, unknown>; headers: Headers };
/** One of eve's sessions: what it has written down, who reads along, and why it takes nothing more. */
type Kept = {
  facts: Fact[];
  readers: Set<ReadableStreamDefaultController<Uint8Array>>;
  over?: "session_stranded" | "session_not_active" | "agent_paused";
};

let sessions: Record<string, Kept>;
/** The main chat as the hub has it; unset for an older hub. */
let main: { id: string; session: string; earlier: string[] } | undefined;
/** The chat `c1` where it works for a shared one, as the hub has it; unset, it is any other. */
let side: { session: string; past: string[] } | undefined;
/** The hub cannot begin the next session of that one now. */
let isSideStuck: boolean;
/** Every request that is not a read. */
let sent: Line[];
/** What each session was given: `s1: words`, refused ones included. */
let said: string[];
/** The hub does not answer these. */
let down: (path: string) => boolean;
/** How far eve gets with a message that it takes. */
let hears: "answers" | "waits";
let unseen: object[];
/** What waits in the Inbox. */
let waiting: object[];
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
  const isHeard = hears === "answers";
  setTimeout(() => {
    const n = session.facts.filter(({ type }) => type === "turn.started").length;
    const facts = turn(n, [words], isHeard ? `Heard: ${words}` : undefined, [deliveryId]);
    writes(id, isHeard ? facts : facts.slice(0, 1));
  });
  return Response.json({ ok: true, sessionId: id, deliveryId });
}

/** What eve does with the answer to a question. */
function settle(id: string) {
  said.push(`${id}: an answer`);
  setTimeout(() =>
    writes(id, [
      { type: "interaction.settled", data: { interactionId: "q1", outcome: "accepted" } },
      ...turn(1, [], "Monday it is.", ["q"]),
    ]),
  );
  return Response.json({ ok: true, sessionId: id, deliveryId: `m${said.length}` });
}

const ready = { job: "", instructions: "", permission: "ask", state: "idle" };
const agents = [
  { id: "a1", kind: "main", name: "Main", ...ready },
  { id: "a2", kind: "specialist", name: "Scout", ...ready },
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

/**
 * Read, one that works for a shared chat goes on in the next session too, and says so by another name. Where the
 * hub cannot begin that now, it still gives the chat, with the session that it has.
 */
function sideNow() {
  if (side && sessions[side.session].over && !isSideStuck) {
    const past = [...side.past, side.session];
    side = { session: `c1s${past.length + 1}`, past };
    keep(side.session);
  }
  return side;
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
    case "hub/inbox":
      return { open: waiting, decided: [] };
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
      return {
        profile: {
          ...{ name: "", timeZone: "", workStart: "", workEnd: "" },
          ...{ quietStart: "", quietEnd: "" },
        },
      };
    case "hub/conversations":
      return { conversations: [other, ...(main ? [{ ...oneChat(), lastActive: at }] : [])] };
    case "hub/conversations/c1":
      return { conversation: { ...other, session: "c1s", ...sideNow() } };
    case "hub/today":
      return { waiting: [], brief: null, failed: null, schedule: null, timeZone: "", finished: [] };
  }
  return main && path === `hub/conversations/${main.id}` ? { conversation: oneChat() } : undefined;
}

beforeEach(() => {
  forgetChats();
  sessionStorage.clear();
  localStorage.clear();
  [sent, said, unseen, waiting] = [[], [], [], []];
  sessions = {};
  keep("s1", turn(0, ["A train to Goa?"], "The 07:10."));
  keep("c1s", turn(0, ["The renewal?"], "Due in May."));
  main = { id: "m1", session: "s1", earlier: [] };
  side = undefined;
  isSideStuck = false;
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
    if (id) return body.message === undefined ? settle(id) : take(id, body.message);
    if (path === "session") {
      keep("new");
      return take("new", body.message);
    }
    const data = answer(path, method, body);
    const code = `${path.startsWith("hub/shared/") ? "shared_chat" : "conversation"}_not_found`;
    return data ? Response.json(data) : Response.json({ ok: false, code }, { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The hub hears these, and its answer is held back until what this gives is called. */
function holds(path: string, method = "GET") {
  let let_ = () => {};
  const gate = new Promise<void>((done) => {
    let_ = done;
  });
  const usual = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const response = await usual(url, init);
    if (String(url).includes(path) && (init?.method ?? "GET") === method) await gate;
    return response;
  });
  return let_;
}
/** Long enough for a page to have gone on, were it not to wait. */
const aWhile = () => act(() => new Promise((done) => setTimeout(done, 100)));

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
const start = () => document.querySelector(".chat[data-new]");
const box = () => document.querySelector(".composer textarea") as HTMLTextAreaElement;
const thread = () => document.querySelector(".thread")?.textContent ?? "";
/** The person's own words in the chat, each once. */
const mine = () =>
  [...document.querySelectorAll(".thread .message-mine")].map(({ textContent }) => textContent);
const asked = (path: string) => sent.filter((one) => one.path === path).map(({ body }) => body);
const until = (check: () => void) => vi.waitFor(check, 3000);
const reads = (words: string) => until(() => expect(thread()).toContain(words));
const write = async (words: string) => {
  await until(() => expect(box()).not.toBeNull());
  await type(box(), words);
  await key(box(), "Enter");
};
const never = () => {
  for (const words of ["can’t continue", "has ended"])
    expect(document.body.textContent).not.toContain(words);
};

describe("whom the box writes to", () => {
  const rows = () =>
    [...document.querySelectorAll("[role=menuitemradio]")].map((row) => row.textContent);
  const inBox = (name: string) => press("button", name, document.querySelector(".box") as Element);
  /** The chat of each message, by the hub's own mark, and what was said. */
  const messages = () =>
    sent
      .filter(({ path }) => path.startsWith("session"))
      .map(({ body, headers }) => [headers.get("x-oryxa-chat"), body?.message]);

  it("Home can write to another agent, in a chat of their own that opens with it", async () => {
    const app = await open("/");
    await until(() => expect(start()).not.toBeNull());
    await inBox("Atlas");
    expect(rows()).toEqual(["Atlas", "Scout"]);
    await press("menuitemradio", "Scout");
    expect(app.history.location.pathname).toBe("/chat/m1");
    expect(named("button", "Scout", document.querySelector(".box") as Element)).toBeDefined();
    await write("Three hotels in Lisbon");
    await reads("Heard: Three hotels in Lisbon");
    const id = app.history.location.pathname.slice("/chat/".length);
    expect(id).not.toBe("m1");
    expect(messages()).toEqual([[id, "Three hotels in Lisbon"]]);
    expect(asked(`hub/conversations/${id}`)[0]).toMatchObject({ agent: "a2" });
    // Settled with that: it now shows who it is.
    await inBox("Scout");
    expect(rows()).toEqual([]);
  });

  it("a new chat is with the one whose stamp is pressed, and keeps what is typed", async () => {
    const app = await open("/chat/c1");
    await reads("Due in May.");
    await press("button", "New chat");
    await type(box(), "Flights");
    expect(document.querySelector("h1")?.textContent).toBe("What should Atlas do?");
    const at = app.history.location.pathname;
    await press("button", "Scout");
    expect(document.querySelector("h1")?.textContent).toBe("What should Scout do?");
    expect([app.history.location.pathname, box().value]).toEqual([at, "Flights"]);
    // A way to begin takes the place of what is typed, and is not sent by itself.
    await press("button", "What can you do?");
    expect([box().value, document.activeElement, messages()]).toEqual([
      "What can you do?",
      box(),
      [],
    ]);
    await key(box(), "Enter");
    await reads("Heard: What can you do?");
    expect(asked(`hub${at.replace("/chat", "/conversations")}`)[0]).toMatchObject({ agent: "a2" });
  });

  it("the model and the effort that were picked go with a message, the other app's never", async () => {
    window.thisMac = {
      check: async () => ({ status: "ready" }),
      models: async () => [
        { id: "opus", name: "Opus 5.6", efforts: ["low", "high"] },
        { id: "haiku", name: "Haiku 5.5", efforts: [] },
      ],
    } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);
    const likes = { claude: { model: "opus", effort: "high" }, codex: { effort: "low" } };
    keepSeat("u1", "claude", "cloud", undefined, likes);
    await open("/chat/c1");
    await reads("Due in May.");
    const last = () => {
      const { headers } = sent.findLast(({ path }) => path.startsWith("session")) as Line;
      return ["seat", "model", "effort"].map((what) => headers.get(`x-oryxa-${what}`));
    };
    await write("One");
    await reads("Heard: One");
    expect(last()).toEqual(["claude", "opus", "high"]);
    await pickSeat(document, "Claude, Opus 5.6, High effort", "Claude");
    await press("radio", "Haiku 5.5");
    await write("Two");
    await reads("Heard: Two");
    expect(last()).toEqual(["claude", "haiku", null]);
    await pickSeat(document, "Claude, Haiku 5.5", "Codex");
    await write("Three");
    await reads("Heard: Three");
    expect(last()).toEqual(["codex", null, "low"]);
    await pickSeat(document, "Codex, Opus 5.6, Low effort", "Our cloud");
    await write("Four");
    await reads("Heard: Four");
    expect(last()).toEqual([null, null, null]);
    expect(keptLikes("u1")).toEqual({ ...likes, claude: { model: "haiku", effort: "high" } });
  });
});

describe("asked from elsewhere", () => {
  it("Search gives it the words, from the start page and with it open, and it sends them", async () => {
    const app = await open("/");
    await until(() => expect(start()).not.toBeNull());
    for (const words of ["Where is my passport?", "And Bo’s?"]) {
      await act(async () => void dispatchEvent(new Event("oryxa-hub:search")));
      const field = document.querySelector(".find-field") as HTMLInputElement;
      await type(field, words);
      await key(field, "Enter");
      await reads(`Heard: ${words}`);
      expect(app.history.location.href).toBe("/chat/m1");
    }
    expect(said).toEqual(["s1: Where is my passport?", "s1: And Bo’s?"]);
    expect(mine()).toEqual(["A train to Goa?", "Where is my passport?", "And Bo’s?"]);
    expect(box().value).toBe("");
  });

  it("the small window under the menu bar says it to the one they picked, by itself", async () => {
    window.thisMac = { browser: {} } as unknown as ThisMac;
    onTestFinished(() => {
      window.thisMac = undefined;
    });
    const likes = { claude: { model: "opus", effort: "high" }, codex: { effort: "low" } };
    keepSeat("u1", "claude", "mac", undefined, likes);
    expect(await askMain("u1", "Move lunch.")).toBe("m1");
    expect(said).toEqual(["s1: Move lunch."]);
    expect(sent.map(({ path }) => path)).toEqual([
      "hub/main",
      "hub/conversations/m1",
      "session/s1",
    ]);
    const headers = sent.at(-1)?.headers;
    expect(
      ["chat", "seat", "work", "model", "effort"].map((name) => headers?.get(`x-oryxa-${name}`)),
    ).toEqual(["m1", "claude", "mac", "opus", "high"]);
    // eve writes it down a moment later.
    await aWhile();
  });

  it("tells the hub of one they had picked that is offered no more, and of no place to work", async () => {
    window.thisMac = { browser: {} } as unknown as ThisMac;
    onTestFinished(() => {
      window.thisMac = undefined;
    });
    keepSeat("u1", "opencode" as never, "mac");
    await askMain("u1", "Move lunch.");
    const headers = sent.at(-1)?.headers;
    expect(headers?.get("x-oryxa-seat")).toBe("opencode");
    expect(headers?.get("x-oryxa-work")).toBeNull();
    await aWhile();
  });

  it.each(["session_stranded", "session_not_active"] as const)(
    "goes on in the next session where eve refuses this one with %s, and once",
    async (over) => {
      sessions.s1.over = over;
      expect(await askMain("u1", "Move lunch.")).toBe("m1");
      expect(said).toEqual(["s1: Move lunch.", "s2: Move lunch."]);
      sessions.s2.over = "agent_paused";
      await expect(askMain("u1", "And dinner.")).rejects.toMatchObject({ code: "agent_paused" });
      expect(said).toHaveLength(3);
      await aWhile();
    },
  );

  it("begins a chat where the hub has no main one", async () => {
    main = undefined;
    const id = await askMain("u1", "Move lunch.");
    expect(sent.at(-2)?.path).toBe(`hub/conversations/${id}`);
    expect(said).toEqual(["new: Move lunch."]);
    expect(sent.at(-1)?.headers.get("x-oryxa-seat")).toBeNull();
    await aWhile();
  });
});

describe("the place in the chat", () => {
  it("is the newest once they say something, and is theirs as long as only others do", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    const list = document.querySelector(".thread") as HTMLElement;
    list.scrollTop = -900;
    writes("s1", turn(1, [], "Call Priya.", ["r1"]));
    await reads("Call Priya.");
    expect(list.scrollTop).toBe(-900);
    // It goes on below, which its foot says.
    await act(async () => void list.dispatchEvent(new Event("scroll")));
    expect(list.style.getPropertyValue("--fade-foot")).toBe("36px");
    await write("And Porto?");
    await until(() => expect(list.scrollTop).toBe(0));
    await reads("And Porto?");
  });
});

describe("the start page", () => {
  it("is the main chat's own box, and its first message goes there and opens it", async () => {
    const app = await open("/");
    await until(() => expect(start()).not.toBeNull());
    // As the Mac app's Quick ask looks for it.
    expect(app.history.location.pathname).toBe("/chat/m1");
    expect(document.querySelector(".box")?.contains(box())).toBe(true);
    expect(box().disabled).toBe(false);
    expect(box().placeholder).toBe("What do you need?");
    expect(document.querySelector("h1")?.textContent).toContain("Nothing needs you.");
    expect(document.body.textContent).not.toContain("The 07:10.");
    const field = box();
    await write("Move lunch.");
    await reads("Heard: Move lunch.");
    expect(start()).toBeNull();
    expect(document.querySelector("h1")?.textContent).toBe("Chat");
    expect(mine()).toEqual(["A train to Goa?", "Move lunch."]);
    expect(said).toEqual(["s1: Move lunch."]);
    expect(app.history.location.href).toBe("/chat/m1");
    expect(box()).toBe(field);
    expect(field.value).toBe("");
  });

  it("takes a message at once, and sends it when the chat has been read", async () => {
    const let_ = holds("/session/s1/stream");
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
    const agents = () => document.querySelector("[aria-label=Agents]")?.textContent;
    await until(() => expect(agents()).toContain("Finished"));
    expect(asked("hub/conversations/m1/seen")).toEqual([]);
    // Nor with Settings open over it.
    await act(async () => app.navigate({ to: "/settings" }));
    expect(asked("hub/conversations/m1/seen")).toEqual([]);
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "m1" } }));
    await reads("The 07:10.");
    expect(asked("hub/conversations/m1/seen")).toEqual([{ at }]);
    expect(agents()).not.toContain("Finished");
  });

  it("nor a reply that ends behind it", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    // What was looked at is remembered from one test to the next, by the chat's id.
    main = { id: "m2", session: "s1", earlier: [] };
    await open("/");
    await until(() => expect(start()).not.toBeNull());
    await until(() => expect(sessions.s1.readers.size).toBe(1));
    await act(async () => writes("s1", turn(1, [], "Call Priya.", ["r1"])));
    await aWhile();
    expect(asked("hub/conversations/m2/seen")).toEqual([]);
    // In front of them it is.
    await write("Done.");
    await reads("Heard: Done.");
    await until(() => expect(asked("hub/conversations/m2/seen")).toEqual([{ at }]));
  });

  it("opens the chat for an answer to what it asks too", async () => {
    const options = ["Monday", "Tuesday"].map((label) => ({ id: label, label }));
    const request = { kind: "question", prompt: "Which day?", options, display: "select" };
    const asks = { interactionId: "q1", subject: { turnId: "turn_0" }, request };
    writes("s1", [{ type: "interaction.opened", data: asks }]);
    const app = await open("/");
    await until(() => expect(document.body.textContent).toContain("Which day?"));
    expect(start()).not.toBeNull();
    await act(async () => document.querySelector<HTMLElement>("[role=radio]")?.click());
    await press("button", "Answer");
    await reads("Monday it is.");
    expect(said).toEqual(["s1: an answer"]);
    expect([start(), app.history.location.href]).toEqual([null, "/chat/m1"]);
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
  it("stands first, by its agent's name, though another was written in since", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    // Its tab says whose chat it is.
    expect(openTab()).toBe("Atlas");
    await press("button", "Chats");
    const list = document.querySelector(".chats-list") as HTMLElement;
    const groups = [...list.querySelectorAll("section")].map((el) => [
      el.getAttribute("aria-label"),
      ...[...el.querySelectorAll(".chat-row-words")].map(({ textContent }) => textContent),
    ]);
    expect(groups).toEqual([["Always here", "AtlasYour one long chat"]]);
    await press("button", "Show separate chats");
    expect(list.textContent).toContain("Acme renewal");
  });

  it("New chat begins a separate one", async () => {
    const app = await open("/chat/m1");
    await reads("The 07:10.");
    await press("button", "New chat");
    expect(app.history.location.pathname).toMatch(/^\/chat\/[0-9a-f-]{36}$/);
    await write("A big topic");
    await reads("Heard: A big topic");
    expect(said).toEqual(["new: A big topic"]);
  });

  it.each([
    ["/an/old/link", "This page does not exist."],
    ["/shared/5e0b8f1c-0000-4000-8000-000000000000", "You are not in this chat."],
  ])("New chat at %s begins a separate one too", async (path, says) => {
    shared = true;
    const app = await open(path);
    await until(() => expect(document.querySelector("main")?.textContent).toContain(says));
    await press("button", "New chat", document.querySelector("main") as Element);
    expect(app.history.location.href).toMatch(/^\/chat\/[0-9a-f-]{36}$/);
    expect(start()).not.toBeNull();
  });

  it("the main agent's row opens it, and another agent's begins a chat with that one", async () => {
    const app = await open("/chat/c1");
    await reads("Due in May.");
    const side = document.querySelector("nav") as HTMLElement;
    await press("button", "Atlas Chief of staff", side);
    expect(app.history.location.href).toBe("/chat/m1");
    await reads("The 07:10.");
    await press("button", "Scout Ready", side);
    expect(app.history.location.href).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=a2$/);
  });

  it("the main agent's row begins a chat with it, as before, where there is no main chat", async () => {
    main = undefined;
    const app = await open("/chat/c1");
    await reads("Due in May.");
    const side = document.querySelector("nav") as HTMLElement;
    await press("button", "Atlas Chief of staff", side);
    expect(app.history.location.href).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=a1$/);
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

  it("the second of two messages waits for the answer to the first", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    sessions.s1.over = "session_not_active";
    const let_ = holds("/session/s1", "POST");
    await write("One");
    await write("Two");
    await aWhile();
    expect(said).toEqual(["s1: One"]);
    let_();
    await reads("Heard: Two");
    expect(said).toEqual(["s1: One", "s2: One", "s2: Two"]);
  });

  it("a message on its way as the session ends is waited for, and goes once", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    sessions.s1.over = "session_not_active";
    const let_ = holds("/session/s1", "POST");
    await write("And back?");
    await until(() => expect(said).toEqual(["s1: And back?"]));
    await act(async () => writes("s1", [ENDED]));
    await aWhile();
    expect(asked("hub/main")).toEqual([]);
    let_();
    await reads("Heard: And back?");
    expect(said).toEqual(["s1: And back?", "s2: And back?"]);
    expect(mine()).toEqual(["A train to Goa?", "And back?"]);
    expect([box().value, boxOf("u1", "m1", false).now().unsure]).toEqual(["", []]);
  });

  it("a message whose page was left meanwhile goes to the next one", async () => {
    const app = await open("/chat/m1");
    await reads("The 07:10.");
    sessions.s1.over = "session_not_active";
    const let_ = holds("/hub/main", "POST");
    await write("And back?");
    await until(() => expect(asked("hub/main")).toEqual([{ over: "s1" }]));
    await act(async () => app.navigate({ to: "/inbox" }));
    let_();
    await until(() => expect(said).toEqual(["s1: And back?", "s2: And back?"]));
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "m1" } }));
    await reads("Heard: And back?");
    expect([said.length, box().value]).toEqual([2, ""]);
  });

  it("Try again goes on in the next one with nothing typed", async () => {
    sessions.s1.over = "session_stranded";
    down = (path) => path === "hub/main";
    await open("/chat/m1");
    const foot = () => document.querySelector(".chat-foot") as Element;
    await until(() => expect(foot().textContent).toContain("Cannot reach your agent."));
    down = () => false;
    await press("button", "Try again", foot());
    await until(() => expect(sessions.s2?.readers.size).toBe(1));
    await act(async () => writes("s2", turn(0, [], "Call Priya.", ["r1"])));
    await reads("Call Priya.");
    expect(foot().textContent).not.toContain("Cannot reach your agent.");
    expect(said).toEqual([]);
  });

  /** eve ends the session in the middle of its last turn, as when a step of its own fails. */
  const dies = (id: string, turnId: string, deliveryId: string) => {
    sessions[id].over = "session_not_active";
    return writes(id, [
      { type: "delivery.settled", data: { deliveryId, turnId, outcome: "failed" } },
      { type: "turn.settled", data: { turnId, outcome: "cancelled" }, scope: { turnId } },
      {
        type: "session.ended",
        data: {
          ...{ outcome: "failed", cause: { turnId } },
          error: { code: "WORKFLOW_EXECUTION_FAILED", message: "no" },
        },
      },
    ]);
  };
  const notice = () => document.querySelector(".chat-foot [role=alert]")?.textContent ?? "";

  it("says so where a reply died with it, and Try again sends the message in the next one", async () => {
    hears = "waits";
    await open("/chat/m1");
    await reads("The 07:10.");
    await write("And back?");
    await until(() => expect(said).toEqual(["s1: And back?"]));
    await act(async () => writes("s1", turn(1, ["And back?"], undefined, ["m1"]).slice(1)));
    await act(async () => dies("s1", "turn_1", "m1"));
    await until(() => expect(notice()).toContain("That did not work."));
    expect([mine(), box().value]).toEqual([["A train to Goa?", "And back?"], ""]);
    never();
    hears = "answers";
    await press("button", "Try again");
    await reads("Heard: And back?");
    expect(said).toEqual(["s1: And back?", "s2: And back?"]);
    expect(notice()).toBe("");
  });

  it("says so after a reload too, as the next one is open already, until something is said", async () => {
    sessions.s1.facts.push(...turn(1, ["And back?"]));
    dies("s1", "turn_1", "d1_0");
    main = { id: "m1", session: "s2", earlier: ["s1"] };
    keep("s2");
    await open("/chat/m1");
    await until(() => expect(notice()).toContain("That did not work."));
    await write("Never mind");
    await reads("Heard: Never mind");
    expect(notice()).toBe("");
  });

  it("says nothing of a reply that the person had stopped, or that was whole", async () => {
    sessions.s1.facts.push(...turn(1, ["And back?"]), {
      type: "turn.settled",
      data: { turnId: "turn_1", outcome: "cancelled" },
      scope: { turnId: "turn_1" },
    });
    main = { id: "m1", session: "s2", earlier: ["s1"] };
    keep("s2");
    await open("/chat/m1");
    await reads("And back?");
    await aWhile();
    expect(notice()).toBe("");
  });

  it("names the file of such a message, where the page that sent it is gone", async () => {
    const facts = turn(1, ["Read it"]);
    const parts = [
      { kind: "text", text: "Read it" },
      { kind: "file", mediaType: "text/plain", filename: "notes.txt", size: 5 },
    ];
    for (const { type, data } of facts)
      if (type === "delivery.consumed") Object.assign(data, { parts });
    sessions.s1.facts.push(...facts);
    dies("s1", "turn_1", "d1_0");
    main = { id: "m1", session: "s2", earlier: ["s1"] };
    keep("s2");
    await open("/chat/m1");
    await until(() => expect(notice()).toContain("That did not work."));
    await press("button", "Try again");
    expect(box().value).toBe("Read it");
    expect(document.body.textContent).toContain("Could not keep notes.txt. Attach it again.");
    expect(said).toEqual([]);
  });

  it("misses none of the sessions that came and went while this window slept", async () => {
    keep("s0", turn(0, ["The first thing?"], "Said first."));
    main = { id: "m1", session: "s1", earlier: ["s0"] };
    await open("/chat/m1");
    await reads("The 07:10.");
    await press("button", "Earlier", document.querySelector(".thread") as HTMLElement);
    await reads("Said first.");
    keep("s2", turn(0, ["While it slept"], "Said between."));
    keep("s3", turn(0, ["From the other window"], "Said there."));
    main = { id: "m1", session: "s3", earlier: ["s0", "s1", "s2"] };
    sessions.s1.over = "session_not_active";
    await act(async () => writes("s1", [ENDED]));
    await reads("Said there.");
    await reads("Said between.");
    expect(mine()).toEqual([
      ...["The first thing?", "A train to Goa?"],
      ...["While it slept", "From the other window"],
    ]);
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
      // Were it to ask for ever, this ends it, so that the test fails and does not hang.
      if (asked("hub/main").length > 3) await new Promise(() => {});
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

describe("when eve takes nothing more in a chat that works for a shared one", () => {
  beforeEach(() => {
    side = { session: "c1s", past: [] };
  });

  it("goes on by itself as it is opened, showing what was said last", async () => {
    sessions.c1s.over = "session_stranded";
    await open("/chat/c1");
    await reads("Due in May.");
    never();
    await write("And then?");
    await reads("Heard: And then?");
    expect(said).toEqual(["c1s2: And then?"]);
    expect(mine()).toEqual(["The renewal?", "And then?"]);
  });

  it("goes on where it was open, with a message that was refused, once", async () => {
    await open("/chat/c1");
    await reads("Due in May.");
    sessions.c1s.over = "session_stranded";
    await write("And then?");
    await reads("Heard: And then?");
    expect(said).toEqual(["c1s: And then?", "c1s2: And then?"]);
    expect(mine()).toEqual(["The renewal?", "And then?"]);
    never();
    // And it is not the main chat, which the hub goes on with by itself.
    expect(asked("hub/main").filter((body) => body?.over)).toEqual([]);
    sessions.c1s2.over = "session_stranded";
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    onTestFinished(() => void vi.restoreAllMocks());
    await write("And now?");
    await reads("Heard: And now?");
    expect(mine()).toEqual(["The renewal?", "And then?", "And now?"]);
  });

  it.each(["cannot begin the next one", "cannot be reached"])(
    "keeps what is shown and says so, with the words in the box again, when the hub %s",
    async (why) => {
      const foot = () => document.querySelector(".chat-foot")?.textContent;
      await open("/chat/c1");
      await reads("Due in May.");
      sessions.c1s.over = "session_stranded";
      if (why === "cannot be reached")
        down = (path) => path === "hub/conversations/c1" && said.length > 0;
      isSideStuck = true;
      await write("And then?");
      await until(() => expect(foot()).toContain("Cannot reach your agent."));
      expect(box().value).toBe("And then?");
      await aWhile();
      expect(thread()).toContain("Due in May.");
      expect(said).toEqual(["c1s: And then?"]);
      never();
      [down, isSideStuck] = [() => false, false];
      await press("button", "Try again", document.querySelector(".chat-foot") as Element);
      await reads("Heard: And then?");
      expect(said.filter((one) => one.startsWith("c1s2"))).toEqual(["c1s2: And then?"]);
      expect(mine()).toEqual(["The renewal?", "And then?"]);
      expect([box().value, foot()?.includes("Cannot reach")]).toEqual(["", false]);
    },
  );

  it("says so where it is opened while the hub cannot begin the next one, and goes on once it can", async () => {
    const foot = () => document.querySelector(".chat-foot")?.textContent;
    sessions.c1s.over = "session_stranded";
    isSideStuck = true;
    await open("/chat/c1");
    await until(() => expect(foot()).toContain("Cannot reach your agent."));
    never();
    isSideStuck = false;
    await write("And then?");
    await reads("Heard: And then?");
    expect(said.filter((one) => one.startsWith("c1s2"))).toEqual(["c1s2: And then?"]);
    expect(mine()).toEqual(["The renewal?", "And then?"]);
  });

  it("any other chat is over", async () => {
    side = undefined;
    sessions.c1s.over = "session_stranded";
    await open("/chat/c1");
    await until(() => expect(document.body.textContent).toContain("can’t continue"));
  });
});

describe("what the hub begins in it", () => {
  const handed =
    "\u2063From a job of theirs: “Three hotels in Lisbon” is done.\n\nHotel Alma, €140.";

  it("shows without a reload", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    writes("s1", turn(1, [], "Call Priya.", ["r1"]));
    await reads("Call Priya.");
    expect(said).toEqual([]);
  });

  it("is never shown as the person's words, though theirs in the middle of it are", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    writes("s1", turn(1, [handed, "And Porto?"], "Hotel Alma is the best."));
    await reads("Hotel Alma is the best.");
    expect(mine()).toEqual(["A train to Goa?", "And Porto?"]);
    expect(thread()).not.toContain("From a job of theirs");
  });

  it("words of their own that begin as it does are theirs", async () => {
    await open("/chat/m1");
    await reads("The 07:10.");
    await write("From a job of theirs: what is that?");
    await reads("Heard: From a job of theirs");
    expect(mine()).toEqual(["A train to Goa?", "From a job of theirs: what is that?"]);
  });

  it("does not stand for a message that was dropped behind a stop, whatever it quotes", async () => {
    const dropped = { type: "data.emitted", data: { kind: "taken-back", value: {} } };
    writes("s1", [
      ...turn(1, ["Hotel Alma, €140."], ""),
      { ...dropped, scope: { turnId: "turn_1" } },
      ...turn(2, [handed], "Hotel Alma is the best."),
    ]);
    await open("/chat/m1");
    await reads("Hotel Alma is the best.");
    // It still stands there as not sent.
    expect(mine()).toEqual(["A train to Goa?", expect.stringContaining("Hotel Alma, €140.")]);
  });

  it("is a reply of its own after one that paused", async () => {
    const asleep = "Your Mac is asleep. This goes on when it wakes.";
    keep("s1", turn(0, ["A train to Goa?"], `Looking at the\n\n${asleep}`));
    writes("s1", turn(1, [handed], "Hotel Alma is the best."));
    await open("/chat/m1");
    await reads("Hotel Alma is the best.");
    const replies = [...document.querySelectorAll('.thread .message[data-role="agent"]')];
    expect(replies.map((one) => one.textContent)).toEqual([
      expect.stringContaining("Looking at the"),
      expect.not.stringContaining("Looking at the"),
    ]);
    expect(mine()).toEqual(["A train to Goa?"]);
  });

  it("leaves what waits elsewhere under the brief, and not under the reply about a job", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(at) });
    onTestFinished(() => void vi.useRealTimers());
    waiting = [
      { id: "i1", kind: "approval", title: "Send the offer?", prompt: "", tool: null, options: [] },
    ];
    writes("s1", [
      ...turn(1, [], "Good morning.", ["r1"]),
      ...turn(2, ["Look at hotels."], "I am on it."),
      ...turn(3, [handed], "Hotel Alma is the best."),
    ]);
    await open("/chat/m1");
    await until(() => expect(document.querySelectorAll(".posts")).toHaveLength(1));
    const under = document.querySelector(".posts")?.closest(".message")?.textContent;
    expect(under).toContain("Good morning.");
    expect(under).toContain("Send the offer?");
  });

  it("is told of once, by the id that the frame gives the same turn", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.stubGlobal("Notification", { permission: "granted" });
    localStorage.setItem(
      "oryxa.notifications",
      JSON.stringify({ person: "u1", kinds: ["finished"] }),
    );
    const told = () => JSON.parse(localStorage.getItem("oryxa.told") ?? "{}").ids;
    await open("/chat/m1");
    await reads("The 07:10.");
    await write("And back?");
    await until(() => expect(told()).toEqual(["m1 turn_1"]));
    // In the next one eve numbers from the start again: the hub adds how many were before (unseen.ts).
    sessions.s1.over = "session_not_active";
    await write("Book it.");
    await until(() => expect(told()).toEqual(["m1 turn_1", "m1 turn_0.1"]));
  });
});

describe("Earlier", () => {
  // The list of chats has a day of that name.
  const earlier = () =>
    named("button", "Earlier", document.querySelector(".thread") as HTMLElement);
  beforeEach(() => {
    const handed = "\u2063From a job of theirs: “Three hotels in Lisbon” is done.";
    keep("s0", [
      ...turn(0, [handed], "Hotel Alma."),
      ...turn(1, ["The first thing?"], "Said first."),
    ]);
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
    expect(thread()).not.toContain("From a job of theirs");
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
    const given = document.querySelector(".thread-earlier");
    expect(given?.querySelector(".doc-row")?.textContent).toBe(
      "Three trains A document, version 2",
    );
    expect(given?.querySelector(".file-card h2")?.textContent).toBe("fares.xlsx");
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

describe("the list of chats while the hub is away", () => {
  it("says so in its own place, and has them once it is asked again", async () => {
    const list = () => document.querySelector(".chats-list")?.textContent;
    down = (path) => path === "hub/conversations";
    await open("/chat/m1");
    await press("button", "Chats");
    await until(() => expect(list()).toContain("Cannot reach the hub."));
    down = () => false;
    await press("button", "Try again");
    await until(() => expect(list()).toContain("Your one long chat"));
    expect(list()).not.toContain("Cannot reach");
  });
});
