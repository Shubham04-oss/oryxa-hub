// Home: a greeting and one sentence of what the hub knows, over the message box of the main chat. Its words
// open the cards on the right: what needs the person, and can be answered there, the morning brief, who is
// at work, what is next, what a teammate asks and what is done. An agent at work in the Mac app's Browser
// comes in by itself.
import { useNavigate } from "@tanstack/react-router";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { type AgentView, useAgents } from "../agents.tsx";
import { askedBy, wordsOf } from "../asked.tsx";
import { useSession } from "../auth.tsx";
import { isAdminRole, isCode } from "../data/auth.ts";
import { loadChat, stopChat } from "../data/chats.ts";
import {
  type AppId,
  type ConnectedApp,
  rememberConnectReturn,
  startConnection,
} from "../data/connections.ts";
import { type Frame, frameChanges } from "../data/frame.ts";
import { type OpenItem, useAnswers } from "../data/inbox.ts";
import { stopJob } from "../data/jobs.ts";
import { timeIn } from "../data/settings.ts";
import { loadToday, type Schedule, saveBrief, type Today } from "../data/today.ts";
import { cityOf } from "../day.tsx";
import { DeskWho, DeskWords } from "../desk.tsx";
import { type HomeWord, homeWords, lastNight } from "../home-words.ts";
import { useLast } from "../last.ts";
import { SmallPage, useMacPage } from "../mac-browser.tsx";
import { useNow } from "../now.ts";
import { usePanel, usePlace, usePlan } from "../panel.tsx";
import { Drawing } from "../parts/drawing.tsx";
import { Face } from "../parts/people.tsx";
import { Paper, Stamp, StampPlace } from "../parts/stamp.tsx";
import { say } from "../parts/toast.tsx";
import { iconOf, Pile, type PileCard } from "../pile.tsx";
import { saysAll } from "../results/plain.tsx";
import { useShared } from "../shared.tsx";
import { useTabs } from "../tabs.tsx";
import { actLabel, site } from "../tool-row.tsx";
import { type Answer, type AnswerState, Button, Icon, type Load, useHeld } from "../ui.tsx";
import { Sentence } from "../who.tsx";
import { inWords, quoted, upper } from "../words.ts";
import { useConnections } from "./apps.tsx";
import { titleOf } from "./inbox.tsx";

type Work = NonNullable<Frame["working"]>[number];

/** `isUnused`: nothing was ever said in the main chat. */
export function HomePage({ isUnused = false }: { isUnused?: boolean }) {
  const person = useSession().person?.id ?? "";
  const [load, retry, refresh] = useLast("today", person, loadToday);
  // Its card is gone with the next reading, so that it did not count is said at the foot of the window.
  const { states, respond } = useAnswers(refresh, (item) =>
    say(`Too late: ${quoted(titleOf(item), 60)} is no longer waiting.`),
  );
  // An agent turned off, or quiet hours changed in Settings, which opens over this page.
  useEffect(() => {
    frameChanges.addEventListener("change", refresh);
    return () => frameChanges.removeEventListener("change", refresh);
  }, [refresh]);
  // Home is to write in, also as Quick ask or the Mac's menu opens it. What has the keyboard keeps it.
  const box = usePlace("box");
  useEffect(() => {
    if (document.activeElement === document.body)
      box?.querySelector("textarea")?.focus({ preventScroll: true });
  }, [box]);
  return <HomeView {...{ load, retry, refresh, states, isUnused }} onAnswer={respond} />;
}

