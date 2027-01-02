// @vitest-environment happy-dom
// Reminders and routines beside the chat, against a fake hub: by the day they come, switched, set, changed
// and removed by hand, and every refusal in plain words.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import { dayOf, type Rule, ruleOf, type Timed, whenOf } from "./data/schedules.ts";
import type { ThisMac } from "./data/this-mac.ts";
import { PanelProvider } from "./panel.tsx";
import { drawingFor } from "./parts/about.ts";
import { Toasts } from "./parts/toast.tsx";
import { clear, draw, key, named, press, type } from "./test-kit.tsx";
import { showFirst, Times, TimesProvider } from "./times.tsx";
import { forgetUnsent } from "./unsent.ts";

/** Thursday, 31 December 2026, 10:50 in Kolkata. */
const NOW = "2026-12-31T05:20:00.000Z";
const there = (date: string, time: string) => new Date(`${date}T${time}+05:30`).toISOString();

const one = (id: string, more: Partial<Timed> = {}): Timed => ({
  ...{ id, kind: "reminder", text: id, agent: "a1", conversationId: null, on: true },
  ...{ days: "Today", time: "17:00", next: there("2026-12-31", "17:00"), at: "2026-12-31T17:00" },
  ...more,
});
const routine = (id: string, more: Partial<Timed> = {}): Timed =>
  one(id, {
    ...{ kind: "task", at: undefined, cron: "0 9 * * 1", days: "Every Monday", time: "09:00" },
    ...{ next: there("2027-01-04", "09:00"), ...more },
  });

type Call = { method: string; path: string; body?: Record<string, unknown>; seat: string | null };
let calls: Call[];
let schedules: Timed[];
let clock: boolean;
let zone: string;
let quiet: [string, string];
/** What the hub says to the next that changes something, by its code. */
let refuses: string | undefined;
let down: boolean;
const agents = [
  { id: "a1", kind: "main", name: "Atlas", state: "idle" },
  { id: "a2", kind: "specialist", name: "Mila", state: "idle" },
  { id: "a3", kind: "specialist", name: "Nilo", state: "paused" },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
  showFirst(one("any"));
  [calls, schedules, clock, zone] = [[], [], true, "Asia/Kolkata"];
  [quiet, refuses, down] = [["22:00", "08:00"], undefined, false];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.split("/hub/").at(-1) ?? "";
    const { method = "GET" } = init;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const seat = new Headers(init.headers).get("x-oryxa-seat");
    if (method !== "GET") calls.push({ method, path, body, seat });
    if (down) throw new TypeError("fetch failed");
    if (path === "agents") return Response.json({ agents });
    if (path === "profile") {
      if (body) zone = body.timeZone;
      const [quietStart, quietEnd] = quiet;
      return Response.json({ profile: { name: "Riya", timeZone: zone, quietStart, quietEnd } });
    }
    if (method !== "GET" && refuses)
      return Response.json({ ok: false, code: refuses }, { status: 409 });
    const id = path.split("/")[1];
    const its = schedules.find((schedule) => schedule.id === id);
    if (method === "GET") return Response.json({ clock, timeZone: zone, schedules });
    if (method === "DELETE") schedules = schedules.filter((schedule) => schedule !== its);
    if (method === "PATCH")
      schedules = schedules.map((schedule) =>
        schedule === its
          ? { ...schedule, ...body, ...(body.on === false && { next: null }) }
          : schedule,
      );
    if (method === "POST") schedules = [...schedules, one("made", body)];
    return Response.json({ ok: true, schedule: schedules.find((s) => s.id === (id ?? "made")) });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  forgetUnsent();
  delete window.thisMac;
});

const open = () =>
  draw(
    <SessionProvider value={{ person: { id: "p1" } } as unknown as Session}>
      <AgentsProvider>
        <PanelProvider>
          <TimesProvider>
            <Times />
          </TimesProvider>
        </PanelProvider>
      </AgentsProvider>
      <Toasts />
    </SessionProvider>,
  );
