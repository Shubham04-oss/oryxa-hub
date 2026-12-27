// @vitest-environment happy-dom
// The panel's Tools, against a fake hub and a fake Mac: only what is really there, and never a switch.
import { useNavigate } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Check, ThisMac } from "./data/this-mac.ts";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, noop, press } from "./test-kit.tsx";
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
  vi.stubGlobal("fetch", async (url: string) =>
    answers[url.split("/").at(-1) as keyof typeof answers](),
  );
  const page = await draw(
    <PanelProvider>
      <Tools />
      <Probe />
    </PanelProvider>,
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
  return { page, groups, names, answers };
}

function onMac(more: Partial<ThisMac> = {}, check: Partial<Record<string, Check>> = {}) {
  window.thisMac = {
    workspace: async () => "~/Projects/site",
    check: async (id: string) => check[id] ?? { status: "ready" },
    ...more,
  } as unknown as ThisMac;
  onTestFinished(() => void delete window.thisMac);
}

describe("built in", () => {
  it("is what the hub says is on, without what this page does not know", async () => {
    const tools = () => Response.json({ tools: ["read_page", "memory", "toString", "teleport"] });
    const { names, page } = await show({ tools });
    expect(names("Built in")).toEqual(["Web pages", "Memory"]);
    expect(page.querySelector("[role=switch]")).toBeNull();
  });

  it("has the Browser only in a Mac app that has one", async () => {
    onMac();
    expect((await show()).names("Built in")).not.toContain("Browser");
    onMac({ browser: { watch: () => noop } } as unknown as Partial<ThisMac>);
    expect((await show()).names("Built in")).toContain("Browser");
  });

  it("leaves out the computer where an older Mac app's own Claude answers", async () => {
    onMac();
    const { names } = await show({ tools: () => Response.json({ tools: ["computer"] }) });
    expect(names("Built in")).toEqual(["Cloud computer"]);
    await act(async () => panel.setDoing(undefined, false, "own"));
    expect(names("Built in")).toEqual([]);
  });

  it("says when it could not load, and tries again", async () => {
    const { page, answers, names } = await show({ tools: down });
    expect(page.textContent).toContain("Couldn't load its tools.");
    answers.tools = () => Response.json({ tools: ["web_search"] });
    await press("button", "Try again", page);
    expect(names("Built in")).toEqual(["Web search"]);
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
    expect(page.textContent).toContain("Couldn't load your apps.");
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
  it("is its folder, and how Claude and Codex are", async () => {
    onMac({}, { codex: { status: "signed_out" } });
    expect((await show()).groups()["This Mac"]).toEqual([
      "Workspace: ~/Projects/site",
      "Claude: Connected",
      "Codex: You’re signed out.",
    ]);
  });

  it("copes with an older app, and with one that will not say", async () => {
    onMac({ workspace: undefined, check: () => Promise.reject(new Error("no")) });
    expect((await show()).groups()["This Mac"]).toEqual([
      "Workspace: ~/Oryxa/Workspace",
      "Claude: Couldn’t check.",
      "Codex: Couldn’t check.",
    ]);
  });
});
