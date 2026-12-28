// @vitest-environment happy-dom
// Settings as a person uses it: the tabs, the notification switches, and on the Mac the Claude and
// Codex cards, the workspace folder and Open at login. The You tab's own tests are in day.test.tsx. `mac` stands in for the bridge the Mac app gives the page (window.thisMac).
import { Dialog } from "@base-ui/react/dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endSession, type Session, SessionProvider } from "./auth.tsx";
import type { Settings } from "./data/settings.ts";
import type { App, Check, ThisMac } from "./data/this-mac.ts";
import { turnedOn } from "./notify.ts";
import { SettingsView } from "./pages/settings.tsx";
import { draw, key, loading, noop, ready, render, unreachable } from "./test-kit.tsx";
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
  [...within.querySelectorAll<HTMLElement>(role === "button" ? "button" : `[role=${role}]`)].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === name,
  );
const press = (role: string, name: string, within?: ParentNode) =>
  act(async () => {
    const el = named(role, name, within);
    if (!el) throw new Error(`no ${role} "${name}" in: ${text()}`);
    el.click();
  });
const field = (label: string) => {
  const id = [...page.querySelectorAll("label")].find((l) => l.textContent === label)?.htmlFor;
  return document.getElementById(id ?? "") as HTMLInputElement;
};
const type = (label: string, value: string) =>
  act(async () => {
    // React listens to the element's own setter, so go round it, as typing does.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field(label),
      value,
    );
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
const show = (load: Load<Settings> = { state: "ready", data: settings }) =>
  act(async () => {
    root.render(
      <SessionProvider value={{ person } as unknown as Session}>
        <SettingsView
          load={load}
          retry={noop}
          person={person}
          deleting="idle"
          onSignOut={noop}
          onExport={noop}
          onDelete={noop}
        />
      </SessionProvider>,
    );
  });
/** Settings → This Mac, with the bridge in place. */
async function thisMac(bridge: ThisMac) {
  window.thisMac = bridge;
  await show();
  await press("tab", "This Mac");
  return bridge;
}

beforeEach(() => {
  // A hub that takes every save: Settings saves by itself.
  vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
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

  it("the arrow keys go the way its tabs are drawn: down a column, or along a row when narrow", async () => {
    await show();
    await key(named("tab", "You") as Element, "ArrowDown");
    expect(document.activeElement).toBe(named("tab", "Notifications"));
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    await show();
    await key(named("tab", "Notifications") as Element, "ArrowRight");
    expect(document.activeElement).toBe(named("tab", "Account"));
  });

  it("has no This Mac tab in a browser, or in a Mac app without the bridge", async () => {
    await show();
    expect(named("tab", "Account")).toBeDefined();
    expect(named("tab", "This Mac")).toBeUndefined();
  });

  it("groups Personal and Team tabs and gates Organization & Usage & Audit to owner and admin", async () => {
    await show();
    expect(text()).toContain("Personal");
    expect(text()).toContain("Team");
    expect(named("tab", "Team")).toBeDefined();
    expect(named("tab", "Organization")).toBeUndefined();
    expect(named("tab", "Usage & Audit")).toBeUndefined();

    // A regular member requesting tab="org" or "activity" falls back cleanly to You.
    await act(async () => {
      root.render(
        <SettingsView
          tab="org"
          load={{ state: "ready", data: settings }}
          retry={noop}
          person={person}
          deleting="idle"
          onSignOut={noop}
          onExport={noop}
          onDelete={noop}
        />,
      );
    });
    expect(named("tab", "You")?.getAttribute("aria-selected")).toBe("true");

    // Owners and admins see Organization and Usage & Audit.
    for (const role of ["admin", "owner"] as const) {
      await act(async () => {
        root.render(
          <SettingsView
            load={{ state: "ready", data: settings }}
            retry={noop}
            person={{ ...person, role }}
            deleting="idle"
            onSignOut={noop}
            onExport={noop}
            onDelete={noop}
          />,
        );
      });
      expect(named("tab", "Team")).toBeDefined();
      expect(named("tab", "Organization")).toBeDefined();
      expect(named("tab", "Usage & Audit")).toBeDefined();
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
    // All are always there to see; the one that is off is faint.
    const faint = () =>
      [...document.querySelectorAll(".notify-one[data-off] strong")].map((one) => one.textContent);
    expect(faint()).toEqual([
      "Your agent needs your yes",
      "Your brief is here",
      "Your agent is done",
    ]);
    expect(asks).not.toHaveBeenCalled();
    await press("switch", "Needs your yes");
    expect(asks).toHaveBeenCalledTimes(1);
    expect(three()).toEqual(["true", "false", "false"]);
    expect(faint()).toEqual(["Your brief is here", "Your agent is done"]);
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

  it("says when it is silent: the person's own quiet hours, or that they have none", async () => {
    await open();
    expect(text()).toContain("Silent in your quiet hours, 22:00 to 08:00.");
    await act(async () => root.render(null));
    const none = { ...settings.profile, quietStart: "", quietEnd: "" };
    await open({ state: "ready", data: { profile: none } });
    expect(text()).toContain("You have no quiet hours. Set them in You.");
  });
});

it("Escape in a question closes the question only, and the window it was asked in stays", async () => {
  const closed = vi.fn();
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
  await draw(
    <Dialog.Root open onOpenChange={closed}>
      <Dialog.Portal>
        <Dialog.Popup>
          <SettingsView
            tab="account"
            load={{ state: "ready", data: settings }}
            retry={noop}
            person={person}
            deleting="idle"
            onSignOut={noop}
            onExport={noop}
            onDelete={noop}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>,
  );
  await press("button", "Delete", document);
  await settle();
  const asked = () => document.querySelector("[role=alertdialog]");
  expect(asked()?.textContent).toContain("Delete your data?");
  await key(asked()?.querySelector("input") as Element, "Escape");
  await settle();
  expect(asked()).toBeNull();
  expect(closed).not.toHaveBeenCalled();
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
] as const)("$name on this Mac", ({ app, other, name, program, get }) => {
  const card = () => named("group", name) as HTMLElement;
  const says = () => card().textContent ?? "";
  const on = (button: string) => press("button", button, card());

  it("says it is connected, on the person's own plan", async () => {
    await thisMac(mac(app, { status: "ready", plan: "Max" }));
    expect(says()).toContain("Your agent uses your own plan.");
    expect(says()).toContain("Connected");
    // showing the plan's name is the owner's call, not made yet
    expect(says()).not.toContain("Max");
  });

  it("signs in: waits on the browser, then says what it answered", async () => {
    let finish: (check: Check) => void = noop;
    const bridge = mac(app, { status: "signed_out" });
    bridge.signIn.mockImplementation(() => new Promise((done) => (finish = done)));
    await thisMac(bridge);
    expect(says()).toContain("You’re signed out.");
    await on("Sign in");
    expect(bridge.signIn).toHaveBeenCalledWith(app);
    expect(says()).toContain("Finish in your browser.");
    expect(named("button", "Sign in", card())).toBeUndefined();
    // the other one goes on as it was
    expect(named("group", other === "claude" ? "Claude" : "Codex")?.textContent).toContain(
      "isn’t on this Mac.",
    );
    await act(async () => finish({ status: "ready" }));
    expect(says()).toContain("Connected");
  });

  it("still waits on the browser after a look at another tab, and asks only once", async () => {
    let finish: (check: Check) => void = noop;
    const bridge = mac(app, { status: "signed_out" });
    bridge.signIn.mockImplementation(() => new Promise((done) => (finish = done)));
    await thisMac(bridge);
    await on("Sign in");
    await press("tab", "You");
    await press("tab", "This Mac");
    expect(says()).toContain("Finish in your browser.");
    await act(async () => finish({ status: "ready" }));
    expect(says()).toContain("Connected");
    expect(bridge.signIn).toHaveBeenCalledTimes(1);
  });

  it("offers Sign in again when the sign-in breaks", async () => {
    const bridge = mac(app, { status: "signed_out" });
    bridge.signIn.mockRejectedValue(new Error("closed"));
    await thisMac(bridge);
    await on("Sign in");
    expect(says()).toContain("You’re signed out.");
    expect(named("button", "Sign in", card())).toBeDefined();
  });

  it("says where to get it, and looks again once it is installed", async () => {
    await thisMac(mac(app, { status: "not_installed" }, { status: "ready" }));
    expect(says()).toContain(`${program} isn’t on this Mac.`);
    expect(card().querySelector("a")?.textContent).toBe("Get it");
    expect(card().querySelector("a")?.href).toBe(get);
    await on("Check again");
    expect(says()).toContain("Connected");
  });

  it("asks for an update when it is too old", async () => {
    await thisMac(mac(app, { status: "too_old" }));
    expect(says()).toContain(`${program} is too old. Update it first.`);
    expect(named("button", "Check again", card())).toBeDefined();
    expect(card().querySelector("a")).toBeNull();
  });

  it("says when a used-up plan comes back, with no button that does nothing", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 20, 9, 0), toFake: ["Date"] });
    await thisMac(
      mac(app, { status: "limit", until: new Date(2026, 11, 22, 18, 0).toISOString() }),
    );
    expect(says()).toContain("Used up. It resets Tue 18:00.");
    expect(card().querySelectorAll("button, a")).toHaveLength(0);
  });

  it("says only that the plan is used up when it gives no time, or one we can't read", async () => {
    for (const until of [undefined, "soon"]) {
      await act(async () => root.render(null));
      await thisMac(mac(app, { status: "limit", until }));
      expect(says()).toContain("Used up.");
      expect(says()).not.toContain("resets");
    }
  });

  it("offers another look when the Mac app doesn't answer", async () => {
    const bridge = mac(app, { status: "ready" });
    bridge.check.mockRejectedValueOnce(new Error("no answer"));
    bridge.check.mockRejectedValueOnce(new Error("no answer"));
    await thisMac(bridge);
    expect(says()).toContain("Couldn’t check.");
    await on("Check again");
    expect(says()).toContain("Connected");
  });
});

