// @vitest-environment happy-dom
// What the panel shows, as whoever asks it sees it.
import { act } from "react";
import { expect, it } from "vitest";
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
  await tell((p) => p.show("browser"));
  expect(panel()).toMatchObject({ open: true, view: "browser", wide: false, pip: false });
});

it("the browser is in one place at a time: the panel, the whole page or its small window", async () => {
  const { panel, tell } = await show();
  await tell((p) => p.setPip(true));
  expect(panel()).toMatchObject({ view: "sessions", wide: false, pip: true });
  await tell((p) => p.show("job"));
  expect(panel()).toMatchObject({ view: "job", pip: true });
  await tell((p) => p.setWide(true));
  expect(panel()).toMatchObject({ view: "browser", wide: true, pip: false });
  await tell((p) => p.setPip(true));
  await tell((p) => p.setPip(false));
  expect(panel()).toMatchObject({ view: "browser", wide: false, pip: false });
});

it("hands each slot's element to whoever draws into it", async () => {
  const { panel, tell } = await show();
  const el = document.createElement("div");
  await tell((p) => p.setSlot("composer", el));
  expect([panel().composerSlot, panel().browserSlot]).toEqual([el, null]);
  await tell((p) => p.setSlot("composer", null));
  expect(panel().composerSlot).toBeNull();
});
