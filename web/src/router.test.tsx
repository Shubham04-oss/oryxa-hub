// @vitest-environment happy-dom
// The app's own routes, one after another, against a fake hub: what stays on the page between them.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import { chatsChanged, forgetChats } from "./data/chats.ts";
import { forgetNotifications } from "./notify.ts";
import { tabNamed } from "./pages/settings.tsx";
import { openAppPath, router } from "./router.tsx";
import { asMacApp, key, named, openTab, press, type } from "./test-kit.tsx";

const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
const profile = {
  name: "",
  timeZone: "",
  workStart: "",
  workEnd: "",
  quietStart: "",
  quietEnd: "",
};
const list = [{ id: "c1", title: "Acme renewal", lastActive: "2026-12-22T10:00:00Z" }];
const hub: Record<string, object> = {
  health: { ok: true },
  "hub/frame": { displayName: "Ada", inboxCount: 0 },
  "hub/agents": { agents: [agent] },
  "hub/profile": { profile },
  "hub/conversations": { conversations: list },
  "hub/inbox": { open: [], decided: [] },
  "hub/today": {
    waiting: [],
    brief: null,
    failed: null,
    schedule: null,
    timeZone: "",
    finished: [],
  },
};
beforeEach(() => {
  forgetChats();
  localStorage.clear();
  vi.stubGlobal("fetch", async (url: string) => {
    const answer = hub[url.replace("/eve/v1/", "")];
    // A conversation nobody has written in yet.
    return answer
      ? Response.json(answer)
      : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The app at `path`, for someone who is signed in inside the Mac app. */
async function open(path: string, person = "u1", as: Partial<Session> = {}) {
  asMacApp();
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  }) as unknown as typeof router;
  const session = {
    status: "signed-in",
    person: { id: person, email: "ada@example.com", organizationName: "Acme", role: "member" },
    ...as,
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
const box = () => document.querySelector<HTMLTextAreaElement>(".composer textarea");
const settings = () => document.querySelector(".settings");
const nameField = () => document.querySelector<HTMLInputElement>(".settings [aria-label=Name]");
/** What the open chat is called. A page that is none has no tabs. */
const title = openTab;
/** Opens the list of chats beside the one that is open. */
const showChats = () =>
  press("button", "Chats", document.querySelector("[role=toolbar]") ?? undefined);

describe("the chats past the newest page", () => {
  const chat = (id: string, day: number) => ({
    ...{ id, title: `Chat ${id}`, agent: "a1", lastActive: `2026-12-0${day}T10:00:00Z` },
  });
  const listed = () => [...document.querySelectorAll(".session-title")].map((e) => e.textContent);
  /** The hub's list, each page once it is let through. */
  function pages(answers: Record<string, () => object | Promise<object>>) {
    const usual = globalThis.fetch;
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = url.replace("/eve/v1/hub/", "");
      const answer = answers[path];
      if (!answer) return usual(url, init);
      asked.push(path);
      const body = await answer();
      return Response.json(body, { status: "code" in body ? 503 : 200 });
    });
    return asked;
  }

  it("come with Show older, which is gone after the last, and leaves the keyboard on the list", async () => {
    let down = true;
    const asked = pages({
      conversations: () => ({ conversations: [chat("c3", 3)], next: "c3" }),
      "conversations?before=c3": () =>
        down ? { code: "unexpected" } : { conversations: [chat("c2", 2)], next: "c2" },
      "conversations?before=c2": () => ({ conversations: [chat("c1", 1)] }),
    });
    await open("/chat/c3");
    await showChats();
    expect([listed(), asked]).toEqual([["Chat c3"], ["conversations"]]);
    await press("button", "Show older");
    expect(document.body.textContent).toContain("Could not load older chats. Try again.");
    down = false;
    await press("button", "Show older");
    expect(document.body.textContent).not.toContain("Could not load older chats.");
    expect(listed()).toEqual(["Chat c3", "Chat c2"]);
    const button = named("button", "Show older");
    vi.spyOn(button as HTMLElement, "matches").mockReturnValue(true);
    await act(async () => button?.focus());
    await press("button", "Show older");
    expect(listed()).toEqual(["Chat c3", "Chat c2", "Chat c1"]);
    expect(named("button", "Show older")).toBeUndefined();
    expect(document.activeElement?.textContent).toContain("Chat c1");
  });

  it("are read on until there is one of the agent that is shown, and nothing says there are none", async () => {
    const other = (id: string, day: number) => ({ ...chat(id, day), agent: "s1" });
    const scout = { ...agent, id: "s1", kind: "specialist", name: "Scout" };
    hub["hub/agents"] = { agents: [agent, scout] };
    onTestFinished(() => {
      hub["hub/agents"] = { agents: [agent] };
    });
    const asked = pages({
      conversations: () => ({ conversations: [other("c4", 4)], next: "c4" }),
      "conversations?before=c4": () => ({ conversations: [other("c3", 3)], next: "c3" }),
      "conversations?before=c3": () => ({ conversations: [chat("c2", 2)], next: "c2" }),
    });
    await open("/chat/c0");
    await showChats();
    expect(listed()).toEqual([]);
    expect(document.body.textContent).not.toContain("No chats yet.");
    await press("button", "Show older");
    expect([listed(), asked.length]).toEqual([["Chat c2"], 3]);
    expect(named("button", "Show older")).toBeDefined();
  });

  it("an answer that comes late does not put the order of before back", async () => {
    const waits: ((body: object) => void)[] = [];
    pages({ conversations: () => new Promise((done) => waits.push(done)) });
    await open("/chat/c1");
    await showChats();
    await act(async () => chatsChanged());
    await act(async () => waits[1]?.({ conversations: [chat("c1", 5), chat("c2", 4)] }));
    await act(async () => waits[0]?.({ conversations: [chat("c2", 4), chat("c1", 3)] }));
    expect(listed()).toEqual(["Chat c1", "Chat c2"]);
  });
});

it("someone removed from the team reads so in a chat they open, with the way out", async () => {
  const signOut = vi.fn();
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/health")
      ? Response.json({ ok: true })
      : Response.json({ ok: false, code: "person_removed" }, { status: 403 }),
  );
  await open("/chat/c1", "u1", { signOut });
  expect(document.querySelector(".chat")?.textContent).toBe(
    "You are no longer in this team.Sign out",
  );
  await press("button", "Sign out", document.querySelector(".chat") as Element);
  expect(signOut).toHaveBeenCalledOnce();
});

it("Settings has the window, and the conversation goes on under it as it was", async () => {
  const app = await open("/chat/c1");
  const before = box();
  if (!before) throw new Error("no message box");
  const under = () => document.querySelector<HTMLElement>(".app")?.inert;
  await type(before, "half a thought");
  before.focus();
  await act(async () => app.navigate({ to: "/settings" }));
  expect(settings()).not.toBeNull();
  expect([under(), document.activeElement]).toEqual([true, settings()]);
  // The same box, not another like it.
  expect(box()).toBe(before);
  expect(title()).toBe("Acme renewal");
  await press("button", "Leave Settings");
  expect(settings()).toBeNull();
  expect(app.history.location.pathname).toBe("/chat/c1");
  expect(box()).toBe(before);
  expect(before.value).toBe("half a thought");
  // They write on where they were.
  expect([under(), document.activeElement]).toEqual([false, before]);
});

it("Escape in a menu or a question closes that alone, and the next one leaves Settings", async () => {
  const app = await open("/chat/c1");
  await act(async () => openAppPath("/settings", app.history));
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
  await press("combobox", "Time zone: Not set");
  await settle();
  const list = () => document.querySelector(".popup");
  expect(list()).not.toBeNull();
  await key(document.activeElement as Element, "Escape");
  await settle();
  expect([list(), settings() !== null]).toEqual([null, true]);
  await key(document.activeElement as Element, "Escape");
  expect(settings()).toBeNull();
});

it("⌘W in the Mac app leaves Settings, and closes no tab under it", async () => {
  const app = await open("/chat/c1");
  await act(async () => app.navigate({ to: "/settings" }));
  const close = new Event("oryxa-hub:close-tab", { cancelable: true });
  await act(async () => void dispatchEvent(close));
  // Taken, or the app would close its window.
  expect(close.defaultPrevented).toBe(true);
  expect(settings()).toBeNull();
  expect(app.history.location.pathname).toBe("/chat/c1");
});

it("a brief that comes while the app is open is told of once, and its chat is on the list", async () => {
  const told: string[] = [];
  class Shown {
    static permission = "granted";
    constructor(title: string) {
      told.push(title);
    }
  }
  vi.stubGlobal("Notification", Shown);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const was = { ...hub };
  onTestFinished(() => {
    Object.assign(hub, was);
    delete hub["auth/me"];
    vi.restoreAllMocks();
    forgetNotifications();
  });
  // A window that has just opened: the tests before this one ran in it too.
  forgetNotifications();
  localStorage.setItem("oryxa.notifications", '{"person":"u1","kinds":["brief","needs-yes"]}');
  hub["auth/me"] = { person: "u1", email: null, organization: { name: "" }, role: "member" };
  const waits = { id: "i1", kind: "approval", agent: "Scout", conversationId: "c1" };
  hub["hub/frame"] = { displayName: "Ada", inboxCount: 1, waiting: [waits], brief: null };
  const app = await open("/inbox");
  hub["hub/frame"] = { ...hub["hub/frame"], brief: "b1" };
  const brief = {
    id: "b1",
    title: "Morning brief · 2026-12-28",
    lastActive: "2026-12-28T03:30:00Z",
  };
  hub["hub/conversations"] = { conversations: [brief, ...list] };
  for (let n = 0; n < 2; n++) await act(async () => void dispatchEvent(new Event("focus")));
  await vi.waitFor(() => expect(told).toEqual(["Your brief is here"]));
  await act(async () => app.navigate({ to: "/chat/c1" }));
  await showChats();
  await vi.waitFor(() => expect(document.body.textContent).toContain(brief.title));
});

describe("what is typed and not sent", () => {
  const field = () => box() as HTMLTextAreaElement;
  const attached = () => document.querySelector("[aria-label=Attached]")?.textContent;
  async function attach(name: string) {
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [new File(["x"], name)], configurable: true });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await vi.waitFor(() => expect(attached()).toContain(name));
  }

  beforeEach(() => {
    hub["hub/conversations/c1"] = { conversation: { id: "c1", agent: "a1", session: null } };
    hub["hub/conversations/c3"] = { conversation: { id: "c3", agent: "a1", session: null } };
    return () => {
      delete hub["hub/conversations/c1"];
      delete hub["hub/conversations/c3"];
    };
  });

  it("stays with its own conversation, words and files, wherever the person looks meanwhile", async () => {
    const app = await open("/chat/c1");
    await type(field(), "half a thought");
    await attach("notes.pdf");
    for (const to of ["/chat/c3", "/"]) {
      await act(async () => app.navigate({ to }));
      expect([to, box()?.value, attached()]).toEqual([to, "", undefined]);
      await act(async () => app.navigate({ to: "/chat/c1" }));
      expect([box()?.value, attached()]).toEqual(["half a thought", "notes.pdf1 byte"]);
    }
    for (const to of ["/inbox", "/settings"]) {
      await act(async () => app.navigate({ to }));
      await act(async () => app.navigate({ to: "/chat/c1" }));
      expect([to, box()?.value, attached()]).toEqual([to, "half a thought", "notes.pdf1 byte"]);
    }
  });

  it("in a conversation that has not begun, is in the next new one", async () => {
    const app = await open("/");
    await type(field(), "A train to Goa");
    await act(async () => app.navigate({ to: "/chat/c1" }));
    expect(box()?.value).toBe("");
    await act(async () => app.navigate({ to: "/inbox" }));
    await act(async () => app.navigate({ to: "/" }));
    expect(box()?.value).toBe("A train to Goa");
  });

  it("is never the next person's, and signing out leaves none of it", async () => {
    await open("/chat/c1");
    await type(field(), "half a thought");
    document.body.replaceChildren();
    await open("/chat/c1", "u2");
    expect(box()?.value).toBe("");
    document.body.replaceChildren();
    await open("/chat/c1");
    expect(box()?.value).toBe("half a thought");
    forgetChats();
    document.body.replaceChildren();
    await open("/chat/c1");
    expect(box()?.value).toBe("");
  });
});

