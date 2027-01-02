// What makes several processes of the hub act as one: a word from one of them to all, and which of them are alive
// (docs/design.md, section 2). Postgres carries both, over one connection of each process's own.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { hubQuery, type Query } from "#lib/db.ts";

const CHANNEL = "hub";
/** What a word of Postgres's holds at most, in bytes. */
const MOST_BYTES = 7_999;
const BEAT_MS = 10_000;
/**
 * As SQL: whether the process `h` (`hub_process`) is alive. What hangs on a dead one goes with its row. `app_working`
 * (0030) has it too.
 */
export const ALIVE = "h.seen_at > now() - interval '30 seconds'";
/** How long after one is gone the others look again: whoever was there has come to another by then. */
const MOVED_MS = 5_000;
const AGAIN_MS = 1_000;
/** How long the connection may take to answer, or it is taken for dead. */
const ANSWER_MS = 5_000;
/** The word that a process is gone. */
const GONE = "gone";
/** The word that there were some which the others were not told. */
const MISSED = "missed";
/** How long a word that could not be sent is tried again. */
const LATE_MS = 60_000;

type Ear = { kind: string; hear: (body: never) => void; missed?: () => void };
/** eve loads `agent/instrumentation/` apart from the agent, with a copy of this module: what both share. */
type Shared = {
  /** This process, as `hub_process` has it. */
  id: string;
  ears: Ear[];
  /** The connection, while it is there. */
  line?: pg.Client;
  beats?: NodeJS.Timeout;
  joining?: Promise<void>;
  /** When all look again, as another process is gone. */
  looking?: NodeJS.Timeout;
  /** The words that could not be sent to the others yet. */
  late?: string[];
  isDown?: boolean;
  hasLeft?: boolean;
};
/** Not in the types of `pg`. */
type Held = pg.Client & { ref: () => void; unref: () => void };
const SHARED = Symbol.for("oryxa.hub.bus");
const onProcess = globalThis as { [SHARED]?: Shared };
onProcess[SHARED] ??= {
  id: randomUUID(),
  ears: [
    { kind: GONE, hear: oneIsGone },
    { kind: MISSED, hear: someMissed },
  ],
};
const shared = onProcess[SHARED];
export const HUB = shared.id;

/** Without a database, as in some tests, there is this process alone. */
export const isAlone = () => !process.env.HUB_DATABASE_URL;

/** Outside of the turn or the request that happens to be the first to need the connection. */
const outside = AsyncLocalStorage.snapshot();
const nameOf = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/** One that fails to hear keeps nobody else from it, and never ends the connection. */
function heard(type: string | undefined, hears: () => void) {
  try {
    hears();
  } catch (error) {
    console.error("word not heard", { type, error: nameOf(error) });
  }
}
const hear = (word: string) =>
  heard(undefined, () => {
    const [kind, body] = JSON.parse(word) as [string, never];
    for (const ear of shared.ears) if (ear.kind === kind) heard(kind, () => ear.hear(body));
  });
const lookAgain = () => {
  for (const { kind, missed } of shared.ears) heard(kind, () => missed?.());
};
/** Of several at once, all look again once. */
function oneIsGone() {
  clearTimeout(shared.looking);
  shared.looking = setTimeout(async () => {
    // It may have been this one, which was only too busy to say that it is there: first it is on the list again.
    if (shared.line) await beat(shared.line, false).catch(() => {});
    lookAgain();
  }, MOVED_MS).unref();
}

/** This one heard its own words as it said them. */
function someMissed(from: string) {
  if (from !== HUB) lookAgain();
}

/**
 * Hears each word of this kind, this process's own too. One may come twice. `missed` is for when some may not have
 * come, and what this process had on `hub_process` may be gone: its connection was lost, or another process died.
 */
export function onWord<Body>(kind: string, hear: (body: Body) => void, missed?: () => void): void {
  shared.ears.push({ kind, hear, missed });
}

const send = (words: readonly string[]) =>
  hubQuery(`select pg_notify('${CHANNEL}', word) from unnest($1::text[]) word`, [words]);

/** Tries again until the others have it. After `LATE_MS` they hear only that they missed some, and look again. */
function sendLater(word: string) {
  if (shared.late) return void shared.late.push(word);
  const late = [word];
  shared.late = late;
  const since = Date.now();
  const again = async () => {
    if (Date.now() - since > LATE_MS) late.splice(0, late.length, JSON.stringify([MISSED, HUB]));
    const words = [...late];
    await send(words).then(
      () => late.splice(0, words.length),
      () => {},
    );
    if (late.length) setTimeout(again, AGAIN_MS).unref();
    else shared.late = undefined;
  };
  setTimeout(again, AGAIN_MS).unref();
}