function HomeView(props: {
  load: Load<Today>;
  retry: () => void;
  /** Reads it again without a blank page. */
  refresh: () => void;
  states: Record<string, AnswerState>;
  onAnswer: (item: OpenItem, answer: Answer) => void;
  isUnused?: boolean;
}) {
  const { load, states } = props;
  const { all, owner, of } = useAgents();
  const { frame, chats } = useNow();
  const { talkTo } = useTabs();
  const navigate = useNavigate();
  const now = useMinute();
  const isOne = !!usePlan()?.desk?.one;
  // Unset until the person has said it: then what is live comes in by itself.
  const [isOut, setIsOut] = useState<boolean>();
  const main = all?.find((agent) => agent.main) ?? of();
  const today = load.state === "ready" ? load.data : undefined;
  const agentOf = (id?: string) => all?.find((agent) => agent.id === owner(id)) ?? main;

  const waiting = today?.waiting.filter(({ id }) => !isOver(states[id]));
  const working = frame?.working ?? [];
  // The older chats are read page by page, and then there are some.
  const isFirst = props.isUnused === true && !!chats?.every((chat) => chat.main);
  const live = useBrowsing(working);
  // Not where it would take the place of the words, which nobody asked for.
  const out = isOut ?? (!!live && !isOne);

  /** The words go where there is room for one column, and the keyboard with what takes their place. */
  const show = (out: boolean) => {
    flushSync(() => setIsOut(out));
    if (out && isOne) document.querySelector<HTMLElement>(".pile-hide")?.focus();
  };
  const goTo = (chat: string | null) =>
    chat ? navigate({ to: "/chat/$id", params: { id: chat } }) : Promise.resolve(talkTo(main));

  const name = frame?.displayName;
  const facts = {
    ...{ now, name, calendar: today?.calendar, timeZone: today?.timeZone ?? "" },
    first: isFirst ? { agent: main.name } : undefined,
    needs: waiting?.length ?? frame?.inboxCount,
    // What is live says so on its card.
    working: working
      .filter((one) => !out || one !== live?.work)
      .map((one) => ({
        ...{ agent: one.agent, name: agentOf(one.agent).name, chat: one.conversationId },
        ...{ title: one.title, progress: one.progress },
      })),
    done: today && doneSince(today, lastNight(today.timeZone, now), main, chats),
  };
  const isAway = load.state === "unreachable";
  const said = homeWords(isAway ? { ...facts, working: [], needs: undefined } : facts);
  const wordOf = ({ text, loud, does }: HomeWord) => ({
    ...{ says: text, quiet: !loud },
    ...(does?.what === "cards" && { onPick: () => show(!out), open: out }),
    ...(does?.what === "chat" && {
      onPick: () => void goTo(does.id),
      before: <Stamp agent={agentOf(does.agent)} size="xs" className="said-stamp" />,
    }),
  });
  return (
    <>
      <DeskWords>
        {/* Until something is known there is nothing to greet with. */}
        {(frame || load.state !== "loading") && (
          <>
            <DeskWho agent={main} line="Chief of staff" onPick={() => talkTo(main)} />
            <Sentence
              id="chat-heading"
              words={[
                ...said.map(wordOf),
                ...(isAway
                  ? [
                      { says: "I can’t see your day right now. ", quiet: true },
                      { says: "Try again.", quiet: true, onPick: props.retry },
                    ]
                  : []),
              ]}
            />
          </>
        )}
      </DeskWords>
      {isFirst ? (
        <FirstCards main={main} out={out} onHide={() => show(false)} />
      ) : (
        <DayCards
          {...{ today, states, waiting: waiting ?? [], working, live, out, now, main }}
          {...{ agentOf, goTo, refresh: props.refresh, onAnswer: props.onAnswer }}
          isAlone={isOut === undefined}
          onHide={() => show(false)}
        />
      )}
    </>
  );
}

const isOver = (state?: AnswerState) => state === "sent" || state === "already";

/** This minute, for what goes by the clock. */
function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, []);
  return now;
}

