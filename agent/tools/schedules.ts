import { schedules as clientOf, type ScheduleExpression } from "eve/schedules";
import { defineTool } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { agentIn, agentOf, sharedIn } from "#lib/agents.ts";
import { inside } from "#lib/apps.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import { transaction } from "#lib/db.ts";
import { hasJobs, type Seat } from "#lib/mac-link.ts";
import { seatOf } from "#lib/mac-model.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import { askFirst, onlyTheRequester } from "#lib/permission.ts";
import { hasAddress } from "#lib/read-page.ts";
import { MOST_WORDS } from "#lib/reminder.ts";
import {
  isQuietAt,
  localDateInTimeZone,
  localTimeInTimeZone,
  schedulerFromEnv,
  validateScheduleExpression,
} from "#lib/scheduler.ts";
import reminder from "../schedules/reminder.ts";
import task from "../schedules/task.ts";

/** The most that a person has on at once, and how many of them may be tasks. */
const MOST = 20;
const MOST_TASKS = 10;
/** How often one task comes in a day: each time is a turn on the person's own plan. */
const MOST_A_DAY = 4;
const refused = (reason: string) => ({ status: "refused" as const, reason });

/** The numbers from `min` to `max` that one field of a checked cron stands for. */
const numbersIn = (field: string, min: number, max: number) =>
  Array.from({ length: max - min + 1 }, (_, n) => min + n).filter((n) =>
    field.split(",").some((part) => {
      const [range = "", step] = part.split("/");
      const [from = min, to = step ? max : from] =
        range === "*" ? [min, max] : range.split("-").map(Number);
      return n >= from && n <= to && (n - from) % Number(step ?? 1) === 0;
    }),
  );

/** The times of day, HH:MM, that a checked cron with one minute comes at, on the days that it does. */
function timesOf(cron: string) {
  const [minute = "", hours = ""] = cron.split(" ");
  const two = (n: number | string) => String(n).padStart(2, "0");
  return numbersIn(hours, 0, 23).map((hour) => `${two(hour)}:${two(minute)}`);
}

const and = (words: string[]) => new Intl.ListFormat("en-GB").format(words);
/** The first is a Sunday, and the first of a month that begins the year. */
const nameOf = (as: Intl.DateTimeFormatOptions, month: number, day: number) =>
  new Intl.DateTimeFormat("en-GB", { ...as, timeZone: "UTC" }).format(
    new Date(Date.UTC(2023, month, day)),
  );

/** When one comes, as its card says it. */
export function whenWords({ in_minutes, at, cron }: Pick<Input, "in_minutes" | "at" | "cron">) {
  if (in_minutes) {
    const [hours, days] = [Math.floor(in_minutes / 60), Math.floor(in_minutes / 1440)];
    const parts = Object.entries({ day: days, hour: hours % 24, minute: in_minutes % 60 });
    const words = parts.flatMap(([unit, n]) => (n ? [`${n} ${unit}${n === 1 ? "" : "s"}`] : []));
    return `in ${and(words)}`;
  }
  if (at) {
    const how = { dateStyle: "full", timeZone: "UTC" } as const;
    return `on ${new Intl.DateTimeFormat("en-GB", how).format(new Date(`${at}Z`))} at ${at.slice(11)}`;
  }
  if (!cron) return "";
  const [, , dates = "", months = "", days = ""] = cron.split(" ");
  const [on, of, by] = [numbersIn(dates, 1, 31), numbersIn(months, 1, 12), numbersIn(days, 0, 6)];
  const weekday =
    by.join() === "1,2,3,4,5"
      ? "weekday"
      : and(by.map((day) => nameOf({ weekday: "long" }, 0, day + 1)));
  return [
    on.length < 31 ? `on day ${and(on.map(String))}` : `every ${by.length < 7 ? weekday : "day"}`,
    ...(of.length < 12
      ? [`in ${and(of.map((month) => nameOf({ month: "long" }, month - 1, 1)))}`]
      : on.length < 31
        ? ["of each month"]
        : []),
    `at ${and(timesOf(cron))}`,
  ].join(" ");
}

