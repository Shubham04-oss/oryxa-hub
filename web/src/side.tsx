// The sidebar, on the window's frost: the main pages, the person's agents with what each is doing, their
// teammates, and the person at the foot. The smallest window has it in its drawer (drawer.tsx).
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { type AgentView, useAgents } from "./agents.tsx";
import type { Person } from "./auth.tsx";
import { isAdminRole } from "./data/auth.ts";
import type { ChatSummary } from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import type { TeamMember } from "./data/team.ts";
import { askFind } from "./find.tsx";
import { useHands } from "./job-card.tsx";
import { ContextMenu } from "./menu.tsx";
import { memberDisplayName, ROLE_LABELS, tones } from "./pages/team.tsx";
import { Ring } from "./parts/controls.tsx";
import { Drawing, type DrawingName } from "./parts/drawing.tsx";
import { Face } from "./parts/people.tsx";
import { Stamp } from "./parts/stamp.tsx";
import { Question } from "./question.tsx";
import { useShared } from "./shared.tsx";
import { useTabs } from "./tabs.tsx";
import { type AgentState, Icon, IconButton, preload } from "./ui.tsx";

export type SideProps = {
  person: Person;
  /** What the person is called. */
  name: string;
  inboxCount: number;
  /** What each agent is doing, as every other place says it. */
  stateOf: (agent: AgentView) => AgentState;
  /** Whose turns run, with what they are called, and what waits for the person. */
  frame?: Pick<Frame, "working" | "waiting">;
  /** The person's own conversations. */
  chats?: readonly ChatSummary[];
  /** Everyone, the person included; unset until the hub answers. */
  team?: readonly TeamMember[];
};

/** All of it but the strip that the window's buttons are in. */
export function SideRows(props: SideProps) {
  return (
    <>
      <div className="side-scroll">
        <Pages inboxCount={props.inboxCount} chats={props.chats} />
        <Agents {...props} />
        {props.team && <Teammates team={props.team} person={props.person} />}
      </div>
      <You person={props.person} name={props.name} />
    </>
  );
}

/** Home is the main chat's own start, once the list says which that is; "/" finds it otherwise. */
export function HomeLink(props: { main?: string; className?: string; children: ReactNode }) {
  const { main, className, children } = props;
  const { pathname } = useLocation();
  const { isStart } = useAgents();
  const on = isStart && pathname.startsWith("/chat/");
  const rest = { className, children, "aria-current": on ? ("page" as const) : undefined };
  if (!main) return <Link to="/" {...rest} />;
  return <Link to="/chat/$id" params={{ id: main }} search={{ start: true }} {...rest} />;
}

function Pages({ inboxCount, chats }: Pick<SideProps, "inboxCount" | "chats">) {
  const { pathname } = useLocation();
  const inside = (drawing: DrawingName, name: string, more?: ReactNode) => (
    <>
      <Drawing name={drawing} size={21} pen={2.1} />
      <span className="side-name">{name}</span>
      <span className="side-more">{more}</span>
    </>
  );
  return (
    <>
      <HomeLink main={chats?.find((one) => one.main)?.id} className="side-page">
        {inside("home", "Home")}
      </HomeLink>
      <Link
        to="/inbox"
        className="side-page"
        aria-current={pathname === "/inbox" ? "page" : undefined}
      >
        {inside(
          "inbox",
          "Inbox",
          inboxCount > 0 && (
            <>
              {inboxCount}
              <span className="sr-only"> waiting</span>
            </>
          ),
        )}
      </Link>
      <button type="button" className="side-page" aria-keyshortcuts="Meta+K" onClick={askFind}>
        {inside("search", "Search", <span aria-hidden="true">⌘K</span>)}
      </button>
    </>
  );
}

