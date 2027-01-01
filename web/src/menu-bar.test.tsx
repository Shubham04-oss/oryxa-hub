// @vitest-environment happy-dom
// The small window under the Mac's menu bar icon: what it shows, what can be answered there, and what it
// tells the Mac app.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import type { OpenItem } from "./data/inbox.ts";
import type { ThisMac } from "./data/this-mac.ts";
import { MenuBarPage } from "./pages/menu-bar.tsx";
import { draw, key, named, noop, press, type } from "./test-kit.tsx";

const NOW = "2026-12-31T10:00:00Z";
const agent = (id: string, name: string, kind = "specialist") => ({
  ...{ id, name, kind, job: "", instructions: "", permission: "ask", state: "idle" },
});
const item = (id: string, title: string, more: Partial<OpenItem> = {}): OpenItem => ({
  ...{ id, kind: "approval", title, prompt: "", tool: "gmail__GMAIL_SEND_EMAIL" },
  options: [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ],
  ...{ freeform: false, since: NOW, conversationId: "c1", ...more },
});
const reminder = (text: string, next: string, more: object = {}) => ({
  ...{ id: text, kind: "reminder", text, agent: "a1", conversationId: null, days: "", on: true },
  ...{ time: next.slice(11, 16), next, ...more },
});

let open: OpenItem[];
let working: object[];
let schedules: object[] | undefined;
/** The hub answers these with an error of this status. */
let fails: Record<string, [number, string]>;
let sent: { path: string; body: Record<string, unknown> }[];
let reads: number;
/** What the Mac app was told. */
let told: unknown[][];
let resized: () => void;

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ now: Date.parse(NOW) });
  [open, working, schedules, fails, sent, reads, told] = [[], [], [], {}, [], 0, []];
  resized = noop;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(tell: () => void) {
        resized = tell;
      }
      observe() {
        resized();
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const tells =
    (what: string) =>
    async (...given: unknown[]) =>
      void told.push([what, ...given]);
  window.thisMac = {
    menuBar: { fit: tells("fit"), open: tells("open"), quit: tells("quit") },
    openWorkspace: tells("workspace"),
    shortcut: async () => ({
      ...{ value: "Alt+Shift+Space", taken: false },
      choices: [{ value: "Alt+Shift+Space", name: "⌥⇧Space" }],
    }),
  } as unknown as ThisMac;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "http://hub").pathname.replace("/eve/v1/", "");
    if (init.method && init.method !== "GET")
      sent.push({ path, body: JSON.parse(String(init.body ?? "{}")) });
    const [status, code] = fails[path] ?? [];
    if (status) return Response.json({ ok: false, code }, { status });
    if (path === "hub/frame") reads += 1;
    const [, answered] = /^hub\/inbox\/(.+)$/.exec(path) ?? [];
    if (answered) {
      open = open.filter(({ id }) => id !== answered);
      return Response.json({ status: "ok" });
    }
    const conversation = { id: "main", title: "Main chat", session: "s1", agent: "a1", main: true };
    const answers: Record<string, unknown> = {
      "hub/frame": {
        ...{ displayName: "Riya", inboxCount: open.length, working },
        waiting: open.map(({ id }) => ({
          id,
          kind: "approval",
          agent: "Mila",
          conversationId: "",
        })),
      },
      "hub/inbox": { open, decided: [] },
      "hub/agents": { agents: [agent("a1", "Atlas", "main"), agent("a5", "Mila")] },
      "hub/conversations": { conversations: [{ ...conversation, lastActive: NOW }] },
      "hub/profile": { profile: { timeZone: "UTC" } },
      "hub/main": { conversation },
      ...(schedules && { "hub/schedules": { clock: true, timeZone: "UTC", schedules } }),
    };
    if (path in answers) return Response.json(answers[path]);
    return sent.at(-1)?.path === path
      ? Response.json({ ok: true })
      : Response.json({}, { status: 404 });
  });
});
afterEach(() => {
  window.thisMac = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function show(session: Partial<Session> = {}) {
  const person = { id: "p1", email: "", organizationName: "", role: "owner", standIn: false };
  const value = { status: "signed-in", person, reload: noop, ...session } as Session;
  const page = await draw(
    <SessionProvider value={value}>
      <MenuBarPage />
    </SessionProvider>,
  );
  // A card takes no press until it has been there to be read.
  await wait(1000);
  return page;
}
const says = () => document.querySelector("h1")?.textContent;
const rows = () => [...document.querySelectorAll(".bar-open")].map((el) => el.textContent?.trim());
const field = () => document.querySelector(".bar-box input") as HTMLInputElement;
const opened = () => told.filter(([what]) => what === "open").map(([, path]) => path);
const comesBack = () => act(async () => void dispatchEvent(new Event("focus")));

it("says how high it is at once, and again whenever that changes", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(486);
  await show();
  expect(told[0]).toEqual(["fit", 486]);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(500);
  act(() => resized());
  expect(told.at(-1)).toEqual(["fit", 500]);
  vi.restoreAllMocks();
});

describe("what needs them", () => {
  it("is counted in words, and what runs and comes next stands under it", async () => {
    await show();
    expect([says(), rows()]).toEqual(["Nothing needs you.", []]);
    open = [item("i1", "Send the reminder?")];
    working = [
      { agent: "a5", conversationId: "c2", title: "October", progress: { done: 31, of: 37 } },
      { agent: "a1", conversationId: "main" },
    ];
    schedules = [
      reminder("Water the plants", "2027-01-03T10:00:00Z"),
      reminder("Call Priya", "2026-12-31T17:00:00Z"),
      reminder("Off", "2026-12-31T11:00:00Z", { on: false }),
      reminder("Look for invoices", "2026-12-31T10:30:00Z", { kind: "task" }),
    ];
    await comesBack();
    await wait(1);
    expect(says()).toBe("One thing needs you.");
    expect(rows()).toEqual([
      ...[
        "Send the reminder? Mila asks",
        "October Mila, 31 of 37",
        "Atlas is at work In your chat",
      ],
      "Call Priya Reminder at 17:00",
    ]);
    schedules = [reminder("Water the plants", "2027-01-01T10:00:00Z")];
    open = Array.from({ length: 12 }, (_, i) => item(`i${i}`, `Send ${i}?`));
    await wait(10_000);
    expect(says()).toBe("Twelve things need you.");
    expect(rows()).toContain("9 more in your Inbox");
    expect(rows()).toContain("Water the plants Reminder tomorrow at 10:00");
  });

  it("is answered there, one at a time, and leaves the keyboard in the box", async () => {
    open = [item("i1", "Send the reminder?"), item("i2", "Book the 08:10?", { tool: null })];
    await show();
    expect(says()).toBe("Two things need you.");
    expect(document.querySelectorAll(".bar-acts")).toHaveLength(1);
    await press("button", "Send", document.querySelector(".bar-acts") as Element);
    await wait(1);
    expect(sent).toEqual([{ path: "hub/inbox/i1", body: { optionId: "approve" } }]);
    expect([says(), rows()]).toEqual(["One thing needs you.", ["Book the 08:10? Mila asks"]]);
    await wait(1000);
    await press("button", "Not now");
    expect(sent.at(-1)).toEqual({ path: "hub/inbox/i2", body: { optionId: "deny" } });
    await wait(1);
    expect(says()).toBe("Nothing needs you.");
  });

  it("shows all that a yes covers, and offers none for what it can't show", async () => {
    const prompt = "Recipient: kiran@example.com\n\nHello Kiran, the invoice is still open.";
    open = [
      item("form", "Fill in a form", { macPrompt: {} as never }),
      item("choice", "Which train?", { kind: "question", options: [{ id: "a", label: "08:10" }] }),
      item("own", "Which file?", { ask: { session: "s", questions: [] } }),
      item("mail", "Send the reminder?", { prompt }),
    ];
    await show();
    expect(document.querySelector(".bar-covers")?.textContent).toBe(prompt);
    expect(document.querySelectorAll(".bar-acts")).toHaveLength(1);
    // The one to answer is there though others wait before it.
    expect(rows()).toEqual([
      ...["Fill in a form Mila asks", "Which train? Mila asks", "Send the reminder? Mila asks"],
      "1 more in your Inbox",
    ]);
  });

  it("says what did not go, and lets them try again", async () => {
    open = [item("i1", "Send the reminder?")];
    fails["hub/inbox/i1"] = [503, "unexpected"];
    await show();
    await press("button", "Not now");
    expect(document.querySelector("[role=alert]")?.textContent).toBe("That did not go. Try again.");
    fails = {};
    await press("button", "Not now");
    await wait(1);
    expect(says()).toBe("Nothing needs you.");
  });
});

describe("the box", () => {
  it("has the keyboard as the window opens, and its words go to the main chat", async () => {
    await show();
    expect(document.activeElement).toBe(field());
    expect(document.querySelector(".bar-keys")?.textContent).toBe("⌥⇧Space");
    await key(field(), "Enter");
    await type(field(), "  Move lunch.  ");
    await act(async () => field().form?.requestSubmit());
    await wait(1);
    expect(sent.at(-1)).toEqual({ path: "session/s1", body: { message: "Move lunch." } });
    expect([says(), field().value]).toEqual(["Atlas is on it.", ""]);
    expect(rows()[0]).toBe("Move lunch. Just now");
    (document.activeElement as HTMLElement).blur();
    await comesBack();
    expect([says(), document.activeElement]).toEqual(["Nothing needs you.", field()]);
  });

  it("keeps the words that did not go, and says why", async () => {
    fails["session/s1"] = [503, "auth_unavailable"];
    await show();
    await type(field(), "Move lunch.");
    await act(async () => field().form?.requestSubmit());
    await wait(1);
    const why = () => document.querySelector("[role=alert]")?.textContent;
    expect([why(), field().value]).toEqual(["That did not go. Try again.", "Move lunch."]);
    fails["session/s1"] = [409, "agent_paused"];
    await act(async () => field().form?.requestSubmit());
    await wait(1);
    expect(why()).toBe("Atlas is off. Turn it on in the app.");
    fails["session/s1"] = [409, "mac_not_connected"];
    await act(async () => field().form?.requestSubmit());
    await wait(1);
    expect(why()).toBe("That did not go. Ask it in the app, which says why.");
  });

  it("shows no shortcut that another app holds, or that is off", async () => {
    const mac = window.thisMac as ThisMac;
    mac.shortcut = async () => ({ value: "Off", taken: false, choices: [] });
    await show();
    expect(document.querySelector(".bar-keys")).toBeNull();
  });
});

it("opens the app's pages through the Mac app", async () => {
  open = [item("i1", "Send?", { job: { id: "j1", title: "Job", askedIn: "main" } })];
  working = [{ agent: "a5", conversationId: "j2", askedIn: "main", title: "October" }];
  schedules = [reminder("Call Priya", "2026-12-31T17:00:00Z", { conversationId: "r1" })];
  await show();
  for (const row of document.querySelectorAll<HTMLElement>(".bar-open")) row.click();
  for (const name of ["Open Oryxa", "Settings", "Workspace", "Quit"]) await press("button", name);
  // Without a page it is the app's window as it was left.
  expect(opened()).toEqual(["/chat/main", "/chat/main", "/chat/r1", undefined, "/settings"]);
  expect(told.slice(-2)).toEqual([["workspace"], ["quit"]]);
});

it("says how high it is out of sight too, where nothing is drawn", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const fits = () => told.filter(([what]) => what === "fit").length;
  await show();
  expect(fits()).toBeGreaterThan(0);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const before = fits();
  open = [item("i1", "Send?")];
  await act(async () => void dispatchEvent(new Event("focus")));
  await wait(1);
  expect(fits()).toBeGreaterThan(before);
  vi.restoreAllMocks();
});

