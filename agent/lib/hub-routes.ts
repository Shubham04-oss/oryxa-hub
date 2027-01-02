import type { RouteHandlerArgs } from "eve/channels";
import { HttpError } from "eve/channels/auth";
import type { SessionAuthContext } from "eve/context";
import type { Session } from "eve/sessions";
import { resumeHook } from "eve/workflow/api";
import { ATLAS, calledOf, DRAWS, type Profile } from "#lib/about.ts";
import { agentIn, agentOf, MAIN } from "#lib/agents.ts";
import {
  callerOf,
  crossSite,
  fromWebApp,
  readCookie,
  type SessionData,
  sessions,
  type WorkosSettings,
} from "#lib/auth.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { answer, body, EVENT_STREAM, refuse } from "#lib/auth-routes.ts";
import {
  BrowserUnavailable,
  backend,
  type Control,
  handOver,
  liveView,
  turnComputer,
} from "#lib/browser.ts";
import { calendarOf } from "#lib/calendar.ts";
import { SandboxPathRefused } from "#lib/cf-sandbox.ts";
import type { ComposioSettings } from "#lib/composio.ts";
import { appIn, completeConnect, disconnectApp, listApps, startConnect } from "#lib/connections.ts";
import { type Query, transaction } from "#lib/db.ts";
import { documentsOf, readDocument } from "#lib/document.ts";
import { AGENT_FIELDS, eventId, type HubEvent, PROFILE_FIELDS, publish } from "#lib/events.ts";
import { pathOf } from "#lib/files.ts";
import { answerItem, type Given, inboxOf, newsOf } from "#lib/inbox.ts";
import {
  checkJobs,
  checkJobsSoon,
  handOverAll,
  jobIn,
  jobsOf,
  moveOn,
  OPEN,
  stopJobs,
} from "#lib/job.ts";
import { watchApps } from "#lib/looks.ts";
import {
  browsesAt,
  deliver,
  deliverPage,
  fileAt,
  fileBody,
  isLive,
  lookupPromptClosed,
  MAC_KEY,
  openLink,
  type PostRest,
  pageBody,
  promptClosedBody,
  SEATS,
  type Seat,
  strangers,
  takesFiles,
  upBody,
} from "#lib/mac-link.ts";
import { pickUp } from "#lib/mac-model.ts";
import { macPromptToken } from "#lib/mac-prompt-schema.ts";
import { LASTS, mainChat, renewMain, renewSide } from "#lib/main-chat.ts";
import { usageOf } from "#lib/my-usage.ts";
import { IS_SAID_BRIEF, NEWEST_LINE, type NewestLine } from "#lib/newest-line.ts";
import { sessionOfPrompt } from "#lib/open-prompt.ts";
import { tellReminder } from "#lib/reminder.ts";
import { readOld, search } from "#lib/said.ts";
import { addTimed, changeTimed, removeTimed, timesFor } from "#lib/schedule-routes.ts";
import { hubScheduleProvider, keepChannel, moveToTimeZone, stillAway } from "#lib/scheduler.ts";
import {
  asDownload,
  asPicture,
  MOST_PICTURE_BYTES,
  readShared,
  type SharedFile,
} from "#lib/shared-file.ts";
import { copySkill, installSkill, listSkills, removeSkill } from "#lib/skills.ts";
import { saveBrief, todayOf } from "#lib/today.ts";
import { toolsFor } from "#lib/tools.ts";
import { unseenOf } from "#lib/unseen.ts";
import { VmPathError, VmUnavailable } from "#lib/vm.ts";
import { goingOn, workingOf } from "#lib/working.ts";

/** What a route handler gets from eve that these use. */
type Context = {
  params: Readonly<Record<string, string>>;
  waitUntil: (task: Promise<unknown>) => void;
};
type SessionContext = Context & Pick<RouteHandlerArgs, "attachSession">;
type ChannelContext = SessionContext & Pick<RouteHandlerArgs, "from" | "resolveSession">;
type ToolContext = Context & Pick<RouteHandlerArgs, "invokeTool">;
export type HubHandler = (request: Request, context: Context) => Promise<Response>;

/** For each person, their main one included. */
export const MOST_AGENTS = 20;
const agentNotFound = () => refuse(404, "agent_not_found", "You have no such agent.");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTROL = /[\u0000-\u001f\u007f]/;
// Longer text may hold line breaks and tabs; never NUL, which Postgres refuses, or other controls.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// An IANA name such as Asia/Kolkata or UTC; never an offset, which Postgres reads backwards.
const ZONE = /^[A-Za-z][\w+-]*(\/[\w+-]+)*$/;
// When a row last changed, to the microsecond: with the row's id, it names one change's event.
const CHANGED_AT = "(extract(epoch from updated_at) * 1000000)::bigint::text as changed_at";

export type AgentRow = {
  id: string;
  kind: "main" | "specialist";
  name: string;
  job: string;
  instructions: string;
  permission: "ask" | "do_anything";
  run_mode: "cloud" | "hybrid" | "local";
  paused: boolean;
  /** Which of the app's six characters they picked for it; null where nobody has. */
  look: number | null;
  /** As text: eve keeps these rows for a turn (agent/instructions/capabilities.ts), and it takes no Date. */
  made: string;
};
const AGENT_COLUMNS = `id, kind, name, job, instructions, permission, run_mode,
  paused_at is not null as paused, look,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as made`;

type ProfileRow = {
  name: string;
  title: string;
  time_zone: string;
  work_start: string;
  work_end: string;
  quiet_start: string;
  quiet_end: string;
  away_until: string;
  waiting_mail: boolean;
  tips_mail: boolean;
};
// Unset is '', as the web app's form holds it. Display name lives on person so the team directory
// and Settings read one fact; profile.name stays synced for older readers.
const PROFILE_COLUMNS = `p.display_name as name, p.title, coalesce(p.time_zone, '') as time_zone,
  coalesce(to_char(pr.work_start, 'HH24:MI'), '') as work_start,
  coalesce(to_char(pr.work_end, 'HH24:MI'), '') as work_end,
  coalesce(to_char(pr.quiet_start, 'HH24:MI'), '') as quiet_start,
  coalesce(to_char(pr.quiet_end, 'HH24:MI'), '') as quiet_end,
  coalesce(to_char(p.away_until, 'YYYY-MM-DD'), '') as away_until, pr.waiting_mail, pr.tips_mail`;
/** A day that has come says nothing any more: nobody has to take it away. */
const asOfNow = (row: ProfileRow): ProfileRow => ({
  ...row,
  away_until: stillAway(row.away_until, row.time_zone),
});

type ConversationRow = {
  id: string;
  title: string;
  last_active_at: Date;
  session_id: string | null;
  agent: string;
  main: boolean;
  past_sessions: string[];
  /** In the list alone. */
  line?: NewestLine | null;
};
const CONVERSATION_COLUMNS = `id, title, last_active_at, session_id, main, past_sessions,
  coalesce(agent_id, ${MAIN}) as agent`;