/** What stands over each of the two lists: it opens their page, and the plus adds one. */
function Head(props: { to: "/agents" | "/teammates"; name: string; add?: string }) {
  const { to, name, add } = props;
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (
    <div className="side-head">
      <Link to={to} aria-current={pathname.startsWith(to) ? "page" : undefined}>
        {name}
      </Link>
      {add && (
        <IconButton
          label={add}
          icon="plus"
          iconSize={14}
          pen={2}
          tip="right"
          onClick={() => void navigate({ to, search: { new: true } })}
        />
      )}
    </div>
  );
}

/**
 * How an agent looks while it does that. The chief of staff hands the long work on and stays at hand, so it
 * is at rest while only its jobs run.
 */
export function poseOf(agent: AgentView, state: AgentState, frame: SideProps["frame"]): AgentState {
  if (state !== "Working" || !agent.main) return state;
  const now = frame?.working?.filter((one) => one.agent === agent.id) ?? [];
  return now.length && now.every(({ askedIn }) => askedIn) ? "Idle" : state;
}

/** What an agent is doing, in its own words: `loud` when it waits for the person. */
export function lineOf(
  agent: AgentView,
  state: AgentState,
  frame: SideProps["frame"],
  isMine: (one: { agent: string; conversationId: string | null }) => boolean,
): { says: string; loud?: true; busy?: true; bad?: true } {
  if (state === "Needs you") {
    const asks = frame?.waiting?.find((one) => isMine(one))?.kind;
    const words = { question: "Needs your answer", approval: "Needs your yes" };
    // Without one it waits for something else, as for the computer that they took over.
    return { says: asks ? words[asks] : state, loud: true };
  }
  if (state === "Working") {
    const now = frame?.working?.filter((one) => one.agent === agent.id) ?? [];
    return { says: now.find(({ title }) => title)?.title ?? "Working", busy: true };
  }
  if (state === "Did not work") return { says: state, loud: true, bad: true };
  if (state === "Finished") return { says: state, loud: true };
  if (state !== "Idle") return { says: state };
  return { says: agent.main ? "Chief of staff" : agent.job || "Ready" };
}

