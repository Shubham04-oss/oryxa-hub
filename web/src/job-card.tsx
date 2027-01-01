// Work that a chat asked for and that runs in a chat of its own. One card all the way: the agent writes it,
// the other agent's stamp goes on, it folds into one line while that one works, and comes back with a
// postmark. Dashed while it is open, solid once it has ended. What is out of sight is tucked behind the
// message box, and rises from there to ask.

import { Link } from "@tanstack/react-router";
import { type EveMessage, useEveAgent } from "eve/react";
import { motion, useReducedMotion } from "motion/react-sync";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type AgentView, useAgents } from "./agents.tsx";
import { Covered, useFits, type YesOrNo } from "./asked.tsx";
import { frameChanged, useTimeZone } from "./data/frame.ts";
import type { OpenItem } from "./data/inbox.ts";
import {
  isOpen,
  type Job,
  type Jobs,
  type OwnJob,
  type Told,
  tell,
  toldNow,
  useTold,
} from "./data/jobs.ts";
import { datesIn } from "./data/settings.ts";
import { APPS, hasCome, looksOf, usedUpOf } from "./data/this-mac.ts";
import { DocumentRow } from "./document.tsx";
import { useFocusKept, usePanel, usePlan } from "./panel.tsx";
import { Post } from "./parts/cards.tsx";
import { Ring } from "./parts/controls.tsx";
import { Face } from "./parts/people.tsx";
import { Stamp, StampPlace } from "./parts/stamp.tsx";
import { useShared } from "./shared.tsx";
import { field, toolRow } from "./tool-row.tsx";
import {
  type AgentState,
  type Answer,
  type AnswerState,
  Button,
  Closed,
  Icon,
  Mascot,
  useAgain,
  useHeld,
} from "./ui.tsx";
import { useWidth } from "./width.ts";
import { inWords, upper } from "./words.ts";

const SAYS: Record<Exclude<Job["state"], "failed">, string> = {
  in_line: "In line",
  working: "Working",
  paused: "Paused, your Mac is asleep",
  asking: "Needs your answer",
  done: "Done",
  stopped: "You stopped it",
};
const WHY: Record<NonNullable<Job["why"]>, string> = {
  limit: "Your plan is used up for now",
  signed_out: "Sign in to Claude or Codex again",
  mac_closed: "The Mac app was closed",
  mac_away: "Your Mac was away for over a day",
  updated: "The hub was updated",
  error: "Something went wrong",
};
const QUIET = "Nothing heard for an hour. The Mac app may be asking you something";

/** How it stands, in words, without what it does now. A newer hub may say what this page does not know. */
function saysOf({ state, why, quiet }: Job): string {
  if (state === "failed") return ["Could not finish", why && WHY[why]].filter(Boolean).join(". ");
  return state === "working" && quiet ? QUIET : (SAYS[state] ?? "");
}

/** Its line has as many lines as it takes: why it waits or ended is never cut, only what it does now. */
const isWhole = ({ state, quiet }: Pick<Job, "state" | "quiet">) => state !== "working" || !!quiet;

/** The most that the hub lets work at once for one person. */
const MOST_AT_WORK = 3;

/** Until when their plan is used up, where this page knows that of one of their apps alone. */
function planBack(): number | undefined {
  const [looks, usedUp] = [looksOf(window.thisMac), usedUpOf(window.thisMac)];
  const back = APPS.flatMap((app) => {
    const look = looks[app];
    const until = look.status === "limit" ? look.until : usedUp?.app === app && usedUp.until;
    return until && !hasCome(until) ? Date.parse(until) : [];
  });
  return back.length === 1 ? back[0] : undefined;
}

/** The one line under its name: what it does or waits for, or how and when it ended. */
export function lineOf(
  job: Job,
  told: Told = {},
  /** All of its chat's, which say what one in line waits for. */
  list: readonly Job[] = [],
  zone?: string,
): string {
  const { state, quiet, progress, ended } = job;
  const says = saysOf(job);
  if (state === "in_line") {
    const atWork = list.filter((one) => one.state === "working" || one.state === "paused").length;
    if (atWork >= MOST_AT_WORK) return `${says}, three are at work`;
    return told.browses ? `${says}, until the browser is free` : says;
  }
  if (state === "working" && !quiet) {
    const count = progress && `${progress.done} of ${progress.of}`;
    return [told.does ?? says, count].filter(Boolean).join(", ");
  }
  const { time, day, when: whole } = datesIn(zone);
  const isNow = (at: number) => day(at) === day(Date.now());
  const back = state === "failed" && job.why === "limit" ? planBack() : undefined;
  if (back)
    return `Could not finish. Your plan is used up until ${(isNow(back) ? time : whole)(back)}`;
  const at = Date.parse(ended ?? "");
  if (!at || (state !== "done" && state !== "stopped")) return says;
  const isToday = isNow(at);
  const when = isToday ? time(at) : day(at);
  return state === "done" ? `${says}, ${when}` : `${says} ${isToday ? "at" : "on"} ${when}`;
}

