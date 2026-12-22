// @vitest-environment happy-dom
// Settings as a person uses it: the tabs, and on the Mac the Claude card, the workspace folder and
// Open at login. `mac` stands in for the bridge the Mac app gives the page (window.thisMac).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "./data/settings.ts";
import type { Check, ThisMac } from "./data/this-mac.ts";
import { SettingsView } from "./pages/settings.tsx";
import type { Load } from "./ui.tsx";

// React's own switch for tests that act outside a test library.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const person = {
  id: "u1",
  email: "a@example.com",
  organizationName: "Acme",
  role: "member",
  standIn: false,
};
const settings: Settings = {
  profile: { name: "Asha", timeZone: "Asia/Kolkata", workStart: "09:00", workEnd: "18:00" },
  quietHours: { start: "21:00", end: "08:00" },
};

/** A Mac whose Claude gives these answers in turn, the last one again and again. */
function mac(...answers: Check[]) {
  let atLogin = false;
  const next = () => (answers.length > 1 ? answers.shift() : answers[0]) as Check;
  return {
    version: vi.fn(async () => "0.2.0"),
    claude: vi.fn(async () => next()),
    signIn: vi.fn(async () => next()),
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
const named = (role: string, name: string) =>
  [...page.querySelectorAll<HTMLElement>(role === "button" ? "button" : `[role=${role}]`)].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === name,
  );
const press = (role: string, name: string) =>
  act(async () => {
    const el = named(role, name);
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
      <SettingsView
        load={load}
        retry={noop}
        person={person}
        deleting="idle"
        onSignOut={noop}
        onExport={noop}
        onDelete={noop}
      />,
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
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  delete window.thisMac;
  vi.useRealTimers();
});

describe("settings tabs", () => {
  it("opens on You, and shows one tab's content at a time", async () => {
    await show();
    expect(named("tab", "You")?.getAttribute("aria-selected")).toBe("true");
    expect(text()).toContain("What to call you");
    expect(text()).not.toContain("a@example.com");
    await press("tab", "Account");
    expect(text()).toContain("a@example.com");
    expect(text()).not.toContain("What to call you");
  });

  it("keeps what was typed while the person looks at another tab", async () => {
    await show();
    await type("What to call you", "Ash");
    await press("tab", "Account");
    await press("tab", "You");
    expect(field("What to call you").value).toBe("Ash");
  });

  it("shows a saved name on Account at once", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true })),
    );
    await show();
    await type("What to call you", "Noor");
    await press("tab", "Account");
    expect(text()).toContain("Asha");
    await press("tab", "You");
    await press("button", "Save profile");
    await act(() => vi.waitFor(() => expect(text()).toContain("Saved")));
    await press("tab", "Account");
    expect(text()).toContain("Noor");
    expect(text()).not.toContain("Asha");
    vi.unstubAllGlobals();
  });

  it("has no This Mac tab in a browser, or in a Mac app without the bridge", async () => {
    await show();
    expect(named("tab", "Account")).toBeDefined();
    expect(named("tab", "This Mac")).toBeUndefined();
  });
});

it("Escape in a confirm closes the confirm only: the window under it never hears the key", async () => {
  const heard = vi.fn();
  document.addEventListener("keydown", heard);
  await show();
  await press("tab", "Account");
  await press("button", "Delete");
  const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
  await act(async () => page.querySelector("dialog.confirm input")?.dispatchEvent(key));
  document.removeEventListener("keydown", heard);
  expect(heard).not.toHaveBeenCalled();
});

