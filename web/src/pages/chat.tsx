// Chat with one of the person's agents: a new one starts with the box and their day under it, an open one is
// its messages with the box under them. What the agent asks the person stands at the end of them, or on the
// box where a tool lies over the chat.
import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import {
  Client,
  ClientError,
  conversationOf,
  SessionFailedError,
  SessionNotActiveError,
  type SessionStreamEvent,
  TurnFailedError,
} from "eve/client";
import {
  activeTurn,
  call,
  data,
  deliveries,
  delivery,
  openInteractions,
  part as partOf,
  runs,
  type SessionView,
  session as sessionOf,
  turn,
  turns,
} from "eve/events";
import { type EveMessage, type EveToolPart, useEveAgent } from "eve/react";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type AgentView, useAgents } from "../agents.tsx";
import { useSession } from "../auth.tsx";
import { AgentBrowser, lastBrowser } from "../browser-pane.tsx";
import { Choice, inWords, type OnBox, Questions, type Said, withAsks } from "../choice.tsx";
import { Composer, SeatPicker, type Whom } from "../composer.tsx";
import { calledIn } from "../data/agents.ts";
import { isCode, whoIsSignedIn } from "../data/auth.ts";
import { handBrowser } from "../data/browser.ts";
import {
  type Box,
  beginBox,
  boxOf,
  type FilePart,
  firstLineOf,
  type Held,
  hasGone,
  heldIn,
  type InBox,
  isIn,
  isKept,
  isTheirs,
  joined,
  keepHeld,
  loadChat,
  type Message,
  mainChat,
  markGone,
  moveBox,
  newChatId,
  type Out,
  onGiven,
  putBack,
  putBackOnce,
  type SavedChat,
  saveChat,
  sessionIn,
  takeSaid,
  touchChat,
  unbeginBox,
} from "../data/chats.ts";
import {
  type AppId,
  type AppState,
  appName,
  isAppId,
  listConnections,
  rememberConnectReturn,
  startConnection,
} from "../data/connections.ts";
import { frameChanged, hubReachable, loadTimeZone, useTimeZone } from "../data/frame.ts";
import { hub } from "../data/hub.ts";
import { type OpenItem, withTickets } from "../data/inbox.ts";
import { isOpen, type Jobs, useJobs } from "../data/jobs.ts";
import {
  latestMacStatus,
  MAC_PROMPT_TOOL,
  MAC_STATUS_DATA,
  type MacStatus,
  macPromptIn,
} from "../data/mac-prompt.ts";
import { dateIn, datesIn, daysIn } from "../data/settings.ts";
import {
  APPS,
  type App,
  answering,
  canPickWork,
  check,
  comesBack,
  hasCome,
  isOldMac,
  keepSeat,
  keptGone,
  keptPicks,
  type Lent,
  type Look,
  likedOf,
  momentOf,
  noteUsedUp,
  onPicked,
  ownOf,
  type Picks,
  picking,
  type Seat,
  seatHeaders,
  type ThisMac,
  type To,
} from "../data/this-mac.ts";
import { type Day, DayLine, DayPick } from "../days.tsx";
import { DocumentCard, documentsIn } from "../document.tsx";
import { FileCard, filesIn } from "../file-card.tsx";
import { FilesTool, filesOf } from "../files.tsx";
import {
  briefIn,
  type JobAsks,
  JobCards,
  JobNews,
  JobNote,
  JobsAtWork,
  JobsHeard,
  JobWaits,
  placesOf,
} from "../job-card.tsx";
import { BrowserSmall } from "../mac-browser.tsx";
import { MacPromptCard } from "../mac-prompt.tsx";
import { AgentText } from "../markdown.tsx";
import { MineFiles, MineWords, type SentFile } from "../mine.tsx";
import { NewChat } from "../new-chat.tsx";
import { isLooking, notify } from "../notify.ts";
import { useNow } from "../now.ts";
import { AppLogo, lineOf, ownApps, useHasCome, useLooks, WayOut } from "../own-app.tsx";
import {
  MessageBox,
  RowEnd,
  SeatPlace,
  ToolWaits,
  useAgentDoing,
  useFocusKept,
  usePanel,
  usePlan,
} from "../panel.tsx";
import { bytesIn } from "../parts/file.tsx";
import { Sign } from "../parts/sign.tsx";
import { areTickets, type TicketChoice, Tickets } from "../parts/ticket.tsx";
import { formatToolArgs } from "../results/args.ts";
import { CardOf, doingOf, inputIn, keepsCard } from "../results/index.tsx";
import { writtenBy } from "../results/letter.tsx";
import { Posts } from "../results/posts.tsx";
import { type Around, AroundIt } from "../results/result.tsx";
import { type Lost, lostIn, Trouble } from "../results/trouble.tsx";
import { sawChat } from "../seen.ts";
import { useShared } from "../shared.tsx";
import { runsThere, type Said as SaidIn, StepsTool, stepsIn } from "../steps.tsx";
import { useOpenTabs } from "../tabs.tsx";
import {
  actLabel,
  ChangeWords,
  describeAppTool,
  field,
  isActing,
  isOnScreen,
  isPageHeld,
  profileChanges,
  type Row,
  ToolRow,
  toolRow,
  unfinished,
} from "../tool-row.tsx";
import {
  type AgentState,
  type Answer,
  type AnswerState,
  Button,
  Icon,
  IconButton,
  type IconName,
  Loaded,
  Mascot,
  Notice,
  useAgain,
  useHeld,
  useLoad,
} from "../ui.tsx";
import { type Timing, useWork, Working, WorkTime } from "../work-time.tsx";
import { APP_PRIVACY_NOTE, appIcon } from "./apps.tsx";

type Failure =
  | "failed"
  | "stranded"
  | "ended"
  | "too-large"
  | "unreachable"
  | "expired"
  | "signed-out"
  | "no-organization"
  | "removed"
  | "no-mac"
  | "not-offered"
  | "asleep"
  | "off";

/**
 * What went wrong, from the hub's answer. eve's ClientError carries the HTTP status and the body's
 * top-level `code`; no response at all, or the hub unable to check sign-in (503), is "unreachable".
 */
export function classify(error: unknown): Failure {
  if (ClientError.is(error)) {
    const { status, code } = error;
    if (status === 401 && code === "invalid_token") return "expired";
    // No session cookie at all: eve's own refusal.
    if (status === 401 && code === "unauthorized") return "signed-out";
    // A same-origin browser always sends Origin, so this means something in between broke it.
    if (status === 403 && code === "cross_site_request") return "unreachable";
    if (status === 403 && code === "organization_required") return "no-organization";
    if (status === 403 && code === "person_removed") return "removed";
    if (status === 503 && code === "auth_unavailable") return "unreachable";
    // Not the hub's own words: Cloudflare or the load balancer, while the hub is restarted.
    if (status >= 502 && code === "http_error") return "unreachable";
    if (code === "session_stranded") return "stranded";
    if (status === 413) return "too-large";
    if (status === 409 && code === "mac_not_connected") return "no-mac";
    if (status === 409 && code === "app_not_offered") return "not-offered";
    if (status === 409 && code === "agent_paused") return "off";
    return "failed";
  }
  if (TurnFailedError.is(error)) return "failed";
  // Not one that is still being made ready, which takes the message a moment later.
  if (SessionNotActiveError.is(error) && !error.retryable) return "ended";
  if (SessionFailedError.is(error)) return "ended";
  return "unreachable";
}

/**
 * Runs a hub call; when the session is refused as invalid, renews it once and tries again. A refused
 * renewal, or a second refusal, sends the person to sign in again. Nothing else is retried.
 */
export async function retryOnExpired<T>(
  run: () => Promise<T>,
  refresh: () => Promise<boolean>,
  signInAgain: () => void,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (classify(error) === "signed-out") signInAgain();
    if (classify(error) !== "expired") throw error;
    if (!(await refresh())) {
      signInAgain();
      throw error;
    }
  }
  try {
    return await run();
  } catch (error) {
    const again = classify(error);
    if (again === "expired" || again === "signed-out") signInAgain();
    throw error;
  }
}

/** eve takes nothing more in that session. */
const isOver = (failure?: Failure): failure is "stranded" | "ended" =>
  failure === "stranded" || failure === "ended";

type Prompt = ReturnType<typeof openInteractions>[number];
/** What a card asks, which the Inbox has too, without the rest of its turn. */
export type Asked = Pick<Prompt, "request" | "call">;
type AskedInput = Extract<Prompt["call"], { input?: unknown }>["input"];

/**
 * The last paragraph of a reply that paused as their Mac fell asleep (agent/lib/mac-model.ts). It goes
 * on to warn of an action that may have run, if one was under way.
 */
const ASLEEP_END = /(?:^|\n\n)(Your Mac is asleep\.[^\n]*)$/;

/** A reply that ends on such words: them, and its parts with only `left` of them. */
function endOf(message: EveMessage | undefined, words: RegExp) {
  const at = message?.parts.findLastIndex((part) => part.type === "text") ?? -1;
  const last = message?.parts[at];
  if (!message || message.role === "user" || last?.type !== "text") return;
  const end = words.exec(last.text);
  if (!end) return;
  const before = last.text.slice(0, end.index);
  const partsWith = (left = "") =>
    message.parts.with(at, { ...last, text: left ? `${before}\n\n${left}` : before });
  return { end, partsWith };
}

/** A reply that paused for their Mac: its parts without those words, and them; undefined of any other. */
function beforeSleep(message?: EveMessage) {
  const asleep = endOf(message, ASLEEP_END);
  return asleep && { parts: asleep.partsWith(), notice: asleep.end[1] };
}

/**
 * The last paragraph of a reply that the person's own app could not finish (agent/lib/mac-model.ts). It
 * too goes on to warn of an action that may have run. In older replies the place to sign in was This Mac.
 */
const BROKE_OFF =
  /(?:^|\n\n)(?:Your (Claude|Codex) plan is used up (for now|until [^.\n]+)|(Claude|Codex) is signed out on your Mac\. Sign in from Settings → (?:Models and usage|This Mac), then ask again|(Claude|Codex) could not finish this on your Mac)\.(?: ([^\n]+))?$/;

/** Which app a reply broke off with, why, and its parts without the words that say so. */
function brokeOff(message?: EveMessage) {
  const broke = endOf(message, BROKE_OFF);
  if (!broke) return;
  const [, used, when, out, failed, warning] = broke.end;
  return {
    app: (used ?? out ?? failed)?.toLowerCase() as App,
    why: used ? ("limit" as const) : out ? ("signed_out" as const) : ("failed" as const),
    /** Until when, in the reply's own words, if it said so. */
    until: when?.startsWith("until ") ? when.slice(6) : undefined,
    parts: broke.partsWith(warning),
  };
}

/** Who a model is, by the name eve saved it under: `mac/claude` is agent/lib/mac-model.ts's. */
const seatOf = (modelId: string | undefined): Seat | undefined => {
  if (!modelId) return undefined;
  return APPS.find((app) => modelId === `mac/${app}`) ?? "cloud";
};

/** How long after the person left the hub may still take in a message that was on its way. */
const LATE_MS = 10_000;

/** eve drops a request as its page is left, though the hub may have it. */
const isDropped = (error: unknown) => error instanceof Error && error.name === "AbortError";

/** How long a plan that is used up "for now" is taken to be so. */
const UNTIMED_LIMIT_MS = 3_600_000;

/** How long a message waits for the one writing to stop. */
const STOP_WAIT_MS = 20_000;

/** The last message this page sent: to whom, and as eve took it, once it has. */
type Sent = { seat: Seat; message: Message; as?: { deliveryId: string } };
/** Who is writing, or is about to: eve shows a message's turn only some time after it took it. */
function writerOf(view: SessionView, sent: Sent | undefined): Seat | undefined {
  const seen = sent?.as && delivery(view, sent.as.deliveryId);
  if (sent && !seen?.turnId && seen?.status !== "settled") return sent.seat;
  const now = activeTurn(view);
  // Its next step has no model yet.
  const run = now && runs(view, now).findLast(({ modelId }) => modelId);
  return now && (seatOf(run?.modelId) ?? sent?.seat);
}

/** The turns that the hub dropped as they were sent before Stop (`TAKEN_BACK`, agent/lib/session-view.ts). */
const takenBackIn = (view: SessionView) =>
  new Set(data(view, { kind: "taken-back" }).map(({ turnId }) => turnId));

/** Where eve has one that was sent: nowhere in the chat until its turn is there. */
const seenOf = (view: SessionView, { deliveryId }: Out) =>
  deliveryId === undefined ? undefined : delivery(view, deliveryId);
const isShown = (view: SessionView, one: Out) => {
  const seen = seenOf(view, one);
  return !!seen?.turnId || seen?.status === "settled";
};
/** Whether it is known what became of it: it was heard, or dropped. */
const isDecided = (view: SessionView, one: Out) => {
  const { turnId, status } = seenOf(view, one) ?? {};
  if (status === "settled") return true;
  return !!turnId && (takenBackIn(view).has(turnId) || runs(view, { turnId }).length > 0);
};

/** eve took it in, and its session ended before a turn was given it. */
const isFailed = (view: SessionView, one: Out) => {
  const { turnId, outcome } = seenOf(view, one) ?? {};
  return outcome === "failed" && !turnId;
};
/** Its words and files, for the box: a new message once they are sent. */
const unsentOf = ({ message: { text, files } }: Out): Message => ({ text, files });

/** Tells who wrote each reply, from what eve saved with it, so that it holds after a reload. */
export function writersIn(view: SessionView): (message: EveMessage) => Seat | undefined {
  const all = runs(view);
  return ({ parts, metadata }) => {
    const ids = parts.map((part) =>
      part.type === "tool"
        ? call(view, part.callId)?.runId
        : part.type === "text" && part.id && partOf(view, part.id)?.runId,
    );
    const id = ids.find(Boolean);
    // What is still being written has no run of its own yet: it is the turn's last.
    const run = all.findLast(({ runId, turnId }) =>
      id ? runId === id : turnId !== undefined && turnId === metadata?.turnId,
    );
    return seatOf(run?.modelId);
  };
}

/** How a reminder begins (`REMINDER`, agent/lib/session-view.ts): the hub posts it as it does a rest. */
const isReminder = ({ parts: [first] }: EveMessage) =>
  first?.type === "text" && first.text.startsWith("\u2063Reminder:");

/** The hub's message to the agent with the results of jobs (`FROM_JOB`, agent/lib/session-view.ts). */
const isHandOver = (message: EveMessage) =>
  message.role === "user" && textOf(message).startsWith("\u2063From a job of theirs:");
/** Without those: nothing here may take one for the person's words. */
const withoutHandOvers = (messages: readonly EveMessage[]) =>
  messages.filter((one) => !isHandOver(one));

/** All of one of eve's sessions as it stands, one that takes nothing more included. */
const readSession = async (sessionId: string) =>
  conversationOf((await new Client({ baseUrl: "" }).sessions.attach(sessionId).snapshot()).events);
type Read = Awaited<ReturnType<typeof readSession>>;
/** One of the main chat's sessions before this one, and what was said in it, once that is read. */
type Past = {
  id: string;
  saidAt?: (message: EveMessage) => string | undefined;
  /** What the person asked last in it, if its reply died with the session. */
  unanswered?: Message;
} & Partial<SaidIn>;
function pastOf(id: string, { view, messages }: Read, sent?: Sent): Past {
  const turnId = diedIn(view);
  const asked = messages.filter(
    (one) => one.role === "user" && one.metadata?.turnId === turnId && !isHandOver(one),
  );
  // This page still has its files, of which eve keeps the names alone.
  const isMine = !!sent?.as && delivery(view, sent.as.deliveryId)?.turnId === turnId;
  const own = isMine && asked.length === 1 ? sent.message : joined(asked.map(saidIn));
  return {
    id,
    messages: withoutTakenBack(messages, takenBackIn(view), new Set()),
    timeOf: (callId) => call(view, callId),
    saidAt: saidAtIn(view),
    ...(turnId && asked.length && { unanswered: own }),
  };
}
/** The last turn of a session that takes nothing more, if that did not come to its end. A stop is an end. */
function diedIn(view: SessionView): string | undefined {
  const dropped = takenBackIn(view);
  const last = turns(view).findLast(({ turnId }) => !dropped.has(turnId));
  if (!last || last.outcome === "completed") return;
  const { turnId, outcome } = last;
  // eve calls a turn that died with its session cancelled too, but what it was asked failed.
  const isStopped =
    outcome === "cancelled" &&
    !deliveries(view, { turnId }).some((one) => one.outcome === "failed");
  return isStopped ? undefined : turnId;
}
/** When the turn of a message began. */
const saidAtIn =
  (view: SessionView) =>
  ({ metadata }: EveMessage) =>
    metadata?.turnId === undefined ? undefined : turn(view, metadata.turnId)?.startedAt;
