// @vitest-environment happy-dom
// The agent beside its chat, against a fake hub: its name, its state, what it may do and its job. What
// the person types is never lost, whatever the hub answers.
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { stateOf } from "./agent-panel.tsx";
import { AgentsProvider, type AgentView } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import type { Seat, ThisMac } from "./data/this-mac.ts";
import { FrameView } from "./frame.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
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

/** That page over a hub that saves unless `save` says otherwise; `sent` is every change it was sent. */
async function open(
  agent: Change = {},
  save: (change: Change) => Promise<void> | void = noop,
  read: () => Promise<void> | void = noop,
  beside: ReactNode = <p>page</p>,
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
    if (!url.includes("/hub/agents")) return Response.json({ code: "not_found" }, { status: 404 });
    if (init.method === "PATCH") {
      const change = JSON.parse(String(init.body));
      sent.push(change);
      await save(change);
      // The hub trims a name, and nothing else.
      Object.assign(stored, change, change.name && { name: change.name.trim() });
    } else await read();
    return Response.json({ agents: [stored], agent: stored });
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
            {beside}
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
const field = (name: string) => {
  const label = [...document.querySelectorAll("aside label")].find((el) =>
    el.textContent?.startsWith(name),
  );
  return label?.querySelector("input, textarea") as HTMLInputElement;
};
const leave = (el: HTMLElement) => act(async () => el.blur());
// React's own waiting stays real.
const holdTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

let panel: Panel;
function Probe() {
  panel = usePanel();
  return null;
}

describe("whose plan answers", () => {
  const line = () => document.querySelector(".face-state")?.textContent;
  const tell = (seat?: Seat, answers = true) =>
    act(async () => panel.setDoing(undefined, false, seat && { seat, work: "cloud", answers }));

  it("stands beside its state in the Mac app, and is left out when no one can say", async () => {
    window.thisMac = { check: async () => ({ status: "ready" }) } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);
    await open({}, noop, noop, <Probe />);
    expect(line()).toBe("Idle");
    await tell("claude");
    expect(line()).toBe("Idle·Your plan");
    // Used up, signed out or not installed.
    await tell("claude", false);
    expect(line()).toBe("Idle");
    await tell("cloud");
    expect(line()).toBe("Idle·Our cloud");
    await tell();
    expect(line()).toBe("Idle");
  });

  it("is not said in a browser, which has no plan of theirs to tell it from", async () => {
    await open({}, noop, noop, <Probe />);
    await tell("cloud");
    expect(line()).toBe("Idle");
  });
});

