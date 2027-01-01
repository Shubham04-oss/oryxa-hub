// @vitest-environment happy-dom
// Settings → You as a person uses it: the band of the day by pointer and by keys, the lists under it, and
// saving by itself. The hub is a list of what it was sent.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "./data/settings.ts";
import { pieces, useProfile, zones } from "./day.tsx";
import { YouPage } from "./pages/settings/you.tsx";
import { key, named, noop, press, ready, type } from "./test-kit.tsx";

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
function You({ profile }: { profile: Profile }) {
  const edits = useProfile(profile, { onSaved, onLost: noop });
  return <YouPage person="p1" load={ready(profile)} retry={noop} edits={edits} />;
}
const show = (profile: Profile) => act(async () => root.render(<You profile={profile} />));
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

const handle = (name: string) => named("slider", name, page) as HTMLElement;
const pickOf = (name: string) =>
  [...page.querySelectorAll<HTMLElement>("button.pick")].find((el) =>
    el.getAttribute("aria-label")?.startsWith(`${name}: `),
  );
const EDGES = ["Work starts", "Work ends", "Quiet starts", "Quiet ends"];
/** As the lists under the band say them; nothing where the hours are not set. */
const times = () => EDGES.map((one) => pickOf(one)?.textContent);
const none = [undefined, undefined, undefined, undefined];
const name = () => page.querySelector("input") as HTMLInputElement;
/** What a menu that is open has to pick from. */
const rows = () =>
  [...document.querySelectorAll("[role=menuitemradio]")].map((el) => el.textContent);
const release = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  });

/** Presses an end and drags it to those hours, on a band of 240 pixels. */
async function drag(which: string, ...hours: number[]) {
  const el = handle(which);
  const at = { left: 0, width: 240 } as DOMRect;
  vi.spyOn(el.parentElement as HTMLElement, "getBoundingClientRect").mockReturnValue(at);
  let held = false;
  el.setPointerCapture = () => {
    held = true;
  };
  el.hasPointerCapture = () => held;
  const point = (type: string, hour = 0) =>
    act(async () => {
      const at = { clientX: hour * 10, clientY: 20 };
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, ...at }));
    });
  // Passing over it, not holding it, moves nothing.
  await point("pointermove", 3);
  await point("pointerdown");
  for (const hour of hours) await point("pointermove", hour);
  return () => point("pointerup");
}

describe("the band", () => {
  it("says the same times as the lists, for the pointer and for a screen reader", async () => {
    await show(asha);
    expect(times()).toEqual(["10:00", "19:00", "22:00", "08:00"]);
    expect(handle("Work starts").getAttribute("aria-valuetext")).toBe("10:00");
    expect(handle("Quiet ends").getAttribute("aria-valuenow")).toBe("8");
    expect(handle("Quiet starts").style.left).toBe(`${(22 / 24) * 100}%`);
  });

  it("drags half an hour at a time, round midnight, and saves once, on letting go", async () => {
    await show(asha);
    const letGo = await drag("Quiet starts", 23, 24.1, 24.8);
    expect(times()).toEqual(["10:00", "19:00", "01:00", "08:00"]);
    expect(sent).toEqual([]);
    await letGo();
    await settled();
    expect(sent).toEqual([{ ...asha, quietStart: "01:00" }]);
    expect(onSaved).toHaveBeenCalledWith({ ...asha, quietStart: "01:00" });
  });

  it("goes past the other end by the pointer, and is never left on it", async () => {
    await show(asha);
    const letGo = await drag("Work starts", 18.5, 19);
    expect(times().slice(0, 2)).toEqual(["18:30", "19:00"]);
    await letGo();
    await settled();
    expect(sent.at(-1)?.workStart).toBe("18:30");
  });

  it("moves by keys, and saves when the key is let go", async () => {
    await show({ ...asha, workStart: "09:10", quietStart: "23:30" });
    await key(handle("Work starts"), "ArrowRight");
    expect(times()[0]).toBe("09:30");
    expect(sent).toEqual([]);
    await release(handle("Work starts"));
    await key(handle("Quiet starts"), "ArrowUp");
    expect(times()[2]).toBe("00:00");
    await key(handle("Quiet starts"), "ArrowDown");
    await key(handle("Quiet starts"), "ArrowDown");
    expect(times()[2]).toBe("23:00");
    await release(handle("Quiet starts"));
    await settled();
    expect(sent.map((p) => [p.workStart, p.quietStart])).toEqual([
      ["09:30", "23:30"],
      ["09:30", "23:00"],
    ]);
  });

  it("steps past the other end by keys, never onto it", async () => {
    await show({ ...asha, workStart: "18:30" });
    await key(handle("Work starts"), "ArrowRight");
    expect(times().slice(0, 2)).toEqual(["19:30", "19:00"]);
  });

  it("draws hours that run past midnight in two pieces, with the word in the longer one", () => {
    expect(pieces("10:00", "19:00")).toEqual([{ from: 10, to: 19, named: true }]);
    expect(pieces("22:00", "08:00")).toEqual([
      { from: 22, to: 24, named: false },
      { from: 0, to: 8, named: true },
    ]);
    expect(pieces("14:00", "02:00")[0]).toEqual({ from: 14, to: 24, named: true });
    // What ends at midnight ends with the day.
    expect(pieces("17:30", "00:00")).toEqual([{ from: 17.5, to: 24, named: true }]);
  });

  it("says how long they are", async () => {
    await show({ ...asha, workStart: "09:30" });
    expect(page.querySelector(".hours-band")?.textContent).toBe("Work, 9.5 hQuiet, 10 h");
  });
});

