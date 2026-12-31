// @vitest-environment happy-dom
// The panel's Tools, against a fake hub and a fake Mac: only what is really there, and never a switch.
import { useNavigate } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import {
  type Check,
  checkBoth,
  noteUsedUp,
  type Seat,
  startsAgain,
  type ThisMac,
  type Work,
} from "./data/this-mac.ts";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, named, noop, press } from "./test-kit.tsx";
import { Tools } from "./tools.tsx";

afterEach(() => vi.unstubAllGlobals());

const app = (id: string, name: string, state: string) => ({
  app: id,
  name,
  description: "",
  state,
});
const none = () => Response.json({ ok: false, code: "not_configured" }, { status: 404 });
const down = () => Response.json({ ok: false, code: "apps_unavailable" }, { status: 502 });

let panel: Panel;
let go: ReturnType<typeof useNavigate>;
function Probe() {
  panel = usePanel();
  go = useNavigate();
  return null;
}

async function show(hub: { tools?: () => Response; connections?: () => Response } = {}) {
  const answers = {
    tools: () => Response.json({ tools: ["web_search", "read_page", "change_profile"] }),
    connections: none,
    ...hub,
  };
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const call = url.split("/").at(-1) ?? "";
    calls.push(call);
    return answers[call.split("?")[0] as keyof typeof answers]();
  });
  const asked = () => calls.filter((call) => call.startsWith("tools"));
  const page = await draw(
    <SessionProvider value={{ person: { id: "p1" } } as unknown as Session}>
      <PanelProvider>
        <Tools />
        <Probe />
      </PanelProvider>
    </SessionProvider>,
  );
  /** Each group by its title, with its rows as the person reads them. */
  const groups = (): Record<string, string[]> =>
    Object.fromEntries(
      [...page.querySelectorAll("section")].map((group) => [
        group.querySelector("h3")?.textContent ?? "",
        [...group.querySelectorAll("li")].map((row) =>
          [row.querySelector(".tool-words")?.firstChild, row.querySelector(".caption")]
            .map((el) => el?.textContent)
            .join(": "),
        ),
      ]),
    );
  const names = (title: string) => groups()[title]?.map((row) => row.split(": ")[0]);
  return { page, groups, names, answers, asked };
}

function onMac(more: Partial<ThisMac> = {}, check: Partial<Record<string, Check>> = {}) {
  window.thisMac = {
    workspace: async () => "~/Projects/site",
    check: async (id: string) => check[id] ?? { status: "ready" },
    ...more,
  } as unknown as ThisMac;
  onTestFinished(() => void delete window.thisMac);
}

const withBrowser = { browser: { watch: () => noop } } as unknown as Partial<ThisMac>;
const says = (...tools: string[]) => ({ tools: () => Response.json({ tools }) });

