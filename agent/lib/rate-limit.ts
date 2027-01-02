import { createHash } from "node:crypto";
import { transaction } from "#lib/db.ts";

const nobody = { orgId: null, personId: null } as const;

/** Sentinel error used to roll back a partial multi-key update when another key hit its limit. */
class LimitReached extends Error {}

const hashKey = (raw: string) => createHash("sha256").update(raw).digest("hex");

/**
 * Counts one hit against each `[key, max]` over a sliding `windowMs` in Postgres, atomically.
 * Keys are hashed before leaving this process; expired rows are pruned as requests arrive.
 * Throws if the database cannot be reached so callers never proceed without a limit.
 */
export async function takeRateLimit(
  limits: readonly [key: string, max: number][],
  windowMs: number,
  now?: () => number,
): Promise<boolean> {
  if (limits.length === 0) return true;
  const byHash = new Map<string, number>();
  for (const [raw, max] of limits) {
    if (max <= 0) return false;
    const hashed = hashKey(raw);
    const prev = byHash.get(hashed);
    byHash.set(hashed, prev === undefined ? max : Math.min(prev, max));
  }
  // Ascending key order prevents deadlocks when concurrent transactions share keys.
  const sorted = [...byHash.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const keys = sorted.map(([key]) => key);
  const maxes = sorted.map(([, max]) => max);
  const windowSecs = windowMs / 1000;
  const at = now ? new Date(now()) : null;

  try {
    return await transaction(nobody, async (query) => {
      const rows = await query<{ key: string }>(
        `with
           moment as (
             select coalesce($4::timestamptz, now()) as t,
                    make_interval(secs => $3::double precision) as span
           ),
           pruned as (
             delete from rate_limit
              where key in (
                select key from rate_limit
                 where expires_at <= (select t from moment)
                   and key <> all($1::text[])
                 limit 64
                   for update skip locked
              )
           )
         insert into rate_limit (key, hits, expires_at)
         select wanted.key, array[moment.t], moment.t + moment.span
           from unnest($1::text[], $2::integer[]) as wanted(key, max_hits), moment
          where not exists (
                  select 1
                    from unnest($1::text[], $2::integer[]) as lim(key, max_hits)
                    join rate_limit rl on rl.key = lim.key
                   where (select count(*) from unnest(rl.hits) as h where h > moment.t - moment.span) >= lim.max_hits
                )
          order by wanted.key
         on conflict (key) do update
            set hits = coalesce(
                  (select array_agg(h) from unnest(rate_limit.hits) as h where h > (select t - span from moment)),
                  array[]::timestamptz[]
                ) || (select t from moment),
                expires_at = greatest(rate_limit.expires_at, excluded.expires_at)
          where (
                  select count(*) from unnest(rate_limit.hits) as h where h > (select t - span from moment)
                ) < (
                  select lim.max_hits
                    from unnest($1::text[], $2::integer[]) as lim(key, max_hits)
                   where lim.key = excluded.key
                )
         returning key`,
        [keys, maxes, windowSecs, at],
      );
      if (rows.length === keys.length) return true;
      if (rows.length > 0) throw new LimitReached();
      return false;
    });
  } catch (error) {
    if (error instanceof LimitReached) return false;
    throw error;
  }
}
