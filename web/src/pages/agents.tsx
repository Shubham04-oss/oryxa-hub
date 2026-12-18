// The roster: the main agent first, then the specialists behind it.
import { Link } from "@tanstack/react-router";
import { type Agent, agentsAreStandIn, loadRoster, type Roster } from "../data/agents.ts";
import { AgentStateMarker, Empty, type Load, Loaded, StandIn, useLoad } from "../ui.tsx";

const runModeWords = { cloud: "Cloud", hybrid: "Hybrid", local: "Local" };
const permissionWords = { ask: "Ask", do_anything: "Do anything" };

export function AgentsPage() {
  const [load, retry] = useLoad(loadRoster);
  return <AgentsView load={load} retry={retry} />;
}

function AgentRow({ agent }: { agent: Agent }) {
  return (
    <li className="card">
      <Link to="/agents/$id" params={{ id: agent.id }}>
        {agent.name}
      </Link>{" "}
      <AgentStateMarker state={agent.state} />
      <p>{agent.job}</p>
      <p className="muted">
        Run mode: {runModeWords[agent.runMode]}. Permission: {permissionWords[agent.permission]}.
      </p>
    </li>
  );
}

export function AgentsView(props: { load: Load<Roster>; retry: () => void }) {
  return (
    <>
      <h1>Agents {agentsAreStandIn && <StandIn />}</h1>
      <Loaded load={props.load} retry={props.retry}>
        {({ agents }) => {
          const main = agents.filter((a) => a.kind === "main");
          const specialists = agents.filter((a) => a.kind === "specialist");
          return (
            <>
              <section aria-labelledby="main-heading">
                <h2 id="main-heading">Main agent</h2>
                <ul className="plain">
                  {main.map((agent) => (
                    <AgentRow key={agent.id} agent={agent} />
                  ))}
                </ul>
              </section>
              {specialists.length > 0 && (
                <section aria-labelledby="specialists-heading">
                  <h2 id="specialists-heading">Specialists</h2>
                  <ul className="plain">
                    {specialists.map((agent) => (
                      <AgentRow key={agent.id} agent={agent} />
                    ))}
                  </ul>
                </section>
              )}
              <section aria-labelledby="new-heading">
                <h2 id="new-heading">New agent</h2>
                <button type="button" disabled aria-describedby="specialists-later">
                  Add an agent
                </button>{" "}
                <Empty>
                  <span id="specialists-later">Specialists arrive later.</span>
                </Empty>
              </section>
            </>
          );
        }}
      </Loaded>
    </>
  );
}
