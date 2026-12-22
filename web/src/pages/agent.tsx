// One agent: what it does, and how much freedom it has.
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  type Agent,
  type AgentChange,
  agentsAreStandIn,
  loadAgent,
  type Permission,
  type RunMode,
  removeAgent,
  saveAgent,
} from "../data/agents.ts";
import { AgentStateMarker } from "../frame.tsx";
import { Question } from "../question.tsx";
import {
  Button,
  Empty,
  type Load,
  Loaded,
  Mascot,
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
          <Button
            onClick={() => props.onChange({ state: agent.state === "paused" ? "idle" : "paused" })}
          >
            {agent.state === "paused" ? "Resume" : "Pause"}
          </Button>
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
          <Button type="submit" kind="do" waiting={props.saveState === "saving"}>
            Save
          </Button>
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
            <Button kind="danger-quiet" onClick={() => setRemoving(true)}>
              Remove this agent
            </Button>
          </div>
          {removing && (
            <Question
              title={`Remove ${agent.name}?`}
              line="It stops working for you and its timers stop."
              no="Keep it"
              yes="Remove"
              danger
              onNo={() => setRemoving(false)}
              onYes={() => {
                setRemoving(false);
                props.onRemove();
              }}
            />
          )}
        </section>
      )}
    </div>
  );
}

const permissions: { value: Permission; label: string; line: string }[] = [
  { value: "ask", label: "Ask", line: "Asks you before anything that changes something." },
  { value: "do_anything", label: "Do anything", line: "Acts without asking you first." },
];

/** Raising to "do anything" asks once before it changes. */
export function PermissionControl(props: {
  value: Permission;
  onChange: (value: Permission) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const name = useId();
  return (
    <fieldset className="choices">
      <legend>Permission</legend>
      <div className="choice-grid">
        {permissions.map((p) => (
          <label key={p.value} className="choice">
            <input
              type="radio"
              name={name}
              checked={props.value === p.value}
              onChange={() =>
                p.value === "do_anything" ? setConfirming(true) : props.onChange(p.value)
              }
            />
            <span className="choice-text">
              <span className="choice-label">{p.label}</span>
              <span className="choice-line">{p.line}</span>
            </span>
          </label>
        ))}
      </div>
      {confirming && (
        <Question
          title="Let it do anything?"
          line="It will make changes without asking you first."
          no="Keep asking"
          yes="Allow"
          onNo={() => setConfirming(false)}
          onYes={() => {
            setConfirming(false);
            props.onChange("do_anything");
          }}
        />
      )}
    </fieldset>
  );
}

const runModes: { value: RunMode; label: string; line: string }[] = [
  { value: "cloud", label: "Cloud", line: "Runs on our servers." },
  {
    value: "hybrid",
    label: "Hybrid",
    line: "Runs on your laptop when it is on, otherwise on our servers.",
  },
  { value: "local", label: "Local", line: "Runs only on your laptop." },
];

/** Hybrid and local are shown but switched off until a laptop is paired. */
export function RunModeControl(props: {
  value: RunMode;
  laptopPaired: boolean;
  onChange: (value: RunMode) => void;
}) {
  const name = useId();
  return (
    <fieldset className="choices">
      <legend>Run mode</legend>
      <div className="choice-grid">
        {runModes.map((m) => {
          const off = m.value !== "cloud" && !props.laptopPaired;
          return (
            <label key={m.value} className="choice">
              <input
                type="radio"
                name={name}
                disabled={off}
                checked={props.value === m.value}
                onChange={() => props.onChange(m.value)}
              />
              <span className="choice-text">
                <span className="choice-label">{m.label}</span>
                <span className="choice-line">{m.line}</span>
                {off && <span className="choice-line">Pair a laptop first.</span>}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