/** Whose question it is. The agent wrote the title, which must not pass for words of ours above a Yes. */
const forJob = (title = "") => `For “${title.replace(/[“”]/g, '"')}”`;

const DAY_MS = 24 * 60 * 60 * 1000;
/** It failed for what the person has to put right, which no message in the chat says. */
const isUntold = ({ state, why, since, ended = since }: Job) =>
  state === "failed" &&
  (why === "limit" || why === "signed_out") &&
  Date.now() - Date.parse(ended) < DAY_MS;

/**
 * The jobs by the message their card stands under: the last reply of the turn that asked for them. Under
 * none are those without one that ended since this page has shown them, and those that the person is not
 * told of. The open ones without one are behind the message box alone.
 */
export function placesOf(
  jobs: Jobs | undefined,
  /** What is drawn, by eve's session. */
  drawn: readonly { session?: string; messages: readonly EveMessage[] }[],
): ReadonlyMap<EveMessage | undefined, readonly Job[]> {
  const places = new Map<EveMessage | undefined, Job[]>();
  for (const job of jobs?.list.toReversed() ?? []) {
    const { askedSession, askedTurn } = job;
    const here = askedSession && askedTurn && drawn.find(({ session }) => session === askedSession);
    const place = here
      ? here.messages.findLast(
          ({ role, metadata }) => role !== "user" && metadata?.turnId === askedTurn,
        )
      : undefined;
    if (place || (!isOpen(job) && (jobs?.known.has(job.id) || isUntold(job))))
      places.set(place, [...(places.get(place) ?? []), job]);
  }
  return places;
}

// ---- What each does now

/** The most jobs whose streams a page holds open. The hub lets three of a person's work at once. */
const FOLLOWED = 3;
const isFollowed = ({ state, quiet, session }: Job) => state === "working" && !quiet && !!session;

/** Follows its stream, and tells its last step while that runs, as the chat's own live row says it. */
function Follow({ id, session }: { id: string; session: string }) {
  const agent = useEveAgent({
    headers: { "x-oryxa-chat": id },
    initialSession: { sessionId: session, streamIndex: 0 },
    resume: true,
  });
  // The card alone says how it stands: one that can't be read has no more to say.
  useAgain(!!agent.error, () => void agent.resume().catch(() => {}));
  const last = agent.messages.at(-1);
  // Not of what it catches up on, which is over.
  const isLive = agent.status === "busy" && last?.role === "assistant";
  const row = isLive ? toolRow(last.parts, true) : undefined;
  const does = row?.live ? row.says : undefined;
  useEffect(() => tell(id, { does }), [id, does]);
  useEffect(() => () => tell(id, { does: undefined }), [id]);
  return null;
}

/** What the agent said as it began each: the job is what that call came to. */
function startsIn(messages: readonly EveMessage[]) {
  return messages.flatMap(({ parts }) =>
    parts.flatMap((part) => {
      if (part.type !== "tool" || part.name !== "jobs" || part.state !== "completed") return [];
      const [id, brief] = [field(part.output, "id"), field(part.input, "brief")];
      if (field(part.input, "action") !== "start" || typeof id !== "string") return [];
      const browses = field(part.input, "browser") === true;
      return [{ id, browses, brief: typeof brief === "string" ? brief : undefined }];
    }),
  );
}

/** What is read of a chat's jobs beside the hub's list: once, for all that show it. */
export function JobsHeard({ jobs, messages }: { jobs?: Jobs; messages: readonly EveMessage[] }) {
  const starts = startsIn(messages);
  const said = JSON.stringify(starts);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `said` is all of `starts`.
  useEffect(() => {
    for (const { id, ...more } of starts) tell(id, more);
  }, [said]);
  // One that has just begun is on no list yet, and the next look can be a minute away.
  const isMissing = jobs && starts.some(({ id }) => !jobs.list.some((job) => job.id === id));
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each that begins.
  useEffect(() => {
    if (isMissing) frameChanged();
  }, [isMissing, said]);
  return jobs?.list
    .filter(isFollowed)
    .slice(0, FOLLOWED)
    .map(
      ({ id, session }) => session && <Follow key={`${id} ${session}`} id={id} session={session} />,
    );
}

