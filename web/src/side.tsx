// The sidebar on the left, as the design canvas draws it (Main): the person's agents, their
// teammates, and what is the person's own.
import { useNavigate } from "@tanstack/react-router";
import { type MouseEvent, useEffect, useState } from "react";
import { type AgentView, useAgents } from "./agents.tsx";
import type { Person } from "./auth.tsx";
import { isAdminRole, isCode } from "./data/auth.ts";
import { type ChatSummary, newChatId } from "./data/chats.ts";
import type { TeamMember } from "./data/team.ts";
import { Menu } from "./menu.tsx";
import { memberDisplayName, tones } from "./pages/team.tsx";
import { usePanel } from "./panel.tsx";
import { initial } from "./parts/people.tsx";
import { Question } from "./question.tsx";
import { SharedChats } from "./shared.tsx";
import { type AgentState, Icon, IconButton, Mascot, preload } from "./ui.tsx";

export function Side(props: {
  person: Person;
  /** What the person is called. */
  name: string;
  inboxCount: number;
  /** What each agent is doing, as the panel says it too. */
  stateOf: (agent: AgentView) => AgentState;
  /** The person's own conversations. */
  chats?: readonly ChatSummary[];
  /** Everyone, the person included; unset until the hub answers. */
  team?: readonly TeamMember[];
  onSignOut: () => void;
}) {
  // Hidden rather than taken away, so what is folded in it stays so.
  return (
    <nav className="app-side" id="side" aria-label="Main" hidden={!usePanel().side}>
      <Agents stateOf={props.stateOf} chats={props.chats} />
      <SharedChats />
      {props.team && <Teammates team={props.team} person={props.person} />}
      <You {...props} />
    </nav>
  );
}

function Agents({ stateOf, chats }: Pick<Parameters<typeof Side>[0], "stateOf" | "chats">) {
  const agents = useAgents();
  const panel = usePanel();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [leaving, setLeaving] = useState<AgentView>();
  const { all = [agents.open] } = agents;
  const chatWith = (agent?: string) =>
    navigate({ to: "/chat/$id", params: { id: newChatId() }, search: { agent } });
  /** The main chat is the main agent's. With an older hub, which has none, it gets a new one too. */
  const pick = ({ id, main }: AgentView) => {
    const chat = main && chats?.find((one) => one.main);
    return chat ? navigate({ to: "/chat/$id", params: { id: chat.id } }) : chatWith(id);
  };
  const run = (act: Promise<unknown>) => {
    setFailed(undefined);
    act.catch(() => setFailed("Could not save. Try again."));
  };
  const add = () => {
    setAdding(true);
    setFailed(undefined);
    agents
      .add()
      .then(
        // Its name and its job come first, and the panel has both.
        async (id) => {
          await chatWith(id);
          panel.show("job");
        },
        (error) =>
          setFailed(
            isCode(error, "too_many_agents")
              ? "That is as many agents as you can have."
              : "Could not add it. Try again.",
          ),
      )
      .finally(() => setAdding(false));
  };
  const remove = ({ id }: AgentView) => {
    setLeaving(undefined);
    if (!id) return;
    // Its conversation goes on with the main agent, which is not what the person had open.
    const open = agents.open.id === id;
    run(agents.remove(id).then(() => (open ? chatWith() : undefined)));
  };
  return (
    <>
      <ul className="side-list side-agents" aria-label="Agents">
        {all.map((agent) => (
          <AgentRow
            key={agent.id ?? "main"}
            agent={agent}
            state={stateOf(agent)}
            on={agent.id === agents.open.id}
            onPick={() => void pick(agent)}
            onTurn={() => run(agent.change({ state: agent.off ? "idle" : "paused" }))}
            onRemove={() => setLeaving(agent)}
          />
        ))}
        {/* One without a name yet is the new one. */}
        {agents.all?.every((agent) => agent.main || agent.named) && (
          <li>
            <button type="button" className="side-row side-new" disabled={adding} onClick={add}>
              <Icon name="plus" />
              New agent
            </button>
          </li>
        )}
        {failed && (
          <li className="error side-error" role="alert">
            {failed}
          </li>
        )}
      </ul>
      {leaving && (
        <Question
          title={`Remove ${leaving.name}?`}
          facts={[
            ["Now", "It stops, and leaves your list."],
            ["Stays", `Its chats. ${all.find(({ main }) => main)?.name} goes on with them.`],
          ]}
          no="Keep it"
          yes="Remove"
          danger
          onNo={() => setLeaving(undefined)}
          onYes={() => remove(leaving)}
        />
      )}
    </>
  );
}

