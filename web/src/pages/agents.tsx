// The person's agents: their stamps, a sentence about the picked one over the box that writes to it, and on
// the right what it works on, what it may do, how it works and its switch. A new one is a card to fill in.
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { type AgentView, useAgents } from "../agents.tsx";
import { useSession } from "../auth.tsx";
import { UNNAMED } from "../data/agents.ts";
import { isCode } from "../data/auth.ts";
import { type ChatSummary, stopChat } from "../data/chats.ts";
import type { Frame } from "../data/frame.ts";
import { loadInbox, type OpenItem } from "../data/inbox.ts";
import { stopJob } from "../data/jobs.ts";
import { BesideSheet, Desk, DeskHead } from "../desk.tsx";
import { LiveScreen } from "../live-screen.tsx";
import { type Now, useNow } from "../now.ts";
import { useFocusKept, usePanel, usePlan } from "../panel.tsx";
import { Post } from "../parts/cards.tsx";
import { Segments } from "../parts/controls.tsx";
import { Stamp, StampPlace } from "../parts/stamp.tsx";
import { say } from "../parts/toast.tsx";
import { iconOf, Pile, type PileCard } from "../pile.tsx";
import { Question } from "../question.tsx";
import { type AgentState, Button, Icon, Wrong } from "../ui.tsx";
import { useUnsent } from "../unsent.ts";
import { Sentence, toWords, WhoRow, type Word } from "../who.tsx";
import { inWords, quoted, short, upper } from "../words.ts";
import { ToAgent } from "../write-to.tsx";

type Work = NonNullable<Frame["working"]>[number];

