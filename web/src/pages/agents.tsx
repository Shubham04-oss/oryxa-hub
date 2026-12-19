// The roster: the main agent first, then the specialists behind it.
import { Link } from "@tanstack/react-router";
import { type Agent, agentsAreStandIn, loadRoster, type Roster } from "../data/agents.ts";
import { AgentStateMarker, type Load, Loaded, Mascot, StandIn, useLoad } from "../ui.tsx";

const runModeWords = { cloud: "Cloud", hybrid: "Hybrid", local: "Local" };
const permissionWords = { ask: "Ask", do_anything: "Do anything" };

export function AgentsPage() {
  const [load, retry] = useLoad(loadRoster);
  return <AgentsView load={load} retry={retry} />;
}

function AgentRow({ agent }: { agent: Agent }) {
  return (
    <li className="agent-card">
      <Mascot kind={agent.kind} size={56} />
      <span className="agent-card-body">
        <span className="agent-card-top">
          {/* The whole card opens the agent; only the name is the link's text. */}
          <Link to="/agents/$id" params={{ id: agent.id }} className="agent-card-name">
            {agent.name}
          </Link>
          <AgentStateMarker state={agent.state} />
        </span>
        <span className="agent-card-job">{agent.job}</span>
        <span className="chips">
          <span className="chip">Run mode: {runModeWords[agent.runMode]}</span>
          <span className="chip">Permission: {permissionWords[agent.permission]}</span>
        </span>
      </span>
    </li>
  );
}

export function AgentsView(props: { load: Load<Roster>; retry: () => void }) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>Agents</h1>
        {agentsAreStandIn && <StandIn />}
      </div>
      <Loaded load={props.load} retry={props.retry}>
        {({ agents }) => {
          const main = agents.filter((a) => a.kind === "main");
          const specialists = agents.filter((a) => a.kind === "specialist");
          return (
            <>
              <section className="section" aria-labelledby="main-heading">
                <h2 id="main-heading">Main agent</h2>
                <ul className="agent-list">
                  {main.map((agent) => (
                    <AgentRow key={agent.id} agent={agent} />
                  ))}
                </ul>
              </section>
              {specialists.length > 0 && (
                <section className="section" aria-labelledby="specialists-heading">
                  <h2 id="specialists-heading">Specialists</h2>
                  <ul className="agent-list">
                    {specialists.map((agent) => (
                      <AgentRow key={agent.id} agent={agent} />
                    ))}
                  </ul>
                </section>
              )}
              <section className="section" aria-labelledby="new-heading">
                <h2 id="new-heading">New agent</h2>
                <div className="card line">
                  <button
                    type="button"
                    className="button"
                    disabled
                    aria-describedby="specialists-later"
                  >
                    Add an agent
                  </button>
                  <span id="specialists-later" className="caption">
                    Specialists arrive later.
                  </span>
                </div>
              </section>
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