function AgentRow(props: {
  agent: AgentView;
  state: AgentState;
  on: boolean;
  onPick: () => void;
  onTurn: () => void;
  onRemove: () => void;
}) {
  const { agent, state } = props;
  const more = `More for ${agent.name}`;
  useEffect(() => preload(agent.character), [agent.character]);
  return (
    <li
      className="side-agent"
      // As a shortcut: the button it presses is there for the keyboard too.
      onContextMenu={(event: MouseEvent) => {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLElement>("[aria-haspopup=menu]")?.click();
      }}
    >
      <button
        type="button"
        className="side-row side-pick"
        aria-pressed={props.on}
        title={agent.name}
        onClick={props.onPick}
      >
        <Mascot
          character={agent.character}
          state={state}
          size={26}
          className={`mascot side-mascot ${state === "Working" ? "nod" : ""}`}
        />
        {/* The space is for a screen reader, which would say the two as one word. */}
        <span className="side-name trunc">{agent.name}</span>{" "}
        <span className="side-says" data-state={state}>
          {state}
        </span>
      </button>
      {agent.ready && (
        <Menu
          label={more}
          width={160}
          side="right"
          align="start"
          trigger={
            <IconButton label={more} title="More" icon="more" className="side-more side-act" />
          }
          items={[
            {
              id: "turn",
              name: agent.off ? "Turn on" : "Turn off",
              icon: "power",
              onPick: props.onTurn,
            },
            ...(agent.main
              ? []
              : [
                  {
                    id: "remove",
                    name: "Remove",
                    icon: "bin" as const,
                    ruleAbove: true,
                    onPick: props.onRemove,
                  },
                ]),
          ]}
        />
      )}
    </li>
  );
}

/** Past this many, the first five and a way to see the rest: one left over is not hidden behind it. */
const MOST = 6;

function Teammates({ team, person }: { team: readonly TeamMember[]; person: Person }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(true);
  const [everyone, setEveryone] = useState(false);
  const toTeam = () => void navigate({ to: "/settings", search: { tab: "team" } });
  // The person included, who has a colour for the others.
  const tone = tones(team);
  const mates = team
    .toSorted((a, b) => a.joinedAt.localeCompare(b.joinedAt))
    .map((mate) => ({ ...mate, name: memberDisplayName(mate) }))
    .filter(({ id }) => id !== person.id);
  const canInvite = isAdminRole(person.role);
  const many = mates.length > MOST;
  if (!mates.length && !canInvite) return null;
  return (
    <div className="side-team">
      <div className="side-head">
        <button
          type="button"
          className="side-row"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name="mates" />
          Teammates
          {!open && mates.length > 0 && <span className="side-says">{mates.length}</span>}
          <span className="side-fold" data-open={open || undefined}>
            <Icon name="chevron" size={12} />
          </span>
        </button>
        {canInvite && mates.length > 0 && (
          <IconButton label="Invite someone" icon="plus" className="side-more" onClick={toTeam} />
        )}
      </div>
      {open && (
        <ul className="side-list side-branch" aria-label="Teammates">
          {mates.slice(0, many && !everyone ? MOST - 1 : undefined).map((mate) => (
            <li key={mate.id}>
              <button
                type="button"
                className="side-row"
                title={mate.title || undefined}
                onClick={toTeam}
              >
                <span className="side-face" data-tone={tone.get(mate.id)} aria-hidden="true">
                  {initial(mate.name)}
                </span>
                <span className="side-name trunc">{mate.name}</span>
              </button>
            </li>
          ))}
          {many && (
            <li>
              <button
                type="button"
                className="side-row side-quiet"
                onClick={() => setEveryone(!everyone)}
              >
                <span className="side-name">{everyone ? "View less" : "View more"}</span>
                {!everyone && <span className="side-says">{mates.length - MOST + 1}</span>}
              </button>
            </li>
          )}
          {!mates.length && (
            <li>
              <button type="button" className="side-row side-quiet" onClick={toTeam}>
                <span className="side-face">
                  <Icon name="plus" size={11} />
                </span>
                Invite someone
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function You(props: { person: Person; name: string; inboxCount: number; onSignOut: () => void }) {
  const navigate = useNavigate();
  const { tuckSide } = usePanel();
  const open = (to: "/inbox" | "/settings") => {
    // Said here too: on the page it is on already, no move follows.
    tuckSide();
    void navigate({ to });
  };
  return (
    <div className="side-you">
      <Menu
        label="You"
        width={232}
        side="top"
        align="start"
        trigger={
          <button type="button" className="side-row">
            <span className="side-face" aria-hidden="true">
              {initial(props.name)}
            </span>
            <span className="side-name">
              <span className="trunc">{props.name}</span>
              <span className="side-org trunc">{props.person.organizationName}</span>
            </span>
            {props.inboxCount > 0 && (
              <span className="side-says">
                {props.inboxCount}
                <span className="sr-only"> waiting</span>
              </span>
            )}
            <Icon name="up-down" />
          </button>
        }
        items={[
          {
            id: "inbox",
            name: "Inbox",
            icon: "bell",
            more: props.inboxCount ? String(props.inboxCount) : undefined,
            onPick: () => open("/inbox"),
          },
          {
            id: "settings",
            name: "Settings",
            icon: "settings",
            // The Mac app's own menu has the shortcut; a browser does not.
            more: document.documentElement.classList.contains("mac-app") ? "⌘," : undefined,
            onPick: () => open("/settings"),
          },
          {
            id: "sign-out",
            name: "Sign out",
            icon: "sign-out",
            ruleAbove: true,
            onPick: props.onSignOut,
          },
        ]}
      />
    </div>
  );
}
