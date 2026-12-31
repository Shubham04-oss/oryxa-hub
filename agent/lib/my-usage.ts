/// <reference lib="esnext.temporal" />
// What the person themself has used, for their own screen (docs/design.md, section 8): never anybody
// else's, also not for an admin, whom row-level security shows the whole team's.
import { MAIN } from "#lib/agents.ts";
import type { Person } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { isValidTimeZone } from "#lib/scheduler.ts";

const DAYS = 7;

export const usageOf = (person: Person, now = new Date()) =>
  transaction(person, async (query) => {
    const [me] = await query<{ zone: string | null }>(
      "select time_zone as zone from person where id = $1",
      [person.personId],
    );
    const zone = me?.zone && isValidTimeZone(me.zone) ? me.zone : "UTC";
    const today = Temporal.Instant.fromEpochMilliseconds(now.getTime())
      .toZonedDateTimeISO(zone)
      .startOfDay();
    const start = (day: Temporal.ZonedDateTime) => day.startOfDay().toInstant().toString();
    /** When each of the days began, the oldest first: a day has 23 or 25 hours when the clocks change. */
    const days = Array.from({ length: DAYS }, (_, n) =>
      start(today.subtract({ days: DAYS - 1 - n })),
    );
    // One in which the model wrote something: what failed before that is no reply.
    const [cloud] = await query<{ replies: number }>(
      `select count(*)::int as replies from usage_ledger
        where person_id = $1 and occurred_at >= $2 and body = 'cloud' and output_tokens > 0`,
      [person.personId, start(today.with({ day: 1 }))],
    );
    const agents = await query<{ id: string; worked: number[] }>(
      `select a.id, array_remove(array_agg(distinct w.day), null) as worked
         from agent a left join
              (select coalesce(agent_id, ${MAIN}) as agent,
                      width_bucket(occurred_at, $2::timestamptz[]) as day
                 from usage_ledger where person_id = $1 and occurred_at >= $3) w on w.agent = a.id
        where a.removed_at is null group by a.id`,
      [person.personId, days, days[0]],
    );
    return {
      cloudReplies: cloud?.replies ?? 0,
      agents: Object.fromEntries(
        agents.map(({ id, worked }) => [id, days.map((_, n) => worked.includes(n + 1))]),
      ),
    };
  });
