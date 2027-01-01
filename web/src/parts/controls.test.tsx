// @vitest-environment happy-dom
import { act, useState } from "react";
import { expect, it, vi } from "vitest";
import { draw, key, named, press } from "../test-kit.tsx";
import { Progress, SearchField, Segments, TabSet } from "./controls.tsx";
import { sayUndo, Toasts } from "./toast.tsx";

const settle = (ms = 20) => act(async () => new Promise((done) => setTimeout(done, ms)));
const looks = [
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" },
] as const;

const picked = vi.fn();
function Pick() {
  const [look, setLook] = useState<"light" | "dark">("light");
  picked.mockImplementation(setLook);
  return <Segments label="Appearance" options={looks} value={look} onPick={picked} />;
}

it("one of a few: says which it is, and picks another by a press or by the arrows", async () => {
  await draw(<Pick />);
  expect(named("radiogroup", "Appearance")).toBeDefined();
  expect(named("radio", "Light")?.getAttribute("aria-checked")).toBe("true");
  await press("radio", "Dark");
  expect(picked.mock.calls).toEqual([["dark"]]);
  expect(named("radio", "Dark")?.getAttribute("aria-checked")).toBe("true");
  named("radio", "Dark")?.focus();
  await key(named("radio", "Dark") as HTMLElement, "ArrowLeft");
  await settle();
  expect(picked).toHaveBeenLastCalledWith("light");
});

it("two views: shows the picked one's, and only that drawing has its colour", async () => {
  const picked = vi.fn();
  const page = await draw(
    <TabSet
      label="What to show"
      tabs={[
        { id: "remind", name: "Reminders", drawing: "bell" },
        { id: "routine", name: "Routines", drawing: "loop" },
      ]}
      value="remind"
      onPick={picked}
    >
      Water the plants
    </TabSet>,
  );
  expect(named("tab", "Reminders")?.getAttribute("aria-selected")).toBe("true");
  expect(page.querySelector("[role=tabpanel]:not([hidden])")?.textContent).toBe("Water the plants");
  expect(page.querySelectorAll(".drawing-spot[data-tone]")).toHaveLength(1);
  await press("tab", "Routines");
  expect(picked).toHaveBeenCalledWith("routine");
});

it("a field that finds is named, and keeps the browser's own help away", async () => {
  const page = await draw(<SearchField label="Find a setting" />);
  const field = page.querySelector("input");
  expect(field?.getAttribute("aria-label")).toBe("Find a setting");
  expect(field?.autocomplete).toBe("off");
});

it("says how far something is", async () => {
  await draw(<Progress label="Week" value={61} />);
  const bar = named("progressbar", "Week") as HTMLElement;
  expect(bar.getAttribute("aria-valuenow")).toBe("61");
  expect(bar.querySelector<HTMLElement>(".progress-done")?.style.width).toBe("61%");
});

it("what was done can be undone for as long as it says so", async () => {
  await draw(<Toasts />);
  const undone = vi.fn();
  await act(async () => sayUndo("Forgotten.", undone));
  await settle();
  expect(document.querySelector(".toast")?.textContent).toBe("Forgotten.Undo");
  await press("button", "Undo");
  expect(undone).toHaveBeenCalledOnce();
});