/** The words of a job inside a sentence, small where they are no name; unset for one that is a sentence itself. */
export function jobIn(job: string): string | undefined {
  const words = job.trim().replace(/\.$/, "");
  const isShort = words.length <= 32 && words.split(/\s+/).length <= 3;
  if (!isShort || !/^[\p{L}\d][\p{L}\d\s&,'’/-]*$/u.test(words)) return undefined;
  // "LinkedIn" and "SEO" stay as they are.
  return words.replace(/^\p{Lu}(?=\p{Ll}+(?:\P{L}|$))/u, (first) => first.toLowerCase());
}

/** What the sentence about an agent is made of: only what the hub has said. */
export type AgentFacts = {
  /** What the main one is called, in the middle of a sentence. */
  main: string;
  /** There is no other. */
  isAlone: boolean;
  /** Nothing has been said to it yet. */
  isNew: boolean;
  works?: Work;
  /** What it asks the person, and what kinds. */
  asks: readonly ("approval" | "question")[];
  /** Shows the cards or puts them away; to what it asks; the card to fill in for this one. */
  onCards(): void;
  onAsks(): void;
  onChange(): void;
};

export function aboutAgent(agent: AgentView, facts: AgentFacts): Word[] {
  const { main, works, asks } = facts;
  const name = short(agent.name);
  const it: Word = { says: name, onPick: facts.onCards };
  if (agent.off)
    return [
      it,
      { says: " is off. " },
      {
        says: agent.main
          ? "Nobody answers you until you turn it on."
          : `${upper(main)} does its work for now.`,
        quiet: true,
      },
    ];
  if (agent.main && facts.isAlone)
    return [
      { says: `${name} does all of it for now. ` },
      { says: "When one job grows, give it ", quiet: true },
      { says: "an agent of its own.", quiet: true, onPick: facts.onCards },
    ];
  if (agent.main)
    return [
      it,
      { says: " is your chief of staff. " },
      {
        says: "It answers at once, hands out the long work, and tells you what matters.",
        quiet: true,
      },
    ];
  const job = jobIn(agent.job);
  const now = whatNow(facts);
  if (facts.isNew && !now)
    return [
      it,
      { says: " is ready. " },
      agent.job.trim()
        ? {
            says: `${upper(main)} hands it ${job ? `the ${job}` : "that"} work from now on.`,
            quiet: true,
          }
        : { says: "It has no job yet.", quiet: true, onPick: facts.onChange },
    ];
  return [
    it,
    ...(job
      ? [{ says: ` looks after your ${job}. ` }]
      : agent.job.trim()
        ? [{ says: ` does one job: ${quoted(agent.job)}. ` }]
        : [{ says: " has no job yet. " }]),
    ...(now ?? (works || asks.length ? [] : [{ says: "It is ready.", quiet: true }])),
  ];
}

/** What goes on with it at this moment; unset when nothing does. */
function whatNow({ works, asks, onAsks }: AgentFacts): Word[] | undefined {
  if (asks.length) {
    const isYes = asks.every((kind) => kind === "approval");
    const isAnswer = asks.every((kind) => kind === "question");
    const many = asks.length > 1;
    return [
      {
        says: `${upper(inWords(asks.length))} thing${many ? "s" : ""}`,
        quiet: true,
        onPick: onAsks,
      },
      {
        says: ` ${many ? "wait" : "waits"} for ${isYes ? "your yes" : isAnswer ? "your answer" : "you"}.`,
        quiet: true,
      },
    ];
  }
  if (!works) return undefined;
  const { title, progress } = works;
  const far = progress && `${progress.done} of ${progress.of}`;
  return [
    {
      says: title
        ? `${quoted(title)} is ${far ? `at ${far}` : "under way"}.`
        : far
          ? `It is at ${far}.`
          : "It is at work now.",
      quiet: true,
    },
  ];
}

/** What of all this is about that agent. */
function factsOf(
  agent: AgentView,
  { frame, chats }: Pick<Now, "frame" | "chats">,
  owner: (agent?: string) => string | undefined,
) {
  const mine = (one: { agent: string; conversationId: string | null }) => {
    const chat = chats?.find(({ id }) => id === one.conversationId);
    return chat ? owner(chat.agent) === agent.id : one.agent === agent.name;
  };
  return {
    works: frame?.working?.filter((one) => owner(one.agent) === agent.id) ?? [],
    waits: frame?.waiting?.filter(mine) ?? [],
    ended: frame?.unseen?.filter((one) => owner(one.agent) === agent.id) ?? [],
    isNew: !!chats && !chats.some((chat) => owner(chat.agent) === agent.id),
  };
}
type Facts = ReturnType<typeof factsOf>;

/** `id` is whose page it is, and `isNew` that the card to add one is open. */
export function AgentsPage({ id, isNew }: { id?: string; isNew?: boolean }) {
  const { all, open, owner, justMade, remove } = useAgents();
  const now = useNow();
  const navigate = useNavigate();
  // Where there is room for one column the cards take the place of the words: nobody should find that done.
  const isNarrow = !!usePlan()?.desk?.one;
  const starts = (id?: string) => ({
    // One that was just made is introduced first.
    ...{ of: id, out: !!id && !isNarrow && justMade.current !== id, at: "" },
  });
  const [cards, setCards] = useState(() => starts(id));
  if (cards.of !== id) setCards(starts(id));
  const [doing, setDoing] = useState<"change" | "remove">();
  const [idea, setIdea] = useState<Partial<Filled>>();

  const one = all?.find((agent) => agent.id === id) ?? all?.[0];
  const main = all?.find((agent) => agent.main);
  const mainName = main?.name ?? "your agent";
  const isAlone = all?.length === 1;
  const facts = one && factsOf(one, now, owner);
  const isChanging = doing === "change" && !isNew && !!one;
  const { out } = cards;
  const kept = useFocusKept(toWords);

  const show = (out: boolean, at = "") => {
    setDoing(undefined);
    setCards({ of: id, out, at });
  };
  const goTo = (next: string) => {
    setDoing(undefined);
    void navigate({ to: "/agents/$id", params: { id: next }, replace: !!id });
  };
  const make = (idea?: Partial<Filled>) => {
    setIdea(idea);
    setDoing(undefined);
    void navigate({ to: "/agents", search: { new: true } });
  };
  const turn = (agent: AgentView) =>
    void saved(agent.change({ state: agent.off ? "idle" : "paused" }));
  const removeIt = (agent: AgentView) =>
    void remove(agent.id ?? "").then(
      () => {
        setDoing(undefined);
        void navigate({ to: "/agents", replace: true });
      },
      () => say(`Could not remove ${agent.name}. Try again.`),
    );

  const words = isNew
    ? NEW(mainName)
    : isChanging
      ? [
          { says: `${short(one.name)}, your way. ` },
          { says: "What you change here counts from the next job on.", quiet: true },
        ]
      : one &&
        aboutAgent(one, {
          ...{ main: mainName, isAlone, isNew: !!facts?.isNew },
          works: facts?.works[0],
          asks: facts?.waits.map(({ kind }) => kind) ?? [],
          onCards: () => show(!out),
          onAsks: () => void navigate({ to: "/inbox" }),
          onChange: () => setDoing("change"),
        });
  return (
    <>
      <Desk
        head={
          <DeskHead
            title="Agents"
            acts={
              <button type="button" className="desk-act" onClick={() => make()}>
                <Icon name="plus" size={14} pen={2} />
                New agent
              </button>
            }
          />
        }
        box={one && <ToAgent key={one.id} agent={one} />}
        beside={
          isNew || isChanging
            ? {
                ...{ label: "An agent", faces: true, beside: "sheet" },
                children: (
                  <BesideSheet>
                    <div {...kept}>
                      <Fill
                        key={isNew ? "new" : one?.id}
                        agent={isNew ? undefined : one}
                        idea={idea}
                        onClose={() =>
                          isNew ? void navigate({ to: "/agents" }) : show(true, "how")
                        }
                        onMade={goTo}
                      />
                    </div>
                  </BesideSheet>
                ),
              }
            : undefined
        }
      >
        {all && one ? (
          <>
            <WhoRow
              all={all.map((agent) => ({
                ...{ id: agent.id ?? "", name: agent.name },
                picture: <Stamp agent={agent} size="s" state={agent.off ? "Off" : "Idle"} />,
                items: [
                  {
                    ...{
                      id: "turn",
                      name: agent.off ? "Turn on" : "Turn off",
                      icon: "power" as const,
                    },
                    onPick: () => turn(agent),
                  },
                  ...(agent.main
                    ? []
                    : [
                        {
                          ...{
                            id: "remove",
                            name: "Remove",
                            icon: "bin" as const,
                            ruleAbove: true,
                          },
                          onPick: () => {
                            if (agent.id !== id) goTo(agent.id ?? "");
                            setCards({ of: agent.id, out: true, at: "power" });
                            setDoing("remove");
                          },
                        },
                      ]),
                ],
              }))}
              picked={one.id}
              // The same one again puts its cards away.
              onPick={(next) => (next === one.id && !isNew ? show(!out) : goTo(next))}
              add={
                isAlone
                  ? {
                      ...{ id: "new", name: "New", onPick: () => make() },
                      picture: (
                        <StampPlace size="s">
                          <Icon name="plus" size={16} pen={2} />
                        </StampPlace>
                      ),
                    }
                  : undefined
              }
              rest={(more) => <StampPlace size="s">{more}</StampPlace>}
            />
            <Sentence words={words ?? []} />
          </>
        ) : (
          <Sentence
            words={
              open.state === "unreachable"
                ? [
                    { says: "Your agents are out of reach. " },
                    { says: "This page has them as soon as the hub answers.", quiet: true },
                  ]
                : []
            }
          />
        )}
      </Desk>
      {one && facts && !isNew && !isChanging && (
        <Cards
          {...{ agent: one, facts, out, at: cards.at }}
          hasIdeas={isAlone && one.main && !one.off}
          isLeaving={doing === "remove"}
          onAt={(at) => setCards({ ...cards, at })}
          onHide={() => show(false)}
          onIdea={make}
          onChange={() => setDoing("change")}
          onTurn={() => turn(one)}
          onLeave={(leaves) => setDoing(leaves ? "remove" : undefined)}
          onRemove={() => removeIt(one)}
        />
      )}
    </>
  );
}

const NEW = (main: string): Word[] => [
  { says: "A new agent. " },
  { says: `Give it one steady job, and ${main} hands it that work.`, quiet: true },
];

const saved = (act: Promise<unknown>) => act.catch(() => say("Could not save. Try again."));

/** What asks, by the ids that the frame has: the frame itself says no word of it. */
function useAsked(ids: readonly string[]): readonly OpenItem[] {
  const [items, setItems] = useState<readonly OpenItem[]>([]);
  const which = ids.join(" ");
  useEffect(() => {
    if (!which) return;
    let live = true;
    // One that does not arrive leaves the card with what it is, and not what it says.
    loadInbox().then(
      ({ open }) => live && setItems(open),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [which]);
  return items;
}

const titleIn = (chats: readonly ChatSummary[] | undefined, id: string | null) =>
  chats?.find((chat) => chat.id === id)?.title;

/** Jobs that many people have, to begin with. */
const IDEAS = [
  { id: "invoices", job: "Invoices", line: "Writes, sends and chases them" },
  { id: "receipts", job: "Receipts", line: "Sorts them by client" },
  { id: "travel", job: "Travel", line: "Finds trains and rooms" },
];

/** On the right: what goes on, and all that can be set, each where it stands. */
function Cards(props: {
  agent: AgentView;
  facts: Facts;
  out: boolean;
  /** Which is open, by its id; the first one if that is none of them. */
  at: string;
  /** The person has no other agent, so this shows what one could do. */
  hasIdeas: boolean;
  isLeaving: boolean;
  onAt(id: string): void;
  onHide(): void;
  onIdea(idea?: Partial<Filled>): void;
  onChange(): void;
  onTurn(): void;
  onLeave(leaves: boolean): void;
  onRemove(): void;
}) {
  const { agent, facts, out } = props;
  const { name, off } = agent;
  const { chats } = useNow();
  const { show } = usePanel();
  const navigate = useNavigate();
  const items = useAsked(facts.waits.map(({ id }) => id));
  const [isAsking, setIsAsking] = useState(false);
  const [stopping, setStopping] = useState<string | null>();
  const [asked] = facts.waits;
  const [works] = facts.works;
  const [ended] = facts.ended;

  const icon = (icon: "guard" | "pen" | "power") =>
    iconOf((size, pen) => <Icon name={icon} size={size} pen={pen} />);
  const stamp = (state: AgentState, marked?: boolean) => ({
    small: <Stamp agent={agent} size="xs" state={state} />,
    large: <Stamp agent={agent} size="m" state={state} marked={marked} />,
  });
  const button = (
    says: string,
    onClick: () => void,
    kind: "do" | "quiet" | "danger-quiet" = "quiet",
  ) => (
    <Button kind={kind} size={34} onClick={onClick}>
      {says}
    </Button>
  );
  const goTo = (chat: string) => void navigate({ to: "/chat/$id", params: { id: chat } });

  const askCard = (): PileCard => {
    const item = items.find(({ id }) => id === asked.id);
    const chat = asked.askedIn ?? asked.conversationId;
    return {
      ...{ id: "asks", from: `${name} asks`, open: "waits", ...stamp("Needs you") },
      title:
        item?.title ||
        item?.prompt.split("\n")[0] ||
        (asked.kind === "question" ? "It needs your answer" : "It needs your yes"),
      acts: button("Answer it", () => (chat ? goTo(chat) : void navigate({ to: "/inbox" })), "do"),
    };
  };
  const workCard = (): PileCard => {
    const { conversationId: chat, askedIn, title, progress, computer } = works;
    const watch = async () => {
      if (!chat) return;
      // A tool that lies over the chat closes as the page changes, so the page comes first.
      await navigate({ to: "/chat/$id", params: { id: chat } });
      if (computer) show("computer");
    };
    const stop = () => {
      if (!chat) return;
      setStopping(chat);
      (askedIn ? stopJob(chat) : stopChat(chat)).catch(() => {
        setStopping(undefined);
        say("Could not stop it. Try again.");
      });
    };
    const isStopping = stopping === chat;
    return {
      ...{ id: "works", from: "Working on", open: "goes on", ...stamp("Working") },
      title: title ?? titleIn(chats, chat) ?? "What you asked in the chat",
      line: progress ? `${progress.done} of ${progress.of}` : computer && "On the cloud computer",
      ...(computer && { live: <LiveScreen on={out} /> }),
      acts: chat && (
        <>
          {button(computer ? "Watch" : "Open", watch, "do")}
          <Button kind="quiet" size={34} waiting={isStopping} onClick={stop}>
            {isStopping ? "Stopping" : "Stop"}
          </Button>
        </>
      ),
    };
  };
  const endCard = (): PileCard => ({
    ...{ id: "ended", from: ended.failed ? "Did not work" : "Done, and not read yet" },
    title: titleIn(chats, ended.conversationId) ?? "What you asked in the chat",
    ...stamp(ended.failed ? "Did not work" : "Idle", !ended.failed),
    acts: button("Read it", () => goTo(ended.conversationId), "do"),
  });

  const free = agent.permission === "do_anything";
  const how = agent.instructions.replace(/\s+/g, " ").trim();
  const settings: PileCard[] = [
    {
      ...{ id: "may", from: "May it act alone?", ...icon("guard") },
      title: free ? "It does anything" : "It asks you first",
      line: free ? "Without waiting for your yes" : "Before it sends or changes anything",
      // More freedom is asked about first; less is given at once.
      acts: free
        ? button("Make it ask", () => void saved(agent.change({ permission: "ask" })))
        : button("Let it act alone", () => setIsAsking(true)),
    },
    {
      ...{ id: "how", from: "How it works", ...icon("pen") },
      title: how.length > 58 ? `${how.slice(0, 56).trim()}…` : how || "Nothing written yet.",
      acts: button("Change", props.onChange),
    },
  ];
  const power: PileCard = props.isLeaving
    ? {
        ...{ id: "power", from: "This cannot be undone", title: `Remove ${name}?`, open: "waits" },
        ...{ line: "What it did stays in your chats", ...icon("power") },
        acts: (
          <>
            {button("Remove", props.onRemove, "danger-quiet")}
            {button("Keep it", () => props.onLeave(false))}
          </>
        ),
      }
    : {
        ...{
          id: "power",
          from: "On or off",
          title: `${name} is ${off ? "off" : "on"}`,
          ...icon("power"),
        },
        acts: (
          <>
            {button(off ? "Turn it on" : "Turn it off", props.onTurn, off ? "do" : "quiet")}
            {!agent.main && button("Remove…", () => props.onLeave(true))}
          </>
        ),
      };
  const place = (size: "xs" | "m") => (
    <StampPlace size={size}>
      <Icon name="plus" size={size === "m" ? 20 : 13} pen={size === "m" ? 2 : 2.2} />
    </StampPlace>
  );
  const ideas = [...IDEAS, { id: "own", job: "", line: "You say what it does" }].map(
    ({ id, job, line }): PileCard => ({
      ...{ id, from: "An agent for", title: job || "Your own", line, open: "waits" },
      ...{ small: place("xs"), large: place("m") },
      acts: button("Make it", () => props.onIdea(job ? { job, how: `${line}.` } : undefined), "do"),
    }),
  );
  const cards = props.hasIdeas
    ? ideas
    : off
      ? [power, ...settings]
      : [
          ...(asked ? [askCard()] : []),
          ...(works ? [workCard()] : []),
          ...(!asked && !works && ended ? [endCard()] : []),
          ...settings,
          power,
        ];
  const at = Math.max(
    0,
    cards.findIndex(({ id }) => id === (props.isLeaving ? "power" : props.at)),
  );
  return (
    <>
      <Pile
        label={`About ${name}`}
        cards={cards}
        out={out}
        at={at}
        onAt={(at) => props.onAt(cards[at].id)}
        onHide={props.onHide}
      />
      {isAsking && (
        <LetItAct
          onNo={() => setIsAsking(false)}
          onYes={() => {
            setIsAsking(false);
            void saved(agent.change({ permission: "do_anything" }));
          }}
        />
      )}
    </>
  );
}

/** Asked before an agent gets more freedom, wherever that is given. */
const LetItAct = (props: { onNo(): void; onYes(): void }) => (
  <Question
    title="Let it do anything?"
    line={`It will make changes without asking you first.${window.thisMac ? " On this Mac it still asks before it leaves its folder." : ""}`}
    no="Keep asking"
    yes="Allow"
    {...props}
  />
);

// ---- The card to fill in

type Filled = { name: string; job: string; how: string; free: boolean; look: number };
/** The six that there are, by the colour of the character. */
const LOOKS = ["Orange", "Green", "Purple", "Yellow", "Pink", "Blue"];

/** Its label on the left, and what is written on a line. */
const Line = (props: { name: string; tall?: boolean; children: ReactNode }) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: the field is what it is given.
  <label className="fill-line" data-tall={props.tall || undefined}>
    <span>{props.name}</span>
    {props.children}
  </label>
);

/** Makes one, or changes `agent`. */
function Fill(props: {
  agent?: AgentView;
  idea?: Partial<Filled>;
  onClose: () => void;
  onMade: (id: string) => void;
}) {
  const { agent } = props;
  const { all = [], add, keepsLooks } = useAgents();
  const free = LOOKS.findIndex((_, look) => !all.some(({ character }) => character === look));
  const wasFree = agent?.permission === "do_anything";
  const its: Partial<Filled> | undefined = agent
    ? {
        ...{ name: agent.named ? agent.name : "", job: agent.job, how: agent.instructions },
        ...{ free: wasFree, look: agent.character },
      }
    : props.idea;
  const person = useSession().person?.id;
  // Each idea has its own, and so has each agent as it was: one that was changed meanwhile begins anew.
  const [of] = useState(() => `${person} ${agent?.id ?? "new agent"} ${JSON.stringify(its)}`);
  const [filled, fill, drop] = useUnsent<Filled>(of, () => ({
    ...{ name: "", job: "", how: "", free: false, look: Math.max(0, free) },
    ...its,
  }));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const { how, look } = filled;
  const [name, job] = [filled.name.trim(), filled.job.trim()];
  // One that is there already may be without: the hub then calls it as it did at first.
  const isReady = !!agent || (!!name && !!job);
  /** Saved or cancelled: nothing of it is kept. Escape and another page keep it. */
  const over = () => {
    drop();
    props.onClose();
  };
  const [isAsking, setIsAsking] = useState(false);
  const send = () => {
    setBusy(true);
    setFailed(undefined);
    const words = {
      ...{ name: name || UNNAMED[agent?.main ? "main" : "specialist"], job },
      instructions: how.trim(),
      permission: filled.free ? ("do_anything" as const) : ("ask" as const),
    };
    const done = agent
      ? agent.change(words).then(over)
      : add({ ...words, ...(keepsLooks && { look }) }).then((id) => {
          drop();
          props.onMade(id);
        });
    done
      .catch((error) =>
        setFailed(
          isCode(error, "name_taken")
            ? "Another of your agents has that name."
            : isCode(error, "too_many_agents")
              ? "That is as many agents as you can have."
              : agent
                ? "Could not save it. Try again."
                : "Could not make it. Try again.",
        ),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Post open raised as="section" className="fill">
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!isReady || busy) return;
          // More freedom is asked about first, as on the agent's own card.
          if (filled.free && !wasFree) setIsAsking(true);
          else send();
        }}
        onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && props.onClose()}
      >
        <div className="fill-top">
          <div>
            <p>{agent ? "Your agent" : "Your new agent"}</p>
            <input
              className="fill-name"
              aria-label="Its name"
              placeholder="Its name"
              // The one thing to begin with, as the card is what they asked for.
              // biome-ignore lint/a11y/noAutofocus: see above.
              autoFocus
              autoComplete="off"
              maxLength={40}
              value={filled.name}
              onChange={(event) => fill({ name: event.target.value })}
            />
            <Line name="Job">
              <input
                aria-label="One or two words"
                placeholder="One or two words"
                autoComplete="off"
                maxLength={500}
                value={filled.job}
                onChange={(event) => fill({ job: event.target.value })}
              />
            </Line>
          </div>
          <Stamp
            agent={agent ?? { character: keepsLooks ? look : 3, main: false }}
            size="m"
            state={agent?.off ? "Off" : "Idle"}
          />
        </div>
        <Line name="How" tall>
          <textarea
            spellCheck
            aria-label="How it should work"
            placeholder="How it should work, in your words"
            rows={3}
            maxLength={20_000}
            value={how}
            onChange={(event) => fill({ how: event.target.value })}
          />
        </Line>
        <Segments
          label="Before it changes something"
          size={38}
          value={filled.free ? "free" : "asks"}
          options={[
            { id: "asks", name: "Asks you first" },
            { id: "free", name: "Does anything" },
          ]}
          onPick={(id) => fill({ free: id === "free" })}
        />
        {!agent && keepsLooks && (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset has a look of its own.
          <div role="group" aria-label="Its face" className="fill-looks">
            {LOOKS.map((colour, character) => (
              <button
                key={colour}
                type="button"
                aria-label={colour}
                aria-pressed={look === character}
                onClick={() => fill({ look: character })}
              >
                <Stamp agent={{ character, main: false }} size="xs" />
              </button>
            ))}
          </div>
        )}
        {failed && <Wrong>{failed}</Wrong>}
        <div className="fill-foot">
          <Button kind="bare" size={40} onClick={over}>
            Cancel
          </Button>
          <Button kind="do" size={40} type="submit" waiting={!isReady || busy}>
            {agent ? "Save" : name ? `Make ${name}` : "Make it"}
          </Button>
        </div>
      </form>
      {/* Beside the form, which would hear its keys and its yes too. */}
      {isAsking && (
        <LetItAct
          onNo={() => {
            setIsAsking(false);
            fill({ free: false });
          }}
          onYes={() => {
            setIsAsking(false);
            send();
          }}
        />
      )}
    </Post>
  );
}