describe("this Mac", () => {
  it("says it is connected, whose login it is, and the app's version", async () => {
    await thisMac(mac({ status: "ready", plan: "Max" }));
    expect(text()).toContain("Your agent uses your own plan.");
    expect(text()).toContain("Connected");
    expect(text()).toContain("Your login stays with Claude. We never read it.");
    expect(text()).toContain("Version 0.2.0");
    // showing the plan's name is the owner's call, not made yet
    expect(text()).not.toContain("Max");
  });

  it("signs in: waits on the browser, then says what Claude answered", async () => {
    let finish: (check: Check) => void = noop;
    const bridge = mac({ status: "signed_out" });
    bridge.signIn.mockImplementation(() => new Promise((done) => (finish = done)));
    await thisMac(bridge);
    expect(text()).toContain("You’re signed out.");
    await press("button", "Sign in");
    expect(text()).toContain("Finish in your browser.");
    expect(named("button", "Sign in")).toBeUndefined();
    await act(async () => finish({ status: "ready" }));
    expect(text()).toContain("Connected");
  });

  it("still waits on the browser after a look at another tab, and asks Claude only once", async () => {
    let finish: (check: Check) => void = noop;
    const bridge = mac({ status: "signed_out" });
    bridge.signIn.mockImplementation(() => new Promise((done) => (finish = done)));
    await thisMac(bridge);
    await press("button", "Sign in");
    await press("tab", "You");
    await press("tab", "This Mac");
    expect(text()).toContain("Finish in your browser.");
    await act(async () => finish({ status: "ready" }));
    expect(text()).toContain("Connected");
    expect(bridge.signIn).toHaveBeenCalledTimes(1);
  });

  it("offers Sign in again when the sign-in breaks", async () => {
    const bridge = mac({ status: "signed_out" });
    bridge.signIn.mockRejectedValue(new Error("closed"));
    await thisMac(bridge);
    await press("button", "Sign in");
    expect(text()).toContain("You’re signed out.");
    expect(named("button", "Sign in")).toBeDefined();
  });

  it("looks again once Claude Code is installed", async () => {
    await thisMac(mac({ status: "not_installed" }, { status: "ready" }));
    expect(text()).toContain("Claude Code isn’t on this Mac.");
    expect(page.querySelector("a")?.textContent).toBe("Get it");
    expect(page.querySelector("a")?.href).toBe("https://claude.com/product/claude-code");
    await press("button", "Check again");
    expect(text()).toContain("Connected");
  });

  it("asks for an update when Claude Code is too old", async () => {
    await thisMac(mac({ status: "too_old" }));
    expect(text()).toContain("Claude Code is too old. Update it first.");
    expect(named("button", "Check again")).toBeDefined();
    expect(page.querySelector("a")).toBeNull();
  });

  it("says when a used-up plan comes back, with no button that does nothing", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 20, 9, 0), toFake: ["Date"] });
    await thisMac(mac({ status: "limit", until: new Date(2026, 11, 22, 18, 0).toISOString() }));
    expect(text()).toContain("Used up. It resets Tue 18:00.");
    expect(named("button", "Use our cloud")).toBeUndefined();
  });

  it("names the day itself when it is a week away, so it can't be read as today", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 9, 0), toFake: ["Date"] });
    await thisMac(mac({ status: "limit", until: new Date(2026, 11, 29, 9, 0).toISOString() }));
    expect(text()).toContain("Used up. It resets 29 Dec 09:00.");
  });

  it("says only that the plan is used up when Claude gives no time, or one it can't read", async () => {
    await thisMac(mac({ status: "limit" }));
    expect(text()).toContain("Used up.");
    expect(text()).not.toContain("resets");
    await act(async () => root.render(null));
    await thisMac(mac({ status: "limit", until: "soon" }));
    expect(text()).toContain("Used up.");
    expect(text()).not.toContain("resets");
  });

  it("offers another look when the Mac app doesn't answer", async () => {
    const bridge = mac({ status: "ready" });
    bridge.claude.mockRejectedValueOnce(new Error("no answer"));
    await thisMac(bridge);
    expect(text()).toContain("Couldn’t check.");
    await press("button", "Check again");
    expect(text()).toContain("Connected");
  });

  it("opens the workspace folder", async () => {
    const bridge = mac({ status: "ready" });
    await thisMac(bridge);
    expect(text()).toContain("~/Oryxa/Workspace");
    await press("button", "Open");
    expect(bridge.openWorkspace).toHaveBeenCalledTimes(1);
  });

  it("shows Open at login as the Mac has it, not as it was last clicked", async () => {
    const bridge = mac({ status: "ready" });
    await thisMac(bridge);
    const on = () => named("switch", "Open at login")?.getAttribute("aria-checked");
    expect(on()).toBe("false");
    await press("switch", "Open at login");
    expect(bridge.openAtLogin).toHaveBeenCalledWith(true);
    expect(on()).toBe("true");
    // macOS keeps it on whatever was asked
    bridge.openAtLogin.mockImplementation(async () => {});
    await press("switch", "Open at login");
    expect(bridge.openAtLogin).toHaveBeenLastCalledWith(false);
    expect(on()).toBe("true");
  });

  it("says so when Open at login can't be changed", async () => {
    const bridge = mac({ status: "ready" });
    bridge.openAtLogin.mockRejectedValue(new Error("refused"));
    await thisMac(bridge);
    await press("switch", "Open at login");
    expect(text()).toContain("Did not save. Try again.");
    expect(named("switch", "Open at login")?.getAttribute("aria-checked")).toBe("false");
  });

  it("lists the shortcuts the Mac app's menu has", async () => {
    await thisMac(mac({ status: "ready" }));
    const keys = [...page.querySelectorAll("dl.shortcuts > div")].map((row) => row.textContent);
    expect(keys).toEqual(["New chat⌘N", "Settings⌘,", "Show or hide the panel⌃⌘S"]);
  });
});
