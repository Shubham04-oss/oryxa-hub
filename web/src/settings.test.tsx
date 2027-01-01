// @vitest-environment happy-dom
// Settings as a person uses it: its pages, finding a setting, the notification switches, who answers and
// what is used of their plan, the workspace folder and Open at login. The page You has its own tests in
// day.test.tsx. `mac` stands in for the bridge the Mac app gives the page (window.thisMac).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentView } from "./agents.tsx";
import { endSession, type Session, SessionProvider } from "./auth.tsx";
import type { Settings } from "./data/settings.ts";
import {
  type App,
  type Check,
  keptSeat,
  type Model,
  type PlanUse,
  type ThisMac,
} from "./data/this-mac.ts";
import { turnedOn } from "./notify.ts";
import { SETTINGS } from "./pages/settings/find.ts";
import { SettingsView } from "./pages/settings.tsx";
import { key, loading, noop, ready, render, type as typeIn, unreachable } from "./test-kit.tsx";
import type { Load } from "./ui.tsx";

const person = {
  id: "u1",
  email: "a@example.com",
  organizationName: "Acme",
  role: "member",
  standIn: false,
};
const settings: Settings = {
  profile: {
    name: "Asha",
    timeZone: "Asia/Kolkata",
    workStart: "09:00",
    workEnd: "18:00",
    quietStart: "22:00",
    quietEnd: "08:00",
  },
};

/** A Mac where `app` gives these answers in turn, the last again and again. The other is missing. */
function mac(app: App, ...answers: Check[]) {
  let atLogin = false;
  const next = (asked: App): Check =>
    asked !== app
      ? { status: "not_installed" }
      : ((answers.length > 1 ? answers.shift() : answers[0]) as Check);
  return {
    version: vi.fn(async () => "0.2.0"),
    check: vi.fn(async (asked: App) => next(asked)),
    signIn: vi.fn(async (asked: App) => next(asked)),
    openWorkspace: vi.fn(async () => {}),
    opensAtLogin: vi.fn(async () => atLogin),
    openAtLogin: vi.fn(async (on: boolean) => {
      atLogin = on;
    }),
  } satisfies ThisMac;
}

let root: Root;
let page: HTMLElement;
/** What the person can see: a tab's content stays on the page, hidden, while another shows. */
const text = () =>
  [...page.querySelectorAll("[role=tabpanel]:not([hidden]), [role=tablist]")]
    .map((el) => el.textContent)
    .join(" ");