describe("its state, in words", () => {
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
    expect(document.querySelector("aside h2")?.textContent).toBe("Your agent");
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

  it("cleared, is Your agent again", async () => {
    holdTime();
    const { sent } = await open({ name: "Pluto" });
    await press("button", "Rename");
    await type(input(), "");
    await enter();
    expect(sent).toEqual([{ name: "Main" }]);
    expect(document.querySelector("aside h2")?.textContent).toBe("Your agent");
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
  const allowed = () =>
    document.querySelector("[role=radio][aria-checked=true]")?.textContent?.split("It ")[0];
  const choose = async (n: number) =>
    act(async () => document.querySelectorAll<HTMLElement>("[role=radio]")[n]?.click());

  it("asks before it lets it do anything, and Keep asking changes nothing", async () => {
    const { sent } = await open();
    expect(allowed()).toBe("Ask me first");
    await choose(1);
    expect(document.body.textContent).toContain("Let it do anything?");
    await press("button", "Keep asking");
    expect(sent).toEqual([]);
    expect(allowed()).toBe("Ask me first");
    await choose(1);
    await press("button", "Allow");
    expect(sent).toEqual([{ permission: "do_anything" }]);
    expect(allowed()).toBe("Do anything");
  });

  it("takes the freedom back at once", async () => {
    const { sent } = await open({ permission: "do_anything" });
    await choose(0);
    expect(sent).toEqual([{ permission: "ask" }]);
    expect(allowed()).toBe("Ask me first");
  });

  it("is turned off and on, and says so when that did not save", async () => {
    let down = false;
    const { sent } = await open({}, () => (down ? fails() : undefined));
    expect(says()).toContain("Your agent is on");
    await press("switch", "Your agent");
    expect(says()).toContain("Your agent is off");
    expect(document.querySelector(".face-state")?.textContent).toBe("Off");
    down = true;
    await press("switch", "Your agent");
    expect(sent).toEqual([{ state: "paused" }, { state: "idle" }]);
    expect(says()).toContain("Your agent is off");
    expect(says()).toContain("Could not save. Try again.");
  });

  it("does not say it is on when the hub, that last said it is off, can't be reached", async () => {
    let down = false;
    await open({ state: "paused" }, noop, () => (down ? fails() : undefined));
    down = true;
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(document.querySelector(".face-state")?.textContent).toBe("Cannot be reached");
    expect(says()).toContain("Your agent is off");
  });

  it("says what a yes to everything leaves out, in the Mac app alone", async () => {
    await open();
    expect(says()).not.toContain("On this Mac");
    document.documentElement.classList.add("mac-app");
    await turn();
    await turn();
    expect(says()).toContain("On this Mac it still asks before leaving its folder.");
  });

  it("claims nothing until the hub has answered, and takes nothing it would write over", async () => {
    await open({}, noop, () => new Promise(() => {}));
    expect(allowed()).toBeUndefined();
    expect(named("switch", "Your agent")).toBeUndefined();
    expect(field("Job").disabled).toBe(true);
    expect(field("Instructions").disabled).toBe(true);
    expect((named("button", "Rename") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("its job", () => {
  it("saves when the person stops: after a pause, or on leaving the box", async () => {
    holdTime();
    const { sent } = await open();
    expect(field("Job").value).toBe("Research");
    await type(field("Job"), "Plan");
    await pass(700);
    await type(field("Job"), "Planning");
    await pass(700);
    expect(sent).toEqual([]);
    await pass(100);
    expect(sent).toEqual([{ job: "Planning" }]);
    await act(async () => field("Instructions").focus());
    await type(field("Instructions"), "Keep it short.");
    await leave(field("Instructions"));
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
    await type(field("Job"), "Planning");
    await leave(field("Job"));
    await pass(800);
    expect(says()).toContain("Could not save.");
    // It stands under the instructions, which a short window has no room for.
    expect(inView.mock.contexts).toEqual([document.querySelector("aside [role=alert]")]);
    await turn();
    await turn();
    expect(field("Job").value).toBe("Planning");
    down = false;
    const before = sent.length;
    await press("button", "Try again");
    await pass(0);
    expect(sent.slice(before)).toEqual([{ job: "Planning" }]);
    expect(says()).not.toContain("Could not save.");
    expect(field("Job").value).toBe("Planning");
  });

  it("keeps what is typed while a save is on its way, and saves that next", async () => {
    holdTime();
    const waiting: (() => void)[] = [];
    const { sent, stored } = await open({}, () => new Promise<void>((done) => waiting.push(done)));
    await act(async () => field("Job").focus());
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
    await type(field("Job"), "Planning");
    await turn();
    await pass(800);
    expect(sent).toEqual([{ job: "Planning" }]);
  });

  it("closed with the person still in it, it saves what they typed and lets go of it", async () => {
    const { sent, stored } = await open();
    await act(async () => field("Job").focus());
    await type(field("Job"), "Planning");
    await turn();
    expect(sent).toEqual([{ job: "Planning" }]);
    stored.job = "Set in another window";
    await act(async () => void dispatchEvent(new Event("focus")));
    await turn();
    expect(field("Job").value).toBe("Set in another window");
    await press("button", "Rename");
    await type(document.querySelector("aside form input") as HTMLInputElement, "Pluto");
    await turn();
    expect(sent).toEqual([{ job: "Planning" }, { name: "Pluto" }]);
  });

  it("another window's change shows, once nothing typed here is in its way", async () => {
    const { stored } = await open();
    stored.job = "Hosting";
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(field("Job").value).toBe("Hosting");
  });
});
