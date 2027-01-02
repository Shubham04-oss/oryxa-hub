// The page of reminders and routines (`hub/schedules`, docs/design.md, section 8): what the person's agent
// sets by its tool (agent/tools/schedules.ts), by the same rules (schedule-rules.ts), and their brief.
import type { RouteHandlerArgs } from "eve/channels";
import type { ScheduleExpression } from "eve/schedules";
import * as z from "zod";
import { MAIN } from "#lib/agents.ts";
import { callerOf } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { transaction } from "#lib/db.ts";
import type { Seat } from "#lib/mac-link.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import {
  badTime,
  comesNext,
  countedKey,
  daysOf,
  dayWords,
  expressionOf,
  noRoom,
  type Refusal,
  type Standing,
  standing,
  timeOf,
  timesOf,
  words,
} from "#lib/schedule-rules.ts";
import {
  contextFor,
  hubScheduleProvider,
  isQuietAt,
  schedulerFromEnv,
  withVerifiedUiAction,
} from "#lib/scheduler.ts";

type Kind = "reminder" | "task" | "brief";
/** A time where they are, as the tool takes it, or the moment itself. */
const LOCAL = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;
const at = z.union([z.string().regex(LOCAL), z.iso.datetime({ offset: true })]);
const cron = z
  .string()
  .max(200)
  .regex(/^[\d*,/-]+( [\d*,/-]+){4}$/);
const hasOneTime = (one: { at?: string; cron?: string }) => !(one.at && one.cron);
const NewTimed = z
  .strictObject({
    ...{ kind: z.enum(["reminder", "task"]), text: words.min(1), agent: z.uuid().optional() },
    ...{ at: at.optional(), cron: cron.optional() },
  })
  .refine((one) => hasOneTime(one) && (one.at || one.cron));
const TimedChange = z
  .strictObject({ text: words, agent: z.uuid(), on: z.boolean(), at, cron })
  .partial()
  .refine((change) => hasOneTime(change) && Object.keys(change).length > 0);

/** What the person reads; the reason beside the code is for their agent. */
const SAYS: Record<Refusal["code"] | "clock_off", string> = {
  no_time_zone: "Choose your time zone in Settings first.",
  in_the_past: "That time has passed.",
  invalid_schedule: "That is not a reminder or routine we can set.",
  too_often: "A reminder comes at most once an hour, a routine at most 4 times a day.",
  in_quiet_hours: "That is in your quiet hours. No routine runs then.",
  too_many: "At most 20 are on at once, 10 of them routines. Switch one off first.",
  clock_off: "Reminders and routines are not switched on yet.",
};
const no = (code: keyof typeof SAYS) =>
  refuse(code === "invalid_schedule" ? 400 : 409, code, SAYS[code]);
const notFound = () => refuse(404, "schedule_not_found", "You have no such reminder or routine.");

function read<T>(schema: z.ZodType<T>, input: unknown): T {
  const { success, data } = schema.safeParse(input);
  if (!success) throw no("invalid_schedule");
  return data;
}

/** What eve keeps of one, as it made it for the tool that set it: these words are in both places. */
type Said = { text?: string; agent?: string | null; focus?: string };
type Stored = { envelope: { payload: Said }; input: Said };
type Row = {
  id: string;
  kind: Kind;
  name: string;
  namespace: string;
  isOn: boolean;
  expression: ScheduleExpression;
  payload: Stored;
  agent: string;
  /** That agent is off. */
  isOff: boolean;
  chat: string | null;
};

/** All that may still come, the oldest first: those that are switched off too, and none that is over. */
async function rowsOf(person: Person): Promise<Row[]> {
  const rows = await transaction(person, (query) =>
    query<Row>(
      // A removed agent's tasks are the main one's (agent/schedules/task.ts). Its own chat: the newest, as a
      // brief has a new one each time. Not for a reminder, which comes in the main one: all that it ever said
      // would be read for a chat that it does not have.
      `select s.id, s.collection as kind, s.name, s.namespace, s.state = 'active' as "isOn",
              s.expression_json as expression, s.payload, a.id as agent, a.paused_at is not null as "isOff",
              case when s.collection <> 'reminder' then
                (select c.id from schedule_occurrence o join conversation c on c.session_id = o.session_id
                  where o.schedule_id = s.id and not c.main
                  order by o.scheduled_at desc limit 1) end as chat
         from schedule s join agent a on a.id = coalesce(
                (select id from agent where s.collection = 'task' and removed_at is null
                                        and id::text = s.payload #>> '{envelope,payload,agent}'), ${MAIN})
        where s.collection in ('reminder', 'task', 'brief') and s.removed_at is null
          and s.state <> 'completed' and s.expression_json ? 'type'
        order by s.created_at, s.id`,
    ),
  );
  // One that is on stays past its moment while it waits for their Mac.
  return rows.filter(
    ({ isOn, expression }) =>
      isOn || expression.type === "cron" || Number(comesNext(expression)) > Date.now(),
  );
}

