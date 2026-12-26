import type { RouteHandlerArgs } from "eve/channels";
import { callerOf } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import type { BriefItem } from "#lib/brief.ts";
import { type Query, transaction } from "#lib/db.ts";
import { openItems } from "#lib/inbox.ts";
import { localDateInTimeZone, schedulerFromEnv, withVerifiedUiAction } from "#lib/scheduler.ts";

/** When the person's morning brief comes, as agent/tools/morning_brief.ts set it; null for never. */
async function briefSchedule(query: Query) {
  const [row] = await query<{ expression: string }>(
    `select expression from schedule
      where collection = 'brief' and state = 'active' and removed_at is null
      order by created_at limit 1`,
  );
  const [, minute, hour, days] =
    /^(\d+) (\d+) \* \* ([\d,]+|\*)$/.exec(row?.expression ?? "") ?? [];
  if (!minute || !hour || !days) return null;
  return {
    time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`,
    days: days === "*" ? null : days.split(",").map(Number),
  };
}

/** One look: what waits, today's brief and when it comes, and the chats that finished this week. */
export const todayOf = (person: Person) =>
  transaction(person, async (query) => {
    const waiting = await openItems(query, 5);
    const [me] = await query<{ time_zone: string | null }>(
      "select time_zone from person where id = $1",
      [person.personId],
    );
    const [brief] = await query<{ conversation_id: string; items: BriefItem[] }>(
      "select conversation_id, items from brief where brief_date = $1::date",
      [localDateInTimeZone(new Date(), me?.time_zone)],
    );
    const schedule = schedulerFromEnv() ? await briefSchedule(query) : "unavailable";
    const finished = await query<{ id: string; title: string; summary: string; at: Date }>(
      `select id, title, last_summary as summary, turn_updated_at as at from conversation
        where kind = 'chat' and last_summary <> '' and turn_updated_at > now() - interval '7 days'
        order by turn_updated_at desc limit 10`,
    );
    return {
      waiting,
      brief: brief
        ? { conversationId: brief.conversation_id, items: brief.items.map(({ text }) => text) }
        : null,
      schedule,
      finished,
    };
  });

/** Sets when the person's brief comes, or stops it: their own click, so no card asks them again. */
export async function saveBrief(
  person: Person,
  time: string | null,
  invokeTool: RouteHandlerArgs["invokeTool"],
): Promise<void> {
  if (!schedulerFromEnv()) throw refuse(404, "not_configured", "Briefs are not switched on.");
  const current = await transaction(person, briefSchedule);
  // The tool takes no days for every day, and only the time was changed here.
  const days = current?.days ? { days: current.days } : {};
  const input = time === null ? { action: "stop" } : { action: "set", time, ...days };
  const result = await withVerifiedUiAction(person, () =>
    invokeTool("morning_brief", input, { auth: callerOf(person) }),
  );
  if (result.outcome !== "completed") {
    throw refuse(503, "brief_unavailable", "The brief did not change. Try again.");
  }
  const { status, reason } = result.output as { status: string; reason?: string };
  if (status === "refused") throw refuse(409, "brief_refused", reason ?? "It was refused.");
}