/** How long a call ran, from when it was cleared to: the time it waited for the person's yes is not in that. */
const tookIn = (view: SessionView, events: readonly SessionStreamEvent[]) => (callId: string) => {
  const began = events.find((one) => one.type === "call.started" && one.data.callId === callId);
  const ms = Date.parse(call(view, callId)?.endedAt ?? "") - Date.parse(began?.meta.at ?? "");
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
};
/** How long the main chat has to last in one session before this page has the hub begin another. */
const RENEWED_MS = 30_000;

/**
 * The messages to show. A reply that paused and its rest, which eve keeps as two turns, are the one reply
 * they are. What the hub said to the agent goes last: the reply to that is no rest of the one before.
 */
export function wholeReplies(messages: readonly EveMessage[]): EveMessage[] {
  const whole: EveMessage[] = [];
  for (const message of messages) {
    const paused = whole.at(-1);
    const isRest = message.role !== "user" && !isReminder(message);
    const before = isRest ? beforeSleep(paused)?.parts : undefined;
    if (!paused || !before) {
      whole.push(message);
      continue;
    }
    // It may have broken off in the middle of a word.
    const [half, [next, ...more]] = [before.at(-1), message.parts];
    const parts =
      half?.type === "text" && half.text && next?.type === "text"
        ? [...before.slice(0, -1), { ...half, text: half.text + next.text }, ...more]
        : [...before, ...message.parts];
    whole[whole.length - 1] = { ...paused, parts };
  }
  return withoutHandOvers(whole);
}

/** Home, which the main chat is until something is said there. `isUnused`: nothing ever was. */
type AsHome = (isUnused: boolean) => ReactNode;

/**
 * The open conversation, and what opens over it: Settings, which has no conversation in its own
 * address, so the last one stays, with what was typed and what is running.
 */
export function ChatPage({ day }: { day: AsHome }) {
  const { id: open } = useParams({ strict: false });
  const [last, setLast] = useState(() => open ?? newChatId());
  if (open && open !== last) setLast(open);
  return (
    <>
      <OpenChat key={open ?? last} id={open ?? last} day={day} />
      <Outlet />
    </>
  );
}

/** For someone who was removed from the team: only the way out is offered. */
function NotInTeam(props: { onSignOut: () => void }) {
  return (
    <section className="chat" data-alone>
      <Notice role="alert" quiet={{ label: "Sign out", onPick: props.onSignOut }}>
        You are no longer in this team.
      </Notice>
    </section>
  );
}

/** Asks the hub which eve session the conversation is, if any, and whom it is with, before opening it. */
function OpenChat({ id, day }: { id: string; day: AsHome }) {
  const { learn } = useAgents();
  const { person: { id: person = "" } = {}, signOut } = useSession();
  const [load, retry] = useLoad(async () => {
    const saved = await loadChat(id).catch((error) => {
      if (isCode(error, "person_removed")) return undefined;
      throw error;
    });
    if (!saved) return;
    const sessionId = saved.session ? undefined : sessionIn(person, id);
    if (sessionId) saved.session = { sessionId, streamIndex: 0 };
    // The hub has not heard of one whose first message still waits here.
    learn(id, saved.agent ?? heldIn(person, id)[0]?.agent, saved.title);
    return saved;
  });
  // The panel beside it must not go on saying Idle until its own next look.
  const away = load.state === "unreachable";
  useEffect(() => {
    if (away) frameChanged();
  }, [away]);
  if (load.state === "ready") {
    if (!load.data) return <NotInTeam onSignOut={signOut} />;
    return <Conversation id={id} saved={load.data} reopen={retry} day={day} />;
  }
  return (
    <section className="chat" data-alone>
      <Loaded load={load} retry={retry}>
        {() => null}
      </Loaded>
      <ToolWaits comes={load.state === "loading"} />
    </section>
  );
}

