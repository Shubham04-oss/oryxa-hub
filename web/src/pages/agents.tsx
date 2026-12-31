// The person's agents, and one of them (/agents/<id>). ponytail: who they are and the way to make one; the
// drawn page (Agents, AgentsOpen, AgentsFirst, Make, MakeFull, MakeDone) is for who builds the pages.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useAgents } from "../agents.tsx";
import { isCode } from "../data/auth.ts";
import { BesideSheet, Desk, DeskHead } from "../desk.tsx";
import { Post } from "../parts/cards.tsx";
import { Stamp } from "../parts/stamp.tsx";
import { useTabs } from "../tabs.tsx";
import { Button, Icon, Wrong } from "../ui.tsx";

export function AgentsPage() {
  const { all = [] } = useAgents();
  const { talkTo } = useTabs();
  const navigate = useNavigate();
  const { id } = useParams({ strict: false });
  const { new: isNew } = useSearch({ strict: false }) as { new?: true };
  const one = all.find((agent) => agent.id === id) ?? all[0];
  const make = (on: boolean) => void navigate({ to: "/agents", search: on ? { new: true } : {} });
  return (
    <Desk
      head={
        <DeskHead
          title="Agents"
          acts={
            <button type="button" className="desk-act" onClick={() => make(true)}>
              <Icon name="plus" size={14} pen={2} />
              New agent
            </button>
          }
        />
      }
      beside={{
        ...{ label: "Your new agent", faces: true, beside: isNew && "sheet" },
        children: isNew && (
          <BesideSheet>
            <Make
              onClose={() => make(false)}
              onMade={(made) => void navigate({ to: "/agents/$id", params: { id: made } })}
            />
          </BesideSheet>
        ),
      }}
    >
      <div className="desk-faces">
        {all.map((agent) => (
          <button
            key={agent.id}
            type="button"
            aria-pressed={agent === one}
            onClick={() =>
              void navigate({ to: "/agents/$id", params: { id: agent.id ?? "" }, replace: true })
            }
          >
            <Stamp agent={agent} size="s" state={agent.off ? "Off" : "Idle"} />
            {agent.name}
          </button>
        ))}
      </div>
      {one && (
        <h1>
          {one.main ? `${one.name} is your chief of staff.` : `${one.name}.`}{" "}
          <span>{one.off ? "Off for now." : !one.main && one.job}</span>
        </h1>
      )}
      {one && !one.off && (
        <Button kind="do" size={38} onClick={() => talkTo(one)}>
          {`Talk to ${one.name}`}
        </Button>
      )}
    </Desk>
  );
}

function Make(props: { onClose: () => void; onMade: (id: string) => void }) {
  const agents = useAgents();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const make = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const said = new FormData(event.currentTarget);
    const word = (name: string) => String(said.get(name) ?? "").trim();
    setBusy(true);
    setFailed(undefined);
    agents
      .add({ name: word("name"), job: word("job"), instructions: word("how") })
      .then(props.onMade, (error) =>
        setFailed(
          isCode(error, "too_many_agents")
            ? "That is as many agents as you can have."
            : "Could not add it. Try again.",
        ),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Post open raised as="section">
      <form className="desk-form" onSubmit={make}>
        <h2>Your new agent</h2>
        <input
          className="field"
          name="name"
          aria-label="Its name"
          placeholder="Its name"
          required
          maxLength={40}
        />
        <input
          className="field"
          name="job"
          aria-label="Job"
          placeholder="One or two words"
          maxLength={500}
        />
        <textarea
          className="field"
          name="how"
          aria-label="How"
          placeholder="How it should work, in your words"
          rows={3}
          maxLength={20_000}
          spellCheck
        />
        {failed && <Wrong>{failed}</Wrong>}
        <div className="desk-buttons">
          <Button kind="bare" size={38} onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="do" size={38} type="submit" waiting={busy}>
            Make it
          </Button>
        </div>
      </form>
    </Post>
  );
}