describe("the chats that people share", () => {
  const people = [{ id: "u1", name: "Ada", here: true }];
  const chat = { id: "s1", title: "The launch", startedBy: "u1", last: 0, agent: "c1" };
  const lines: string[] = [];
  /** The hub of an organization that has them, or not. */
  const serve = (shared: boolean) => {
    lines.length = 0;
    vi.stubGlobal(
      "EventSource",
      class {
        constructor(url: string) {
          lines.push(url);
        }
        close() {}
      },
    );
    const asked: string[] = [];
    const more: Record<string, object> = {
      "hub/frame": { displayName: "Ada", inboxCount: 0, ...(shared && { shared }) },
      "hub/shared": { chats: [{ ...chat, lastActive: "2026-12-22T10:00:00Z" }] },
      "hub/shared/s1?after=0": { chat, people, messages: [] },
    };
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("/eve/v1/", "");
      asked.push(path);
      const answer = (shared || path === "hub/frame" ? more[path] : undefined) ?? hub[path];
      return answer
        ? Response.json(answer)
        : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
    });
    return asked;
  };

  it("have their own page, under their own name and with no conversation of the person's", async () => {
    serve(true);
    const app = await open("/chat/c1");
    expect(document.body.textContent).toContain("Only you see this. Your agent works here for");
    // The shared one has the same name, so the box says which of the two this is.
    expect(box()?.placeholder).toBe("Message your agent, in private");
    await act(async () => app.history.push("/shared/s1"));
    expect(title()).toBe("The launch");
    expect(document.querySelector("main h1")?.textContent).toBe("The launch");
    expect(document.body.textContent).not.toContain("Only you see this.");
    expect(openTab()).toBe("The launch");
    expect(lines).toEqual(["/eve/v1/hub/live"]);
  });

  it("leave no trace, and are never asked about, where the organization has none", async () => {
    const asked = serve(false);
    await open("/chat/c1");
    expect(document.body.textContent).toContain("Acme renewal");
    for (const word of ["Shared", "Invite a teammate", "Only you see this"])
      expect(document.body.textContent).not.toContain(word);
    expect(asked.filter((path) => path.includes("shared") || path.includes("live"))).toEqual([]);
    expect(lines).toEqual([]);
  });
});

