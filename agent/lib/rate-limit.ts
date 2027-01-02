import { createHmac, hkdfSync } from "node:crypto";
import { transaction } from "#lib/db.ts";

const nobody = { orgId: null, personId: null } as const;

/** At most 3 of the 10 shared pool connections run rate-limit checks at once. */
const MOST_DB = 3;
/** Past this short line, shed overflow as refused (`slow_down`) rather than stall signed-in queries. */
const MOST_WAITING = 12;
/** Cap row-lock wait on hot keys (like `auth:start:all`) inside the limiter's transaction alone. */
const LOCK_TIMEOUT_MS = 2_000;
/** How long a refused caller key is remembered in this process without hitting Postgres. */
const REFUSED_MS = 5_000;
/** Upper bound on remembered refused caller keys in this process. */
const MAX_REFUSED = 10_000;

let inDb = 0;
const waitingDb: (() => void)[] = [];
/** Refused caller keys only (HMAC hex -> valid window); can only refuse, never allow. */
const refused = new Map<string, { from: number; until: number }>();

/** Sentinel error used to roll back a partial multi-key update when another key hit its limit. */
class LimitReached extends Error {}

/** One rate-limit bucket; `remember: true` marks a per-caller key eligible for brief refusal caching. */
export type RateLimit = readonly [key: string, max: number, remember?: boolean];

/** Derives a dedicated HMAC key from the session secret so keys in Postgres cannot be reversed. */
export function rateLimitKey(secret: string): Uint8Array {
  if (!secret) throw new Error("a session secret is required for rate limit keys");
  return new Uint8Array(hkdfSync("sha256", secret, "", "oryxa-hub rate limits", 32));
}

export const hashRateLimitKey = (hmacKey: Uint8Array, raw: string) =>
  createHmac("sha256", hmacKey).update(raw).digest("hex");

function rememberRefused(key: string, from: number, until: number): void {
  if (until <= from) return;
  if (refused.size >= MAX_REFUSED && !refused.has(key)) {
    for (const [k, entry] of refused) {
      if (from >= entry.until) refused.delete(k);
    }
    if (refused.size >= MAX_REFUSED) {
      const oldest = refused.keys().next().value;
      if (oldest !== undefined) refused.delete(oldest);
    }
  }
  refused.set(key, { from, until });
}

/** Acquires one of the limiter's `MOST_DB` slots, or returns `false` immediately if the line is full. */
async function enterDbSlot(): Promise<boolean> {
  if (inDb < MOST_DB) {
    inDb++;
    return true;
  }
  if (waitingDb.length >= MOST_WAITING) return false;
  await new Promise<void>((resolve) => waitingDb.push(resolve));
  return true;
}

function leaveDbSlot(): void {
  const next = waitingDb.shift();
  if (next) next();
  else inDb--;
}

/**
 * Counts one hit against each `[key, max]` over a sliding `windowMs` in Postgres, atomically.
 * Keys are HMAC-SHA256 digests keyed from the session secret; expired rows are pruned inline.
 * Uses at most 3 DB connections, sheds overflow as refused, remembers recently refused caller keys
 * for up to 5 seconds (never longer than the window), and throws if Postgres cannot be reached.
 */
export async function takeRateLimit(
  limits: readonly RateLimit[],
  windowMs: number,
  options: { hmacKey: Uint8Array; now?: () => number },
): Promise<boolean> {
  if (limits.length === 0) return true;
  const byHash = new Map<string, number>();
  const rememberKeys = new Set<string>();
  for (const [raw, max, remember] of limits) {
    if (max <= 0) return false;
    const hashed = hashRateLimitKey(options.hmacKey, raw);
    const prev = byHash.get(hashed);
    byHash.set(hashed, prev === undefined ? max : Math.min(prev, max));
    if (remember) rememberKeys.add(hashed);
  }

  // Negative cache check before touching the DB pool: can only refuse, never allow.
  const t = options.now ? options.now() : Date.now();
  for (const key of rememberKeys) {
    const entry = refused.get(key);
    if (!entry) continue;
    if (t >= entry.from && t < entry.until) return false;
    if (t >= entry.until) refused.delete(key);
  }

  // Ascending key order prevents deadlocks when concurrent transactions share keys.
  const sorted = [...byHash.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const keys = sorted.map(([key]) => key);
  const maxes = sorted.map(([, max]) => max);
  const windowSecs = windowMs / 1000;
  const at = options.now ? new Date(t) : null;

  if (!(await enterDbSlot())) return false;
  try {
    return await transaction(
      nobody,
      async (query) => {
        const rows = await query<{ key: string; ok: boolean; wait_ms: string }>(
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
             ),
             blocked as (
               select lim.key,
                      greatest(0, floor(extract(epoch from (min(h) + moment.span - moment.t)) * 1000))::bigint as wait_ms
                 from unnest($1::text[], $2::integer[]) as lim(key, max_hits),
                      moment,
                      rate_limit rl,
                      lateral unnest(rl.hits) as h
                where rl.key = lim.key
                  and h > moment.t - moment.span
                group by lim.key, lim.max_hits, moment.span, moment.t
               having count(*) >= lim.max_hits
             ),
             written as (
               insert into rate_limit (key, hits, expires_at)
               select wanted.key, array[moment.t], moment.t + moment.span
                 from unnest($1::text[], $2::integer[]) as wanted(key, max_hits), moment
                where not exists (select 1 from blocked)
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
               returning key
             )
           select key, true as ok, 0::bigint as wait_ms from written
           union all
           select key, false as ok, wait_ms from blocked`,
          [keys, maxes, windowSecs, at],
        );
        let written = 0;
        for (const row of rows) {
          if (row.ok) {
            written++;
          } else if (rememberKeys.has(row.key)) {
            const holdMs = Math.min(REFUSED_MS, Number(row.wait_ms));
            if (holdMs > 0) rememberRefused(row.key, t, t + holdMs);
          }
        }
        if (written === keys.length) return true;
        if (written > 0) throw new LimitReached();
        return false;
      },
      { lockTimeoutMs: LOCK_TIMEOUT_MS },
    );
  } catch (error) {
    if (error instanceof LimitReached) return false;
    // lock_timeout (55P03) on a hot row counts as refused rather than stalling callers.
    if ((error as { code?: string } | null)?.code === "55P03") return false;
    throw error;
  } finally {
    leaveDbSlot();
  }
}
