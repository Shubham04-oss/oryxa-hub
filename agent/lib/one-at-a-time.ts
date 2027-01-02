import { createHash, randomUUID } from "node:crypto";
// Not the global ones, which a test may stop: a lock that another test began goes on, and is given back.
import { clearInterval, clearTimeout, setInterval, setTimeout } from "node:timers";
import { isAlone, onWord, soonQuery, tellAll } from "#lib/bus.ts";
import { hubQuery } from "#lib/db.ts";

// In this process each waits for the one before it, in the order they came. The first of them then takes the key's
// row in the database (`hub_lease`) for all processes: a row and not a lock of Postgres's, which would hold one of
// the few connections for as long as eve or a model takes.

/** How long the row holds without a renewal: what a killed process had is free again so soon. */
const LEASE = "interval '15 seconds'";
const RENEW_MS = 5_000;
/** How soon one that waits tries again by itself, should the word that it is free not come. */
const AGAIN_MS = 2_000;
/** The word that a key is free, by its hash. */
const FREE = "free";

const running = new Map<string, Promise<unknown>>();
/** What wakes those that wait for another process, by the hash of their key: one for each, the first in line. */
const waiting = new Map<string, () => void>();
onWord<string>(
  FREE,
  (hash) => waiting.get(hash)?.(),
  () => {
    for (const wake of waiting.values()) wake();
  },
);

/** Takes the row, or waits until it can. Throws when the database does. */
// ponytail: between processes nobody is next in line, so one with many that wait for a key runs all of them first.
// Ours are few and short; a line in the database would be needed for a key that is never free.
async function take(hash: string, holder: string): Promise<void> {
  try {
    for (;;) {
      // Before it tries, so that a word which comes meanwhile wakes it.
      let wake = () => {};
      const woken = new Promise<void>((resolve) => {
        wake = resolve;
      });
      waiting.set(hash, wake);
      const taken = await hubQuery(
        // One that the database comes to after `hubQuery` gave up (5 seconds) takes nothing: nobody would have the key.
        `insert into hub_lease (key, holder, until) select $1, $2::uuid, now() + ${LEASE}
          where clock_timestamp() < now() + interval '4 seconds'
         on conflict (key) do update set holder = excluded.holder, until = excluded.until
          where hub_lease.until < now() returning 1`,
        [hash, holder],
      );
      if (taken.length) return;
      const again = setTimeout(wake, AGAIN_MS);
      await woken;
      clearTimeout(again);
    }
  } finally {
    waiting.delete(hash);
  }
}

/** By its kind alone: the rest of a key names people. */
const say = (key: string, error: string) =>
  console.error("lease not renewed", { type: /^[a-z]*/.exec(key)?.[0], error });

async function held<T>(key: string, next: () => Promise<T>): Promise<T> {
  if (isAlone()) return next();
  const hash = createHash("sha256").update(key).digest("hex");
  const holder = randomUUID();
  await take(hash, holder);
  let isOver = false;
  const renewal = setInterval(async () => {
    try {
      // Work that has all of the pool's connections would else lose the key that it has.
      const mine = await soonQuery(
        `update hub_lease set until = now() + ${LEASE} where key = $1 and holder = $2 returning 1`,
        [hash, holder],
      );
      // Given back while this was on its way.
      if (mine.length || isOver) return;
      // Another took it, as this process was held up for longer than the row holds.
      clearInterval(renewal);
      say(key, "LeaseLost");
    } catch (error) {
      say(key, error instanceof Error ? error.name : typeof error);
    }
  }, RENEW_MS).unref();
  try {
    return await next();
  } finally {
    isOver = true;
    clearInterval(renewal);
    // One that cannot be given back lapses.
    await hubQuery("delete from hub_lease where key = $1 and holder = $2", [hash, holder]).then(
      () => void tellAll(FREE, hash),
      () => {},
    );
  }
}

/**
 * Runs `next` once what runs under the same key is over, in whichever process of the hub. A key begins with a word
 * for its kind. A process that is held up for longer than `LEASE` may find that another went on meanwhile: what
 * would do harm then has to be a write that the database takes only while things are as they were.
 */
export async function oneAtATime<T>(key: string, next: () => Promise<T>): Promise<T> {
  const alone = () => held(key, next);
  const mine = (running.get(key) ?? Promise.resolve()).then(alone, alone);
  running.set(key, mine);
  try {
    return await mine;
  } finally {
    if (running.get(key) === mine) running.delete(key);
  }
}