describe("this Mac", () => {
  const bridge = () => mac("claude", { status: "ready" });

  it("says whose the logins are, once, and the app's version", async () => {
    await thisMac(bridge());
    expect(text()).toContain("Your logins stay with Claude and Codex. We never read them.");
    expect(text()).toContain("Version 0.2.0");
  });

  it("names the day itself when it is a week away, so it can't be read as today", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 9, 0), toFake: ["Date"] });
    await thisMac(
      mac("claude", { status: "limit", until: new Date(2026, 11, 29, 9, 0).toISOString() }),
    );
    expect(text()).toContain("Used up. It resets 29 Dec, 09:00.");
  });

  it("opens the workspace folder", async () => {
    const open = await thisMac(bridge());
    expect(text()).toContain("~/Oryxa/Workspace");
    await press("button", "Open folder");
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
    expect(text()).toContain("Did not save. Try again.");
    expect(named("switch", "Open at login")?.getAttribute("aria-checked")).toBe("false");
  });

  it("lists the shortcuts the Mac app's menu has", async () => {
    await thisMac(bridge());
    const keys = [...page.querySelectorAll("dl.shortcuts > div")].map((row) => row.textContent);
    expect(keys).toEqual(["New chat⌘N", "Settings⌘,", "Show or hide the panel⌃⌘S"]);
    // Drawn, as the font that has them is another on every computer; their names stay to be read out.
    const drawn = [...page.querySelectorAll("kbd")].filter((key) => key.querySelector("svg path"));
    expect(drawn.map((key) => key.textContent)).toEqual(["⌘", "⌘", "⌃", "⌘"]);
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
    deleting: Parameters<typeof SettingsView>[0]["deleting"] = "idle",
    tab: Parameters<typeof SettingsView>[0]["tab"] = "account",
  ) =>
    render(
      <SettingsView
        tab={tab}
        load={load}
        retry={noop}
        person={person}
        deleting={deleting}
        onSignOut={noop}
        onExport={noop}
        onDelete={noop}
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
    const html = await view(ready(unnamed), "idle", "you");
    for (const what of ["Name", "Work", "09:00", "Quiet", "22:00", "Kolkata"])
      expect(html).toContain(what);
    expect(html).not.toContain("Slack");
    expect(html).not.toContain("later");
  });

  it("renders who you are to your team, and your data", async () => {
    const html = await view(ready(settings));
    for (const what of ["Asha", "a@example.com", "Acme", "member", "Your data"])
      expect(html).toContain(what);
  });

  it("renders deleting and a failed delete", async () => {
    expect(await view(ready(unnamed), "deleting")).toContain("Deleting your data");
    expect(await view(ready(unnamed), "failed")).toContain("Your data was not deleted.");
  });
});
