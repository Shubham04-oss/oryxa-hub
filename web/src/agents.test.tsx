// @vitest-environment happy-dom
// The person's agents against a fake hub: which one the open conversation is with, what each is
// called, how a change is saved, and that this window learns what another one changed.
import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { looksOf } from "../../agent/lib/agents.ts";
import { AgentsProvider, useAgent, useAgents } from "./agents.tsx";
import { type ChatSummary, onChatsChange } from "./data/chats.ts";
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
  return inside(AgentsProvider, useAgent);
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
  it("is called Atlas until the person names it", async () => {
    let name = "Main";
    const agent = await show(() => hub({ ...row, name }));
    expect(agent()).toMatchObject({ name: "Atlas", job: "Research", ready: true });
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

describe("more than one agent", () => {
  const scout = { ...row, id: "s1", kind: "specialist", name: "Scout", job: "Finds things" };
  const chat = (id: string, agent?: string): ChatSummary => ({
    id,
    title: id,
    lastActive: new Date(0).toISOString(),
    agent,
  });

  /** A hub that keeps the agents it is given; `asked` is every call but the reads. */
  function keeps(...agents: (typeof row)[]) {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const [, id] = /^\/eve\/v1\/hub\/agents\/?(.*)$/.exec(url) ?? [];
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      if (init.method === "GET") return Response.json({ agents });
      asked.push(`${init.method} ${id} ${JSON.stringify(body ?? null)}`);
      if (init.method === "POST") agents.push({ ...scout, id: "s2", ...body });
      const at = agents.findIndex((agent) => agent.id === (id || "s2"));
      if (at < 0) return refused(404, "agent_not_found");
      if (init.method === "DELETE") agents.splice(at, 1);
      else agents[at] = { ...agents[at], ...body };
      return Response.json({ ok: true, agent: agents[at] });
    });
    return { agents, asked };
  }

  /** The open conversation's agent, and all of them, at this address. */
  const at = (address: string, chats?: ChatSummary[]) =>
    inside(
      (props) => <AgentsProvider {...props} chats={chats} />,
      () => ({ ...useAgents(), agent: useAgent() }),
      address,
    );

  it("the open conversation's is the one the hub has it with, whatever its address says", async () => {
    keeps(row, scout);
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    expect((await at("/chat/c2", chats))().agent).toMatchObject({ id: "s1", name: "Scout" });
    expect((await at("/chat/c2?agent=a1", chats))().agent.id).toBe("s1");
    expect((await at("/chat/c1", chats))()).toMatchObject({ chatId: "c1", agent: { id: "a1" } });
  });

  it("a new one's is the one it was opened with, and the main one without that", async () => {
    keeps(row, scout);
    expect((await at("/chat/new?agent=s1", []))().agent.id).toBe("s1");
    expect((await at("/chat/new", []))().agent.id).toBe("a1");
    expect((await at("/", []))().agent.id).toBe("a1");
  });

  it("is not guessed while the conversations are still to come", async () => {
    const { asked } = keeps(row, scout);
    const seen = await at("/chat/c2");
    expect(seen().agent).toMatchObject({ id: undefined, ready: false });
    // Nothing meant for the one it is with goes to the main one.
    await act(async () => {
      await expect(seen().agent.change({ state: "idle" })).rejects.toThrow();
    });
    expect(asked).toEqual([]);
  });

  it("is the main one once its own is gone", async () => {
    keeps(row);
    const seen = await at("/chat/c2", [chat("c2", "s1")]);
    expect(seen().agent.id).toBe("a1");
    expect(seen().owner("s1")).toBe("a1");
  });

  it("a change goes to the agent it was made on, and to no other", async () => {
    const { agents, asked } = keeps({ ...row }, { ...scout });
    const seen = await at("/chat/c2", [chat("c2", "s1")]);
    await act(async () => seen().agent.change({ state: "paused" }));
    expect(asked).toEqual(['PATCH s1 {"state":"paused"}']);
    expect(agents.map(({ state }) => state)).toEqual(["idle", "paused"]);
    expect(seen().all?.map(({ off }) => off)).toEqual([false, true]);
  });

  it("a new one is made without a name of its own", async () => {
    keeps({ ...row }, { ...scout });
    const seen = await at("/", []);
    let id = "";
    await act(async () => {
      id = await seen().add();
    });
    expect(id).toBe("s2");
    expect(seen().all?.map(({ name, named }) => [name, named])).toEqual([
      ["Atlas", false],
      ["Scout", true],
      ["New agent", false],
    ]);
  });

  describe("each has its own character", () => {
    const main = { ...row, id: "zz" };
    /** By name, for the main one and those with these ids, the oldest first as the hub lists them. */
    const characters = async (...ids: string[]) => {
      keeps(main, ...ids.map((id) => ({ ...scout, id, name: id })));
      const seen = await at("/", []);
      return () => Object.fromEntries(seen().all?.map((a) => [a.name, a.character]) ?? []);
    };

    it("the main one the first, whatever its id, and the others theirs by their id", async () => {
      const both = (await characters("a", "b"))();
      expect(both.Atlas).toBe(0);
      expect(new Set(Object.values(both)).size).toBe(3);
      // The same for the same id, in any place of the list.
      expect((await characters("b", "a"))()).toEqual(both);
      expect((await characters("b"))().b).toBe(both.b);
    });

    it("a new one has it at once, with no name yet, and keeps it when it is named", async () => {
      keeps({ ...row }, { ...scout });
      const seen = await at("/", []);
      let id = "";
      await act(async () => {
        id = await seen().add();
      });
      const made = () => seen().all?.find((agent) => agent.id === id);
      const own = made()?.character;
      expect(new Set(seen().all?.map(({ character }) => character)).size).toBe(3);
      await act(async () => made()?.change({ name: "Ledger" }));
      expect(made()).toMatchObject({ name: "Ledger", character: own });
    });

    it("of two that ask for the same, the older keeps it and the newer takes the next free", async () => {
      // "a" and "f" ask for the same one, and "b" for the one after it.
      const { a, b } = (await characters("a", "b"))();
      expect((await characters("a", "f"))()).toMatchObject({ a, f: b });
      const three = (await characters("a", "b", "f"))();
      expect(three).toMatchObject({ a, b });
      expect(new Set(Object.values(three)).size).toBe(4);
    });

    it("removing one leaves the others theirs", async () => {
      keeps(main, ...["a", "b", "c"].map((id) => ({ ...scout, id, name: id })));
      const seen = await at("/", []);
      const was = seen().all?.map(({ id, character }) => [id, character]);
      await act(async () => seen().remove("a"));
      expect(seen().all?.map(({ id, character }) => [id, character])).toEqual(
        was?.filter(([id]) => id !== "a"),
      );
    });

    it("with more than there are, some look alike, and none like the main one", async () => {
      const ids = ["a", "b", "c", "d", "e", "f", "g"];
      const all = (await characters(...ids))();
      expect(new Set(Object.values(all)).size).toBe(6);
      expect(all).toMatchObject({ Atlas: 0, f: all.a, g: all.b });
      // The hub works them out for the stamps in its emails.
      const agents = ids.map((id) => ({ id, kind: "specialist", look: null }));
      const theirs = looksOf([{ id: row.id, kind: "main", look: null }, ...agents]);
      expect(["Atlas", ...ids].map((id) => all[id])).toEqual(theirs);
    });
  });

  it("one that is removed leaves the list, and the conversations are read again", async () => {
    const { asked } = keeps({ ...row }, { ...scout });
    const seen = await at("/", []);
    const moved = vi.fn();
    onTestFinished(onChatsChange(moved));
    await act(async () => seen().remove("s1"));
    expect(asked).toEqual(["DELETE s1 null"]);
    expect(seen().all?.map(({ id }) => id)).toEqual(["a1"]);
    expect(moved).toHaveBeenCalled();
    // Removed in another window already: that is what was asked for.
    await act(async () => seen().remove("s1"));
  });
});