const named = (role: string, name: string, within: ParentNode = page) =>
  [
    ...within.querySelectorAll<HTMLElement>(
      { button: "button:not([role])", searchbox: "input[type=search]" }[role] ?? `[role=${role}]`,
    ),
  ].find((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === name);
const press = (role: string, name: string, within?: ParentNode) =>
  act(async () => {
    const el = named(role, name, within);
    if (!el) throw new Error(`no ${role} "${name}" in: ${text()}`);
    el.click();
  });
const field = (label: string) =>
  page.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
const type = (label: string, value: string) =>
  act(async () => {
    // React listens to the element's own setter, so go round it, as typing does.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field(label),
      value,
    );
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
const show = (
  load: Load<Settings> = { state: "ready", data: settings },
  more: Partial<Parameters<typeof SettingsView>[0]> = {},
) =>
  act(async () => {
    root.render(
      <SessionProvider value={{ person } as unknown as Session}>
        <SettingsView
          load={load}
          retry={noop}
          person={person}
          onSignOut={noop}
          onExport={noop}
          {...more}
        />
      </SessionProvider>,
    );
  });
/** One of the pages that only the Mac app has, with the bridge in place. */
async function onMac<Bridge extends ThisMac>(bridge: Bridge, tab: string) {
  window.thisMac = bridge;
  await show();
  await press("tab", tab);
  return bridge;
}
const thisMac = <Bridge extends ThisMac>(bridge: Bridge) => onMac(bridge, "This Mac");
const models = <Bridge extends ThisMac>(bridge: Bridge) => onMac(bridge, "Models and usage");
/** What the page says that the hub has counted. */
let usage: (() => Response) | undefined;
/** The window of a phone, for this test alone. */
function tiny() {
  const { innerWidth } = window;
  window.innerWidth = 390;
  onTestFinished(() => {
    window.innerWidth = innerWidth;
  });
}

beforeEach(() => {
  // A hub that takes every save: Settings saves by itself.
  usage = undefined;
  vi.stubGlobal("fetch", async (url: string) =>
    String(url).endsWith("hub/usage")
      ? (usage?.() ?? Response.json({ ok: false, code: "not_found" }, { status: 404 }))
      : Response.json({ ok: true }),
  );
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  delete window.thisMac;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("settings tabs", () => {
  it("opens on You, and shows one tab's content at a time", async () => {
    await show();
    expect(named("tab", "You")?.getAttribute("aria-selected")).toBe("true");
    expect(text()).toContain("Name");
    expect(text()).not.toContain("a@example.com");
    await press("tab", "Account");
    expect(text()).toContain("a@example.com");
    expect(text()).not.toContain("Name");
  });

  it("keeps what was typed while the person looks at another tab", async () => {
    await show();
    await type("Name", "Ash");
    await press("tab", "Account");
    await press("tab", "You");
    expect(field("Name").value).toBe("Ash");
  });

  it("shows a saved name on Account at once", async () => {
    await show();
    field("Name").focus();
    await type("Name", "Noor");
    await press("tab", "Account");
    expect(text()).toContain("Asha");
    // Leaving the name saves it.
    await act(async () => field("Name").blur());
    await act(() => vi.waitFor(() => expect(text()).toContain("Noor")));
    expect(text()).not.toContain("Asha");
  });

  it("the arrow keys go down its list", async () => {
    await show();
    await key(named("tab", "You") as Element, "ArrowDown");
    expect(document.activeElement).toBe(named("tab", "Notifications"));
  });

  it("the smallest window has the list, or a page and the way back to the list", async () => {
    tiny();
    await show();
    const shows = () => page.querySelector<HTMLElement>(".set")?.dataset.shows;
    expect(shows()).toBe("list");
    // The one that is picked already opens too.
    await press("tab", "You");
    expect(shows()).toBe("page");
    await press("button", "All settings");
    expect(shows()).toBe("list");
    await press("tab", "Account");
    expect([shows(), named("tab", "Account")?.getAttribute("aria-selected")]).toEqual([
      "page",
      "true",
    ]);
    // By an address that names one, it is there at once.
    await act(async () => root.render(null));
    await show(undefined, { tab: "account" });
    expect(shows()).toBe("page");
  });

  it("has no page for this Mac or its apps in a browser, or in a Mac app without the bridge", async () => {
    await show();
    expect(named("tab", "Account")).toBeDefined();
    expect(named("tab", "This Mac")).toBeUndefined();
    expect(named("tab", "Models and usage")).toBeUndefined();
  });

  it("has the person's own pages, then the team's by its name, and those of an admin for no other", async () => {
    await show();
    expect(text()).toContain("Personal");
    expect(text()).toContain("Acme");
    expect(named("tab", "Team")).toBeDefined();
    expect(named("tab", "Organization")).toBeUndefined();
    expect(named("tab", "Audit")).toBeUndefined();

    // A regular member requesting tab="org" or "audit" falls back cleanly to You.
    await act(async () => {
      root.render(
        <SettingsView
          tab="org"
          load={{ state: "ready", data: settings }}
          retry={noop}
          person={person}
          onSignOut={noop}
          onExport={noop}
        />,
      );
    });
    expect(named("tab", "You")?.getAttribute("aria-selected")).toBe("true");

    // Owners and admins see Organization and Audit.
    for (const role of ["admin", "owner"] as const) {
      await act(async () => {
        root.render(
          <SettingsView
            load={{ state: "ready", data: settings }}
            retry={noop}
            person={{ ...person, role }}
            onSignOut={noop}
            onExport={noop}
          />,
        );
      });
      expect(named("tab", "Team")).toBeDefined();
      expect(named("tab", "Organization")).toBeDefined();
      expect(named("tab", "Audit")).toBeDefined();
    }
  });
});

describe("notifications", () => {
  let answer: NotificationPermission;
  const asks = vi.fn(async () => {
    browser.permission = answer;
    return answer;
  });
  const browser = { permission: "default" as NotificationPermission, requestPermission: asks };
  const on = (name: string) => named("switch", name)?.getAttribute("aria-checked");
  const open = async (load?: Load<Settings>) => {
    await show(load);
    await press("tab", "Notifications");
  };

  beforeEach(() => {
    browser.permission = "default";
    asks.mockClear();
    vi.stubGlobal("Notification", browser);
  });

  it("starts off, and asks the browser only once a switch is turned on", async () => {
    answer = "granted";
    await open();
    const three = () => [on("Needs your yes"), on("Morning brief"), on("Finished a task")];
    expect(three()).toEqual(["false", "false", "false"]);
    expect(asks).not.toHaveBeenCalled();
    await press("switch", "Needs your yes");
    expect(asks).toHaveBeenCalledTimes(1);
    expect(three()).toEqual(["true", "false", "false"]);
  });

  it("shows how one looks, of what is on, until it is pressed or Escape", async () => {
    answer = "granted";
    await open();
    const example = () => named("button", "Close this example")?.textContent;
    await press("button", "Show an example");
    // Nothing rings, so there is nothing to show.
    expect(example()).toBeUndefined();
    await press("switch", "Finished a task");
    await press("button", "Show an example");
    expect(example()).toBe("Your agent is donenowOpen it to see.");
    await act(async () => named("button", "Close this example")?.focus());
    await press("button", "Close this example");
    // The keyboard goes back to where it came from.
    expect(document.activeElement).toBe(named("button", "Show an example"));
    expect(example()).toBeUndefined();
    const left = vi.fn();
    addEventListener("keydown", left);
    onTestFinished(() => removeEventListener("keydown", left));
    await press("button", "Show an example");
    await key(document.body, "Escape");
    expect(example()).toBeUndefined();
    // Settings, which closes by it too, sees that it was for this.
    expect(left.mock.lastCall?.[0].defaultPrevented).toBe(true);
  });

  it("names their own agents in it: the first of the others, and the main one with none", async () => {
    answer = "granted";
    const agent = (name: string, main = false) => ({ name, main, character: 1 }) as AgentView;
    await show(undefined, { tab: "notify", agents: [agent("Atlas", true), agent("Mila")] });
    await press("switch", "Needs your yes");
    await press("button", "Show an example");
    expect(text()).toContain("Mila needs your yes");
    await show(undefined, { tab: "notify", agents: [agent("Atlas", true)] });
    expect(text()).toContain("Atlas needs your yes");
  });

  it("keeps each switch for this person alone, until they sign out", async () => {
    answer = "granted";
    await open();
    await press("switch", "Needs your yes");
    await press("switch", "Finished a task");
    await press("switch", "Needs your yes");
    expect(turnedOn("u1")).toEqual(["finished"]);
    expect(turnedOn("u2")).toEqual([]);
    // The browser took its yes back: nothing would show, so nothing says it is on.
    browser.permission = "denied";
    expect(turnedOn("u1")).toEqual([]);
    browser.permission = "granted";
    await endSession({ signOut: async () => ({ ok: true }) });
    expect(turnedOn("u1")).toEqual([]);
  });

  it("says so when the browser refuses, or has no notifications, and stays off", async () => {
    answer = "denied";
    await open();
    const inView = vi.spyOn(Element.prototype, "scrollIntoView");
    await press("switch", "Finished a task");
    expect(on("Finished a task")).toBe("false");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("does not allow");
    // It stands under the switches, which a short window has no room for.
    expect(inView.mock.contexts).toEqual([page.querySelector("[role=alert]")]);
    answer = "granted";
    await press("switch", "Finished a task");
    expect(on("Finished a task")).toBe("true");
    expect(page.querySelector("[role=alert]")).toBeNull();

    vi.stubGlobal("Notification", undefined);
    await act(async () => root.render(null));
    await open();
    await press("switch", "Needs your yes");
    expect(on("Needs your yes")).toBe("false");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("does not allow");
  });

  it("sets the same quiet hours as You, which saves them by itself", async () => {
    const sent: Settings["profile"][] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.body) sent.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    });
    await open();
    expect(named("button", "Quiet starts: 22:00")).toBeDefined();
    await press("button", "Quiet ends: 08:00");
    await press("menuitemradio", "07:30", document);
    expect(named("button", "Quiet ends: 07:30")).toBeDefined();
    expect(sent.at(-1)).toMatchObject({ quietStart: "22:00", quietEnd: "07:30" });
    await press("tab", "You");
    expect(named("button", "Quiet ends: 07:30")).toBeDefined();
  });
});

describe("Find a setting", () => {
  const search = () => named("searchbox", "Find a setting") as HTMLInputElement;
  const hits = () => [...page.querySelectorAll(".set-hit")].map((el) => el.textContent);
  const look = (words: string) => typeIn(search(), words);

  it("lists what has the word, with its page, and goes to the row and marks it", async () => {
    vi.useFakeTimers();
    await show();
    const inView = vi.spyOn(Element.prototype, "scrollIntoView");
    await look("own");
    // Neither the team's other pages nor this Mac's are there for a member in a browser.
    expect(hits()).toEqual(["RolesTeam"]);
    // And what the Team page keeps from them is not found either.
    await look("invitation");
    expect(hits()).toEqual([]);
    await look("export");
    expect(hits()).toEqual(["ExportAccount"]);
    await key(search(), "Enter");
    expect(named("tab", "Account")?.getAttribute("aria-selected")).toBe("true");
    expect([search().value, hits()]).toEqual(["", []]);
    const row = page.querySelector("[data-marked]");
    expect(row?.textContent).toContain("Your settings, in one file.");
    expect(inView.mock.contexts).toContain(row);
    expect(document.activeElement).toBe(named("button", "Export"));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(page.querySelector("[data-marked]")).toBeNull();
  });

  it.each([
    ["Memory", "Find in memory"],
    ["Forget everything", "Forget everything…"],
    ["Invite someone", "Teammate email"],
    ["Roles", "Name"],
    ["Removed members", "Show"],
    ["Organization name", "Organization name"],
    ["New owner", "New owner: Choose teammate"],
    ["Audit", "Who"],
    ["Team usage", "Show"],
  ])("goes to %s, though the hub is still to say what there is", async (name, control) => {
    const [ada, ben] = ["owner", "member"].map((role, i) => ({
      ...{ id: `u${i + 1}`, displayName: role, title: "", email: null, role, timeZone: "" },
      ...{ status: "active", joinedAt: "2026-01-01T00:00:00Z", removedAt: null },
    }));
    vi.stubGlobal("fetch", async (url: string) => {
      const isGone = url.includes("status=removed");
      return Response.json({
        members: isGone ? [{ ...ben, id: "u3" }] : [ada, ben],
        organization: { name: "Acme", activeMembers: 2, pendingInvitations: 0 },
        ...{ invitations: [], events: [], nextCursor: null },
      });
    });
    const memories = [{ id: "m1", content: "Likes tea", createdAt: "2026-01-01T00:00:00Z" }];
    await show(undefined, {
      person: { ...person, role: "owner" },
      memories: { state: "ready", data: { memories } },
    });
    await look(name);
    await key(search(), "Enter");
    await vi.waitFor(() => {
      const { activeElement: at } = document;
      expect(at?.getAttribute("aria-label") ?? at?.textContent).toBe(control);
      expect(at?.closest("[role=tabpanel]")).not.toBeNull();
    });
  });

  it("an admin does not find what only an owner has", async () => {
    await show(undefined, { person: { ...person, role: "admin" } });
    await look("owner");
    expect(hits()).toEqual(["RolesTeam"]);
    await look("invit");
    expect(hits()).toEqual(["Invite someoneTeam"]);
  });

  it("says when there is nothing, and Escape takes the words away before it leaves", async () => {
    await show();
    await look("zebra");
    expect(page.querySelector(".set-none")?.textContent).toBe("Nothing with that name.");
    const left = vi.fn();
    addEventListener("keydown", left);
    onTestFinished(() => removeEventListener("keydown", left));
    await key(search(), "Escape");
    expect([search().value, left.mock.lastCall?.[0].defaultPrevented]).toEqual(["", true]);
    await key(search(), "Escape");
    expect(left.mock.lastCall?.[0].defaultPrevented).toBe(false);
  });

  it("changes nothing by going there: the keyboard is on what is picked", async () => {
    window.thisMac = {
      ...mac("claude", { status: "ready" }),
      models: async () => [{ id: "one", name: "One", efforts: ["low", "high"] }],
    };
    const likes = { claude: { effort: "high" } };
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "u1", seat: "claude", likes }));
    await show();
    await look("effort");
    await key(search(), "Enter");
    expect(document.activeElement).toBe(named("radio", "High"));
    expect(JSON.parse(localStorage.getItem("oryxa.seat") ?? "{}").likes).toEqual(likes);
  });

  it("is walked by the arrow keys", async () => {
    await show();
    await look("notifications");
    search().focus();
    await key(search(), "ArrowDown");
    expect(document.activeElement?.textContent).toContain("Needs your yes");
    await key(document.activeElement as Element, "ArrowUp");
    expect(document.activeElement).toBe(search());
  });

  it("knows every row by the name it has on its page", async () => {
    window.thisMac = {
      ...mac("claude", { status: "ready" }),
      browser: {} as ThisMac["browser"],
      setLook: async () => {},
      shortcut: async () => ({
        value: "Off",
        taken: false,
        choices: [{ value: "Off", name: "Off" }],
      }),
      models: async () => [{ id: "one", name: "One", efforts: ["low"] }],
      smallModel: async () => null,
    };
    usage = () => Response.json({ cloudReplies: 1, agents: {} });
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "u1", seat: "claude" }));
    const profile = { ...settings.profile, title: "", awayUntil: "" };
    await show({ state: "ready", data: { profile } });
    // The other pages are not made of these rows yet.
    const own: readonly string[] = ["you", "models", "notify", "account", "mac"];
    const missing: string[] = [];
    for (const [name, tab] of SETTINGS.filter(([, tab]) => own.includes(tab))) {
      await look(name);
      const hit = [...page.querySelectorAll<HTMLElement>(".set-hit")].find(
        (el) => el.firstElementChild?.textContent === name,
      );
      await act(async () => hit?.click());
      if (!page.querySelector("[role=tabpanel]:not([hidden]) [data-marked]"))
        missing.push(`${tab}: ${name}`);
    }
    expect(missing).toEqual([]);
  });
});

