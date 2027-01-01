// @vitest-environment happy-dom
// When a notification shows and when it must not. `Shown` stands in for the browser's own.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { isQuiet, type Profile } from "./data/settings.ts";
import { drawWith, ELSEWHERE_MS, notify, type Pictured, tellNews, turn } from "./notify.ts";

const profile: Profile = {
  name: "",
  timeZone: "Asia/Kolkata",
  workStart: "",
  workEnd: "",
  quietStart: "22:00",
  quietEnd: "08:00",
};
const at = (utc: string) => Date.parse(`2026-12-22T${utc}:00Z`);

describe("quiet hours", () => {
  it("may run past midnight, in the person's own zone", () => {
    // 22:00 to 08:00 in Kolkata is 16:30 to 02:30 UTC.
    expect(isQuiet(profile, at("16:29"))).toBe(false);
    expect(isQuiet(profile, at("16:30"))).toBe(true);
    expect(isQuiet(profile, at("20:00"))).toBe(true);
    expect(isQuiet(profile, at("02:29"))).toBe(true);
    expect(isQuiet(profile, at("02:30"))).toBe(false);
    // Tomorrow already in Auckland: 01:00.
    expect(isQuiet({ ...profile, timeZone: "Pacific/Auckland" }, at("12:00"))).toBe(true);
  });

  it("may be within a day, or not set at all", () => {
    const lunch = { ...profile, timeZone: "UTC", quietStart: "12:00", quietEnd: "13:00" };
    expect([at("11:59"), at("12:00"), at("13:00")].map((t) => isQuiet(lunch, t))).toEqual([
      false,
      true,
      false,
    ]);
    expect(isQuiet({ ...profile, quietStart: "", quietEnd: "" }, at("20:00"))).toBe(false);
  });
});

