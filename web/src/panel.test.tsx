// @vitest-environment happy-dom
// Which tool is open beside the chat, and where, as whoever asks it sees it.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Panel, PanelProvider, usePanel, usePlace, useSplit } from "./panel.tsx";
import { inside } from "./test-kit.tsx";

async function show() {
  const panel = await inside(PanelProvider, usePanel);
  return { panel, tell: (say: (panel: Panel) => void) => act(async () => say(panel())) };
}

it("is closed until it is asked for something", async () => {
  const { panel, tell } = await show();
  expect(panel().open).toBe(false);
  await tell((p) => p.show("computer"));
  expect(panel()).toMatchObject({ open: true, view: "computer", wide: false, pip: false });
});

it("a tool's own button opens it, changes to it from another, and closes it", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.pick("files"));
  expect(panel()).toMatchObject({ open: true, view: "files" });
  await tell((p) => p.pick("chats"));
  expect(panel()).toMatchObject({ open: true, view: "chats" });
  await tell((p) => p.setWide(true, "chats"));
  await tell((p) => p.pick("chats"));
  expect(panel()).toMatchObject({ open: false, wide: false });
  // The Mac app's menu of before 0.7.0 opens the last one again.
  await tell((p) => p.toggle());
  expect(panel()).toMatchObject({ open: true, view: "chats" });
});

it("the computer is in one place at a time: beside the chat, the whole window or its small one", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setPip("computer"));
  expect(panel()).toMatchObject({ open: false, wide: false, pip: "computer" });
  await tell((p) => p.show("files"));
  expect(panel()).toMatchObject({ open: true, view: "files", pip: "computer" });
  await tell((p) => p.setWide(true));
  expect(panel()).toMatchObject({ view: "computer", wide: true, pip: false });
  await tell((p) => p.setPip("computer"));
  // Hidden, it is not beside the chat either.
  await tell((p) => p.setPip(false));
  expect(panel()).toMatchObject({ open: false, view: "computer", wide: false, pip: false });
});

it("hands each slot's element to whoever draws into it", async () => {
  const now = await inside(PanelProvider, () => ({
    ...{ setSlot: usePanel().setSlot, box: usePlace("box"), tool: usePlace("tool") },
  }));
  const el = document.createElement("div");
  await act(async () => now().setSlot("box", el));
  expect([now().box, now().tool]).toEqual([el, undefined]);
  await act(async () => now().setSlot("box", null));
  expect(now().box).toBeNull();
});

it("the computer's own button brings it back from its small window, which waits behind other tools", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setPip("computer"));
  await tell((p) => p.pick("files"));
  expect(panel()).toMatchObject({ open: true, view: "files", pip: "computer" });
  await tell((p) => p.pick("computer"));
  expect(panel()).toMatchObject({ open: true, view: "computer", pip: false });
});

it("a tool can be told where to begin, anew each time, and the next one is not", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.show("steps", "m1"));
  const first = panel().begins;
  expect(first).toEqual({ at: "m1" });
  await tell((p) => p.show("steps", "m1"));
  expect(panel().begins).toEqual({ at: "m1" });
  expect(panel().begins).not.toBe(first);
  await tell((p) => p.show("files"));
  expect(panel().begins).toBeUndefined();
});

const page = { state: "live", mine: false } as const;

it("another conversation leaves the last one's small window and expanded page behind", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setWide(true));
  await tell((p) => p.leave(true));
  expect(panel()).toMatchObject({ view: "computer", wide: false });
  await tell((p) => p.setPip("computer"));
  await tell((p) => p.leave(false));
  expect(panel().pip).toBe("computer");
  await tell((p) => p.leave(true));
  expect(panel().pip).toBe(false);
});

it("a computer that fell asleep leaves the whole window, and does not take it as it wakes", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setPage(page));
  await tell((p) => p.setWide(true));
  expect(panel()).toMatchObject({ wide: true });
  await tell((p) => p.setPage({ ...page, state: "closed" }));
  expect(panel()).toMatchObject({ view: "computer", wide: false });
  await tell((p) => p.setPage(page));
  expect(panel().wide).toBe(false);
});

describe("the Mac app's own Browser", () => {
  it("is a tool of its own, whatever the agent's computer does", async () => {
    const { panel, tell } = await show();
    await tell((p) => p.show("browser"));
    expect(panel()).toMatchObject({ open: true, view: "browser" });
    await tell((p) => p.setWide(true, "browser"));
    expect(panel()).toMatchObject({ view: "browser", wide: true });
    await tell((p) => p.setPage({ ...page, state: "closed" }));
    expect(panel()).toMatchObject({ view: "browser", wide: true });
    await tell((p) => p.setWide(false, "browser"));
    expect(panel()).toMatchObject({ view: "browser", wide: false });
  });

  it("leaves the computer in its small window, which expands to the computer", async () => {
    const { panel, tell } = await show();
    await tell((p) => p.setPage(page));
    await tell((p) => p.setPip("computer"));
    await tell((p) => p.show("browser"));
    expect(panel()).toMatchObject({ view: "browser", pip: "computer" });
    await tell((p) => p.setWide(true));
    expect(panel()).toMatchObject({ view: "computer", wide: true, pip: false });
  });
});