describe.each([
  {
    app: "claude",
    other: "codex",
    name: "Claude",
    program: "Claude Code",
    get: "https://claude.com/product/claude-code",
  },
  {
    app: "codex",
    other: "claude",
    name: "Codex",
    program: "Codex",
    get: "https://developers.openai.com/codex/cli",
  },
] as const)("$name in Models and usage", ({ app, other, name, program, get }) => {
  const tile = (of: string = name) =>
    [...page.querySelectorAll<HTMLElement>(".set-tile")].find((el) =>
      el.textContent?.startsWith(of),
    ) as HTMLElement;
  /** The words of its tile, and of the block under them, which is about the one that is shown. */
  const stands = (of: string = name) => tile(of).textContent?.slice(of.length);
  const region = () => page.querySelector(`section[aria-label="${name}"]`) as HTMLElement;
  const picked = () => tile().querySelector(".icon:nth-child(2)") !== null;
  const pick = async (bridge: ThisMac) => {
    await models(bridge);
    await act(async () => tile().click());
  };

  it("says that it is ready, on the person's own plan, and is picked by a press", async () => {
    await pick(mac(app, { status: "ready", plan: "Max" }));
    expect([stands(), picked()]).toEqual(["Ready, on your own plan", true]);
    expect(keptSeat("u1")).toBe(app);
    expect(text()).toContain("Your logins stay with your own apps. We never read them.");
    // showing the plan's name is the owner's call, not made yet
    expect(text()).not.toContain("Max");
  });

  it("signs in: waits on the browser, then says what it answered", async () => {
    let finish: (check: Check) => void = noop;
    const bridge = mac(app, { status: "signed_out" });
    bridge.signIn.mockImplementation(() => new Promise((done) => (finish = done)));
    await pick(bridge);
    expect(stands()).toBe("You’re signed out");
    await press("button", "Sign in");
    expect(bridge.signIn).toHaveBeenCalledWith(app);
    expect(stands()).toBe("Finish in your browser");
    expect(named("button", "Sign in")).toBeUndefined();
    // the other one goes on as it was
    expect(stands(other === "claude" ? "Claude" : "Codex")).toBe("Not on this Mac");
    await act(async () => finish({ status: "ready" }));
    expect(stands()).toBe("Ready, on your own plan");
  });

  it("still waits on the browser after a look at another page, and asks only once", async () => {
    let finish: (check: Check) => void = noop;
    const bridge = mac(app, { status: "signed_out" });
    bridge.signIn.mockImplementation(() => new Promise((done) => (finish = done)));
    await pick(bridge);
    await press("button", "Sign in");
    await press("tab", "You");
    await press("tab", "Models and usage");
    expect(stands()).toBe("Finish in your browser");
    await act(async () => finish({ status: "ready" }));
    expect(stands()).toBe("Ready, on your own plan");
    expect(bridge.signIn).toHaveBeenCalledTimes(1);
  });

  it("offers Sign in again when the sign-in breaks", async () => {
    const bridge = mac(app, { status: "signed_out" });
    bridge.signIn.mockRejectedValue(new Error("closed"));
    await pick(bridge);
    await press("button", "Sign in");
    expect(region().textContent).toContain(`You’re signed out of ${name}`);
    expect(named("button", "Sign in")).toBeDefined();
  });

  it("is only looked at while it is not on this Mac, and picked once it is", async () => {
    const answers: Check = { status: "not_installed" };
    const bridge = mac(app, answers);
    await pick(bridge);
    expect([stands(), picked(), keptSeat("u1")]).toEqual(["Not on this Mac", false, "cloud"]);
    expect(region().textContent).toContain(`${program} isn’t on this Mac`);
    const link = region().querySelector("a");
    expect([link?.textContent, link?.href]).toEqual([`Get ${name}`, get]);
    Object.assign(answers, { status: "ready" });
    await press("button", "Check again");
    expect([stands(), picked(), keptSeat("u1")]).toEqual(["Ready, on your own plan", true, app]);
  });

  it("asks for an update when it is too old", async () => {
    await pick(mac(app, { status: "too_old" }));
    expect(stands()).toBe("Too old");
    expect(region().textContent).toContain(`${program} is too old`);
    expect(named("button", "Check again")).toBeDefined();
    expect(region().querySelector("a")).toBeNull();
  });

  it("says until when a plan is used up: the day by its date where its name could mean today", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 9, 0), toFake: ["Date"] });
    for (const [until, said] of [
      [new Date(2026, 11, 22, 18, 0).toISOString(), "Used up until 18:00"],
      [new Date(2026, 11, 24, 18, 0).toISOString(), "Used up until Thu 18:00"],
      [new Date(2026, 11, 29, 9, 0).toISOString(), "Used up until 29 Dec, 09:00"],
      [undefined, "Used up"],
      ["soon", "Used up"],
    ]) {
      await act(async () => root.render(null));
      await models(mac(app, { status: "limit", until }));
      expect(stands()).toBe(said);
    }
  });

  it("offers another look when the Mac app doesn't answer", async () => {
    const bridge = mac(app, { status: "ready" });
    bridge.check.mockRejectedValueOnce(new Error("no answer"));
    bridge.check.mockRejectedValueOnce(new Error("no answer"));
    await pick(bridge);
    expect(stands()).toBe("Could not check");
    await press("button", "Check again");
    expect(stands()).toBe("Ready, on your own plan");
  });
});