describe("built in", () => {
  it("is what the hub says is on, without what this page does not know", async () => {
    const { names, page } = await show(
      says("read_page", "morning_brief", "person__remember", "toString", "teleport"),
    );
    expect(names("Built in")).toEqual(["Web pages", "Morning brief", "Memory"]);
    expect(page.querySelector("[role=switch]")).toBeNull();
  });

  it("has a row for every tool of the agent's, but the one that Connected apps is", async () => {
    const files = Object.keys(import.meta.glob("../../agent/tools/*.ts")).map(
      (file) => file.split("/").at(-1)?.slice(0, -3) ?? "",
    );
    expect(files).toContain("bash");
    // These come together, and bash is what the row says of them.
    const left = ["connect_app", "read_file", "write_file", "edit_file", "share_file"];
    // They go on with a page that browser_open opened.
    left.push("browser_look", "browser_act");
    // Only their main agent has them, and the page does not say whose tools these are.
    left.push("manage_agents", "ask_agent");
    // Reminders, jobs and documents have no row yet.
    left.push("schedules", "jobs", "document");
    // Internal hub bridge for live-parked interactive prompts from the person's Mac.
    left.push("mac_prompt");
    for (const file of files.filter((name) => !left.includes(name)))
      expect((await show(says(file))).names("Built in"), file).toHaveLength(1);
  });

  it("says of the cloud computer only what the one who answers can do there", async () => {
    const line = async (...tools: string[]) => (await show(says(...tools))).groups()["Built in"];
    expect(await line("browser_open", "computer", "bash")).toEqual([
      "Cloud computer: Opens sites, runs commands and keeps files.",
    ]);
    expect(await line("browser_open", "computer")).toEqual([
      "Cloud computer: Opens sites, and uses its screen, mouse and keys.",
    ]);
    expect(await line("browser_open")).toEqual(["Cloud computer: Opens sites there."]);
    onMac(withBrowser);
    expect(await line("browser_open")).toEqual([
      "Browser: Opens sites in this app, beside the chat.",
    ]);
  });

  it("follows who answers now, and without a conversation the person's pick", async () => {
    onMac(withBrowser);
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "codex" }));
    onTestFinished(() => localStorage.clear());
    const { asked } = await show();
    expect(asked()).toEqual(["tools?seat=codex&work=cloud&can=browse"]);
    await act(async () =>
      panel.setDoing(undefined, false, { seat: "claude", work: "mac", answers: true }),
    );
    expect(asked().at(-1)).toBe("tools?seat=claude&work=mac&can=browse");
  });

  it("is our cloud's while that stands in for their used-up plan, and no longer", async () => {
    onMac(withBrowser);
    onTestFinished(() => localStorage.clear());
    const lent = (until: string) =>
      localStorage.setItem(
        "oryxa.seat",
        JSON.stringify({ person: "p1", seat: "codex", lent: { until } }),
      );
    lent("2999-01-01T00:00:00Z");
    expect((await show()).asked()).toEqual(["tools?seat=cloud&work=cloud&can=browse"]);
    lent("2020-01-01T00:00:00Z");
    expect((await show()).asked()).toEqual(["tools?seat=codex&work=cloud&can=browse"]);
  });

  it("is left out on a hub too old to say, but for what the Mac itself knows", async () => {
    const old = () => new Response("Not found", { status: 404 });
    expect((await show({ tools: old })).names("Built in")).toBeUndefined();
    onMac(withBrowser);
    const { names, page } = await show({ tools: old });
    expect(names("Built in")).toEqual(["Browser"]);
    expect(page.textContent).not.toContain("Try again");
  });

  it("says when it could not load, tries again, and keeps the keyboard's place", async () => {
    const { page, answers, names } = await show({ tools: down });
    expect(page.textContent).toContain("Could not load its tools.");
    answers.tools = () => Response.json({ tools: ["web_search"] });
    await act(async () => named("button", "Try again", page)?.focus());
    await press("button", "Try again", page);
    expect(names("Built in")).toEqual(["Web search"]);
    expect(document.activeElement?.textContent).toBe("Built in");
  });
});

describe("connected apps", () => {
  it("are not there until the hub has them set up", async () => {
    expect(Object.keys((await show()).groups())).toEqual(["Built in"]);
  });

  it("are those connected, with how each stands, and where to change them", async () => {
    const apps = [
      app("gmail", "Gmail", "connected"),
      app("slack", "Slack", "needs_reconnect"),
      app("linear", "Linear", "not_connected"),
    ];
    const { groups, page } = await show({ connections: () => Response.json({ apps }) });
    expect(groups()["Connected apps"]).toEqual([
      "Gmail: Connected",
      "Slack: Needs you to sign in again",
    ]);
    const link = page.querySelector("[aria-label='Connected apps in Settings']");
    expect(link?.getAttribute("href")).toBe("/settings?tab=apps");
  });

  it("say so when there are none, and when they could not load", async () => {
    const apps = [app("linear", "Linear", "not_connected")];
    const { page, answers } = await show({ connections: down });
    expect(page.textContent).toContain("Could not load your apps.");
    answers.connections = () => Response.json({ apps });
    await press("button", "Try again", page);
    expect(page.textContent).toContain("No apps connected yet.");
  });

  it("are read again once Settings, where one can be disconnected, has closed", async () => {
    let apps = [app("gmail", "Gmail", "connected")];
    const { names, page } = await show({ connections: () => Response.json({ apps }) });
    expect(names("Connected apps")).toEqual(["Gmail"]);
    await act(async () => void (await go({ href: "/settings" })));
    apps = [];
    await act(async () => void (await go({ href: "/" })));
    expect(page.textContent).toContain("No apps connected yet.");
  });
});

