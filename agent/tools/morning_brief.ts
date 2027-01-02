import { schedules } from "eve/schedules";
import { defineTool } from "eve/tools";
import * as z from "zod";
import { atTheirMac, sharedIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { onlyTheRequester, SCHEDULED_APPROVAL_DENIED } from "#lib/permission.ts";
import { hasAddress } from "#lib/read-page.ts";
import { isOwnClick, isQuietAt, schedulerFromEnv } from "#lib/scheduler.ts";
import brief, { briefMutationApproval } from "../schedules/brief.ts";

const NOT_AT_MAC =
  "It is made on their Mac, so it is set from there alone. Tell them to ask for it in the Mac app.";
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const refused = (reason: string) => ({ status: "refused" as const, reason });

// Our own tool over eve's schedules rather than eve's eight: a Mac gets it by name, and the hub
// itself can call it, which it cannot do with the ones eve makes (agent/channels/hub.ts).
export default defineTool({
  description:
    "The person's one morning brief: a short list of what needs them, at a time they choose. Their own " +
    "Claude makes it while the Mac app is open. If the app is closed then, it comes late, once they open " +
    "it that day. Use action get to see it, set to start or change it, and stop to end it. When it is " +
    "unavailable, say that briefs are not switched on yet.",
  inputSchema: z
    .strictObject({
      action: z.enum(["get", "set", "stop"]),
      time: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .optional()
        .describe("When it comes, HH:MM on a 24-hour clock in their own time zone. set needs it."),
      days: z
        .array(z.int().min(0).max(6))
        .min(1)
        .max(7)
        .optional()
        .describe("The days it comes, 0 for Sunday to 6 for Saturday. Every day when left out."),
      focus: z
        .string()
        .max(1000)
        .optional()
        .describe("What to look at first. Left out it stays as it was; an empty string clears it."),
    })
    .refine(({ action, time }) => action !== "set" || time !== undefined, "set needs a time."),
  label: {
    start: ({ action }) =>
      action === "get" ? "Checking your brief" : "Changing your morning brief",
    complete: ({ action }) =>
      action === "get" ? "Checked your brief" : "Changed your morning brief",
  },
  approval: {
    // Nobody is asked for what only reads, or cannot be done yet.
    request: async (ctx) => {
      const { action, focus = "" } = (ctx.toolInput ?? {}) as { action?: string; focus?: string };
      if (action === "get" || !schedulerFromEnv()) return "not-applicable";
      const { current } = ctx.session.auth;
      const person = personOf(current);
      // Their own Claude makes it, on their Mac. On the page, the route has looked (`saveBrief`, hub-routes.ts).
      if (action === "set" && person && !atTheirMac(current) && !isOwnClick(person))
        return { type: "denied", reason: NOT_AT_MAC };
      const answer = await briefMutationApproval(ctx);
      // The brief opens an address in its focus unasked, as one that the person gave. A page may have made
      // it up to carry away what they said, so it takes their yes on `do_anything` too.
      if (answer !== "approved" || !hasAddress(focus)) return answer;
      return ctx.session.schedule ? SCHEDULED_APPROVAL_DENIED : "user-approval";
    },
    response: onlyTheRequester,
    prompt: ({ input }) => {
      if (input.action !== "set") return "Stop your morning brief?";
      const days = input.days ? daysOf(input.days).map((day) => DAYS[day]) : ["every day"];
      const focus = input.focus?.trim() ? ` Focus: ${input.focus.trim()}` : "";
      return `Send you a brief at ${input.time}, ${days.join(", ")}?${focus}`;
    },
  },
  async execute({ action, time, days, focus }, ctx) {
    // Others read the answer there, and had a hand in what was asked.
    if (sharedIn(ctx.session.auth.current))
      return refused("Not in a chat with teammates. They can ask in a chat of their own with you.");
    const mine = await schedules(brief);
    const { data } = await mine.list({ limit: 100 });
    if (!schedulerFromEnv()) return { status: "unavailable" as const };
    const person = personOf(ctx.session.auth.current);
    if (!person) return refused("Only a signed-in person has a morning brief.");
    const [current] = data;
    if (action === "stop") {
      for (const { name } of data) await mine.delete(name);
      return { status: "off" as const };
    }

    const [row] = await transaction(person, (query) =>
      query<{ zone: string | null; quiet_start: string | null; quiet_end: string | null }>(
        `select p.time_zone as zone, to_char(pr.quiet_start, 'HH24:MI') as quiet_start,
                to_char(pr.quiet_end, 'HH24:MI') as quiet_end
           from person p left join profile pr on pr.person_id = p.id
          where p.id = $1`,
        [person.personId],
      ),
    );
    // Every tick inside them is skipped, so a brief set there would never come.
    const isQuiet = (at: string) => isQuietAt(at, row?.quiet_start, row?.quiet_end);
    if (action === "get") {
      if (current?.state !== "active") return { status: "off" as const };
      const timing = current.expression;
      const [minute = "0", hour = "0"] = timing.type === "cron" ? timing.cron.split(" ") : [];
      const focus = (await mine.get(current.name))?.payload?.focus;
      return {
        status: "on" as const,
        timing,
        ...(focus && { focus }),
        ...(isQuiet(`${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`) && {
          problem: "It is in their quiet hours, so it never comes.",
        }),
      };
    }
    if (!row?.zone) {
      return refused("Their time zone is not known. Ask for it, and save it with change_profile.");
    }
    const [hour, minute] = (time as string).split(":").map(Number);
    if (isQuiet(time as string)) {
      return refused(
        `${time} is in their quiet hours, ${row.quiet_start} to ${row.quiet_end}, when nothing is sent.`,
      );
    }
    const expression = {
      type: "cron" as const,
      cron: `${minute} ${hour} * * ${days ? daysOf(days).join(",") : "*"}`,
      timezone: row.zone,
    };
    if (!current) {
      await mine.create({ name: "morning-brief", expression, payload: focus ? { focus } : {} });
    } else {
      await mine.update(current.name, {
        expression,
        ...(focus !== undefined && { payload: focus ? { focus } : {} }),
      });
      if (current.state !== "active") await mine.enable(current.name);
    }
    // One brief a person: two calls at once each saw none and made one. Whichever ends last keeps
    // the first of them, and says which that is.
    const [kept, ...extra] = (await mine.list({ limit: 100 })).data;
    for (const { name } of extra) await mine.delete(name);
    return { status: "on" as const, timing: kept?.expression ?? expression };
  },
});

const daysOf = (days: number[]) => [...new Set(days)].sort();