describe("what is used, and how the one picked works", () => {
  const now = new Date(2026, 11, 31, 10, 50);
  const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
  const opus: Model = { id: "opus", name: "Opus 5.6", efforts: ["low", "high", "xhigh"] };
  const haiku: Model = { id: "haiku", name: "Haiku 5.5", efforts: [] };
  /** A Mac app that says all of it. */
  const newer = (more: Partial<ThisMac> = {}) => ({
    ...mac("claude", { status: "ready" }),
    browser: {} as ThisMac["browser"],
    workspace: async () => "~/Projects/site",
    models: async () => [opus, haiku],
    usage: async (): Promise<PlanUse> => ({
      session: { used: 38.4, until: later(4) },
      week: { used: 100, until: later(96) },
      models: [{ name: "Fable", used: 24 }],
      at: new Date(now.getTime() - 61_000).toISOString(),
    }),
    ...more,
  });
  /** Each part's words, without the letter that Base UI hides in a bar so that a screen reader finds it. */
  const used = () =>
    [...page.querySelectorAll(".set-used")].map((el) => el.textContent?.replace("%x", "%"));
  const foot = () =>
    page.querySelector('section[aria-label="Used so far"] .set-foot')?.textContent ?? "";
  const rows = () =>
    [...page.querySelectorAll("[role=tabpanel]:not([hidden]) .set-name")].map(
      (el) => el.textContent,
    );
  const kept = () => JSON.parse(localStorage.getItem("oryxa.seat") ?? "{}");

  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "u1", seat: "claude" }));
  });

  it("shows each part of the plan, when it starts again, who says so, and our cloud's replies", async () => {
    usage = () => Response.json({ cloudReplies: 1234, agents: {} });
    await models(newer());
    expect(used()).toEqual([
      "Session38%Starts again at 14:50",
      "Week100%Used up. Starts again on Monday",
      "Week, Fable24%",
      "Our cloud1,234replies this month",
    ]);
    expect(foot()).toBe("From Claude itself, a minute ago.");
    expect(named("progressbar", "Session")?.getAttribute("aria-valuenow")).toBe("38");
  });

  it("leaves out what an older hub does not count, and says when an app does not say", async () => {
    await models(newer({ usage: async () => null }));
    expect(used()).toEqual([]);
    expect(foot()).toBe("");
    usage = () => Response.json({ cloudReplies: 1, agents: {} });
    await act(async () => root.render(null));
    await models(newer({ usage: async () => null }));
    expect(used()).toEqual(["Our cloud1reply this month"]);
    expect(foot()).toBe("Claude doesn’t say how much is used.");
  });

  it("has the hub's part say that it can't be reached, and the rest is there", async () => {
    usage = () => Response.json({ ok: false, code: "unexpected" }, { status: 503 });
    await models(newer());
    expect(used().at(-1)).toBe("Our cloudCannot reach the hub.");
    expect(used()).toHaveLength(4);
  });

  it("picks the model, how long it thinks and where it works, as the message box does", async () => {
    await models(newer());
    expect(rows()).toEqual(["Model", "Effort", "Commands and files", "When the plan is used up"]);
    expect(text()).toContain("It decides");
    await press("radio", "Extra high");
    expect(text()).toContain("Extra high");
    await press("radio", "This Mac");
    expect(text()).toContain("In ~/Projects/site");
    await press("button", "Model: Opus 5.6");
    await press("menuitemradio", "Haiku 5.5", document);
    // It has no steps to pick from.
    expect(rows()).not.toContain("Effort");
    expect(kept()).toMatchObject({
      seat: "claude",
      work: "mac",
      likes: { claude: { model: "haiku", effort: "xhigh" } },
    });
  });

  it("keeps the small model of each app on this Mac: its own one, another, or none", async () => {
    let small: string | null = null;
    const setSmallModel = vi.fn(async (_: App, model: string | null) => {
      small = model;
    });
    const bridge = newer({ smallModel: async () => small, setSmallModel });
    const now = () =>
      page.querySelector('[aria-label^="Small model: "]')?.getAttribute("aria-label")?.slice(13);
    await models(bridge);
    expect(rows().slice(0, 3)).toEqual(["Model", "Effort", "Small model"]);
    expect(now()).toBe("Automatic");
    await press("button", "Small model: Automatic");
    expect(
      [...document.querySelectorAll("[role=menuitemradio]")].map((el) => el.textContent),
    ).toEqual(["Automatic", "Opus 5.6", "Haiku 5.5", "Off"]);
    for (const [name, id] of [
      ["Haiku 5.5", "haiku"],
      ["Off", "off"],
      ["Automatic", null],
    ] as const) {
      if (name !== "Haiku 5.5") await press("button", `Small model: ${now()}`);
      await press("menuitemradio", name, document);
      expect(setSmallModel).toHaveBeenLastCalledWith("claude", id);
      expect(now()).toBe(name);
    }
    // One that was not kept is not shown as if it was.
    setSmallModel.mockRejectedValueOnce(new Error("full"));
    await press("button", "Small model: Automatic");
    await press("menuitemradio", "Off", document);
    expect(now()).toBe("Automatic");
    expect(text()).toContain("Could not save. Try again.");
    // The app answers with its own one in place of a model that is gone.
    small = "gone";
    await act(async () => root.render(null));
    await models(bridge);
    expect(now()).toBe("Automatic");
  });

  it("keeps what is to happen once the plan is used up, of what can go on for it", async () => {
    await models(newer());
    await press("button", "When the plan is used up: Ask me");
    const picks = () =>
      [...document.querySelectorAll("[role=menuitemradio]")].map((el) => el.textContent);
    // Codex is not on this Mac.
    expect(picks()).toEqual(["Ask me", "Wait until it is back"]);
    await press("menuitemradio", "Wait until it is back", document);
    expect(kept().spent).toBe("wait");
    await act(async () => root.render(null));
    await models({ ...newer(), check: async () => ({ status: "ready" }) });
    await press("button", "When the plan is used up: Wait until it is back");
    await press("menuitemradio", "Go on with Codex", document);
    expect(kept()).toMatchObject({ seat: "claude", spent: "codex" });
  });

  it("has less in a Mac app before 0.7.0, and nothing to pick for our cloud", async () => {
    await models(mac("claude", { status: "ready" }));
    expect(rows()).toEqual(["When the plan is used up"]);
    await act(async () => [...page.querySelectorAll<HTMLElement>(".set-tile")].at(-1)?.click());
    expect(kept().seat).toBe("cloud");
    expect(text()).toContain("It answers only when you pick it, and never takes over by itself.");
    expect(rows()).toEqual(["Model", "Commands and files"]);
  });
});