it("the Inbox opens from the sidebar, and under no conversation's name", async () => {
  await open("/chat/c1");
  expect(title()).toBe("Acme renewal");
  await act(async () => document.querySelector<HTMLElement>('nav a[href="/inbox"]')?.click());
  expect(document.querySelector("h1")?.textContent).toBe("Inbox");
  expect(document.querySelector("main")?.textContent).toContain("Nothing is waiting.");
  expect(title()).toBeUndefined();
});

describe("the start page", () => {
  const day = () => document.querySelector(".your-day");
  const item = {
    ...{ id: "i1", kind: "approval", title: "", prompt: "Pay the bill?", tool: null },
    ...{ options: [{ id: "approve", label: "Yes" }], freeform: false, conversationId: "c1" },
    since: "2026-12-22T10:00:00Z",
  };
  /** The day, once it is let through, or refused. */
  function holdDay() {
    const usual = globalThis.fetch;
    const held: ((answer: Response) => void)[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url.endsWith("/hub/today")
        ? new Promise<Response>((done) => held.push(done))
        : usual(url, init),
    );
    return held;
  }
  const waits = () => Response.json({ ...hub["hub/today"], waiting: [item] });

  it("is a new chat with the day before its box, and no chat that has begun shows it", async () => {
    const app = await open("/");
    expect(title()).toBe("New chat");
    expect(document.querySelector("h1")?.textContent).toBe("What do you need?");
    expect(day()?.textContent).toContain("No morning brief is set.");
    const [form] = document.querySelectorAll(".composer");
    expect(form?.compareDocumentPosition(day() as Element)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    hub["hub/conversations/c1"] = { conversation: { id: "c1", agent: "a1", session: "s1" } };
    onTestFinished(() => void delete hub["hub/conversations/c1"]);
    await act(async () => app.navigate({ to: "/chat/c1" }));
    expect(day()).toBeNull();
  });

  it("takes what is typed before the day is there, and the day takes nothing from it", async () => {
    const held = holdDay();
    await open("/");
    const field = box() as HTMLTextAreaElement;
    await act(async () => field.focus());
    await type(field, "half a tho");
    await act(async () => held[0]?.(waits()));
    expect(day()?.textContent).toContain("Pay the bill?");
    expect([box(), document.activeElement, field.value]).toEqual([field, field, "half a tho"]);
  });

  it("works though the day cannot be read, which can be tried again", async () => {
    const held = holdDay();
    await open("/");
    await act(async () => held[0]?.(Response.json({ code: "unexpected" }, { status: 500 })));
    expect(day()?.textContent).toContain("Could not load your day.");
    await type(box() as HTMLTextAreaElement, "Hello");
    await press("button", "Try again", day() as Element);
    await act(async () => held[1]?.(waits()));
    expect(day()?.textContent).toContain("Pay the bill?");
    expect(box()?.value).toBe("Hello");
  });

  it("goes as the first message is sent, and is there to try again when that fails", async () => {
    await open("/");
    await type(box() as HTMLTextAreaElement, "A train to Goa");
    let fail = () => {};
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Promise((_, no) => {
            fail = () => no(new TypeError("Failed to fetch"));
          })
        : usual(url, init),
    );
    const field = box();
    await act(async () => field?.focus());
    await press("button", "Send");
    expect(day()).toBeNull();
    expect(document.querySelector("h1")?.textContent).toBe("Chat");
    expect(document.querySelector(".thread")?.textContent).toContain("A train to Goa");
    await act(async () => fail());
    expect(document.querySelector("h1")?.textContent).toBe("What do you need?");
    expect(day()).not.toBeNull();
    expect(document.querySelector(".chat-foot")?.textContent).toContain("Try again");
    // The same box all along, with the words and the keyboard in it.
    expect([box(), document.activeElement]).toEqual([field, field]);
    expect(field?.value).toBe("A train to Goa");
  });

  it("opens at the address the Today page had, from which Back leads on", async () => {
    const app = await open("/chat/c1");
    await act(async () => openAppPath("/today", app.history));
    expect(app.history.location.pathname).toMatch(/^\/chat\/(?!c1$)/);
    expect(document.querySelector("h1")?.textContent).toBe("What do you need?");
    expect(title()).toBe("New chat");
    await act(async () => app.history.back());
    expect(app.history.location.pathname).toBe("/chat/c1");
  });
});