describe("the lists", () => {
  it("begin two hours before the one that is set, which is there though it is no half hour", async () => {
    await show({ ...asha, workStart: "09:10" });
    await press("button", "Work starts: 09:10");
    expect(rows().slice(0, 7)).toEqual([
      ...["07:00", "07:30", "08:00", "08:30", "09:00", "09:10", "09:30"],
    ]);
    // The other end would leave no hours.
    expect(rows()).not.toContain("19:00");
    await press("menuitemradio", "08:30");
    await settled();
    expect(sent).toEqual([{ ...asha, workStart: "08:30" }]);
  });

  it("can take the hours off", async () => {
    await show(asha);
    await press("button", "Quiet ends: 08:00");
    await press("menuitem", "No hours");
    await settled();
    expect(times()).toEqual(["10:00", "19:00", undefined, undefined]);
    expect(sent).toEqual([{ ...asha, quietStart: "", quietEnd: "" }]);
  });
});

describe("away until a day", () => {
  const away = () => page.querySelector("[aria-label='Your day'] .set-block-head button.pick");
  const foot = () => page.querySelector("[aria-label='Your day'] .set-foot")?.textContent;

  it("is picked by its day and taken back, and says who sees it", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-31T05:20:00Z"), toFake: ["Date"] });
    await show({ ...asha, awayUntil: "" });
    expect([away()?.textContent, foot()]).toEqual(["Away until…", undefined]);
    await press("button", "Away until…");
    expect(rows().slice(0, 4)).toEqual([
      ...["Tomorrow", "Saturday 2 January", "Sunday 3 January", "Monday 4 January"],
    ]);
    await press("menuitemradio", "Monday 4 January");
    await settled();
    expect(sent).toEqual([{ ...asha, awayUntil: "2027-01-04" }]);
    expect(away()?.textContent).toBe("Away until Monday");
    expect(foot()).toBe("Your teammates see that you are away until Monday. Your agents work on.");
    await press("button", "Away until Monday");
    await press("menuitem", "Not away");
    await settled();
    expect(sent.at(-1)).toEqual({ ...asha, awayUntil: "" });
    expect([away()?.textContent, foot()]).toEqual(["Away until…", undefined]);
  });

  it("is not there with a hub that keeps none, which is sent none", async () => {
    await show(asha);
    expect(away()).toBeNull();
    await act(async () => name().focus());
    await type(name(), "Asha R");
    await act(async () => name().blur());
    await settled();
    expect(sent).toEqual([{ ...asha, name: "Asha R" }]);
  });
});

describe("nothing set yet", () => {
  it("shows nothing set, and saves nothing by itself", async () => {
    await show(unset);
    expect(times()).toEqual(none);
    expect(page.querySelectorAll("[role=slider], .hours-piece")).toHaveLength(0);
    expect(named("combobox", "Time zone: Not set", page)?.textContent).toBe("Not set");
    await act(async () => name().focus());
    await act(async () => name().blur());
    await settled();
    expect(sent).toEqual([]);
  });

  it("starts the hours at a press, both ends at once, and saves them", async () => {
    await show(unset);
    await act(async () => page.querySelector<HTMLElement>("[data-hours=quiet]")?.click());
    await settled();
    expect(times()).toEqual([undefined, undefined, "22:00", "08:00"]);
    expect(sent).toEqual([{ ...unset, quietStart: "22:00", quietEnd: "08:00" }]);
  });

  it("goes back to it with Delete, and the keyboard is still somewhere", async () => {
    await show(asha);
    await key(handle("Work ends"), "Delete");
    expect(document.activeElement).toBe(page.querySelector("[data-hours=work]"));
    await settled();
    expect(sent).toEqual([{ ...asha, workStart: "", workEnd: "" }]);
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
    await key(handle("Work ends"), "ArrowLeft");
    await release(handle("Work ends"));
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
    await press("combobox", "Time zone: Kolkata", page);
    await settled();
    const row = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
      el.textContent?.startsWith("New York"),
    );
    await act(async () => row?.click());
    await settled();
    expect(sent).toEqual([{ ...asha, timeZone: "America/New_York" }]);
  });

  it("saves what they do, trimmed, and has no place for it with a hub that has none", async () => {
    await show({ ...asha, title: "Design" });
    const inputs = [...page.querySelectorAll<HTMLInputElement>("input")];
    const titleInput = inputs[1];
    expect(titleInput.value).toBe("Design");
    await act(async () => titleInput.focus());
    await type(titleInput, "  Product Design  ");
    await act(async () => titleInput.blur());
    await settled();
    expect(sent).toEqual([{ ...asha, title: "Product Design" }]);
    await act(async () => root.render(null));
    await show(asha);
    expect(page.querySelectorAll("input[type=text]")).toHaveLength(1);
  });
});

describe("time zones", () => {
  it("lists the person's own city, the ones most asked for, then the rest by name", () => {
    const names = zones("Europe/London").map(({ name }) => name);
    expect(names.slice(0, 11)).toEqual([
      ...["London", "Kolkata", "Dubai", "New York", "Singapore", "Berlin"],
      ...["Lisbon", "Nairobi", "Sydney", "Tokyo", "Abidjan"],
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
    // After the picked one and the nine cities asked for most.
    const names = list.slice(10).map((zone) => zone.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("offers this browser's zone first until one is picked", () => {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(zones("")[0]?.id).toBe(zones(here)[0]?.id);
  });
});
