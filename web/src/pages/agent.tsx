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
          <>
            <h1>Agent not found.</h1>
            <Link to="/agents">Back to Agents</Link>
          </>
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
  const ids = { name: useId(), job: useId(), instructions: useId() };
  return (
    <>
      <header>
        <h1>
          {agent.name} {agentsAreStandIn && <StandIn />}
        </h1>
        <p>
          {agent.kind === "main" ? "Main agent" : "Specialist"}{" "}
          <AgentStateMarker state={agent.state} />{" "}
          <button
            type="button"
            onClick={() => props.onChange({ state: agent.state === "paused" ? "idle" : "paused" })}
          >
            {agent.state === "paused" ? "Resume" : "Pause"}
          </button>{" "}
          <SaveStatus state={props.saveState} />
        </p>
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
        onSubmit={(event) => {
          event.preventDefault();
          props.onChange({ name, job, instructions });
        }}
      >
        <h2>Job and instructions</h2>
        <p>
          <label htmlFor={ids.name}>Name</label>
          <br />
          <input id={ids.name} value={name} onChange={(e) => setName(e.target.value)} />
        </p>
        <p>
          <label htmlFor={ids.job}>Job</label>
          <br />
          <textarea id={ids.job} rows={2} value={job} onChange={(e) => setJob(e.target.value)} />
        </p>
        <p>
          <label htmlFor={ids.instructions}>Instructions</label>
          <br />
          <textarea
            id={ids.instructions}
            rows={6}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </p>
        <button type="submit" disabled={props.saveState === "saving"}>
          Save
        </button>{" "}
        <SaveStatus state={props.saveState} />
      </form>
      <section aria-labelledby="uses-heading">
        <h2 id="uses-heading">What it may use</h2>
        {agent.uses.length === 0 ? (
          <Empty>Nothing connected yet.</Empty>
        ) : (
          <ul>
            {agent.uses.map((use) => (
              <li key={use}>{use}</li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="timers-heading">
        <h2 id="timers-heading">Timers</h2>
        {agent.timers.length === 0 ? (
          <Empty>No timers.</Empty>
        ) : (
          <ul>
            {agent.timers.map((timer) => (
              <li key={timer.what}>
                {timer.what} <span className="muted">Next: {timer.next}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="lately-heading">
        <h2 id="lately-heading">Lately</h2>
        {agent.lately.length === 0 ? (
          <Empty>Nothing yet.</Empty>
        ) : (
          <ul>
            {agent.lately.slice(0, 10).map((item) => (
              <li key={item.at + item.what}>
                {item.what} <span className="muted">{new Date(item.at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {agent.kind === "specialist" && (
        <section aria-labelledby="remove-heading">
          <h2 id="remove-heading">Remove</h2>
          <button type="button" onClick={() => setRemoving(true)}>
            Remove this agent
          </button>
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
    </>
  );
}