describe("after the hub was away", () => {
  /** The hub as it can be reached or not, and what it was asked. */
  function outage(down: boolean) {
    const is = { down, asked: [] as string[] };
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      is.asked.push(url.replace("/eve/v1/", ""));
      if (is.down) throw new TypeError("Failed to fetch");
      return usual(url, init);
    });
    return is;
  }
  const comeBack = () => act(async () => void dispatchEvent(new Event("focus")));
  const page = () => document.body.textContent ?? "";

  it("the conversation and all round it are there again when the person comes back", async () => {
    const is = outage(true);
    await open("/chat/c1");
    expect(page()).toContain("Cannot reach the hub.");
    expect(box()).toBeNull();
    is.down = false;
    await comeBack();
    expect(page()).not.toContain("Cannot reach the hub.");
    expect(box()).not.toBeNull();
    expect(title()).toBe("Acme renewal");
  });

  it("a page that was open says so, and stops saying it, by itself", async () => {
    const is = outage(false);
    await open("/inbox");
    is.down = true;
    await comeBack();
    expect(page()).toContain("Cannot reach the hub.");
    is.down = false;
    await comeBack();
    expect(page()).not.toContain("Cannot reach the hub.");
  });

  it("a conversation that does not open has the sidebar say so at once too", async () => {
    const is = outage(false);
    const app = await open("/inbox");
    const state = () => document.querySelector("[aria-label=Agents]")?.textContent;
    expect(state()).toContain("Chief of staff");
    is.down = true;
    await act(async () => app.navigate({ to: "/chat/c1" }));
    expect(state()).not.toContain("Chief of staff");
    expect(state()).toContain("Cannot be reached");
  });

  it("the start page opens the app, without a flash of Loading for each try", async () => {
    const is = outage(true);
    const reload = vi.fn();
    await open("/", "u1", { status: "unreachable", person: undefined, reload });
    await comeBack();
    expect(reload).not.toHaveBeenCalled();
    is.down = false;
    await comeBack();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("while all is well, asks after the hub no more than once", async () => {
    const is = outage(false);
    await open("/chat/c1");
    await comeBack();
    await comeBack();
    expect(is.asked.filter((url) => url === "health")).toHaveLength(1);
    expect(is.asked.filter((url) => url === "hub/conversations")).toHaveLength(1);
  });
});