/** On one line from the start: what is looked at for an address, shown on the card and kept is the same. */
const words = z
  .string()
  .overwrite((text) => cleanText(text, Number.POSITIVE_INFINITY))
  .min(1)
  .max(MOST_WORDS)
  .optional();

const inputSchema = z
  .strictObject({
    action: z.enum(["list", "set", "change", "stop"]),
    kind: z.enum(["reminder", "task"]).optional().describe("Which of the two. Only set needs it."),
    id: z
      .string()
      .optional()
      .describe(
        "Which one, from list. change and stop need it. Of a task they need its text as well, and change " +
          "also was and its time, all in full and with what stays as it was: the person is shown these.",
      ),
    text: words.describe(
      "A reminder's words, such as: Call Ada about the lease. Or a task's: all of what to do, as it is " +
        "read with nothing of this chat. To stop a task, word for word as list has it.",
    ),
    was: words.describe(
      "Only to change a task: the text it has now, word for word as list has it.",
    ),
    in_minutes: z
      .int()
      .min(1)
      .max(525_600)
      .optional()
      .describe("Once, this many minutes from now."),
    at: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
      .optional()
      .describe("Once, at this date and time where they are: YYYY-MM-DDTHH:MM."),
    cron: z
      .string()
      // At most once an hour, whatever the model was talked into.
      .regex(
        /^\d{1,2}( [\d*,/-]+){4}$/,
        "Five fields, and the first is one number: at most hourly.",
      )
      .optional()
      .describe(
        "Again and again, where they are: five cron fields of numbers, 0 9 * * 1-5 for nine on " +
          "weekdays. The first is one number, as once an hour is the most. A task comes at most " +
          `${MOST_A_DAY} times a day.`,
      ),
  })
  .superRefine((input, ctx) => {
    const { action, kind, id, text, was, ...times } = input;
    const wrong = (message: string) => ctx.addIssue({ code: "custom", message });
    const when = Object.values(times).filter((time) => time !== undefined).length;
    const given = when + (text === undefined ? 0 : 1);
    if ((action === "change" || action === "stop") !== (id !== undefined))
      wrong("id is for change and stop, which need it.");
    if (action === "set" && !kind) wrong("set needs kind.");
    if (id && kind && isTask({ id }) !== (kind === "task")) wrong("That id is of the other kind.");
    if (when > 1) wrong("Only one of in_minutes, at and cron.");
    if (action === "set" && given !== 2) wrong("set needs text, and in_minutes, at or cron.");
    // The card shows them these, and nothing else says which one it is of.
    const isTaskChange = isTask(input) && action === "change";
    if (isTaskChange && (given !== 2 || !was))
      wrong("To change a task, give was, the text it has now, and all of its text and time to be.");
    if (was && !isTaskChange) wrong("was is only for the change of a task.");
    if (isTask(input) && action === "stop" && (!text || when))
      wrong("To stop a task, give its text as list has it.");
    if (!isTask(input) && action === "change" && !given)
      wrong("change needs a new text, a new time or both.");
    if (action === "list" ? given : !isTask(input) && action === "stop" && given)
      wrong(`${action} takes no such thing.`);
    try {
      if (times.cron) validateScheduleExpression({ type: "cron", cron: times.cron });
    } catch (error) {
      return wrong(error instanceof Error ? error.message : "That is no time.");
    }
    if (isTask(input) && times.cron && timesOf(times.cron).length > MOST_A_DAY)
      wrong(`A task comes at most ${MOST_A_DAY} times a day.`);
  });
type Input = z.infer<typeof inputSchema>;

/** eve makes an id of the name that one is created with (`create` below), and a caller cannot choose it. */
const isTask = ({ kind, id }: Pick<Input, "kind" | "id">) =>
  kind === "task" || Boolean(id?.startsWith("task--"));