/** One as the page reads it (web/src/data/schedules.ts). */
function timedOf({ expression, payload, ...row }: Row, state: Standing) {
  const { local, now, from, to } = state;
  // As agent/schedules/task.ts and brief.ts skip one. A reminder comes all the same.
  const isSkipped = (time: string) => row.kind !== "reminder" && isQuietAt(time, from, to);
  const quiet = timeOf(expression, state).times.every(isSkipped) && ("quiet" as const);
  const skipped = row.kind !== "reminder" && row.isOff ? ("off" as const) : quiet;
  const due = comesNext(expression, undefined, isSkipped);
  const { text, focus = "" } = payload.envelope?.payload ?? {};
  const when =
    expression.type === "cron"
      ? { cron: expression.cron }
      : { at: due ? local(due) : expression.at };
  const time = due ? local(due).slice(11) : when.cron ? timesOf(when.cron)[0] : when.at?.slice(11);
  return {
    ...{ id: row.id, kind: row.kind, text: text ?? focus, agent: row.agent },
    conversationId: row.chat,
    ...when,
    days: dayWords(when, now.slice(0, 10)),
    // While its agent is off it has a next time all the same: the page hears sooner that it is on again.
    ...{ time, next: row.isOn && due && !quiet ? due.toISOString() : null, on: row.isOn },
    ...(skipped && { skipped }),
  };
}

export async function timesFor(person: Person) {
  const [state, rows] = [await standing(person), await rowsOf(person)];
  return {
    clock: schedulerFromEnv() !== null,
    timeZone: state.zone ?? "",
    schedules: rows.map((row) => timedOf(row, state)),
  };
}

type Time = { at?: string; cron?: string };
/** The time that was asked for, as the tool takes it: a moment as the clocks there show it. */
const timeIn = ({ at, cron }: Time, { local }: Standing): Time =>
  cron ? { cron } : { at: at && !LOCAL.test(at) ? local(new Date(at)) : at };

/** Why none of this kind comes then, or cannot be on beside the others. A brief is none of those. */
function whyNot(time: Time, kind: Kind, state: Standing, isMore: boolean) {
  const bad = badTime(time, kind !== "reminder", state)?.code;
  if (bad) return bad;
  // A day that there never is: it would be on, and never come.
  const expression = expressionOf(time, state.zone);
  if (!expression || !comesNext(expression)) return "invalid_schedule";
  return isMore && kind !== "brief" ? noRoom(kind === "task", state.on)?.code : undefined;
}

/** One of the person's own agents, the main one unless they say which. */
async function agentFor(person: Person, id: string | undefined) {
  const [row] = await transaction(person, (query) =>
    query<{ id: string }>(
      `select id from agent where id = coalesce($1, ${MAIN}) and removed_at is null`,
      [id ?? null],
    ),
  );
  if (!row) throw refuse(404, "agent_not_found", "You have no such agent.");
  return row.id;
}

/** What runs on their Mac is set there (`atTheirMac`). A reminder only says their own words. */
const notThere = () =>
  refuse(409, "mac_not_connected", "This runs on your Mac, so set it in the Mac app.");
const unavailable = () => refuse(503, "schedule_unavailable", "That did not work. Try again.");
const failed = (id: string) => (error: unknown) => {
  const name = error instanceof Error ? error.name : typeof error;
  console.error("schedule not changed", { id, error: name });
  throw unavailable();
};

/**
 * Sets one as their agent does, by its tool: eve lets nothing but a tool make one. A task runs on the plan
 * that they have picked in their window, their Claude unless that is Codex.
 */