it("an address that does not exist says so, and leads to a new chat", async () => {
  await open("/an/old/link");
  expect(document.querySelector("main")?.textContent).toContain("This page does not exist.");
  await press("button", "New chat");
  expect(title()).toBe("New chat");
  expect(box()).not.toBeNull();
});

it("Settings at its own address opens over a new conversation", async () => {
  await open("/settings");
  expect(settings()).not.toBeNull();
  expect(box()).not.toBeNull();
  expect(title()).toBe("New chat");
});

it("says so when what was set in Settings did not save after it closed, and sends it again", async () => {
  const sent: string[] = [];
  let up = false;
  const usual = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return usual(url);
    sent.push(JSON.parse(String(init.body)).name);
    return up
      ? Response.json({ ok: true })
      : Response.json({ ok: false, code: "unexpected" }, { status: 503 });
  });
  const lost = () => document.body.textContent?.includes("Could not save your settings.");
  const app = await open("/settings");
  await type(nameField() as HTMLInputElement, "Ada L");
  expect(lost()).toBe(false);
  await act(async () => app.navigate({ to: "/" }));
  expect(settings()).toBeNull();
  expect(lost()).toBe(true);
  up = true;
  await press("button", "Try again");
  expect(sent).toEqual(["Ada L", "Ada L"]);
  expect(lost()).toBe(false);
  expect(named("button", "Try again")).toBeUndefined();
});