/** What stands under each day, as the person reads it. */
const days = () =>
  Object.fromEntries(
    [...document.querySelectorAll(".times section")].map((day) => [
      day.getAttribute("aria-label"),
      [...day.querySelectorAll(".slip-open")].map((row) =>
        [row.querySelector(".slip-at"), ...row.querySelectorAll(".cut")]
          .map((el) => el?.textContent)
          .join(" | "),
      ),
    ]),
  );
const field = (name: string) =>
  document.querySelector(`.times input[aria-label="${name}"]`) as HTMLInputElement;
const note = () => document.querySelector(".slip-note")?.textContent;
const button = (name: string) => named("button", name) as HTMLButtonElement;
const isWaiting = (name: string) => button(name).getAttribute("aria-disabled") === "true";
const pick = async (menu: string, name: string) => {
  const at = [...document.querySelectorAll<HTMLElement>(".times .pick")].find((el) =>
    el.getAttribute("aria-label")?.startsWith(`${menu}:`),
  );
  await act(async () => at?.click());
  await press("menuitemradio", name);
};
const options = async (menu: string) => {
  const at = [...document.querySelectorAll<HTMLElement>(".times .pick")].find((el) =>
    el.getAttribute("aria-label")?.startsWith(`${menu}:`),
  );
  await act(async () => at?.click());
  const all = [...document.querySelectorAll("[role=menuitemradio]")].map((el) => el.textContent);
  await key(document.activeElement ?? document.body, "Escape");
  return all;
};