/**
 * Tells every process of the hub, this one too. Ids and numbers only, never what anybody said, and less than
 * 8,000 bytes. Throws only for one that is too long: one that could not be sent is heard here all the same, and by
 * the others later.
 */
export async function tellAll(kind: string, body: unknown): Promise<void> {
  const word = JSON.stringify([kind, body]);
  if (Buffer.byteLength(word) > MOST_BYTES) throw new Error(`a word "${kind}" is too long`);
  const { line } = shared;
  if (!line) hear(word);
  if (isAlone()) return;
  try {
    await send([word]);
  } catch (error) {
    if (line) hear(word);
    sendLater(word);
    console.error("other hubs not told", { type: kind, error: nameOf(error) });
  }
}

/**
 * `hubQuery` for what may not wait behind work for a connection of the pool: over the one that this process hears
 * by, and over the pool while that is away. One that gets no answer there runs again, so twice has to be as once.
 */
export const soonQuery: Query = async (text, values = []) => {
  const { line } = shared;
  const answer = await line?.query(text, [...values]).catch(() => undefined);
  return answer ? answer.rows : hubQuery(text, values);
};

/** Says that this process is alive and, if it `clears`, takes the rows of the dead away. */
const beat = (line: pg.Client, clears: boolean) =>
  line.query(
    `with dead as (
       delete from hub_process where id in (
         select h.id from hub_process h where $3 and h.id <> $1 and not (${ALIVE})
            for update skip locked)
       returning id
     ), me as (
       insert into hub_process (id) values ($1) on conflict (id) do update set seen_at = now()
     )
     select pg_notify('${CHANNEL}', $2) where exists (select 1 from dead)`,
    [HUB, JSON.stringify([GONE, null]), clears],
  );

async function connect(): Promise<void> {
  const { default: pg } = await import("pg");
  const line = new pg.Client({
    connectionString: process.env.HUB_DATABASE_URL,
    connectionTimeoutMillis: ANSWER_MS,
    query_timeout: ANSWER_MS,
    // What is asked at once goes out at once. One that gets no answer ends the connection, and so all of it.
    pipeline: true,
    keepAlive: true,
  });
  // Both `error` and `end` tell of one loss, and unheard, `error` would end the process.
  const lost = (error?: unknown) => {
    if (shared.line !== line) return;
    shared.line = undefined;
    clearInterval(shared.beats);
    void line.end().catch(() => {});
    again(error);
  };
  line.on("error", lost);
  line.on("end", () => lost());
  line.on("notification", ({ payload = "" }) => hear(payload));
  try {
    await line.connect();
    await line.query(`listen ${CHANNEL}`);
    // After the database was away, the others are only about to say that they are there.
    await beat(line, false);
  } catch (error) {
    void line.end().catch(() => {});
    again(error);
    throw error;
  }
  // Like an idle pool, it never keeps a script or a test alive.
  (line as Held).unref();
  shared.line = line;
  shared.isDown = false;
  shared.beats = setInterval(() => void beat(line, true).catch(lost), BEAT_MS).unref();
  lookAgain();
}

function again(error: unknown) {
  if (shared.hasLeft) return;
  // Once for each time that it is away.
  if (!shared.isDown) console.error("other hubs not heard", { error: nameOf(error) });
  shared.isDown = true;
  setTimeout(() => void join().catch(() => {}), AGAIN_MS).unref();
}

/** Is there for the others, and hears them, from now until `leave`. Comes back by itself, also after it throws. */
export async function join(): Promise<void> {
  if (shared.line || shared.hasLeft || isAlone()) return;
  shared.joining ??= outside(connect).finally(() => {
    shared.joining = undefined;
  });
  await shared.joining;
}

/** As the process stops in order. */
export async function leave(): Promise<void> {
  shared.hasLeft = true;
  // One that is only coming puts itself on the list yet.
  await shared.joining?.catch(() => {});
  const { line } = shared;
  shared.line = undefined;
  // A beat after this would put it on the list again.
  clearInterval(shared.beats);
  if (!line) return;
  // The process stays until this is done.
  (line as Held).ref();
  try {
    await line.query(
      `with me as (delete from hub_process where id = $1 returning id)
       select pg_notify('${CHANNEL}', $2) from me`,
      [HUB, JSON.stringify([GONE, null])],
    );
    await line.end();
  } catch {
    // The others find it dead.
  }
}