export function Conversation(props: {
  id: string;
  saved: SavedChat;
  /** Opens it again as the hub has it now. */
  reopen: () => void;
  /** Injectable for tests; defaults to navigating the browser tab to the OAuth URL. */
  openUrl?: (url: string) => void;
  /** What the main one shows in place of what was said, as the start page. */
  day?: AsHome;
}) {
  const { id, saved } = props;
  const openUrl = props.openUrl ?? ((url: string) => window.location.assign(url));
  const session = useSession();
  const person = session.person?.id ?? "";
  const navigate = useNavigate();
  // Whom this conversation is with. eve's own part of it is `agent`.
  const { of, isStart, all: agents, learn } = useAgents();
  const other = of(id);
  // It goes on when eve ends its session, and is Home until something is said there. With an older hub, which
  // has none, a new chat is that.
  const isMain = !!saved.earlier;
  const start = isStart && (isMain || !saved.session);
  // The start page shows none of them, and a job asks for none.
  const jobs = useJobs(start || saved.askedIn ? undefined : id);
  // It works for a chat that people share, which has the same name.
  const { chats: sharedChats, team, faces } = useShared();
  const mate = team?.find((one) => one.id !== person);
  const isPrivate = sharedChats?.some(({ agent }) => agent === id);
  const panel = usePanel();
  const agent = useEveAgent({
    // With every request, so the hub knows whom a first message is for (agent/lib/hub-routes.ts).
    headers: { "x-oryxa-chat": id },
    initialEvents: saved.events ?? [],
    initialSession: saved.session,
    // A reload mid-reply reconnects and carries on.
    resume: saved.session !== undefined,
    // A turn that ends while this page is open, once; what it catches up on never calls this.
    onFinish: ({ view, messages }) => {
      const last = turns(view).at(-1);
      // At once: they may leave before the frame, which has the marks, is read again.
      const isSeen = isLooking() && !start && !document.querySelector(".settings");
      if (last?.endedAt && isSeen) sawChat(id, last.endedAt);
      if (last?.outcome !== "completed" || beforeSleep(messages.at(-1))) return;
      // The frame tells of a question, as of all that waits, whichever chat is open, and of a reminder.
      const said = messages.at(-1);
      if (withAsks(messages).open || (said && isReminder(said))) return;
      const title = `${other.name} is done`;
      // eve's turn ids are a session's own, so with others before this one the hub adds how many (unseen.ts).
      const turnId = past.length ? `${last.turnId}.${past.length}` : last.turnId;
      const what = { title, path: `/chat/${id}`, id: `${id} ${turnId}`, agent: other.id };
      notify({ kind: "finished", ...what });
    },
  });
  // Until the hub has it, or something of it waits here.
  const isNew = useRef(!saved.session && !saved.agent && !heldIn(person, id).length);
  const [box] = useState(() => boxOf(person, id, isNew.current));
  /** Where what did not go is put back: another new one's, if this one never began. */
  const home = useRef(box);
  // What waits in this tab from before. When one of these may have reached the hub already, or a file
  // was too big to keep, only the person can say what to send: all of it is in the box again.
  const [kept] = useState(() => {
    const held = heldIn(person, id);
    if (!held.some(isTheirs)) return held;
    // But for one that the page before this gave to eve: that one still learns what became of it.
    const isOut = ({ id }: Held) => box.now().out.some(({ key, by }) => by && key === id);
    const back = held.filter((m) => !isOut(m));
    box.put(({ out }) => ({ out: out.filter(({ key }) => !back.some((m) => m.id === key)) }));
    putBack(box, back);
    return [];
  });
  /** This page, among those that were open on this conversation. */
  const [me] = useState(() => ({}));
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const { files, lost, unsure, out, maybeSent } = useInBox(box);
  const [sendFailure, setSendFailure] = useState<Failure>();
  // eve keeps what went wrong with a message until the next one; this one has been put right since.
  const [settled, setSettled] = useState<unknown>();
  // An answer that nothing waited for any more: its card is gone, and there is nothing to try again.
  const stale = ClientError.is(agent.error) && agent.error.code === "not_asked";
  // Why nothing in it goes on, whatever it was in the middle of: an older version of eve ran it, or it
  // ended, by a failure or after 30 days without a word.
  const [whyOver, setWhyOver] = useState<"stranded" | "ended">();
  const failed = agent.error && agent.error !== settled && !stale;
  const isEnded = sessionOf(agent.view).status === "ended";
  const heard = whyOver ?? (isEnded ? "ended" : failed ? classify(agent.error) : undefined);
  if (!whyOver && isOver(heard)) setWhyOver(heard);
  // The main chat is never over: it goes on in the next session, unless the hub can't begin that now.
  const [isStuck, setIsStuck] = useState(false);
  const streamFailure = isMain && isOver(heard) ? (isStuck ? "unreachable" : undefined) : heard;
  // eve no longer follows it, but still reads it out. One open since before the update is all here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it turns out to be over.
  useEffect(() => {
    const sessionId = agent.session?.sessionId;
    if (whyOver && isMain) return void renew().catch(() => {});
    if (!whyOver || !sessionId || agent.events.length) return;
    const old = new Client({ baseUrl: "" }).sessions.attach(sessionId);
    // Unread, it is as before: the notice says that it is over.
    void old
      .snapshot()
      .then((whole) => (left.current ? undefined : agent.replaceSession(whole)))
      .catch(() => {});
  }, [whyOver]);
  /** Takes away the notice about this, and no other. */
  const settle = (failure: Failure) => {
    setSendFailure((now) => (now === failure ? undefined : now));
    if (streamFailure === failure) setSettled(agent.error);
  };
  const [pick, setPick] = useState<Picks>(() => keptPicks(person));
  // What eve was given and could not send, by its words: all of it is in the box again.
  const [returned, setReturned] = useState<readonly string[]>([]);
  const shown = withoutTakenBack(
    withoutReturned(agent.messages, returned),
    takenBackIn(agent.view),
    box.given,
  );
  const messages = withoutHandOvers(shown);
  const viewRef = useRef(agent.view);
  viewRef.current = agent.view;
  const shownRef = useRef(agent.messages);
  shownRef.current = withoutHandOvers(agent.messages);
  const sent = useRef<Sent>(undefined);
  const writing = () => writerOf(viewRef.current, sent.current);
  const writer = writing();
  const seat = answering(pick, writer);
  // The same, for what is sent before the page is drawn again. The frame is one person's (frame.tsx).
  const pickRef = useRef(pick);
  const take = (next: Picks) => {
    pickRef.current = next;
    setPick(next);
    settle("not-offered");
    if (answering(next) === "cloud") settle("no-mac");
  };
  // In Settings, which lies over it.
  useEffect(() => onPicked(person, take));
  const keep = (change: Partial<Picks>) => {
    const next = { ...pickRef.current, ...change };
    take(next);
    keepSeat(person, next.seat, next.work, next.lent, next.likes, next.spent);
  };
  // The one that stands in, picked while it does, goes on doing that until the time comes.
  const pickSeat = (next: Seat, work = pickRef.current.work) =>
    keep(picking(pickRef.current, next, work));
  // Gone once it is over, so that a clock set back brings nothing to the one that stood in.
  const isBack = useHasCome(pick.lent?.until);
  useEffect(() => {
    if (isBack && writer !== (pick.lent?.to ?? "cloud")) keep({ lent: undefined });
  });
  const [answers, setAnswers] = useState<Record<string, AnswerState>>({});
  const [appStates, setAppStates] = useState<Partial<Record<AppId, AppState>>>({});
  const [connectingApp, setConnectingApp] = useState<AppId>();
  const [connectFailed, setConnectFailed] = useState<AppId>();
  const [dismissedConnects, setDismissedConnects] = useState<ReadonlySet<string>>(() => new Set());
  const [givingBack, setGivingBack] = useState(false);
  const [giveBackFailed, setGiveBackFailed] = useState(false);
  const [givenBackCalls, setGivenBackCalls] = useState<ReadonlySet<string>>(() => new Set());
  const [givenBackSeq, setGivenBackSeq] = useState(0);
  // Until the hub has said how the agent is, a message goes, and the hub refuses it if it is off.
  const { off } = other;
  // What was sent while the agent is off, or another one was writing. Nothing of it is at the hub yet.
  const [held, setHeld] = useState<readonly Held[]>(kept);
  const all = useRef(held);
  all.current = held;
  const [turnOnFailed, setTurnOnFailed] = useState(false);
  // It is on after all, so the next time it is off nobody has tried yet.
  if (turnOnFailed && !off) setTurnOnFailed(false);

  // eve's session, recorded on the hub so the conversation reopens anywhere. A record that fails
  // is tried again with the next message.
  const recorded = useRef(saved.session?.sessionId);
  const record = (sessionId: string) => {
    if (recorded.current === sessionId) return;
    saveChat(id, { session: { sessionId, streamIndex: 0 } }).then(
      () => {
        recorded.current = sessionId;
      },
      () => undefined,
    );
  };

  // The main chat's sessions before this one, the last of them read first.
  const [past, setPast] = useState<readonly Past[]>(() =>
    (saved.earlier ?? []).map((id) => ({ id })),
  );
  /** eve's answer to the last message that went from this page. */
  const answered = useRef<Promise<unknown>>(undefined);
  const renewing = useRef<Promise<void>>(undefined);
  /** Over once the next session has been read: eve sends nothing before. */
  const reading = useRef<Promise<void>>(undefined);
  const renewed = useRef(0);
  /**
   * eve takes nothing more in the main chat's session: the hub begins the next one, or another window
   * had it do so, and this page goes on there. Fails when that can't be done now.
   */
  const renew = () => {
    renewing.current ??= (async () => {
      // One on its way is refused too, but `replaceSession` would drop it before it hears so.
      await answered.current?.catch(() => {});
      const over = recorded.current;
      if (!over || Date.now() - renewed.current < RENEWED_MS) throw new Error("renewed just now");
      const [now, whole] = await Promise.all([
        mainChat(over),
        authed(() => readSession(over)).catch(() => undefined),
      ]);
      if (!now?.session) throw new Error("no main chat");
      renewed.current = Date.now();
      const to = now.session.sessionId;
      // The same one still works, as the hub sees it: then it is only read anew.
      if (to !== over) {
        recorded.current = to;
        const mine = sent.current;
        bringOver(to, whole);
        // As the hub has them: other windows may have gone through more than one meanwhile.
        const had = (all: readonly Past[], id: string) =>
          all.find((one) => one.id === id) ?? { id };
        setPast((all) =>
          (now.earlier ?? []).map((id) =>
            id === over && whole ? pastOf(id, whole, mine) : had(all, id),
          ),
        );
      }
      if (left.current) return;
      // One that can't be read now says so as any other does.
      reading.current = agent
        .replaceSession({ session: now.session, events: [] }, { resume: true })
        .catch(() => {});
      // What this page knew of the last one: eve numbers the turns from the start again.
      sent.current = undefined;
      setSwitched({});
      setWhyOver(undefined);
    })()
      .then(
        () => setIsStuck(false),
        (error) => {
          setIsStuck(true);
          throw error;
        },
      )
      .finally(() => {
        renewing.current = undefined;
      });
    return renewing.current;
  };
  /** The box goes on in the next session. What the last one took in, and nobody heard, is in it again. */
  const bringOver = (to: string, last?: Read) => {
    if (box.session === to) return;
    moveBox(box, to);
    const taken = box.now().out.filter(({ deliveryId }) => deliveryId);
    const wasHeard = ({ deliveryId = "" }: Out) => {
      const turnId = last && delivery(last.view, deliveryId)?.turnId;
      if (!turnId) return false;
      // The notice under the one that got no answer sends it again.
      return turnId === diedIn(last.view) || runs(last.view, { turnId }).length > 0;
    };
    const back = taken.filter((one) => !wasHeard(one));
    box.put(({ out, maybeSent }) => ({
      out: out.filter((one) => !taken.includes(one)),
      maybeSent: maybeSent || (!last && back.length > 0),
    }));
    putBack(box, back.map(unsentOf));
  };
  // It may have gone on in the next one while this window had another chat open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens.
  useEffect(() => {
    const [from, to] = [box.session, saved.session?.sessionId];
    if (!isMain || !to || from === to) return;
    const isOut = from && box.now().out.some(({ deliveryId }) => deliveryId);
    if (!isOut) return bringOver(to);
    void authed(() => readSession(from)).then(
      (last) => bringOver(to, last),
      () => bringOver(to),
    );
  }, []);
  const [earlierIs, setEarlierIs] = useState<"idle" | "loading" | "failed">("idle");
  const unread = past.findLast(({ messages }) => !messages);
  const readEarlier = () => {
    if (!unread || earlierIs === "loading") return;
    setEarlierIs("loading");
    void authed(() => readSession(unread.id)).then(
      (whole) => {
        setPast((all) => all.map((one) => (one.id === unread.id ? pastOf(one.id, whole) : one)));
        setEarlierIs("idle");
      },
      () => setEarlierIs("failed"),
    );
  };
  // Nothing was said yet since eve's last update: the session before shows that it is the same chat.
  const isBare =
    agent.status === "idle" && !agent.messages.length && past.every((p) => !p.messages);
  // Nor is one left out between two that are shown.
  const isGap = past.some((p, at) => p.messages && past.slice(at).some((next) => !next.messages));
  const byItself = !start && earlierIs === "idle" && (isBare || isGap) ? unread?.id : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each.
  useEffect(() => {
    if (byItself) readEarlier();
  }, [byItself]);

  const stopping = useRef<Promise<void>>(undefined);
  const [isStopping, setIsStopping] = useState(false);
  /**
   * Stops whoever writes, and what was sent to them by now. Over once this page sees that eve has: only
   * then can the hub tell the next one what it missed. Fails when that takes too long, so that no
   * message waits for it for ever.
   */
  const stop = () => {
    stopping.current ??= (async () => {
      setIsStopping(true);
      const limit = Date.now() + STOP_WAIT_MS;
      const pause = async (asked?: Promise<void>) => {
        if (Date.now() > limit) throw new Error("the stop takes too long");
        const next = new Promise<void>((done) => setTimeout(done, 50));
        await Promise.race([asked?.then(() => next), next].filter(Boolean));
      };
      const sent = new Set(box.now().out.flatMap(({ key, by }) => (by ? [key] : [])));
      const behind = () => box.now().out.filter(({ key }) => sent.has(key));
      for (let tries = 0; tries < 5; tries++) {
        const cut = activeTurn(viewRef.current)?.turnId;
        if (cut) box.stopped.add(cut);
        let id: string | undefined;
        const asked = agent.cancel().then(({ deliveryId }) => {
          id = deliveryId;
        });
        while (!id || delivery(viewRef.current, id)?.status !== "settled") await pause(asked);
        const dropped = takenBackIn(viewRef.current);
        const last = turns(viewRef.current).findLast(({ turnId }) => !dropped.has(turnId));
        if (last?.outcome === "cancelled") box.stopped.add(last.turnId);
        const mine = behind();
        while (!behind().every((one) => isDecided(viewRef.current, one))) await pause();
        // The reply was over by itself as Stop was pressed, and the next one had begun: that stops too.
        const now = activeTurn(viewRef.current)?.turnId;
        const of = (one: Out) => seenOf(viewRef.current, one)?.turnId;
        if (!now || ![...mine, ...behind()].some((one) => of(one) === now)) return;
      }
    })().finally(() => {
      stopping.current = undefined;
      setIsStopping(false);
    });
    return stopping.current;
  };

  /** Takes what the hub dropped behind a stop from here, as one message, with the files this page has. */
  const claim = (): Message | undefined => {
    const view = viewRef.current;
    const dropped = takenBackIn(view);
    let isOurs = false;
    const back = new Set<string>();
    for (const { turnId } of turns(view)) {
      if (!dropped.has(turnId)) isOurs = box.stopped.has(turnId);
      else if (isOurs && !box.given.has(turnId)) back.add(turnId);
    }
    if (!back.size) return;
    const isBack = (one: Out) => back.has(seenOf(view, one)?.turnId ?? "");
    const had = box.now().out.flatMap((one) => (isBack(one) ? one.message.files : []));
    const said = shownRef.current.filter(
      ({ role, metadata }) => role === "user" && back.has(metadata?.turnId ?? ""),
    );
    const whole = joined(said.map(saidIn));
    const files = whole.files.map((file) => {
      const at = had.findIndex(({ filename }) => filename === file.filename);
      return at < 0 ? file : had.splice(at, 1)[0];
    });
    const message = { ...whole, files };
    for (const turnId of back) box.given.add(turnId);
    box.put(({ out, unsure }) => ({
      out: out.filter((one) => !isBack(one)),
      unsure: unsure.filter((one) => !isIn(one.message, message)),
    }));
    return message;
  };
  /** What was dropped goes with the next message, not to the box: they did not ask to stop alone. */
  const forNext = useRef(false);
  // While this is above 0, someone is about to `claim`.
  const claiming = useRef(0);
  const claimToSend = () => {
    const back = forNext.current ? claim() : undefined;
    forNext.current = false;
    if (!back?.files.some((f) => !f.data)) return back;
    // A file this page does not have: only the person can attach it again.
    putBack(box, [back]);
  };
  /** Puts what was dropped in the box, and forgets what has been heard. */
  const tidy = () => {
    if (stopping.current || claiming.current || (forNext.current && all.current.length)) return;
    const back = claim();
    if (back) putBack(box, [back]);
    const done = box.now().out.filter((one) => isDecided(viewRef.current, one));
    if (!done.length) return;
    box.put(({ out }) => ({ out: out.filter((one) => !done.includes(one)) }));
    // The main chat's session ended before it heard them, and the next one knows nothing of them.
    if (isMain) putBack(box, done.filter((one) => isFailed(viewRef.current, one)).map(unsentOf));
  };
  useEffect(() => {
    if (agent.status !== "resuming") tidy();
  });

  // The turns cut short for another one to answer, by who that was. A stop alone is not one of them.
  const [switched, setSwitched] = useState<Readonly<Record<string, Seat>>>({});
  /** One answers at a time. eve alone would have a message join the reply that is being written. */
  async function makeWay(to: Seat, isWanted: () => boolean) {
    const mark = (turnId: string | undefined) =>
      turnId && setSwitched((now) => ({ ...now, [turnId]: to }));
    await stopping.current;
    // Again for a message that waited behind the stopped one: eve begins it then.
    for (let tries = 0; ; tries++) {
      const who = writing();
      if (!who || who === to || !isWanted()) return;
      if (tries === 5) throw new Error("the one writing does not stop");
      mark(activeTurn(viewRef.current)?.turnId);
      forNext.current = true;
      await stop();
      mark(sent.current?.as && delivery(viewRef.current, sent.current.as.deliveryId)?.turnId);
    }
  }

  /**
   * Sends one message of a page that was left. Without eve's own part of the page, which would open the
   * chat's stream again.
   */
  async function sendAway(key: string, message: Message & { id?: string }, to: To) {
    const isMixed = box.now().out.some((one) => one.key !== key && one.to.seat !== to.seat);
    // One that waited in this tab is kept there, and another one still writing would have to stop first.
    if (message.id || isMixed || !isKept(person, id, box)) throw new Error("left before it went");
    const { sessions } = new Client({
      baseUrl: "",
      headers: { "x-oryxa-chat": id },
      // eve's client looks at the stream of a session as it sends, whoever reads it.
      fetch: async (url, init) => {
        if (init?.method !== "POST") throw new Error("a page that was left reads nothing");
        return fetch(url, init);
      },
    });
    const what = contentOf(message);
    // With a signal of its own, a send asks for the answer alone, not for the stream along with it.
    const more = {
      headers: seatHeaders(to, keptGone(person)),
      signal: new AbortController().signal,
    };
    // The box's first: it knows of the main chat's next one.
    const sessionId = box.session ?? agent.session?.sessionId;
    if (sessionId) return sessions.attach(sessionId).send(what, more);
    const { session, delivery } = await sessions.create({ message: what, ...more });
    return { sessionId: session.id, deliveryId: delivery.deliveryId };
  }

  /** Sends one message, unless the person takes it back before it has gone. */
  async function send(message: Message & { id?: string }, to: To) {
    const key = message.id ?? crypto.randomUUID();
    const isWanted = () => box.now().out.some((one) => one.key === key);
    const note = (change: Partial<Out>) =>
      box.put(({ out }) => ({
        out: out.map((one) => (one.key === key ? { ...one, ...change } : one)),
      }));
    const without = ({ out }: { out: readonly Out[] }) => out.filter((one) => one.key !== key);
    /** How many like it are in the chat or on their way, without itself. */
    const like = () => {
      // Cut off from the hub, nobody here knows how often it was said: then none counts as this one.
      if (streamFailure) return Number.MAX_SAFE_INTEGER;
      const { out, unsure } = box.now();
      const others = [
        ...out.filter((one) => one.key !== key && !isShown(viewRef.current, one)),
        ...unsure,
      ];
      const words = asUnsent(message);
      return (
        timesIn(messages, message) + others.filter((one) => asUnsent(one.message) === words).length
      );
    };
    box.put(({ out }) => ({ out: [...out, { key, message, to, seen: like() }] }));
    let hasLeft = false;
    // Each goes after the one before, however long the hub takes over either.
    const before = box.line;
    let next = () => {};
    box.line = new Promise<void>((resolve) => {
      next = resolve;
    });
    try {
      // The list entry exists before send(), so a reload right after still finds this conversation.
      await touchChat(id, firstLineOf(message), other.id).catch((error) => {
        if (isNew.current && !heldIn(person, id).length)
          home.current = unbeginBox(person, id, home.current);
        throw error;
      });
      isNew.current = false;
      await before;
      const go = () =>
        authed(async () => {
          if (!left.current) {
            claiming.current++;
            try {
              await makeWay(to.seat, isWanted);
              const back = isWanted() && !left.current ? claimToSend() : undefined;
              // In place, so that whoever puts this one back in the box puts all of it there.
              if (back) {
                Object.assign(message, joined([back, message]));
                note({ seen: like() });
              }
            } finally {
              claiming.current--;
            }
          }
          await renewing.current;
          await reading.current;
          if (!isWanted()) return tidy();
          // The next one waits for its answer, which may be the session that both belong in.
          if (left.current) {
            note({ by: me });
            return await sendAway(key, message, to);
          }
          const mine: Sent = { seat: to.seat, message };
          sent.current = mine;
          hasLeft = true;
          note({ by: me, message });
          const headers = seatHeaders(to, keptGone(person));
          const going = agent.send(contentOf(message), ...(headers ? [{ headers }] : []));
          answered.current = going;
          try {
            const taken = await going;
            mine.as = taken;
            return taken;
          } catch (error) {
            if (sent.current === mine) sent.current = undefined;
            setReturned((now) => [...now, asUnsent(message)]);
            if (!isDropped(error)) note({ by: undefined });
            throw error;
          }
        });
      const taken = await go().catch(async (error) => {
        if (!isMain || !isOver(classify(error))) throw error;
        // eve has nothing of it, so it goes once: in the next session.
        await renew();
        return go();
      });
      if (!taken) return;
      box.session = taken.sessionId;
      note({ deliveryId: taken.deliveryId });
      record(taken.sessionId);
    } catch (error) {
      forNext.current = false;
      const unsent = { message, seen: 0, left: Date.now() };
      // Sent once already, by a page or a request that never heard so. The chat shows what is in it.
      if (ClientError.is(error) && error.code === "session_recorded")
        return box.put((now) => ({
          out: without(now),
          unsure: [...now.unsure, { ...unsent, refused: true }],
        }));
      // Removed on another Mac: read again, so what is tried next is for the one shown.
      if (isCode(error, "agent_not_found")) frameChanged();
      setSendFailure(classify(error));
      // Come back to before this, the page has put one that waited in the box: it is there already.
      if (isDropped(error) && hasLeft && !(message.id && box.given.has(message.id))) {
        const { seen = 0 } = box.now().out.find((one) => one.key === key) ?? {};
        box.put((now) => ({ out: without(now), unsure: [...now.unsure, { ...unsent, seen }] }));
        throw error;
      }
      box.put((now) => ({ out: without(now) }));
      throw isDropped(error) ? new Error("left before it went") : error;
    } finally {
      next();
    }
  }

  /** Whoever is shown as this is asked, a pick made just before included. */
  const picked = (): To => {
    const { work, likes } = pickRef.current;
    const seat = answering(pickRef.current, writing());
    if (seat === "cloud") return { seat, work };
    const { model, effort } = likedOf(ownOf(window.thisMac, seat).models, likes[seat]);
    return { seat, work, ...(model && { model }), ...(effort && { effort }) };
  };
  /** Something is said in the main chat, so it is open now. */
  const leaveStart = () => {
    if (start) void navigate({ to: "/chat/$id", params: { id }, replace: true });
  };
  /** Sends a message, or keeps it here while the agent is off, or something else has to be over first. */
  const say = async (message: Message) => {
    const to = picked();
    const who = writing();
    // The start page takes one while the chat is still being read.
    const isReading = agent.status === "resuming";
    const later = off || held.length || stopping.current || isReading || (who && who !== to.seat);
    leaveStart();
    setSendFailure(undefined);
    beginBox(person, id, box);
    box.put(() => ({ lost: [], maybeSent: false }));
    // Nothing waits, so what is still kept was put back in the box: it is this message now.
    if (!held.length && heldIn(person, id).length) keepHeld(person, id, []);
    if (!later)
      return send(message, to).catch((error) => {
        if (!isDropped(error)) putBack(home.current, [message]);
      });
    const at = new Date().toISOString();
    const next = { ...message, ...to, id: crypto.randomUUID(), at, agent: other.id };
    setHeld((now) => [...now, next]);
    keepHeld(person, id, [...heldIn(person, id), next]);
  };

  // Written elsewhere in the app, as on Home or in Search.
  const sayNow = useRef(say);
  sayNow.current = say;
  useEffect(() => {
    const take = () => {
      for (const message of takeSaid(box)) void sayNow.current(message);
    };
    take();
    return onGiven(id, take);
  }, [box, id]);

  // Whom the start page writes to in place of the main one: in a chat of their own, which opens then.
  const [wantedId, setWantedId] = useState<string>();
  const wanted = start ? agents?.find((one) => one.id === wantedId) : undefined;
  const tabs = useOpenTabs();
  const pickAgent = (one: AgentView) => {
    if (start) return setWantedId(one.main ? undefined : one.id);
    learn(id, one.id);
    void navigate({
      ...{ to: "/chat/$id", params: { id }, search: { agent: one.id } },
      replace: true,
    });
  };

  /** Stop: whoever writes, and all that was sent and is not heard yet is in the box again. */
  const stopAll = () => {
    forNext.current = false;
    const waits = all.current;
    const unsent = box.now().out.filter(({ by }) => !by);
    const keys = new Set(unsent.map(({ key }) => key));
    box.put(({ out }) => ({ out: out.filter(({ key }) => !keys.has(key)) }));
    putBack(box, [...unsent.map((one) => one.message), ...waits.filter((m) => !keys.has(m.id))]);
    if (waits.length) {
      waits.forEach(markGone);
      setHeld([]);
      keepHeld(person, id, []);
    }
    // What it leaves behind is put in the box as eve tells of it (`tidy`).
    void stop().catch(() => {});
  };
  /** Stops the one writing, so that what waits for it is heard now. */
  const sendNow = async () => {
    forNext.current = true;
    claiming.current++;
    let back: Message | undefined;
    try {
      await stop();
      // One written meanwhile takes it along.
      if (!all.current.length) back = claimToSend();
    } catch (error) {
      forNext.current = false;
      setSendFailure(classify(error));
    } finally {
      claiming.current--;
    }
    if (!back) return tidy();
    if (left.current) return putBack(box, [back]);
    void say(back);
  };

  // Turned on, here or anywhere else: what waited goes, one after another, each only while it is on.
  const sending = useRef(false);
  const on = other.ready && (other.state === "idle" || other.state === "working");
  useEffect(() => {
    const [first] = held;
    if (!first || sending.current || agent.status === "resuming") return;
    // Its agent is gone, and what was written to one is not for another: it is the person's to send.
    if (other.ready && first.agent && first.agent !== other.id) {
      putBack(box, held);
      setHeld([]);
      return held.forEach(markGone);
    }
    if (!on) return;
    sending.current = true;
    void (async () => {
      try {
        // Someone else may have signed in since, in another tab: it would go to the hub as theirs.
        const who = await whoIsSignedIn();
        if (who.status !== "signed-in" || who.person.id !== person) return session.reload();
        // It waits on in this tab, for the page that is open by now.
        if (left.current) return;
        // The other of two tabs, one made as a copy of the other, has sent it.
        if (hasGone(first)) {
          const rest = heldIn(person, id).filter((m) => !hasGone(m));
          keepHeld(person, id, rest);
          return props.reopen();
        }
        markGone(first);
        // One kept by an earlier version does not say to whom.
        const { seat, work = "cloud", model, effort } = first.seat ? first : picked();
        // Unless Stop has put it in the box meanwhile.
        if (!box.given.has(first.id))
          await send(first, { seat: seat ?? "cloud", work, model, effort });
        sending.current = false;
        const rest = heldIn(person, id).filter((m) => m.id !== first.id);
        keepHeld(person, id, rest);
        setHeld((now) => now.filter((m) => m.id !== first.id));
      } catch (error) {
        sending.current = false;
        setSendFailure(classify(error));
        // One that was dropped on its way is not for the box until that is sure.
        if (isDropped(error)) box.given.add(first.id);
        putBack(box, all.current);
        setHeld([]);
        // Still kept, since leaving the page fails it too. It is the person's to send from now on.
        all.current.forEach(markGone);
      }
    })();
  });

  // A job's own chat has nothing in it until the job begins, which the chat that asked for it is told of.
  const isGiven = messages.some((one) => one.role === "user" && briefIn(textOf(one)) !== undefined);
  const mayWait = saved.job && (!saved.session || saved.job.state === "in_line");
  const askedIn = mayWait && agent.status !== "resuming" && !isGiven ? saved.askedIn : undefined;
  const inLine = useJobs(askedIn);
  const itsSession = inLine?.list.find((one) => one.id === id)?.session;
  const hasBegun = !saved.session && !!itsSession && itsSession !== saved.job?.session;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it begins.
  useEffect(() => {
    if (hasBegun) props.reopen();
  }, [hasBegun]);

  // What was on its way as the person left: in the chat until the hub shows it or has had the time to.
  const pending = unsure.filter(({ message, seen }) => timesIn(messages, message) <= seen);
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    // One that the hub refused is there from before, or it is the person's: the chat says which.
    if (unsure.some((one) => one.refused)) {
      if (agent.status === "resuming" || !messages.some((m) => m.role === "user")) return;
      box.put(() => ({ unsure: unsure.filter((one) => !one.refused) }));
      return putBack(
        box,
        pending.flatMap(({ refused, message: { text, files } }) =>
          refused ? { text, files } : [],
        ),
      );
    }
    // Something that eve has and has not begun with counts as busy too.
    if (!unsure.length || agent.status !== "idle" || streamFailure === "unreachable") return;
    if (pending.length && saved.session && !looked) {
      const wait = Math.max(...pending.map(({ left }) => left)) + LATE_MS - Date.now();
      const done = () => setLooked(true);
      const look = setTimeout(() => void agent.resume().then(done, done), Math.max(0, wait));
      return () => clearTimeout(look);
    }
    // The hub has these, so a reload must not bring them back.
    const came = unsure.flatMap((u) => (pending.includes(u) ? [] : [u.message.id]));
    const kept = heldIn(person, id);
    if (kept.some((m) => came.includes(m.id)))
      keepHeld(
        person,
        id,
        kept.filter((m) => !came.includes(m.id)),
      );
    box.put(() => ({ unsure: [], maybeSent: pending.length > 0 }));
    putBack(
      box,
      pending.map(({ message: { text, files } }) => ({ text, files })),
    );
  });
  // eve shows what this page gave it. What another page did, or what has not gone yet, is shown here.
  const here = [
    ...pending.map(({ message }) => message),
    ...out.flatMap((one) => (one.by === me || isShown(agent.view, one) ? [] : [one.message])),
    ...held.filter((m) => !out.some(({ key }) => key === m.id)),
  ];
  // The main chat's reply that died with its session, as long as nothing was said since.
  const unanswered =
    start || here.length || messages.some(({ role }) => role === "user")
      ? undefined
      : past.at(-1)?.unanswered;
  // It began since this page was opened, by a message from before: only then is there more to show.
  const isBegun =
    !saved.session &&
    (unsure.some((one) => one.refused) || out.some((one) => one.deliveryId && one.by !== me));
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it turns out to have begun.
  useEffect(() => {
    if (isBegun) props.reopen();
  }, [isBegun]);

  /** The person's last message, to send once more. eve keeps of a file its name alone. */
  const lastSaid = (): Message | undefined => {
    const last = messages.findLast((m) => m.role === "user");
    if (!last) return unanswered;
    const said = saidIn(last);
    const mine = sent.current;
    if (
      mine?.as &&
      mine.message.text === said.text &&
      mine.message.files.length === said.files.length &&
      delivery(agent.view, mine.as.deliveryId)?.turnId === last.metadata?.turnId
    )
      return mine.message;
    return said;
  };

  /** Sends what is in the box: what was typed, or what came back to it. */
  const sendBox = () => {
    const message = { text: box.now().draft.trim(), files };
    box.put(() => ({ draft: "", files: [] }));
    if (wanted && tabs) return tabs.tell(wanted, message);
    void say(message);
  };

  function authed<T>(run: () => Promise<T>): Promise<T> {
    return retryOnExpired(run, session.refresh, session.expire);
  }

  // A stream or catch-up refused for an expired token: refresh once and catch up again; refused
  // a second time, sign in again.
  const seen = useRef<unknown>(undefined);
  const refusals = useRef(0);
  useEffect(() => {
    if (streamFailure === "signed-out") return session.expire();
    if (streamFailure !== "expired" || seen.current === agent.error) return;
    seen.current = agent.error;
    refusals.current += 1;
    if (refusals.current > 1) {
      session.expire();
      return;
    }
    void session
      .refresh()
      .then((renewed) => {
        if (!renewed) return session.expire();
        // Not once the page is left: that would open the stream of a chat nobody looks at.
        return left.current ? undefined : agent.resume();
      })
      .catch(() => {});
  });

  // Asked first, as catching up closes the box meanwhile. What the person sent is theirs to try again.
  const isAway = streamFailure === "unreachable";
  // The rows and the panel must not go on as before until their own next look, on the way back too.
  useEffect(() => {
    if (!isAway) return;
    frameChanged();
    return () => void frameChanged();
  }, [isAway]);
  const cutOff = isAway && !sendFailure;
  const goesBack = useRef(cutOff);
  // Not once the page is left: that would open the stream of a chat nobody looks at.
  useEffect(() => {
    goesBack.current = cutOff;
    return () => {
      goesBack.current = false;
    };
  }, [cutOff]);
  const goBack = () => (whyOver ? renew() : agent.resume());
  useAgain(cutOff, () => {
    void hubReachable()
      .then((is) => (is && goesBack.current ? goBack() : undefined))
      .catch(() => {});
  });

  const prompts = openInteractions(agent.view).filter(
    (p) => !whyOver && p.request.kind !== "sign-in" && p.answer === undefined,
  );

  /** Goes on with what is in the box, or else with a reply that `stopped` short. */
  const goOn = (stopped: unknown) => {
    if (box.now().draft.trim() || files.length) sendBox();
    else if (stopped) say({ text: "Carry on.", files: [] });
  };

  const mac = window.thisMac;
  const looks = useLooks(mac);
  const last = messages.at(-1);
  const broke = brokeOff(last);
  // Whether that one can go on may be another matter after a reply, and the Mac knows more than the
  // reply says: until when, or that the app is not there at all.
  const ended = agent.status === "idle" && last?.role === "assistant" ? last.id : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each reply.
  useEffect(() => {
    const app = broke?.app ?? pick.seat;
    if (mac && ended && app !== "cloud" && (broke || looks[app].status !== "ready"))
      void check(mac, app);
  }, [mac, ended, broke?.app]);
  // A reply gives the time by their own clock.
  const [zone, setZone] = useState<{ name?: string }>();
  const named = mac && broke?.until;
  useEffect(() => {
    if (!named) return;
    void loadTimeZone()
      .catch(() => undefined)
      .then((name) => setZone({ name }));
  }, [named]);
  const until = named && zone ? momentOf(named, zone.name) : undefined;
  // The Mac may not know it any more, and all that shows how the app stands asks there.
  const lentFor = pick.lent && pick.seat !== "cloud" ? pick.seat : undefined;
  // ponytail: one that names no time counts for an hour after its reply, for nobody knows better. An
  // old chat's word would mark a plan that works again, in Tools and Settings too.
  const reply = turn(agent.view, last?.metadata?.turnId ?? "");
  const over = Date.parse(reply?.endedAt ?? "");
  const isOld = useHasCome(over ? new Date(over + UNTIMED_LIMIT_MS).toISOString() : undefined);
  const counts = broke?.until ? until : reply && !isOld;
  const ranOut = broke?.why === "limit" && counts ? broke.app : undefined;
  const usedUp = lentFor ?? ranOut;
  const usedUntil = lentFor ? pick.lent?.until : until;
  useLayoutEffect(() => {
    noteUsedUp(mac, usedUp && { app: usedUp, until: usedUntil });
    return () => noteUsedUp(mac, undefined);
  }, [usedUp, usedUntil]);
  const own =
    mac && pick.seat !== "cloud"
      ? ownLine(looks[pick.seat], broke?.app === pick.seat ? broke.why : undefined, pick.lent)
      : undefined;

  // Used up, and they said in Settings that another one of theirs goes on: for as long as that one can.
  const spare = pick.lent
    ? pick.lent.to
    : APPS.find((app) => app === pick.spent && app !== pick.seat);
  const spareIs = spare && looks[spare].status;
  useEffect(() => {
    if (pick.lent) {
      if (spareIs && spareIs !== "ready" && spareIs !== "checking") keep({ lent: undefined });
    } else if (own?.is === "limit" && spareIs === "ready") {
      keep({ lent: { until: own.until, to: spare } });
    }
  });

  // What their own Claude or Codex asked, which their next message answers.
  const { open } = withAsks(messages, here);
  const waits = prompts.length > 0 || !!open;

  const working = !whyOver && agent.status === "busy";
  const macStatus =
    working && pick.seat !== "cloud"
      ? latestMacStatus(data(agent.view, { kind: MAC_STATUS_DATA }))
      : undefined;
  // The frame counts what waits, tells of it, and says in every other chat that this one's agent works,
  // from the hub's own note, made a moment after this page hears; what their own Claude or Codex asked
  // it notes once that reply is over.
  const goesOn = [...prompts.map((p) => p.interactionId), working ? "works" : open?.id].join();
  const counted = useRef(goesOn);
  const mayDiffer = useRef(false);
  mayDiffer.current = !!goesOn || counted.current !== goesOn;
  // Left with an answer on its way, or just before the next look: the rows would go on with the last.
  useEffect(() => () => void (mayDiffer.current && setTimeout(frameChanged, 1000)), []);
  useEffect(() => {
    if (counted.current === goesOn) return;
    const soon = setTimeout(() => {
      counted.current = goesOn;
      frameChanged();
    }, 1000);
    return () => clearTimeout(soon);
  }, [goesOn]);
  const running = whyOver ? undefined : activeTurn(agent.view);
  // Their own Claude or Codex hears a message once its reply is over; our cloud in the middle of it.
  const hearer = running && seatOf(runs(agent.view, running).findLast((r) => r.modelId)?.modelId);
  const isUnheard = out.some((one) => one.deliveryId && !isShown(agent.view, one));
  const hears = hearer && hearer !== "cloud" && isUnheard ? seats[hearer].name : undefined;
  const browser = lastBrowser(messages);
  // A page in the Mac app's own Browser has no picture to send for: the app draws it.
  const onMac = browser?.id === "mac";
  // ponytail: before its first step, a turn begun elsewhere counts as the pick's, a moment's guess.
  const who = writer ?? seat;
  // Where it works was settled as the turn began; a new pick is for the next one.
  const began = useRef({ turn: running?.turnId, work: pick.work });
  if (!running || began.current.turn !== running.turnId)
    began.current = { turn: running?.turnId, work: pick.work };
  const canAnswer = who === "cloud" || writer !== undefined || looks[who].status === "ready";
  const died = unanswered && ("failed" as const);
  const problem = (isMain ? undefined : whyOver) ?? sendFailure ?? streamFailure ?? died;
  const failure = isMain && isOver(problem) ? "unreachable" : problem;
  // Catching up, or cut off, it may not have heard of an answer or a question yet.
  const isDeaf = agent.status === "resuming" || isAway;
  const work = useWork(agent.events, running?.turnId);
  const now = waits ? "waiting" : working ? "working" : failure === "failed" ? "failed" : "idle";
  useAgentDoing(
    id,
    isDeaf ? undefined : now,
    onMac,
    // An app without a Browser works on its Mac, whatever is picked.
    agent.status === "resuming"
      ? undefined
      : { seat: who, work: canPickWork() ? began.current.work : "mac", answers: canAnswer },
    [
      ...(agent.session
        ? [{ session: agent.session.sessionId, agent: other.id, works: working }]
        : []),
      ...(jobs?.list ?? []).flatMap(({ session, agent, state }) =>
        session ? [{ session, agent, works: state === "working" }] : [],
      ),
    ],
  );
  const macBrowser = window.thisMac?.browser;
  const heldBrowser = latestHeldBrowser(messages, givenBackCalls);
  // Even when a chat has never completed a browser step (e.g. PageHeld in Chat B after Take over
  // in Chat A), "current" resolves to the person's own VM so Give back and Open the computer work.
  const usedComputer = !!heldBrowser || (!!browser && !onMac);
  const asking = prompts.some((p) => isActing(p.call?.name));
  // Its commands and files there need no page: the last step of the turn that runs says it.
  const lastCall = messages.at(-1)?.parts.findLast((part) => part.type === "tool");
  const isThere = working && lastCall?.type === "tool" && runsThere(lastCall);
  /** All that was said here and is on this page, for the tools beside the chat. */
  const saidHere = (): SaidIn[] => [
    ...past.flatMap(({ messages = [], timeOf }) => ({
      messages: withoutHandOvers(messages),
      timeOf,
    })),
    { messages, timeOf: (callId) => call(agent.view, callId) },
  ];
  const stepsHere = () =>
    stepsIn(saidHere(), {
      agent: other.name,
      isLive: ({ metadata }) =>
        (working || agent.status === "resuming") && metadata?.turnId === running?.turnId,
    });
  const watchMac =
    macBrowser &&
    (() => {
      panel.show("browser");
      void macBrowser.show("agent");
    });
  const seesComputer = panel.open ? panel.view === "computer" : panel.pip === "computer";
  const watchComputer = seesComputer ? undefined : () => panel.show("computer");
  // The mouse is only ever the cloud computer's, wherever the last page was.
  const atComputer = messages.at(-1)?.parts.findLast(isOnScreen)?.name === "computer";
  // Before its first page is there, one that is asked for from this Mac is opened on it.
  const watch = !atComputer && (onMac || (!browser && macBrowser)) ? watchMac : watchComputer;

  // Refresh app connection states on mount and whenever this window regains focus while a
  // connect_app card is waiting in the thread, so returning from OAuth switches it to Carry on.
  const pendingConnectApps = pendingConnectAppIds(messages, dismissedConnects);
  const pendingConnectKey = pendingConnectApps.join(",");
  useEffect(() => {
    if (!pendingConnectKey) return;
    let live = true;
    const refresh = () => {
      void listConnections().then(
        (apps) => {
          if (!live) return;
          setAppStates(Object.fromEntries(apps.map((item) => [item.app, item.state])));
        },
        () => undefined,
      );
    };
    refresh();
    const onFocus = () => {
      setConnectingApp(undefined);
      refresh();
    };
    addEventListener("focus", onFocus);
    return () => {
      live = false;
      removeEventListener("focus", onFocus);
    };
  }, [pendingConnectKey]);

  const seatPicker = (onPage: boolean) =>
    mac && (
      <SeatPicker
        {...{ mac, seat, onPage, work: pick.work, likes: pick.likes }}
        onPick={pickSeat}
        onLike={(app, like) => keep({ likes: { ...pickRef.current.likes, [app]: like } })}
        onLend={(until) => keep({ lent: { until } })}
      />
    );

  return (
    <>
      <SeatPlace>{seatPicker(true)}</SeatPlace>
      <ChatView
        name={other.name}
        onSteps={(message) => panel.show("steps", message)}
        id={id}
        agent={other}
        crew={agents}
        isMain={isMain}
        saidAt={saidAtIn(agent.view)}
        took={tookIn(agent.view, agent.events)}
        onSay={(text) => void say({ text, files: [] })}
        whom={{
          agent: wanted ?? other,
          others: agents,
          // The one written to there needs the row of tabs to open in.
          onPick: start && !tabs ? undefined : pickAgent,
          onLook: start ? undefined : () => panel.pick("agent"),
        }}
        mate={faces.get(mate?.id ?? "")?.name.split(" ")[0]}
        to={`${calledIn(other)}${isPrivate ? ", in private" : ""}`}
        messages={shown}
        start={start}
        earlier={past.length ? { past, state: earlierIs, onMore: readEarlier } : undefined}
        working={working}
        macStatus={macStatus}
        work={working && !waits && !isDeaf ? work : undefined}
        // Waiting only on a card, its buttons are the way to stop.
        canStop={running !== undefined && (working || !prompts.length)}
        liveTurn={running?.turnId}
        byYou={(turnId) => turn(agent.view, turnId)?.outcome === "cancelled"}
        switchedTo={(turnId) => switched[turnId]}
        endedAt={(callId) => call(agent.view, callId)?.endedAt}
        jobs={jobs}
        session={agent.session?.sessionId}
        askedIn={saved.askedIn}
        askedAt={saved.job?.since}
        before={
          askedIn && saved.job && <JobWaits job={saved.job} jobs={inLine} askedIn={askedIn} />
        }
        resuming={agent.status === "resuming"}
        prompts={prompts}
        answers={answers}
        appStates={appStates}
        connectingApp={connectingApp}
        connectFailed={connectFailed}
        dismissedConnects={dismissedConnects}
        onConnectApp={(app) => {
          setConnectFailed(undefined);
          setConnectingApp(app);
          void startConnection(app).then(
            ({ url }) => {
              rememberConnectReturn(person, `/chat/${id}`);
              openUrl(url);
            },
            () => {
              setConnectingApp(undefined);
              setConnectFailed(app);
            },
          );
        }}
        onDismissConnect={(callId) => setDismissedConnects((prev) => new Set([...prev, callId]))}
        onCarryOn={(name, callId) => {
          setDismissedConnects((prev) => new Set([...prev, callId]));
          say({ text: `${name} is connected.`, files: [] });
        }}
        givenBackCalls={givenBackCalls}
        givingBack={givingBack}
        giveBackFailed={giveBackFailed}
        onGiveBack={(callId) => {
          setGivingBack(true);
          setGiveBackFailed(false);
          void handBrowser("agent")
            .then(
              () => {
                setGivenBackCalls((prev) => new Set([...prev, callId]));
                setGivenBackSeq((n) => n + 1);
                if (!waits) say({ text: "The computer is yours again.", files: [] });
              },
              () => setGiveBackFailed(true),
            )
            .finally(() => setGivingBack(false));
        }}
        held={here}
        hears={hears}
        onSendNow={isStopping ? undefined : () => void sendNow()}
        lost={lost}
        maybeSent={maybeSent}
        off={off}
        turnOnFailed={turnOnFailed}
        onTurnOn={() => {
          setTurnOnFailed(false);
          other.change({ state: "idle" }).then(
            () => settle("off"),
            () => {
              setTurnOnFailed(true);
              setSendFailure((now) => (now === "off" ? "unreachable" : now));
            },
          );
        }}
        seat={seatPicker(false)}
        onOurCloud={() => {
          pickSeat("cloud");
          goOn(beforeSleep(last));
        }}
        writer={writersIn(agent.view)}
        waits={own?.is === "needs" || (own?.is === "limit" && pick.spent === "wait")}
        ownApp={seat === "cloud" ? undefined : seats[seat].name}
        ownSays={own?.said}
        own={
          mac &&
          own &&
          pick.seat !== "cloud" && (
            <OwnNotice
              mac={mac}
              app={pick.seat}
              line={own}
              waits={pick.spent === "wait"}
              onLend={(until) => {
                keep({ lent: { until } });
                goOn(broke);
              }}
              // One that goes on by itself would be back at once.
              onStop={() => keep({ lent: undefined, ...(pick.lent?.to && { spent: "ask" }) })}
              onCarryOn={() => goOn(broke)}
            />
          )
        }
        failure={failure}
        day={start ? props.day?.(!saved.session && !past.length && !here.length) : undefined}
        onWatch={watch}
        draft={box}
        onDraft={(draft) => box.put(() => ({ draft, maybeSent: false }))}
        files={files}
        onAttach={(more) => box.put(({ files }) => ({ files: [...files, ...more] }))}
        onRemove={(index) =>
          box.put((now) => {
            const files = now.files.filter((_, n) => n !== index);
            return { files, maybeSent: now.maybeSent && !!(now.draft || files.length) };
          })
        }
        onSend={sendBox}
        onRetry={() => {
          // What was not sent is back in the box; it goes from there.
          if (sendFailure) {
            if (box.now().draft.trim() || files.length) return sendBox();
            settle(sendFailure);
            // A reply may have been under way as the hub went, which nothing else goes back to now.
            if (streamFailure !== "unreachable" || !agent.session) return;
          }
          if (streamFailure === "unreachable") return void goBack().catch(() => {});
          // Said and done, so that a second press does not send it twice.
          setSettled(agent.error);
          const last = lastSaid();
          if (last?.files.some((f) => !f.data)) return putBackOnce(box, last);
          if (last?.text || last?.files.length) say(last);
        }}
        onStop={stopAll}
        onSignOut={session.signOut}
        onNew={() => {
          const next = newChatId();
          // What this one did not take is for the new one.
          putBack(boxOf(person, next, true), [{ text: box.now().draft, files }]);
          box.put(() => ({ draft: "", files: [] }));
          void navigate({ to: "/chat/$id", params: { id: next }, search: { agent: other.id } });
        }}
        onAnswer={(interactionId, answer) => {
          leaveStart();
          setAnswers((a) => ({ ...a, [interactionId]: "sending" }));
          authed(() => agent.respond([{ interactionId, ...answer }])).then(
            () => setAnswers((a) => ({ ...a, [interactionId]: "idle" })),
            // One that was answered elsewhere since goes as this page hears of that.
            (error) => {
              const isGone = ClientError.is(error) && error.code === "not_asked";
              // Its question says so. The notice's "Try again" would send the last message once more.
              if (classify(error) === "failed") setSettled(error);
              setAnswers((a) => ({ ...a, [interactionId]: isGone ? "already" : "failed" }));
            },
          );
        }}
        onAnswerAsk={(askId, text) => {
          setAnswers((a) => ({ ...a, [askId]: "sending" }));
          // One that did not go is in the box, as any message is.
          void say({ text, files: [] }).finally(() =>
            setAnswers((a) => ({ ...a, [askId]: "idle" })),
          );
        }}
      />
      <AgentBrowser
        used={usedComputer}
        step={onMac ? undefined : browser?.step}
        using={working}
        runs={isThere}
        work={working && !waits && !isDeaf ? work : undefined}
        did={() => stepsHere().filter(({ isThere }) => isThere)}
        asking={asking && !onMac}
        givenBackSeq={givenBackSeq}
        // The agent stopped to wait for it, so it needs a word to carry on. One that is waiting for any
        // yes carries on with that, and a message would take its question away. One that never used it
        // waits for nothing.
        onGivenBack={() => {
          if (usedComputer && !waits) say({ text: "The computer is yours again.", files: [] });
        }}
      />
      <BrowserSmall />
      <StepsTool read={stepsHere} />
      <FilesTool
        read={() =>
          filesOf(
            saidHere().flatMap(({ messages }) => messages),
            jobs?.list.flatMap(({ documents }) => documents),
          )
        }
      />
    </>
  );
}