describe("this Mac", () => {
  const answers = (seat: Seat, work: Work) =>
    act(async () => panel.setDoing(undefined, false, { seat, work, answers: true }));

  it("is its folder, and how Claude and Codex are", async () => {
    onMac({}, { codex: { status: "signed_out" } });
    const { groups } = await show();
    await answers("claude", "mac");
    expect(groups()["This Mac"]).toEqual([
      "Workspace: ~/Projects/site",
      "Claude: Connected",
      "Codex: You’re signed out.",
      "OpenCode: Not in use",
    ]);
  });

  it("says what the one who answers can't use of it", async () => {
    onMac(withBrowser);
    const { groups } = await show();
    const ours = [
      "Workspace: ~/Projects/site · Not in use",
      "Claude: Not in use",
      "Codex: Not in use",
      "OpenCode: Not in use",
    ];
    // Our cloud, until they pick.
    expect(groups()["This Mac"]).toEqual(ours);
    await answers("claude", "cloud");
    expect(groups()["This Mac"]).toEqual([ours[0], "Claude: Connected", ours[2], ours[3]]);
    await answers("codex", "mac");
    expect(groups()["This Mac"]).toEqual([
      "Workspace: ~/Projects/site",
      ours[1],
      "Codex: Connected",
      ours[3],
    ]);
    await answers("cloud", "mac");
    expect(groups()["This Mac"]).toEqual(ours);
  });

  it("says a plan is used up where the Mac forgot it, for as long as the chat does", async () => {
    onMac();
    const { groups } = await show();
    await answers("claude", "cloud");
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const claude = () => groups()["This Mac"]?.[1];
    await act(async () => noteUsedUp(window.thisMac, { app: "claude", until }));
    expect(claude()).toBe(`Claude: Used up. It starts again ${startsAgain(until)}.`);
    await act(async () => noteUsedUp(window.thisMac, { app: "claude" }));
    expect(claude()).toBe("Claude: Used up.");
    await act(async () => noteUsedUp(window.thisMac, undefined));
    expect(claude()).toBe("Claude: Connected");
  });

  it("says so with no chat open too, while our cloud stands in for it", async () => {
    onMac();
    onTestFinished(() => localStorage.clear());
    const lent = async (until: string) => {
      const kept = { person: "p1", seat: "claude", lent: { until } };
      localStorage.setItem("oryxa.seat", JSON.stringify(kept));
      return (await show()).groups()["This Mac"]?.[1];
    };
    const until = "2999-01-01T00:00:00Z";
    expect(await lent(until)).toBe(`Claude: Used up. It starts again ${startsAgain(until)}.`);
    expect(await lent("2020-01-01T00:00:00Z")).toBe("Claude: Connected");
  });

  it("copes with an older app, and with one that will not say", async () => {
    onMac({ workspace: undefined, check: () => Promise.reject(new Error("no")) });
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "claude" }));
    onTestFinished(() => localStorage.clear());
    const rest = [
      "Claude: Could not check.",
      "Codex: Could not check.",
      "OpenCode: Could not check.",
    ];
    // It works nowhere but on its Mac.
    expect((await show()).groups()["This Mac"]).toEqual(["Workspace: ~/Oryxa/Workspace", ...rest]);
    onMac({ workspace: () => Promise.reject(new Error("no")), check: () => Promise.reject() });
    expect((await show()).groups()["This Mac"]).toEqual(["Workspace: Could not check.", ...rest]);
  });

  it("is asked once as it opens, though the window comes to the front with it, and again later", async () => {
    const waiting: ((check: Check) => void)[] = [];
    const check = vi.fn(() => new Promise<Check>((answer) => waiting.push(answer)));
    onMac({ check });
    // The click that opens the view is the one that brings the window back (own-app.tsx).
    checkBoth(window.thisMac as ThisMac);
    const { groups } = await show();
    expect(check).toHaveBeenCalledTimes(3);
    await act(async () => {
      for (const answer of waiting) answer({ status: "signed_out" });
    });
    expect(groups()["This Mac"]).toContain("Claude: You’re signed out.");
    // Settings, where one can be signed in to, has closed.
    await act(async () => void (await go({ href: "/settings" })));
    expect(check).toHaveBeenCalledTimes(3);
    await act(async () => void (await go({ href: "/" })));
    expect(check).toHaveBeenCalledTimes(6);
  });

  it("asks again about one that was ready, whose plan may be used up since", async () => {
    const check = vi.fn(async (): Promise<Check> => ({ status: "ready" }));
    onMac({ check });
    await show();
    await show();
    expect(check).toHaveBeenCalledTimes(6);
  });
});
