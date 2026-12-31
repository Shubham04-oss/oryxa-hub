// The panel on the right: the agent of the open conversation, and one thing about it at a time. Its
// conversations, the Mac's Browser, its computer, what it may do, what its job is and what it can use.
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Tabs } from "@base-ui/react/tabs";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type AgentView, useAgent, useAgents } from "./agents.tsx";
import { UNNAMED } from "./data/agents.ts";
import { isCode } from "./data/auth.ts";
import type { ChatSummary, ReadOlder } from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import { DocumentsPanel } from "./document.tsx";
import { type Draft, useDraft } from "./draft.ts";
import { MacBrowser } from "./mac-browser.tsx";
import { catchFocus, type Panel, type PanelView, useFocusKept, usePanel } from "./panel.tsx";
import { Question } from "./question.tsx";
import type { Unseen } from "./seen.ts";
import { type Day, Sessions } from "./sessions.tsx";
import { Tools } from "./tools.tsx";
import {
  type AgentState,
  Button,
  Icon,
  IconButton,
  type IconName,
  inView,
  Mascot,
  Notice,
  NotSaved,
  PanelCard,
  Switch,
} from "./ui.tsx";

const views: Record<PanelView, { name: string; icon: IconName }> = {
  sessions: { name: "Chats", icon: "sessions" },
  documents: { name: "Documents", icon: "page" },
  browser: { name: "Browser", icon: "globe" },
  computer: { name: "Computer", icon: "screen" },
  permission: { name: "Permission", icon: "shield" },
  job: { name: "Job", icon: "job" },
  tools: { name: "Tools", icon: "apps" },
};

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

