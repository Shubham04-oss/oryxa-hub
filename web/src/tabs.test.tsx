// @vitest-environment happy-dom
// The chats that are open as tabs: which there are, what each is called, and what keys and the Mac app's
// menu do with them.
import { useLocation, useRouter } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type ChatSummary, forgetChats } from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import { FrameView } from "./frame.tsx";
import { PanelProvider } from "./panel.tsx";
import { SharedProvider } from "./shared.tsx";
import { type Tabs, useTabs } from "./tabs.tsx";
import { clear, draw, named, noop, openTab, press, ready } from "./test-kit.tsx";

const agent = { job: "", instructions: "", permission: "ask", state: "idle" };
const agents = [
  { ...agent, id: "a1", kind: "main", name: "Atlas" },
  { ...agent, id: "s1", kind: "specialist", name: "Mila" },
];
const person = { id: "u1", email: null, organizationName: "Acme", role: "member", standIn: false };
const chat = (id: string, title: string, of = "a1"): ChatSummary => ({
  ...{ id, title, agent: of, lastActive: "2026-12-31T10:00:00Z" },
});
const main = { ...chat("m1", "Main chat"), main: true as const };
const chats = [main, chat("c1", "Notes"), chat("c2", "Invoices", "s1"), chat("c3", "Goa")];

/** What the hub says of a chat that is not on the list. */
let others: Record<string, object>;
let where = "";
let go!: (to: string) => void;
let tabs!: Tabs;

