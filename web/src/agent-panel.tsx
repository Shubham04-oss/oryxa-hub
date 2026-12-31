// The agent of the open conversation, on the sheet beside its chat, and the computer that it works on; and
// what each agent is doing, as every place says it.
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useLocation } from "@tanstack/react-router";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { type AgentView, useAgent, useAgents } from "./agents.tsx";
import { UNNAMED } from "./data/agents.ts";
import { isCode } from "./data/auth.ts";
import type { ChatSummary } from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import { soonest } from "./data/schedules.ts";
import { loadMyUsage } from "./data/usage.ts";
import { type Draft, useDraft } from "./draft.ts";
import { Popover } from "./menu.tsx";
import { catchFocus, type Panel, ToolSheet, usePanel, useSlot } from "./panel.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { TurnStamp } from "./parts/stamp.tsx";
import { Question } from "./question.tsx";
import type { Unseen } from "./seen.ts";
import { useTabs } from "./tabs.tsx";
import { isIdle, nameOf, Paper, showFirst, useSchedules, useWhose, whenWords } from "./times.tsx";
import { Kit } from "./tools.tsx";
import {
  type AgentState,
  Button,
  Icon,
  IconButton,
  inView,
  Notice,
  Switch,
  useLoad,
  Wrong,
} from "./ui.tsx";

/** What an agent is doing. When two are true, the one that the person has to know of. */
export function stateOf(
  agent: AgentView,
  /** False when the hub did not answer. */
  reachable: boolean,
  doing: Panel["doing"] | "finished",
): AgentState {
  if (!reachable) return "Cannot be reached";
  // Before all else the hub says, as only the person can go on with it: one that is off waits too.
  if (doing === "waiting") return "Needs you";
  if (agent.state === "unreachable") return "Cannot be reached";
  if (agent.state === "paused") return "Off";
  if (doing === "working" || agent.state === "working") return "Working";
  if (doing === "failed") return "Did not work";
  return doing === "finished" ? "Finished" : "Idle";
}

/** `stateOf` for each of the person's agents, from all that this page knows: the rows and the panel ask it. */
export function useAgentStates(props: {
  reachable: boolean;
  waiting: Frame["waiting"];
  working: Frame["working"];
  unseen: Unseen;
  chats?: readonly ChatSummary[];
}): (agent: AgentView) => AgentState {
  const { reachable, waiting = [], working = [], unseen, chats } = props;
  const { all, open, of, owner } = useAgents();
  const { chat, doing, page } = usePanel();
  const asks = new Set(
    waiting.flatMap(({ conversationId, agent: name }) => {
      // The open chat hears of an answer before the hub is asked again.
      if (doing && conversationId === chat) return [];
      const listed = chats?.find(({ id }) => id === conversationId);
      // One in no chat, as from Slack, is the main one's.
      if (listed || !conversationId) return [owner(listed?.agent)];
      // An older chat than the list has. The Inbox still counts what two could have asked.
      const called = all?.filter((agent) => agent.name === name) ?? [];
      return called.length === 1 ? [called[0].id] : [];
    }),
  );
  const busy = new Set(
    // The open chat hears of its end first too.
    working.flatMap((one) => (doing && one.conversationId === chat ? [] : [owner(one.agent)])),
  );
  const here = chat ? of(chat) : open;
  return (agent) => {
    const itself = agent.id === here.id ? doing : undefined;
    const waits = asks.has(agent.id) || (agent.id === here.id && page?.mine);
    const works = busy.has(agent.id) ? "working" : itself;
    const does = waits ? "waiting" : works;
    if (does && does !== "idle") return stateOf(agent, reachable, does);
    // Last of all, what ended in a chat that they have not looked at.
    const ended = unseen.filter((one) => owner(one.agent) === agent.id);
    const how = ended.some(({ failed }) => failed) ? "failed" : "finished";
    return stateOf(agent, reachable, ended.length ? how : does);
  };
}

/** What the person has typed about each agent. The frame holds it, so it outlives a closed panel. */
export function useAgentDrafts() {
  const agent = useAgent();
  const of = agent.id ?? "";
  return {
    name: useDraft(of, agent.named ? agent.name : "", (text) =>
      // The hub always has a name.
      agent.change({ name: text.trim() || UNNAMED[agent.main ? "main" : "specialist"] }),
    ),
    job: useDraft(of, agent.job, (text) => agent.change({ job: text })),
    instructions: useDraft(of, agent.instructions, (text) => agent.change({ instructions: text })),
  };
}