// eve's session ids (`ses_…`): word characters and dashes only, as the table's check holds them.
const EVE_ID = /^[\w-]{1,128}$/;
/** How many the list has at a time. */
const LISTED = 100;
// Where a page of the list ended: when that row was last active, to the microsecond, and its id.
const LISTED_AT = `to_char(last_active_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const PAGE_END = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)_([0-9a-f-]{36})$/;
function pageEndIn(request: Request): [at: string, id: string] | undefined {
  const before = new URL(request.url).searchParams.get("before");
  if (before === null) return undefined;
  const [, at = "", id = ""] = PAGE_END.exec(before) ?? [];
  if (Number.isNaN(Date.parse(at)) || !UUID.test(id))
    throw refuse(400, "invalid_page", "That is not a page of the list.");
  return [at, id];
}
const conversationNotFound = () =>
  refuse(404, "conversation_not_found", "You have no such conversation.");

const browserNotFound = () =>
  refuse(404, "browser_not_found", "That browser has closed, or is not yours.");
/** A hub without a browser has none to show; an unreachable VM is temporarily unavailable. */
const noBrowser = (error: unknown): undefined => {
  if (error instanceof BrowserUnavailable) return undefined;
  if (error instanceof VmUnavailable) {
    throw refuse(503, "browser_unavailable", "The browser is temporarily unavailable.");
  }
  throw error;
};

// ponytail: no laptop can be paired until the second build adds devices, so only cloud is offered.
const laptopPaired = false;

/** An agent row as the web app reads it (web/src/data/agents.ts). */
const agentOut = (row: AgentRow) => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  job: row.job,
  instructions: row.instructions,
  permission: row.permission,
  runMode: row.run_mode,
  // Never "working": the web app reads this too seldom to hear the end of it, so the frame says that.
  state: row.paused ? "paused" : "idle",
  look: row.look,
  made: row.made,
});

const agentId = (param: string | undefined): string => {
  // Anything but one of our ids is no agent, rather than a database error.
  if (!param || !UUID.test(param)) throw agentNotFound();
  return param;
};

/** A conversation as the web app's list reads it (web/src/data/chats.ts). */
const conversationOut = (row: ConversationRow) => ({
  id: row.id,
  title: row.title,
  lastActive: row.last_active_at.toISOString(),
  agent: row.agent,
  ...(row.main && { main: true }),
  ...(row.line && { line: row.line }),
});

/** And as the page that opens it does. */
async function chatOut(person: Person, id: string) {
  const [row] = await transaction(person, (query) =>
    query<ConversationRow & { lasts: boolean }>(
      `select ${CONVERSATION_COLUMNS}, ${LASTS} as lasts from conversation c where id = $1`,
      [id],
    ),
  );
  if (!row) throw conversationNotFound();
  return {
    ...{ ...conversationOut(row), session: row.session_id },
    // By another name where it works for a shared chat: a page from before that takes any chat with `earlier`
    // for the main one.
    ...(row.main ? { earlier: row.past_sessions } : row.lasts && { past: row.past_sessions }),
  };
}

/** The chat that asked is only there for a job, which the web app's own lists go by. */
const ofJob = <Row extends { askedIn: string | null }>({ askedIn, ...row }: Row) => ({
  ...row,
  ...(askedIn && { askedIn }),
});
/** What the person's own screen says of work that goes on. No notification reads it (web/src/notify.ts). */
const workOut = ({
  title,
  progress,
  computer,
  session: _,
  quiet: __,
  ...row
}: Awaited<ReturnType<typeof workingOf>>[number]) => ({
  ...ofJob(row),
  ...(title && { title }),
  ...(progress && { progress }),
  ...(computer && { computer }),
});

const conversationId = (param: string | undefined): string => {
  // The web app's ids are lowercase uuids; anything else is no conversation.
  if (!param || !UUID.test(param)) throw conversationNotFound();
  return param;
};

const strictKeys = (input: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(input).length > 0 && Object.keys(input).every((key) => allowed.includes(key));

type AgentChange = Partial<Omit<AgentRow, "id" | "kind">>;
/** What a person asked to change on one agent, checked, as the columns it sets. */
export function agentChange(input: Record<string, unknown>): AgentChange {
  const bad = (message = "The hub does not take that change.") =>
    refuse(400, "invalid_change", message);
  // A key the hub does not know is refused, so a typo is never a silent no-op.
  const known = ["name", "job", "instructions", "permission", "runMode", "state", "look"];
  if (!strictKeys(input, known)) throw bad();
  const change: AgentChange = {};
  if ("name" in input) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 100 || CONTROL.test(name))
      throw bad("A name is 1 to 100 characters.");
    change.name = name;
  }
  for (const [key, max] of [
    ["job", 500],
    ["instructions", 20_000],
  ] as const) {
    if (!(key in input)) continue;
    const text = input[key];
    if (typeof text !== "string" || text.length > max || CONTROL_IN_TEXT.test(text)) {
      throw bad(`The ${key} is at most ${max} characters.`);
    }
    change[key] = text;
  }
  if ("permission" in input) {
    const { permission } = input;
    if (permission !== "ask" && permission !== "do_anything") throw bad();
    change.permission = permission;
  }
  if ("runMode" in input) {
    if (input.runMode === "hybrid" || input.runMode === "local") {
      throw refuse(409, "laptop_not_paired", "Hybrid and local need a paired laptop.");
    }
    if (input.runMode !== "cloud") throw bad();
    change.run_mode = "cloud";
  }
  if ("state" in input) {
    // "working" is not something a person sets: a turn sets it.
    if (input.state !== "paused" && input.state !== "idle") throw bad();
    change.paused = input.state === "paused";
  }
  if ("look" in input) {
    const { look } = input;
    if (typeof look !== "number" || !Number.isInteger(look) || look < 0 || look > 5) throw bad();
    change.look = look;
  }
  return change;
}

const isTimeZone = (zone: string) => {
  if (zone.length > 64 || !ZONE.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const profileOut = (row: ProfileRow | undefined) => ({
  name: row?.name ?? "",
  title: row?.title ?? "",
  timeZone: row?.time_zone ?? "",
  workStart: row?.work_start ?? "",
  workEnd: row?.work_end ?? "",
  // Only the web app reads these yet, so the agent's `Profile` leaves them out.
  quietStart: row?.quiet_start ?? "",
  quietEnd: row?.quiet_end ?? "",
  awayUntil: row?.away_until ?? "",
  // Only where the hub sends such an email: the page has no switch for it otherwise.
  ...(process.env.HUB_WAITS_QUEUE_URL && { waitingMail: row?.waiting_mail ?? true }),
});

/**
 * Refuses a new message to the verified caller's agent while they have it off. A caller who is
 * nobody of ours, such as the local stand-in under `eve dev`, has no agent to turn off.
 */
export async function refuseWhenOff(caller: SessionAuthContext | null): Promise<void> {
  const person = personOf(caller);
  if (person && (await agentOf(person, agentIn(caller)))?.paused) {
    throw refuse(409, "agent_paused", "Your agent is off.");
  }
}

/** Which of the person's chats a message is in: a first one has no session of eve's to go by. */
const CHAT_HEADER = "x-oryxa-chat";
const SESSION_PATH = /\/session\/([\w-]{1,128})(?:\/|$)/;

/** How a request on eve's own session routes says which chat it is for (`withAgent`). */
export function chatOf(request: Request): { session: string | null; chat: string | null } {
  const chat = request.headers.get(CHAT_HEADER) ?? "";
  const [, session = null] = SESSION_PATH.exec(new URL(request.url).pathname) ?? [];
  return { session, chat: UUID.test(chat) ? chat : null };
}

/** Refuses a message that names a chat the person does not have: no other agent takes it instead. */
export function refuseUnknownChat(request: Request, caller: SessionAuthContext | null): void {
  if (request.headers.has(CHAT_HEADER) && personOf(caller) && !agentIn(caller)) {
    throw conversationNotFound();
  }
}

/** The eve session of a conversation of theirs, once it has begun. */
export async function sessionOf(person: Person, id: string): Promise<string | null> {
  const [row] = await transaction(person, (query) =>
    query<Pick<ConversationRow, "session_id">>(
      "select session_id from conversation where id = $1",
      [id],
    ),
  );
  return row?.session_id ?? null;
}

/** Lists a chat of theirs, or marks it active, and gives the event to publish if it is a new one. */
export async function touchChat(
  person: Person,
  id: string,
  title: string,
  agent?: string,
  kind: "chat" | "job" = "chat",
): Promise<HubEvent | undefined> {
  const started = await transaction(person, async (query) => {
    const touched = await query(
      "update conversation set last_active_at = now() where id = $1 returning id",
      [id],
    );
    if (touched.length > 0) return false;
    // Held until this is saved, so an agent removed just then leaves no conversation behind.
    const [found] = agent
      ? await query<Pick<AgentRow, "kind">>(
          "select kind from agent where id = $1 and removed_at is null for share",
          [agent],
        )
      : [{ kind: "main" }];
    if (!found) throw agentNotFound();
    // Two first messages at once start it once; the one that lost changes nothing.
    const inserted = await query(
      `insert into conversation (org_id, person_id, id, title, agent_id, kind)
       values ($1, $2, $3, $4, $5, $6) on conflict (person_id, id) do nothing returning id`,
      [person.orgId, person.personId, id, title, found.kind === "main" ? null : agent, kind],
    );
    return inserted.length > 0;
  });
  if (!started) return undefined;
  return {
    // The person is part of the fact: the web app picks the id, and two people may pick one.
    id: eventId("conversation.started", person.personId, id),
    version: 1,
    time: now(),
    org: person.orgId,
    person: person.personId,
    type: "conversation.started",
    data: { conversation: id },
  };
}

const BEGAN_TIMEOUT_MS = 5_000;
/**
 * Whether this person began an eve session, by the sender of its first delivery. The hub's own handle on a
 * session asks for nobody's leave, so an id that a page gives is checked here. One that eve can't read is no one's.
 */
async function didBegin(
  person: Person,
  session: Pick<Session, "stream">,
  signal: AbortSignal,
): Promise<boolean> {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(BEGAN_TIMEOUT_MS)]);
  try {
    for await (const { type, data } of session.stream({ signal: stop })) {
      if (type === "delivery.admitted") return data.principal?.id === person.personId;
    }
  } catch {}
  return false;
}

/** Keeps the first eve session of a conversation of theirs, which they began, and publishes that it did. */
export async function saveSession(
  person: Person,
  id: string,
  session: string,
  waitUntil: Context["waitUntil"],
): Promise<void> {
  const saved = await transaction(person, async (query) => {
    const [row] = await query<Pick<ConversationRow, "session_id"> & { kind: string }>(
      "select session_id, kind from conversation where id = $1 for update",
      [id],
    );
    if (!row) throw conversationNotFound();
    if (row.session_id === session) return false;
    // The hub begins a job's by itself: from a page it would be on whatever plan that window has.
    if (row.kind === "job") throw refuse(409, "session_recorded", "A job begins by itself.");
    // Another session is another conversation: only the hub goes on with one in a new session (main-chat.ts).
    if (row.session_id) {
      throw refuse(409, "session_recorded", "This conversation already has its session.");
    }
    // This one could be shared, with all that is said in that session: in the main chat, which never is, or by
    // the people of a shared one, for which the other conversation works or did until they left.
    const taken = await query(
      "select 1 from conversation where $1 = any(past_sessions || session_id)",
      [session],
    );
    if (taken.length)
      throw refuse(409, "session_recorded", "Another conversation has that session.");
    await query("update conversation set session_id = $2 where id = $1", [id, session]);
    return true;
  });
  if (!saved) return;
  waitUntil(
    publish({
      id: eventId("conversation.changed", person.personId, id, session),
      version: 1,
      time: now(),
      org: person.orgId,
      person: person.personId,
      session,
      type: "conversation.changed",
      data: { conversation: id, fields: ["session_id"] },
    }),
  );
}

const SEAT_HEADER = "x-oryxa-seat";
/** Set by the Mac app's own process, never by a page (desktop/src/rules.ts). */
const MAC_HEADER = "x-oryxa-mac";
/**
 * What this version of the app can do besides answer: `browse`. An older one does not say. On the
 * hub's answer, what it takes besides words: `ask`.
 */
const CAN_HEADER = "x-oryxa-can";
/** `steps`: its Browser takes several at once, goes back and scrolls. Apart, as an older hub reads the other whole. */
const BROWSE_HEADER = "x-oryxa-browse";
/** On its line: `notice` when it tells the person of a reminder while its window is closed. */
const REMINDER_HEADER = "x-oryxa-reminder";
/** On its line: `sent` when it fetches the files that came with a message. */
const FILES_HEADER = "x-oryxa-files";
/** On its line: `hub` when it can answer a turn with the hub's tools alone, and keep its end to itself. */
const ONLY_HEADER = "x-oryxa-only";
/** On the hub's answer to its line: `prompts`, as the hub takes what its app asks live (`mac_prompt`). */
const SDK_HEADER = "x-oryxa-sdk";
/** Where that Claude or Codex runs commands and keeps files: `mac`, or else our cloud computer. */
const WORK_HEADER = "x-oryxa-work";
/** What that Claude or Codex answers this message with, in its own words. Its default without them. */
const MODEL_HEADER = "x-oryxa-model";
const EFFORT_HEADER = "x-oryxa-effort";
/** Which blocks the page that sent this draws: `DRAWS` (about.ts). An older page does not say, and draws none. */
const DRAWS_HEADER = "x-oryxa-draws";
/** A name and no more: the Mac app looks it up among the models that its own app has. */
const MODEL = /^[\w.:/@+[\]-]{1,100}$/;
const EFFORT = /^[a-z]{1,20}$/;
/** Whose line it is, by their id: the app ends one person's work before it takes the next one's. */
const PERSON_HEADER = "x-oryxa-person";
export const noMac = () => refuse(409, "mac_not_connected", "Your Mac app is not connected.");
const NOT_OFFERED = "That AI app can't answer here. Pick Claude or Codex, and send it again.";
const notOffered = () => refuse(409, "app_not_offered", NOT_OFFERED);

/** Whether this comes from the person's Mac app that is on the line, and not from any other browser. */
export const isFromMac = (request: Request, person: Person) =>
  isLive(person, request.headers.get(MAC_HEADER));

/**
 * The verified caller, with the seat their message asks for: the person's own Claude or Codex, on
 * the Mac it came from. Only while that Mac is connected; `refuseWithoutMac` refuses the rest. With a
 * seat it is also marked with the model and effort they picked, and with whether it is to work on the cloud
 * computer: an app without a Browser is too old to be told so, and works on the Mac. And with what that
 * Mac's app has: a Browser, where a page they ask for then opens, and a way to fetch the files of a message.
 */
export function seated<Caller extends SessionAuthContext>(request: Request, caller: Caller) {
  const asked = request.headers.get(SEAT_HEADER);
  const seat = SEATS.find((seat) => seat === asked);
  const person = personOf(caller);
  if (!person || !isFromMac(request, person)) return caller;
  const browses = browsesAt(person);
  if (!seat && !browses) return caller;
  const cloud = seat && browses && request.headers.get(WORK_HEADER) !== "mac";
  const model = request.headers.get(MODEL_HEADER) ?? "";
  const effort = request.headers.get(EFFORT_HEADER) ?? "";
  const here = {
    ...(seat && { mac_seat: seat }),
    ...(seat && MODEL.test(model) && { mac_model: model }),
    ...(seat && EFFORT.test(effort) && { mac_effort: effort }),
    ...(cloud && { mac_work: "cloud" }),
    ...(browses && { mac_browser: browses }),
    ...(takesFiles(person) && { mac_files: "yes" }),
  };
  return { ...caller, attributes: { ...caller.attributes, ...here } };
}

/** The same caller, marked with the blocks that the page draws which this comes from. */
export function drawing<Caller extends SessionAuthContext>(
  request: Request,
  caller: Caller,
): Caller {
  const said = request.headers.get(DRAWS_HEADER)?.split(/[\s,]+/) ?? [];
  const draws = DRAWS.filter((block) => said.includes(block));
  return draws.length ? { ...caller, attributes: { ...caller.attributes, draws } } : caller;
}

/** The app that this asks for, if any. One that is not offered is refused: no other ever steps in. */
function askedSeat(request: Request): Seat | undefined {
  const asked = request.headers.get(SEAT_HEADER);
  const seat = SEATS.find((seat) => seat === asked);
  if (asked !== null && !seat) throw notOffered();
  return seat;
}

/**
 * Refuses a message for a Mac that is not there, or for an app that is not offered: neither the cloud,
 * which costs money, nor another app ever steps in.
 */
export function refuseWithoutMac(request: Request, caller: SessionAuthContext | null): void {
  const { mac_seat, in_job } = caller?.attributes ?? {};
  if ((askedSeat(request) || in_job) && !mac_seat) throw noMac();
}

/**
 * Posts the rest of a reply that paused while their Mac slept, as this person and from the seat it
 * began at. eve calls no model for it; agent/hooks/mac-rest.ts stops one that comes too late.
 */
const postRest =
  (person: Person, { attachSession }: SessionContext): PostRest =>
  ({ session, turn, app, text, broke }) => {
    const caller = callerOf(person);
    const rest = { mac_seat: app, mac_rest_for: turn, ...(broke && { mac_rest_broke: "yes" }) };
    const auth = { ...caller, attributes: { ...caller.attributes, ...rest } };
    // ponytail: tried once, so a database that is down just then loses it, and the person asks again.
    attachSession(session)
      .reply(text, { auth, idempotencyKey: `mac-rest:${turn}` })
      .catch((error) => {
        const name = error instanceof Error ? error.name : typeof error;
        console.error("rest of a reply not posted", { session, error: name });
      });
  };

/** What of a profile stands on `person`, where their teammates read it. */
const ON_PERSON = ["name", "title", "time_zone", "away_until"] as const;

/** The verified person's own profile. */
export async function profileOf(person: Person): Promise<Profile> {
  const [row] = await transaction(person, (query) =>
    query<ProfileRow>(
      `select ${PROFILE_COLUMNS} from profile pr join person p on p.id = pr.person_id`,
    ),
  );
  return profileOut(row && asOfNow(row));
}

/**
 * Saves the person's profile as `next` makes it from the current one: the Settings page sends a
 * whole profile, their agent changes part of one. Checked whole either way. Returns the event to
 * publish once committed, or null when nothing changed.
 */
export async function saveProfile(
  person: Person,
  next: (current: Profile) => Record<string, unknown>,
): Promise<Extract<HubEvent, { type: "profile.changed" }> | null> {
  const saved = await transaction(person, async (query) => {
    const [row] = await query<ProfileRow>(
      `select ${PROFILE_COLUMNS} from profile pr join person p on p.id = pr.person_id
       for update of pr, p`,
    );
    if (!row) throw new Error("the person has no profile row");
    const current = asOfNow(row);
    const profile = asOfNow({ ...current, ...profileIn(next(profileOut(current))) });
    const fields = PROFILE_FIELDS.filter((field) => profile[field] !== current[field]);
    if (fields.length === 0) return { fields, changedAt: "" };
    const [changed] = await query<{ changed_at: string }>(
      `update profile set name = $2, work_start = nullif($3, '')::time,
         work_end = nullif($4, '')::time, quiet_start = nullif($5, '')::time,
         quiet_end = nullif($6, '')::time, waiting_mail = $7, updated_at = now()
       where person_id = $1
       returning ${CHANGED_AT}`,
      [
        person.personId,
        profile.name,
        profile.work_start,
        profile.work_end,
        profile.quiet_start,
        profile.quiet_end,
        profile.waiting_mail,
      ],
    );
    // person's policy shows the whole organization, so the id picks this person's row.
    if (ON_PERSON.some((field) => fields.includes(field))) {
      await query(
        `update person
            set display_name = $2, title = $3, time_zone = nullif($4, ''),
                away_until = nullif($5, '')::date, updated_at = now()
          where id = $1`,
        [person.personId, profile.name, profile.title, profile.time_zone, profile.away_until],
      );
    }
    return { fields, changedAt: changed?.changed_at ?? "" };
  });
  if (saved.fields.length === 0) return null;
  return {
    id: eventId("profile.changed", person.personId, saved.changedAt),
    version: 1,
    time: now(),
    org: person.orgId,
    person: person.personId,
    type: "profile.changed",
    data: { fields: saved.fields },
  };
}

/** A day that there is, as 2026-12-31. */
const isDay = (text: string) =>
  /^\d{4}-\d\d-\d\d$/.test(text) &&
  !Number.isNaN(Date.parse(text)) &&
  new Date(text).toISOString().startsWith(text);

/** The whole profile, as the Settings page saves it, checked; what an older one omits is left out. */
export function profileIn(input: Record<string, unknown>): Partial<ProfileRow> {
  const bad = (message: string) => refuse(400, "invalid_profile", message);
  if (
    !strictKeys(input, [
      "name",
      "title",
      "timeZone",
      "workStart",
      "workEnd",
      "quietStart",
      "quietEnd",
      "awayUntil",
      "waitingMail",
    ])
  ) {
    throw bad("A profile is a name, a title, a time zone, working hours and quiet hours.");
  }
  const text = (key: string) => {
    const value = input[key];
    if (typeof value !== "string") {
      throw bad("A profile is a name, a title, a time zone, working hours and quiet hours.");
    }
    return value.trim();
  };
  const profile: Partial<ProfileRow> = {
    name: text("name"),
    time_zone: text("timeZone"),
    work_start: text("workStart"),
    work_end: text("workEnd"),
  };
  if ((profile.name?.length ?? 0) > 100 || CONTROL.test(profile.name ?? "")) {
    throw bad("What to call you is at most 100 characters.");
  }
  // An older page or Mac app omits title: the person's existing title stays as it is.
  if ("title" in input) {
    const title = text("title");
    if (title.length > 100 || CONTROL.test(title)) {
      throw bad("A title is at most 100 characters.");
    }
    profile.title = title;
  }
  if ("awayUntil" in input) {
    const day = text("awayUntil");
    if (day && !isDay(day)) throw bad("The day you are away until is a date, such as 2027-01-04.");
    profile.away_until = day;
  }
  if ("waitingMail" in input) {
    if (typeof input.waitingMail !== "boolean")
      throw bad("An email when something waits is on or off.");
    profile.waiting_mail = input.waitingMail;
  }
  if (profile.time_zone && !isTimeZone(profile.time_zone)) {
    throw bad("That is not a time zone, such as Asia/Kolkata.");
  }
  for (const time of [profile.work_start, profile.work_end]) {
    if (time && !TIME.test(time)) throw bad("Working hours are times, such as 09:00.");
  }
  // An older page or Mac app sends no quiet hours: the ones the person has stay.
  if (!("quietStart" in input || "quietEnd" in input)) return profile;
  const quiet = { quiet_start: text("quietStart"), quiet_end: text("quietEnd") };
  for (const time of [quiet.quiet_start, quiet.quiet_end]) {
    if (time && !TIME.test(time)) throw bad("Quiet hours are times, such as 22:00.");
  }
  if (!quiet.quiet_start !== !quiet.quiet_end) throw bad("Quiet hours need a start and an end.");
  return { ...profile, ...quiet };
}

/** A new conversation: its first line as its title, as the web app cuts it, and whom it is with. */
function conversationIn(input: Record<string, unknown>): { title: string; agent?: string } {
  const title =
    strictKeys(input, ["title", "agent"]) && typeof input.title === "string"
      ? input.title.trim()
      : "";
  if (!title || title.length > 80 || CONTROL.test(title)) {
    throw refuse(400, "invalid_conversation", "A title is 1 to 80 characters on one line.");
  }
  if (input.agent === undefined) return { title };
  if (typeof input.agent !== "string") {
    throw refuse(400, "invalid_conversation", "That is not one of your agents.");
  }
  return { title, agent: agentId(input.agent) };
}

/** The eve session that a conversation's first message started, or one that eve refused (`over`). */
function sessionIn(input: Record<string, unknown>, key: "session" | "over" = "session"): string {
  const session = input[key];
  if (!strictKeys(input, [key]) || typeof session !== "string" || !EVE_ID.test(session)) {
    throw refuse(400, "invalid_conversation", "That is not an eve session.");
  }
  return session;
}

/** Up to when they looked at a conversation: when the last turn their page knew of ended. */
function seenIn(input: Record<string, unknown>): Date {
  const { at } = input;
  const time = strictKeys(input, ["at"]) && typeof at === "string" ? Date.parse(at) : Number.NaN;
  // One still to come would hide all that ends until then; a minute, as two clocks can differ.
  if (!(time > 0 && time < Date.now() + 60_000)) {
    throw refuse(400, "invalid_conversation", "That is not when a turn ended.");
  }
  return new Date(time);
}

/** Who gets the browser's page: the person, or their agent. */
function controlIn(input: Record<string, unknown>): Control {
  const { control } = input;
  if (!strictKeys(input, ["control"]) || (control !== "agent" && control !== "person")) {
    throw refuse(400, "invalid_control", "The page goes to the person or to the agent.");
  }
  return control;
}

/** Whether the person's cloud computer is to be on. */
function onIn(input: Record<string, unknown>): boolean {
  const { on } = input;
  if (!strictKeys(input, ["on"]) || typeof on !== "boolean") {
    throw refuse(400, "invalid_computer", "A computer is woken or stopped.");
  }
  return on;
}

/** A file on a card in a chat: where it was on the person's computer, and what it held then. */
function fileIn(input: Record<string, unknown>): Pick<SharedFile, "path" | "sha256"> {
  const { path, sha256 } = input;
  if (
    !strictKeys(input, ["path", "sha256"]) ||
    typeof path !== "string" ||
    path.length > 1024 ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256)
  ) {
    throw refuse(400, "invalid_file", "That is not a file your agent gave you.");
  }
  return { path, sha256 };
}

/** A picture on a choice: where the agent's ticket for it says that it is (ticket.ts). */
function pictureIn(input: Record<string, unknown>): string {
  const { path } = input;
  if (!strictKeys(input, ["path"]) || typeof path !== "string" || path.length > 1024) {
    throw refuse(400, "invalid_file", "That is not a picture your agent gave you.");
  }
  return path;
}

const changedFile = () =>
  refuse(409, "file_changed", "This file has changed since your agent gave it to you.");
/** One file of theirs, as it is on their own computer now. */
async function fileNow(person: Person, path: string, most?: number) {
  try {
    const vm = backend();
    // Reading would wake it, which takes a while: the person is told, and wakes it themselves.
    if ((await vm.browserStatus(person)).running === false) {
      throw refuse(409, "computer_asleep", "Your cloud computer is asleep.");
    }
    return await readShared(vm, person, path, { most });
  } catch (error) {
    return noFile(error);
  }
}
/** Why a file is not handed over, in an answer of ours; anything else is thrown on. */
function noFile(error: unknown): never {
  if (error instanceof BrowserUnavailable) {
    throw refuse(404, "computer_not_found", "This hub has no cloud computers.");
  }
  if (error instanceof VmUnavailable) {
    throw refuse(503, "computer_unreachable", "Your cloud computer cannot be reached.");
  }
  const code = error instanceof VmPathError ? error.code : undefined;
  if (error instanceof SandboxPathRefused || code === "path_outside_sandbox") {
    throw refuse(403, "file_refused", "Only files in /workspace can be downloaded.");
  }
  if (code === "not_found") {
    throw refuse(404, "file_gone", "This file is no longer on your cloud computer.");
  }
  if (code === "file_too_large") {
    throw refuse(413, "file_too_large", "This file is too large now to be handed over.");
  }
  // A folder or a link is there now, in its place.
  throw code ? changedFile() : error;
}

/** The answer to one item: one of its choices, or the person's own words. */
function answerIn(input: Record<string, unknown>): Given {
  const { optionId } = input;
  if (strictKeys(input, ["optionId"]) && typeof optionId === "string") return { optionId };
  const text = strictKeys(input, ["text"]) && typeof input.text === "string" ? input.text : "";
  // Longer than their own words may be (`answerItem`): a form of their own app's is sent as JSON.
  if (!text.trim() || text.length > 16_000 || CONTROL_IN_TEXT.test(text)) {
    throw refuse(400, "invalid_answer", "An answer is one of the choices, or your own words.");
  }
  return { text: text.trim() };
}

/** Which jobs to stop: one, or all of a chat's. */
function stopIn(input: Record<string, unknown>): { id?: string; chat?: string } {
  const [[key, value] = []] = Object.entries(input);
  if (
    (!strictKeys(input, ["id"]) && !strictKeys(input, ["chat"])) ||
    typeof value !== "string" ||
    !UUID.test(value)
  )
    throw refuse(400, "invalid_stop", "Say which job, or which chat's.");
  return { [key as string]: value };
}

/** When the brief comes, or null to stop it, and the time zone of the computer it is set on. */
function briefIn(input: Record<string, unknown>): { time: string | null; timeZone?: string } {
  const { time, timeZone } = input;
  if (strictKeys(input, ["time"]) && time === null) return { time };
  if (!strictKeys(input, ["time", "timeZone"]) || typeof time !== "string" || !TIME.test(time)) {
    throw refuse(400, "invalid_brief", "A brief comes at a time, such as 09:00.");
  }
  if (timeZone === undefined) return { time };
  if (typeof timeZone !== "string" || !isTimeZone(timeZone)) {
    throw refuse(400, "invalid_brief", "That is not a time zone, such as Asia/Kolkata.");
  }
  return { time, timeZone };
}

/** What Composio's verifier put in the address the person came back to. */
function sessionUriIn(input: Record<string, unknown>): string {
  const { sessionUri } = input;
  if (
    !strictKeys(input, ["sessionUri"]) ||
    typeof sessionUri !== "string" ||
    !sessionUri ||
    sessionUri.length > 2000 ||
    CONTROL.test(sessionUri)
  ) {
    throw refuse(400, "invalid_connection", "That is not a connection to finish.");
  }
  return sessionUri;
}

const taken = () => refuse(409, "name_taken", "Another of your agents has that name.");
/** A pg error from the unique index that keeps one live agent per name, per person. */
const nameTaken = (error: unknown): never => {
  if ((error as { constraint?: string } | null)?.constraint === "agent_name") throw taken();
  throw error;
};

const now = () => new Date().toISOString();

const agentEvent = ({ orgId, personId }: Person, agent: string) => ({
  ...{ version: 1 as const, time: now(), org: orgId, person: personId, agent },
});

/** The person's agents, the main one first. */
export const agentsOf = (person: Person) =>
  transaction(person, (query) =>
    query<AgentRow>(
      `select ${AGENT_COLUMNS} from agent where removed_at is null
       order by kind = 'main' desc, created_at, id`,
    ),
  );

export const plainName = (name = "") => name.trim().toLowerCase();
/** What one is called, for a model and on a card. */
export const shownName = ({ kind, name }: Pick<AgentRow, "kind" | "name">) =>
  calledOf(kind === "main", name);
/** The database holds one of each name; this, that none has the one the main one goes by with none. */
async function notTwice(query: Query, one: Pick<AgentRow, "kind" | "name"> & { id?: string }) {
  const name = plainName(shownName(one));
  if (name !== plainName(ATLAS)) return;
  const others = await query<AgentRow>(
    `select ${AGENT_COLUMNS} from agent where removed_at is null and id is distinct from $1`,
    [one.id ?? null],
  );
  if (others.some((other) => plainName(shownName(other)) === name)) throw taken();
}
/**
 * The one that a model means, by its id and by the name on the card. A card can wait for days, and
 * another may have that name by then: the yes was not to that one.
 */
export const meantAgent = (agents: AgentRow[], { id, agent }: { id?: string; agent?: string }) =>
  agents.find((one) => one.id === id && plainName(shownName(one)) === plainName(agent));
export const noSuchAgent = (agents: AgentRow[]) =>
  `They have no such agent. List them again: they have ${agents.map((one) => JSON.stringify(shownName(one))).join(", ")}.`;

/** Makes one more agent, which asks before it changes anything, and gives its event to publish. */
export async function makeAgent(
  person: Person,
  { name, job = "", instructions = "" }: Pick<AgentChange, "name" | "job" | "instructions">,
): Promise<{ row: AgentRow; event: HubEvent }> {
  const row = await transaction(person, async (query) => {
    // One at a time for each person, so the count holds.
    await query(`select id from agent where id = ${MAIN} for update`);
    const [live] = await query<{ count: number }>(
      "select count(*)::int as count from agent where removed_at is null",
    );
    if ((live?.count ?? 0) >= MOST_AGENTS) {
      throw refuse(409, "too_many_agents", `You can have ${MOST_AGENTS} agents.`);
    }
    await notTwice(query, { kind: "specialist", name: name ?? "" });
    const [made] = await query<AgentRow>(
      `insert into agent (org_id, person_id, kind, name, job, instructions)
       values ($1, $2, 'specialist', $3, $4, $5) returning ${AGENT_COLUMNS}`,
      [person.orgId, person.personId, name, job, instructions],
    );
    return made as AgentRow;
  }).catch(nameTaken);
  const data = { kind: row.kind };
  const id = eventId("agent.created", row.id);
  return { row, event: { id, ...agentEvent(person, row.id), type: "agent.created", data } };
}

/** Changes one of the person's agents, and gives the event to publish unless it was so already. */
export async function changeAgent(
  person: Person,
  id: string,
  change: AgentChange,
): Promise<{ row: AgentRow; event?: HubEvent }> {
  const saved = await transaction(person, async (query) => {
    const [current] = await query<AgentRow>(
      `select ${AGENT_COLUMNS} from agent where id = $1 and removed_at is null for update`,
      [id],
    );
    if (!current) throw agentNotFound();
    const next = { ...current, ...change };
    const fields = AGENT_FIELDS.filter((field) => {
      const key = field === "paused_at" ? "paused" : field;
      return next[key] !== current[key];
    });
    // Nothing changed: nothing written, nothing published.
    if (fields.length === 0) return { row: current, fields, changedAt: "" };
    if (fields.includes("name")) await notTwice(query, next);
    const [row] = await query<AgentRow & { changed_at: string }>(
      `update agent set name = $2, job = $3, instructions = $4, permission = $5, run_mode = $6,
         paused_at = case when $7::boolean then coalesce(paused_at, now()) end, look = $8,
         updated_at = now()
       where id = $1
       returning ${AGENT_COLUMNS}, ${CHANGED_AT}`,
      [
        ...[id, next.name, next.job, next.instructions, next.permission, next.run_mode],
        ...[next.paused, next.look],
      ],
    );
    return { row: row as AgentRow, fields, changedAt: row?.changed_at ?? "" };
  }).catch(nameTaken);
  const { row, fields, changedAt } = saved;
  if (fields.length === 0) return { row };
  const data = { kind: row.kind, fields };
  const event = eventId("agent.changed", id, changedAt);
  return { row, event: { id: event, ...agentEvent(person, id), type: "agent.changed", data } };
}

/** Removes one of the person's agents but never the main one, and gives its event to publish. */
export async function removeAgent(person: Person, id: string): Promise<HubEvent> {
  const kind = await transaction(person, async (query) => {
    const [row] = await query<Pick<AgentRow, "kind">>(
      "select kind from agent where id = $1 and removed_at is null for update",
      [id],
    );
    if (!row) throw agentNotFound();
    if (row.kind === "main") throw refuse(409, "main_agent", "The main agent cannot be removed.");
    // Marked removed, never deleted (docs/schema.md, section 3).
    await query("update agent set removed_at = now(), updated_at = now() where id = $1", [id]);
    // The main agent goes on with its conversations. Work it was given stays its own, which asks first from now
    // on (`permissionOf`): nobody gave that to an agent that may do anything.
    await query(
      `update conversation set agent_id = null
        where agent_id = $1 and kind <> 'job' and not exists (
          select 1 from job where conversation_id = conversation.id
             and (${OPEN} or state = 'failed' and why = 'mac_closed'))`,
      [id],
    );
    return row.kind;
  });
  const event = eventId("agent.removed", id);
  return { id: event, ...agentEvent(person, id), type: "agent.removed", data: { kind } };
}

/**
 * The data behind the web app's pages (docs/design.md, section 8), under /eve/v1/hub/. Who is
 * asking comes only from the session cookie; every query runs scoped to that person, and every
 * change publishes its event once its transaction has committed.
 */
export function hubHandlers(
  settings: WorkosSettings | null,
  composio: ComposioSettings | null = null,
  /** The organizations that have shared chats (`openToFrom`, shared-chat-routes.ts). */
  sharedOpenTo: ReadonlySet<string> = new Set(),
) {
  const hub = settings && sessions(settings);

  /** Checks the request came from the web app and who sent it, and turns refusals into answers. */
  const route =
    <C extends Context>(
      handle: (request: Request, person: Person, context: C) => Promise<Response>,
    ) =>
    async (request: Request, context: C): Promise<Response> => {
      // Under `eve dev` without WorkOS there is no person to serve, only the local stand-in caller.
      if (!settings || !hub) {
        return answer(404, {
          ok: false,
          code: "not_configured",
          error: "Sign-in is not configured.",
        });
      }
      try {
        if (!fromWebApp(request, settings)) throw crossSite();
        const sealed = readCookie(request, "session");
        const session = await hub.cookies.open<SessionData>("session", sealed);
        if (!session) throw refuse(401, "sign_in_required", "Sign in to continue.");
        return await handle(request, await hub.personOf(session), context);
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        throw error;
      }
    };

  /** A route of the connected apps, which a hub without Composio's key does not have. */
  const appsRoute = (
    handle: (
      request: Request,
      person: Person,
      context: Context,
      composio: ComposioSettings,
    ) => Promise<Response>,
  ) =>
    route((request, person, context) => {
      if (!composio) throw refuse(404, "not_configured", "Connected apps are not configured.");
      return handle(request, person, context, composio);
    });

  return {
    frame: route(async (_request, person, { attachSession }: SessionContext) => {
      // person's policy shows the whole org, so the id picks this person's display_name.
      const { row, waiting, working, unseen } = await transaction(person, async (query) => {
        const [row] = await query<{
          name: string | null;
          paused: boolean | null;
          open: number;
          brief: string | null;
          brief_in: string | null;
        }>(
          `select (select display_name from person where id = $1) as name,
                  (select paused_at is not null from agent
                   where kind = 'main' and removed_at is null) as paused,
                  (select count(*)::int from inbox_item where status = 'open') as open,
                  coalesce(made.id, b.conversation_id) as brief,
                  nullif(b.conversation_id, made.id) as brief_in
             from (select 1) me
                  left join (select conversation_id, session_id from brief
                              order by brief_date desc limit 1) b on true
                  left join conversation made on made.session_id = b.session_id`,
          [person.personId],
        );
        const waiting = await newsOf(query);
        const working = await workingOf(query);
        return { row, waiting, working, unseen: await unseenOf(query) };
      });
      const going = await goingOn(
        person,
        working,
        async (id) => (await attachSession(id).getTurnState()).status !== "idle",
      );
      return answer(200, {
        displayName: row?.name || null,
        inboxCount: row?.open ?? 0,
        // What a notification may say (web/src/notify.ts): ids, kinds and the agent's name alone.
        waiting: waiting.map(ofJob),
        working: going.map(workOut),
        unseen,
        // The chat it was made in, one for each, and the main chat once it was said there (say-brief.ts).
        brief: row?.brief ?? null,
        ...(row?.brief_in && { briefIn: row.brief_in }),
        agentState: row?.paused ? "paused" : "idle",
        filesToMac: true,
        ...(sharedOpenTo.has(person.orgId) && { shared: true }),
      });
    }),

    agents: route(async (_request, person) =>
      answer(200, { agents: (await agentsOf(person)).map(agentOut), laptopPaired }),
    ),

    agent: route(async (_request, person, { params }) => {
      const id = agentId(params.id);
      const [row] = await transaction(person, (query) =>
        query<AgentRow>(`select ${AGENT_COLUMNS} from agent where id = $1 and removed_at is null`, [
          id,
        ]),
      );
      if (!row) throw agentNotFound();
      return answer(200, { agent: agentOut(row), laptopPaired });
    }),

    /** By its name alone: the rest is set on its own page, as for any agent. */
    createAgent: route(async (request, person, { waitUntil }) => {
      const input = await body(request);
      if (!strictKeys(input, ["name"])) {
        throw refuse(400, "invalid_change", "A new agent needs a name, and only that.");
      }
      const { row, event } = await makeAgent(person, agentChange(input));
      waitUntil(publish(event));
      return answer(200, { ok: true, agent: agentOut(row) });
    }),

    changeAgent: route(async (request, person, { params, waitUntil }) => {
      const id = agentId(params.id);
      const { row, event } = await changeAgent(person, id, agentChange(await body(request)));
      if (event) waitUntil(publish(event));
      return answer(200, { ok: true, agent: agentOut(row) });
    }),

    removeAgent: route(async (_request, person, { params, waitUntil }) => {
      waitUntil(publish(await removeAgent(person, agentId(params.id))));
      return answer(200, { ok: true });
    }),

    profile: route(async (_request, person) => answer(200, { profile: await profileOf(person) })),

    saveProfile: route(async (request, person, { waitUntil }) => {
      // The body is the whole profile: nothing of the current one carries over.
      const whole = await body(request);
      const event = await saveProfile(person, () => whole);
      if (event) waitUntil(publish(event));
      await moveToTimeZone(person);
      return answer(200, { ok: true });
    }),

    /** Begins the person's main chat, or goes on with it once eve takes no more in the session it had. */
    main: route(async (request, person, context: ChannelContext) => {
      const input = await body(request);
      const over = Object.keys(input).length ? sessionIn(input, "over") : undefined;
      keepChannel(context);
      const { id } = await (over ? renewMain(person, over) : mainChat(person));
      return answer(200, { conversation: await chatOut(person, id) });
    }),

    conversations: route(async (request, person) => {
      const end = pageEndIn(request);
      // Row-level security shows only this person's conversations. A job or a routine's is in the list of the
      // chat that asked for it, and a brief's that was said in the main chat is there.
      const rows = await transaction(person, (query) =>
        query<ConversationRow & { at: string }>(
          // The main chat comes first of all, so it is on the first page, and on that alone.
          `select ${CONVERSATION_COLUMNS}, ${LISTED_AT} as at,
                  case when not main then ${NEWEST_LINE} end as line from conversation c
            where kind <> 'job' and not exists (select 1 from job where conversation_id = c.id)
              and not ${IS_SAID_BRIEF}
            ${end ? "and not main and last_active_at <= $1 and (last_active_at < $1 or id > $2)" : ""}
            order by main desc, last_active_at desc, id limit ${LISTED + 1}`,
          end ?? [],
        ),
      );
      const page = rows.slice(0, LISTED);
      const last = rows.length > LISTED ? page.at(-1) : undefined;
      return answer(200, {
        conversations: page.map(conversationOut),
        ...(last && { next: `${last.at}_${last.id}` }),
      });
    }),

    conversation: route(async (_request, person, { params, waitUntil }) => {
      const id = conversationId(params.id);
      try {
        await renewSide(person, id);
      } catch (error) {
        // What was said there can be read all the same. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("chat not gone on with", { conversation: id, error: name });
      }
      const chat = await chatOut(person, id);
      const job = await transaction(person, (query) => jobIn(query, id));
      waitUntil(checkJobs(person));
      return answer(200, { conversation: { ...chat, ...job } });
    }),

    /** What this chat asked for, each with how it stands. */
    jobs: route(async (_request, person, { params, waitUntil }) => {
      const id = conversationId(params.id);
      const [row] = await transaction(person, (query) =>
        query("select 1 from conversation where id = $1", [id]),
      );
      if (!row) throw conversationNotFound();
      waitUntil(checkJobs(person));
      return answer(200, { jobs: await jobsOf(person, id) });
    }),

    /** Stops one job of theirs, or all that a chat asked for, and says which were open. */
    stopJobs: route(async (request, person) => {
      const asked = stopIn(await body(request));
      if (asked.id) {
        const id = asked.id;
        if (!(await transaction(person, (query) => jobIn(query, id))))
          throw refuse(404, "job_not_found", "There is no such job.");
      }
      const stopped = await stopJobs(person, asked);
      return answer(200, { ok: true, stopped: stopped.map(({ id }) => id) });
    }),

    /** Before each message: starts the conversation with its agent, or marks it active. */
    touchConversation: route(async (request, person, { params, waitUntil }) => {
      const id = conversationId(params.id);
      const { title, agent } = conversationIn(await body(request));
      const event = await touchChat(person, id, title, agent);
      if (event) waitUntil(publish(event));
      return answer(200, { ok: true });
    }),

    /** Once its first message is accepted: the eve session that reopens it anywhere. */
    recordSession: route(async (request, person, context: SessionContext) => {
      const id = conversationId(context.params.id);
      const session = sessionIn(await body(request));
      const [row] = await transaction(person, (query) =>
        query<Pick<ConversationRow, "session_id">>(
          "select session_id from conversation where id = $1",
          [id],
        ),
      );
      if (!row) throw conversationNotFound();
      // The hub has mostly kept it already, as its first message came in.
      if (row.session_id !== session) {
        if (!(await didBegin(person, context.attachSession(session), request.signal)))
          throw refuse(409, "session_not_theirs", "You did not begin that session.");
        await saveSession(person, id, session, context.waitUntil);
      }
      return answer(200, { ok: true });
    }),

    /** The person has it open in front of them, in one of their windows. */
    seeConversation: route(async (request, person, { params }) => {
      const id = conversationId(params.id);
      const at = seenIn(await body(request));
      const [row] = await transaction(person, (query) =>
        query(
          // Never back: a late word of an older turn leaves the mark of a newer one.
          "update conversation set seen_at = greatest(seen_at, $2) where id = $1 returning id",
          [id, at],
        ),
      );
      if (!row) throw conversationNotFound();
      return answer(200, { ok: true });
    }),

    /** What was said in their own chats, with the words of `?q=` in it. */
    search: route(async (request, person, { waitUntil }) => {
      const q = new URL(request.url).searchParams.get("q") ?? "";
      const found = await search(person, q, request.signal);
      // For the next look: the first ones come while they still type.
      waitUntil(readOld(person));
      return answer(200, { found });
    }),

    documents: route(async (_request, person) =>
      answer(200, { documents: await documentsOf(person) }),
    ),

    /** `?version=` gives an older one's text; the rest is as without it. */
    document: route(async (request, person, { params }) => {
      const version = new URL(request.url).searchParams.get("version");
      // Anything but a number is no version, rather than a database error.
      const n = version === null ? undefined : /^\d{1,9}$/.test(version) ? Number(version) : 0;
      return answer(200, { document: await readDocument(person, params.id ?? "", n) });
    }),

    skills: route(async (_request, person) => answer(200, await listSkills(person))),

    /**
     * With `files` the person's own, which the Mac app handed the page; without, one of ours. Both this and
     * taking one out answer with what they have then.
     */
    saveSkill: route(async (request, person, { params }) => {
      const { files } = await body(request);
      const name = params.id ?? "";
      await (files === undefined ? installSkill(person, name) : copySkill(person, name, files));
      return answer(200, await listSkills(person));
    }),

    removeSkill: route(async (_request, person, { params }) => {
      await removeSkill(person, params.id ?? "");
      return answer(200, await listSkills(person));
    }),

    inbox: route(async (_request, person) => answer(200, await inboxOf(person))),

    /**
     * The answer goes to the turn that waits for it, whatever page or Mac the turn began on. One to what
     * the person's own app asks reaches into that Mac, so it comes from the app there (`answerItem`).
     */
    answerItem: route(async (request, person, { params, attachSession }: SessionContext) => {
      const given = answerIn(await body(request));
      const id = params.id ?? "";
      if (!UUID.test(id)) throw refuse(404, "inbox_item_not_found", "Nothing like that waits.");
      const fromMac = isFromMac(request, person);
      const status = await answerItem(person, id, given, attachSession, request.signal, fromMac);
      return answer(200, { ok: true, status });
    }),

    today: route(async (_request, person) => {
      // Beside it, so that no query waits for the calendar, nor longer for both than for one.
      const [today, calendar] = await Promise.all([
        todayOf(person),
        composio ? calendarOf(person, composio) : undefined,
      ]);
      return answer(200, { ...today, ...(calendar && { calendar }) });
    }),

    usage: route(async (_request, person) => answer(200, await usageOf(person))),

    saveBrief: route(async (request, person, { invokeTool, waitUntil }: ToolContext) => {
      const { time, timeZone } = briefIn(await body(request));
      if (timeZone) {
        // Theirs, once they have one, is never that of the computer they happen to be at.
        const event = await saveProfile(person, (current) => ({
          ...current,
          timeZone: current.timeZone || timeZone,
        }));
        if (event) waitUntil(publish(event));
      }
      await saveBrief(person, time, invokeTool);
      return answer(200, { ok: true });
    }),

    schedules: route(async (_request, person) => answer(200, await timesFor(person))),

    /** Their own click, as for the brief: no card asks them again. */
    addSchedule: route(async (request, person, { invokeTool }: ToolContext) => {
      const app = askedSeat(request);
      const schedule = await addTimed(person, await body(request), app, invokeTool);
      return answer(200, { ok: true, schedule });
    }),

    changeSchedule: route(async (request, person, { params }) => {
      const schedule = await changeTimed(person, params.id ?? "", await body(request));
      return answer(200, { ok: true, schedule });
    }),

    removeSchedule: route(async (_request, person, { params }) => {
      await removeTimed(person, params.id ?? "");
      return answer(200, { ok: true });
    }),

    /** Only to show, so who answers is what the page says: `seated` alone decides for a message. */
    tools: route(async (request) => {
      const { searchParams: asked } = new URL(request.url);
      const browses = asked.get("can") === "browse";
      return answer(200, {
        tools: toolsFor({
          app: SEATS.find((seat) => seat === asked.get("seat")),
          // As `seated` has it.
          cloud: browses && asked.get("work") !== "mac",
          browses,
        }),
      });
    }),

    connections: appsRoute(async (_request, person, _context, composio) =>
      answer(200, { apps: await listApps(person, composio) }),
    ),

    connect: appsRoute(async (_request, person, { params }, composio) => {
      const app = appIn(params.app);
      const { webOrigin } = settings as WorkosSettings;
      return answer(200, await startConnect(person, app, composio, webOrigin));
    }),

    /** The app sent the person back: their own session says who came, never the address. */
    completeConnection: appsRoute(async (request, person, { waitUntil }, composio) => {
      const sessionUri = sessionUriIn(await body(request));
      const { app, event } = await completeConnect(person, sessionUri, composio);
      waitUntil(publish(event));
      return answer(200, { app });
    }),

    disconnect: appsRoute(async (_request, person, { params, waitUntil }, composio) => {
      const { event } = await disconnectApp(person, params.app, composio);
      waitUntil(publish(event));
      return answer(200, { ok: true });
    }),

    /** The live picture of the person's own browser, and who has the page (agent/lib/browser.ts). */
    browser: route(async (_request, person, { params }) => {
      const view = await liveView(person, params.id ?? "").catch(noBrowser);
      if (!view) throw browserNotFound();
      return answer(200, view);
    }),

    /** Take over and Give back: the person's VM holds who has the page, so nothing is written here. */
    handBrowser: route(async (request, person, { params, waitUntil }) => {
      const to = controlIn(await body(request));
      const id = params.id ?? "";
      const changed = await handOver(person, id, to).catch(noBrowser);
      if (changed === undefined) throw browserNotFound();
      const time = now();
      if (changed) {
        waitUntil(
          publish({
            id: eventId("browser.handed", person.personId, id, time),
            version: 1,
            time,
            org: person.orgId,
            person: person.personId,
            type: "browser.handed",
            data: { to },
          }),
        );
      }
      return answer(200, { ok: true });
    }),

    /** Stop and Wake it, for the person's own cloud computer: their VM holds which, as above. */
    turnComputer: route(async (request, person, { waitUntil }) => {
      const on = onIn(await body(request));
      const changed = await turnComputer(person, on).catch(noBrowser);
      if (changed === undefined) {
        throw refuse(404, "computer_not_found", "This hub has no cloud computers.");
      }
      const time = now();
      if (changed) {
        waitUntil(
          publish({
            id: eventId("computer.turned", person.personId, time),
            version: 1,
            time,
            org: person.orgId,
            person: person.personId,
            type: "computer.turned",
            data: { on },
          }),
        );
      }
      return answer(200, { ok: true });
    }),

    /**
     * A file their agent handed over (agent/tools/share_file.ts), as it is on their own computer now.
     * A POST, so that no address, and so no log, has its name.
     */
    downloadFile: route(async (request, person) => {
      const { path, sha256 } = fileIn(await body(request));
      const { file, bytes } = await fileNow(person, path);
      if (file.sha256 !== sha256) throw changedFile();
      return asDownload(file, bytes);
    }),

    /** A picture on a choice that their agent gives them (ticket.ts). A POST for the same reason. */
    // ponytail: by its path alone, as a question is asked before the hub sees the file: one that is changed
    // later changes on the card too. Keep a hash with the ticket in the Inbox once that misleads anyone.
    picture: route(async (request, person) => {
      const { bytes } = await fileNow(person, pictureIn(await body(request)), MOST_PICTURE_BYTES);
      const picture = asPicture(bytes);
      if (!picture) throw refuse(415, "not_a_picture", "That file is not a PNG, JPEG or WebP.");
      return picture;
    }),

    /** The Mac app's line, held open: turns for the person's own Claude or Codex come down it. */
    openMacLink: route(async (request, person, context: SessionContext) => {
      // A GET that changes something: it takes the line from the Mac that has it.
      if (request.headers.get("origin") !== settings?.webOrigin) throw crossSite();
      const macKey = request.headers.get(MAC_HEADER) ?? "";
      if (!MAC_KEY.test(macKey)) throw refuse(400, "invalid_mac", "Only the Mac app opens this.");
      // Gone while the hub looked up who it is: it must not take the line from a Mac that is there.
      if (request.signal.aborted) throw refuse(400, "request_aborted", "The Mac app hung up.");
      const browses = request.headers.get(CAN_HEADER) === "browse";
      const steps = request.headers.get(BROWSE_HEADER) === "steps";
      const reminds = request.headers.get(REMINDER_HEADER) === "notice";
      const files = request.headers.get(FILES_HEADER) === "sent";
      const looks = request.headers.get(ONLY_HEADER) === "hub";
      const rest = postRest(person, context);
      const line = openLink(person, macKey, rest, browses, steps, reminds, files, looks);
      if (looks) {
        // What they send themselves is no news to them, and the hub keeps their address nowhere else.
        const sealed = readCookie(request, "session");
        const session = await hub?.cookies.open<SessionData>("session", sealed);
        watchApps(person, session?.em);
      }
      context.waitUntil(hubScheduleProvider.deliverWaiting(person));
      // The reminders first: telling what came of a job takes a reminder's mark off the main chat.
      context.waitUntil(
        tellReminder(person)
          .finally(() => handOverAll(person))
          .finally(() => moveOn(person)),
      );
      checkJobsSoon(person);
      // So most old chats are read before the first time somebody looks for something in them.
      context.waitUntil(readOld(person));
      return new Response(line, {
        headers: {
          ...EVENT_STREAM,
          [PERSON_HEADER]: person.personId,
          [CAN_HEADER]: "ask",
          [SDK_HEADER]: "prompts",
        },
      });
    }),

    /** What the person's Claude or Codex does there, for the turn that waits on it. */
    macEvents: route(async (request, person, { attachSession }: SessionContext) => {
      const macKey = request.headers.get(MAC_HEADER);
      if (!isLive(person, macKey)) throw noMac();
      const { success, data } = upBody.safeParse(await body(request));
      if (!success) throw refuse(400, "invalid_events", "The hub does not take those events.");
      for (const step of strangers(person, data.events)) {
        // Refused, the app keeps what it said, dials again, and is asked for all of that step.
        if (await pickUp(person, step, attachSession, request.signal)) throw noMac();
      }
      if (!deliver(person, macKey, data.events)) throw noMac();
      return answer(200, { ok: true });
    }),

    /** What a step of the agent's in that app's Browser came to. */
    macPage: route(async (request, person) => {
      const { success, data } = pageBody.safeParse(await body(request));
      if (!success) throw refuse(400, "invalid_page", "The hub does not take that page.");
      if (!deliverPage(person, request.headers.get(MAC_HEADER), data)) throw noMac();
      return answer(200, { ok: true });
    }),

    /**
     * A file that came with the message this Mac is at, for the person's own Claude or Codex there, as it
     * is on their cloud computer, which this wakes. Its name is in no address, and so in no log.
     */
    macFile: route(async (request, person) => {
      const { success, data } = fileBody.safeParse(await body(request));
      if (!success) throw refuse(400, "invalid_file", "That names no file of a message.");
      const macKey = request.headers.get(MAC_HEADER);
      if (!isLive(person, macKey)) throw noMac();
      const sent = fileAt(person, macKey, data);
      const gone = () => refuse(404, "file_gone", "That message has no such file any more.");
      if (!sent) throw gone();
      try {
        const { file, bytes } = await readShared(backend(), person, pathOf(sent));
        return asDownload(file, bytes);
      } catch (error) {
        // Whatever stands there by now, it is not what they sent.
        if (error instanceof VmPathError || error instanceof SandboxPathRefused) throw gone();
        return noFile(error);
      }
    }),

    /** Out-of-band notice that a live-parked prompt was cancelled or completed on the Mac. */
    macPromptClosed: route(async (request, person) => {
      const { success, data } = promptClosedBody.safeParse(await body(request));
      if (!success)
        throw refuse(400, "invalid_prompt", "The hub does not take that prompt notice.");
      const closed = lookupPromptClosed(person, request.headers.get(MAC_HEADER), data);
      if (closed === false) throw noMac();
      const session = closed ? undefined : await sessionOfPrompt(person, data.call);
      const token = closed ? closed.token : session && macPromptToken(session, data.call);
      if (!token) return answer(200, { ok: true });
      // Retry briefly in case this notice beat runMacPrompt registering its hook by a few milliseconds;
      // only clear tracking once resumeHook succeeds, otherwise return 503 so the Mac retries.
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await resumeHook(token, { reason: data.reason });
          closed?.clear();
          return answer(200, { ok: true });
        } catch {
          if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
        }
      }
      throw refuse(503, "prompt_not_ready", "Prompt cancellation hook is not ready yet.");
    }),
  };
}
