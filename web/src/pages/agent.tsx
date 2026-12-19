// One agent: what it does, and how much freedom it has.
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  type Agent,
  type AgentChange,
  agentsAreStandIn,
  loadAgent,
  removeAgent,
  saveAgent,
} from "../data/agents.ts";
import {
  AgentStateMarker,
  ConfirmDialog,
  Empty,
  type Load,
  Loaded,
  Mascot,
  PermissionControl,
  RunModeControl,
  type SaveState,
  SaveStatus,
  StandIn,
  useLoad,
  useSave,
} from "../ui.tsx";

export function AgentPage() {
  const { id } = useParams({ from: "/app/agents/$id" });
  const navigate = useNavigate();
  const [load, retry, update] = useLoad(() => loadAgent(id));
  const [saveState, save] = useSave();
  return (
    <AgentView
      load={load}
      retry={retry}
      saveState={saveState}
      onChange={(change) =>
        void save(async () => {
          const agent = await saveAgent(id, change);
          update((data) => ({ ...data, agent }));
        })
      }
      onRemove={() => void removeAgent(id).then(() => navigate({ to: "/agents" }))}
    />
  );
}

export function AgentView(props: {
  load: Load<{ agent: Agent | null; laptopPaired: boolean }>;
  retry: () => void;
  saveState: SaveState;
  onChange: (change: AgentChange) => void;
  onRemove: () => void;
}) {
  return (
    <Loaded load={props.load} retry={props.retry}>
      {({ agent, laptopPaired }) =>
        agent ? (
          <AgentDetail
            agent={agent}
            laptopPaired={laptopPaired}
            saveState={props.saveState}
            onChange={props.onChange}
            onRemove={props.onRemove}
          />
        ) : (
          <div className="page">
            <h1>Agent not found.</h1>
            <Link to="/agents" className="see-all">
              Back to Agents
            </Link>
          </div>
        )
      }
    </Loaded>
  );
}

function AgentDetail(props: {
  agent: Agent;
  laptopPaired: boolean;
  saveState: SaveState;
  onChange: (change: AgentChange) => void;
  onRemove: () => void;
}) {
  const { agent } = props;
  // What you typed is kept when a save fails: the form holds its own copy until it saves.
  const [name, setName] = useState(agent.name);
  const [job, setJob] = useState(agent.job);
  const [instructions, setInstructions] = useState(agent.instructions);
  const [removing, setRemoving] = useState(false);
  const ids = { form: useId(), name: useId(), job: useId(), instructions: useId() };
  return (
    <div className="page">
      <header className="agent-hero">
        <Mascot kind={agent.kind} size={96} className="mascot bob" />
        <div className="agent-hero-text">
          <div className="page-head">
            <h1>{agent.name}</h1>
            {agentsAreStandIn && <StandIn />}
          </div>
          <p className="agent-hero-meta">
            {agent.kind === "main" ? "Main agent" : "Specialist"} ·{" "}
            <AgentStateMarker state={agent.state} />
          </p>
          <p className="agent-hero-job">{agent.job}</p>
        </div>
        <div className="agent-hero-actions">
          <button
            type="button"
            className="button pill"
            onClick={() => props.onChange({ state: agent.state === "paused" ? "idle" : "paused" })}
          >
            {agent.state === "paused" ? "Resume" : "Pause"}
          </button>
          <SaveStatus state={props.saveState} />
        </div>
      </header>
      <PermissionControl
        value={agent.permission}
        onChange={(permission) => props.onChange({ permission })}
      />
      <RunModeControl
        value={agent.runMode}
        laptopPaired={props.laptopPaired}
        onChange={(runMode) => props.onChange({ runMode })}
      />
      <form
        className="section"
        aria-labelledby={ids.form}
        onSubmit={(event) => {
          event.preventDefault();
          props.onChange({ name, job, instructions });
        }}
      >
        <h2 id={ids.form}>Job and instructions</h2>
        <div className="card fields">
          <label htmlFor={ids.name}>Name</label>
          <input
            id={ids.name}
            className="field"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <label htmlFor={ids.job}>Job</label>
          <textarea
            id={ids.job}
            className="field"
            rows={2}
            value={job}
            onChange={(e) => setJob(e.target.value)}
          />
          <label htmlFor={ids.instructions}>Instructions</label>
          <textarea
            id={ids.instructions}
            className="field"
            rows={6}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </div>
        <div className="actions">
          <button type="submit" className="button solid" disabled={props.saveState === "saving"}>
            Save
          </button>
          <SaveStatus state={props.saveState} />
        </div>
      </form>
      <section className="section" aria-labelledby="uses-heading">
        <h2 id="uses-heading">What it may use</h2>
        {agent.uses.length === 0 ? (
          <Empty>Nothing connected yet.</Empty>
        ) : (
          <ul className="card rows">
            {agent.uses.map((use) => (
              <li key={use} className="row">
                {use}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="section" aria-labelledby="timers-heading">
        <h2 id="timers-heading">Timers</h2>
        {agent.timers.length === 0 ? (
          <Empty>No timers.</Empty>
        ) : (
          <ul className="card rows">
            {agent.timers.map((timer) => (
              <li key={timer.what} className="row">
                <span className="row-main">{timer.what}</span>
                <span className="caption">Next: {timer.next}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="section" aria-labelledby="lately-heading">
        <h2 id="lately-heading">Lately</h2>
        {agent.lately.length === 0 ? (
          <Empty>Nothing yet.</Empty>
        ) : (
          <ul className="card rows">
            {agent.lately.slice(0, 10).map((item) => (
              <li key={item.at + item.what} className="row">
                <span className="row-main">{item.what}</span>
                <span className="caption">{new Date(item.at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {agent.kind === "specialist" && (
        <section className="section" aria-labelledby="remove-heading">
          <h2 id="remove-heading">Remove</h2>
          <div className="card line">
            <button type="button" className="button danger" onClick={() => setRemoving(true)}>
              Remove this agent
            </button>
          </div>
          {removing && (
            <ConfirmDialog
              title={`Remove ${agent.name}?`}
              confirmLabel="Remove"
              onCancel={() => setRemoving(false)}
              onConfirm={props.onRemove}
            >
              <p>It stops working for you and its timers stop.</p>
            </ConfirmDialog>
          )}
        </section>
      )}
    </div>
  );
}
