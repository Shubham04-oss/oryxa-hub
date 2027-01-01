// @vitest-environment happy-dom
// The agent's page beside its chat, against a fake hub: its stamp and its name, its state, what it may do,
// what comes up, its job, and removing it. What the person types is never lost, whatever the hub answers.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stateOf } from "./agent-panel.tsx";
import { AgentsProvider, type AgentView } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import type { Timed } from "./data/schedules.ts";
import { FrameView } from "./frame.tsx";
import { PanelProvider, SeatPlace } from "./panel.tsx";
import { draw, key, named, noop, press, ready, type } from "./test-kit.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.documentElement.classList.remove("mac-app");
});

type Change = Record<string, unknown>;

/** Opens the agent's own page, by their stamp on the strip of tools, or closes it. */
const turn = () =>
  act(async () => document.querySelector<HTMLElement>('.rail [data-tool="agent"]')?.click());

/** What else the hub has, by its route; it knows no other. */
let hub: Record<string, () => unknown> = {};
afterEach(() => {
  hub = {};
});

/** That page over a hub that saves unless `save` says otherwise; `sent` is every change it was sent. */
async function open(
  agent: Change = {},
  save: (change: Change) => Promise<void> | void = noop,
  read: () => Promise<void> | void = noop,
  others: Change[] = [],
) {
  const sent: Change[] = [];
  const stored = {
    id: "a1",
    kind: "main",
    name: "Main",
    job: "Research",
    instructions: "",
    permission: "ask",
    state: "idle",
    ...agent,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    // What else is asked for on the way is not what these are about.
    const [route = ""] = url.split("/hub/").at(-1)?.split("?") ?? [];
    if (hub[route]) return Response.json(hub[route]());
    if (!url.includes("/hub/agents")) return Response.json({ code: "not_found" }, { status: 404 });
    if (init.method === "DELETE") {
      sent.push({ removed: url.split("/").at(-1) });
      await save({});
      return Response.json({ ok: true });
    }
    if (init.method === "PATCH") {
      const change = JSON.parse(String(init.body));
      sent.push(change);
      await save(change);
      // The hub trims a name, and nothing else.
      Object.assign(stored, change, change.name && { name: change.name.trim() });
    } else await read();
    return Response.json({ agents: [stored, ...others], agent: stored });
  });
  const person = { id: "u1", email: "a@b.c", organizationName: "", role: "member", standIn: false };
  const page = await draw(
    <SessionProvider value={{ status: "signed-in", person } as unknown as Session}>
      <AgentsProvider>
        <PanelProvider>
          <FrameView
            person={person}
            frame={ready({ displayName: "Ada", inboxCount: 0 })}
            reachable
            chats={[]}
            onRetry={noop}
          >
            <SeatPlace>
              <button type="button">Who answers</button>
            </SeatPlace>
          </FrameView>
        </PanelProvider>
      </AgentsProvider>
    </SessionProvider>,
    "/chat/c1?agent=a1",
  );
  await turn();
  return { page, sent, stored };
}

const fails = () => {
  throw new Error("the hub is away");
};
const says = () => document.querySelector("aside")?.textContent ?? "";
const field = (name: string) =>
  document.querySelector(`aside :is(input, textarea)[aria-label="${name}"]`) as HTMLInputElement;
const state = () => document.querySelector(".agent-state")?.textContent;
const leave = (el: HTMLElement) => act(async () => el.blur());
// React's own waiting stays real.
const holdTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("its stamp", () => {
  const back = () => [...document.querySelectorAll(".agent-back li")].map((el) => el.textContent);
  const rings = () =>
    [...document.querySelectorAll(".turn-stamp .stamp-ring")].map(
      (el) => el.getAttribute("data-worked") === "true",
    );
  const mate = (id: string, name: string) => ({ id, name, kind: "specialist", state: "idle" });

  it("turns over to its number, the days it worked and whom it leads", async () => {
    const week = [true, false, true, true, true, true, true];
    hub.usage = () => ({ cloudReplies: 0, agents: { a1: week, a2: week.map(() => false) } });
    await open({ made: "2026-11-11T20:00:00Z" }, noop, noop, [
      mate("a2", "Mila"),
      mate("a3", "Juno"),
      mate("a4", "Nilo"),
    ]);
    expect(back()).toEqual([]);
    await press("button", "Turn the stamp over");
    expect(document.querySelector(".stamp-number")?.textContent).toBe("No. 1");
    expect(rings()).toEqual(week);
    const [made, ...rest] = back();
    expect(made).toMatch(/^Made on 1[12] November 2026$/);
    expect(rest).toEqual(["Worked on 6 of the last 7 days", "Leads Mila, Juno and Nilo"]);
    await press("button", "Turn the stamp to its front");
    expect(back()).toEqual([]);
  });

  it("leaves the days out, and when it was made, where the hub does not say", async () => {
    await open();
    await press("button", "Turn the stamp over");
    expect([rings(), back()]).toEqual([[], []]);
  });

  it("names a few of the many it leads", async () => {
    const many = Array.from({ length: 40 }, (_, i) => mate(`m${i}`, `Agent ${i}`));
    await open({}, noop, noop, many);
    await press("button", "Turn the stamp over");
    expect(back()).toEqual(["Leads Agent 0, Agent 1, Agent 2, Agent 3 and 36 more"]);
  });
});