export function AgentPanel(props: {
  drafts: ReturnType<typeof useAgentDrafts>;
  /** What the open conversation's agent is doing. */
  state: AgentState;
  /** The person's conversations, newest first; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  /** Those of them that ended a turn and were not looked at since. */
  unseen: Unseen;
  /** Reads older ones; unset when there are none. */
  onOlder?: ReadOlder;
  /** The conversation that is open. */
  chatId?: string;
  /** The person's own; this browser's until they give one. */
  timeZone?: string;
}) {
  const agent = useAgent();
  const { all, owner } = useAgents();
  const { onOlder } = props;
  const isTheirs = (chat: ChatSummary) => !all || owner(chat.agent) === agent.id;
  const panel = usePanel();
  const [folded, setFolded] = useState<ReadonlySet<Day>>(new Set());
  const { view, watching } = panel;
  const onComputer = watching && view === "computer";
  // The computer's own buttons go as it falls asleep.
  const bar = useRef<HTMLDivElement>(null);
  const kept = useFocusKept(() => bar.current?.querySelector("button")?.focus());
  const { name, job, instructions } = props.drafts;
  const unsaved = all?.find(({ id = "" }) =>
    [name, job, instructions].some((draft) => draft.elsewhere.includes(id)),
  )?.name;
  // The Mac's menu can hide the panel while the person types in it, and React says nothing of a
  // field that goes away with the keyboard in it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each agent, on the way out; it reads only refs.
  useEffect(
    () => () => {
      for (const draft of [name, job, instructions]) draft.field.onBlur();
    },
    [agent.id],
  );
  return (
    <Tabs.Root value={view} className="panel" render={<aside aria-label={agent.name} />}>
      {!watching && <Face agent={agent} state={props.state} name={name} />}
      <div className={onComputer ? "panel-bar" : "panel-pick"} ref={bar} {...kept}>
        <Switcher />
        {onComputer && <ComputerBar />}
      </div>
      {unsaved && (
        <p className="error panel-unsaved" role="alert">
          {`Could not save what you wrote about ${unsaved}. Pick ${unsaved} to try again.`}
        </p>
      )}
      <Tabs.Panel
        value={view}
        aria-label={views[view].name}
        className="panel-view"
        // Closing them goes back to another view, and takes what was pressed away.
        {...(view === "documents" && kept)}
      >
        {view === "sessions" && (
          <Sessions
            key={agent.id}
            chats={props.chats?.filter(isTheirs)}
            unseen={props.unseen}
            onOlder={onOlder && (() => onOlder(isTheirs))}
            chatId={props.chatId}
            timeZone={props.timeZone}
            folded={folded}
            onFold={(day, fold) =>
              setFolded((was) =>
                fold ? new Set([...was, day]) : new Set([...was].filter((d) => d !== day)),
              )
            }
          />
        )}
        {view === "documents" && <DocumentsPanel timeZone={props.timeZone} />}
        {view === "browser" && <MacBrowser />}
        {view === "computer" && (watching ? <PageSlot /> : <InSmallWindow />)}
        {/* Keyed by whose they are: a question about one agent must not be answered for the next. */}
        {view === "permission" && <Permissions key={agent.id} agent={agent} />}
        {view === "job" && (
          <Job key={agent.id} ready={agent.ready} job={job} instructions={instructions} />
        )}
        {view === "tools" && <Tools />}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function Face(props: { agent: AgentView; state: AgentState; name: Draft }) {
  const { agent, state, name } = props;
  const { justMade } = useAgents();
  const { who } = usePanel();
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
  return (
    <>
      <div className="face">
        <Mascot
          character={agent.character}
          state={state}
          size={84}
          className={`mascot ${state === "Working" ? "nod" : ""}`}
        />
        <IconButton
          label="Rename"
          icon="pencil"
          ref={pencil}
          disabled={!agent.ready}
          onClick={() => (name.held ? name.send() : name.hold(name.text))}
        />
      </div>
      {naming ? (
        <form
          className="face-form"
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
            value={name.text}
            onChange={(event) => name.hold(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              name.hold(undefined);
              pencil.current?.focus();
            }}
            {...name.field}
          />
          {isCode(name.why, "name_taken") ? (
            <span className="error" role="alert">
              Another of your agents has that name.
            </span>
          ) : (
            name.failed && <NotSaved />
          )}
        </form>
      ) : (
        <h2 className="face-name trunc" title={agent.name}>
          {agent.name}
        </h2>
      )}
      <p className="face-state" data-state={state}>
        <span>{state}</span>
        {/* Only the Mac app has the person's own plan to tell our cloud from. */}
        {window.thisMac && who?.answers && state !== "Cannot be reached" && (
          <>
            <span className="face-dot" aria-hidden="true">
              ·
            </span>
            {who.seat === "cloud" && <Icon name="cloud" size={13} />}
            {who.seat === "cloud" ? "Our cloud" : "Your plan"}
          </>
        )}
      </p>
    </>
  );
}

/** One button that says what the panel shows, and opens into one for each thing it can show. */
function Switcher() {
  const { view, pick } = usePanel();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // What was pressed goes away, so the keyboard moves to what took its place.
  const turn = (on: boolean) => {
    flushSync(() => setOpen(on));
    box.current?.querySelector<HTMLElement>(on ? "[aria-selected=true]" : "button")?.focus();
  };
  return (
    <div ref={box}>
      {open ? (
        <Tabs.List
          className="switcher"
          aria-label="What to show"
          onKeyDown={(event) => {
            if (event.key === "Escape") turn(false);
          }}
        >
          {Object.entries(views).map(
            ([id, { name, icon }]) =>
              // An older Mac app has no Browser of its own.
              (id !== "browser" || window.thisMac?.browser) && (
                <Tabs.Tab
                  key={id}
                  value={id}
                  aria-label={name}
                  title={name}
                  onClick={() => {
                    pick(id as PanelView);
                    turn(false);
                  }}
                >
                  <Icon name={icon} />
                </Tabs.Tab>
              ),
          )}
        </Tabs.List>
      ) : (
        <Button
          small
          aria-expanded={false}
          aria-label={`Showing ${views[view].name}. Switch`}
          onClick={() => turn(true)}
        >
          <Icon name={views[view].icon} />
          {views[view].name}
          <span className="switch-more">
            <Icon name="chevron" size={12} />
          </span>
        </Button>
      )}
    </div>
  );
}

/** The computer's name, how to stop it, and the two other places it can be shown in. */
function ComputerBar() {
  const { page, wide, setWide, setPip } = usePanel();
  const [asking, setAsking] = useState(false);
  const stop = page?.stop;
  return (
    <>
      <p className="address trunc">Your cloud computer</p>
      {page && page.state !== "closed" && (
        <>
          <IconButton
            label="Stop the computer"
            icon="power"
            // Not `disabled`, which would drop the keyboard while it stops.
            aria-disabled={!stop || undefined}
            onClick={() => stop && setAsking(true)}
          />
          <IconButton
            label="Small window"
            icon="pip"
            ref={catchFocus}
            onClick={() => setPip(true)}
          />
          <IconButton
            label={wide ? "Back beside the chat" : "Expand"}
            icon={wide ? "shrink" : "expand"}
            onClick={() => setWide(!wide)}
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

/** The computer is drawn here (browser-pane.tsx), which knows who has it. */
function PageSlot() {
  const { setSlot } = usePanel();
  const slot = useCallback((el: HTMLElement | null) => setSlot("browser", el), [setSlot]);
  // It can hold the keyboard itself, where a key presses nothing.
  return (
    <section className="page-slot" aria-label="Your cloud computer" tabIndex={-1} ref={slot} />
  );
}

function InSmallWindow() {
  const { page, setPip } = usePanel();
  const line =
    page?.state === "closed"
      ? "Your computer is asleep."
      : page?.state === "live"
        ? "Your computer is still live there."
        : "It is in the small window.";
  return (
    <PanelCard title="In the small window" line={line}>
      <Button small onClick={() => setPip(false)}>
        Bring it back
      </Button>
    </PanelCard>
  );
}

function Permissions({ agent }: { agent: AgentView }) {
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = useId();
  const change = (next: Parameters<AgentView["change"]>[0]) =>
    agent.change(next).then(
      () => setFailed(false),
      () => setFailed(true),
    );
  const on = !agent.off;
  const mac = document.documentElement.classList.contains("mac-app");
  const choice = (value: AgentView["permission"], label: string, lines: string[]) => (
    <Radio.Root
      value={value}
      className="permission"
      aria-labelledby={`${id}-${value}`}
      aria-describedby={`${id}-${value}-line`}
    >
      <span className="permission-words">
        <span id={`${id}-${value}`}>{label}</span>
        <span id={`${id}-${value}-line`} className="caption">
          {lines.map((line) => (
            <span key={line}>{line} </span>
          ))}
        </span>
      </span>
      <span className="permission-tick">
        <Icon name="check" size={12} />
      </span>
    </Radio.Root>
  );
  return (
    <>
      <h3 id={id}>Before it changes something</h3>
      <RadioGroup
        className="permissions"
        aria-labelledby={id}
        disabled={!agent.ready}
        value={agent.ready ? agent.permission : null}
        // More freedom is asked about first; less is given at once.
        onValueChange={(value) =>
          value === "do_anything" ? setAsking(true) : void change({ permission: "ask" })
        }
      >
        {choice("ask", "Ask me first", ["It waits for your yes."])}
        {choice("do_anything", "Do anything", [
          "It acts without asking you.",
          ...(mac ? ["On this Mac it still asks before leaving its folder."] : []),
        ])}
      </RadioGroup>
      {agent.ready && (
        <div className="on-off">
          <span className="on-off-says trunc">{`${agent.name} is ${on ? "on" : "off"}`}</span>
          <Switch
            label={agent.name}
            on={on}
            onChange={(turnOn) => void change({ state: turnOn ? "idle" : "paused" })}
          />
        </div>
      )}
      {failed && (
        <p className="panel-line">
          <NotSaved />
        </p>
      )}
      {asking && (
        <Question
          title="Let it do anything?"
          line="It will make changes without asking you first."
          no="Keep asking"
          yes="Allow"
          onNo={() => setAsking(false)}
          onYes={() => {
            setAsking(false);
            void change({ permission: "do_anything" });
          }}
        />
      )}
    </>
  );
}

function Job(props: { ready: boolean; job: Draft; instructions: Draft }) {
  const { ready, job, instructions } = props;
  // Closed until the hub has said what is there: a box that only looks empty would be typed over.
  const field = (draft: Draft) => ({
    disabled: !ready,
    value: draft.text,
    onChange: (event: { target: { value: string } }) => draft.type(event.target.value),
    ...draft.field,
  });
  return (
    <>
      <label className="job">
        Job
        <input placeholder="In a few words" maxLength={500} {...field(job)} />
      </label>
      <label className="job">
        Instructions
        <textarea
          spellCheck
          rows={6}
          placeholder="How you like things done"
          maxLength={20_000}
          {...field(instructions)}
        />
      </label>
      {job.failed || instructions.failed ? (
        <Notice
          role="alert"
          ref={inView}
          loud={{
            label: "Try again",
            onPick: () => {
              job.send();
              instructions.send();
            },
          }}
        >
          Could not save.
        </Notice>
      ) : (
        <p className="panel-line caption">A change holds from your next message.</p>
      )}
    </>
  );
}