// ---- Its card

const POSE: Partial<Record<Job["state"], AgentState>> = {
  working: "Working",
  asking: "Needs you",
};

/** Whose a job is, as everywhere. The main one goes on with those of an agent that is gone. */
function useWhose() {
  const { all, open } = useAgents();
  return (id: string): AgentView => all?.find((one) => one.id === id) ?? all?.[0] ?? open;
}

/** What stands on a job's card, by its state alone: the stamp, its name, the line, and what can be done. */
export function JobRow(props: {
  title: string;
  line: string;
  state: Job["state"];
  quiet?: true;
  agent: Pick<AgentView, "character" | "main">;
  titleId?: string;
  /** It ended in front of the person: the postmark is pressed on. */
  isNews?: boolean;
  children?: ReactNode;
}) {
  const { state, line } = props;
  return (
    <div className="job-row">
      <Stamp
        agent={props.agent}
        size="s"
        state={POSE[state]}
        marked={state === "done"}
        className={props.isNews ? "stamp-news" : undefined}
      />
      <div className="job-words">
        <h3 aria-level={2} className="cut" id={props.titleId}>
          {props.title}
        </h3>
        <JobLine state={state} quiet={props.quiet}>
          {line}
        </JobLine>
      </div>
      {props.children}
    </div>
  );
}

function JobLine(props: Pick<Job, "state" | "quiet"> & { children: string }) {
  const { state } = props;
  const whole = isWhole(props);
  return (
    <p
      className="job-line"
      data-loud={state === "asking" || undefined}
      data-whole={whole || undefined}
    >
      {state === "working" && <Ring />}
      {state === "done" && <Icon name="check" size={14} pen={2.8} />}
      {state === "failed" && <Icon name="alert" size={14} pen={2.2} />}
      <span className={whole ? undefined : "cut"}>{props.children}</span>
    </p>
  );
}

/** Tells whether the card can be seen: once the chat has gone on, the job is behind the message box. */
function useSight(id: string, card: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    tell(id, { inSight: true });
    const watch = new IntersectionObserver(
      (seen) => tell(id, { inSight: (seen.at(-1)?.intersectionRatio ?? 0) > 0.4 }),
      { threshold: [0, 0.4] },
    );
    watch.observe(el);
    return () => {
      watch.disconnect();
      tell(id, { inSight: false });
    };
  }, [id, card]);
}

/** Stop and Open, wherever a job stands: in its own chat, Stop alone. */
function JobActs(props: {
  job: Job;
  jobs: Jobs;
  size: 32 | 34;
  isHere?: true;
  open?: RefObject<HTMLAnchorElement | null>;
}) {
  const { job, jobs, size } = props;
  const { id, title } = job;
  const isStopping = jobs.stops[id] === "stopping";
  return (
    <div className="job-acts">
      {isOpen(job) && (
        <Button
          kind="bare"
          size={size}
          waiting={isStopping}
          aria-label={`${isStopping ? "Stopping" : "Stop"} ${title}`}
          onClick={() => void jobs.stop(id)}
        >
          <Icon name="stop" size={18} pen={1.8} />
          <span>{isStopping ? "Stopping…" : "Stop"}</span>
        </Button>
      )}
      {!props.isHere && (
        <Link
          ref={props.open}
          to="/chat/$id"
          params={{ id }}
          className={size === 34 ? "btn other" : "btn quiet"}
          data-size={size}
          aria-label={`Open ${title}`}
        >
          <Icon name="open" size={16} />
          <span>Open</span>
        </Link>
      )}
    </div>
  );
}

function JobCard({ job, jobs }: { job: Job; jobs: Jobs }) {
  const { id, title, state, quiet } = job;
  const titleId = useId();
  const { openDocument } = usePanel();
  const told = useTold().get(id);
  const zone = useTimeZone();
  const agent = useWhose()(job.agent);
  const card = useRef<HTMLElement>(null);
  useSight(id, card);
  const open = useRef<HTMLAnchorElement>(null);
  const kept = useFocusKept(() => open.current?.focus());
  const was = useRef(state);
  const [isNews, setIsNews] = useState(false);
  if (was.current !== state) {
    was.current = state;
    if (state === "done") setIsNews(true);
  }
  return (
    // The thread is read out as it changes, and this changes all the time: JobNews says what counts.
    <Post
      as="section"
      ref={card}
      className="job-card"
      open={isOpen(job)}
      aria-labelledby={titleId}
      aria-live="off"
      {...kept}
    >
      <JobRow
        {...{ title, state, quiet, agent, titleId, isNews }}
        line={lineOf(job, told, jobs.list, zone)}
      >
        <JobActs job={job} jobs={jobs} size={34} open={open} />
      </JobRow>
      <StopFailed job={job} jobs={jobs} />
      {job.documents.length > 0 && (
        <ul className="job-documents" aria-label="Documents">
          {job.documents.map((one) => (
            <li key={one.id}>
              <DocumentRow doc={one} onOpen={(opener) => openDocument(one, opener)} />
            </li>
          ))}
        </ul>
      )}
    </Post>
  );
}

