// @vitest-environment happy-dom
// That somebody wrote in a shared chat is told in the whole app, whatever is open in it, until the person
// looks at that chat.
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { at } from "../visual/events.ts";
import { HOTELS, jobChat, mainChat, withMain } from "../visual/world.ts";
import { forStand, open, settled } from "./stand-kit.tsx";
import { named, press } from "./test-kit.tsx";

const stand = forStand();
const NEWS = "Something new in “Launch plan”";

/** A teammate writes there, and the hub says that something changed. */
async function writes(when = "14:02") {
  const list = stand.hub.shared.list.map((one) => ({ ...one, asked: false, lastActive: at(when) }));
  stand.hub.shared.list = list;
  await act(async () => void dispatchEvent(new Event("focus")));
  await settled();
}
/** What a button says of itself beside its name, and whether it has the dot. */
const says = (name: string) => {
  const button = named("button", name);
  return [
    button?.getAttribute("aria-description") ?? null,
    !!button?.querySelector(".rail-dot, .dot"),
  ];
};
const tabs = () =>
  [...document.querySelectorAll(".tab-name")].map((tab) => [
    tab.getAttribute("aria-label"),
    !!tab.querySelector(".tab-dot"),
  ]);

describe("something new in a shared chat", () => {
  it("is told on Chats in the strip, though that tool was never open, until the chat is opened", async () => {
    const app = await open("/chat/main");
    expect(says("Chats")).toEqual([null, false]);
    await writes();
    expect(says("Chats")).toEqual([NEWS, true]);
    // In the tool it is its row that says so.
    await press("button", "Chats");
    await act(async () => named("tab", "Chats with Teammates")?.click());
    expect(says("Chats")[1]).toBe(false);
    const row = [...document.querySelectorAll(".chat-row")].find((one) =>
      one.querySelector(".dot"),
    );
    expect(row?.textContent).toContain("Launch plan");
    await act(async () => (row as HTMLElement).click());
    await settled();
    expect(app.where()).toBe("/shared/launch");
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "main" } }));
    await settled();
    await press("button", "Chats");
    expect(says("Chats")).toEqual([null, false]);
  });

  it("is told on its tab, where it has one", async () => {
    const app = await open("/shared/launch");
    await writes("14:01");
    // Not of the one that is being read.
    expect(tabs().at(-1)).toEqual(["Launch plan", false]);
    await act(async () => app.navigate({ to: "/chat/$id", params: { id: "main" } }));
    await settled();
    expect(tabs().at(-1)).toEqual(["Launch plan", false]);
    await writes("14:02");
    expect(tabs().at(-1)).toEqual(["Launch plan, something new", true]);
  });

  it("is told on Home, which has no strip", async () => {
    await open("/");
    await writes();
    expect(says("Chats")).toEqual([NEWS, true]);
  });

  it("is told in the smallest window on the button of its drawer, and in that", async () => {
    vi.stubGlobal("innerWidth", 390);
    await open("/chat/main");
    const button = () => named("button", "Everything else");
    expect(button()?.dataset.news).toBeUndefined();
    await writes();
    expect([button()?.dataset.news, button()?.getAttribute("aria-description")]).toEqual([
      "true",
      NEWS,
    ]);
    await press("button", "Everything else");
    expect(says("Chats")).toEqual([NEWS, true]);
  });
});

describe("the person's own name", () => {
  it("is the sidebar's in the chat too, though the team was read before it changed", async () => {
    stand.hub.profile = { ...stand.hub.profile, name: "Zoe" };
    const waits = { ...HOTELS, state: "in_line" } as const;
    stand.hub.chats = withMain(mainChat([], waits), jobChat(waits, []));
    await open("/chat/hotels");
    const letter = (within: string) =>
      document.querySelector(`${within} .person-face`)?.textContent;
    await vi.waitFor(() => expect(letter(".job-note")).toBe("Z"));
    expect(letter(".side-you")).toBe("Z");
  });
});