describe("by the day they come", () => {
  it("each stands under its day with its time, the soonest first, and says what the day does not", async () => {
    schedules = [
      one("Call Dev", { time: "18:00", next: there("2026-12-31", "18:00") }),
      one("Call Priya"),
      one("Send the list", { days: "Tomorrow", time: "09:00", next: there("2027-01-01", "09:00") }),
      one("Renew it", { days: "Friday 8 January", next: there("2027-01-08", "17:00") }),
      one("Drink water", {
        ...{ at: undefined, cron: "0 * * * *", days: "Every hour", time: "11:00" },
        next: there("2026-12-31", "11:00"),
      }),
      one("Stretch", {
        at: undefined,
        cron: "0 9 * * *",
        days: "Every day",
        on: false,
        next: null,
      }),
      routine("Not a reminder"),
    ];
    await open();
    expect(days()).toEqual({
      Today: ["Hourly | Drink water | Every hour", "17:00 | Call Priya", "18:00 | Call Dev"],
      Tomorrow: ["09:00 | Send the list"],
      Later: ["17:00 | Renew it | Friday 8 January"],
      "Switched off": ["17:00 | Stretch | Every day"],
    });
    // One that comes once is removed and not switched off.
    expect(document.querySelectorAll(".times [role=switch]")).toHaveLength(2);
  });

  it("a reminder that is due waits for no Mac: the hub says it", async () => {
    schedules = [one("Call Priya", { time: "09:00", next: there("2026-12-31", "09:00") })];
    await open();
    expect(days()).toEqual({ Today: ["09:00 | Call Priya | Due now"] });
  });

  it("routines have a tab of their own, the brief among them, and who is off says so", async () => {
    schedules = [
      one("A reminder"),
      routine("Mail from clients", { kind: "brief", days: "Weekdays", cron: "0 8 * * 1-5" }),
      routine("HDFC mails", { kind: "brief" }),
      routine("Unpaid", { agent: "a3" }),
      // Its agent was removed, so it is the main one's.
      routine("Hotels", { agent: "gone" }),
      routine("Now", { next: there("2026-12-31", "09:00") }),
      // The quiet hours were changed since they were set.
      routine("Early mail", { time: "07:00", next: null, skipped: "quiet" }),
      routine("Early", { kind: "brief", time: "07:30", next: null, skipped: "quiet" }),
    ];
    await open();
    await press("tab", "Routines");
    expect(days()).toEqual({
      Today: ["09:00 | Now | Due, and waits for your Mac"],
      Later: [
        "09:00 | Morning brief | Weekdays, starts with mail from clients",
        "09:00 | Morning brief | Every Monday, starts with HDFC mails",
        "09:00 | Unpaid | Every Monday, but Nilo is off",
        "09:00 | Hotels | Every Monday",
        "07:00 | Early mail | Every Monday, but in your quiet hours",
        "07:30 | Morning brief | Every Monday, but in your quiet hours",
      ],
    });
    for (const name of [
      "Unpaid, Nilo, Every Monday at 09:00, but Nilo is off. Change it",
      "Early mail, Atlas, Every Monday at 07:00, but in your quiet hours. Change it",
    ])
      expect(button(name)?.dataset.idle, name).toBe("why");
    expect(button("Hotels, Atlas, Every Monday at 09:00. Change it").dataset.idle).toBe("");
    // Kept while the app is open.
    clear();
    await open();
    expect(named("tab", "Routines")?.getAttribute("aria-selected")).toBe("true");
  });

  it("says how to get the first of each", async () => {
    await open();
    expect(document.querySelector(".times-none")?.textContent).toBe(
      "No reminders. Add one here, or tell Atlas: remind me at five to call Priya.",
    );
    await press("tab", "Routines");
    expect(document.querySelector(".times-none")?.textContent).toBe(
      "No routines. Add one here, or tell an agent: every Monday at nine, look at my calendar.",
    );
  });

  it("the day is that where the person is, over midnight and the date line", () => {
    const at = (next: string) => one("x", { next: new Date(next).toISOString() });
    expect(dayOf(at("2026-12-31T18:29:00Z"), "2026-12-31", "Asia/Kolkata")).toBe("Today");
    expect(dayOf(at("2026-12-31T18:31:00Z"), "2026-12-31", "Asia/Kolkata")).toBe("Tomorrow");
    expect(dayOf(at("2026-12-31T18:31:00Z"), "2026-12-31", "America/New_York")).toBe("Today");
    expect(dayOf(at("2026-12-31T18:31:00Z"), "2026-12-31", "No/Where")).not.toBe("Later");
  });

  it("a hub that is away says so, and is asked again", async () => {
    down = true;
    schedules = [one("Call Priya")];
    await open();
    expect(document.querySelector(".times")?.textContent).toContain("Cannot reach the hub.");
    down = false;
    await press("button", "Try again");
    expect(days()).toEqual({ Today: ["17:00 | Call Priya"] });
  });
});

describe("the switch", () => {
  const daily = () => one("Stretch", { at: undefined, cron: "0 9 * * *", days: "Every day" });

  it("turns one off and on, and the keyboard stays on it as it moves to another day", async () => {
    schedules = [daily()];
    await open();
    const off = named("switch", "Stretch is on") as HTMLElement;
    off.focus();
    await press("switch", "Stretch is on");
    expect(calls).toMatchObject([
      { method: "PATCH", path: "schedules/Stretch", body: { on: false } },
    ]);
    expect(Object.keys(days())).toEqual(["Switched off"]);
    const now = named("switch", "Stretch is on");
    expect(now?.getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).toBe(now);
  });

  it("goes back when it was refused, and says why under it", async () => {
    schedules = [{ ...daily(), on: false, next: null }];
    await open();
    refuses = "too_many";
    await press("switch", "Stretch is on");
    expect(named("switch", "Stretch is on")?.getAttribute("aria-checked")).toBe("false");
    expect(document.querySelector(".slip [role=alert]")?.textContent).toBe(
      "Too many are on already. Switch one off first.",
    );
  });
});

