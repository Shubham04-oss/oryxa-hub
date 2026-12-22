// Agents and one agent, in each state.
import { describe, expect, it } from "vitest";
import type { Agent } from "./data/agents.ts";
import { AgentView } from "./pages/agent.tsx";
import { AgentsView } from "./pages/agents.tsx";
import { noop, ready, render, sharedStates } from "./test-kit.tsx";

const main: Agent = {
  id: "main",
  name: "Your agent",
  kind: "main",
  job: "Handles everything.",
  instructions: "",
  permission: "ask",
  runMode: "cloud",
  state: "idle",
  uses: [],
  timers: [],
  lately: [],
};

describe("agents", () => {
  it("renders the shared states", () =>
    sharedStates((load) => <AgentsView load={load} retry={noop} />));

  it("renders only the main agent, with adding switched off", async () => {
    const html = await render(
      <AgentsView load={ready({ agents: [main], laptopPaired: false })} retry={noop} />,
    );
    expect(html).toContain("Your agent");
    expect(html).toContain("Idle");
    expect(html).not.toContain("Specialists</h2>");
    expect(html).toContain("Specialists arrive later.");
  });

  it("renders specialists after the main agent", async () => {
    const html = await render(
      <AgentsView
        load={ready({
          agents: [main, { ...main, id: "s", name: "Researcher", kind: "specialist" }],
          laptopPaired: false,
        })}
        retry={noop}
      />,
    );
    expect(html.indexOf("Your agent")).toBeLessThan(html.indexOf("Researcher"));
  });
});

describe("agent", () => {
  const agent = (load: Parameters<typeof AgentView>[0]["load"], saveState = "idle" as const) =>
    render(
      <AgentView load={load} retry={noop} saveState={saveState} onChange={noop} onRemove={noop} />,
    );

  it("renders the shared states", () =>
    sharedStates((load) => (
      <AgentView load={load} retry={noop} saveState="idle" onChange={noop} onRemove={noop} />
    )));

  it("renders not found", async () => {
    expect(await agent(ready({ agent: null, laptopPaired: false }))).toContain("Agent not found.");
  });

  it("renders the main agent: no Remove, only cloud, sections in order", async () => {
    const html = await agent(ready({ agent: main, laptopPaired: false }));
    expect(html).not.toContain("Remove this agent");
    expect(html).toContain("Pair a laptop first.");
    expect(html).toContain("Asks you before anything that changes something.");
    const order = ["Main agent", "Permission", "Run mode", "Job and instructions", "Lately"].map(
      (t) => html.indexOf(t),
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("offers Remove for a specialist", async () => {
    const specialist = { ...main, kind: "specialist" as const };
    expect(await agent(ready({ agent: specialist, laptopPaired: true }))).toContain(
      "Remove this agent",
    );
  });

  it("renders saving, saved and did not save", async () => {
    const one = ready({ agent: main, laptopPaired: false });
    expect(
      await render(
        <AgentView load={one} retry={noop} saveState="saving" onChange={noop} onRemove={noop} />,
      ),
    ).toContain("Saving");
    expect(
      await render(
        <AgentView load={one} retry={noop} saveState="saved" onChange={noop} onRemove={noop} />,
      ),
    ).toContain("Saved");
    expect(
      await render(
        <AgentView load={one} retry={noop} saveState="failed" onChange={noop} onRemove={noop} />,
      ),
    ).toContain("Did not save.");
  });

  it("renders paused with Resume", async () => {
    expect(
      await agent(ready({ agent: { ...main, state: "paused" }, laptopPaired: false })),
    ).toContain("Resume");
  });
});