/** Where they are, when they want quiet, and what they have on, the oldest first. */
async function standing(person: Person) {
  const [row, on] = await transaction(person, async (query) => {
    const [row] = await query<{ zone: string | null; from: string | null; to: string | null }>(
      `select p.time_zone as zone, to_char(pr.quiet_start, 'HH24:MI') as "from",
              to_char(pr.quiet_end, 'HH24:MI') as "to"
         from person p left join profile pr on pr.person_id = p.id
        where p.id = $1`,
      [person.personId],
    );
    // eve's own list has every one that ever came, too.
    const on = await query<{ name: string }>(
      `select name from schedule
        where collection in ('reminder', 'task') and state = 'active' and removed_at is null
        order by created_at, id`,
    );
    return [row, on.map(({ name }) => name)] as const;
  });
  const local = (time: Date) =>
    `${localDateInTimeZone(time, row?.zone)}T${localTimeInTimeZone(time, row?.zone)}`;
  const { zone = null, from = null, to = null } = row ?? {};
  return { zone, from, to, on, local, now: local(new Date()) };
}
type Standing = Awaited<ReturnType<typeof standing>>;

/** When it comes: a time that is counted in minutes is kept in UTC. */
function expressionOf({ in_minutes, at, cron }: Input, zone: string | null) {
  const timezone = zone ?? "UTC";
  if (cron) return { type: "cron", cron, timezone } satisfies ScheduleExpression;
  if (at) return { type: "single", at, timezone } satisfies ScheduleExpression;
  if (!in_minutes) return undefined;
  const moment = new Date((Math.ceil(Date.now() / 60_000) + in_minutes) * 60_000);
  return {
    ...{ type: "single", at: moment.toISOString().slice(0, 16), timezone: "UTC" },
  } satisfies ScheduleExpression;
}

/** Its time as they read a clock, and the times of day that it comes at. */
function timeOf(expression: ScheduleExpression, { zone, local }: Standing) {
  const { timezone = "UTC" } = expression;
  if (expression.type === "cron")
    return {
      time: { cron: expression.cron, time_zone: timezone },
      times: timesOf(expression.cron),
    };
  const time =
    timezone === "UTC"
      ? { at: local(new Date(`${expression.at}Z`)), time_zone: zone ?? "UTC" }
      : { at: expression.at, time_zone: timezone };
  return { time, times: [time.at.slice(11)] };
}

/** Why this cannot be, before anyone is asked for a yes to it. */
async function problem(
  input: Input,
  state: Standing,
  person: Person,
  mine: string | null,
  app: Seat | undefined,
): Promise<string | undefined> {
  const { action, id = "", at, cron } = input;
  if (action === "set" && isTask(input) && app && !hasJobs(app)) return NOT_ON_OPENCODE;
  const { on, zone, now, from, to } = state;
  if ((action === "change" || action === "stop") && !on.includes(id))
    return "None that is on has that id. Call list for those that are.";
  if (isTask(input) && id) {
    const { text, agent = null } = (await (await clientOf(task)).get(id))?.payload ?? {};
    // The card names it by these words alone.
    if (text !== (action === "stop" ? input.text : input.was))
      return "The task with that id has another text. Call list.";
    // It stays that agent's, which may do alone what this one asks for, and the card does not say whose it is.
    const does = agent && (await agentOf(person, agent)) ? agent : null;
    if (action === "change" && does !== mine) return ANOTHERS;
  }
  if (action === "stop") return undefined;
  if ((at || cron) && !zone)
    return "Their time zone is not known. Ask for it, and save it with change_profile.";
  if (at && at <= now) return `${at} has passed: where they are it is ${now}.`;
  const expression = expressionOf(input, zone);
  try {
    if (expression) validateScheduleExpression(expression);
  } catch (error) {
    return error instanceof Error ? error.message : "That is no time.";
  }
  // A reminder comes in them without a notification. What is due then as a task is skipped, as a brief is.
  if (isTask(input) && expression) {
    const quiet = timeOf(expression, state).times.find((time) => isQuietAt(time, from, to));
    if (quiet) return `${quiet} is in their quiet hours, ${from} to ${to}, when no task is done.`;
  }
  return action === "set" ? noRoom(input, on) : undefined;
}
/** Why there is no room for one more beside those that are on. */
function noRoom(input: Input, on: readonly string[]) {
  if (on.length >= MOST) return FULL;
  const tasks = on.filter((id) => isTask({ id })).length;
  return isTask(input) && tasks >= MOST_TASKS ? FULL_OF_TASKS : undefined;
}
const NOT_ON_OPENCODE =
  "OpenCode does no tasks yet. They can set it in a chat where their Claude or Codex answers. A reminder can be set here.";