describe("setting one", () => {
  it("a reminder: what, once or again, and at what time", async () => {
    await open();
    await press("button", "Add a reminder");
    expect(document.activeElement).toBe(field("What"));
    expect([field("What").placeholder, field("At").value]).toEqual(["Remind me to…", "09:00"]);
    expect(note()).toBe("It only says these words to you.");
    // Nothing to say yet.
    expect(isWaiting("Add")).toBe(true);
    await type(field("What"), " Call Priya ");
    await press("button", "Add");
    expect(calls).toEqual([
      {
        ...{ method: "POST", path: "schedules", seat: null },
        body: { kind: "reminder", text: "Call Priya", at: "2027-01-01T09:00" },
      },
    ]);
    // Closed, and back on the button that opened it.
    expect(field("What")).toBeNull();
    await act(async () => void (await new Promise(requestAnimationFrame)));
    expect(document.activeElement).toBe(button("Add a reminder"));
  });

  it("offers two weeks of days, and says no to a time that has passed or is none", async () => {
    await open();
    await press("button", "Add a reminder");
    await type(field("What"), "Call");
    expect((await options("Which day")).slice(0, 3)).toEqual([
      "Today",
      "Tomorrow",
      "Saturday 2 January",
    ]);
    await pick("Which day", "Today");
    expect([note(), isWaiting("Add")]).toEqual(["09:00 has passed today.", true]);
    await type(field("At"), "10:5");
    expect(note()).toBe("Write the time like 09:30.");
    await type(field("At"), "25:00");
    expect(note()).toBe("Write the time like 09:30.");
    await type(field("At"), "9:30");
    expect(note()).toBe("09:30 has passed today.");
    await type(field("At"), "23:15");
    expect(note()).toBe("It comes without a notification, as it is in your quiet hours.");
    await key(field("At"), "Escape");
    expect(field("What")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("what was written is there again after Escape and a closed tool, until it is cancelled or sent", async () => {
    const write = async () => {
      await press("button", "Add a routine");
      return [field("What").value, field("At").value];
    };
    const page = await open();
    await press("tab", "Routines");
    await write();
    await type(field("What"), "Look at the invoices");
    await type(field("At"), "16:00");
    await key(field("What"), "Escape");
    expect(field("What")).toBeNull();
    // A reminder is something else.
    await press("tab", "Reminders");
    await press("button", "Add a reminder");
    expect(field("What").value).toBe("");
    await press("tab", "Routines");
    expect(await write()).toEqual(["Look at the invoices", "16:00"]);
    // The tool is closed with it, and opened anew: it stands there as it was left.
    page.remove();
    await open();
    expect([field("What").value, field("At").value]).toEqual(["Look at the invoices", "16:00"]);
    await press("button", "Cancel");
    expect(await write()).toEqual(["", "09:00"]);
    await type(field("What"), "Look");
    await press("button", "Add");
    expect(calls).toHaveLength(1);
    expect(await write()).toEqual(["", "09:00"]);
  });

  it("a routine is for an agent that is on, by default the one that is open", async () => {
    await open();
    await press("tab", "Routines");
    await press("button", "Add a routine");
    expect(field("What").placeholder).toBe("What should Atlas do?");
    expect(await options("Who does it")).toEqual(["Atlas", "Mila"]);
    // Its turns are on the person's own plan: not every hour.
    expect(await options("How often")).toEqual([
      ...["Once", "Every day", "Weekdays", "Every week", "Some days", "Every month"],
    ]);
    await pick("Who does it", "Mila");
    await pick("Which day", "Friday");
    await type(field("What"), "Tell me which invoices are due");
    await type(field("At"), "16:00");
    expect(note()).toBe(
      "Mila does it on your own Claude, while this app is open. It does nothing that needs your yes, and tells you instead.",
    );
    await press("button", "Add");
    expect(calls[0]).toEqual({
      ...{ method: "POST", path: "schedules", seat: null },
      body: {
        ...{ kind: "task", text: "Tell me which invoices are due", agent: "a2" },
        cron: "0 16 * * 5",
      },
    });
  });

  it("goes on their Codex where they picked that, and says so to them and to the hub", async () => {
    window.thisMac = {} as ThisMac;
    localStorage.setItem("oryxa.seat", JSON.stringify({ person: "p1", seat: "codex" }));
    await open();
    await press("tab", "Routines");
    await press("button", "Add a routine");
    expect(note()).toContain("Atlas does it on your own Codex");
    await type(field("What"), "Look");
    await press("button", "Add");
    expect(calls[0]?.seat).toBe("codex");
  });

  it("no routine runs in the quiet hours", async () => {
    await open();
    await press("tab", "Routines");
    await press("button", "Add a routine");
    await type(field("At"), "07:59");
    expect(note()).toBe("07:59 is in your quiet hours, 22:00 to 08:00. No routine runs then.");
    await type(field("At"), "08:00");
    expect(note()).toContain("Atlas does it");
  });

  it("some days of the week are pressed in, and one is the least", async () => {
    await open();
    await press("button", "Add a reminder");
    await type(field("What"), "Stretch");
    await pick("How often", "Some days");
    for (const day of ["Monday", "Friday", "Sunday"]) await press("button", day);
    await press("button", "Friday");
    await press("button", "Sunday");
    expect([note(), isWaiting("Add")]).toEqual(["Pick a day of the week.", true]);
    for (const day of ["Friday", "Tuesday"]) await press("button", day);
    await press("button", "Add");
    expect(calls[0]?.body?.cron).toBe("0 9 * * 2,5");
  });

  it("no more than twenty, ten of them routines", async () => {
    schedules = Array.from({ length: 10 }, (_, i) => routine(`r${i}`));
    schedules.push(routine("brief", { kind: "brief" }));
    await open();
    await press("tab", "Routines");
    await press("button", "Add a routine");
    expect(note()).toBe("Ten routines are on already. Switch one off first.");
    await press("tab", "Reminders");
    await press("button", "Add a reminder");
    expect(note()).toBe("It only says these words to you.");
  });

  it("each refusal is said in plain words, and what was written stays", async () => {
    await open();
    await press("button", "Add a reminder");
    await type(field("What"), "Call");
    for (const [code, says] of [
      ["in_the_past", "That time has passed."],
      ["in_quiet_hours", "That is in your quiet hours. No routine runs then."],
      ["too_often", "That is too often. A reminder comes at most once an hour."],
      ["invalid_schedule", "That can’t be set. Look at the words and the time again."],
      ["no_time_zone", "Choose your time zone in Settings first."],
      ["clock_off", "The clock of your hub is switched off, so nothing can be changed."],
      ["schedule_unavailable", "That did not work. Try again."],
      ["toString", "Could not save. Try again."],
    ] as const) {
      refuses = code;
      await press("button", "Add");
      expect(note(), code).toBe(says);
    }
    down = true;
    await press("button", "Add");
    expect([note(), field("What").value]).toEqual(["Could not save. Try again.", "Call"]);
    // Gone as something is changed.
    await type(field("What"), "Call home");
    expect(note()).toBe("It only says these words to you.");
  });
});

describe("changing one", () => {
  const change = async (one: Timed) => {
    schedules = [one];
    showFirst(one);
    await open();
    await act(async () => document.querySelector<HTMLElement>(".slip-open")?.click());
  };

  it("has all of it there, and saves it", async () => {
    await change(
      routine("Unpaid", { agent: "a2", cron: "30 9 1 * *", days: "The 1st of each month" }),
    );
    expect([field("What").value, field("At").value]).toEqual(["Unpaid", "09:30"]);
    // The hub does not say whose plan one runs on that is there already.
    expect(note()).toContain("Mila does it on your own plan");
    await pick("Which day", "The 22nd");
    await pick("Who does it", "Atlas");
    await press("button", "Save");
    expect(calls).toMatchObject([
      { method: "PATCH", body: { text: "Unpaid", agent: "a1", cron: "30 9 22 * *" } },
    ]);
  });

  it("other words alone leave it at its minute, which the page shows in round hours", async () => {
    await change(one("Drink", { at: undefined, cron: "30 * * * *", days: "Every hour" }));
    await type(field("What"), "Drink water");
    await press("button", "Save");
    expect(calls[0]?.body).toEqual({ text: "Drink water" });
  });

  it("keeps what was written of it, unless it was changed meanwhile", async () => {
    await change(one("Call Dev"));
    await type(field("What"), "Call Dev about the list");
    // Their agent changes it while they write.
    schedules = [{ ...schedules[0], text: "Call" }];
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(field("What").value).toBe("Call Dev about the list");
    schedules = [one("Call Dev")];
    await act(async () => void dispatchEvent(new Event("focus")));
    await key(field("What"), "Escape");
    const again = () => act(async () => document.querySelector<HTMLElement>(".slip-open")?.click());
    await again();
    expect(field("What").value).toBe("Call Dev about the list");
    await key(field("What"), "Escape");
    schedules = [{ ...schedules[0], text: "Call Dev at home" }];
    await act(async () => void dispatchEvent(new Event("focus")));
    await again();
    expect(field("What").value).toBe("Call Dev at home");
  });

  it("the brief: when it comes and what it looks at first, which may be nothing", async () => {
    await change(routine("Mail", { kind: "brief", cron: "0 8 * * 1-5", days: "Weekdays" }));
    expect(field("What it looks at first").value).toBe("Mail");
    expect(await options("How often")).toEqual([
      ...["Every day", "Weekdays", "Every week", "Some days"],
    ]);
    await type(field("What it looks at first"), "");
    await pick("How often", "Every day");
    await press("button", "Save");
    expect(calls[0]?.body).toEqual({ text: "", cron: "0 8 * * *" });
  });

  it("a time that only their agent can set stays as it is", async () => {
    await change(
      routine("Look", { cron: "0 9,17 * * *", days: "Every day, 2 times a day", time: "17:00" }),
    );
    expect((await options("How often"))[0]).toBe("Every day, 2 times a day");
    expect(field("At")).toBeNull();
    await type(field("What"), "Look again");
    await press("button", "Save");
    expect(calls[0]?.body).toEqual({ text: "Look again", agent: "a1" });
  });

  it("one that is due already can have other words, and no other time that has passed", async () => {
    await change(
      routine("Look", {
        cron: undefined,
        at: "2026-12-30T09:00",
        next: there("2026-12-30", "09:00"),
      }),
    );
    expect(isWaiting("Save")).toBe(false);
    await type(field("At"), "09:30");
    expect([note(), isWaiting("Save")]).toEqual(["That day has passed.", true]);
  });
});

describe("removing one", () => {
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const remove = async () => {
    schedules = [one("Call Priya"), one("Call Dev")];
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: new Date(NOW) });
    await open();
    await press("button", "Call Priya, Today at 17:00. Change it");
    await press("button", "Remove");
    await pass(0);
    expect(days()).toEqual({ Today: ["17:00 | Call Dev"] });
    expect(document.querySelector(".toast")?.textContent).toContain("Removed: Call Priya");
  };

  it("the hub hears of it only once Undo has gone", async () => {
    await remove();
    await pass(7000);
    expect(calls).toEqual([]);
    await pass(2000);
    expect(calls).toMatchObject([{ method: "DELETE", path: "schedules/Call%20Priya" }]);
    await pass(5000);
    expect(calls).toHaveLength(1);
  });

  it("Undo brings it back, and the hub never hears of it", async () => {
    await remove();
    await press("button", "Undo");
    expect(days()).toEqual({ Today: ["17:00 | Call Priya", "17:00 | Call Dev"] });
    await pass(20_000);
    expect(calls).toEqual([]);
  });

  it("the hub hears of it at once as the window goes out of sight, and Undo goes", async () => {
    await remove();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(calls).toHaveLength(1);
    await pass(1000);
    expect(named("button", "Undo")).toBeUndefined();
  });

  it("is there again when the hub would not, and says so", async () => {
    await remove();
    refuses = "schedule_unavailable";
    await pass(9000);
    expect(Object.values(days()).flat()).toHaveLength(2);
    expect(document.body.textContent).toContain("Could not remove: Call Priya. Try again.");
  });

  it("makes room for a new one that the hub has none for", async () => {
    await remove();
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      if (init.method === "POST") refuses = schedules.length > 1 ? "too_many" : undefined;
      return fetch(url, init);
    });
    await press("button", "Add a reminder");
    await type(field("What"), "Call home");
    // The refusal is for the one that asks, and not for the one that leaves.
    await act(async () => button("Add").click());
    expect(calls.map(({ method }) => method)).toEqual(["POST", "DELETE", "POST"]);
  });
});

