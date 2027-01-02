// The hourly look at a person's connected apps (docs/design.md, section 8): when one is due, what came since the
// last, and, if any of it matters to them, a run of their main agent about all of it (`beginLook`, job.ts).
// Nothing of what an app said is kept or logged here.
import { APP_NAMES } from "#lib/apps.ts";
import type { Person } from "#lib/auth-person.ts";
import { type ComposioSettings, composio, composioFromEnv } from "#lib/composio.ts";
import { LIVE } from "#lib/connections.ts";
import { transaction } from "#lib/db.ts";
import { type GeminiSettings, geminiFromEnv } from "#lib/gemini.ts";
import { beginLook, IN_THE_WAY } from "#lib/job.ts";
import { briefOf, newestFirst } from "#lib/look-brief.ts";
import { takesLooks } from "#lib/mac-link.ts";
import { isFree } from "#lib/main-chat.ts";
import { type Item, sortOut, type Whose } from "#lib/matters.ts";
import { pickList, type Watch, whatsNew } from "#lib/new-on-list.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import { isInQuietHours } from "#lib/scheduler.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** What came while nobody looked is told up to so long after: older things are no news. */
const MOST_BACK_MS = 3 * 24 * HOUR_MS;
const APPS_AT_ONCE = 5;
/** Gemini is asked of each thing by itself, ten at a time. */
const MOST_JUDGED = 200;

/** All that says whether a look is due, but for whether the main chat is free. */
export type Facts = {
  /** They have not turned it off. */
  looks: boolean;
  /** Their main agent is off. */
  paused: boolean;
  /** A look goes on, or what came of one is about to be told. */
  open: boolean;
  /** When the app that was read longest ago was read, null when none has a list. */
  oldest: Date | null;
  /** When the hub last tried. */
  tried: Date | undefined;
  zone: string | null;
  quietStart: string | null;
  quietEnd: string | null;
};

export const isDue = (facts: Facts, now: Date): boolean => {
  const isHourAgo = (then: Date) => now.getTime() - then.getTime() >= HOUR_MS;
  return (
    facts.looks &&
    !facts.paused &&
    !facts.open &&
    facts.oldest !== null &&
    isHourAgo(facts.oldest) &&
    (!facts.tried || isHourAgo(facts.tried)) &&
    !isInQuietHours(now, facts.zone, facts.quietStart, facts.quietEnd)
  );
};

/** When each person's apps were last tried. After a restart the hub simply looks again. */
const tried = new Map<string, Date>();

const WATCHED = `${LIVE} and app = any($2) and watch is distinct from '{}'::jsonb`;
type Row = {
  id: string;
  app: string;
  session: string;
  watch: Watch | null;
  seen: string[] | null;
  lookedAt: Date;
};

/** Nothing for one who has left the team, or has no main chat yet. */
const factsOf = (person: Person) =>
  transaction(person, async (query) => {
    const [row] = await query<Omit<Facts, "tried"> & Whose & { main: string | null }>(
      `select coalesce(pr.looks, true) as looks, p.time_zone as zone,
              to_char(pr.quiet_start, 'HH24:MI') as "quietStart",
              to_char(pr.quiet_end, 'HH24:MI') as "quietEnd",
              p.title as "jobTitle", coalesce(pr.matters, '') as note,
              coalesce((select paused_at is not null from agent
                         where kind = 'main' and removed_at is null), false) as paused,
              exists (select 1 from job where look and ${IN_THE_WAY}) as open,
              (select min(looked_at) from connection where ${WATCHED}) as oldest,
              (select id from conversation where main) as main
         from person p left join profile pr on pr.person_id = p.id
        where p.id = $1 and p.removed_at is null`,
      [person.personId, APP_NAMES],
    );
    return row;
  });

type Settings = { apps: ComposioSettings; gemini: GeminiSettings };
/** Of an app that was read: its row, and what came. */
type Came = { row: Row } & Awaited<ReturnType<typeof whatsNew>>;

/** What is new in one app, or nothing when it has no list, or gave none. The first look picks which list. */
async function readApp(
  person: Person,
  row: Row,
  { apps, gemini }: Settings,
  email: string | undefined,
  at: Date,
): Promise<Came | undefined> {
  const api = composio(apps);
  const run = (tool: string, input: object) => api.runTool(row.session, tool, input);
  let { watch } = row;
  if (!watch) {
    watch = await pickList(gemini, run, row.app, await api.listTools(row.app), at);
    await transaction(person, (query) =>
      query("update connection set watch = $2, updated_at = now() where id = $1", [
        row.id,
        watch ?? {},
      ]),
    );
    if (!watch) return undefined;
  }
  const most = new Date(at.getTime() - MOST_BACK_MS);
  const isLong = row.lookedAt < most;
  const lookedAt = isLong ? most : row.lookedAt;
  const came = await whatsNew(run, watch, { app: row.app, seen: row.seen, lookedAt, email }, at);
  if (!came.listed) return undefined;
  // Few apps can be asked since when. Of the others' things those that say it themselves are left out.
  const items = isLong ? came.items.filter((item) => new Date(item.at) >= most) : came.items;
  return { row, ...came, items };
}