describe("while it can't show anything", () => {
  it("leads to Sign in when nobody is signed in", async () => {
    await show({ status: "signed-out", person: undefined });
    expect([says(), field()]).toEqual(["You’re signed out.", null]);
    expect(named("button", "Workspace")).toBeUndefined();
    await press("button", "Sign in");
    expect(opened()).toEqual(["/sign-in"]);
  });

  it("says that it looks for the hub, and is there again by itself", async () => {
    fails["hub/frame"] = [503, "http_error"];
    const page = await show();
    expect(says()).toBe("Reconnecting.");
    expect(page.textContent).toContain("comes back by itself");
    fails = {};
    await wait(10_000);
    expect(says()).toBe("Nothing needs you.");
    // What was there stays, and says that it is from before.
    fails["hub/inbox"] = [503, "http_error"];
    await wait(10_000);
    expect(says()).toBe("Nothing needs you.");
    expect(page.textContent).toContain("This is from before.");
  });

  it("asks who is signed in again when the hub refuses them", async () => {
    fails["hub/frame"] = [401, "sign_in_required"];
    const reload = vi.fn();
    await show({ reload });
    expect(reload).toHaveBeenCalled();
  });

  it("with an older hub leaves out the reminder, and hidden asks for nothing", async () => {
    schedules = undefined;
    await show();
    expect(says()).toBe("Nothing needs you.");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const before = reads;
    await wait(60_000);
    expect(reads).toBe(before);
    vi.restoreAllMocks();
  });
});