describe("where nothing can come", () => {
  it("a hub whose clock is off says so, and shows what is there without a way to change it", async () => {
    clock = false;
    schedules = [one("Stretch", { at: undefined, cron: "0 9 * * *" })];
    await open();
    expect(document.querySelector(".times")?.textContent).toContain("Nothing comes yet.");
    expect(button("Add a reminder").disabled).toBe(true);
    expect((document.querySelector(".slip-open") as HTMLButtonElement).disabled).toBe(true);
    expect(named("switch", "Stretch is on")?.hasAttribute("data-disabled")).toBe(true);
  });

  it("no time zone yet: this Mac's is a press away", async () => {
    zone = "";
    // Chromium still says the older name of some.
    const here = "Asia/Calcutta";
    const own = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...own.call(this), timeZone: here };
    });
    onTestFinished(() => void vi.restoreAllMocks());
    await open();
    expect(button("Add a reminder").disabled).toBe(true);
    await press("button", "Use Kolkata");
    expect(calls).toMatchObject([{ method: "PUT", path: "profile", body: { timeZone: here } }]);
    expect(button("Add a reminder").disabled).toBe(false);
    onTestFinished(() => localStorage.clear());
  });
});

describe("when one comes, for the page and for the hub", () => {
  it("is the same there and back", () => {
    const rules: [Partial<Timed>, Partial<Rule>][] = [
      [{ at: "2027-01-04T16:00" }, { every: "once", date: "2027-01-04", time: "16:00" }],
      [{ cron: "0 * * * *" }, { every: "hour" }],
      [{ cron: "5 9 * * *" }, { every: "day", time: "09:05" }],
      [{ cron: "0 9 * * 1-5" }, { every: "work" }],
      [{ cron: "0 9 * * 0" }, { every: "week", days: [0] }],
      [{ cron: "0 9 * * 1,3,5" }, { every: "some", days: [1, 3, 5] }],
      [{ cron: "0 9 31 * *" }, { every: "month", day: 31 }],
    ];
    for (const [when, rule] of rules) {
      const its = ruleOf(one("x", { at: undefined, ...when }), "2026-12-31");
      expect(its, JSON.stringify(when)).toMatchObject(rule);
      expect(whenOf(its)).toEqual(when);
    }
  });

  it("what the page does not offer is their agent's own", () => {
    for (const cron of [
      ...[
        "0 9,17 * * *",
        "0 */2 * * *",
        "0 9 1,15 * *",
        "0 9 * 1-3 *",
        "0 9 1 * 1",
        "0 9 * * 1-5/2",
      ],
    ]) {
      const rule = ruleOf(one("x", { at: undefined, cron }), "2026-12-31");
      expect([rule.every, whenOf(rule)], cron).toEqual(["own", undefined]);
    }
  });

  it("its drawing is by its words", () => {
    expect(drawingFor("Call Priya about the lease", "bell")).toBe("phone");
    expect(drawingFor("Look for invoices that nobody paid", "spark")).toBe("bill");
    expect(drawingFor("Recall", "bell")).toBe("bell");
  });
});