describe("a notification", () => {
  type One = {
    title: string;
    body?: string;
    tag?: string;
    icon?: string;
    onclick?: () => void;
  };
  const shown: One[] = [];
  let looking: boolean;
  let who: string;
  let hub: () => Response;
  const yes = {
    kind: "needs-yes",
    title: "Your agent needs your yes",
    path: "/chat/c1",
    id: "i1",
  } as const;
  const done = { ...yes, kind: "finished", title: "Your agent is done", id: "c1 t1" } as const;

  beforeEach(async () => {
    shown.length = 0;
    looking = false;
    who = "u1";
    hub = () => Response.json({ profile });
    class Shown {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title: string, options?: { body?: string; tag?: string }) {
        shown.push(Object.assign(this, { title, ...options }));
      }
    }
    vi.stubGlobal("Notification", Shown);
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/auth/me")
        ? Response.json({ person: who, email: null, organization: { name: "" }, role: "member" })
        : hub(),
    );
    vi.spyOn(document, "hasFocus").mockImplementation(() => looking);
    // Midday in Kolkata.
    vi.useFakeTimers({ now: at("06:30"), toFake: ["Date", "setTimeout"] });
    await turn("u1", "needs-yes", true);
    await turn("u1", "finished", true);
    await turn("u1", "brief", true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, "", "/");
  });
  const titles = async (ms = ELSEWHERE_MS) => {
    await vi.advanceTimersByTimeAsync(ms);
    return shown.map((one) => one.title);
  };

  it("shows what is turned on, and a click opens its chat", async () => {
    const opened: unknown[] = [];
    const open = (event: Event) => opened.push((event as CustomEvent).detail);
    addEventListener("oryxa-hub:navigate", open);
    notify(yes);
    notify(done);
    expect((await titles()).sort()).toEqual(["Your agent is done", "Your agent needs your yes"]);
    // Tagged, so the same one from two tabs is one: the browser puts the second in its place.
    expect(shown[0]).toMatchObject({ tag: "i1" });
    // Anyone near the screen can read it: the same words for each of its kind.
    const bodies = shown.map(({ title, body }) => `${title}: ${body}`).sort();
    expect(bodies).toEqual([
      "Your agent is done: Open it to see.",
      "Your agent needs your yes: Open it to answer.",
    ]);
    shown[0]?.onclick?.();
    expect(opened).toEqual(["/chat/c1"]);
    removeEventListener("oryxa-hub:navigate", open);
  });

  it("has the picture of its agent, and waits a second for it at the most", async () => {
    const asked: Pictured[] = [];
    drawWith(async (what) => {
      asked.push(what);
      if (what.kind === "done") return new Promise(() => {});
      if (what.kind === "brief") throw new Error("no canvas");
      return "data:image/png;base64,AA==";
    });
    onTestFinished(() => drawWith(undefined));
    notify({ ...yes, agent: "Mila" });
    notify({ ...done, agent: "a1" });
    notify({ ...yes, kind: "brief", title: "Your brief is here", id: "b1" });
    notify({ ...done, id: "r1", title: "You have a reminder", reminder: true });
    expect(await titles()).toHaveLength(3);
    expect(await titles(1000)).toHaveLength(4);
    expect(asked).toEqual([
      { kind: "needs", agent: "Mila" },
      ...[{ kind: "done", agent: "a1" }, { kind: "brief" }, { kind: "reminder" }],
    ]);
    const icons = Object.fromEntries(shown.map(({ title, icon }) => [title, icon]));
    expect(icons).toEqual({
      "Your agent needs your yes": "data:image/png;base64,AA==",
      "You have a reminder": "data:image/png;base64,AA==",
      ...{ "Your agent is done": undefined, "Your brief is here": undefined },
    });
  });

  it("says it is done only when the person is looking elsewhere", async () => {
    looking = true;
    notify(done);
    notify(yes);
    expect(await titles()).toEqual(["Your agent needs your yes"]);
  });

  it("stays silent when that kind is off, or it is someone else's browser now", async () => {
    await turn("u1", "needs-yes", false);
    notify(yes);
    expect(await titles()).toEqual([]);
    who = "u2";
    notify(done);
    expect(await titles()).toEqual([]);
  });

  it("stays silent in quiet hours, and when the hub can't say whether they are", async () => {
    vi.setSystemTime(at("20:00"));
    notify(yes);
    expect(await titles()).toEqual([]);
    vi.setSystemTime(at("06:30"));
    hub = () => Response.json({ ok: false, code: "unexpected" }, { status: 503 });
    notify(yes);
    expect(await titles()).toEqual([]);
  });

  const item = (id: string, more: object = {}) => ({
    ...{ id, kind: "approval" as const, agent: "Lawyer", conversationId: "c1" },
    ...more,
  });
  const frame = { displayName: null, inboxCount: 0 };
  /** Another window of the same browser: what it has heard of is its own. */
  const inAnother = (work: () => void) => {
    const kept = sessionStorage.getItem("oryxa.seen");
    sessionStorage.clear();
    work();
    sessionStorage.setItem("oryxa.seen", kept ?? "null");
  };

  it("tells of a job's question where they asked for the job, unless its own chat is in front", async () => {
    const opened: unknown[] = [];
    const open = (event: Event) => opened.push((event as CustomEvent).detail);
    addEventListener("oryxa-hub:navigate", open);
    const asks = (id: string) => item(id, { conversationId: "j1", askedIn: "m1" });
    tellNews("u1", { ...frame, waiting: [] });
    tellNews("u1", { ...frame, waiting: [asks("i1")] });
    expect(await titles()).toEqual(["Lawyer needs your yes"]);
    shown[0]?.onclick?.();
    expect(opened).toEqual(["/chat/m1"]);
    // It stands before them in either.
    looking = true;
    for (const [n, chat] of ["m1", "j1"].entries()) {
      history.replaceState(null, "", `/chat/${chat}`);
      tellNews("u1", { ...frame, waiting: [asks("i1"), asks(`here${n}`)] });
      expect(await titles()).toHaveLength(1);
    }
    history.replaceState(null, "", "/chat/c9");
    tellNews("u1", { ...frame, waiting: [asks("i3")] });
    expect(await titles()).toHaveLength(2);
    removeEventListener("oryxa-hub:navigate", open);
  });

  it("tells of what is new in any chat and of a brief, once, and not of what was there", async () => {
    tellNews("u1", { ...frame, waiting: [item("old")], brief: "b1" });
    const waiting = [
      item("i2", { kind: "question", agent: "Your agent", conversationId: null }),
      ...[item("i1"), item("old")],
    ];
    expect(tellNews("u1", { ...frame, waiting, brief: "b1" })).toBe(false);
    expect(tellNews("u1", { ...frame, waiting, brief: "b2" })).toBe(true);
    // Read again by the minute, and by the page after a reload, which keeps its own storage.
    expect(tellNews("u1", { ...frame, waiting, brief: "b2" })).toBe(false);
    expect((await titles()).sort()).toEqual([
      "Lawyer needs your yes",
      "Your agent has a question",
      "Your brief is here",
    ]);
    const opened: unknown[] = [];
    const open = (event: Event) => opened.push((event as CustomEvent).detail);
    addEventListener("oryxa-hub:navigate", open);
    for (const one of shown.toSorted((a, b) => a.title.localeCompare(b.title))) one.onclick?.();
    removeEventListener("oryxa-hub:navigate", open);
    expect(opened).toEqual(["/chat/c1", "/inbox", "/chat/b2"]);
  });

  it("opens a brief where it was said, and tells of each day's though that is the same chat", async () => {
    const opened: unknown[] = [];
    const open = (event: Event) => opened.push((event as CustomEvent).detail);
    addEventListener("oryxa-hub:navigate", open);
    tellNews("u1", { ...frame, brief: "b1", briefIn: "m1" });
    for (const brief of ["b2", "b3"]) {
      expect(tellNews("u1", { ...frame, brief, briefIn: "m1" })).toBe(true);
      // Said there a moment after it was made, it is the same one.
      expect(tellNews("u1", { ...frame, brief })).toBe(false);
    }
    expect(await titles()).toEqual(["Your brief is here", "Your brief is here"]);
    for (const one of shown) one.onclick?.();
    removeEventListener("oryxa-hub:navigate", open);
    expect(opened).toEqual(["/chat/m1", "/chat/m1"]);
  });

  it("tells of a chat that finished after a minute or more, once with the open chat's own word", async () => {
    const ended = (conversationId: string, more: object = {}) => ({
      ...{ conversationId, agent: "a1", name: "Lawyer", turn: "t1" },
      ...{ at: "2026-12-22T06:29:00.000Z", failed: false, long: true, ...more },
    });
    tellNews("u1", { ...frame, unseen: [ended("old")] });
    const unseen = [
      ...[ended("c1"), ended("c2", { long: false }), ended("c3", { failed: true })],
      ended("old"),
    ];
    expect(tellNews("u1", { ...frame, unseen })).toBe(false);
    // The chat's own page, behind another window, says the same of that turn.
    notify({ ...done, id: "c1 t1" });
    tellNews("u1", { ...frame, unseen });
    expect(await titles()).toHaveLength(1);
    // Its next turn is another thing, and none is told of while they look at the app.
    tellNews("u1", { ...frame, unseen: [ended("c1", { turn: "t2" })] });
    expect(await titles()).toEqual([expect.any(String), "Lawyer is done"]);
    expect(shown[1]).toMatchObject({ tag: "c1 t2" });
    // Never what it is about.
    tellNews("u1", { ...frame, unseen: [ended("c4", { reminder: true })] });
    expect((await titles()).at(-1)).toBe("You have a reminder");
    looking = true;
    tellNews("u1", { ...frame, unseen: [ended("c1", { turn: "t3" })] });
    expect(await titles()).toHaveLength(3);
  });

  it("never says what anything is about, though the frame has it for the page", async () => {
    const title = "Letter to the lawyer";
    const working = [{ agent: "a1", conversationId: "c1", title, progress: { done: 1, of: 2 } }];
    tellNews("u1", { ...frame, working });
    tellNews("u1", {
      ...frame,
      working,
      waiting: [{ ...item("i1"), title } as never],
      brief: "b1",
    });
    expect(await titles()).toHaveLength(2);
    expect(JSON.stringify(shown)).not.toContain(title);
  });

  it("is one from two windows, though the second reads it a minute later", async () => {
    tellNews("u1", { ...frame, waiting: [] });
    inAnother(() => {
      tellNews("u1", { ...frame, waiting: [] });
      tellNews("u1", { ...frame, waiting: [item("i1")] });
    });
    expect(await titles()).toEqual(["Lawyer needs your yes"]);
    tellNews("u1", { ...frame, waiting: [item("i1")] });
    expect(await titles(60_000)).toHaveLength(1);
  });

  it("is none for the chat they are looking at, from another window either", async () => {
    history.replaceState(null, "", "/chat/c1");
    // The window behind hears first, and waits for the one in front.
    notify(yes);
    await vi.advanceTimersByTimeAsync(ELSEWHERE_MS / 2);
    looking = true;
    notify(yes);
    await vi.advanceTimersByTimeAsync(10);
    looking = false;
    expect(await titles()).toEqual([]);
    // In front, but with another chat open.
    looking = true;
    notify({ ...yes, id: "i3", path: "/chat/c2" });
    expect(await titles(10)).toEqual(["Your agent needs your yes"]);
  });

  it("tells one person nothing of what another heard here, and takes an older hub's frame", async () => {
    tellNews("u1", { ...frame, waiting: [item("i1")] });
    who = "u2";
    await turn("u2", "needs-yes", true);
    expect(tellNews("u2", { ...frame, waiting: [item("i2")] })).toBe(false);
    expect(tellNews("u2", frame)).toBe(false);
    expect(await titles()).toEqual([]);
  });

  it("asks the hub nothing while the browser does not allow notifications", async () => {
    const asked = vi.fn();
    vi.stubGlobal("fetch", asked);
    vi.stubGlobal("Notification", { permission: "denied" });
    notify(yes);
    vi.stubGlobal("Notification", undefined);
    notify(yes);
    expect(await titles()).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });
});