describe("this Mac", () => {
  const bridge = () => mac("claude", { status: "ready" });

  it("says the app's version", async () => {
    await thisMac(bridge());
    expect(text()).toContain("Version 0.2.0");
  });

  it("opens the workspace folder", async () => {
    const open = await thisMac(bridge());
    expect(text()).toContain("~/Oryxa/Workspace");
    await press("button", "Open the workspace");
    expect(open.openWorkspace).toHaveBeenCalledTimes(1);
  });

  it("shows Open at login as the Mac has it, not as it was last clicked", async () => {
    const login = bridge();
    await thisMac(login);
    const on = () => named("switch", "Open at login")?.getAttribute("aria-checked");
    expect(on()).toBe("false");
    await press("switch", "Open at login");
    expect(login.openAtLogin).toHaveBeenCalledWith(true);
    expect(on()).toBe("true");
    // macOS keeps it on whatever was asked
    login.openAtLogin.mockImplementation(async () => {});
    await press("switch", "Open at login");
    expect(login.openAtLogin).toHaveBeenLastCalledWith(false);
    expect(on()).toBe("true");
  });

  it("says so when Open at login can't be changed", async () => {
    const login = bridge();
    login.openAtLogin.mockRejectedValue(new Error("refused"));
    await thisMac(login);
    await press("switch", "Open at login");
    expect(text()).toContain("Could not save. Try again.");
    expect(named("switch", "Open at login")?.getAttribute("aria-checked")).toBe("false");
  });

  it("lists the shortcuts the Mac app's menu has", async () => {
    await thisMac(bridge());
    const block = page.querySelector('section[aria-label="Shortcuts"]');
    const keys = [...(block?.querySelectorAll(".set-row") ?? [])].map((row) => row.textContent);
    expect(keys).toEqual(["New chat⌘N", "Search⌘K", "Settings⌘,", "Show or hide the sidebar⌃⌘S"]);
    // Drawn, as the font that has them is another on every computer; their names stay to be read out.
    const drawn = [...page.querySelectorAll("kbd")].filter((key) => key.querySelector("svg path"));
    expect(drawn.map((key) => key.textContent)).toEqual(["⌘", "⌘", "⌘", "⌃", "⌘"]);
  });
});

