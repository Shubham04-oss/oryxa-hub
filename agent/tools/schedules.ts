import { schedules as clientOf, type ScheduleExpression } from "eve/schedules";
import { defineTool } from "eve/tools";
import * as z from "zod";
import { sharedIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import { transaction } from "#lib/db.ts";
import { MOST_WORDS } from "#lib/reminder.ts";
import {
  isQuietAt,
  localDateInTimeZone,
  localTimeInTimeZone,
  schedulerFromEnv,
  validateScheduleExpression,
} from "#lib/scheduler.ts";
import reminder from "../schedules/reminder.ts";

/** The most that a person has on at once. */
const MOST = 20;
const refused = (reason: string) => ({ status: "refused" as const, reason });

/** The times of day, HH:MM, that a checked cron with one minute comes at, on the days that it does. */
function timesOf(cron: string) {
  const [minute = "", hours = ""] = cron.split(" ");
  const isIn = (hour: number) =>
    hours.split(",").some((part) => {
      const [range = "", step] = part.split("/");
      const [from = 0, to = step ? 23 : from] =
        range === "*" ? [0, 23] : range.split("-").map(Number);
      return hour >= from && hour <= to && (hour - from) % Number(step ?? 1) === 0;
    });
  const two = (n: number | string) => String(n).padStart(2, "0");
  return Array.from({ length: 24 }, (_, hour) => hour)
    .filter(isIn)
    .map((hour) => `${two(hour)}:${two(minute)}`);
}

const inputSchema = z
  .strictObject({
    action: z.enum(["list", "set", "change", "stop"]),
    id: z.string().optional().describe("Which one, from list. change and stop need it."),
    text: z
      .string()
      .trim()
      .min(1)
      .max(MOST_WORDS)
      .optional()
      .describe("What it says to them when it comes, such as: Call Ada about the lease"),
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
          "weekdays. The first is one number, as once an hour is the most.",
      ),
  })
  .superRefine(({ action, id, text, ...times }, ctx) => {
    const wrong = (message: string) => ctx.addIssue({ code: "custom", message });
    const when = Object.values(times).filter((time) => time !== undefined).length;
    const given = when + (text === undefined ? 0 : 1);
    if ((action === "change" || action === "stop") !== (id !== undefined))
      wrong("id is for change and stop, which need it.");
    if (when > 1) wrong("Only one of in_minutes, at and cron.");
    if (action === "set" && given !== 2) wrong("set needs text, and in_minutes, at or cron.");
    if (action === "change" && !given) wrong("change needs a new text, a new time or both.");
    if ((action === "list" || action === "stop") && given) wrong(`${action} takes no such thing.`);
  });