export async function addTimed(
  person: Person,
  input: unknown,
  app: Seat | undefined,
  invokeTool: RouteHandlerArgs["invokeTool"],
  fromMac: boolean,
) {
  if (!schedulerFromEnv()) throw no("clock_off");
  const { kind, text, agent, ...asked } = read(NewTimed, input);
  if (kind !== "reminder" && !fromMac) throw notThere();
  const state = await standing(person);
  const time = timeIn(asked, state);
  const bad = whyNot(time, kind, state, true);
  if (bad) throw no(bad);
  const { attributes, ...caller } = callerOf(person);
  const does = { agent_id: await agentFor(person, agent), ...(app && { mac_seat: app }) };
  const auth = { ...caller, attributes: { ...attributes, ...does } };
  const result = await withVerifiedUiAction(person, () =>
    invokeTool("schedules", { action: "set", kind, text, ...time }, { auth }),
  );
  const { one } = (result.outcome === "completed" ? result.output : {}) as { one?: { id: string } };
  const row = one && (await rowsOf(person)).find(({ name }) => name === one.id);
  if (row) return timedOf(row, state);
  // Another one took the last place meanwhile, or the minute is over.
  const late = whyNot(time, kind, await standing(person), true);
  throw late ? no(late) : unavailable();
}

/** Once a day, on some days of the week, as a brief's own tool writes it: Today reads no other. */
function briefTime({ cron = "" }: Time): Time {
  const [, minute, hour] = /^(\d{1,2}) (\d{1,2}) \* \* \S+$/.exec(cron) ?? [];
  if (!hour) throw no("invalid_schedule");
  const { by } = daysOf(cron);
  return { cron: `${Number(minute)} ${Number(hour)} * * ${by.length < 7 ? by.join(",") : "*"}` };
}

/** Changes what it says, who does it or when it comes, and switches it on or off. */
export async function changeTimed(person: Person, id: string, input: unknown, fromMac: boolean) {
  if (!schedulerFromEnv()) throw no("clock_off");
  const { text, agent, on, ...asked } = read(TimedChange, input);
  // Counted and switched on one after another, with those that their agent sets.
  return oneAtATime(countedKey(person), async () => {
    const mine = async () => (await rowsOf(person)).find((row) => row.id === id);
    const [state, row] = [await standing(person), await mine()];
    if (!row) throw notFound();
    const { kind, name, namespace, payload } = row;
    const was = timedOf(row, state);
    const isBrief = kind === "brief";
    // To switch it off takes their session alone.
    const sets = on === true || text !== undefined || agent !== undefined || asked.at || asked.cron;
    if (kind !== "reminder" && sets && !fromMac) throw notThere();
    // Only a task is done by one of them: the brief is the main one's, and a reminder is only said.
    const isMoved = agent !== undefined && agent !== was.agent;
    if ((text === "" && !isBrief) || (isMoved && kind !== "task")) throw no("invalid_schedule");
    if (isMoved) await agentFor(person, agent);

    const given = asked.at || asked.cron ? timeIn(asked, state) : undefined;
    const time = given && isBrief ? briefTime(given) : given;
    const isRetimed = time && (time.at !== was.at || time.cron !== was.cron);
    const [turnsOn, turnsOff] = [on === true && !was.on, on === false && was.on];
    // The hours that are quiet, and how many are on, may have changed since it was switched off.
    const bad = (isRetimed || turnsOn) && whyNot(time ?? was, kind, state, turnsOn);
    if (bad) throw no(bad);

    const said: Said = {
      ...(text !== undefined && text !== was.text && (isBrief ? { focus: text } : { text })),
      ...(isMoved && { agent }),
    };
    const change = {
      ...(isRetimed && { expression: expressionOf(time, state.zone) }),
      ...(Object.keys(said).length > 0 && {
        payload: {
          ...payload,
          envelope: { ...payload.envelope, payload: { ...payload.envelope.payload, ...said } },
          input: { ...payload.input, ...said },
        },
      }),
    };
    const at = () => contextFor({ collection: kind, namespace });
    await withVerifiedUiAction(person, async () => {
      if (Object.keys(change).length) await hubScheduleProvider.update(at(), name, change);
      if (turnsOn) await hubScheduleProvider.enable(at(), name);
      if (turnsOff) await hubScheduleProvider.disable(at(), name);
    }).catch(failed(id));
    // One that comes once is not listed any more when it is switched off past its moment.
    return timedOf((await mine()) ?? { ...row, isOn: false }, state);
  });
}

export async function removeTimed(person: Person, id: string): Promise<void> {
  if (!schedulerFromEnv()) throw no("clock_off");
  const row = (await rowsOf(person)).find((row) => row.id === id);
  if (!row) throw notFound();
  const where = contextFor({ collection: row.kind, namespace: row.namespace });
  await withVerifiedUiAction(person, () => hubScheduleProvider.delete(where, row.name)).catch(
    failed(id),
  );
}
