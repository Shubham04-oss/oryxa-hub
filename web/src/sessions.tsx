// Every chat, as a tool beside the open one: whose to look at, the one that is always there, the jobs at
// work, and the rest by when each was last active, also the jobs that have ended. Beside the one that is always
// there the separate ones are folded away. Under each name stands how
// it is now, or else what was said last in it.
import { Tabs } from "@base-ui/react/tabs";
import { Link, useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type AgentView, useAgents } from "./agents.tsx";
import { type ChatSummary, chatsChanged, type ReadOlder, sayingWho } from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import { isOpen, type Job, useJobs, useListed, useTold } from "./data/jobs.ts";
import { dateIn, datesIn } from "./data/settings.ts";
import type { SharedChat } from "./data/shared.ts";
import { useFade } from "./fade.ts";
import { lineOf } from "./job-card.tsx";
import { ToolSheet, useFocusKept, usePanel } from "./panel.tsx";
import { drawingOfChat } from "./parts/about.ts";
import { Ring } from "./parts/controls.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { Stamp } from "./parts/stamp.tsx";
import type { Unseen } from "./seen.ts";
import { Face, sharedAt, useShared } from "./shared.tsx";
import { useTabs } from "./tabs.tsx";
import { Button, Icon, IconButton, Unreachable, Wrong } from "./ui.tsx";
import { inOne, upper } from "./words.ts";

export type Day = "Today" | "This week" | "Earlier";

/**
 * `chats`, newest first, under the days that have any. Days and times are the person's own: in
 * their time zone it can already be tomorrow. Without one, this browser's.
 */
export function byDay<Chat extends { id: string; title: string; lastActive: string }>(
  chats: readonly Chat[],
  now: number,
  timeZone?: string,
): { day: Day; sessions: (Chat & { at: string })[] }[] {
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short" });
  const their = datesIn(timeZone, now);
  const today = dateIn(timeZone, now);
  // The six days before today: each has a name of its own, and no other day has the same.
  const week = new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10);
  const days: { day: Day; sessions: (Chat & { at: string })[] }[] = [
    { day: "Today", sessions: [] },
    { day: "This week", sessions: [] },
    { day: "Earlier", sessions: [] },
  ];
  for (const chat of chats) {
    const when = Date.parse(chat.lastActive);
    const on = dateIn(timeZone, when);
    // A hub whose clock runs ahead of this one is still today.
    const n = on >= today ? 0 : on >= week ? 1 : 2;
    const at = [
      // Less than nothing too: the list can be newer than the last tick of `useNow`.
      now - when < 60_000 ? "Now" : their.time(when),
      weekday.format(when),
      their.day(when),
    ][n];
    days[n].sessions.push({ ...chat, at });
  }
  return days.filter(({ sessions }) => sessions.length > 0);
}

/** The time now, again every minute: a window left open must not say "Today" tomorrow. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The picture beside a chat, by its name. */
function iconOf(title: string) {
  const name = drawingOfChat(title);
  if (name === "ticket") return <Icon name="ticket" size={18} pen={1.8} />;
  return <Drawing name={name} size={18} plain />;
}

/** One of them: what it is called, how it stands if there is something to say, and when it was active. */
function Row(props: {
  to: { to: "/chat/$id" | "/shared/$id"; params: { id: string } };
  icon: ReactNode;
  title: string;
  line?: string;
  /** It waits for the person. */
  loud?: boolean;
  busy?: boolean;
  /** Something is new in it. */
  dot?: string;
  at?: string;
  isOpen: boolean;
}) {
  const { setWide } = usePanel();
  return (
    <li>
      <Link
        {...props.to}
        className="chat-row"
        aria-current={props.isOpen ? "page" : undefined}
        // One that fills the window would leave the chat behind it.
        onClick={() => setWide(false, "chats")}
      >
        <span className="chat-row-icon">{props.icon}</span>
        <span className="chat-row-words">
          <span className="cut">{props.title}</span>
          {props.line && (
            <span className="cut chat-row-line" data-loud={props.loud || undefined}>
              {props.line}
            </span>
          )}
        </span>
        {props.dot && <span className="dot" role="img" aria-label={props.dot} />}
        {props.busy && <Ring size={14} />}
        <span className="chat-row-at">{props.at}</span>
      </Link>
    </li>
  );
}

