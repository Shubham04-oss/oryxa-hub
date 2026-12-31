// The card of a job, in the chat that asked for it: what it is, how it stands, what it asks, and Stop.
// Dashed while it is open, solid once it has ended.
import { Link } from "@tanstack/react-router";
import { type EveMessage, useEveAgent } from "eve/react";
import { type ReactNode, useId, useRef, useState } from "react";
import type { OpenItem } from "./data/inbox.ts";
import { isOpen, type Job, type Jobs } from "./data/jobs.ts";
import { type Panel, useFocusKept, usePanel } from "./panel.tsx";
import { toolRow } from "./tool-row.tsx";
import { Button, Icon, useAgain, useHeld } from "./ui.tsx";

const SAYS: Record<Exclude<Job["state"], "failed">, string> = {
  in_line: "In line",
  working: "Working",
  paused: "Paused. Your Mac is asleep or the app is closed.",
  asking: "Needs your answer",
  done: "Done",
  stopped: "Stopped",
};
const WHY: Record<NonNullable<Job["why"]>, string> = {
  limit: "Your plan is used up for now.",
  signed_out: "Sign in to Claude or Codex again.",
  mac_closed: "The Mac app was closed.",
  mac_away: "Your Mac was away for over a day.",
  updated: "The hub was updated.",
  error: "Something went wrong.",
};
const QUIET = "Nothing heard for an hour. The Mac app may be asking you something.";

/** How it stands, in words, without what it does now. */
function saysOf({ state, why, quiet }: Job): string {
  if (state === "failed") return `Could not finish.${why ? ` ${WHY[why]}` : ""}`;
  return state === "working" && quiet ? QUIET : SAYS[state];
}

/** The most jobs whose streams a page holds open. The hub lets three of a person's work at once. */
const FOLLOWED = 3;
const isFollowed = ({ state, quiet, session }: Job) => state === "working" && !quiet && !!session;

/** The hub's clock and eve's are not one. */
const APART_MS = 5000;

/**
 * The jobs by the message their card stands under: the reply that asked for them. Under none are those
 * without one, while they are open, and any that ended since this page has shown it.
 */
export function placesOf(
  jobs: Jobs | undefined,
  lines: readonly { message: EveMessage }[],
  /** When a turn of this session began. */
  beganAt: ((turnId: string) => string | undefined) | undefined,
): ReadonlyMap<EveMessage | undefined, readonly Job[]> {
  const places = new Map<EveMessage | undefined, Job[]>();
  for (const job of jobs?.list.toReversed() ?? []) {
    const began = Date.parse((job.askedTurn && beganAt?.(job.askedTurn)) || "");
    // eve numbers the turns of every session from the start: one that began later is another.
    const isHere = began <= Date.parse(job.since) + APART_MS;
    const place = isHere
      ? lines.findLast(
          ({ message: { role, metadata } }) =>
            role !== "user" && metadata?.turnId === job.askedTurn,
        )?.message
      : undefined;
    if (place || isOpen(job) || jobs?.known.has(job.id))
      places.set(place, [...(places.get(place) ?? []), job]);
  }
  return places;
}

/** Its last step while that runs, as the chat's own live row says it. */
function DoesNow({ id, session }: { id: string; session: string }) {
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
  return row?.live && <span className="trunc">{` · ${row.says}`}</span>;
}

/** What it asks. Keyed by the question, as one that takes another's place takes no press meant for that. */
function Held({ children }: { children: ReactNode }) {
  return <div {...useHeld()}>{children}</div>;
}

// ponytail: the panel's Documents view comes with a branch of its own. Until both are in, they are only
// named here; from then on this type can go.
type WithDocuments = Panel & {
  openDocument?(id: string, options: { title: string; opener: HTMLElement | null }): void;
};

export function JobCard(props: {
  job: Job;
  jobs: Jobs;
  /** What an item of the Inbox asks, with the way to answer it. */
  question: (item: OpenItem) => ReactNode;
}) {
  const { job, jobs } = props;
  const { id, title, session } = job;
  const titleId = useId();
  const panel: WithDocuments = usePanel();
  const open = useRef<HTMLAnchorElement>(null);
  const kept = useFocusKept(() => open.current?.focus());
  const stop = jobs.stops[id];
  const isStopping = stop === "stopping";
  const asks = jobs.asks.find((item) => item.job?.id === id);
  const follows = jobs.list.filter(isFollowed).slice(0, FOLLOWED);
  return (
    // The thread is read out as it changes, and this changes all the time: JobNews says what counts.
    <section
      className="ask job"
      data-open={isOpen(job) || undefined}
      aria-labelledby={titleId}
      aria-live="off"
      {...kept}
    >
      <div className="job-head">
        <div className="ask-words">
          <h2 id={titleId}>{title}</h2>
          <p className="job-line">
            <span>{saysOf(job)}</span>
            {session && follows.some((one) => one.id === id) && (
              <DoesNow key={session} id={id} session={session} />
            )}
          </p>
        </div>
        <div className="job-buttons">
          {session && (
            <Link
              ref={open}
              to="/chat/$id"
              params={{ id }}
              className="btn other small"
              aria-label={`Open ${title}`}
            >
              Open
            </Link>
          )}
          {isOpen(job) && (
            <Button
              small
              waiting={isStopping}
              aria-label={`${isStopping ? "Stopping" : "Stop"} ${title}`}
              onClick={() => void jobs.stop(id)}
            >
              {isStopping ? "Stopping…" : "Stop"}
            </Button>
          )}
        </div>
      </div>
      {stop === "failed" && isOpen(job) && (
        <p className="error" role="alert">
          Could not stop it. Try again.
        </p>
      )}
      {asks && <Held key={asks.id}>{props.question(asks)}</Held>}
      {job.documents.length > 0 && (
        <ul className="job-documents" aria-label="Documents">
          {job.documents.map((one) => {
            const name = (
              <>
                <Icon name="page" size={12} />
                <span className="trunc">{one.title}</span>
              </>
            );
            return (
              <li key={one.id} title={one.title}>
                {panel.openDocument ? (
                  <Button
                    small
                    className="job-document"
                    onClick={({ currentTarget: opener }) =>
                      panel.openDocument?.(one.id, { title: one.title, opener })
                    }
                  >
                    {name}
                  </Button>
                ) : (
                  <span className="job-document">{name}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** For a screen reader: how a job stands, once each time that changes, and nothing of the first look. */
export function JobNews({ list }: { list?: readonly Job[] }) {
  const [told, setTold] = useState<{ stands?: ReadonlyMap<string, string>; news: string }>({
    news: "",
  });
  const { stands } = told;
  const changed = (list ?? []).filter((job) => stands?.get(job.id) !== saysOf(job));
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