const ANOTHERS =
  "It was set with another of their agents, which does it. They can change it in a chat with that one, or " +
  "stop it here and set it anew.";
const FULL = `${MOST} are on, which is the most. They can stop one first.`;
const FULL_OF_TASKS = `${MOST_TASKS} tasks are on, which is the most. They can stop one first.`;

/** A reminder only says their own words to them. A task is work, done with nobody there. */
const request: ApprovalPolicy<Input> = async (ctx) => {
  const input = ctx.toolInput as Input;
  const { current } = ctx.session.auth;
  const person = personOf(current);
  if (input.action === "list" || !isTask(input) || !person || !schedulerFromEnv())
    return "not-applicable";
  const denied = (reason: string) => ({ type: "denied" as const, reason });
  if (sharedIn(current)) return denied(NOT_SHARED);
  if (ctx.session.schedule) return denied(NOBODY_HERE);
  const reason = await problem(
    input,
    await standing(person),
    person,
    agentIn(current),
    seatOf(current),
  );
  if (reason) return denied(reason);
  const answer = await askFirst(ctx as Parameters<typeof askFirst>[0]);
  // The Mac opens an address in it unasked, as one that the person gave, so that takes their yes on
  // `do_anything` too, as in a brief's focus.
  const opens = input.action !== "stop" && hasAddress(input.text ?? "");
  return answer === "approved" && opens ? "user-approval" : answer;
};
const NOT_SHARED = "Not in a chat with teammates. They can ask in a chat of their own with you.";
const NOBODY_HERE = "Nobody is here to ask for it. Say what they may want to set.";

