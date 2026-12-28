// @vitest-environment happy-dom
// Settings → You as a person uses it: the dial by pointer and by keys, the rows under it, and saving
// by itself. The hub is a list of what it was sent.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "./data/settings.ts";
import { arc, Day, zones } from "./day.tsx";
import { key, named, noop, press, type } from "./test-kit.tsx";

const unset = { name: "", timeZone: "", workStart: "", workEnd: "", quietStart: "", quietEnd: "" };
const asha = {
  name: "Asha",
  timeZone: "Asia/Kolkata",
  workStart: "10:00",
  workEnd: "19:00",
  quietStart: "22:00",
  quietEnd: "08:00",
};

let sent: Profile[];
let onSaved: ReturnType<typeof vi.fn<(saved: Profile) => void>>;
/** The hub's answer to each save, in turn, then yes. */
let answers: (() => Promise<Response>)[];
const yes = async () => Response.json({ ok: true });
const no = async () => Response.json({ ok: false, code: "unexpected" }, { status: 503 });

let root: Root;
let page: HTMLElement;
const show = (profile: Profile) =>
  act(async () => root.render(<Day profile={profile} onSaved={onSaved} onLost={noop} />));
const settled = () => act(async () => new Promise((done) => setTimeout(done, 5)));

beforeEach(() => {
  sent = [];
  answers = [];
  onSaved = vi.fn();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return (answers.shift() ?? yes)();
  });
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const handle = (name: string) =>
  page.querySelector<HTMLElement>(`.day-handle[aria-label="${name}"]`);
const time = (name: string) =>
  page.querySelector<HTMLElement>(`.day-time[aria-label="${name}"]`) as HTMLElement;
const times = () => [...page.querySelectorAll(".day-time")].map((el) => el.textContent);
const name = () => page.querySelector("input") as HTMLInputElement;
const release = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  });

/** Presses a handle and drags it to those hours; the page has no layout, so its centre is 0, 0. */
async function drag(which: string, ...hours: number[]) {
  const el = handle(which) as HTMLElement;
  let held = false;
  el.setPointerCapture = () => {
    held = true;
  };
  el.hasPointerCapture = () => held;
  const point = (type: string, hour = 0) =>
    act(async () => {
      const angle = ((hour - 6) / 12) * Math.PI;
      const at = { clientX: 150 * Math.cos(angle), clientY: 150 * Math.sin(angle) };
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, ...at }));
    });
  // Passing over a handle, not holding it, moves nothing.
  await point("pointermove", 3);
  await point("pointerdown");
  for (const hour of hours) await point("pointermove", hour);
  return () => point("pointerup");
}

describe("the dial", () => {
  it("says the same times as the rows, for the pointer and for a screen reader", async () => {
    await show(asha);
    expect(times()).toEqual(["10:00", "19:00", "22:00", "08:00"]);
    expect(handle("Work starts")?.getAttribute("aria-valuetext")).toBe("10:00");
    expect(handle("Quiet ends")?.getAttribute("aria-valuenow")).toBe("8");
  });

  it("drags half an hour at a time, round midnight, and saves once, on letting go", async () => {
    await show(asha);
    const letGo = await drag("Quiet starts", 23, 0.1, 0.8);
    expect(times()).toEqual(["10:00", "19:00", "01:00", "08:00"]);
    expect(sent).toEqual([]);
    await letGo();
    await settled();
    expect(sent).toEqual([{ ...asha, quietStart: "01:00" }]);
    expect(onSaved).toHaveBeenCalledWith({ ...asha, quietStart: "01:00" });
  });

  it("moves by keys, from the handle or the row, and saves when the key is let go", async () => {
    await show({ ...asha, workStart: "09:10", quietStart: "23:30" });
    await key(time("Work starts"), "ArrowRight");
    expect(times()[0]).toBe("09:30");
    expect(sent).toEqual([]);
    await release(time("Work starts"));
    await key(handle("Quiet starts") as Element, "ArrowUp");
    expect(times()[2]).toBe("00:00");
    await key(handle("Quiet starts") as Element, "ArrowDown");
    await key(handle("Quiet starts") as Element, "ArrowDown");
    expect(times()[2]).toBe("23:00");
    await release(handle("Quiet starts") as Element);
    await settled();
    expect(sent.map((p) => [p.workStart, p.quietStart])).toEqual([
      ["09:30", "23:30"],
      ["09:30", "23:00"],
    ]);
  });

  it("steps past the other end by keys, never onto it", async () => {
    await show({ ...asha, workStart: "18:30" });
    await key(time("Work starts"), "ArrowRight");
    expect(times().slice(0, 2)).toEqual(["19:30", "19:00"]);
  });

  it("draws hours that run past midnight the short way, and long ones the long way", () => {
    const long = (start: string, end: string) => arc(start, end).split(" ")[5];
    expect(long("22:00", "08:00")).toBe("0");
    expect(long("20:00", "09:00")).toBe("1");
    expect(long("10:00", "19:00")).toBe("0");
    expect(arc("00:00", "06:00")).toBe("M170.00 20.00 A150 150 0 0 1 320.00 170.00");
  });

  it("puts the little ball at now in the person's zone, where it may be tomorrow already", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-22T13:15:00Z"), toFake: ["Date"] });
    await show({ ...asha, timeZone: "Pacific/Auckland" });
    expect(page.querySelector(".day-now")?.getAttribute("alt")).toBe("Now, 02:15");
  });
});