describe("what the Mac app asks for", () => {
  const tab = () => document.querySelector(".settings [role=tab][aria-selected=true]")?.textContent;
  const ask = (app: typeof router, to: unknown) => act(async () => openAppPath(to, app.history));

  it("Settings again over Settings is one Settings, closed once", async () => {
    const app = await open("/chat/c1");
    await ask(app, "/settings");
    await press("tab", "Team");
    for (const again of ["/settings", "/settings/", "/settings?tab=account"]) await ask(app, again);
    await key(document.activeElement ?? document.body, "Escape");
    expect(settings()).toBeNull();
    expect(app.history.location.pathname).toBe("/chat/c1");
    // From any other page it is a step, which Back undoes.
    await ask(app, "/inbox");
    await ask(app, "/settings");
    await act(async () => app.history.back());
    expect(app.history.location.pathname).toBe("/inbox");
  });

  it("an address with a tab goes to it, the same one twice too, and one without stays", async () => {
    const app = await open("/chat/c1");
    await ask(app, "/settings");
    expect(tab()).toBe("You");
    await type(nameField() as HTMLInputElement, "Ada L");
    await ask(app, "/settings?tab=team");
    expect(tab()).toBe("Team");
    await press("tab", "Account");
    await ask(app, "/settings?tab=team");
    expect(tab()).toBe("Team");
    await ask(app, "/settings");
    expect(tab()).toBe("Team");
    // It is the same window all along: what was typed is still there.
    expect(nameField()?.value).toBe("Ada L");
  });

  it("an older link to the Audit opens it, by the name it had", () => {
    expect(tabNamed("activity")).toBe("audit");
    expect(tabNamed("audit")).toBe("audit");
    expect(tabNamed("nothing")).toBeUndefined();
  });

  it("opens nothing that is not a page of this app", async () => {
    const app = await open("/chat/c1");
    for (const to of ["//evil.test", "https://evil.test/settings", undefined]) await ask(app, to);
    expect(app.history.location.pathname).toBe("/chat/c1");
  });
});