beforeEach(() => {
  others = {};
  vi.stubGlobal("innerWidth", 1720);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/hub/agents")) return Response.json({ agents });
    const conversation = others[url.split("/conversations/")[1] ?? ""];
    return conversation
      ? Response.json({ conversation })
      : Response.json({ code: "conversation_not_found" }, { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function Seen() {
  where = useLocation().href;
  tabs = useTabs();
  const { history } = useRouter();
  go = (to) => history.push(to);
  return null;
}
/** `list`: null until the hub has said which chats there are. */
const open = (
  at = "/chat/m1",
  frame: Partial<Frame> = {},
  list: readonly ChatSummary[] | null = chats,
) =>
  draw(
    <AgentsProvider chats={list ?? undefined}>
      <PanelProvider person="u1">
        <SharedProvider on={false} person="u1" chats={list ?? undefined}>
          <FrameView
            person={person}
            frame={ready({ displayName: "Ada", inboxCount: 0, ...frame })}
            reachable
            chats={list ?? undefined}
            onRetry={noop}
          >
            <Seen />
          </FrameView>
        </SharedProvider>
      </PanelProvider>
    </AgentsProvider>,
    at,
  );
const names = () =>
  [...document.querySelectorAll("[role=tablist] [role=tab]")].map((el) =>
    el.getAttribute("aria-label"),
  );
const follow = (to: string) => act(async () => go(to));
const kept = () => JSON.parse(localStorage.getItem("oryxa.tabs:u1") ?? "null");
/** Three tabs, the last of them open. */
const three = async (frame?: Partial<Frame>) => {
  const page = await open("/chat/m1", frame);
  await follow("/chat/c1");
  await follow("/chat/c2");
  return page;
};

describe("the tabs", () => {
  it("begin with the main chat, called as its agent, and every other chat that is opened has one", async () => {
    await open("/chat/c1");
    expect([names(), openTab()]).toEqual([["Atlas", "Notes"], "Notes"]);
    await follow("/chat/c2");
    await follow("/chat/c1");
    expect([names(), openTab()]).toEqual([["Atlas", "Notes", "Invoices"], "Notes"]);
    await press("tab", "Atlas");
    expect([where, openTab()]).toEqual(["/chat/m1", "Atlas"]);
  });

  it("are there the next time, by their ids alone, until the person signs out", async () => {
    await three();
    expect(kept()).toEqual([{ id: "c1" }, { id: "c2" }]);
    clear();
    await open("/chat/m1");
    expect(names()).toEqual(["Atlas", "Notes", "Invoices"]);
    forgetChats();
    expect(kept()).toBeNull();
  });

  it("have the name of one that the list does not have, and lose one that is gone", async () => {
    others = { old: { id: "old", title: "Last summer", agent: "s1", session: null } };
    localStorage.setItem("oryxa.tabs:u1", '[{"id":"old"},{"id":"gone"},{"id":7},null]');
    await open("/chat/m1");
    await vi.waitFor(() => expect(names()).toEqual(["Atlas", "Last summer"]));
    expect(kept()).toEqual([{ id: "old" }]);
  });

  it("lead to the chat that they have with an agent, and never to a job or routine of it", async () => {
    const routine = { id: "r1", title: "Every Friday", agent: "s1", session: null };
    others = { r1: { ...routine, askedIn: "m1", job: { id: "r1" } } };
    localStorage.setItem("oryxa.tabs:u1", '[{"id":"r1"}]');
    await open("/chat/m1");
    await vi.waitFor(() => expect(names()).toEqual(["Atlas", "Every Friday"]));
    const mila = tabs.all[1]?.agent;
    expect(mila?.name).toBe("Mila");
    await act(async () => mila && tabs.talkTo(mila));
    expect(where).toBe("/chat/c2");
  });

  it("say what goes on in one that is behind", async () => {
    const asks = { id: "i1", kind: "approval" as const, agent: "Mila", conversationId: "c2" };
    await open("/chat/c1", {
      waiting: [asks, { ...asks, id: "i2", conversationId: "j1", askedIn: "m1" }],
      working: [{ agent: "a1", conversationId: "c1" }],
    });
    await follow("/chat/c2");
    await follow("/chat/c3");
    // The main chat asks what the jobs ask that it handed on.
    expect(names()).toEqual(["Atlas, needs you", "Notes, working", "Invoices, needs you", "Goa"]);
    expect(document.querySelectorAll(".tab-dot")).toHaveLength(2);
    expect(document.querySelectorAll(".chat-tab .ring")).toHaveLength(1);
    await follow("/chat/m1");
    // Not of the one that is read.
    expect(document.querySelectorAll(".tab-dot")).toHaveLength(1);
  });

  it("close: the next one opens, then the one before, and the main chat stays", async () => {
    await three();
    await follow("/chat/c1");
    expect(named("button", "Close Atlas")).toBeUndefined();
    await press("button", "Close Notes");
    expect([names(), where]).toEqual([["Atlas", "Invoices"], "/chat/c2"]);
    await press("button", "Close Invoices");
    expect([names(), where]).toEqual([["Atlas"], "/chat/m1"]);
    // One behind goes without a move.
    await follow("/chat/c3");
    await follow("/chat/m1");
    await press("button", "Close Goa");
    expect([names(), where]).toEqual([["Atlas"], "/chat/m1"]);
  });

  it("close by Delete on one, which leaves the keyboard on the one beside it", async () => {
    await three();
    const on = (name: string, key: string) =>
      act(async () => {
        const tab = named("tab", name);
        tab?.focus();
        tab?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
    await on("Notes", "a");
    await on("Notes", "Delete");
    expect([names(), where]).toEqual([["Atlas", "Invoices"], "/chat/c2"]);
    expect(document.activeElement).toBe(named("tab", "Invoices"));
    await on("Invoices", "Backspace");
    expect([names(), where]).toEqual([["Atlas"], "/chat/m1"]);
    expect(document.activeElement).toBe(named("tab", "Atlas"));
    // The main chat stays.
    await on("Atlas", "Delete");
    expect(names()).toEqual(["Atlas"]);
  });

  it("are the only thing in their list for a screen reader, and nothing around them takes the keyboard", async () => {
    await three();
    const list = document.querySelector("[role=tablist]");
    const others = [...(list?.querySelectorAll("button, [tabindex]") ?? [])].filter(
      (el) => !el.matches("[role=tab], [aria-hidden=true][tabindex='-1']"),
    );
    expect(others).toEqual([]);
  });

  it("show at once which one was asked for, before its page is there", async () => {
    await three();
    // What the row shows in the very step in which it is pressed.
    act(() => named("tab", "Atlas")?.click());
    expect([openTab(), names()]).toEqual(["Atlas", ["Atlas", "Notes", "Invoices"]]);
    await follow("/chat/c2");
    act(() => named("button", "Close Invoices")?.click());
    expect([openTab(), names()]).toEqual(["Notes", ["Atlas", "Notes"]]);
    // An address that is followed meanwhile is the one that counts.
    await follow("/chat/c3");
    expect([openTab(), names()]).toEqual(["Goa", ["Atlas", "Notes", "Goa"]]);
  });

  it("keep the order that they were moved into", async () => {
    await three();
    await act(async () => tabs.order(["c2", "c1"]));
    expect(names()).toEqual(["Atlas", "Invoices", "Notes"]);
    expect(kept()).toEqual([{ id: "c2" }, { id: "c1" }]);
  });

  it("have one new chat at a time, which goes with the agent of the one that was open", async () => {
    await three();
    await press("button", "New chat");
    const first = where;
    expect(first).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=s1$/);
    expect(openTab()).toBe("New chat");
    /** The plus: its tab is called so too. */
    const plus = () => act(async () => document.querySelector<HTMLElement>(".tabs-new")?.click());
    await follow("/chat/c2");
    await plus();
    expect(where).toBe(first);
    // With another agent it is another one, in its place.
    await follow("/chat/m1");
    await plus();
    expect(where).toMatch(/\?agent=a1$/);
    expect(names()).toEqual(["Atlas", "Notes", "Invoices", "New chat"]);
  });

  it("begin with the main chat's at its place while the hub has not said anything yet", async () => {
    await three();
    clear();
    await open("/chat/c1", {}, null);
    // No name is made up for what is not known, and none has to move for another.
    expect(names()).toEqual(["Atlas", "Chat", "Chat"]);
    expect(document.querySelector(".chat-tab")?.hasAttribute("data-main")).toBe(true);
    expect(document.querySelector(".app")?.hasAttribute("data-still")).toBe(true);
    forgetChats();
    expect(Object.keys(localStorage).filter((key) => key.includes("tabs"))).toEqual([]);
  });

  it("are not called new where nobody knows what was said, and are asked for until somebody does", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { fetch } = globalThis;
    let isAway = true;
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.endsWith("/conversations/old")) return fetch(url);
      asked.push(url);
      return isAway
        ? Response.json({ code: "unavailable" }, { status: 503 })
        : Response.json({
            conversation: { id: "old", title: "Last summer", agent: "a1", session: null },
          });
    });
    localStorage.setItem("oryxa.tabs:u1", '[{"id":"old"}]');
    await open("/chat/m1");
    expect([names(), asked.length]).toEqual([["Atlas", "Chat"], 1]);
    // A new chat is another one, and not in its place.
    await act(async () => tabs.begin("a1"));
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=a1$/);
    expect(names()).toEqual(["Atlas", "Chat", "New chat"]);
    isAway = false;
    await act(async () => vi.advanceTimersByTimeAsync(11_000));
    expect(names()).toEqual(["Atlas", "Last summer", "New chat"]);
    const times = asked.length;
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(asked).toHaveLength(times);
  });

  it("that do not fit are behind a button that says how many, and the open one never is", async () => {
    vi.stubGlobal("innerWidth", 390);
    await three();
    expect(names()).toEqual(["Invoices"]);
    await press("button", "2 more chats");
    const rows = [...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent);
    expect(rows).toEqual(["Atlas", "Notes"]);
    await press("menuitem", "Notes");
    expect([where, names()]).toEqual(["/chat/c1", ["Notes"]]);
  });

  it("are none in the middle of nothing: an older hub has no main chat", async () => {
    await open("/chat/c1", {}, [chat("c1", "Notes")]);
    expect(names()).toEqual(["Notes"]);
    await press("button", "Close Notes");
    expect(where).toBe("/");
  });
});