/** The agent of the open chat: who it is, who answers, what it may do, what comes up and its job. */
export function AgentTool(props: {
  drafts: ReturnType<typeof useAgentDrafts>;
  /** What the open conversation's agent is doing. */
  state: AgentState;
}) {
  const agent = useAgent();
  const { all } = useAgents();
  const seat = useSlot("seat");
  const removal = useRemoval();
  const { name, job, instructions } = props.drafts;
  /** What did not save: whether it is on, or what it may do. */
  const [failed, setFailed] = useState<string>();
  const change = (next: Parameters<AgentView["change"]>[0]) =>
    agent.change(next).then(
      () => setFailed(undefined),
      () => setFailed(agent.id),
    );
  const unsaved = all?.find(({ id = "" }) =>
    [name, job, instructions].some((draft) => draft.elsewhere.includes(id)),
  )?.name;
  // The Mac's menu can close it while the person types in it, and React says nothing of a field that
  // goes away with the keyboard in it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each agent, on the way out; it reads only refs.
  useEffect(
    () => () => {
      for (const draft of [name, job, instructions]) draft.field.onBlur();
    },
    [agent.id],
  );
  return (
    <ToolSheet title="Your agent">
      <aside className="agent-page" aria-label={agent.name}>
        {unsaved && (
          <Wrong>
            {`Could not save what you wrote about ${unsaved}. Pick ${unsaved} to try again.`}
          </Wrong>
        )}
        {/* Keyed by whose they are: a question about one agent must not be answered for the next. */}
        <Who key={`who ${agent.id}`} agent={agent} state={props.state} name={name}>
          {agent.ready && (
            <Switch
              large
              label={`${agent.name} is ${agent.off ? "off" : "on"}`}
              on={!agent.off}
              onChange={(on) => void change({ state: on ? "idle" : "paused" })}
            />
          )}
        </Who>
        <div className="agent-tiles">
          {/* The open chat draws who answers here, as it knows (pages/chat.tsx). */}
          <div className="agent-seat" ref={seat} />
          <Rule
            key={`may ${agent.id}`}
            agent={agent}
            onPick={(permission) => change({ permission })}
          />
        </div>
        {failed !== undefined && failed === agent.id && <Wrong>Could not save. Try again.</Wrong>}
        <ComingUp agent={agent} />
        <Kit name={agent.name} />
        <Job key={agent.id} agent={agent} job={job} instructions={instructions} />
        {agent.ready && !agent.main && (
          <div className="agent-foot">
            <Button kind="danger-quiet" size={32} onClick={() => removal.ask(agent)}>
              Remove <span className="cut">{agent.name}</span>
            </Button>
            {removal.failed && <Wrong>Could not remove it. Try again.</Wrong>}
          </div>
        )}
        {removal.question}
      </aside>
    </ToolSheet>
  );
}

/** Asks before one is removed, and leaves its chat where that was open. */
export function useRemoval() {
  const { all, open, isStart, remove } = useAgents();
  const { begin } = useTabs();
  const { pathname } = useLocation();
  const [leaving, setLeaving] = useState<AgentView>();
  const [failed, setFailed] = useState(false);
  const go = ({ id }: AgentView) => {
    setLeaving(undefined);
    if (!id) return;
    // Its conversation goes on with the main agent, which is not what the person had open.
    const isOpen = pathname.startsWith("/chat/") && !isStart && open.id === id;
    remove(id).then(
      () => (isOpen ? begin() : undefined),
      () => setFailed(true),
    );
  };
  return {
    failed,
    ask: (agent: AgentView) => {
      setFailed(false);
      setLeaving(agent);
    },
    question: leaving && (
      <Question
        title={`Remove ${leaving.name}?`}
        facts={[
          ["Now", "It stops, and leaves your list."],
          ["Stays", `Its chats. ${all?.find(({ main }) => main)?.name} goes on with them.`],
        ]}
        no="Keep it"
        yes="Remove"
        danger
        onNo={() => setLeaving(undefined)}
        onYes={() => go(leaving)}
      />
    ),
  };
}

/** The person's computer in the cloud. browser-pane.tsx draws it here, and knows who has it. */
export function ComputerTool() {
  const slot = useSlot("browser");
  return (
    <ToolSheet title="Cloud computer" acts={<ComputerActs />}>
      {/* It can hold the keyboard itself, where a key presses nothing. */}
      <section className="page-slot" aria-label="Your cloud computer" tabIndex={-1} ref={slot} />
    </ToolSheet>
  );
}