/** The window at another width, as its edge is dragged. */
const resize = (width: number) =>
  act(async () => {
    vi.stubGlobal("innerWidth", width);
    window.dispatchEvent(new Event("resize"));
  });

describe("in a small window", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  const as = async (width: number) => {
    await resize(width);
    const panel = await inside((props) => <PanelProvider {...props} person="ada" />, usePanel);
    return { panel, tell: (say: (panel: Panel) => void) => act(async () => say(panel())) };
  };

  it("the chat comes first: the tool goes as it is made small, and is there again in a large one", async () => {
    const { panel, tell } = await as(1280);
    await tell((p) => p.show("files"));
    await resize(959);
    expect(panel()).toMatchObject({ open: false, waits: "files" });
    // Asked for, it lies over the chat. That says nothing about a large window.
    await tell((p) => p.show("chats"));
    expect(panel()).toMatchObject({ open: true, view: "chats" });
    await tell((p) => p.close());
    await resize(1280);
    expect(panel()).toMatchObject({ open: true, view: "files", waits: undefined });
    // Closed in a large one, it is closed.
    await tell((p) => p.close());
    await resize(700);
    await resize(1280);
    expect(panel().open).toBe(false);
  });

  it("a document and the steps wait too, though the next visit begins without them", async () => {
    const { panel, tell } = await as(1280);
    await tell((p) => p.show("steps", "m1"));
    const { begins } = panel();
    await resize(700);
    await resize(1280);
    expect(panel()).toMatchObject({ open: true, view: "steps" });
    // The same one: asked for anew, it would begin at the top.
    expect(panel().begins).toBe(begins);
    await tell((p) => p.openDocument({ id: "d1", title: "Plan" }));
    await resize(700);
    await resize(1280);
    expect(panel()).toMatchObject({ open: true, view: "files", document: { id: "d1" } });
    await tell((p) => p.closeDocuments());
    expect(panel()).toMatchObject({ open: true, view: "steps" });
  });

  it("a tool that was opened there stays as the window grows", async () => {
    const { panel, tell } = await as(700);
    expect(panel().open).toBe(false);
    await tell((p) => p.show("times"));
    await resize(1280);
    expect(panel()).toMatchObject({ open: true, view: "times" });
  });

  it("one that was open in the last visit is there once the window has room for it", async () => {
    await (await as(1280)).tell((p) => p.show("files"));
    const { panel } = await as(700);
    expect(panel()).toMatchObject({ open: false, waits: undefined });
    await resize(1280);
    expect(panel()).toMatchObject({ open: true, view: "files" });
  });

  it("the small window takes nothing from a tool that waits, and is not there twice", async () => {
    const { panel, tell } = await as(1280);
    await tell((p) => p.show("times"));
    await resize(940);
    await tell((p) => p.setPip("computer"));
    expect(panel()).toMatchObject({ open: false, view: "times", pip: "computer" });
    await resize(1280);
    expect(panel()).toMatchObject({ open: true, view: "times", pip: "computer" });
    await tell((p) => p.show("computer"));
    await resize(940);
    await tell((p) => p.setPip("computer"));
    await resize(1280);
    expect(panel()).toMatchObject({ open: true, view: "computer", pip: false });
  });
});

describe("what this browser keeps", () => {
  const both = () => {
    const [split, setSplit] = useSplit();
    return { ...usePanel(), split, setSplit };
  };
  const as = async (person?: string) => {
    const panel = await inside((props) => <PanelProvider {...props} person={person} />, both);
    const tell = (say: (now: ReturnType<typeof both>) => void) => act(async () => say(panel()));
    return { panel, tell };
  };
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("is each person's open tool, the chat's share beside it, and where they have the sidebar", async () => {
    const { tell } = await as("ada");
    await tell((p) => p.show("files"));
    await tell((p) => p.setSplit(0.6));
    await tell((p) => p.setSides({ page: false, home: true }));
    expect((await as("ada")).panel()).toMatchObject({
      ...{ open: true, view: "files", split: 0.6 },
      sides: { page: false, home: true, tool: false, over: false },
    });
    // As it is drawn: Home without the sidebar, the rest with it.
    expect((await as("bo")).panel()).toMatchObject({
      ...{ open: false, split: 0.44 },
      sides: { page: true, home: false, tool: false, over: false },
    });
  });

  it("is not what one reply did, which the next visit begins without", async () => {
    const { tell } = await as("ada");
    await tell((p) => p.show("files"));
    await tell((p) => p.show("steps"));
    expect((await as("ada")).panel()).toMatchObject({ open: false, view: "files" });
  });

  it("is nothing without a person, and anything odd in its place is not believed", async () => {
    const { tell } = await as();
    await tell((p) => p.show("files"));
    expect(localStorage.length).toBe(0);
    for (const odd of [
      ...["{", "null", "7", '{"split":"wide","open":true}', '{"split":7,"open":1}'],
      // What an earlier version kept.
      '{"open":true,"other":400,"browser":700}',
      // This app has no Browser.
      '{"open":true,"view":"browser"}',
    ]) {
      localStorage.setItem("oryxa.panel:ada", odd);
      expect((await as("ada")).panel(), odd).toMatchObject({ open: false, split: 0.44 });
    }
  });
});