function Agents({ stateOf, frame, chats }: SideProps) {
  const agents = useAgents();
  const { talkTo, begin } = useTabs();
  const { pathname } = useLocation();
  const [failed, setFailed] = useState(false);
  const [leaving, setLeaving] = useState<AgentView>();
  const { all = [agents.open], owner } = agents;
  const isChat = pathname.startsWith("/chat/") && !agents.isStart;
  const hands = useHands();
  /** While the chat shows how one hands work to another, both say so. */
  const handing = ({ id = "" }: AgentView) => {
    const by = hands.to.get(id);
    const from = by && all.find((one) => one.id === by);
    if (from) return { says: `Gets a card from ${from.name}` };
    return hands.from.has(id) ? { says: "Hands work on" } : undefined;
  };
  const run = (act: Promise<unknown>) => {
    setFailed(false);
    act.catch(() => setFailed(true));
  };
  const remove = ({ id }: AgentView) => {
    setLeaving(undefined);
    if (!id) return;
    // Its conversation goes on with the main agent, which is not what the person had open.
    const open = isChat && agents.open.id === id;
    run(agents.remove(id).then(() => (open ? begin() : undefined)));
  };
  return (
    <>
      <Head to="/agents" name="Agents" add="New agent" />
      <ul className="side-list" aria-label="Agents">
        {all.map((agent) => {
          const state = stateOf(agent);
          return (
            <AgentRow
              key={agent.id ?? "main"}
              agent={agent}
              pose={poseOf(agent, state, frame)}
              line={
                handing(agent) ??
                lineOf(agent, state, frame, (one) => {
                  const chat = chats?.find(({ id }) => id === one.conversationId);
                  return chat ? owner(chat.agent) === agent.id : one.agent === agent.name;
                })
              }
              gets={hands.to.has(agent.id ?? "")}
              on={isChat && agent.id === agents.open.id}
              onPick={() => talkTo(agent)}
              onTurn={() => run(agent.change({ state: agent.off ? "idle" : "paused" }))}
              onRemove={() => setLeaving(agent)}
            />
          );
        })}
        {failed && (
          <li className="error side-error" role="alert">
            Could not save. Try again.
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
  /** How its picture looks. */
  pose: AgentState;
  line: ReturnType<typeof lineOf>;
  on: boolean;
  /** It is given a card: it nods. */
  gets: boolean;
  onPick: () => void;
  onTurn: () => void;
  onRemove: () => void;
}) {
  const { agent, pose, line } = props;
  useEffect(() => preload(agent.character), [agent.character]);
  const row = (
    <button
      type="button"
      className="side-row"
      aria-current={props.on || undefined}
      onClick={props.onPick}
    >
      <Stamp
        agent={agent}
        size="xs"
        state={pose}
        className={props.gets ? "side-stamp gets-card" : "side-stamp"}
      />
      <Words name={agent.name} line={line} />
      {line.busy && <Ring size={12} />}
    </button>
  );
  return (
    <li>
      {agent.ready ? (
        // As any Mac list: what can be done with it comes with the right button. Its page has it too.
        <ContextMenu
          label={`More for ${agent.name}`}
          width={160}
          trigger={row}
          items={[
            {
              ...{ id: "turn", name: agent.off ? "Turn on" : "Turn off" },
              ...{ icon: "power" as const, onPick: props.onTurn },
            },
            ...(agent.main
              ? []
              : [
                  {
                    ...{ id: "remove", name: "Remove", icon: "bin" as const },
                    ...{ ruleAbove: true, onPick: props.onRemove },
                  },
                ]),
          ]}
        />
      ) : (
        row
      )}
    </li>
  );
}

/** The space is for a screen reader, which would say the two as one word. */
const Words = (props: { name: string; line: { says: string; loud?: true; bad?: true } }) => (
  <span className="side-words">
    <span className="side-who trunc">{props.name}</span>{" "}
    <span className="side-line trunc" data-loud={props.line.loud} data-bad={props.line.bad}>
      {props.line.says}
    </span>
  </span>
);

/** Past this many, the first five and a way to see the rest: one left over is not hidden behind it. */
const MOST = 6;

function Teammates({ team, person }: { team: readonly TeamMember[]; person: Person }) {
  const navigate = useNavigate();
  const { askedBy } = useShared();
  const [everyone, setEveryone] = useState(false);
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
    <>
      <Head to="/teammates" name="Teammates" add={canInvite ? "Invite a teammate" : undefined} />
      <ul className="side-list" aria-label="Teammates">
        {mates.slice(0, many && !everyone ? MOST - 1 : undefined).map((mate) => {
          const asks = askedBy(mate.id);
          return (
            <li key={mate.id}>
              <button
                type="button"
                className="side-row"
                onClick={() =>
                  void (asks
                    ? navigate({ to: "/shared/$id", params: { id: asks } })
                    : navigate({ to: "/teammates/$id", params: { id: mate.id } }))
                }
              >
                <Face name={mate.name} tone={tone.get(mate.id)} />
                <Words
                  name={mate.name}
                  line={
                    asks
                      ? { says: "Asks your agent", loud: true }
                      : { says: mate.title || ROLE_LABELS[mate.role] }
                  }
                />
              </button>
            </li>
          );
        })}
        {many && (
          <li>
            <button type="button" className="side-all" onClick={() => setEveryone(!everyone)}>
              {everyone ? "View less" : `View ${mates.length - MOST + 1} more`}
            </button>
          </li>
        )}
      </ul>
    </>
  );
}

function You({ person, name }: Pick<SideProps, "person" | "name">) {
  return (
    <Link to="/settings" className="side-you" aria-keyshortcuts="Meta+,">
      <Face name={name} size={30} tone={0} />
      <span className="side-words">
        <span className="side-who trunc">{name}</span>{" "}
        <span className="side-line trunc">{person.organizationName}</span>
      </span>
      <Icon name="settings" size={16} />
      <span className="sr-only"> Settings</span>
    </Link>
  );
}