const StopFailed = ({ job, jobs }: { job: Job; jobs: Jobs }) =>
  jobs.stops[job.id] === "failed" &&
  isOpen(job) && (
    <p className="error" role="alert">
      Could not stop it. Try again.
    </p>
  );

// ---- Handing it over

/** A postcard from one agent to another, or from the person: what it says, and to whom it goes. */
export function CardTo(props: {
  from: ReactNode;
  words: ReactNode;
  /** All of what it says, where only its beginning is shown. */
  more?: ReactNode;
  note?: string;
  /** Whom it goes to, and what that one does. */
  to: readonly string[];
  stamp?: ReactNode;
}) {
  return (
    <div className="card-to">
      <div className="card-to-says">
        <p className="card-to-from">{props.from}</p>
        <p className="card-to-words selectable">{props.words}</p>
        {props.more}
        {props.note && <p className="card-to-note cut">{props.note}</p>}
      </div>
      <span className="card-to-fold" aria-hidden="true" />
      <div className="card-to-address">
        {props.stamp}
        <ul>
          {props.to.map((line) => (
            <li key={line} className="cut">
              {line}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const FromAgent = ({ from, to }: { from: AgentView; to: AgentView }) => (
  <>
    <Mascot character={from.character} size={24} whole className="card-to-agent" />
    <span className="cut">{`${from.name} to ${to.name}`}</span>
  </>
);
const addressOf = (agent: AgentView) => [
  agent.name,
  ...(agent.main ? ["Main agent"] : agent.job ? [agent.job] : []),
];

/** How long each part of a hand-over takes: it is written, the stamp is on, it folds into the job. */
const TAKES = { 1: 1700, 2: 1400, 3: 650 };
type Stage = keyof typeof TAKES;
/** Plays it once, by a clock of its own: the person may leave the chat in the middle, or come back to it. */
function play(id: string, by: string | undefined, to: string) {
  if (toldNow().get(id)?.stage !== undefined) return;
  const at = (stage: Stage | 0) => {
    tell(id, { stage, by, to });
    if (stage) setTimeout(at, TAKES[stage], stage === 3 ? 0 : stage + 1);
  };
  at(1);
}
/** One that stands in half the column is narrow, and has a line more. */
const tallOf = (wide: number) => (wide < 420 ? 204 : 178);
const FOLDED = 81;

/** Where each card stands while they are handed over: two that are written at once lie side by side. */
export function placesIn(stages: readonly (Stage | 0)[], wide: number) {
  const isBig = (stage?: Stage | 0) => stage === 1 || stage === 2;
  const two = wide >= 620 && stages.filter(isBig).length > 1;
  const half = Math.floor((wide - 10) / 2);
  let [top, left] = [0, 0];
  const at = stages.map((stage, n) => {
    const w = two && isBig(stage) ? half : wide;
    const place = { left, top, width: w, height: isBig(stage) ? tallOf(w) : FOLDED };
    const isPaired = w === half && left === 0 && isBig(stages[n + 1]);
    left = isPaired ? half + 10 : 0;
    if (!isPaired) top += place.height + (w === half ? 10 : 20);
    return place;
  });
  const last = at.at(-1);
  return { at, height: last ? last.top + last.height : 0 };
}

/** The words as they are written, one after the other, and all of them in time. */
function useInk(words: string, writes: boolean): string {
  const all = words.split(/\s+/);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!writes) return;
    const each = Math.min(95, 1300 / all.length);
    let tick: ReturnType<typeof setInterval>;
    const soon = setTimeout(() => {
      tick = setInterval(() => setN((n) => n + 1), each);
    }, 250);
    return () => {
      clearTimeout(soon);
      clearInterval(tick);
    };
  }, [writes, all.length]);
  return writes ? all.slice(0, n).join(" ") : words;
}

const SETTLES = { duration: 0.5, ease: [0.2, 0.8, 0.2, 1] } as const;
/** As it comes up, where the others make room for it. */
const RISES = { duration: 0.55, ease: [0.2, 0.9, 0.2, 1] } as const;

function HandOver(props: {
  job: Job;
  jobs: Jobs;
  stage: Stage;
  at: ReturnType<typeof placesIn>["at"][number];
}) {
  const { job, stage, at } = props;
  const from = useAgents().open;
  const to = useWhose()(job.agent);
  const words = useTold().get(job.id)?.brief ?? job.title;
  const isBig = stage < 3;
  const written = useInk(words, stage === 1);
  const wide = useRef(at.width);
  if (isBig) wide.current = at.width;
  const still = { x: 0, y: 0, rotate: 0, scale: 1, opacity: 1 };
  return (
    <motion.article
      className="hand"
      data-big={isBig || undefined}
      aria-label={`${from.name} hands this to ${to.name}: ${words}`}
      aria-live="off"
      initial={stage === 1 && { ...at, height: 0, y: 70, scale: 0.92, opacity: 0 }}
      animate={{ ...at, y: 0, scale: 1, opacity: 1 }}
      transition={stage === 1 ? RISES : SETTLES}
    >
      <motion.div
        className="hand-card"
        // Folded, it goes as it was: its words do not find other lines on the way.
        style={
          {
            width: isBig ? "100%" : wide.current,
            "--lines": wide.current < 420 ? 5 : 4,
          } as object
        }
        initial={false}
        animate={{ opacity: isBig ? 1 : 0 }}
        transition={{ duration: 0.2 }}
      >
        <CardTo
          from={<FromAgent from={from} to={to} />}
          words={
            <>
              {written}
              {stage === 1 && <span className="caret" />}
            </>
          }
          note={stage === 1 ? `${from.name} writes it` : `${to.name} gets it`}
          to={addressOf(to)}
          stamp={stage === 1 && <StampPlace />}
        />
      </motion.div>
      <motion.div
        className="hand-job"
        inert={isBig}
        initial={false}
        animate={{ opacity: isBig ? 0 : 1 }}
        transition={{ duration: 0.2, delay: isBig ? 0 : 0.26 }}
      >
        <JobCard job={job} jobs={props.jobs} />
      </motion.div>
      {stage > 1 && (
        <span className="hand-stamp">
          <motion.span
            initial={{ x: 14, y: -34, rotate: -18, scale: 1.7, opacity: 0 }}
            animate={still}
            transition={{ duration: 0.5, ease: [0.3, 1.4, 0.5, 1] }}
          >
            <Stamp agent={to} size="m" />
          </motion.span>
        </span>
      )}
    </motion.article>
  );
}

/** The cards of the jobs that one reply asked for. */
export function JobCards({ list, jobs }: { list: readonly Job[]; jobs: Jobs }) {
  const told = useTold();
  const { open } = useAgents();
  const calm = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const wide = useWidth(box, 720);
  // Only as it happens in front of the person: a page that is opened later has the job alone.
  const begins = ({ id, agent }: Job) => jobs.fresh.has(id) && agent !== open.id && !calm;
  const stages = list.map((job) => told.get(job.id)?.stage ?? (begins(job) ? 1 : 0));
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each that begins.
  useEffect(() => {
    for (const [n, job] of list.entries()) if (stages[n]) play(job.id, open.id, job.agent);
  }, [stages.join()]);
  const { at, height } = placesIn(stages, wide);
  const cards = list.map((job, n) => {
    const [stage, place] = [stages[n], at[n]];
    if (stage) return <HandOver key={job.id} {...{ job, jobs, stage, at: place }} />;
    const card = <JobCard key={job.id} job={job} jobs={jobs} />;
    if (!stages.some(Boolean)) return card;
    return (
      <div key={job.id} className="hand" style={place}>
        {card}
      </div>
    );
  });
  return (
    <div className="job-cards" ref={box}>
      {stages.some(Boolean) ? (
        <motion.div
          className="hands"
          initial={{ height: 0 }}
          animate={{ height }}
          transition={stages.includes(1) ? RISES : SETTLES}
        >
          {cards}
        </motion.div>
      ) : (
        cards
      )}
    </div>
  );
}

/** Who hands work on right now, and who gets it, for the sidebar beside the chat. */
export function useHands(): { from: ReadonlySet<string>; to: ReadonlyMap<string, string> } {
  const now = [...useTold().values()].filter(({ stage }) => stage === 1 || stage === 2);
  return {
    from: new Set(now.flatMap(({ by }) => by ?? [])),
    to: new Map(now.flatMap(({ stage, by, to }) => (stage === 2 && by && to ? [[to, by]] : []))),
  };
}

// ---- In the job's own chat

/** How what an agent told a job begins (`FROM_AGENT` and `FROM_ITSELF`, agent/lib/session-view.ts). */
const GIVEN = /^From the (main agent|chat that asked):\n\n/;
export const briefIn = (text: string) => (GIVEN.test(text) ? text.replace(GIVEN, "") : undefined);

/** The card that the job began with, at the top of its own chat. */
export function JobNote(props: {
  /** What it was told, as the hub wrote it down. */
  text: string;
  /** The chat that asked for it. */
  askedIn: string;
  /** When the person asked. */
  since?: string;
}) {
  const { open, all } = useAgents();
  const { person, faces } = useShared();
  const me = faces.get(person)?.name ?? "You";
  const zone = useTimeZone();
  const main = all?.find((one) => one.main);
  const isOwn = open.main || !main || props.text.startsWith("From the chat that asked:");
  const words = briefIn(props.text) ?? props.text;
  const at = Date.parse(props.since ?? "");
  const { time, day } = datesIn(zone);
  const when = day(at) === day(Date.now()) ? `at ${time(at)}` : `on ${day(at)}`;
  const text = useRef<HTMLDivElement>(null);
  const [isLong, setIsLong] = useState(false);
  const [isWhole, setIsWhole] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured anew for other words.
  useLayoutEffect(() => {
    const el = text.current?.querySelector(".card-to-words");
    setIsLong(!!el && el.scrollHeight > el.clientHeight + 1);
  }, [words]);
  return (
    <article
      ref={text}
      className="job-note"
      data-whole={isWhole || undefined}
      aria-label={`${isOwn ? "You" : main.name} to ${open.name}: ${words}`}
    >
      <CardTo
        from={
          <Link
            to="/chat/$id"
            params={{ id: props.askedIn }}
            aria-label={`${isOwn ? "You" : main.name} to ${open.name}. Back to the chat that asked`}
          >
            {isOwn ? (
              <>
                <Face name={me} size={20} tone={0} />
                <span className="cut">{`You to ${open.name}`}</span>
              </>
            ) : (
              <FromAgent from={main} to={open} />
            )}
          </Link>
        }
        words={words}
        more={
          (isLong || isWhole) && (
            <Button kind="bare" small className="card-to-more" onClick={() => setIsWhole(!isWhole)}>
              {isWhole ? "Show less" : "Show all"}
            </Button>
          )
        }
        note={at ? `You asked ${when}` : undefined}
        to={addressOf(open)}
        stamp={<Stamp agent={open} size="m" state={open.off ? "Off" : "Idle"} />}
      />
    </article>
  );
}

/**
 * Its own chat until it begins: the card that it will begin with, and under that how it stands, with what it
 * waits for. `jobs` are those of the chat that asked, once they are read.
 */
export function JobWaits(props: { job: OwnJob; jobs?: Jobs; askedIn: string }) {
  const { jobs, askedIn } = props;
  const { open, of } = useAgents();
  const { id } = props.job;
  const told = { ...props.job, ...useTold().get(id) };
  const job = jobs?.list.find((one) => one.id === id) ?? props.job;
  const { title, state, quiet, since } = job;
  const zone = useTimeZone();
  const by = of(askedIn).id === open.id ? "chat that asked" : "main agent";
  return (
    <>
      <JobNote text={`From the ${by}:\n\n${told.brief ?? title}`} askedIn={askedIn} since={since} />
      <Post as="section" className="job-card" open={isOpen(job)} aria-label={title}>
        <JobRow
          {...{ title, state, quiet, agent: open }}
          line={
            // Nothing runs for one that is off, and the line goes on with this one as it is on again.
            state === "in_line" && open.off
              ? `In line, ${open.name} is off`
              : lineOf(job, told, jobs?.list, zone)
          }
        >
          {jobs && <JobActs job={job} jobs={jobs} size={34} isHere />}
        </JobRow>
        {jobs && <StopFailed job={job} jobs={jobs} />}
      </Post>
    </>
  );
}

// ---- At work, behind the message box

/** One that takes another's place, or that something moves, takes no press meant for what was there. */
function Held(props: { moved: string; children: ReactNode }) {
  return (
    <div className="tuck-held" {...useHeld(props.moved)}>
      {props.children}
    </div>
  );
}

/** What a job asks: its yes and no beside it. */
function TuckAsk(props: {
  item: OpenItem;
  asks: YesOrNo;
  agent: AgentView;
  more: number;
  state?: AnswerState;
  onAnswer(given: Answer): void;
}) {
  const { asks, state, item } = props;
  const titleId = useId();
  const isBusy = state === "sending";
  const isOver = state === "sent" || state === "already";
  const [box, fits] = useFits();
  const isLong = asks.lines.length > 0 || (asks.rest?.length ?? 0) > 120;
  const [yes, ...rest] = asks.options;
  // A no covers nothing, and any other choice as much as the first.
  const others = fits || item.kind === "approval" ? rest : [];
  return (
    <section
      className="tuck-ask"
      aria-label={forJob(item.job?.title)}
      aria-describedby={titleId}
      aria-busy={isBusy}
      data-long={isLong || undefined}
    >
      <div className="tuck-asks">
        <Stamp agent={props.agent} size="s" state="Needs you" />
        {/* All that the yes covers: nobody says it to what they cannot see. */}
        <div ref={box} className="tuck-words covers" data-cut={!fits || undefined}>
          <TuckFrom item={item} more={props.more} />
          <h3 aria-level={2} id={titleId}>
            {asks.title}
          </h3>
          <Covered of={asks} />
        </div>
      </div>
      {isOver ? (
        <Closed state={state} />
      ) : (
        <div className="tuck-acts">
          {others.map((option) => (
            <Button
              key={option.id}
              size={36}
              waiting={isBusy}
              onClick={() => props.onAnswer({ optionId: option.id })}
            >
              {option.label}
            </Button>
          ))}
          {fits ? (
            <Button
              kind="do"
              size={36}
              waiting={isBusy}
              onClick={() => props.onAnswer({ optionId: yes.id })}
            >
              {yes.label}
            </Button>
          ) : (
            <Link className="btn do" data-size="36" to="/inbox" search={{ item: item.id }}>
              Read it first
            </Link>
          )}
        </div>
      )}
      {isBusy && (
        <p className="sr-only" role="status">
          Sending your answer
        </p>
      )}
      {state === "failed" && (
        <p className="error" role="alert">
          Could not send your answer. Try again.
        </p>
      )}
    </section>
  );
}

const TuckFrom = ({ item, more }: { item: OpenItem; more: number }) => (
  <p className="tuck-from">
    <span className="cut">{item.job?.title}</span>
    {more > 0 && <span>{`${more} more`}</span>}
  </p>
);

/**
 * What is at work and out of sight, tucked behind the message box. It opens into all that is open, and a
 * question makes it rise.
 */
export function JobsAtWork(props: {
  jobs: Jobs;
  /** The chat is read to its end, so a job whose card is not in it has none. */
  isRead: boolean;
  /** The turn that still runs: what it has just begun gets its card with the reply. */
  liveTurn?: string;
  /** What a yes or no asks; unset for a question that takes more than that. */
  asks(item: OpenItem): YesOrNo | undefined;
  /** Any other question, whole. */
  question(item: OpenItem): ReactNode;
  /** Changes with whatever moves it on the page. */
  moved: string;
}) {
  const { jobs } = props;
  const told = useTold();
  const zone = useTimeZone();
  const whose = useWhose();
  const [isOut, setIsOut] = useState(false);
  const lined = (job: Job) => job.state === "in_line";
  const open = jobs.list.filter(isOpen).toReversed();
  // As they were asked for, and what waits in line after what is at work.
  const all = [...open.filter((job) => !lined(job)), ...open.filter(lined)];
  const [ask, ...more] = jobs.asks;
  const isComing = ({ id, askedTurn }: Job) =>
    askedTurn === props.liveTurn && jobs.fresh.has(id) && told.get(id)?.inSight === undefined;
  const isShown = ({ id }: Job) => !!told.get(id)?.inSight || !!told.get(id)?.stage;
  const isAway = props.isRead && all.some((job) => !isShown(job) && !isComing(job));
  const box = usePlan()?.box;
  const inside = useRef<HTMLDivElement>(null);
  const tall = useTallIn(inside, ask?.id);
  const rows = useRef<HTMLUListElement>(null);
  const line = (job: Job) => lineOf(job, told.get(job.id), jobs.list, zone);
  const rowsTall = useTallIn(rows, [isOut, !!ask, ...all.map(line)].join("\n"), tallOfRows);
  const toggle = useRef<HTMLButtonElement>(null);
  const kept = useFocusKept(() => toggle.current?.focus());
  const [first] = all;
  if (!ask && (!first || !isAway)) return null;
  const inLine = all.filter(lined).length;
  const atWork = all.length - inLine;
  const count = atWork ? `${upper(inWords(atWork))} at work` : `${upper(inWords(inLine))} in line`;
  const whole = atWork && inLine ? `${count}, ${inWords(inLine)} in line` : count;
  // It ends under the tabs, however low the window is.
  const most = box ? Math.max(120, box.y - 48 - 30) : 330;
  const height = ask ? tall : isOut ? Math.min(50 + rowsTall, 330, most) : 42;
  const says = ask && props.asks(ask);
  const answers = (given: Answer) => ask && jobs.answer(ask, given);
  return (
    <section
      className="tuck"
      aria-label="At work"
      style={{ "--tall": `${height}px`, "--most": `${most}px` } as object}
      {...kept}
    >
      <div className="tuck-in">
        {all.length > 2 && <span className="tuck-leaf far" />}
        {all.length > 1 && <span className="tuck-leaf" />}
        <div className="tuck-body">
          {ask ? (
            <div ref={inside}>
              <Held key={ask.id} moved={props.moved}>
                {says ? (
                  <TuckAsk
                    item={ask}
                    asks={says}
                    agent={whose(jobs.list.find(({ id }) => id === ask.job?.id)?.agent ?? "")}
                    more={more.length}
                    state={jobs.states[ask.id]}
                    onAnswer={answers}
                  />
                ) : (
                  <section className="tuck-other goes-on" aria-label={forJob(ask.job?.title)}>
                    <TuckFrom item={ask} more={more.length} />
                    {props.question(ask)}
                  </section>
                )}
              </Held>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="tuck-head"
                ref={toggle}
                aria-expanded={isOut}
                aria-label={isOut ? whole : `${count}. Show them`}
                onClick={() => setIsOut(!isOut)}
              >
                {isOut || !first ? (
                  <span className="tuck-says">{whole}</span>
                ) : (
                  <>
                    {first.state === "working" && <Ring />}
                    <span className="tuck-says cut">
                      {first.title} <span>{line(first)}</span>
                    </span>
                    <span className="tuck-count">{count}</span>
                  </>
                )}
                <Icon name="chevron" size={13} pen={2.2} />
              </button>
              {isOut && (
                <ul className="tuck-list" ref={rows}>
                  {all.map((job) => (
                    <li key={job.id}>
                      <Stamp agent={whose(job.agent)} size="xs" state={POSE[job.state]} />
                      <div className="tuck-words">
                        <h3 aria-level={2} className="cut">
                          {job.title}
                        </h3>
                        <p className="job-line" data-whole={isWhole(job) || undefined}>
                          {job.state === "working" && <Ring size={11} />}
                          <span className={isWhole(job) ? undefined : "cut"}>{line(job)}</span>
                        </p>
                        <StopFailed job={job} jobs={jobs} />
                      </div>
                      <JobActs job={job} jobs={jobs} size={32} />
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

const tallOfAsk = (el: HTMLElement) => el.offsetHeight || 92;
/** Of a list that scrolls, all its rows: 56 each, or more where a line takes several. */
const tallOfRows = (list: HTMLElement) =>
  [...list.children].reduce((sum, row) => sum + ((row as HTMLElement).offsetHeight || 56), 0);

/** How tall a question is, which is as long as it is, or the rows of a list. */
function useTallIn(at: RefObject<HTMLElement | null>, key?: string, of = tallOfAsk): number {
  const [tall, setTall] = useState(92);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another question is another element.
  useLayoutEffect(() => {
    const el = at.current;
    if (!el) return;
    const read = () => setTall(of(el));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [at, key]);
  return tall;
}

/** For a screen reader: how a job stands, once each time that changes, and nothing of the first look. */
export function JobNews({ list }: { list?: readonly Job[] }) {
  const [told, setTold] = useState<{ stands?: ReadonlyMap<string, string>; news: string }>({
    news: "",
  });
  const { stands } = told;
  const changed = (list ?? []).filter((job) => saysOf(job) && stands?.get(job.id) !== saysOf(job));
  if (list && (!stands || changed.length)) {
    const says = changed.map((job) => `${job.title}: ${saysOf(job).replace(/\.?$/, ".")}`);
    setTold({
      stands: new Map(list.map((job) => [job.id, saysOf(job)])),
      news: stands ? says.join(" ") : "",
    });
  }
  return (
    <p className="sr-only job-news" role="status">
      {told.news}
    </p>
  );
}