it("who answers is drawn by the open chat, on this page alone", async () => {
  await open();
  expect(named("button", "Who answers")?.closest("aside")).not.toBeNull();
  await turn();
  expect(named("button", "Who answers")).toBeUndefined();
});

describe("its state, in words", () => {
  it("comes after what it is for", async () => {
    await open();
    expect(state()).toBe("Chief of staff, ready");
    document.body.replaceChildren();
    await open({ kind: "specialist", job: "Finds trains", name: "Scout" });
    expect(state()).toBe("Finds trains, ready");
    document.body.replaceChildren();
    await open({ kind: "specialist", job: "", name: "Scout" });
    expect(state()).toBe("Ready");
  });

  const agent = (state: AgentView["state"]) => ({ state }) as AgentView;

  it("a hub that does not answer comes first, then what waits for the person, then being off", () => {
    expect(stateOf(agent("idle"), true, undefined)).toBe("Idle");
    expect(stateOf(agent("idle"), true, "idle")).toBe("Idle");
    expect(stateOf(agent("idle"), true, "working")).toBe("Working");
    expect(stateOf(agent("working"), true, undefined)).toBe("Working");
    expect(stateOf(agent("idle"), true, "failed")).toBe("Did not work");
    expect(stateOf(agent("paused"), true, "working")).toBe("Off");
    expect(stateOf(agent("paused"), true, "failed")).toBe("Off");
    expect(stateOf(agent("unreachable"), true, "working")).toBe("Cannot be reached");
    expect(stateOf(agent("idle"), false, "working")).toBe("Cannot be reached");
    // Whatever else is true: only the person can go on with it, also for one that is off.
    for (const state of ["idle", "working", "paused", "unreachable"] as const)
      expect(stateOf(agent(state), true, "waiting")).toBe("Needs you");
    // But no answer goes anywhere now, and what was known may be over.
    expect(stateOf(agent("idle"), false, "waiting")).toBe("Cannot be reached");
  });
});

describe("its name", () => {
  const input = () => document.querySelector("aside form input") as HTMLInputElement;
  const enter = async () => {
    await act(async () => (input().form as HTMLFormElement).requestSubmit());
    await pass(0);
  };

  it("is changed with the pencil, and saved on Enter", async () => {
    holdTime();
    const { sent } = await open();
    expect(document.querySelector("aside h2")?.textContent).toBe("Atlas");
    await press("button", "Rename");
    expect(document.activeElement).toBe(input());
    // The name nobody chose is a hint, not something to delete first.
    expect(input().value).toBe("");
    await type(input(), " Pluto ");
    // Half a name is not saved for stopping to think.
    await pass(5000);
    expect(sent).toEqual([]);
    await enter();
    expect(sent).toEqual([{ name: "Pluto" }]);
    expect(document.querySelector("aside h2")?.textContent).toBe("Pluto");
    expect(document.activeElement).toBe(named("button", "Rename"));
  });

  it("cleared, is Atlas again", async () => {
    holdTime();
    const { sent } = await open({ name: "Pluto" });
    await press("button", "Rename");
    await type(input(), "");
    await enter();
    expect(sent).toEqual([{ name: "Main" }]);
    expect(document.querySelector("aside h2")?.textContent).toBe("Atlas");
  });

  it("is changed by a press on it too", async () => {
    await open({ name: "Pluto" });
    await act(async () => document.querySelector<HTMLElement>("aside h2")?.click());
    expect([document.activeElement, input().value]).toEqual([input(), "Pluto"]);
  });

  it("Escape leaves it as it was", async () => {
    const { sent } = await open({ name: "Pluto" });
    await press("button", "Rename");
    await type(input(), "Plu");
    await key(input(), "Escape");
    expect(document.querySelector("aside h2")?.textContent).toBe("Pluto");
    expect(sent).toEqual([]);
  });

  it("stays as typed when it did not save, and the pencil tries again", async () => {
    holdTime();
    let down = true;
    const { sent } = await open({}, () => (down ? fails() : undefined));
    await press("button", "Rename");
    await type(input(), "Pluto");
    await enter();
    expect(input().value).toBe("Pluto");
    expect(says()).toContain("Could not save. Try again.");
    down = false;
    await press("button", "Rename");
    await pass(0);
    expect(sent).toHaveLength(2);
    expect(document.querySelector("aside h2")?.textContent).toBe("Pluto");
  });
});