describe("by keys, and from the Mac app's menu", () => {
  const type = async (key: string, more: KeyboardEventInit = { metaKey: true }) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
    await act(async () => void document.body.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const menu = async (name: string, detail?: unknown) => {
    const event = new CustomEvent(`oryxa-hub:${name}`, { detail, cancelable: true });
    await act(async () => void dispatchEvent(event));
    return event.defaultPrevented;
  };

  it("⌘1 to ⌘9 go to one, and Ctrl Tab and ⇧⌘[ ] from one to the next", async () => {
    await three();
    for (const [key, more, to] of [
      ["1", undefined, "m1"],
      ["2", undefined, "c1"],
      ["7", undefined, "c1"],
      ["Tab", { ctrlKey: true }, "c2"],
      ["Tab", { ctrlKey: true }, "m1"],
      ["Tab", { ctrlKey: true, shiftKey: true }, "c2"],
      ["{", { metaKey: true, shiftKey: true }, "c1"],
      ["}", { metaKey: true, shiftKey: true }, "c2"],
    ] as const) {
      expect(await type(key, more), key).toBe(true);
      expect(where, key).toBe(`/chat/${to}`);
    }
    for (const [detail, to] of [
      [1, "m1"],
      ["next", "c1"],
      ["previous", "m1"],
      [3, "c2"],
    ] as const) {
      await menu("tab", detail);
      expect(where, String(detail)).toBe(`/chat/${to}`);
    }
  });

  it("from another page they lead back to the chat that was open", async () => {
    await three();
    await follow("/inbox");
    await menu("tab", "next");
    expect(where).toBe("/chat/c2");
  });

  it("⌘W closes the open one, and is the window's where there is none to close", async () => {
    await three();
    expect(await type("w")).toBe(true);
    expect([where, names()]).toEqual(["/chat/c1", ["Atlas", "Notes"]]);
    expect(await menu("close-tab")).toBe(true);
    expect([where, names()]).toEqual(["/chat/m1", ["Atlas"]]);
    expect(await menu("close-tab")).toBe(false);
    await follow("/chat/c1");
    await follow("/inbox");
    expect(await menu("close-tab")).toBe(false);
    // What lies over it goes by its own Escape, and neither the tab nor the window with it.
    await follow("/chat/c1");
    const over = document.body.appendChild(document.createElement("div"));
    over.className = "dim";
    onTestFinished(() => over.remove());
    const heard = vi.fn();
    addEventListener("keydown", heard);
    onTestFinished(() => removeEventListener("keydown", heard));
    for (const way of [() => type("w"), () => menu("close-tab")]) {
      heard.mockClear();
      expect(await way()).toBe(true);
      expect(heard.mock.calls.map(([event]) => event.key)).toContain("Escape");
      expect(where).toBe("/chat/c1");
    }
  });

  it("⌘T begins a new one, and other keys are left alone", async () => {
    await three();
    expect(await type("t")).toBe(true);
    expect(where).toMatch(/\?agent=s1$/);
    const before = where;
    expect(await type("w", {})).toBe(false);
    expect(await type("1", { metaKey: true, altKey: true })).toBe(false);
    expect(where).toBe(before);
  });

  it("the Mac app's New Chat begins one only where the hub is too old to have a main chat", async () => {
    await open("/chat/c1", {}, [chat("c1", "Notes")]);
    await menu("new-chat");
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=a1$/);
  });
});