/** Its state after what it is for: "Chief of staff, ready". */
const STATES: Record<AgentState, string> = {
  Idle: "ready",
  Finished: "ready",
  Working: "working",
  "Needs you": "needs you",
  Off: "off",
  "Did not work": "did not work",
  "Cannot be reached": "cannot be reached",
};

const MOST_LED = 5;
const list = new Intl.ListFormat("en-GB");
const ledBy = (names: readonly string[]) =>
  list.format(
    names.length > MOST_LED
      ? [...names.slice(0, MOST_LED - 1), `${names.length - MOST_LED + 1} more`]
      : names,
  );

/** Its stamp, which turns over, its name and how it is doing. */
function Who(props: { agent: AgentView; state: AgentState; name: Draft; children: ReactNode }) {
  const { agent, state, name } = props;
  const { all, justMade } = useAgents();
  const [turned, setTurned] = useState(false);
  const [usage] = useLoad(loadMyUsage);
  const pencil = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // A new one has no name to show, so it asks for one.
  const naming = name.held || (agent.ready && !agent.main && !agent.named);
  // The keyboard goes there when the person asked: with the pencil, or by making a new one.
  useEffect(() => {
    if (!name.held && justMade.current !== agent.id) return;
    justMade.current = undefined;
    field.current?.focus();
  }, [name.held, agent.id, justMade]);
  const rename = () => (name.held ? name.send() : name.hold(name.text));

  // An older hub does not say on which days it worked.
  const days = usage.state === "ready" ? usage.data.agents[agent.id ?? ""] : undefined;
  const worked = days?.filter(Boolean).length;
  const others = all?.filter(({ main }) => !main).map((one) => one.name) ?? [];
  const back = [
    ...(days
      ? [worked ? `Worked on ${worked} of the last 7 days` : "Has not worked this week"]
      : []),
    ...(agent.main && others.length ? [`Leads ${ledBy(others)}`] : []),
  ];
  const at = all?.findIndex(({ id }) => id === agent.id) ?? 0;
  const isBad = state === "Did not work" || state === "Cannot be reached";
  const wrong = isCode(name.why, "name_taken")
    ? "Another of your agents has that name."
    : name.failed && "Could not save. Try again.";
  const role = agent.main ? "Chief of staff" : agent.job;
  return (
    <header className="agent-who">
      <TurnStamp
        agent={agent}
        state={state}
        number={Math.max(0, at) + 1}
        days={days}
        turned={turned}
        label={turned ? "Turn the stamp to its front" : "Turn the stamp over"}
        onTurn={setTurned}
      />
      <div className="agent-says">
        <div className="agent-name">
          {naming ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                // Leaving the field is what saves it.
                pencil.current?.focus();
              }}
            >
              <input
                ref={field}
                aria-label="Name"
                placeholder={agent.main ? "Your agent" : "Name it"}
                maxLength={40}
                autoComplete="off"
                value={name.text}
                onChange={(event) => name.hold(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  // Nothing else closes with it.
                  event.preventDefault();
                  name.hold(undefined);
                  pencil.current?.focus();
                }}
                {...name.field}
              />
            </form>
          ) : (
            // biome-ignore lint/a11y/useKeyWithClickEvents: for the pointer; the keyboard has the pencil.
            <h2 className="cut" onClick={agent.ready ? rename : undefined}>
              {agent.name}
            </h2>
          )}
          <IconButton
            label="Rename"
            icon="pencil"
            size={28}
            iconSize={14}
            tip="bottom"
            ref={pencil}
            disabled={!agent.ready}
            onClick={rename}
          />
        </div>
        {wrong ? (
          <Wrong>{wrong}</Wrong>
        ) : (
          <p className="agent-state" data-bad={isBad || undefined}>
            {role && <span className="cut">{role}</span>}
            <span>{role ? `, ${STATES[state]}` : STATES[state]}</span>
          </p>
        )}
        {turned && back.length > 0 && (
          <ul className="agent-back rise-in">
            {back.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </div>
      {props.children}
    </header>
  );
}

/** How to stop it, and the small window over the chat that it can be shown in. */
function ComputerActs() {
  const { page, setPip } = usePanel();
  const [asking, setAsking] = useState(false);
  const stop = page?.stop;
  return (
    <>
      {page && page.state !== "closed" && (
        <>
          <IconButton
            label="Stop the computer"
            icon="power"
            iconSize={14}
            tip="bottom"
            // Not `disabled`, which would drop the keyboard while it stops.
            aria-disabled={!stop || undefined}
            onClick={() => stop && setAsking(true)}
          />
          <IconButton
            label="Small window"
            icon="pip"
            iconSize={15}
            pen={2}
            tip="bottom"
            ref={catchFocus}
            onClick={() => setPip(true)}
          />
        </>
      )}
      {asking && (
        <Question
          title="Stop the computer?"
          line="Whatever runs on it ends. Your files are kept, but some sites may ask you to sign in again. Your agent can wake it again."
          no="Keep it on"
          yes="Stop"
          onNo={() => setAsking(false)}
          onYes={() => {
            setAsking(false);
            stop?.();
          }}
        />
      )}
    </>
  );
}

/** One of the two quick settings under its name: what is picked, and more of it once pressed. */
export function Tile(
  props: ComponentProps<"button"> & { icon: ReactElement; name: string; line: string },
) {
  const { icon, name, line, ...button } = props;
  return (
    <button type="button" {...button} className="tile">
      <span className="tile-icon">{icon}</span>
      <span className="tile-says">
        <span className="cut">{name}</span>
        <span className="cut">{line}</span>
      </span>
      <Icon name="up-down" size={13} pen={2} />
    </button>
  );
}

const BEFORE = "Before it changes something";

/** Whether it asks before it changes something. More freedom is asked about first; less is given at once. */
function Rule({
  agent,
  onPick,
}: {
  agent: AgentView;
  onPick: (may: AgentView["permission"]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const { ready, permission } = agent;
  const isFree = permission === "do_anything";
  const mac = document.documentElement.classList.contains("mac-app");
  const pick = (may: AgentView["permission"]) => {
    if (may === "do_anything" && !isFree) return setAsking(true);
    setOpen(false);
    if (may !== permission) onPick(may);
  };
  const says = isFree
    ? { name: "Does anything", line: "Without asking you" }
    : { name: "Asks you first", line: "Waits for your yes" };
  const choice = (may: AgentView["permission"], name: string, line: string) => (
    // The one that is picked closes it too, as in any menu.
    <Radio.Root
      value={may}
      className="rule"
      aria-label={name}
      onClick={() => may === permission && pick(may)}
    >
      <span>
        <span>{name}</span>
        <span>{line}</span>
      </span>
      <Radio.Indicator>
        <Icon name="check" size={15} pen={2.6} />
      </Radio.Indicator>
    </Radio.Root>
  );
  return (
    <Popover
      label={BEFORE}
      width={300}
      align="end"
      open={open}
      onOpenChange={(isOpen) => {
        setOpen(isOpen);
        if (isOpen) setAsking(false);
      }}
      trigger={
        <Tile
          icon={<Icon name={isFree ? "bolt" : "guard"} size={18} pen={1.8} />}
          // It claims nothing before the hub has answered.
          {...(ready ? says : { name: BEFORE, line: "" })}
          aria-label={ready ? `${BEFORE}: ${says.name}` : BEFORE}
          disabled={!ready}
        />
      }
    >
      {asking ? (
        <div className="rule-sure">
          <h4>Let {agent.name} do anything?</h4>
          <p>
            It will make changes without asking you first.
            {mac && " On this Mac it still asks before it leaves its folder."}
          </p>
          <div>
            <Button kind="quiet" size={32} ref={catchFocus} onClick={() => setOpen(false)}>
              Keep asking
            </Button>
            <Button
              kind="do"
              size={32}
              onClick={() => {
                setOpen(false);
                onPick("do_anything");
              }}
            >
              Allow
            </Button>
          </div>
        </div>
      ) : (
        <RadioGroup className="rules" aria-label={BEFORE} value={permission} onValueChange={pick}>
          {choice("ask", "Ask me first", "It waits for your yes")}
          {choice("do_anything", "Do anything", "It acts without asking you")}
        </RadioGroup>
      )}
    </Popover>
  );
}

/** The next that comes by itself and is its own, and the way to all of them. */
function ComingUp({ agent }: { agent: AgentView }) {
  const [load, retry] = useSchedules();
  const { show } = usePanel();
  const whose = useWhose();
  // An older hub has none.
  if (load.state === "not-available") return null;
  const { clock = true, schedules = [] } = load.state === "ready" ? load.data : {};
  const comes = soonest(schedules).filter(
    (one) => whose(one)?.id === agent.id && !isIdle(one, agent),
  );
  const [next] = clock ? comes : [];
  const more = comes.length - 1;
  const words = next
    ? [nameOf(next), `${whenWords(next)}${more > 0 ? `, and ${more} more` : ""}`]
    : !clock
      ? ["Nothing comes yet", "The clock of your hub is not switched on"]
      : [
          agent.off ? `Nothing while ${agent.name} is off` : "Nothing yet",
          "Reminders and routines",
        ];
  return (
    <section aria-label="Coming up">
      <div className="agent-head">
        <h3>Coming up</h3>
      </div>
      {load.state === "unreachable" ? (
        <Notice role="alert" loud={{ label: "Try again", onPick: retry }}>
          Could not load what comes up.
        </Notice>
      ) : (
        <button
          type="button"
          className="agent-next"
          aria-label={`${words.join(", ")}. Open reminders and routines`}
          aria-busy={load.state === "loading" || undefined}
          onClick={() => {
            if (next) showFirst(next);
            show("times");
          }}
        >
          {load.state === "ready" && (
            <>
              {next ? (
                <Paper kind={next.kind} text={next.text} agent={agent} />
              ) : (
                <Drawing name="clock" size={34} pen={1.6} />
              )}
              <span className="agent-next-says">
                {words.map((line) => (
                  <span key={line} className="cut">
                    {line}
                  </span>
                ))}
              </span>
              <Icon name="forward" size={14} pen={2.2} />
            </>
          )}
        </button>
      )}
    </section>
  );
}

/** What it is for, in words, and edited where they stand. It saves as they go. */
function Job(props: { agent: AgentView; job: Draft; instructions: Draft }) {
  const { agent, job, instructions } = props;
  const drafts = [job, instructions];
  const [open, setOpen] = useState(false);
  /** As it was before the person began, for Cancel: it may have been saved over since. */
  const before = useRef([agent.job, agent.instructions]);
  const field = useRef<HTMLInputElement>(null);
  // What did not save is there again with its field, so that nothing is lost.
  const editing = open || drafts.some(({ held }) => held);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  /** Leaving a field is what saves it. */
  const leave = () => {
    for (const draft of drafts) draft.field.onBlur();
    setOpen(false);
  };
  const says = agent.job.trim();
  return (
    <section aria-label="Job">
      <div className="agent-head">
        <h3>Job</h3>
        {!editing && (
          <Button
            kind="bare"
            className="agent-edit"
            disabled={!agent.ready}
            ref={catchFocus}
            onClick={() => {
              before.current = [agent.job, agent.instructions];
              setOpen(true);
            }}
          >
            Edit
          </Button>
        )}
      </div>
      {editing ? (
        <form
          className="agent-write"
          onSubmit={(event) => {
            event.preventDefault();
            leave();
          }}
        >
          <input
            ref={field}
            className="field"
            aria-label="Job"
            placeholder="In a few words"
            maxLength={500}
            autoComplete="off"
            value={job.text}
            onChange={(event) => job.type(event.target.value)}
            {...job.field}
          />
          <textarea
            className="field"
            aria-label="How it should work"
            spellCheck
            rows={3}
            placeholder="How you like things done"
            maxLength={20_000}
            value={instructions.text}
            onChange={(event) => instructions.type(event.target.value)}
            {...instructions.field}
          />
          {drafts.some((draft) => draft.failed) && (
            <Notice
              role="alert"
              ref={inView}
              loud={{
                label: "Try again",
                onPick: () => {
                  for (const draft of drafts) draft.send();
                },
              }}
            >
              Could not save.
            </Notice>
          )}
          <div className="agent-acts">
            <p>A change holds from your next message.</p>
            <Button
              kind="quiet"
              size={32}
              onClick={() => {
                drafts.forEach((draft, i) => {
                  draft.hold(before.current[i]);
                });
                leave();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" kind="do" size={32}>
              Save
            </Button>
          </div>
        </form>
      ) : (
        agent.ready && (
          <p className="agent-job selectable">
            {says && <strong>{/[.!?…]$/.test(says) ? says : `${says}.`}</strong>}{" "}
            {agent.instructions.trim()}
            {!says &&
              !agent.instructions.trim() &&
              `Nothing yet. Say what ${agent.name} looks after.`}
          </p>
        )
      )}
    </section>
  );
}