// Our own over eve's schedules, as for the brief (agent/tools/morning_brief.ts). No card: it says the
// person's own words to them alone. What it may cost them is bounded here, not only told to the model.
export default defineTool({
  // Rarely needed: found with eve__search, and called through eve__tool.
  deferred: true,
  description:
    "Reminders: words the person gets at a time they choose, once or again and again, in a chat of its " +
    "own and with a notification, also while their Mac app is closed. set makes one when they ask to be " +
    "reminded, list shows those that are on, change moves or rewords one, stop ends one. It only says its " +
    "words: nothing is looked up or done when it comes, so if they want work done at a time, say that you " +
    "cannot do that yet. For a daily summary of what needs them, use morning_brief. Every answer has now, " +
    "the date and time where they are: call list first if you need it. If one has quiet, tell them. When " +
    "it is unavailable, say that reminders are not switched on yet.",
  inputSchema,
  label: {
    start: ({ action }) =>
      ({
        ...{ list: "Looking at your reminders", set: "Setting a reminder" },
        ...{ change: "Changing a reminder", stop: "Stopping a reminder" },
      })[action],
    complete: ({ action }) =>
      ({
        ...{ list: "Looked at your reminders", set: "Set a reminder" },
        ...{ change: "Changed a reminder", stop: "Stopped a reminder" },
      })[action],
  },
  async execute({ action, id = "", text, in_minutes, at, cron }, ctx) {
    const { current } = ctx.session.auth;
    // Others read the answer there, and had a hand in what was asked.
    if (sharedIn(current))
      return refused("Not in a chat with teammates. They can ask in a chat of their own with you.");
    if (action !== "list" && ctx.session.schedule)
      return refused("Nobody is here to ask for it. Say what they may want to be reminded of.");
    const mine = await clientOf(reminder);
    const person = personOf(current);
    if (!person) {
      // The hub as it starts, whose first tick finds the reminders by this (agent/channels/hub.ts).
      await mine.list({ limit: 1 });
      return refused("Only a signed-in person has reminders.");
    }
    if (!schedulerFromEnv()) return { status: "unavailable" as const };
    const [row] = await transaction(person, (query) =>
      query<{ zone: string | null; quiet_start: string | null; quiet_end: string | null }>(
        `select p.time_zone as zone, to_char(pr.quiet_start, 'HH24:MI') as quiet_start,
                to_char(pr.quiet_end, 'HH24:MI') as quiet_end
           from person p left join profile pr on pr.person_id = p.id
          where p.id = $1`,
        [person.personId],
      ),
    );
    /** Those that are on, the oldest first. eve's own list has every one that ever came, too. */
    const names = async () =>
      (
        await transaction(person, (query) =>
          query<{ name: string }>(
            `select name from schedule
              where collection = 'reminder' and state = 'active' and removed_at is null
              order by created_at, id`,
          ),
        )
      ).map(({ name }) => name);
    const local = (time: Date) =>
      `${localDateInTimeZone(time, row?.zone)}T${localTimeInTimeZone(time, row?.zone)}`;
    const now = local(new Date());
    /** One as the model reads it: a time that was counted in minutes is kept in UTC. */
    const told = async (name: string) => {
      const one = await mine.get(name);
      if (!one) return undefined;
      const { expression, payload } = one;
      const { timezone = "UTC" } = expression;
      const time =
        expression.type === "cron"
          ? { cron: expression.cron, time_zone: timezone }
          : timezone === "UTC"
            ? { at: local(new Date(`${expression.at}Z`)), time_zone: row?.zone ?? "UTC" }
            : { at: expression.at, time_zone: timezone };
      const { quiet_start: from, quiet_end: to } = row ?? {};
      const times = time.cron ? timesOf(time.cron) : [time.at?.slice(11) ?? ""];
      const isQuiet = times.some((at) => isQuietAt(at, from, to));
      return {
        ...{ id: name, text: payload?.text, ...time },
        ...(isQuiet && { quiet: `Between ${from} and ${to} it comes without a notification.` }),
      };
    };

    const on = await names();
    if (action === "list") return { now, reminders: await Promise.all(on.map(told)) };
    if (action !== "set" && !on.includes(id))
      return refused("None that is on has that id. Call list for those that are.");
    if (action === "stop") {
      await mine.delete(id);
      return { status: "off" as const, now };
    }

    if ((at || cron) && !row?.zone)
      return refused("Their time zone is not known. Ask for it, and save it with change_profile.");
    const timezone = row?.zone ?? "UTC";
    if (at && at <= now) return refused(`${at} has passed: where they are it is ${now}.`);
    const minute = Math.ceil(Date.now() / 60_000) + (in_minutes ?? 0);
    const expression: ScheduleExpression | undefined = cron
      ? { type: "cron", cron, timezone }
      : at
        ? { type: "single", at, timezone }
        : in_minutes
          ? {
              type: "single",
              at: new Date(minute * 60_000).toISOString().slice(0, 16),
              timezone: "UTC",
            }
          : undefined;
    try {
      if (expression) validateScheduleExpression(expression);
    } catch (error) {
      return refused(error instanceof Error ? error.message : "That is no time.");
    }
    const payload = text === undefined ? undefined : { text: cleanText(text, MOST_WORDS) };

    if (action === "change") {
      if (payload) await mine.update(id, { payload, ...(expression && { expression }) });
      else if (expression) await mine.update(id, { expression });
      return { status: "on" as const, now, reminder: await told(id) };
    }
    if (!expression || !payload) return refused("set needs text, and in_minutes, at or cron.");
    const { name } = await mine.create({ name: "reminder", expression, payload });
    // Counted once it is there, so that of several set at once no more than these stay.
    if ((await names()).indexOf(name) >= MOST) {
      await mine.delete(name);
      return refused(`${MOST} reminders are on, which is the most. They can stop one first.`);
    }
    return { status: "on" as const, now, reminder: await told(name) };
  },
});
