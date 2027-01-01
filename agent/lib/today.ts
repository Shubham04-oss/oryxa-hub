import type { RouteHandlerArgs } from "eve/channels";
import { MAIN } from "#lib/agents.ts";
import { callerOf } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { type BriefItem, briefConversationId } from "#lib/brief.ts";
import { type Query, transaction } from "#lib/db.ts";
import { openItems } from "#lib/inbox.ts";
import { isOnLine } from "#lib/mac-link.ts";
import {
  isInQuietHours,
  isQuietAt,
  localDateInTimeZone,
  schedulerFromEnv,
  withVerifiedUiAction,
} from "#lib/scheduler.ts";

/**
 * When the person's morning brief comes and what it looks at first, as agent/tools/morning_brief.ts
 * set it, why it would be skipped then, as agent/schedules/brief.ts does, and whether today's waits for
 * their Mac app; null for never.
 */
async function briefSchedule(person: Person, query: Query) {
  const [row] = await query<{
    expression: string;
    focus: string | null;
    off: boolean;
    quiet_start: string | null;
    quiet_end: string | null;
    time_zone: string;
    last_at: Date | null;
    last_status: string | null;
  }>(
    `select s.expression, s.payload #>> '{envelope,payload,focus}' as focus,
            s.time_zone, o.scheduled_at as last_at, o.status as last_status,
            exists (select 1 from agent where kind = 'main' and removed_at is null
                                          and paused_at is not null) as off,
            to_char(pr.quiet_start, 'HH24:MI') as quiet_start,
            to_char(pr.quiet_end, 'HH24:MI') as quiet_end
       from schedule s left join profile pr on pr.person_id = s.person_id
            left join lateral (select scheduled_at, status from schedule_occurrence
                                where schedule_id = s.id order by scheduled_at desc limit 1) o on true
      where s.collection = 'brief' and s.state = 'active' and s.removed_at is null
      order by s.created_at limit 1`,
  );
  const [, minute, hour, days] =
    /^(\d+) (\d+) \* \* ([\d,]+|\*)$/.exec(row?.expression ?? "") ?? [];
  if (!row || !minute || !hour || !days) return null;
  const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  const quiet = isQuietAt(time, row.quiet_start, row.quiet_end) && "quiet";
  const skipped = row.off ? "off" : quiet;
  const day = (at: Date) => localDateInTimeZone(at, row.time_zone);
  // A Mac that is there gets it within the minute. In their quiet hours one that opens would drop it.
  const waits =
    row.last_status === "waiting" &&
    row.last_at !== null &&
    day(row.last_at) === day(new Date()) &&
    !isInQuietHours(new Date(), row.time_zone, row.quiet_start, row.quiet_end) &&
    !isOnLine(person);
  return {
    time,
    days: days === "*" ? null : days.split(",").map(Number),
    ...(row.focus && { focus: row.focus }),
    ...(skipped && { skipped }),
    ...(waits && { waits }),
  };
}

/** Whether the brief of this day failed, and its chat, unless it failed before it had one. */
async function failedBrief(query: Query, timeZone: string | null | undefined) {
  const [last] = await query<{
    schedule_id: string;
    execution_id: string;
    at: Date;
    status: string;
  }>(
    `select o.schedule_id, o.execution_id, o.scheduled_at as at, o.status
       from schedule_occurrence o join schedule s on s.id = o.schedule_id
      where s.collection = 'brief' order by o.scheduled_at desc limit 1`,
  );
  const day = (at: Date) => localDateInTimeZone(at, timeZone);
  if (last?.status !== "failed" || day(last.at) !== day(new Date())) return null;
  const [chat] = await query<{ id: string }>(
    "select id from conversation where id = $1 and session_id is not null",
    [briefConversationId(last.schedule_id, last.execution_id)],
  );
  return { conversationId: chat?.id ?? null };
}

/** One look: what waits, today's brief and when it comes, and the chats and jobs that finished this week. */
export const todayOf = (person: Person) =>
  transaction(person, async (query) => {
    const waiting = await openItems(query);
    const [me] = await query<{ time_zone: string | null }>(
      "select time_zone from person where id = $1",
      [person.personId],
    );
    const [brief] = await query<{ conversation_id: string; items: BriefItem[]; read: boolean }>(
      // In the main chat its mark tells of other news too.
      `select b.conversation_id, b.items, coalesce(c.main and c.seen_at >= b.updated_at, false) as read
         from brief b join conversation c on c.id = b.conversation_id where b.brief_date = $1::date`,
      [localDateInTimeZone(new Date(), me?.time_zone)],
    );
    const schedule = schedulerFromEnv() ? await briefSchedule(person, query) : "unavailable";
    const finished = await query<{
      id: string;
      title: string;
      agent: string;
      summary: string;
      at: Date;
    }>(
      `select c.id, c.title, coalesce(c.agent_id, ${MAIN}) as agent, c.last_summary as summary,
              c.turn_updated_at as at
         from conversation c left join job j on j.conversation_id = c.id
        where c.kind in ('chat', 'job') and coalesce(j.state, 'done') = 'done' and c.last_summary <> ''
          and not coalesce(j.look, false)
          and c.turn_updated_at > now() - interval '7 days'
        order by c.turn_updated_at desc limit 10`,
    );
    return {
      waiting,
      brief: brief
        ? {
            conversationId: brief.conversation_id,
            items: brief.items.map(({ text }) => text),
            ...(brief.read && { read: true }),
          }
        : null,
      failed: brief ? null : await failedBrief(query, me?.time_zone),
      schedule,
      timeZone: me?.time_zone ?? "",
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
  const current = await transaction(person, (query) => briefSchedule(person, query));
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