describe("settings", () => {
  const person = {
    id: "u1",
    email: "a@example.com",
    organizationName: "Acme",
    role: "member",
    standIn: false,
  };
  const unnamed: Settings = { ...settings, profile: { ...settings.profile, name: "" } };
  const view = (
    load: Parameters<typeof SettingsView>[0]["load"],
    tab: Parameters<typeof SettingsView>[0]["tab"] = "account",
  ) =>
    render(
      <SettingsView
        tab={tab}
        load={load}
        retry={noop}
        person={person}
        onSignOut={noop}
        onExport={noop}
      />,
    );

  it("renders loading and unreachable, keeping the account and Sign out", async () => {
    for (const load of [loading, unreachable]) {
      const html = await view(load);
      expect(html).toContain("a@example.com");
      expect(html).toContain("Sign out");
    }
    expect(await view(unreachable)).toContain("Cannot reach the hub.");
  });

  it("renders the profile and quiet hours, and no place it can't reach you yet", async () => {
    const html = await view(ready(unnamed), "you");
    for (const what of ["Name", "Work", "09:00", "Quiet", "22:00", "Kolkata"])
      expect(html).toContain(what);
    expect(html).not.toContain("Slack");
    expect(html).not.toContain("later");
  });

  it("says on the page when they could not be signed out", async () => {
    await show(ready(settings), { tab: "account", signOutFailed: true });
    expect(page.querySelector("[role=alert]")?.textContent).toBe("Could not sign out. Try again.");
  });

  it("renders who you are to your team, and your data", async () => {
    const html = await view(ready(settings));
    for (const what of ["Asha", "a@example.com", "Acme", "Member", "Your data"])
      expect(html).toContain(what);
    // The hub can't delete it yet, so nothing here says that it could.
    expect(html).not.toContain("Delete");
  });
});
