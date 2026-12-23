// @vitest-environment happy-dom
// The shared agent against a fake hub: what it is called, how a change is saved, and that this
// window learns what another one changed.
import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MainAgentProvider, useMainAgent } from "./main-agent.tsx";
import { inside } from "./test-kit.tsx";

afterEach(() => vi.unstubAllGlobals());

const row = {
  id: "a1",
  name: "Main",
  kind: "main",
  job: "Research",
  instructions: "",
  permission: "ask",
  runMode: "cloud",
  state: "idle",
};

type Answer = (method: string, body: unknown) => Response | Promise<Response>;

/** The hub knows an agent by its own id alone: the person's list, and that agent, answer as told. */
const answers = (answer: Answer) => async (url: string, init: RequestInit) =>
  ["GET /eve/v1/hub/agents", "PATCH /eve/v1/hub/agents/a1"].includes(`${init.method} ${url}`)
    ? answer(String(init.method), init.body ? JSON.parse(String(init.body)) : undefined)
    : refused(404, "agent_not_found");

/** The agent as a page sees it now. */
async function show(answer: Answer) {
  vi.stubGlobal("fetch", answers(answer));
  return inside(MainAgentProvider, useMainAgent);
}
/** Both answers at once: the list with a specialist before the main agent, and the agent saved. */
const hub = (agent: object) =>
  Response.json({
    agent,
    agents: [{ ...row, id: "s1", kind: "specialist", name: "Lawyer" }, agent],
    laptopPaired: false,
  });
const refused = (status: number, code: string) =>
  Response.json({ ok: false, code, error: "No." }, { status });

describe("the main agent", () => {
  it("is called Your agent until the person names it", async () => {
    let name = "Main";
    const agent = await show(() => hub({ ...row, name }));
    expect(agent()).toMatchObject({ name: "Your agent", job: "Research", ready: true });
    name = "Pluto";
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(agent().name).toBe("Pluto");
  });

  it("is unreachable, and not ready, when the hub does not answer; and comes back", async () => {
    let down = true;
    const agent = await show(() => (down ? refused(503, "auth_unavailable") : hub(row)));
    expect(agent()).toMatchObject({ state: "unreachable", ready: false });
    down = false;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(agent()).toMatchObject({ state: "idle", ready: true });
  });

  it("once known, is still off when one look at the hub fails, and is looked at again by itself", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    let down = false;
    const agent = await show(() =>
      down ? refused(503, "auth_unavailable") : hub({ ...row, state: "paused" }),
    );
    down = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(agent()).toMatchObject({ state: "unreachable", off: true });
    down = false;
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(agent()).toMatchObject({ state: "paused", off: true });
  });

  it("does not go on asking a hub that has refused the person", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const asked = vi.fn(() => refused(403, "person_removed"));
    await show(asked);
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(asked).toHaveBeenCalledOnce();
  });

  it("is idle under eve dev, where the hub keeps no agents", async () => {
    const agent = await show(() => refused(404, "not_configured"));
    expect(agent()).toMatchObject({ state: "idle", ready: false });
  });

  it("learns that another window turned it off", async () => {
    let state = "idle";
    const agent = await show(() => hub({ ...row, state }));
    state = "paused";
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(agent().state).toBe("paused");
  });

  it("saves a change with the hub before it shows", async () => {
    let stored: object = row;
    let finish = () => {};
    const agent = await show(async (method, body) => {
      if (method === "PATCH") {
        await new Promise<void>((done) => {
          finish = done;
        });
        stored = { ...stored, ...(body as object) };
      }
      return hub(stored);
    });
    let saved!: Promise<void>;
    await act(async () => {
      saved = agent().change({ state: "paused" });
    });
    expect(agent().state).toBe("idle");
    await act(async () => {
      finish();
      await saved;
    });
    expect(agent().state).toBe("paused");
  });

  it("can be changed before it was ever loaded, once the hub answers", async () => {
    let down = true;
    let stored: object = row;
    const agent = await show((_, body) => {
      stored = { ...stored, ...(body as object) };
      return down ? refused(503, "auth_unavailable") : hub(stored);
    });
    down = false;
    await act(async () => agent().change({ state: "paused" }));
    expect(agent()).toMatchObject({ state: "paused", ready: true });
  });

  it("a change that did not save rejects, and leaves the agent as it was", async () => {
    const agent = await show((method) =>
      method === "PATCH" ? refused(503, "auth_unavailable") : hub(row),
    );
    await act(async () => {
      await expect(agent().change({ state: "paused" })).rejects.toThrow();
    });
    expect(agent().state).toBe("idle");
  });

  it("two changes made at once are saved in turn, so neither undoes the other", async () => {
    let stored: object = row;
    let running = 0;
    const agent = await show(async (method, body) => {
      if (method === "PATCH") {
        running += 1;
        expect(running).toBe(1);
        const before = stored;
        await new Promise((done) => setTimeout(done, 5));
        stored = { ...before, ...(body as object) };
        running -= 1;
      }
      return hub(stored);
    });
    await act(async () => {
      await Promise.all([agent().change({ job: "Planning" }), agent().change({ name: "Pluto" })]);
    });
    expect(agent()).toMatchObject({ job: "Planning", name: "Pluto" });
  });

  it("a read a save overtook never puts the old agent back", async () => {
    let slow: (() => void) | undefined;
    let hold = false;
    const agent = await show(async (method, body) => {
      if (method === "PATCH") return hub({ ...row, ...(body as object) });
      if (!hold) return hub(row);
      hold = false;
      await new Promise<void>((done) => {
        slow = done;
      });
      return hub(row);
    });
    hold = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    // The hub answers the save, and every read after it, with the new state.
    vi.stubGlobal(
      "fetch",
      answers(() => hub({ ...row, state: "paused" })),
    );
    await act(async () => {
      await agent().change({ state: "paused" });
    });
    await act(async () => slow?.());
    expect(agent().state).toBe("paused");
  });
});