describe("nothing set yet", () => {
  it("shows nothing set, and saves nothing by itself", async () => {
    await show(unset);
    expect(times()).toEqual(["--:--", "--:--", "--:--", "--:--"]);
    expect(page.querySelectorAll(".day-handle, path.day-ring")).toHaveLength(0);
    expect(named("combobox", "Time zone, not set", page)?.textContent).toContain("Not set");
    await act(async () => name().focus());
    await act(async () => name().blur());
    await settled();
    expect(sent).toEqual([]);
  });

  it("starts the hours at a press, both ends at once, and saves them", async () => {
    await show(unset);
    await act(async () => time("Quiet starts").click());
    await settled();
    expect(times()).toEqual(["--:--", "--:--", "22:00", "08:00"]);
    expect(sent).toEqual([{ ...unset, quietStart: "22:00", quietEnd: "08:00" }]);
  });

  it("goes back to it with Delete, or when one end is dragged onto the other", async () => {
    await show(asha);
    await key(handle("Work ends") as Element, "Delete");
    // The handle is gone, and the keyboard is still somewhere.
    expect(document.activeElement).toBe(time("Work ends"));
    const letGo = await drag("Quiet starts", 3, 8);
    await letGo();
    await settled();
    expect(times()).toEqual(["--:--", "--:--", "--:--", "--:--"]);
    expect(sent.map((p) => [p.workStart, p.workEnd, p.quietStart, p.quietEnd])).toEqual([
      ["", "", "22:00", "08:00"],
      ["", "", "", ""],
    ]);
  });
});

describe("saving by itself", () => {
  it("one at a time, the newest last, and what is typed meanwhile stays", async () => {
    let finish = () => {};
    answers = [() => new Promise((done) => (finish = () => done(Response.json({ ok: true }))))];
    await show(asha);
    await act(async () => name().focus());
    await type(name(), "Noor ");
    await act(async () => name().blur());
    await key(time("Work ends"), "ArrowLeft");
    await release(time("Work ends"));
    await act(async () => name().focus());
    await type(name(), "Noor Jahan");
    expect(sent).toEqual([{ ...asha, name: "Noor" }]);
    await act(async () => finish());
    await settled();
    // The half-typed name waits for the person to leave it.
    expect(sent.slice(1)).toEqual([{ ...asha, name: "Noor", workEnd: "18:30" }]);
    expect(name().value).toBe("Noor Jahan");
    await act(async () => name().blur());
    await settled();
    expect(sent.at(-1)).toEqual({ ...asha, name: "Noor Jahan", workEnd: "18:30" });
    expect(sent).toHaveLength(3);
  });

  it("says when it did not save, keeps what was set, and tries again", async () => {
    answers = [no];
    const inView = vi.spyOn(Element.prototype, "scrollIntoView");
    await show(asha);
    await type(name(), "Noor");
    await key(name(), "Enter");
    await settled();
    const alert = () => page.querySelector("[role=alert]")?.textContent;
    // It stands under the hours, which a short window has no room for.
    expect(inView.mock.contexts).toEqual([page.querySelector("[role=alert]")]);
    expect(alert()).toBe("Could not save.Try again");
    expect(name().value).toBe("Noor");
    expect(onSaved).not.toHaveBeenCalled();
    await press("button", "Try again", page);
    await settled();
    expect(sent.map((p) => p.name)).toEqual(["Noor", "Noor"]);
    expect(alert()).toBeUndefined();
  });

  it("keeps a name still being typed when Settings closes", async () => {
    await show(asha);
    await type(name(), "Noor");
    await act(async () => root.render(null));
    expect(sent).toEqual([{ ...asha, name: "Noor" }]);
  });

  it("saves the zone picked from the list", async () => {
    await show(asha);
    await press("combobox", "Time zone, Kolkata", page);
    await settled();
    const row = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
      el.textContent?.startsWith("New York"),
    );
    await act(async () => row?.click());
    await settled();
    expect(sent).toEqual([{ ...asha, timeZone: "America/New_York" }]);
  });

  it("autosaves Role / Title, trimmed, alongside Name", async () => {
    await show({ ...asha, title: "Design" });
    const inputs = [...page.querySelectorAll<HTMLInputElement>("input")];
    const titleInput = inputs[1];
    expect(titleInput.value).toBe("Design");
    await act(async () => titleInput.focus());
    await type(titleInput, "  Product Design  ");
    await act(async () => titleInput.blur());
    await settled();
    expect(sent).toEqual([{ ...asha, title: "Product Design" }]);
  });
});

describe("time zones", () => {
  it("lists the person's own city, the ones most asked for, then the rest by name", () => {
    const names = zones("Europe/London").map(({ name }) => name);
    expect(names.slice(0, 6)).toEqual([
      "London",
      "Kolkata",
      "Dubai",
      "New York",
      "Singapore",
      "Abidjan",
    ]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("lists each city once by the name used now, the picked one first, with its time", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-22T09:00:00Z"), toFake: ["Date"] });
    // Chrome's own name for it, which an earlier version saved.
    const list = zones("Asia/Calcutta");
    expect(list[0]).toMatchObject({ id: "Asia/Kolkata", name: "Kolkata", more: "14:30" });
    expect(list.filter((zone) => zone.name === "Kolkata")).toHaveLength(1);
    expect(list.map((zone) => zone.name)).not.toContain("Calcutta");
    expect(list.find((zone) => zone.name === "New York")).toMatchObject({ more: "04:00" });
    // After the picked one and the four cities asked for most.
    const names = list.slice(5).map((zone) => zone.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("offers this browser's zone first until one is picked", () => {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(zones("")[0]?.id).toBe(zones(here)[0]?.id);
  });
});
