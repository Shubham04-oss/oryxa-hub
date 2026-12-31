// @vitest-environment happy-dom
// What the agent can use, against a fake hub and a fake Mac: only what is really there, and where each leads.
import { useLocation, useNavigate } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import type { Seat, ThisMac, Work } from "./data/this-mac.ts";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, noop, press } from "./test-kit.tsx";
import { Kit } from "./tools.tsx";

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
let where = "";
let go: ReturnType<typeof useNavigate>;
function Probe() {
  panel = usePanel();
  go = useNavigate();
  where = useLocation().href;
  return null;
}

type Hub = Partial<Record<"tools" | "connections" | "slack", () => Response>>;
async function show(hub: Hub = {}) {
  const answers = {
    tools: () => Response.json({ tools: ["web_search", "read_page", "change_profile"] }),
    connections: none,
    slack: () => Response.json({ url: "https://connect.example/slack" }),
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
        <Kit name="Atlas" />
        <Probe />
      </PanelProvider>
    </SessionProvider>,
  );
  const items = () => [...page.querySelectorAll<HTMLElement>("[data-kit]")];
  /** The word under each. */
  const names = () => items().map((one) => one.querySelector(".cut")?.textContent);
  /** What one is for, as it says when it is pointed at. */
  const line = (id: string) => {
    const one = items().find((item) => item.dataset.kit === id);
    return one?.getAttribute("aria-description") ?? one?.querySelector(".sr-only")?.textContent;
  };
  return { page, names, line, answers, asked };
}

function onMac(more: Partial<ThisMac> = {}) {
  window.thisMac = {
    workspace: async () => "~/Projects/site",
    ...more,
  } as unknown as ThisMac;
  onTestFinished(() => void delete window.thisMac);
}

const withBrowser = { browser: { watch: () => noop } } as unknown as Partial<ThisMac>;
const says = (...tools: string[]) => ({ tools: () => Response.json({ tools }) });
const has = (...apps: ReturnType<typeof app>[]) => ({
  connections: () => Response.json({ apps }),
});

describe("the hub's own", () => {
  it("are what the hub says is on, without what this page does not know", async () => {
    const { names, line, page } = await show(says("read_page", "person__remember", "teleport"));
    expect(names()).toEqual(["Web", "Memory"]);
    expect(line("web")).toBe(": Reads a page you name.");
    expect(page.querySelector("section")?.getAttribute("aria-label")).toBe("Atlas can use");
  });

  it("says of the cloud computer only what the one who answers can do there", async () => {
    const line = async (...tools: string[]) => (await show(says(...tools))).line("computer");
    expect(await line("browser_open", "computer", "bash")).toBe(
      "Opens sites, runs commands and keeps files.",
    );
    expect(await line("browser_open", "computer")).toBe(
      "Opens sites, and uses its screen, mouse and keys.",
    );
    expect(await line("browser_open")).toBe("Opens sites there.");
    onMac(withBrowser);
    const { names } = await show(says("browser_open"));
    expect(names()).toEqual(["Browser"]);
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

  it("are our cloud's while that stands in for their used-up plan, and no longer", async () => {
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

  it("are left out on a hub too old to say, but for what the Mac itself knows", async () => {
    const old = () => new Response("Not found", { status: 404 });
    expect((await show({ tools: old })).page.textContent).toBe("");
    onMac(withBrowser);
    const { names, page } = await show({ tools: old });
    expect(names()).toEqual(["Browser"]);
    expect(page.textContent).not.toContain("Try again");
  });

  it("say when they could not load, and try again", async () => {
    const { page, answers, names } = await show({ tools: down });
    expect(page.textContent).toContain("Could not load its tools.");
    answers.tools = () => Response.json({ tools: ["web_search"] });
    await press("button", "Try again", page);
    expect(names()).toEqual(["Web"]);
    expect(page.textContent).not.toContain("Could not load");
  });

  it("lead to where they are used, or set up", async () => {
    onMac(withBrowser);
    await show(says("bash", "person__remember"));
    await press("button", "Browser");
    expect(panel).toMatchObject({ open: true, view: "browser" });
    await press("button", "Computer");
    expect(panel.view).toBe("computer");
    await press("button", "Memory");
    expect(where).toBe("/settings?tab=memory");
  });
});

describe("the person's apps", () => {
  const some = [
    app("gmail", "Gmail", "connected"),
    app("googlecalendar", "Google Calendar", "connected"),
    app("slack", "Slack", "needs_reconnect"),
    app("notion", "Notion", "connected"),
    app("linear", "Linear", "not_connected"),
  ];

  it("are those connected by one word each, the one to sign in to again, and a way to add one", async () => {
    const { names, line } = await show({ ...says(), ...has(...some) });
    expect(names()).toEqual(["Gmail", "Calendar", "Sign in", "Notion", "Add"]);
    expect(line("googlecalendar")).toBe("Google Calendar is connected.");
    expect(line("slack")).toBe("Slack needs you to sign in again.");
    await press("button", "Add an app");
    expect(where).toBe("/settings?tab=apps");
  });

  it("are signed in to from here, and say so where that did not open", async () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(noop);
    onTestFinished(() => assign.mockRestore());
    const { page, answers } = await show(has(...some));
    await press("button", "Sign in to Slack");
    expect(assign).toHaveBeenCalledWith("https://connect.example/slack");
    answers.slack = down;
    await press("button", "Sign in to Slack");
    expect(page.textContent).toContain("Could not open the sign-in to Slack. Try again.");
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("are not there until the hub has them set up", async () => {
    expect((await show()).names()).toEqual(["Web"]);
  });

  it("say so when they could not load, and one that the page does not know has its name", async () => {
    const { page, names, answers } = await show({ connections: down });
    expect(page.textContent).toContain("Could not load your apps.");
    answers.connections = has(app("asana", "Asana", "connected")).connections;
    await press("button", "Try again", page);
    expect(names()).toEqual(["Web", "Asana", "Add"]);
  });

  it("are read again once Settings, where one can be disconnected, has closed", async () => {
    let apps = [app("gmail", "Gmail", "connected")];
    const { names } = await show({ connections: () => Response.json({ apps }) });
    expect(names()).toEqual(["Web", "Gmail", "Add"]);
    await act(async () => void (await go({ href: "/settings" })));
    apps = [];
    await act(async () => void (await go({ href: "/" })));
    expect(names()).toEqual(["Web", "Add"]);
  });
});

describe("the folder on this Mac", () => {
  const answers = (seat: Seat, work: Work) =>
    act(async () => panel.setDoing(undefined, false, { seat, work, answers: true }));

  it("is there for who works in it, and nobody else", async () => {
    onMac(withBrowser);
    const { names, line } = await show(says());
    expect(names()).toEqual(["Browser"]);
    await answers("claude", "cloud");
    expect(names()).toEqual(["Browser"]);
    await answers("claude", "mac");
    expect(names()).toEqual(["Browser", "Folder"]);
    expect(line("folder")).toBe("~/Projects/site");
    await answers("cloud", "mac");
    expect(names()).toEqual(["Browser"]);
  });

  it("is the first one where an older app, or one that fails, does not say which", async () => {
    for (const workspace of [undefined, () => Promise.reject(new Error("no"))]) {
      onMac({ workspace });
      const { line } = await show(says());
      await answers("claude", "mac");
      expect(line("folder")).toBe("~/Oryxa/Workspace");
    }
  });
});