const Group = ({ name, children }: { name: string; children: ReactNode }) => (
  <section aria-label={name}>
    <h3>{name}</h3>
    <ul>{children}</ul>
  </section>
);

/** Reads what a chat that is not open has at work, for the list alone. */
function Reads({ chat }: { chat: string }) {
  useJobs(chat);
  return null;
}

const TEAM = "team";

/** The tool beside the chat. */
export function ChatsTool(props: {
  /** Unset until the hub answers. */
  chats?: readonly ChatSummary[];
  /** Those of them that ended a turn and were not looked at since. */
  unseen: Unseen;
  /** Reads older ones; unset when these are all. */
  onOlder?: ReadOlder;
  /** Reads them again; set while they cannot be read. */
  onAgain?: () => void;
  /** The conversation that is open. */
  chatId?: string;
  /** What works and what waits for the person, in any of them. */
  frame?: Pick<Frame, "working" | "waiting">;
  timeZone?: string;
}) {
  const { chats, onOlder, chatId, frame } = props;
  const { all = [], open, owner } = useAgents();
  const { begin } = useTabs();
  const now = useNow();
  const told = useTold();
  const shared = useShared();
  const openShared = sharedAt(useLocation().pathname);
  // Whose the open one is, until the person looks at another's, and again once they open another one.
  const usual = openShared ? TEAM : open.id;
  const [picked, setPicked] = useState<string>();
  const [was, setWas] = useState(usual);
  if (was !== usual) {
    setWas(usual);
    setPicked(undefined);
  }
  const whose = picked ?? usual;
  const [words, setWords] = useState("");
  const seeks = words.trim().toLowerCase();
  const [older, setOlder] = useState<"idle" | "loading" | "failed">("idle");
  const [isUnfolded, setUnfolded] = useState(false);
  const main = chats?.find((chat) => chat.main);
  const jobs = useListed(main?.id);

  const isTheirs = (chat: ChatSummary) => !all.length || owner(chat.agent) === whose;
  const isFound = ({ title }: { title: string }) => title.toLowerCase().includes(seeks);
  const counts = seeks ? isFound : isTheirs;
  const showOlder = () => {
    setOlder("loading");
    onOlder?.(counts).then(
      () => setOlder("idle"),
      () => setOlder("failed"),
    );
  };
  // The button goes with the last of them.
  const list = useRef<HTMLDivElement>(null);
  useFade(list);
  const kept = useFocusKept(() =>
    [...(list.current?.querySelectorAll<HTMLElement>(".chat-row") ?? [])].at(-1)?.focus(),
  );

  const lead = all.find((one) => one.main) ?? open;
  const isTeam = whose === TEAM && !seeks;
  const own = isTeam ? [] : (chats ?? []).filter((chat) => !chat.main && counts(chat));
  const mainTitle = { title: lead.name };
  const isMainShown = !!main && (seeks ? isFound(mainTitle) : whose === lead.id);
  const theirJobs = (jobs ?? []).filter((job) =>
    seeks ? isFound(job) : owner(job.agent) === whose,
  );
  const atWork = theirJobs.filter(isOpen).toReversed();
  // ponytail: as many as the hub lists, the newest 50. An older one is found in the chat that asked for it.
  const over = theirJobs.filter((job) => !isOpen(job));
  // What was said last is another once one of them ends, and was not read since the list was.
  const working = frame?.working?.map((one) => one.conversationId).join() ?? "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it opens, and each time another one works.
  useEffect(chatsChanged, [working]);
  const mates = (shared.chats ?? []).filter((chat) => (seeks ? isFound(chat) : isTeam));
  const stands = (id: string) => {
    const asks = frame?.waiting?.find((one) => one.conversationId === id)?.kind;
    if (asks)
      return { line: asks === "approval" ? "Needs your yes" : "Needs your answer", loud: true };
    const works = frame?.working?.find((one) => one.conversationId === id);
    if (!works) return {};
    const { progress } = works;
    return { busy: true, line: `Working${progress ? `, ${progress.done} of ${progress.of}` : ""}` };
  };
  const isNew = (id: string) =>
    props.unseen.some((one) => one.conversationId === id) ? "Not seen yet" : undefined;
  const chatRow = (chat: ChatSummary & { at: string }) => (
    <Row
      key={chat.id}
      to={{ to: "/chat/$id", params: { id: chat.id } }}
      icon={iconOf(chat.title)}
      title={chat.title}
      dot={isNew(chat.id)}
      at={chat.at}
      isOpen={chat.id === chatId}
      line={chat.line && sayingWho(chat.line)}
      {...stands(chat.id)}
    />
  );
  const jobRow = (job: Job, at?: string) => (
    <Row
      key={job.id}
      to={{ to: "/chat/$id", params: { id: job.id } }}
      icon={iconOf(job.title)}
      title={job.title}
      line={job.line ? sayingWho(job.line) : lineOf(job, told.get(job.id), jobs, props.timeZone)}
      loud={job.state === "asking"}
      busy={job.state === "working"}
      at={at}
      isOpen={job.id === chatId}
    />
  );
  const mainStands = main && stands(main.id);
  const isAsked = atWork.some(({ state }) => state === "asking");
  const mateRow = (chat: SharedChat & { at: string }) => {
    const people = shared.peopleIn(chat.id).filter(({ id }) => id !== shared.person);
    const asks = chat.asked && `${shared.asksIn(chat.id)?.name ?? ""} asks your agent`;
    return (
      <Row
        key={chat.id}
        to={{ to: "/shared/$id", params: { id: chat.id } }}
        icon={
          people[0] ? (
            <Face id={people[0].id} name={people[0].name} size={40} />
          ) : (
            <Drawing name="team" size={18} plain />
          )
        }
        title={chat.title}
        line={
          asks
            ? upper(asks.trim())
            : people.length > 0
              ? inOne(["You", ...people.map(({ name }) => name)])
              : undefined
        }
        loud={chat.asked}
        dot={shared.fresh.has(chat.id) ? "Something new" : undefined}
        at={chat.at}
        isOpen={chat.id === openShared}
      />
    );
  };
  // With the main agent there is one chat. The separate ones wait behind a button, but for what is going on.
  /** A job of it works or asks: "At work" has the main chat's alone. */
  const hasJob = (id: string) =>
    [...(frame?.working ?? []), ...(frame?.waiting ?? [])].some((one) => one.askedIn === id);
  const isFolded = (chat: ChatSummary) =>
    isMainShown &&
    !seeks &&
    !isUnfolded &&
    chat.id !== chatId &&
    !isNew(chat.id) &&
    !stands(chat.id).line &&
    !hasJob(chat.id);
  const hasFolded = own.some(isFolded);
  const shown = own.filter((chat) => !isFolded(chat));
  const rows = [
    ...shown.map((chat) => ({ ...chat, row: (at: string) => chatRow({ ...chat, at }) })),
    ...mates.map((chat) => ({ ...chat, row: (at: string) => mateRow({ ...chat, at }) })),
    ...over.map((job) => ({
      ...{ id: job.id, title: job.title, lastActive: job.ended ?? job.since },
      row: (at: string) => jobRow(job, at),
    })),
  ].sort((a, b) => Date.parse(b.lastActive) - Date.parse(a.lastActive));
  const isBare = !isMainShown && !atWork.length && !rows.length;
  // One that is looked for by its name may be among those that are not read yet.
  const looksOn = isBare && !!seeks && !!onOlder && older === "idle";
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each word, and for each page of them.
  useEffect(() => {
    if (!looksOn) return;
    const soon = setTimeout(showOlder, 300);
    return () => clearTimeout(soon);
  }, [looksOn, seeks]);
  const content = (
    <>
      {isMainShown && main && (
        <Group name="Always here">
          <Row
            to={{ to: "/chat/$id", params: { id: main.id } }}
            icon={<Drawing name="chat" size={18} plain />}
            title={lead.name}
            dot={isNew(main.id)}
            isOpen={main.id === chatId}
            line="Your one long chat"
            {...(isAsked ? { line: "Needs your yes", loud: true } : mainStands?.loud && mainStands)}
          />
        </Group>
      )}
      {atWork.length > 0 && <Group name="At work">{atWork.map((job) => jobRow(job))}</Group>}
      {byDay(rows, now, props.timeZone).map(({ day, sessions }) => (
        <Group key={day} name={day}>
          {sessions.map(({ row, at }) => row(at))}
        </Group>
      ))}
      {isBare && (isTeam || !onOlder) && (
        <p className="chats-none">
          {seeks
            ? `No chat is called “${words.trim()}”.`
            : isTeam
              ? "No shared chats yet."
              : "No chats yet. The plus starts one."}
        </p>
      )}
      {older === "failed" && <Wrong>Could not load older chats. Try again.</Wrong>}
      {hasFolded && (
        <Button kind="quiet" className="chats-older" onClick={() => setUnfolded(true)}>
          Show separate chats
        </Button>
      )}
      {!isTeam && !hasFolded && onOlder && (
        <Button
          kind="quiet"
          className="chats-older"
          waiting={older === "loading"}
          onClick={() => {
            // What they ask for must not come folded.
            setUnfolded(true);
            showOlder();
          }}
        >
          {older === "loading" && seeks ? "Looking further back…" : "Show older"}
        </Button>
      )}
    </>
  );
  const team = (shared.team ?? []).filter(({ id }) => id !== shared.person);
  const hasTeam = shared.on && (team.length > 0 || !!shared.chats?.length);
  return (
    <ToolSheet title="Chats">
      {main && main.id !== chatId && <Reads chat={main.id} />}
      <Tabs.Root
        className="chats"
        value={seeks ? null : (whose ?? null)}
        onValueChange={(id) => {
          setPicked(id as string);
          setWords("");
        }}
      >
        <div className="chats-find">
          <Icon name="search" size={17} />
          <input
            type="search"
            aria-label="Search every chat"
            placeholder="Search every chat"
            autoComplete="off"
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
          <IconButton
            label="New chat"
            icon="plus"
            kind="do"
            size={36}
            iconSize={17}
            pen={2.2}
            tip="bottom"
            onClick={() => begin(whose === TEAM ? undefined : whose)}
          />
        </div>
        <Tabs.List className="chats-whose" aria-label="Whose chats" activateOnFocus>
          {all.map((agent) => (
            <Whose key={agent.id} agent={agent} isOn={!seeks && agent.id === whose} />
          ))}
          {hasTeam && (
            <Tabs.Tab value={TEAM} className="chats-who" aria-label="Chats with Teammates">
              <span className="chats-faces">
                {team.slice(0, 3).map(({ id }) => (
                  <Face key={id} id={id} name={shared.faces.get(id)?.name ?? ""} size={30} />
                ))}
              </span>
              {isTeam && <span>Teammates</span>}
            </Tabs.Tab>
          )}
        </Tabs.List>
        <div className="chats-list" ref={list} {...kept}>
          {/* What was read before is still right. */}
          {!chats && props.onAgain && <Unreachable onRetry={props.onAgain} />}
          {chats &&
            (seeks || !whose ? (
              content
            ) : (
              <Tabs.Panel value={whose} tabIndex={-1}>
                {content}
              </Tabs.Panel>
            ))}
        </div>
      </Tabs.Root>
    </ToolSheet>
  );
}

function Whose({ agent, isOn }: { agent: AgentView; isOn: boolean }) {
  return (
    <Tabs.Tab value={agent.id} className="chats-who" aria-label={`Chats with ${agent.name}`}>
      <Stamp agent={agent} size="xs" state={agent.off ? "Off" : "Idle"} />
      {isOn && <span className="cut">{agent.name}</span>}
    </Tabs.Tab>
  );
}