/** What one of those at work has open in the Mac app's Browser. Nothing with an app before 0.7.0. */
function useBrowsing(working: readonly Work[]) {
  const page = useMacPage()?.agent ?? undefined;
  // The Mac knows eve's session alone, and the hub says whose that is as its chat is asked for.
  const [sessions, setSessions] = useState<Readonly<Record<string, string>>>({});
  const session = page?.busy ? page.session : undefined;
  const ids = working.flatMap(({ conversationId }) => conversationId ?? []);
  const asked = session && !Object.values(sessions).includes(session) ? ids.join(" ") : "";
  useEffect(() => {
    let live = true;
    for (const id of asked.split(" ").filter(Boolean))
      loadChat(id).then(
        ({ session }) =>
          live && session && setSessions((now) => ({ ...now, [id]: session.sessionId })),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [asked]);
  const work = working.find(({ conversationId: id }) => id && session && sessions[id] === session);
  return page && work && { url: page.url, work };
}
type Live = NonNullable<ReturnType<typeof useBrowsing>>;

/** The chats that ended since then, but for the main one, which goes on for good. */
const doneSince = (
  { finished }: Today,
  since: number,
  main: AgentView,
  chats: ReturnType<typeof useNow>["chats"],
) => {
  const mainChat = chats?.find((chat) => chat.main && main.main)?.id;
  return finished.filter(({ id, at }) => id !== mainChat && Date.parse(at) >= since);
};

// ---- The cards

/** As many as are drawn. */
const SIX = 6;

function DayCards(props: {
  today?: Today;
  waiting: readonly OpenItem[];
  states: Record<string, AnswerState>;
  working: readonly Work[];
  live?: Live;
  out: boolean;
  /** The person has not asked for them: only what is live is there. */
  isAlone: boolean;
  now: number;
  main: AgentView;
  agentOf(id?: string): AgentView;
  goTo(chat: string | null): Promise<unknown>;
  refresh(): void;
  onAnswer(item: OpenItem, answer: Answer): void;
  onHide(): void;
}) {
  const { today, waiting, working, live, out, now, main, agentOf, goTo } = props;
  const { of } = useAgents();
  const { frame, chats } = useNow();
  const { chats: shared = [], asksIn } = useShared();
  const panel = usePanel();
  const navigate = useNavigate();
  const [at, setAt] = useState<string>();
  const [stopping, setStopping] = useState<string>();
  const zone = today?.timeZone ?? "";
  const time = (when: string) => timeIn(zone, Date.parse(when));
  const go = (chat: string | null) => void goTo(chat);
  /** Beside the chat. A tool that lies over it closes as the page changes, so the page comes first. */
  const showTool = async (chat: string | null, tool: "browser" | "chats" | "times") => {
    await goTo(chat);
    panel.show(tool);
  };

  const asks = waiting.map((item): PileCard => {
    const agent = agentOf(item.agent ?? of(item.conversationId ?? undefined).id);
    const { title, line } = asksShort(item);
    const state = props.states[item.id];
    const read = () => void navigate({ to: "/inbox", search: { item: item.id } });
    return {
      ...{ id: item.id, from: `${agent.name} asks`, title, open: "waits" },
      line:
        state === "failed" ? (
          <span role="alert">Could not send your answer. Try again.</span>
        ) : (
          line
        ),
      ...stamps(agent, "Needs you"),
      // Glass side up while it is on its way, and then the next one is there.
      down: state === "sending",
      acts: (
        <AskActs
          item={item}
          // Its line has made place for what went wrong.
          isSaid={!line || state !== "failed"}
          onRead={read}
          onAnswer={(answer) => props.onAnswer(item, answer)}
        />
      ),
      onPick: read,
    };
  });

  const works = working
    .filter((one) => one !== live?.work)
    .map((one): PileCard => {
      const agent = agentOf(one.agent);
      return {
        ...{ id: `work ${one.conversationId ?? one.agent}`, open: "goes on" },
        ...{ from: `${agent.name}, at work`, ...stamps(agent, "Working") },
        title: one.title ?? "What you asked in the chat",
        line: one.progress && `${one.progress.done} of ${one.progress.of} done`,
        onPick: () => go(one.conversationId),
      };
    });

  const next = today?.calendar?.next;
  const done = today ? doneSince(today, lastNight(zone, now), main, chats) : [];
  const others = [
    ...briefCards({
      today,
      frame,
      main,
      go,
      refresh: props.refresh,
      showTimes: () => void showTool(null, "times"),
    }),
    ...works,
    ...(next && Date.parse(next.at) > now
      ? [
          {
            ...{ id: `event ${next.at}`, from: `Next, at ${time(next.at)}`, title: next.title },
            ...{ line: `Until ${time(next.until)}`, ...dayOf(zone, now) },
            onPick: () => go(null),
          },
        ]
      : []),
    ...shared.flatMap((chat): PileCard[] => {
      const asks = asksIn(chat.id);
      if (!asks) return [];
      return [
        {
          ...{ id: `mate ${chat.id}`, from: `From ${asks.name}`, title: asks.text },
          line: `In “${chat.title}”`,
          small: <Face name={asks.name} tone={asks.tone} size={32} />,
          large: <Face name={asks.name} tone={asks.tone} size={62} />,
          onPick: () => void navigate({ to: "/shared/$id", params: { id: chat.id } }),
        },
      ];
    }),
    ...done.slice(0, 1).map((one): PileCard => {
      const more = done.length - 1;
      return {
        ...{ id: `done ${one.id}`, from: "Done since last night", title: one.title },
        line: more ? `And ${inWords(more)} more ${more > 1 ? "things" : "thing"}` : one.summary,
        ...stamps(of(one.id), "Idle", true),
        onPick: () => (more ? void showTool(null, "chats") : go(one.id)),
      };
    }),
  ] satisfies PileCard[];

  // Each kind keeps its place, whatever waits.
  const most = Math.max(2, SIX - others.length);
  const rest = asks.length > most ? asks.length - most + 1 : 0;
  // The one that is open stays in sight.
  const open = asks.findIndex(({ id }) => id === at);
  const first = rest ? [...asks.slice(0, most - 2), asks[Math.max(open, most - 2)]] : asks;
  const cards: PileCard[] = [
    ...(live ? [liveCard(live)] : []),
    ...(props.isAlone && live
      ? []
      : [
          ...first,
          ...(rest
            ? [
                {
                  ...{ id: "more", from: "In your Inbox", open: "waits" as const },
                  title: `${upper(inWords(rest))} more things need you`,
                  ...iconOf((size) => <Drawing name="inbox" size={size + 4} plain />),
                  onPick: () => void navigate({ to: "/inbox" }),
                },
              ]
            : []),
          ...others,
        ]),
  ].slice(0, SIX);

  function liveCard({ url, work }: Live): PileCard {
    const agent = agentOf(work.agent);
    const id = work.conversationId ?? "";
    const watch = () => {
      void window.thisMac?.browser?.show("agent");
      void showTool(work.askedIn ?? id, "browser");
    };
    const stop = () => {
      setStopping(id);
      (work.askedIn ? stopJob(id) : stopChat(id)).catch(() => {
        setStopping(undefined);
        say("Could not stop it. Try again.");
      });
    };
    return {
      ...{ id: "live", from: "In the Browser", open: "goes on", line: site(url) },
      ...{ title: `${agent.name} is browsing`, ...stamps(agent, "Working") },
      live: <SmallPage url={url} />,
      acts: (
        <>
          <Button kind="do" size={34} onClick={watch}>
            Watch
          </Button>
          <Button size={34} kind="quiet" waiting={stopping === id} onClick={stop}>
            {stopping === id ? "Stopping" : "Stop"}
          </Button>
        </>
      ),
      onPick: watch,
    };
  }

  return (
    <Pile
      label="Your day"
      {...{ cards, out, hasStamp: true }}
      // What came by itself goes by itself, too.
      onHide={props.isAlone && live ? undefined : props.onHide}
      // With nothing to do they come in as glass, and turn over one after the other.
      isCalm={!waiting.length && !live}
      at={Math.max(
        0,
        cards.findIndex(({ id }) => id === at),
      )}
      onAt={(index) => setAt(cards[index]?.id)}
    />
  );
}

const stamps = (agent: AgentView, state: "Needs you" | "Working" | "Idle", marked = false) => ({
  small: <Stamp agent={agent} size="xs" state={state} />,
  large: <Stamp agent={agent} size="m" state={state} marked={marked} />,
});

/** The day, as a leaf of a calendar. */
function dayOf(zone: string, now: number) {
  const part = (how: Intl.DateTimeFormatOptions) =>
    new Date(now).toLocaleDateString("en-GB", { ...how, timeZone: zone || undefined });
  const day = part({ day: "numeric" });
  return {
    small: <span className="pile-icon home-day">{day}</span>,
    large: (
      <Paper size="m" fill="var(--well)">
        <span className="stamp-inner home-leaf">
          <span className="home-leaf-day">{part({ weekday: "short" })}</span>
          {day}
        </span>
      </Paper>
    ),
  };
}

/** What there is room for on a card, under what is asked, and on its buttons together. */
const SHORT = 90;
const IN_A_ROW = 24;

/** What an item asks, for a card: `line` is the rest of it, and `isWhole` that nothing is left out. */
export function asksShort(item: OpenItem): { title: string; line?: string; isWhole: boolean } {
  const { kind, ask, macPrompt, tool, prompt, options } = item;
  const title = titleOf(item);
  const { line = "" } = wordsOf(askedBy(item));
  const isShort = line.length <= SHORT && !line.includes("\n");
  // By the hub's own words, as the arguments of a tool are said elsewhere on its whole card.
  const said = `${title} ${line}`;
  const isWhole =
    isShort &&
    !ask &&
    !macPrompt &&
    (kind === "question" || !tool || saysAll(tool)) &&
    // What a choice brings with it has no place here.
    options.every(({ description, ticket }) => !description && !ticket) &&
    prompt.split("\n").every((part) => said.includes(part.trim()));
  return { title, isWhole, ...(isShort && line && { line }) };
}

/** Words of the card around `acts` are cut off, at the width and height that it has now. */
const isCutAround = (acts: Element | null) =>
  [...(acts?.closest(".postcard")?.querySelectorAll("h3, .postcard-line") ?? [])].some(
    (one) => one.scrollHeight > one.clientHeight + 1,
  );

/**
 * What can be said to it here. A yes only where all that it covers can be read on the card: else its button
 * goes to where it is read first. A no covers nothing.
 */
function AskActs(props: {
  item: OpenItem;
  /** All that the card has to say is on it now. */
  isSaid: boolean;
  onRead(): void;
  onAnswer(answer: Answer): void;
}) {
  const { item, onRead, onAnswer } = props;
  const { options, tool } = item;
  const acts = useRef<HTMLDivElement>(null);
  const [isCut, setIsCut] = useState(false);
  /** Looked at once more by each press: a letter of another width tells nobody that it came. */
  const look = () => {
    const now = isCutAround(acts.current);
    setIsCut(now);
    return now;
  };
  useLayoutEffect(() => {
    look();
    const card = acts.current?.closest(".postcard");
    const watch = new ResizeObserver(look);
    if (card) watch.observe(card);
    return () => watch.disconnect();
  });
  const isWhole = props.isSaid && asksShort(item).isWhole && !isCut;
  // One that takes another's place takes no press that was meant for that one.
  const { inert } = useHeld();
  const answer = (optionId: string) => () => (look() ? onRead() : onAnswer({ optionId }));
  const [yes, no] = options;
  const isPlain = isWhole && options.map(({ label }) => label).join("").length <= IN_A_ROW;
  return (
    <div className="home-acts" ref={acts} inert={inert}>
      {item.kind === "approval" && yes && no && options.length === 2 ? (
        <>
          <Button kind="do" size={34} onClick={isWhole ? answer(yes.id) : onRead}>
            {actLabel(yes, tool)}
          </Button>
          <Button kind="quiet" size={34} onClick={() => onAnswer({ optionId: no.id })}>
            Not now
          </Button>
        </>
      ) : options.length > 0 && options.length < 3 && isPlain ? (
        options.map((option, index) => (
          <Button
            key={option.id}
            kind={index ? "quiet" : "do"}
            size={34}
            onClick={answer(option.id)}
          >
            {option.label}
          </Button>
        ))
      ) : (
        <Button kind="do" size={34} onClick={onRead}>
          {options.length ? "Choose" : "Answer"}
        </Button>
      )}
    </div>
  );
}

// ---- The morning brief

/** A brief's own words are Markdown, and a card has one plain line. */
const plain = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#]+/g, "")
    .trim();

/** The brief that they have not read, or why there is none. When it comes is set in Reminders and routines. */
function briefCards(props: {
  today?: Today;
  frame?: Frame;
  main: AgentView;
  go(chat: string | null): void;
  refresh(): void;
  showTimes(): void;
}): PileCard[] {
  const { today, frame, main, go } = props;
  if (!today) return [];
  const { brief, failed, schedule } = today;
  const id = "brief";
  // An older hub does not say what was looked at.
  const isUnread = (chat: string | null) =>
    !frame?.unseen || !chat || frame.unseen.some(({ conversationId }) => conversationId === chat);
  if (brief)
    return isUnread(brief.conversationId)
      ? [
          {
            ...{ id, from: "Morning brief", title: "Your brief is here", ...stamps(main, "Idle") },
            line: plain(brief.items[0] ?? ""),
            onPick: () => go(brief.conversationId),
          },
        ]
      : [];
  if (failed)
    return isUnread(failed.conversationId)
      ? [
          {
            ...{ id, from: "Morning brief", title: "Today’s brief did not work" },
            ...{ line: "You can ask for one here.", ...stamps(main, "Idle") },
            onPick: () => go(failed.conversationId),
          },
        ]
      : [];
  if (schedule === "unavailable") return [];
  const icon = iconOf((size) => <Drawing name="sun" size={size + 4} plain />);
  if (!schedule)
    return [
      {
        ...{ id, from: "Off", title: "A brief each morning", ...icon },
        // It becomes the person's own with the brief.
        line: today.timeZone ? undefined : `By this Mac’s clock, in ${cityOf(here())}.`,
        acts: <BriefStart timeZone={today.timeZone} onSaved={props.refresh} />,
      },
    ];
  const why = notComing(schedule);
  if (!why) return [];
  return [{ id, from: "Morning brief", ...why, ...icon, onPick: props.showTimes }];
}

/** Why today's or the next one is not there when it should be. */
function notComing({
  time,
  skipped,
  waits,
}: Schedule): { title: string; line: string } | undefined {
  if (skipped === "quiet")
    return { title: "It will not come", line: `${time} is in your quiet hours.` };
  if (skipped === "off") return { title: "It will not come", line: "Your main agent is off." };
  return waits && { title: "It waits for this Mac", line: "It comes once the app is connected." };
}

/** When one comes that is turned on without another time. */
const START = "09:00";
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function BriefStart(props: { timeZone: string; onSaved(): void }) {
  const [time, setTime] = useState(START);
  const [state, setState] = useState<"idle" | "saving" | "refused" | "failed">("idle");
  const start = (event: FormEvent) => {
    event.preventDefault();
    setState("saving");
    // This computer's zone, while the person has none.
    saveBrief(time, props.timeZone ? undefined : here()).then(
      () => {
        say(`Your brief comes at ${time}, every day.`);
        props.onSaved();
      },
      (error) => setState(isCode(error, "brief_refused") ? "refused" : "failed"),
    );
  };
  return (
    <form className="home-brief" onSubmit={start}>
      {(state === "refused" || state === "failed") && (
        <p role="alert">
          {state === "refused" ? "That is in your quiet hours." : "Could not save. Try again."}
        </p>
      )}
      <div>
        <input
          type="time"
          className="field"
          aria-label="When your brief comes"
          required
          value={time}
          onChange={(event) => {
            setTime(event.target.value);
            setState("idle");
          }}
        />
        <Button kind="do" size={34} type="submit" waiting={state === "saving"}>
          Turn it on
        </Button>
      </div>
    </form>
  );
}

// ---- The first day

const GOOGLE: readonly AppId[] = ["gmail", "googlecalendar"];

/** What to begin with: their mail and calendar, somebody else, and an agent for one job. */
function FirstCards(props: { main: AgentView; out: boolean; onHide(): void }) {
  const { main } = props;
  const person = useSession().person;
  const navigate = useNavigate();
  const [apps] = useConnections();
  const [isLater, setIsLater] = useState(false);
  const [isOpening, setIsOpening] = useState(false);
  const [at, setAt] = useState<string>();
  const connect = (app: ConnectedApp) => {
    setIsOpening(true);
    startConnection(app.app)
      .then(({ url }) => {
        rememberConnectReturn(person?.id ?? "", "/");
        window.location.assign(url);
      })
      .catch(() => say(`Could not open ${app.name}. Try again.`))
      .finally(() => setIsOpening(false));
  };
  const missing =
    apps.state === "ready"
      ? apps.data.filter(({ app, state }) => GOOGLE.includes(app) && state !== "connected")
      : [];
  const [app] = missing;
  const slot = {
    small: <Slot size="xs" />,
    large: <Slot size="m" />,
    open: "goes on" as const,
  };
  const cards: PileCard[] = [
    ...(app && !isLater
      ? [
          {
            ...{ id: "google", from: `${main.name} asks`, open: "waits" as const },
            title:
              missing.length > 1
                ? "Shall I look after your mail and calendar?"
                : `Shall I look after your ${app.app === "gmail" ? "mail" : "calendar"} too?`,
            ...stamps(main, "Idle"),
            acts: (
              <>
                <Button kind="do" size={34} waiting={isOpening} onClick={() => connect(app)}>
                  Connect Google
                </Button>
                <Button kind="quiet" size={34} onClick={() => setIsLater(true)}>
                  Later
                </Button>
              </>
            ),
          },
        ]
      : []),
    ...(isAdminRole(person?.role)
      ? [
          {
            ...{ id: "invite", from: "Your team", title: "Invite someone", ...slot },
            line: "They get an agent too",
            onPick: () => void navigate({ to: "/teammates", search: { new: true } }),
          },
        ]
      : []),
    {
      ...{ id: "agent", from: "When one job grows", title: "Give it an agent of its own", ...slot },
      onPick: () => void navigate({ to: "/agents", search: { new: true } }),
    },
  ];
  return (
    <Pile
      label="To begin with"
      {...{ cards, out: props.out, onHide: props.onHide, hasStamp: true }}
      at={Math.max(
        0,
        cards.findIndex(({ id }) => id === at),
      )}
      onAt={(index) => setAt(cards[index]?.id)}
    />
  );
}

const Slot = ({ size }: { size: "xs" | "m" }): ReactNode => (
  <StampPlace size={size}>
    <Icon name="plus" size={size === "xs" ? 13 : 20} pen={2.2} />
  </StampPlace>
);