/** One of each app in turn, the newest first, so that a busy one leaves room for the others. */
function inTurn(came: readonly Came[]): Item[] {
  const sorted = came.map(({ items }) => items.toSorted(newestFirst));
  const most = Math.max(0, ...sorted.map(({ length }) => length));
  return Array.from({ length: most }, (_, n) => sorted.flatMap((items) => items[n] ?? [])).flat();
}

/** Reads all their apps, and begins a run when anything that came matters. */
async function look(
  person: Person,
  settings: Settings,
  whose: Whose,
  email: string | undefined,
  at: Date,
) {
  const rows = await transaction(person, (query) =>
    query<Row>(
      `select id, app, session_id as session, watch, seen, looked_at as "lookedAt"
         from connection where ${WATCHED} and person_id = $1 order by app`,
      [person.personId, APP_NAMES],
    ),
  );
  const came: Came[] = [];
  for (let next = 0; next < rows.length; next += APPS_AT_ONCE) {
    const some = rows.slice(next, next + APPS_AT_ONCE);
    const read = await Promise.all(
      some.map((row) =>
        // One that cannot be read holds up no other, and is asked for the same hour again.
        readApp(person, row, settings, email, at).catch((error) => failed(person, error, row.id)),
      ),
    );
    came.push(...read.filter((one) => one !== undefined));
  }
  const items = inTurn(came);
  const judged = items.slice(0, MOST_JUDGED);
  const left = new Set(items.slice(MOST_JUDGED).map(({ app }) => app));
  const unread = came
    .filter(({ row, more }) => more || left.has(row.app))
    .map(({ row }) => row.app);
  const sorted = await sortOut(settings.gemini, judged, whose);
  const numbers = {
    ...{ apps: rows.length, read: came.length, came: items.length },
    ...{ kept: sorted.kept.length, tokens: sorted.tokens },
  };
  console.log("apps looked at", { person: person.personId, ...numbers });
  if (sorted.kept.length) {
    const read = came.map(({ row, seen }) => ({ id: row.id, seen }));
    await beginLook(person, briefOf(sorted, unread), read, at);
    return;
  }
  await transaction(person, async (query) => {
    for (const { row, seen } of came)
      await query(
        "update connection set looked_at = $2, seen = $3, updated_at = now() where id = $1",
        [row.id, at, seen],
      );
  });
}

/** Ids and kinds only. */
function failed(person: Person, error: unknown, connection?: string): undefined {
  const name = error instanceof Error ? error.name : typeof error;
  console.error("apps not looked at", { person: person.personId, connection, error: name });
}

/** Looks at a person's apps if that is due. `email` is their own address. Never throws. */
export const lookIfDue = (person: Person, settings: Settings, email?: string, at = new Date()) =>
  oneAtATime(`look ${person.personId}`, async () => {
    try {
      const facts = await factsOf(person);
      if (!facts?.main) return;
      if (!isDue({ ...facts, tried: tried.get(person.personId) }, at)) return;
      // Nothing can be said there now. What came meanwhile is in the next look.
      if (!(await isFree(person, facts.main))) return;
      tried.set(person.personId, at);
      await look(person, settings, facts, email, at);
    } catch (error) {
      failed(person, error);
    }
  });

/** One clock for each person: that of their newest line. */
const clocks = new Map<string, NodeJS.Timeout>();

/**
 * Looks every minute whether a look is due, for as long as an app that can take one is on the person's line
 * (`openMacLink`, hub-routes.ts). Only where the hub has both Composio's key and Gemini's.
 */
// ponytail: in memory, as the line is: both are of the one hub that serves everyone.
export function watchApps(person: Person, email?: string) {
  const apps = composioFromEnv();
  const gemini = geminiFromEnv();
  const { personId } = person;
  clearInterval(clocks.get(personId));
  clocks.delete(personId);
  if (!apps || !gemini) return;
  const clock = setInterval(() => {
    if (takesLooks(person)) return void lookIfDue(person, { apps, gemini }, email);
    clearInterval(clock);
    if (clocks.get(personId) === clock) clocks.delete(personId);
  }, MINUTE_MS).unref();
  clocks.set(personId, clock);
}