type OwnLine = {
  is: "lent" | "needs" | "limit" | "back";
  look: Look;
  until?: string;
  /** Another app of theirs that stands in, and not our cloud. */
  to?: App;
  /** The last reply ended by saying the same, which the line then says for it. */
  said?: boolean;
};

/** What there is to say of the app they picked: that it can't answer, or who does for it. */
function ownLine(
  look: Look,
  /** Why the last reply broke off, if it did. */
  broke: NonNullable<ReturnType<typeof brokeOff>>["why"] | undefined,
  lent: Lent | undefined,
): OwnLine | undefined {
  if (lent && !hasCome(lent.until)) return { is: "lent", look, ...lent };
  const said = broke === "signed_out";
  switch (look.status) {
    case "limit":
      return { is: "limit", look, until: look.until, said: broke === "limit" };
    case "signed_out":
    case "signing":
    case "not_installed":
    case "too_old":
      return { is: "needs", look, said };
    case "ready":
      return said ? { is: "back", look, said } : undefined;
  }
}

/** One line on the person's own Claude or Codex, and the way on (the canvas's Notice). */
function OwnNotice(props: {
  mac: ThisMac;
  app: App;
  line: OwnLine;
  /** They picked that it waits until the plan is back, in Settings. */
  waits: boolean;
  /** Our cloud answers in its place. Only ever from this button: it costs us. */
  onLend: (until: string | undefined) => void;
  onStop: () => void;
  onCarryOn: () => void;
}) {
  const { mac, app, line } = props;
  const icon = <AppLogo app={app} size={15} />;
  switch (line.is) {
    case "lent": {
      const when = comesBack(line.until);
      const on = line.to ? ownApps[line.to].name : "our cloud";
      return (
        <Notice icon={icon} quiet={{ label: "Stop", onPick: props.onStop }}>
          {when ? `Used up. On ${on} until ${when}.` : `Used up. On ${on}.`}
        </Notice>
      );
    }
    case "limit":
      return (
        <Notice
          icon={icon}
          loud={
            props.waits
              ? undefined
              : { label: "Use our cloud", onPick: () => props.onLend(line.until) }
          }
        >
          {lineOf(app, line.look, true)}
        </Notice>
      );
    case "back":
      return (
        <Notice icon={icon} loud={{ label: "Carry on", onPick: props.onCarryOn }}>
          You’re signed in to {ownApps[app].name}.
        </Notice>
      );
    case "needs":
      return (
        <Notice icon={icon} buttons={<WayOut mac={mac} app={app} look={line.look} />}>
          {lineOf(app, line.look, true)}
        </Notice>
      );
  }
}