// Our own over eve's schedules, as for the brief (agent/tools/morning_brief.ts). What it may cost them is
// bounded here, not only told to the model.
export default defineTool({
  // Rarely needed: found with eve__search, and called through eve__tool.
  deferred: true,
  description:
    "What comes to the person at a time they choose, once or again and again, with a notification. A " +
    "reminder only says its words, in their main chat, also while their Mac app is closed. A task is work " +
    "that their own Claude or Codex does then, by itself, in a chat of its own: to look something up, " +
    "read, write or check. It needs the Mac app open, or else runs once they open it, and nobody is there to say yes to " +
    "anything. set makes one when they ask for it, list shows those that are on, change moves or rewords " +
    "one, stop ends one. A task works in their folder on that Mac, also when this chat works on the cloud " +
    "computer: tell them if it needs files from there. For a daily summary of what needs them, use " +
    "morning_brief. Every answer has now, the date and time where they are: call list first if you need " +
    "it. If one has quiet, tell them. When it is unavailable, say that reminders and tasks are not " +
    "switched on yet.",
  inputSchema,
  label: {
    start: ({ action, ...one }) => {
      const what = isTask(one) ? "a task" : "a reminder";
      return {
        ...{ list: "Looking at your reminders and tasks", set: `Setting ${what}` },
        ...{ change: `Changing ${what}`, stop: `Stopping ${what}` },
      }[action];
    },
    complete: ({ action, ...one }) => {
      const what = isTask(one) ? "a task" : "a reminder";
      return {
        ...{ list: "Looked at your reminders and tasks", set: `Set ${what}` },
        ...{ change: `Changed ${what}`, stop: `Stopped ${what}` },
      }[action];
    },
  },
  approval: {
    request,
    response: onlyTheRequester,
    prompt: ({ input }) => {
      const { action, text = "", was } = input;
      const what = {
        ...{ list: "", stop: "Stop doing this" },
        ...{ set: "Do this by itself", change: "Change this task" },
      }[action];
      const before = was ? `Before: ${inside(was)}\n` : "";
      const when = action === "stop" ? "" : `When: ${whenWords(input)}\n`;
      return `${what}?\n${before}${when}Task: ${inside(text)}`;
    },
  },
  async execute(input, ctx) {
    const { action, id = "", text = "" } = input;
    const { current } = ctx.session.auth;
    // Others read the answer there, and had a hand in what was asked.
    if (sharedIn(current)) return refused(NOT_SHARED);
    if (action !== "list" && ctx.session.schedule) return refused(NOBODY_HERE);
    const [reminders, tasks] = [await clientOf(reminder), await clientOf(task)];
    const person = personOf(current);
    if (!person) {
      // The hub as it starts, whose first tick finds them by this (agent/channels/hub.ts).
      for (const mine of [reminders, tasks]) await mine.list({ limit: 1 });
      return refused("Only a signed-in person has reminders and tasks.");
    }
    if (!schedulerFromEnv()) return { status: "unavailable" as const };
    const state = await standing(person);
    const { now, on, from, to } = state;
    /** One as the model reads it. */
    const told = async (name: string) => {
      const one = await (isTask({ id: name }) ? tasks : reminders).get(name);
      if (!one) return undefined;
      const { time, times } = timeOf(one.expression, state);
      const kind = isTask({ id: name }) ? ("task" as const) : ("reminder" as const);
      const isQuiet = times.some((at) => isQuietAt(at, from, to));
      const how = kind === "task" ? "it is not done" : "it comes without a notification";
      return {
        ...{ id: name, kind, text: one.payload?.text, ...time },
        ...(isQuiet && { quiet: `Between ${from} and ${to} ${how}.` }),
      };
    };

    if (action === "list") return { now, on: await Promise.all(on.map(told)) };
    const seat = seatOf(current);
    const reason = await problem(input, state, person, agentIn(current), seat);
    if (reason) return refused(reason);
    if (action === "stop") {
      await (isTask(input) ? tasks : reminders).delete(id);
      return { status: "off" as const, now };
    }

    const expression = expressionOf(input, state.zone);
    if (action === "change" && isTask(input) && expression) {
      // Whose work it is, and on which plan, stay as they were set.
      const { agent = null, app = "claude" } = (await tasks.get(id))?.payload ?? {};
      await tasks.update(id, { expression, payload: { text, agent, app } });
    } else if (action === "change") {
      if (text)
        await reminders.update(id, { payload: { text }, ...(expression && { expression }) });
      else if (expression) await reminders.update(id, { expression });
    }
    if (action === "change") return { status: "on" as const, now, one: await told(id) };
    if (!expression) return refused("set needs text, and in_minutes, at or cron.");

    const agent = agentIn(current);
    const app = seat && hasJobs(seat) ? seat : ("claude" as const);
    // Counted and set one after another, so that of several set at once no more than these are on.
    return oneAtATime(`schedules:${person.personId}`, async () => {
      const full = noRoom(input, (await standing(person)).on);
      if (full) return refused(full);
      const { name } = isTask(input)
        ? await tasks.create({ name: "task", expression, payload: { text, agent, app } })
        : await reminders.create({ name: "reminder", expression, payload: { text } });
      return { status: "on" as const, now, one: await told(name) };
    });
  },
});