describe("what it may do", () => {
  const tile = () =>
    document.querySelector<HTMLButtonElement>('aside [aria-label^="Before it changes something"]');
  const allowed = () => tile()?.textContent;
  const isOn = () => named("switch", "Atlas is on")?.getAttribute("aria-checked");
  const ASKS = "Asks you firstWaits for your yes";
  const ANY = "Does anythingWithout asking you";
  const choose = async (name: string) => {
    await act(async () => tile()?.click());
    await press("radio", name);
  };

  it("asks before it lets it do anything, and Keep asking changes nothing", async () => {
    const { sent } = await open({ name: "Pluto" });
    expect(allowed()).toBe(ASKS);
    await choose("Do anything");
    expect(document.body.textContent).toContain("Let Pluto do anything?");
    // The safe answer has the keyboard.
    expect(document.activeElement).toBe(named("button", "Keep asking"));
    await press("button", "Keep asking");
    expect(sent).toEqual([]);
    expect(allowed()).toBe(ASKS);
    // Not still asking as it opens again.
    await choose("Do anything");
    await press("button", "Allow");
    expect(sent).toEqual([{ permission: "do_anything" }]);
    expect(allowed()).toBe(ANY);
  });

  it("takes the freedom back at once", async () => {
    const { sent } = await open({ permission: "do_anything" });
    expect(allowed()).toBe(ANY);
    await choose("Ask me first");
    expect(sent).toEqual([{ permission: "ask" }]);
    expect(allowed()).toBe(ASKS);
  });

  it("the one that is picked already only closes it", async () => {
    const { sent } = await open();
    await choose("Ask me first");
    expect([sent, tile()?.getAttribute("aria-expanded")]).toEqual([[], "false"]);
  });

  it("is turned off and on, and says so when that did not save", async () => {
    let down = false;
    const { sent } = await open({}, () => (down ? fails() : undefined));
    await press("switch", "Atlas is on");
    expect(state()).toBe("Chief of staff, off");
    down = true;
    await press("switch", "Atlas is on");
    expect(sent).toEqual([{ state: "paused" }, { state: "idle" }]);
    expect(isOn()).toBe("false");
    expect(says()).toContain("Could not save. Try again.");
  });

  it("does not say it is on when the hub, that last said it is off, can't be reached", async () => {
    let down = false;
    await open({ state: "paused" }, noop, () => (down ? fails() : undefined));
    down = true;
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(state()).toBe("Chief of staff, cannot be reached");
    expect(isOn()).toBe("false");
  });

  it("says what a yes to everything leaves out, in the Mac app alone", async () => {
    await open();
    await choose("Do anything");
    expect(document.body.textContent).not.toContain("On this Mac");
    await press("button", "Keep asking");
    document.documentElement.classList.add("mac-app");
    await turn();
    await turn();
    await choose("Do anything");
    expect(document.body.textContent).toContain(
      "On this Mac it still asks before it leaves its folder.",
    );
  });

  it("claims nothing until the hub has answered, and takes nothing it would write over", async () => {
    await open({}, noop, () => new Promise(() => {}));
    expect(allowed()).toBe("Before it changes something");
    expect(document.querySelector("aside [role=switch]")).toBeNull();
    for (const button of [named("button", "Edit"), named("button", "Rename"), tile()])
      expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("what comes up", () => {
  const one = (id: string, more: Partial<Timed> = {}): Timed => ({
    ...{ id, kind: "reminder", text: id, agent: "a1", conversationId: null, days: "Today" },
    ...{ time: "17:00", next: new Date(Date.now() + 3_600_000).toISOString(), on: true },
    ...{ at: "2026-12-31T17:00", ...more },
  });
  const later = new Date(Date.now() + 9_000_000).toISOString();
  const has = (...schedules: Timed[]) => {
    hub.schedules = () => ({ clock: true, timeZone: "Asia/Kolkata", schedules });
  };
  const next = () =>
    [...document.querySelectorAll('aside [aria-label$="Open reminders and routines"] .cut')].map(
      (el) => el.textContent,
    );
  const mila = { id: "a2", name: "Mila", kind: "specialist", state: "idle" };

  it("is the soonest of its own, with how many more, and leads to them", async () => {
    has(
      one("Call home", { next: later }),
      one("Look at the mail", {
        kind: "task",
        at: undefined,
        cron: "0 9 * * 1",
        days: "Every Monday",
      }),
      one("Not hers", { agent: "a2", kind: "task", next: new Date().toISOString() }),
      one("Switched off", { on: false, next: null }),
    );
    await open({}, noop, noop, [mila]);
    expect(next()).toEqual(["Look at the mail", "Every Monday at 17:00, and 1 more"]);
    await act(async () => document.querySelector<HTMLElement>(".agent-next")?.click());
    expect(document.querySelector(".tool h2")?.textContent).toBe("Reminders and routines");
    // To the tab that it is on.
    expect(named("tab", "Routines")?.getAttribute("aria-selected")).toBe("true");
  });

  it("is only its reminders while it is off, as it does nothing itself", async () => {
    has(one("Look at the mail", { kind: "task" }), one("Call home", { next: later }));
    await open({ state: "paused" });
    expect(next()).toEqual(["Call home", "Today at 17:00"]);
    document.body.replaceChildren();
    has(one("Look at the mail", { kind: "task" }));
    await open({ state: "paused", name: "Pluto" });
    expect(next()).toEqual(["Nothing while Pluto is off", "Reminders and routines"]);
  });

  it("says that nothing does, that nothing can, and nothing on an older hub", async () => {
    has();
    await open();
    expect(next()).toEqual(["Nothing yet", "Reminders and routines"]);
    document.body.replaceChildren();
    hub.schedules = () => ({ clock: false, timeZone: "", schedules: [one("Call home")] });
    await open();
    expect(next()).toEqual(["Nothing comes yet", "The clock of your hub is not switched on"]);
    document.body.replaceChildren();
    hub = {};
    await open();
    expect(says()).not.toContain("Coming up");
  });
});

describe("removing it", () => {
  const scout = { kind: "specialist", name: "Scout" };

  it("asks first", async () => {
    const { sent } = await open(scout);
    await press("button", "Remove Scout");
    const question = () => document.querySelector("[role=alertdialog]");
    expect(question()?.textContent).toContain("Remove Scout?");
    await press("button", "Keep it");
    expect(sent).toEqual([]);
    await press("button", "Remove Scout");
    await press("button", "Remove");
    expect(sent).toEqual([{ removed: "a1" }]);
  });

  it("is not there for the main one", async () => {
    await open();
    expect(says()).not.toContain("Remove");
  });

  it("says so when it did not go", async () => {
    await open(scout, fails);
    await press("button", "Remove Scout");
    await press("button", "Remove");
    expect(says()).toContain("Could not remove it. Try again.");
  });
});

describe("its job", () => {
  it("saves when the person stops: after a pause, or on leaving the box", async () => {
    holdTime();
    const { sent } = await open();
    expect(says()).toContain("Research.");
    await press("button", "Edit");
    expect(document.activeElement).toBe(field("Job"));
    expect(field("Job").value).toBe("Research");
    await type(field("Job"), "Plan");
    await pass(700);
    await type(field("Job"), "Planning");
    await pass(700);
    expect(sent).toEqual([]);
    await pass(100);
    expect(sent).toEqual([{ job: "Planning" }]);
    await act(async () => field("How it should work").focus());
    await type(field("How it should work"), "Keep it short.");
    await leave(field("How it should work"));
    await pass(0);
    expect(sent).toEqual([{ job: "Planning" }, { instructions: "Keep it short." }]);
    // Saved already, so stopping is not a second save.
    await pass(5000);
    expect(sent).toHaveLength(2);
    expect(says()).toContain("A change holds from your next message.");
  });

  it("keeps what was typed when it did not save, while it was closed too, and saves it then", async () => {
    holdTime();
    let down = true;
    const { sent } = await open({}, () => (down ? fails() : undefined));
    const inView = vi.spyOn(Element.prototype, "scrollIntoView");
    await press("button", "Edit");
    await type(field("Job"), "Planning");
    await leave(field("Job"));
    await pass(800);
    expect(says()).toContain("Could not save.");
    // It stands under the instructions, which a short window has no room for.
    expect(inView.mock.contexts).toEqual([document.querySelector(".agent-write [role=alert]")]);
    await turn();
    await turn();
    expect(field("Job").value).toBe("Planning");
    down = false;
    const before = sent.length;
    await press("button", "Try again", document.querySelector(".agent-write") as HTMLElement);
    await pass(0);
    expect(sent.slice(before)).toEqual([{ job: "Planning" }]);
    expect(says()).not.toContain("Could not save.");
    // It was there only for what had not saved.
    expect([field("Job"), says().includes("Planning.")]).toEqual([null, true]);
  });

  it("keeps what is typed while a save is on its way, and saves that next", async () => {
    holdTime();
    const waiting: (() => void)[] = [];
    const { sent, stored } = await open({}, () => new Promise<void>((done) => waiting.push(done)));
    await press("button", "Edit");
    await type(field("Job"), "Plan");
    await pass(800);
    await type(field("Job"), "Plan the week");
    // The first save lands under the person's hands.
    waiting.shift()?.();
    await pass(10);
    expect(stored.job).toBe("Plan");
    expect(field("Job").value).toBe("Plan the week");
    await pass(800);
    waiting.shift()?.();
    await pass(10);
    expect(sent).toEqual([{ job: "Plan" }, { job: "Plan the week" }]);
    await leave(field("Job"));
    expect(field("Job").value).toBe("Plan the week");
    expect(sent).toHaveLength(2);
  });

  it("closed before the pause is over, it does not lose the last words", async () => {
    holdTime();
    const { sent } = await open();
    await press("button", "Edit");
    await type(field("Job"), "Planning");
    await turn();
    await pass(800);
    expect(sent).toEqual([{ job: "Planning" }]);
  });

  it("closed with the person still in it, it saves what they typed and lets go of it", async () => {
    const { sent, stored } = await open();
    await press("button", "Edit");
    await type(field("Job"), "Planning");
    await turn();
    expect(sent).toEqual([{ job: "Planning" }]);
    stored.job = "Set in another window";
    await act(async () => void dispatchEvent(new Event("focus")));
    await turn();
    expect(says()).toContain("Set in another window.");
    await press("button", "Rename");
    await type(document.querySelector("aside form input") as HTMLInputElement, "Pluto");
    await turn();
    expect(sent).toEqual([{ job: "Planning" }, { name: "Pluto" }]);
  });

  it("another window's change shows, once nothing typed here is in its way", async () => {
    const { stored } = await open();
    stored.job = "Hosting";
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(says()).toContain("Hosting.");
  });

  it("Save closes it, and Cancel puts back what was there, saved over since or not", async () => {
    holdTime();
    const { sent, stored } = await open();
    await press("button", "Edit");
    await type(field("Job"), "Planning");
    await press("button", "Save");
    await pass(0);
    expect([field("Job"), stored.job]).toEqual([null, "Planning"]);
    expect(document.activeElement).toBe(named("button", "Edit"));
    await press("button", "Edit");
    await type(field("Job"), "Plan");
    await pass(800);
    expect(stored.job).toBe("Plan");
    await type(field("How it should work"), "Never mind.");
    await press("button", "Cancel");
    await pass(0);
    expect([field("Job"), stored.job, stored.instructions]).toEqual([null, "Planning", ""]);
    expect(sent.at(-1)).toEqual({ job: "Planning" });
  });

  it("says that there is none, and does not end a sentence twice", async () => {
    await open({ job: "", name: "Pluto" });
    expect(says()).toContain("Nothing yet. Say what Pluto looks after.");
    document.body.replaceChildren();
    await open({ job: "Plans the week!", instructions: "Short." });
    expect(document.querySelector(".agent-job")?.textContent).toBe("Plans the week! Short.");
  });
});
