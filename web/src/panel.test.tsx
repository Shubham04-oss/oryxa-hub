// @vitest-environment happy-dom
// What the panel shows, as whoever asks it sees it.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { inside } from "./test-kit.tsx";

async function show() {
  const panel = await inside(PanelProvider, usePanel);
  return { panel, tell: (say: (panel: Panel) => void) => act(async () => say(panel())) };
}

it("opens on what it is asked to show, though it was closed", async () => {
  const { panel, tell } = await show();
  expect(panel()).toMatchObject({ open: true, view: "sessions" });
  await tell((p) => p.toggle());
  expect(panel().open).toBe(false);
  await tell((p) => p.show("computer"));
  expect(panel()).toMatchObject({ open: true, view: "computer", wide: false, pip: false });
});

it("the browser is in one place at a time: the panel, the whole page or its small window", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setPip(true));
  expect(panel()).toMatchObject({ view: "sessions", wide: false, pip: true });
  await tell((p) => p.show("job"));
  expect(panel()).toMatchObject({ view: "job", pip: true });
  await tell((p) => p.setWide(true));
  expect(panel()).toMatchObject({ view: "computer", wide: true, pip: false });
  await tell((p) => p.setPip(true));
  await tell((p) => p.setPip(false));
  expect(panel()).toMatchObject({ view: "computer", wide: false, pip: false });
});

it("hands each slot's element to whoever draws into it", async () => {
  const { panel, tell } = await show();
  const el = document.createElement("div");
  await tell((p) => p.setSlot("composer", el));
  expect([panel().composerSlot, panel().browserSlot]).toEqual([el, null]);
  await tell((p) => p.setSlot("composer", null));
  expect(panel().composerSlot).toBeNull();
});

it("the switcher leaves the small window where it is, and closing the panel starts it over", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setPip(true));
  await tell((p) => p.pick("computer"));
  expect(panel()).toMatchObject({ view: "computer", pip: true });
  await tell((p) => p.toggle());
  expect(panel()).toMatchObject({ open: false, view: "sessions", pip: true });
  // Its page comes back to the panel, so the panel opens for it.
  await tell((p) => p.setPip(false));
  expect(panel()).toMatchObject({ open: true, view: "computer", pip: false });
});

const page = { state: "live", mine: false } as const;

it("another conversation leaves the last one's small window and expanded page behind", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setWide(true));
  await tell((p) => p.leave(true));
  expect(panel()).toMatchObject({ view: "computer", wide: false });
  await tell((p) => p.setPip(true));
  await tell((p) => p.leave(false));
  expect(panel().pip).toBe(true);
  await tell((p) => p.leave(true));
  expect(panel().pip).toBe(false);
});

it("a computer that fell asleep leaves the whole window, and does not take it as it wakes", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setPage(page));
  await tell((p) => p.setWide(true));
  expect(panel()).toMatchObject({ wide: true, watching: true });
  await tell((p) => p.setPage({ ...page, state: "closed" }));
  expect(panel()).toMatchObject({ view: "computer", wide: false, watching: true });
  await tell((p) => p.setPage(page));
  expect(panel()).toMatchObject({ wide: false, watching: true });
});

describe("the Mac app's own Browser", () => {
  it("is a view of its own, with the room a page needs, whatever the agent's computer does", async () => {
    const { panel, tell } = await show();
    await tell((p) => p.show("browser"));
    expect(panel()).toMatchObject({ open: true, view: "browser", watching: true });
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
    await tell((p) => p.setPip(true));
    await tell((p) => p.show("browser"));
    expect(panel()).toMatchObject({ view: "browser", pip: true, watching: true });
    await tell((p) => p.setWide(true));
    expect(panel()).toMatchObject({ view: "computer", wide: true, pip: false });
  });
});

describe("what this browser keeps", () => {
  const as = async (person?: string) => {
    const panel = await inside((props) => <PanelProvider {...props} person={person} />, usePanel);
    return { panel, tell: (say: (panel: Panel) => void) => act(async () => say(panel())) };
  };
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("is each person's width of each kind, and whether the panel was open", async () => {
    const { tell } = await as("ada");
    await tell((p) => p.setWidth("other", 400));
    await tell((p) => p.setWidth("browser", 700));
    await tell((p) => p.toggle());
    expect((await as("ada")).panel()).toMatchObject({
      open: false,
      widths: { other: 400, browser: 700 },
    });
    expect((await as("bo")).panel()).toMatchObject({
      open: true,
      widths: { other: 320, browser: 560 },
    });
  });

  it("is nothing without a person, and anything odd in its place is not believed", async () => {
    const { tell } = await as();
    await tell((p) => p.toggle());
    expect(localStorage.length).toBe(0);
    for (const odd of ["{", "null", "7", '{"other":"wide","browser":-1}']) {
      localStorage.setItem("oryxa.panel:ada", odd);
      expect((await as("ada")).panel(), odd).toMatchObject({
        open: true,
        widths: { other: 320, browser: 560 },
      });
    }
  });

  it("is not changed by a narrow screen, where the panel starts closed and comes and goes", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
    const { panel, tell } = await as("ada");
    expect(panel().open).toBe(false);
    await tell((p) => p.toggle());
    // The panel covers the chat there, so the small window over the chat closes it.
    await tell((p) => p.setPip(true));
    expect(panel()).toMatchObject({ open: false, pip: true });
    vi.unstubAllGlobals();
    expect((await as("ada")).panel().open).toBe(true);
  });
});