const textOf = (message?: EveMessage) =>
  (message?.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");

/** What the person said, as the chat has it: eve keeps of a file its name alone. */
const saidIn = (message: EveMessage): Message => ({
  text: textOf(message),
  files: message.parts.flatMap((part) => {
    if (part.type !== "file") return [];
    const { mediaType, filename = mediaType } = part;
    return { type: "file", data: "", mediaType, filename };
  }),
});

/** A message as eve takes it: it refuses words that are empty, so files alone go alone. */
const contentOf = ({ text, files }: Message) =>
  files.length ? [...(text ? [{ type: "text" as const, text }] : []), ...files] : text;

/** The words eve shows of a message that it has not sent, with its files among them. */
const asUnsent = ({ text, files }: Message) =>
  [text, ...files.map((f) => `[file: ${f.filename}]`)].filter(Boolean).join("\n");

/** How often the person has said this, as eve has it: not what this page shows of one on its way. */
const timesIn = (messages: readonly EveMessage[], message: Message) =>
  messages.filter(({ role, parts, metadata }) => {
    const { status } = metadata ?? {};
    if (role !== "user" || status === "failed" || status === "submitted") return false;
    const said = parts.flatMap((p) => {
      if (p.type === "text") return p.text || [];
      return p.type === "file" ? `[file: ${p.filename}]` : [];
    });
    return said.join("\n") === asUnsent(message);
  }).length;

/** Without those that are in the box again: eve goes on showing them, one for every try. */
function withoutReturned(messages: readonly EveMessage[], returned: readonly string[]) {
  const left = [...returned];
  return messages.filter((message) => {
    const at = message.metadata?.status === "failed" ? left.indexOf(textOf(message)) : -1;
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/**
 * What the hub dropped behind a stop was not sent, as long as it is neither in the box again (`given`)
 * nor said since.
 */
function withoutTakenBack(
  messages: readonly EveMessage[],
  dropped: ReadonlySet<string | undefined>,
  given: ReadonlySet<string>,
) {
  if (!dropped.size) return messages;
  return messages.flatMap((message, at) => {
    const turnId = message.metadata?.turnId;
    if (!turnId || !dropped.has(turnId)) return message;
    if (message.role !== "user" || given.has(turnId)) return [];
    const isSaid = messages
      .slice(at + 1)
      .some(
        (m) =>
          m.role === "user" &&
          !isHandOver(m) &&
          !dropped.has(m.metadata?.turnId) &&
          isIn(saidIn(message), saidIn(m)),
      );
    if (isSaid) return [];
    return { ...message, metadata: { ...message.metadata, status: "failed" as const } };
  });
}

/** What a tool is asked for with. The Inbox has only the hub's words for it, which say all of it too. */
export const inputOf = ({ request, call }: Asked): unknown =>
  call && !("input" in call) ? inputIn(request.prompt) : call?.input;

/** A request's question, and under it what a yes means: eve's own title, or its first question. */
export function wordsOf(asked: Asked): { title: string; line?: string } {
  const {
    request: { title, prompt },
    call,
  } = asked;
  const appTool = call ? describeAppTool(call.name) : undefined;
  const hasRaw = (text?: string) => !!text && !!call && text.includes(call.name);
  if (appTool) {
    // A tool's raw name is no title. Under one it stays: what a yes covers is never left out.
    const hasArgs = formatToolArgs(inputOf(asked)).length > 0;
    // The arguments have a list of their own, so of the hub's words only the names an app gave are
    // left: they end in an empty line, which no argument can hold (agent/lib/apps.ts).
    const under = (text = "") =>
      (hasArgs ? text.slice(0, Math.max(0, text.indexOf("\n\n"))) : text) || undefined;
    if (title && !hasRaw(title)) return { title, line: under(prompt) };
    if (prompt) {
      const nl = prompt.indexOf("\n");
      const head = (nl === -1 ? prompt : prompt.slice(0, nl)).trim();
      const rest = nl === -1 ? "" : prompt.slice(nl + 1).trim();
      if (head && !hasRaw(head)) {
        if (nl !== -1) return { title: head, line: under(rest) };
        const [, asks, after] = /^(.*?\?)\s+([\s\S]+)$/.exec(head) ?? [];
        return asks ? { title: asks, line: under(after) } : { title: head };
      }
    }
    return { title: appTool.ask, line: under(prompt) };
  }
  if (title) return { title, line: prompt };
  const [, asks, rest] =
    /^(.*?\?)\s+([\s\S]+)$/.exec(prompt) ?? /^(.*)\n([\s\S]+)$/.exec(prompt) ?? [];
  return asks ? { title: asks, line: rest } : { title: prompt };
}

type ConnectPrompt = {
  callId: string;
  app: AppId;
  name: string;
  status: "not_connected" | "needs_reconnect";
};

function connectCardsFor(
  messages: readonly EveMessage[],
  index: number,
  dismissed?: ReadonlySet<string>,
): ConnectPrompt[] {
  // Once the person has sent a later message, older connect prompts are no longer waiting.
  if (messages.slice(index + 1).some((m) => m.role === "user")) return [];
  const message = messages[index];
  if (!message || message.role === "user") return [];
  const out: ConnectPrompt[] = [];
  for (const part of message.parts) {
    if (part.type !== "tool" || part.name !== "connect_app" || part.state !== "completed") continue;
    if (dismissed?.has(part.callId)) continue;
    const status = field(part.output, "status");
    const rawApp = field(part.output, "app") ?? field(part.input, "app");
    if ((status !== "not_connected" && status !== "needs_reconnect") || !isAppId(rawApp)) continue;
    const rawName = field(part.output, "name");
    const name = typeof rawName === "string" && rawName ? rawName : appName(rawApp);
    out.push({ callId: part.callId, app: rawApp, name, status });
  }
  return out;
}

function pendingConnectAppIds(
  messages: readonly EveMessage[],
  dismissed?: ReadonlySet<string>,
): AppId[] {
  const apps = new Set<AppId>();
  for (let i = 0; i < messages.length; i++) {
    for (const card of connectCardsFor(messages, i, dismissed)) apps.add(card.app);
  }
  return [...apps];
}

function ConnectCard(props: {
  prompt: ConnectPrompt;
  connected: boolean;
  opening: boolean;
  failed: boolean;
  onConnect: () => void;
  onDismiss: () => void;
  onCarryOn: () => void;
}) {
  const { app, name, status } = props.prompt;
  if (props.connected)
    return (
      <NeedsYou icon="check" title={`${name} is connected`}>
        <Button kind="do" onClick={props.onCarryOn}>
          Carry on
        </Button>
      </NeedsYou>
    );
  const [title, action] =
    status === "needs_reconnect"
      ? [`Sign in to ${name}`, "Sign in"]
      : [`Connect ${name} to do this`, "Connect"];
  return (
    <NeedsYou
      icon={appIcon(app)}
      title={title}
      line={`It opens in your browser. ${APP_PRIVACY_NOTE}`}
      busy={props.opening}
      error={props.failed && "Cannot reach your apps."}
    >
      <Button waiting={props.opening} onClick={props.onDismiss}>
        Not now
      </Button>
      <Button kind="do" waiting={props.opening} onClick={props.onConnect}>
        {props.opening ? `Opening ${name}…` : action}
      </Button>
    </NeedsYou>
  );
}

/** What only the person can do before their agent goes on: sign in to an app, give the computer back. */
function NeedsYou(props: {
  icon: IconName;
  title: string;
  line?: string;
  busy?: boolean;
  error?: string | false;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="needs-you" aria-labelledby={titleId} aria-busy={props.busy}>
      <span className="round-place">
        <Sign name={props.icon} size={18} pen={1.7} />
      </span>
      <div>
        <h2 id={titleId}>{props.title}</h2>
        {props.line && <p>{props.line}</p>}
        {props.error && (
          <p className="error" role="alert">
            {props.error}
          </p>
        )}
      </div>
      <div className="needs-you-acts">{props.children}</div>
    </section>
  );
}

/**
 * The call of the latest unresolved PageHeld browser step in `messages[index]`, or undefined once the
 * person has sent a later message or a later browser step succeeded.
 */
function heldBrowserFor(
  messages: readonly EveMessage[],
  index: number,
  givenBack?: ReadonlySet<string>,
): string | undefined {
  if (messages.slice(index + 1).some((m) => m.role === "user")) return undefined;
  const message = messages[index];
  if (!message || message.role === "user") return undefined;
  // If any later assistant message already completed a browser step, this PageHeld is stale.
  for (const later of messages.slice(index + 1)) {
    if (later.parts.some((p) => isOnScreen(p) && p.state === "completed")) {
      return undefined;
    }
  }
  for (const part of message.parts.toReversed()) {
    if (!isOnScreen(part)) continue;
    if (part.state === "completed") return undefined;
    if (isPageHeld(part)) {
      if (givenBack?.has(part.callId)) return undefined;
      return part.callId;
    }
  }
  return undefined;
}

function latestHeldBrowser(
  messages: readonly EveMessage[],
  givenBack?: ReadonlySet<string>,
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const held = heldBrowserFor(messages, i, givenBack);
    if (held) return held;
  }
  return undefined;
}

function PageHeldCard(props: {
  giving: boolean;
  failed: boolean;
  onGiveBack: () => void;
  onOpenBrowser?: () => void;
}) {
  return (
    <NeedsYou
      icon="screen"
      title="You have the computer right now"
      line="Give it back so your agent can continue, or open it to finish up."
      busy={props.giving}
      error={props.failed && "That did not work. Try again."}
    >
      {props.onOpenBrowser && (
        <Button waiting={props.giving} onClick={props.onOpenBrowser}>
          Open the computer
        </Button>
      )}
      <Button kind="do" waiting={props.giving} onClick={props.onGiveBack}>
        Give back
      </Button>
    </NeedsYou>
  );
}

/** What the profile says now beside what a yes makes it. Without the hub's answer, only the new. */
function ProfileRows({ input }: { input: unknown }) {
  const [now] = useLoad(() => hub<{ profile: Record<string, string> }>("GET", "profile"));
  const changes = profileChanges(input, now.state === "ready" ? now.data.profile : undefined);
  return (
    <dl className="result-rows">
      {changes?.map((change) => (
        <div key={change.label}>
          <dt>{change.label}</dt>
          <dd>
            <ChangeWords {...change} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PromptCard(props: {
  prompt: Asked;
  onBox?: OnBox;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
}) {
  const { request, call } = props.prompt;
  const macPrompt = call?.name === MAC_PROMPT_TOOL ? macPromptIn(call.input) : undefined;
  if (macPrompt) {
    return (
      <MacPromptCard
        prompt={macPrompt}
        onBox={props.onBox}
        state={props.state}
        onAnswer={props.onAnswer}
      />
    );
  }
  const { title, line } = wordsOf(props.prompt);
  const answering = { state: props.state, onAnswer: props.onAnswer };
  const options = withTickets(request.options ?? [], call);
  const freeform = request.allowFreeform ?? !options.length;
  if (request.kind === "question")
    return (
      <Choice
        title={title}
        line={line}
        options={options}
        initial={request.initialOptionId}
        freeform={freeform}
        onBox={props.onBox}
        {...answering}
      />
    );
  const name = call?.name ?? "";
  const input = inputOf(props.prompt);
  const profile = name === "change_profile" && profileChanges(input);
  return (
    <CardOf
      doing={{
        ...{ id: call?.callId ?? "", name, input, is: "asks" },
        asked: {
          ...{ title, line: profile ? undefined : line, freeform, ...answering },
          options: options.map((option) => ({ ...option, label: actLabel(option, name) })),
        },
      }}
    >
      {profile ? <ProfileRows input={input} /> : undefined}
    </CardOf>
  );
}

/** An item of the Inbox as the chat has it, so both say the same. */
export const askedBy = (item: OpenItem): Asked => ({
  request: {
    kind: item.kind,
    title: item.title || undefined,
    prompt: item.prompt,
    options: item.options,
    allowFreeform: item.freeform,
  },
  call: item.tool
    ? // What their own app asks live is drawn from all of it: a plan, a form (`PromptCard`).
      {
        callId: item.id,
        name: item.tool,
        ...(item.macPrompt && { input: item.macPrompt as unknown as AskedInput }),
      }
    : undefined,
});

/** A question that takes one of a few words, as a job asks it. Whatever takes more is drawn whole. */
function yesOrNo(item: OpenItem): JobAsks | undefined {
  const { options: all } = item;
  if (item.ask || item.macPrompt || item.freeform || !all.length || all.length > 2) return;
  if (all.some(({ description, ticket }) => description || ticket)) return;
  const asked = askedBy(item);
  const options = item.options.map((one) => ({
    ...one,
    label: actLabel(one, item.tool ?? undefined),
  }));
  return { ...wordsOf(asked), options };
}

/** What an item of the Inbox asks, wherever that is shown. */
export function ItemQuestion(props: {
  item: OpenItem;
  onBox?: OnBox;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
}) {
  const { item, onAnswer, ...rest } = props;
  if (!item.ask) return <PromptCard prompt={askedBy(item)} onAnswer={onAnswer} {...rest} />;
  const { questions } = item.ask;
  return (
    <Questions
      asks={questions}
      onAnswer={(said) => onAnswer({ text: inWords(questions, said) })}
      {...rest}
    />
  );
}

/** The question that waits. Key it by its question (`useHeld`). */
function Asking(props: { moved: string; more: number; children: ReactNode }) {
  return (
    <div className="asking rise-in" {...useHeld(props.moved)}>
      {props.children}
      {props.more > 0 && <p className="caption asking-more">{props.more} more</p>}
    </div>
  );
}

/** Live non-blocking status emitted during a Mac turn (compacting, retrying, waiting on Mac). */
function MacStatusBanner({ status, appName }: { status?: MacStatus; appName?: string }) {
  if (!status || status.kind === "clear") return null;
  switch (status.kind) {
    case "mode":
      return status.permissionMode === "plan" ? (
        <p className="mac-status" role="status">
          Drafting a plan…
        </p>
      ) : null;
    case "waiting_on_mac":
      return <Notice icon="shield">Waiting for your approval on this Mac: {status.what}</Notice>;
    case "rate_limit_warning": {
      const reset =
        status.resetsAt && !Number.isNaN(Date.parse(status.resetsAt))
          ? ` Resets ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(status.resetsAt))}.`
          : "";
      return (
        <Notice icon="alert">
          Approaching your {appName ? `${appName} ` : ""}plan limit.{reset}
        </Notice>
      );
    }
    case "permission_denied":
      return (
        <Notice icon="shield">
          Blocked {status.tool}: {status.reason}
        </Notice>
      );
    case "notice":
      return <Notice icon={status.level === "warning" ? "alert" : "chat"}>{status.text}</Notice>;
    case "compacting":
      return (
        <p className="mac-status" role="status">
          Compacting conversation…
        </p>
      );
    case "retrying":
      return (
        <p className="mac-status" role="status">
          Retrying (attempt {status.attempt} of {status.maxRetries})…
        </p>
      );
    case "tool_progress":
      return (
        <p className="mac-status" role="status">
          Running {status.tool} · {Math.round(status.elapsedSeconds)} s
          {status.description ? ` · ${status.description}` : ""}
        </p>
      );
    case "tasks": {
      if (!status.tasks.length) return null;
      const running = status.tasks.filter(
        (task) => task.status === "running" || task.status === "in_progress",
      );
      const pending = status.tasks.filter((task) => task.status === "pending");
      if (running.length === 0 && pending.length === 0) return null;
      const current = (running.at(-1) ?? pending[0])?.description.trim();
      const count =
        running.length > 0
          ? `${running.length} ${running.length === 1 ? "task" : "tasks"} running`
          : `${pending.length} ${pending.length === 1 ? "step" : "steps"} remaining`;
      return (
        <p className="mac-status" role="status">
          {current ? `${count} · ${current}` : count}
        </p>
      );
    }
  }
}

/** What is in a box but for its words, which change with every letter: a long chat is not drawn for those. */
function useInBox(box: Box): Omit<InBox, "draft"> {
  const kept = useRef(box.now());
  const look = () => {
    const [was, now] = [kept.current, box.now()];
    const keys = Object.keys(now) as (keyof InBox)[];
    if (keys.some((key) => key !== "draft" && was[key] !== now[key])) kept.current = now;
    return kept.current;
  };
  return useSyncExternalStore(box.listen, look, look);
}

/**
 * Works a thing out for a message once, until what it is worked out `from` is another: a long chat is drawn
 * anew with every word that comes, and only its last message is another by that.
 */
function useKept<T>() {
  const kept = useRef(new WeakMap<EveMessage, { from: readonly unknown[]; is: T }>()).current;
  return (message: EveMessage, from: readonly unknown[], work: () => T): T => {
    const had = kept.get(message);
    if (had && from.every((one, at) => Object.is(one, had.from[at]))) return had.is;
    const is = work();
    kept.set(message, { from, is });
    return is;
  };
}

type Typed = Pick<Box, "now" | "listen">;
const silent = () => () => {};

/** Draws the message box with what is typed in it, and nothing else with that. */
function Typing(props: { of: string | Typed; children: (draft: string) => ReactNode }) {
  const { of } = props;
  const read = () => (typeof of === "string" ? of : of.now().draft);
  return props.children(
    useSyncExternalStore(typeof of === "string" ? silent : of.listen, read, read),
  );
}

/** Over the files in the box, where a Mac app before 0.7.0 or an older hub would leave them behind. */
function NoFilesYet({ app }: { app: string }) {
  const { frame } = useNow();
  if (!isOldMac() && (!frame || frame.filesToMac)) return null;
  return (
    <Notice>A file does not reach your own {app} yet. To have it read, pick Our cloud.</Notice>
  );
}

type ChatViewProps = {
  /** What the agent is called. */
  name: string;
  /** How the box's hint says whom a message goes to. */
  to?: string;
  /** Whom it is with, for the box and for a new one. */
  whom?: Omit<Whom, "state">;
  /** Somebody of the team, by the name they go by. */
  mate?: string;
  messages: readonly EveMessage[];
  /** The start page: the box alone, whatever was said, until something is said here. */
  start?: boolean;
  /** What was said before all of `messages`, above them. */
  earlier?: Before;
  working: boolean;
  /** Live turn status from the person's Mac while `working` is true. */
  macStatus?: MacStatus;
  /** How long the turn has worked, while this page knows. */
  work?: Timing;
  canStop: boolean;
  /** The turn still running, if any: its replies stay live after the person writes again. */
  liveTurn?: string;
  /** Whether the person stopped a turn. */
  byYou?: (turnId: string) => boolean;
  /** Whom they had answer in place of the one who wrote it, which stopped it. */
  switchedTo?: (turnId: string) => Seat | undefined;
  /** When a call finished. */
  endedAt?: (callId: string) => string | undefined;
  /** What this chat asked for that runs in a chat of its own. */
  jobs?: Jobs;
  /** eve's, of `messages`. */
  session?: string;
  /** The chat that asked for this one, which is a job's, and when. */
  askedIn?: string;
  askedAt?: string;
  /** What stands in a job's own chat until it begins. */
  before?: ReactNode;
  resuming: boolean;
  prompts: readonly Prompt[];
  answers: Record<string, AnswerState>;
  /** Live connection states for apps with an inline connect_app card. */
  appStates?: Partial<Record<AppId, AppState>>;
  connectingApp?: AppId;
  connectFailed?: AppId;
  dismissedConnects?: ReadonlySet<string>;
  onConnectApp?: (app: AppId) => void;
  onDismissConnect?: (callId: string) => void;
  onCarryOn?: (appName: string, callId: string) => void;
  /** Call ids whose PageHeld browser step has already been handed back in this view. */
  givenBackCalls?: ReadonlySet<string>;
  givingBack?: boolean;
  giveBackFailed?: boolean;
  onGiveBack?: (callId: string) => void;
  /** Sent while the agent is off, and waiting here until it is on. */
  held: readonly Message[];
  /** The files too big to keep in this tab, which the person has to attach again. */
  lost?: readonly string[];
  /** What is in the box may have been sent already. */
  maybeSent?: boolean;
  off: boolean;
  turnOnFailed?: boolean;
  onTurnOn: () => void;
  /** Who hears what was sent last only once its reply is over, by name. */
  hears?: string;
  /** Has it heard now; unset while that is under way. */
  onSendNow?: () => void;
  /** Who answers, where the person can pick. */
  seat?: ReactNode;
  /** Their Mac is away or asleep: our cloud answers from now on, what is in the box first. */
  onOurCloud: () => void;
  /** One line on their own Claude or Codex, when it can't answer. */
  own?: ReactNode;
  /** The last reply ended by saying the same. */
  ownSays?: boolean;
  /** It can't answer until that is put right, so nothing goes to it. */
  waits?: boolean;
  /** Their own app, by name, when it answers next. */
  ownApp?: string;
  /** Who wrote a reply. */
  writer?: (message: EveMessage) => Seat | undefined;
  failure?: Failure;
  /** Whose chat it is, and the person's other agents, for the stamps. */
  agent?: AgentView;
  crew?: readonly AgentView[];
  /** The chat that is always there: it goes on for days, so its lines say the day alone. */
  isMain?: boolean;
  /** When the turn of a message began. */
  saidAt?: (message: EveMessage) => string | undefined;
  /** How long a call ran, without the time it waited for the person. */
  took?: (callId: string) => number | undefined;
  /** Of a job's own chat, or another one that is on no list: its id. */
  id?: string;
  /** Home, in place of what was said. */
  day?: ReactNode;
  /** Shows the browser; unset while it is showing. */
  onWatch?: () => void;
  /** What is typed, or where that is kept: then the box alone is drawn anew with each letter. */
  draft: string | Typed;
  onDraft: (text: string) => void;
  files: readonly FilePart[];
  onAttach: (files: FilePart[]) => void;
  onRemove: (index: number) => void;
  onSend: () => void;
  onRetry: () => void;
  onStop: () => void;
  onSignOut: () => void;
  onNew: () => void;
  onAnswer: (interactionId: string, answer: Answer) => void;
  /** What their own Claude or Codex asks, answered in words. */
  onAnswerAsk?: (askId: string, text: string) => void;
  /** Says something as the person: "Try it again." */
  onSay?: (words: string) => void;
  /** Shows what a reply did in a place of its own, by the reply's id. */
  onSteps?: (message: string) => void;
};

export function ChatView(props: ChatViewProps) {
  const { prompts, held, agent, crew, onDraft } = props;
  const zone = useTimeZone();
  const messages = wholeReplies(props.messages);
  // The notice says it instead, for as long as nothing was said since and it has nothing else to say.
  const paused = messages.at(-1);
  const asleep = held.length || props.failure ? undefined : beforeSleep(paused);
  if (paused && asleep) messages[messages.length - 1] = { ...paused, parts: asleep.parts };
  const failure = props.failure ?? (asleep && "asleep");
  const own = !failure && props.own && <div className="own-notice">{props.own}</div>;
  const waits = Boolean(own) && props.waits;
  const broke = own && props.ownSays ? brokeOff(paused) : undefined;
  if (paused && broke) messages[messages.length - 1] = { ...paused, parts: broke.parts };
  // Last, so that a question or a row is drawn of the reply without what a notice says for it.
  const { shown, rows, open } = withAsks(messages, held);
  const box = useRef<HTMLTextAreaElement>(null);
  const kept = useFocusKept(() => {
    box.current?.focus();
    // A box drawn anew starts at the front of what was typed.
    const { length } = box.current?.value ?? "";
    box.current?.setSelectionRange(length, length);
  });
  const last = messages.at(-1);
  const calls = messages.flatMap(({ parts }) =>
    parts.flatMap((part) => (part.type === "tool" ? part.callId : [])),
  );
  // What waits for the person, the oldest first. What their own app asked is one of its calls, and
  // eve has the rest in order.
  const asking: { id: string; says: string; prompt?: Prompt }[] = prompts.map((prompt) => ({
    id: prompt.interactionId,
    says: waitingFor(prompt),
    prompt,
  }));
  if (open) {
    const at = calls.indexOf(open.id);
    const later = prompts.findIndex(({ call }) => call && calls.indexOf(call.callId) > at);
    const says = `Waiting for your answer: ${open.asks[0].question}`;
    asking.splice(later < 0 ? asking.length : later, 0, { id: open.id, says });
  }
  // The one shown stays until it is gone, so that no other takes its place under a click.
  const [frontId, setFrontId] = useState<string>();
  const front = asking.find(({ id }) => id === frontId) ?? asking[0];
  if (front?.id !== frontId) setFrontId(front?.id);
  const more = asking.length - 1;
  // The question goes from the chat to the box where a tool covers that, and what they picked goes with it.
  const picked = useRef(new Map<string, readonly Said[]>()).current;
  const onBoxOf = (id: string) => ({
    said: picked.get(id),
    onSaid: (said: readonly Said[]) => void picked.set(id, said),
  });
  const onBox = front && onBoxOf(front.id);
  // A reply is live while its turn runs, though the person may have written since (eve steers).
  const isLive = (message: EveMessage) =>
    (props.working || props.resuming) &&
    (message.metadata?.turnId === undefined
      ? message === last
      : message.metadata.turnId === props.liveTurn);
  // What is said by a card of its own, or on one: who wrote the letter is on its stamp.
  const around = useAround({ messages: shown, agent, crew, zone, onDraft, box });
  const carded = useMemo(() => cardedIn(around), [around]);
  const { jobs } = props;
  const saidIn = useKept<ReturnType<typeof partsOf>>();
  const lines = shown.flatMap((message, msgIndex) => {
    const turnId = message.metadata?.turnId;
    const by = message.role === "user" ? undefined : props.writer?.(message);
    const byYou = turnId !== undefined && props.byYou?.(turnId);
    const then = turnId === undefined ? undefined : props.switchedTo?.(turnId);
    const live = isLive(message);
    // A job that it started has a card, or is behind the message box, which says more than that it did.
    const hasJob = (id: unknown) =>
      jobs?.list.some(
        (job) => job.id === id || (job.askedTurn === turnId && job.askedSession === props.session),
      );
    const connectCards = connectCardsFor(messages, msgIndex, props.dismissedConnects);
    const cards = callsIn([message])
      .filter(
        (call) =>
          carded.has(call.callId) ||
          (startsJob(call) && hasJob(field(call.output, "id"))) ||
          connectCards.some(({ callId }) => callId === call.callId),
      )
      .map(({ callId }) => callId)
      .join(" ");
    const said = saidIn(message, [live, byYou, then, cards, props.name], () =>
      partsOf(message, {
        ...{ live, byYou, then, cards },
        name: props.name,
        endedAt: props.endedAt,
      }),
    );
    const { row, says, missed, given, onSite, hasCards } = said;
    const heldBrowserCard = heldBrowserFor(messages, msgIndex, props.givenBackCalls);
    // Nothing to show yet, or only what the question on the box says.
    const hasCard = hasCards || connectCards.length || heldBrowserCard || given.length;
    if (!row && !hasCard && !missed.length && !says) return [];
    // Watch stands by the browser's step while its turn goes on.
    const goesOn = turnId !== undefined && turnId === props.liveTurn && !front;
    return [
      {
        ...{ message, by, said, row, missed, given, lost: said.lost },
        ...{ connectCards, heldBrowserCard },
        onWatch: onSite && goesOn ? props.onWatch : undefined,
      },
    ];
  });
  const past = props.earlier?.past;
  const before = useMemo(
    () =>
      (past ?? []).map(({ id, saidAt, messages: said = [] }) => ({
        ...{ id, saidAt },
        ...withAsks(wholeReplies(said)),
      })),
    [past],
  );
  // Where another day begins, and what the person asked for first on each.
  const days: Day[] = [];
  const begins = new Map<EveMessage, number>();
  const look = (message: EveMessage, saidAt: ChatViewProps["saidAt"]) => {
    const at = Date.parse(saidAt?.(message) ?? "");
    if (Number.isNaN(at)) return;
    const id = dateIn(zone, at);
    const now = days.find((day) => day.id === id);
    const isTheirs = message.role === "user" && !isPassedOn(message);
    if (!now) {
      begins.set(message, at);
      days.push({ id, name: daysIn(zone)(at), what: isTheirs ? firstLine(message) : "" });
    } else if (!now.what && isTheirs) now.what = firstLine(message);
  };
  for (const { shown, saidAt } of before) for (const one of shown) look(one, saidAt);
  for (const { message } of lines) look(message, props.saidAt);
  const today = dateIn(zone, Date.now());
  // Only under the one of today: what waited in the days before says nothing of now.
  const briefed = lines.findLast(({ message }) => {
    const at = Date.parse(props.saidAt?.(message) ?? "");
    if (Number.isNaN(at) || dateIn(zone, at) !== today) return false;
    return isBrief(message, messages);
  })?.message;
  const dayLine = (message: EveMessage) => {
    const at = begins.get(message);
    // One that was passed on says itself when that was.
    if (at === undefined || isPassedOn(message)) return;
    return <DayLine at={at} zone={zone} time={!props.isMain} />;
  };
  const places = placesOf(jobs, [
    ...before.map(({ id, shown }) => ({ session: id, messages: shown })),
    { session: props.session, messages: lines.map(({ message }) => message) },
  ]);
  const question = (item: OpenItem, onBox?: OnBox) => (
    <ItemQuestion
      item={item}
      onBox={onBox}
      state={jobs?.states[item.id]}
      onAnswer={(given) => jobs?.answer(item, given)}
    />
  );
  const jobCards = (message?: EveMessage) => {
    const list = jobs && places.get(message);
    return list ? [<JobCards key="jobs" list={list} jobs={jobs} />] : [];
  };
  // One that is caught up on as it opens may still bring the reply that they belong under. After that
  // they stay, with what is typed in them.
  const [isRead, setIsRead] = useState(!props.resuming);
  if (!isRead && !props.resuming) setIsRead(true);
  const atEnd = isRead ? jobCards() : [];
  // The oldest, so that a newer one never takes its place under a click.
  const [jobAsk, ...jobAsks] = jobs?.asks ?? [];
  // Whose words they are matters only in a chat that more than one has written in.
  const mixed = new Set(lines.flatMap(({ by }) => by ?? [])).size > 1;
  const markOf = (index: number) => {
    const by = mixed ? lines[index]?.by : undefined;
    return by === lines[index - 1]?.by ? undefined : by;
  };
  const steps = useRef(props.onSteps);
  steps.current = props.onSteps;
  const [onSteps] = useState(() => (message: string) => steps.current?.(message));
  // biome-ignore lint/correctness/useExhaustiveDependencies: all that its lines, days and cards come from.
  const earlier = useMemo(
    () =>
      props.earlier && (
        <Earlier
          {...props.earlier}
          name={props.name}
          shown={before}
          day={dayLine}
          cards={jobCards}
          onSteps={props.onSteps && onSteps}
        />
      ),
    [
      ...[before, props.earlier?.state, props.name, zone, today, !!props.onSteps],
      ...[jobs?.list, jobs?.asks, jobs?.states, jobs?.stops],
    ],
  );
  const plan = usePlan();
  const drawn = useKept<ReactNode>();
  // Removed from the organization: nothing here works any more, and retrying will not help.
  if (props.failure === "removed") return <NotInTeam onSignOut={props.onSignOut} />;
  const blocked = ["stranded", "ended", "no-organization"].includes(props.failure ?? "");
  // A message takes an approval back and is read in its place, unless it would wait here or can't go,
  // or the approval has its answer.
  const answered = front && ["sending", "sent", "already"].includes(props.answers[front.id]);
  const canSayInstead =
    front?.prompt?.request.kind === "approval" && !answered && !props.off && !waits && !blocked;
  const hasJobs = atEnd.length > 0 || !!jobs?.list.some(isOpen);
  const isEmpty =
    !messages.length && !held.length && !prompts.length && !props.resuming && !hasJobs;
  // A job has its name from the start, also while it waits in line and has nothing in it yet.
  const isNew = props.start || (isEmpty && !props.earlier && !props.askedIn);
  // Live Mac turn status (ignored once the turn is idle or cleared).
  const liveStatus =
    props.working && props.macStatus && props.macStatus.kind !== "clear"
      ? props.macStatus
      : undefined;
  const waitingOnMac = liveStatus?.kind === "waiting_on_mac";
  // The row's own words, or the question, replace "Working". Waiting on Mac pauses the shimmer.
  const thinking =
    props.working &&
    !prompts.length &&
    !waitingOnMac &&
    !lines.some(({ row, said }) => row?.live || said.works);
  const { work } = props;
  const timed = lines.findLast(({ row }) => row?.live);
  // A step that no row shows runs too, and words that are being written are not nothing.
  const goesOn = messages.some(
    (message) =>
      isLive(message) &&
      message.parts.some((part) =>
        part.type === "tool"
          ? unfinished(part)
          : part.type === "text" && part.state === "streaming",
      ),
  );
  const isOff = props.off && held.length > 0;
  // On the message box where that alone is in sight: a tool lies over the chat, or this is the start page.
  const isOnBox = isNew || !!plan?.tool?.wide;
  const asks = front && (
    // A file above the line moves it, and so does one more thing that their own app asks.
    <Asking key={front.id} more={more} moved={`${props.files.length} ${open?.asks.length}`}>
      {front.prompt ? (
        <PromptCard
          prompt={front.prompt}
          onBox={onBox}
          state={props.answers[front.id]}
          onAnswer={(answer) => props.onAnswer(front.id, answer)}
        />
      ) : (
        open && (
          <Questions
            asks={open.asks}
            waits={waits}
            onBox={onBox}
            state={props.answers[open.id]}
            onAnswer={(said) => props.onAnswerAsk?.(open.id, open.words(said))}
          />
        )
      )}
    </Asking>
  );
  /** What stands on the message box. */
  const notices = (
    <div className="chat-foot">
      {/* The keyboard stays where it is, so a screen reader is told. Keyed, for two that ask the same. */}
      <p className="sr-only" role="status">
        {front && <span key={front.id}>{`${front.says}${more ? `. ${more} more` : ""}`}</span>}
      </p>
      <p className="sr-only job-asks" role="status">
        {jobAsk && (
          <span key={jobAsk.id}>
            {`${waitingFor(askedBy(jobAsk))}${jobAsks.length ? `. ${jobAsks.length} more` : ""}`}
          </span>
        )}
      </p>
      <JobNews list={jobs?.list} />
      <JobsHeard jobs={jobs} messages={messages} />
      {failure && (
        <FailureNotice
          failure={failure}
          name={props.name}
          asleep={asleep?.notice}
          onRetry={props.onRetry}
          onNew={props.onNew}
          onTurnOn={props.onTurnOn}
          onOurCloud={props.onOurCloud}
        />
      )}
      {own}
      <MacStatusBanner status={liveStatus} appName={props.ownApp} />
      {props.lost && props.lost.length > 0 && (
        <Notice role="alert">
          Could not keep {props.lost.join(", ")}. Attach {props.lost.length > 1 ? "them" : "it"}{" "}
          again.
        </Notice>
      )}
      {props.maybeSent && (
        <Notice role="alert">
          This may have been sent. If you send it again, it may run twice.
        </Notice>
      )}
      {props.ownApp && props.files.length > 0 && <NoFilesYet app={props.ownApp} />}
      {jobs && (
        <JobsAtWork
          jobs={jobs}
          isRead={isRead}
          liveTurn={props.liveTurn}
          asks={yesOrNo}
          question={(item) => question(item, onBoxOf(item.id))}
          moved={`${props.files.length} ${front?.id}`}
        />
      )}
      {isOnBox && asks}
    </div>
  );
  const hint = canSayInstead
    ? "Or say what to change"
    : props.start
      ? "What do you need?"
      : props.askedIn
        ? "Write in this job"
        : `Message ${props.to ?? "your agent"}`;
  const pose: AgentState | undefined = props.start
    ? undefined
    : front
      ? "Needs you"
      : props.off
        ? "Off"
        : props.working
          ? "Working"
          : undefined;
  const typing = (draft: string) => (
    <Composer
      box={box}
      hint={hint}
      whom={
        props.whom && {
          ...props.whom,
          // It is settled with the first message.
          onPick: isNew ? props.whom.onPick : undefined,
          state: pose,
        }
      }
      draft={draft}
      onDraft={props.onDraft}
      files={props.files}
      onAttach={props.onAttach}
      onRemove={props.onRemove}
      onSend={props.onSend}
      canStop={props.canStop}
      onStop={props.onStop}
      time={work && <WorkTime work={work} />}
      seat={props.seat}
      blocked={blocked}
      // Catching up holds back the sending alone: a box that is switched off loses the keyboard.
      waits={waits || (props.resuming && !props.start)}
    />
  );
  const title = (
    <h1 id="chat-heading" className={isNew ? undefined : "sr-only"}>
      {isNew ? "What do you need?" : "Chat"}
    </h1>
  );
  return (
    <section
      className="chat"
      data-new={isNew || undefined}
      aria-labelledby="chat-heading"
      {...kept}
    >
      {props.day ? (
        props.day
      ) : isNew && props.whom ? (
        <NewChat
          whom={props.whom}
          mate={props.mate}
          onBegin={(words) => {
            props.onDraft(words);
            box.current?.focus();
          }}
        />
      ) : (
        title
      )}
      {!isNew && (
        <Thread days={props.isMain ? days : undefined} asks={!!front && !isOnBox}>
          <AroundIt value={around}>
            {earlier}
            {props.before}
            {lines.map((line, index) => {
              const { message, row, connectCards, heldBrowserCard, missed, given, lost } = line;
              const { onWatch } = line;
              const day = dayLine(message);
              const when = [begins.get(message), today, zone, props.isMain];
              if (message.role === "user")
                return drawn(
                  message,
                  [...when, rows.get(message), crew, props.askedIn, props.askedAt],
                  () => (
                    <Fragment key={message.id}>
                      {day}
                      {props.askedIn && briefIn(textOf(message)) ? (
                        <JobNote
                          text={textOf(message)}
                          askedIn={props.askedIn}
                          since={index ? undefined : props.askedAt}
                        />
                      ) : isPassedOn(message) ? (
                        <PassedOn
                          text={textOf(message)}
                          by={crew?.find(({ main }) => main)}
                          at={props.saidAt?.(message)}
                          zone={zone}
                        />
                      ) : (
                        <Mine
                          answered={rows.get(message)}
                          text={textOf(message)}
                          files={filesSent(message)}
                          failed={message.metadata?.status === "failed"}
                        />
                      )}
                    </Fragment>
                  ),
                );
              const isLast = index === lines.length - 1 && !held.length;
              const its = jobCards(message);
              const draw = () => (
                <Fragment key={message.id}>
                  {day}
                  <Reply
                    message={message}
                    name={props.name}
                    by={markOf(index)}
                    row={waitingOnMac && row?.live ? { ...row, live: false } : row}
                    time={work && !waitingOnMac && line === timed && <WorkTime work={work} />}
                    live={isLive(message)}
                    missed={missed}
                    onWatch={onWatch}
                    onSteps={props.onSteps && onSteps}
                    lost={lost}
                    onAgain={
                      isLast && !props.working && !front
                        ? () => props.onSay?.("Try it again.")
                        : undefined
                    }
                    saidAt={props.saidAt?.(message)}
                    endedAt={props.endedAt}
                    took={props.took}
                    cards={[
                      ...(message === briefed && props.id
                        ? [<Posts key="posts" chat={props.id} />]
                        : []),
                      ...its,
                      ...given,
                      ...connectCards.map((c) => (
                        <ConnectCard
                          key={`connect-${c.callId}`}
                          prompt={c}
                          connected={props.appStates?.[c.app] === "connected"}
                          opening={props.connectingApp === c.app}
                          failed={props.connectFailed === c.app}
                          onConnect={() => props.onConnectApp?.(c.app)}
                          onDismiss={() => props.onDismissConnect?.(c.callId)}
                          onCarryOn={() => props.onCarryOn?.(c.name, c.callId)}
                        />
                      )),
                      ...(heldBrowserCard && props.onGiveBack
                        ? [
                            <PageHeldCard
                              key={`held-${heldBrowserCard}`}
                              giving={Boolean(props.givingBack)}
                              failed={Boolean(props.giveBackFailed)}
                              onGiveBack={() => props.onGiveBack?.(heldBrowserCard)}
                              onOpenBrowser={props.onWatch}
                            />,
                          ]
                        : []),
                    ]}
                  />
                </Fragment>
              );
              // One with something to press in it, or that goes on, is drawn as it is now.
              const isOver =
                !isLast && !isLive(message) && line !== timed && !lost && message !== briefed;
              if (!isOver || its.length || connectCards.length || heldBrowserCard) return draw();
              return drawn(message, [...when, line.said, markOf(index), !!props.onSteps], draw);
            })}
            {held.map((message, index) => (
              <Mine
                // biome-ignore lint/suspicious/noArrayIndexKey: what waits only grows, or goes from the front.
                key={index}
                answered={rows.get(message)}
                text={message.text}
                files={message.files.map((file) => ({ ...file, size: bytesIn(file.data) }))}
              />
            ))}
            {props.hears && (
              <Notice
                quiet={props.onSendNow && { label: "Stop and send now", onPick: props.onSendNow }}
              >
                {props.hears} hears this when it is done.
              </Notice>
            )}
            {isOff && (
              <div className="message" data-role="agent">
                <Notice icon="power" loud={{ label: "Turn on", onPick: props.onTurnOn }}>
                  {props.name} is off.
                </Notice>
                {props.turnOnFailed && (
                  <p className="error" role="alert">
                    Could not turn it on. Try again.
                  </p>
                )}
              </div>
            )}
            {thinking && (
              <div className="message" data-role="agent">
                <p className="tool-row thinking">
                  {work ? (
                    <Working work={work} mayBeQuiet={!goesOn} />
                  ) : (
                    <span className="shimmer">Working</span>
                  )}
                </p>
              </div>
            )}
            {atEnd.length > 0 && (
              <div className="message" data-role="agent">
                <div className="message-cards">{atEnd}</div>
              </div>
            )}
            {!isOnBox && asks}
          </AroundIt>
        </Thread>
      )}
      <MessageBox above={notices}>
        <Typing of={props.draft}>{typing}</Typing>
      </MessageBox>
    </section>
  );
}

/** What a message comes to: its row, what did not work, and what it gave. */
function partsOf(
  message: EveMessage,
  its: {
    live: boolean;
    byYou?: boolean;
    then?: Seat;
    /** The calls that have a card, apart from what did not work. */
    cards: string;
    name: string;
    endedAt?: (callId: string) => string | undefined;
  },
) {
  const { parts, role } = message;
  // What did not work is said once the reply is over, and only as long as it is the last word.
  const lost = its.live || role === "user" ? undefined : lostIn(parts);
  const cards = [...its.cards.split(" "), lost?.call.callId];
  return {
    lost,
    row: toolRow(parts, its.live, {
      byYou: its.byYou,
      switchedTo: its.then && seats[its.then].name,
      endedAt: its.endedAt,
      hasCard: (callId) => cards.includes(callId),
    }),
    says: parts.some((p) => (p.type === "text" ? p.text : p.type === "file")),
    /** What runs now has a card, which says so. */
    works: its.live && callsIn([message]).some((one) => keepsCard(one) && unfinished(one)),
    // Said by a card alone: what was sent, tickets, a job, what did not work.
    hasCards:
      !!lost ||
      callsIn([message]).some((one) => keepsCard(one) || startsJob(one) || !!settledTickets(one)),
    missed: missedFiles(message, its.name),
    given: givenIn(message),
    onSite: parts.some(isOnScreen),
  };
}

/** The cards of what a reply gave the person: the documents it wrote or changed, and its files. */
const givenIn = ({ parts }: EveMessage) => [
  ...documentsIn(parts).map((doc) => <DocumentCard key={doc.id} doc={doc} />),
  ...filesIn(parts).map((file) => <FileCard key={file.path} file={file} />),
];

type Before = {
  past: readonly Past[];
  state: "idle" | "loading" | "failed";
  /** Reads the one before those that are here. */
  onMore: () => void;
};

/** What was said in the main chat before eve began its session anew: to look at, one session at a time. */
function Earlier(
  props: Before & {
    /** The agent's. */
    name: string;
    /** Each of `past` as it is drawn. */
    shown: readonly ({ id: string } & ReturnType<typeof withAsks>)[];
    /** The line over a message that begins a day. */
    day: (message: EveMessage) => ReactNode;
    /** Those of the jobs that a reply asked for. */
    cards: (message: EveMessage) => readonly ReactNode[];
    onSteps?: (message: string) => void;
  },
) {
  const { past, name } = props;
  return (
    // A whole session comes at once: nothing for a screen reader to read out.
    <div className="thread-earlier" aria-live="off">
      {past.some(({ messages }) => !messages) && (
        <Button kind="quiet" waiting={props.state === "loading"} onClick={props.onMore}>
          Earlier
        </Button>
      )}
      {props.state === "failed" && (
        <p className="error" role="alert">
          Could not load it. Try again.
        </p>
      )}
      {props.shown.map(({ id, shown, rows }) => (
        <Fragment key={id}>
          {shown.map((message) => (
            <Fragment key={message.id}>
              {props.day(message)}
              {message.role === "user" ? (
                <Mine
                  answered={rows.get(message)}
                  text={textOf(message)}
                  files={filesSent(message)}
                  failed={message.metadata?.status === "failed"}
                />
              ) : (
                <Reply
                  message={message}
                  name={name}
                  row={toolRow(message.parts, false)}
                  onSteps={props.onSteps}
                  missed={missedFiles(message, name)}
                  cards={[...props.cards(message), ...givenIn(message)]}
                />
              )}
            </Fragment>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** What was said, with the newest in sight: the page keeps the end as more comes, and any other place too. */
function Thread(props: {
  /** Unset for a chat that has no days to go to. */
  days?: readonly Day[];
  /** Something waits for the person at its end. */
  asks: boolean;
  children: ReactNode;
}) {
  const { days = [] } = props;
  const el = useRef<HTMLDivElement>(null);
  const [isUp, setIsUp] = useState(false);
  const [read, setRead] = useState<string>();
  const now = read ?? days.at(-1)?.id ?? "";
  const look = () => {
    const box = el.current;
    if (!box) return;
    // It begins at its end, so all before that is less than nothing.
    setIsUp(box.scrollTop < -240);
    const top = box.getBoundingClientRect().top + 60;
    const lines = [...box.querySelectorAll<HTMLElement>(".day-begins")];
    setRead(
      lines.findLast((line) => line.getBoundingClientRect().top < top)?.dataset.day ??
        lines[0]?.dataset.day,
    );
  };
  const toEnd = () => el.current?.scrollTo({ top: 0, behavior: glide() });
  const goTo = (day: string) => {
    if (day === days.at(-1)?.id) return toEnd();
    const line = el.current?.querySelector(`[data-day="${day}"]`);
    line?.scrollIntoView({ block: "start", behavior: glide() });
  };
  const plan = usePlan();
  // The row has room for it beside the tabs, and no tool is open in the way.
  const hasDays = days.length > 0 && !plan?.tool && (plan?.page.w ?? 0) >= 812;
  return (
    <>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a browser lets the keyboard scroll only what it can be on. */}
      <div className="thread" role="log" tabIndex={0} ref={el} onScroll={look}>
        <div className="thread-lines">{props.children}</div>
      </div>
      {isUp && (
        <div className="thread-down">
          <IconButton
            label={props.asks ? "To what waits for you" : "To the newest"}
            icon="down"
            size={36}
            iconSize={16}
            pen={2}
            onClick={toEnd}
          />
        </div>
      )}
      {hasDays && (
        <RowEnd>
          <DayPick days={days.toReversed()} now={now} onPick={goTo} />
        </RowEnd>
      )}
    </>
  );
}
const glide = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

/** An agent wrote it to this one, and not the person (`FROM_AGENT`, agent/lib/session-view.ts). */
const PASSED = /^From (?:the main agent|the chat that asked):\s*/;
const isPassedOn = (message: EveMessage) => message.role === "user" && PASSED.test(textOf(message));

/** Who passed it on and when, which opens to what that was. */
function PassedOn(props: { text: string; by?: AgentView; at?: string; zone?: string }) {
  const { by, zone } = props;
  const [open, setOpen] = useState(false);
  const at = Date.parse(props.at ?? "");
  return (
    <article className="passed">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Mascot size={26} character={by?.character ?? 0} state="Idle" />
        {by?.name ?? "Your agent"} passed this on{Number.isNaN(at) ? "" : ` ${whenWas(at, zone)}`}
      </button>
      {open && <p className="selectable">{props.text.replace(PASSED, "")}</p>}
    </article>
  );
}
/** "this morning", "yesterday", "on 22 December". */
function whenWas(at: number, zone?: string): string {
  const day = daysIn(zone)(at);
  if (day === "Yesterday") return "yesterday";
  if (day !== "Today") return `on ${day}`;
  const hour = Number(datesIn(zone).time(at).slice(0, 2));
  return hour < 12 ? "this morning" : hour < 18 ? "this afternoon" : "this evening";
}

/** The brief, which says how much waits: what that is stands under it. */
function isBrief(message: EveMessage, messages: readonly EveMessage[]): boolean {
  const turnId = message.metadata?.turnId;
  if (!turnId || message.role === "user" || isReminder(message)) return false;
  const asked = messages.find((one) => one.role === "user" && one.metadata?.turnId === turnId);
  // In a chat of its own the hub asks for it in the person's name (`briefMessage`, agent/lib/brief.ts).
  return !asked || /^My brief for \d/.test(textOf(asked));
}

const firstLine = (message: EveMessage) => firstLineOf(saidIn(message));

/** Every call in these messages, in the order that they were made. */
const callsIn = (messages: readonly EveMessage[]): EveToolPart[] =>
  messages.flatMap(({ parts }) => parts.filter((part) => part.type === "tool"));

/** What the cards know of the chat: the same as long as that is, so that typing draws none of them again. */
function useAround(props: {
  messages: readonly EveMessage[];
  agent?: AgentView;
  crew?: readonly AgentView[];
  zone?: string;
  onDraft: (text: string) => void;
  box: RefObject<HTMLTextAreaElement | null>;
}): Around {
  const { agent, crew, zone, box } = props;
  const calls = callsIn(props.messages);
  const kept = useRef(calls);
  const isSame =
    kept.current.length === calls.length && calls.every((call, at) => call === kept.current[at]);
  if (!isSame) kept.current = calls;
  const now = kept.current;
  const draft = useRef(props.onDraft);
  draft.current = props.onDraft;
  return useMemo(
    () => ({
      ...{ agent, crew: crew ?? [], calls: now, zone },
      write: (words) => {
        const typed = box.current?.value.trimEnd();
        draft.current(typed ? `${typed}\n${words}` : words);
        box.current?.focus();
      },
    }),
    [agent, crew, now, zone, box],
  );
}

/** The calls that a card in the chat speaks for, so that no row has to. */
const cardedIn = ({ calls }: Around): ReadonlySet<string> =>
  new Set(
    calls.flatMap((call) => {
      const writer = writtenBy(call, calls);
      return [...(keepsCard(call) ? [call.callId] : []), ...(writer ? [writer.callId] : [])];
    }),
  );

const startsJob = ({ name, input, state }: EveToolPart) =>
  name === "jobs" && field(input, "action") === "start" && state === "completed";

/** What a screen reader is told as a question comes. */
export function waitingFor(prompt: Asked): string {
  const { title } = wordsOf(prompt);
  if (prompt.request.kind === "question") return `Waiting for your answer: ${title}`;
  return `Waiting for your yes: ${title.charAt(0).toLowerCase()}${title.slice(1).replace(/\?$/, "")}`;
}

function FailureNotice(props: {
  failure: Failure;
  /** The agent's. */
  name: string;
  /** What a reply that paused for their Mac ended on. */
  asleep?: string;
  onRetry: () => void;
  onNew: () => void;
  onTurnOn: () => void;
  onOurCloud: () => void;
}) {
  const again = { label: "Try again", onPick: props.onRetry };
  switch (props.failure) {
    case "failed":
      return (
        <Notice role="alert" loud={again}>
          That did not work.
        </Notice>
      );
    case "stranded":
      return (
        <Notice role="alert" loud={{ label: "New chat", onPick: props.onNew }}>
          This chat can’t continue after an update. Start a new one; your agent still remembers what
          matters.
        </Notice>
      );
    case "ended":
      return (
        <Notice role="alert" loud={{ label: "New chat", onPick: props.onNew }}>
          This chat has ended. Start a new one; your agent still remembers what matters.
        </Notice>
      );
    case "too-large":
      return (
        <Notice role="alert">
          That is too large to send. A file can be up to 8 MB: take one out, or send them one by
          one.
        </Notice>
      );
    case "unreachable":
      return (
        <Notice role="alert" loud={again}>
          Cannot reach your agent.
        </Notice>
      );
    case "no-organization":
      return (
        <Notice role="alert">
          Your account is not part of an organization yet. Ask your admin to add you.
        </Notice>
      );
    case "no-mac":
      return (
        <Notice role="alert" loud={{ label: "Carry on in our cloud", onPick: props.onOurCloud }}>
          This Mac is not connected to the hub right now.
        </Notice>
      );
    case "not-offered":
      return (
        <Notice role="alert" loud={{ label: "Carry on in our cloud", onPick: props.onOurCloud }}>
          The AI app you picked can’t answer here. Pick Claude or Codex in the message box.
        </Notice>
      );
    // Never by itself: our cloud costs money, and the rest comes when the Mac wakes.
    case "asleep":
      return (
        <Notice loud={{ label: "Carry on in our cloud", onPick: props.onOurCloud }}>
          {props.asleep}
        </Notice>
      );
    // The hub knew before this page did: it was turned off somewhere else.
    case "off":
      return (
        <Notice role="alert" icon="power" loud={{ label: "Turn on", onPick: props.onTurnOn }}>
          {props.name} is off.
        </Notice>
      );
    case "expired":
      return <Notice role="alert">Your sign-in ended. Signing you in again.</Notice>;
    default:
      return null;
  }
}

const filesSent = ({ parts }: EveMessage): SentFile[] =>
  parts.flatMap((part) =>
    part.type === "file" ? [{ ...part, filename: part.filename ?? part.mediaType }] : [],
  );

/** What the person said, in a soft box at the right, with its files over it. */
function Mine(props: {
  text: string;
  files: readonly SentFile[];
  failed?: boolean;
  /** It answered a card: a row that says so, in its place. */
  answered?: Row;
}) {
  if (props.answered)
    return (
      <article className="message" data-role="agent">
        <ToolRow row={props.answered} />
      </article>
    );
  return (
    <article className="message" data-role="user">
      <span className="sr-only">You</span>
      {props.files.length > 0 && <MineFiles files={props.files} />}
      {props.text && <MineWords text={props.text} />}
      {props.failed && <span className="error">Not sent</span>}
    </article>
  );
}

/** How a reply names who wrote it, and a stopped one who was picked instead. */
const seats: Record<Seat, { name: string; wrote: string }> = {
  claude: { name: "Claude", wrote: "Claude wrote this" },
  codex: { name: "Codex", wrote: "Codex wrote this" },
  cloud: { name: "our cloud", wrote: "Our cloud wrote this" },
};

/** What the hub says went wrong with the files of the message this answers (agent/lib/files.ts). */
function missedFiles(message: EveMessage, agent: string): string[] {
  return message.parts.flatMap((part) => {
    if (part.type !== "data" || part.kind !== "file-missed") return [];
    const { name, why } = part.value as { name: string; why: string };
    if (why === "not_stored") return [`${name} did not reach the cloud computer. Send it again.`];
    if (why === "not_read")
      return [`${name} is too long for ${agent} to read whole. It is saved on the cloud computer.`];
    return [];
  });
}

/** What the agent did, said and gave, at the left: a row of its steps, then its words and cards as they came. */
function Reply(props: {
  message: EveMessage;
  name: string;
  /** Who wrote it, where that needs saying. */
  by?: Seat;
  row?: Row;
  /** Its turn goes on. Left out where none can. */
  live?: boolean;
  /** How long its turn has worked, while the row is live. */
  time?: ReactNode;
  /** What it could not do with their files. */
  missed: readonly string[];
  onWatch?: () => void;
  onSteps?: (message: string) => void;
  /** What it ended on without success. */
  lost?: Lost;
  onAgain?: () => void;
  /** When its turn began, when a call was over and how long that took. */
  saidAt?: string;
  endedAt?: (callId: string) => string | undefined;
  took?: (callId: string) => number | undefined;
  cards: ReactNode[];
}) {
  const { message, live = false, lost, onSteps } = props;
  if (isReminder(message))
    return <Reminder message={message} name={props.name} at={props.saidAt} />;
  const said = message.parts.flatMap((part, index) => {
    if (part === lost?.words) return [];
    if (part.type === "text")
      return part.text
        ? [
            <div key={part.id ?? index} className="message-body selectable">
              <AgentText text={part.text} live={live && part.state === "streaming"} />
            </div>,
          ]
        : [];
    if (part.type !== "tool") return [];
    if (part === lost?.call)
      return [<Trouble key={part.callId} lost={lost} onAgain={props.onAgain} />];
    const answered = settledTickets(part);
    if (answered) return [<Tickets key={part.callId} {...answered} />];
    if (!keepsCard(part)) return [];
    const times = { at: props.endedAt?.(part.callId), took: props.took?.(part.callId) };
    return [<CardOf key={part.callId} doing={doingOf(part, live, times)} />];
  });
  return (
    <article className="message" data-role="agent">
      <span className="sr-only">{props.name}</span>
      {props.by && (
        <span
          className="by"
          role="img"
          aria-label={seats[props.by].wrote}
          title={seats[props.by].wrote}
        >
          <AppLogo app={props.by} size={14} />
        </span>
      )}
      {props.missed.map((says) => (
        <Notice key={says}>{says}</Notice>
      ))}
      {props.row && (
        <ToolRow
          row={props.row}
          onWatch={props.onWatch}
          onOpen={onSteps && (() => onSteps(message.id))}
          time={props.time}
        />
      )}
      {said}
      {props.cards.length > 0 && <div className="message-cards">{props.cards}</div>}
    </article>
  );
}

/** The tickets of a question that has its answer: the one that was taken still counts. */
function settledTickets(call: EveToolPart) {
  if (call.name !== "ask_question" || call.state !== "completed") return undefined;
  const options = field(call.input, "options") as readonly TicketChoice[] | undefined;
  if (!Array.isArray(options) || !areTickets(options)) return undefined;
  const answer = field(call.output, "answer");
  const picked = options.findIndex(({ label }) => label === answer);
  return {
    label: String(field(call.input, "question") ?? "").split("\n", 1)[0],
    choices: options,
    picked: picked < 0 ? undefined : picked,
  };
}

/** A reminder that came: the person's own words, and when they wanted them. */
function Reminder({ message, name, at }: { message: EveMessage; name: string; at?: string }) {
  const zone = useTimeZone();
  const [words = "", ...more] = textOf(message)
    .replace(/^\u2063Reminder:\s*/, "")
    .split("\n\n");
  const late = /^Late: it was due at (.+)\.$/.exec(more.at(-1) ?? "")?.[1];
  const when = late ?? (at && datesIn(zone).time(Date.parse(at)));
  const rest = late ? more.slice(0, -1) : more;
  return (
    <article className="reminder">
      <span className="sr-only">{name}</span>
      <span className="round-place">
        <Icon name="bell" size={17} pen={1.7} />
      </span>
      <div>
        <p className="selectable">{[words, ...rest].join("\n\n")}</p>
        <p>{when ? `You asked me to remind you at ${when}` : "You asked me to remind you"}</p>
      </div>
    </article>
  );
}