describe("with more than one agent", () => {
  type Row = typeof agent & { job: string; instructions: string };
  const row = (id: string, name: string, state = "idle"): Row => ({
    ...agent,
    ...{ id, name, state, kind: id === "a1" ? "main" : "specialist", job: "", instructions: "" },
  });
  let agents: Row[];
  /** Conversations the hub has, as it lists them and as it answers for one. */
  let listed: object[];
  let kept: Record<string, object>;
  let listFails: number;
  /** Every write but the agents' own. */
  let sent: string[];
  const mates = ["Ada", "Bo"].map((displayName, i) => ({
    ...{ id: `u${i + 1}`, displayName, title: "", email: null, role: "member", timeZone: "" },
    ...{ status: "active", joinedAt: `2026-01-0${i + 1}T00:00:00Z`, removedAt: null },
  }));

  beforeEach(() => {
    [agents, listed, kept, listFails, sent] = [
      [row("a1", "Main"), row("s1", "Scout")],
      [],
      {},
      0,
      [],
    ];
    sessionStorage.clear();
    localStorage.clear();
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const [path, method] = [url.replace("/eve/v1/", ""), init.method ?? "GET"];
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      const [, id] = /^hub\/agents\/(.+)/.exec(path) ?? [];
      if (id && method === "DELETE") agents = agents.filter((one) => one.id !== id);
      if (id && method === "PATCH")
        agents = agents.map((o) => (o.id === id ? { ...o, ...body } : o));
      if (id) return Response.json({ ok: true, agent: agents.find((one) => one.id === id) });
      if (method !== "GET") sent.push(`${method} ${path} ${JSON.stringify(body)}`);
      if (path === "auth/me")
        return Response.json({
          person: "u1",
          organization: { id: "o1", name: "Acme" },
          role: "member",
        });
      if (path === "hub/agents") return Response.json({ agents });
      if (path === "hub/team/members") return Response.json({ members: mates });
      if (path === "hub/conversations") {
        listFails -= 1;
        if (listFails >= 0)
          return Response.json({ ok: false, code: "unexpected" }, { status: 503 });
        return Response.json({ conversations: listed });
      }
      const chat = kept[path.replace("hub/conversations/", "")];
      return chat ? Response.json({ conversation: chat }) : usual(url);
    });
  });

  const hint = () => box()?.placeholder;
  /** Whom the strip of tools is about. */
  const face = () =>
    document.querySelector('[data-tool="agent"].rail-knob')?.getAttribute("aria-label");
  const write = async (text: string) => {
    await type(box() as HTMLTextAreaElement, text);
    await key(box() as Element, "Enter");
  };

  it("a listed conversation is with its own, in the box and on the strip", async () => {
    listed = [{ ...list[0], id: "c2", agent: "s1" }];
    await open("/chat/c2");
    expect([hint(), face()]).toEqual(["Message Scout", "Scout"]);
  });

  it("so is one too old for the list, which the hub is asked about by itself", async () => {
    kept = { c9: { id: "c9", title: "Old", agent: "s1", session: null } };
    agents = [row("a1", "Main", "paused"), row("s1", "Scout")];
    await open("/chat/c9");
    expect([hint(), face()]).toEqual(["Message Scout", "Scout"]);
  });

  it("the agent's page works though the list did not load", async () => {
    listFails = 1;
    await open("/");
    expect([hint(), face()]).toEqual(["Message your agent", "Your agent"]);
    await press("button", "Your agent", document.querySelector("[role=toolbar]") ?? undefined);
    expect((named("button", "Rename") as HTMLButtonElement).disabled).toBe(false);
  });

  it("Try again reads the conversations too", async () => {
    listed = [{ ...list[0], id: "c2", agent: "s1" }];
    listFails = 1;
    let up = false;
    const usual = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      up || !url.endsWith("/health") ? usual(url, init) : Response.json({}, { status: 503 }),
    );
    await open("/chat/c2");
    expect(title()).toBe("");
    up = true;
    await press("button", "Try again");
    expect(title()).toBe("Acme renewal");
  });

  it("a message that waits for one is never sent to the next one that is picked", async () => {
    agents = [row("a1", "Main"), row("s1", "Scout", "paused")];
    const app = await open("/chat/c7?agent=s1");
    await write("For Scout alone");
    expect(document.body.textContent).toContain("Scout is off.");
    await press("button", "Your agent Chief of staff");
    expect(hint()).toBe("Message your agent");
    expect(sent).toEqual([]);
    // It is still there, waiting for the same one.
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "c7" } }));
    expect(hint()).toBe("Message Scout");
    expect(document.body.textContent).toContain("For Scout alone");
    expect(document.body.textContent).toContain("Scout is off.");
    expect(sent).toEqual([]);
  });

  it("a message that waits for one that is removed is the person's again, and goes to nobody", async () => {
    agents = [row("a1", "Main"), row("s1", "Scout", "paused")];
    const app = await open("/chat/c7?agent=s1");
    await write("For Scout alone");
    const scout = named("button", "Scout Off");
    await act(
      async () => void scout?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
    );
    await press("menuitem", "Remove");
    await press("button", "Remove");
    expect(sent).toEqual([]);
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "c7" } }));
    expect([hint(), box()?.value]).toEqual(["Message your agent", "For Scout alone"]);
    expect(sent).toEqual([]);
  });

  it("what is typed to one before anything is sent goes along to another that is picked", async () => {
    const app = await open("/");
    await type(box() as HTMLTextAreaElement, "A train to Goa");
    await press("button", "Scout Ready");
    expect([hint(), box()?.value]).toEqual(["Message Scout", "A train to Goa"]);
    // Also to another with the same one: nothing else would lead back to it.
    await press("button", "New chat");
    expect([hint(), box()?.value]).toEqual(["Message Scout", "A train to Goa"]);
    // The Mac app's New Chat is the same thing.
    await act(async () => app.navigate({ to: "/" }));
    expect([hint(), box()?.value]).toEqual(["Message Scout", "A train to Goa"]);
  });

  it("the teammates are in the sidebar", async () => {
    await open("/");
    const names = [...document.querySelectorAll("[aria-label=Teammates] li")].map(
      (li) => li.textContent,
    );
    expect(names).toEqual(["BBo Member"]);
  });
});
