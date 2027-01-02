// What a person and their agents said to each other, for the search (docs/design.md, section 8). eve owns
// every conversation, encrypted, so the hub keeps a copy of the words alone. agent/hooks/said.ts brings what is
// new, and `readOld` what was said before the hub kept any.
import { data, deliveries, parts, type SessionView } from "eve/events";
import { MAIN } from "#lib/agents.ts";
import type { Person } from "#lib/auth-person.ts";
import { plain, unfenced } from "#lib/brief.ts";
import { transaction } from "#lib/db.ts";
import { kept } from "#lib/inbox.ts";
import { beforeSleep, isFromOthers, saysAsleep } from "#lib/mac-model.ts";
import { IS_SAID_BRIEF, IS_THEIRS, SHOWN } from "#lib/newest-line.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import { hubSession } from "#lib/scheduler.ts";
import { FROM_HUB, FROM_SCHEDULE, STOPPED, TAKEN_BACK, UNREAD, viewOf } from "#lib/session-view.ts";

/** How much of one message is kept. ponytail: what a longer one says after that is not found. */
const MOST_CHARS = 20_000;
/** What stands before most of what the hub writes, and shows as nothing. */
const MARK = "\u2063";

/** Whether the hub wrote it, or an agent to another, where a message of the person's could stand. */
const isHubs = (text: string) =>
  text.startsWith(MARK) ||
  isFromOthers(text) ||
  [FROM_SCHEDULE, FROM_HUB, STOPPED, UNREAD].some((from) => text.startsWith(from));

/** Its lines that say something, each as it reads and not as it is written. */
function linesOf(text: string, byAgent: boolean): string {
  const lines = kept(text.slice(0, MOST_CHARS)).split("\n");
  return (byAgent ? unfenced(lines) : lines)
    .map((line) => (byAgent ? plain(line) : line).replace(/[\s\p{Cc}\u2063]+/gu, " ").trim())
    .filter(Boolean)
    .join("\n");
}

// Letters that Unicode does not take for another with an accent.
const LETTERS: Record<string, string> = {
  ...{ ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ħ: "h", ı: "i", ς: "σ" },
};
/** In small letters and without accents. The signs of other scripts stay: in Hindi they are the vowels. */
export const folded = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[ßæœøłđðþħıς]/g, (letter) => LETTERS[letter] ?? letter);

type Line = { id: string; byAgent: boolean; text: string; at: string };

/**
 * What was said in a session, or in one turn of it: the person's own messages and what the agent wrote to
 * them, as the chat shows it. Not what tools did, nor what the hub or a clock sent in their place, nor what
 * they took back before anybody read it.
 */
// ponytail: what a card asked, and the answer given on it, is not among it: it is found in the Inbox.
export function linesIn(view: SessionView, turnId?: string): Line[] {
  const only = turnId ? { turnId } : {};
  const takenBack = new Set(data(view, { kind: TAKEN_BACK, ...only }).map((one) => one.turnId));
  const theirs = deliveries(view, only).flatMap((one) => {
    const { deliveryId: id, turnId, parts = [], source, startedAt: at } = one;
    const isClocks = source && "scheduleId" in source && source.scheduleId !== undefined;
    if (!turnId || !at || isClocks || takenBack.has(turnId)) return [];
    const words = parts.flatMap((part) =>
      part.kind === "text" && !isHubs(part.text) ? part.text : [],
    );
    return { id, byAgent: false, text: linesOf(words.join("\n"), false), at };
  });
  const agents = parts(view, { kind: "text", ...only }).flatMap((one) => {
    const { partId: id, turnId, value, endedAt, startedAt } = one;
    const at = endedAt ?? startedAt;
    // What eve sums a long chat up to is no turn's.
    if (!turnId || !at || typeof value !== "string") return [];
    const words = saysAsleep(value) ? beforeSleep(value) : value;
    return { id, byAgent: true, text: linesOf(words, true), at };
  });
  return [...theirs, ...agents].filter(({ text }) => text);
}

/**
 * Keeps what was said in a session of theirs, each message once however often it comes, and with it that all
 * of the chat `whole` was read. False for somebody who is not in the team: what was theirs is deleted.
 */
export const keepSaid = (person: Person, session: string, lines: readonly Line[], whole?: string) =>
  transaction(person, async (query) => {
    // Held, so nothing is written after their removal has deleted it all.
    const [here] = await query(
      "select 1 from person where id = $1 and removed_at is null for share",
      [person.personId],
    );
    if (!here) return false;
    await query(
      `insert into said (org_id, person_id, session_id, id, by_agent, text, folded, said_at)
       select $1, $2, $3, line.*
         from unnest($4::text[], $5::boolean[], $6::text[], $7::text[], $8::timestamptz[]) as line
       on conflict (person_id, session_id, id) do nothing`,
      [
        ...[person.orgId, person.personId, session],
        lines.map(({ id }) => id),
        lines.map(({ byAgent }) => byAgent),
        lines.map(({ text }) => text),
        lines.map(({ text }) => folded(text)),
        lines.map(({ at }) => at),
      ],
    );
    if (whole) await query("update conversation set said_kept = true where id = $1", [whole]);
    return true;
  });

/** How many chats one pass reads. */
const MOST_READ = 50;
/** Whose old chats are being read. */
const reading = new Set<string>();
/** How long a chat waits that could not be read whole, such as while eve was away. */
const AGAIN_MS = 10 * 60_000;
/** Those chats, by their session, with when that was, and the sessions of theirs that were read all the same. */
// ponytail: in memory, so after a restart such a chat is read again from its beginning.
const unread = new Map<string, number>();
const had = new Set<string>();

/** How many people's old chats this process reads at once, so backfill never crowds out turns. */
const MOST_READING = 2;
let activeReads = 0;
const waitingReads: (() => void)[] = [];

/** Runs `work` once one of this process's `MOST_READING` slots is free. */
async function withReadSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeReads < MOST_READING) activeReads++;
  else await new Promise<void>((resolve) => waitingReads.push(resolve));
  try {
    return await work();
  } finally {
    const next = waitingReads.shift();
    if (next) next();
    else activeReads--;
  }
}

/**
 * Reads the chats of theirs that were never read for the search, the newest first and some at a time: from
 * before the hub kept what was said, or from before they came back to the team. Reads one chat at a time per
 * person and at most two at once in a process, so it never holds up those who are being answered.
 */
export async function readOld(person: Person): Promise<void> {
  if (reading.has(person.personId)) return;
  reading.add(person.personId);
  try {
    for (let n = 0; n < MOST_READ; n++)
      if (
        !(await oneAtATime(`old chats:${person.personId}`, () =>
          withReadSlot(() => readNext(person)),
        ))
      )
        return;
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    console.error("old chats not read", { error: name });
  } finally {
    reading.delete(person.personId);
  }
}

/** Reads the next one, if there is any. */
async function readNext(person: Person): Promise<boolean> {
  const now = Date.now();
  const waiting = [...unread].flatMap(([session, at]) => (now - at < AGAIN_MS ? session : []));
  const [chat] = await transaction(person, (query) =>
    query<{ id: string; session: string; past: string[] }>(
      `select id, session_id as session, past_sessions as past from conversation
        where session_id is not null and not said_kept and session_id <> all ($1)
        order by last_active_at desc limit 1`,
      [waiting],
    ),
  );
  if (!chat) return false;
  const sessions = chat.past.concat(chat.session);
  const read: string[] = [];
  let isWhole = true;
  for (const session of sessions.filter((one) => !had.has(one))) {
    let lines: Line[];
    try {
      lines = linesIn(await viewOf(await hubSession(session)));
    } catch (error) {
      const name = error instanceof Error ? error.name : typeof error;
      console.error("old chat not read", { session, error: name });
      // One that eve has no more is nothing to wait for.
      if (name !== "WorkflowRunNotFoundError") isWhole = false;
      continue;
    }
    if (!(await keepSaid(person, session, lines))) return false;
    read.push(session);
  }
  if (isWhole) {
    for (const session of sessions) had.delete(session);
    return keepSaid(person, chat.session, [], chat.id);
  }
  unread.set(chat.session, now);
  for (const session of read) had.add(session);
  // What kept this one from being read may keep the next ones too: they wait for the next pass.
  return false;
}

/** How many are found, and how long the hub looks for them: then it answers with what it has. */
const MOST_FOUND = 20;
const LOOKS_MS = 600;
/** How many messages it looks at to begin with, and twice as many each time while that goes quickly. */
const FIRST_SLICE = 500;
const QUICK_MS = 40;
/** How much of a line stands before the words. */
const BEFORE = 40;

/** What they look for: each of its words, which one message has to have. None for less than two letters. */
export function wordsOf(q: string): string[] {
  const asked = q.trim().slice(0, 200);
  return [...asked].length < 2 ? [] : folded(asked).split(/\s+/).filter(Boolean).slice(0, 10);
}

/** The line of it that has the most of the words, cut around the first of them. */
export function lineWith(text: string, words: readonly string[]): string {
  let [best, most, first] = ["", 0, 0];
  for (const line of text.split("\n")) {
    const plain = folded(line);
    const places = words.map((word) => plain.indexOf(word)).filter((at) => at >= 0);
    if (places.length > most) [best, most, first] = [line, places.length, Math.min(...places)];
  }
  // A letter may take more or fewer places once it is folded.
  let at = 0;
  let passed = 0;
  for (const letter of best) {
    if (passed >= first) break;
    passed += folded(letter).length;
    at += letter.length;
  }
  const space = best.indexOf(" ", at - BEFORE);
  const from = at <= BEFORE ? 0 : space >= 0 && space < at ? space + 1 : at - BEFORE;
  const shown = best
    .slice(from, from + SHOWN)
    // Half of a character that takes two places.
    .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
  return `${from ? "…" : ""}${shown}${from + SHOWN < best.length ? "…" : ""}`;
}

type Place = [at: string, session: string, id: string];
type Found = {
  conversationId: string;
  title: string;
  agent: string;
  who: "you" | "agent";
  text: string;
  at: string;
};

/**
 * What was said in the person's own chats with these words in it, the newest first. Row-level security shows
 * their own alone. Not in a brief's own chat once the main one has it too.
 */
export async function search(person: Person, q: string, signal?: AbortSignal): Promise<Found[]> {
  const words = wordsOf(q);
  if (!words.length) return [];
  const like = words.map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
  const found: Found[] = [];
  const until = Date.now() + LOOKS_MS;
  let size = FIRST_SLICE;
  let from: Place | undefined = ["infinity", "", ""];
  // A slice at a time, each by itself: one long look would hold one of the few connections all the while.
  while (from && found.length < MOST_FOUND && Date.now() < until && !signal?.aborted) {
    const began = Date.now();
    const place: Place = from;
    const [end, rows] = await transaction(person, async (query) => {
      const [end] = await query<{ at: string; session: string; id: string }>(
        `select said_at::text as at, session_id as session, id from said
          where (said_at, session_id, id) < ($1, $2, $3)
          order by said_at desc, session_id desc, id desc offset $4 limit 1`,
        [...place, size - 1],
      );
      const rows = await query<Omit<Found, "at"> & { at: Date }>(
        `select c.id as "conversationId", c.title, coalesce(c.agent_id, ${MAIN}) as agent,
                case when s.by_agent then 'agent' else 'you' end as who, s.text, s.said_at as at
           from said s cross join lateral (
             select id, title, agent_id, session_id from conversation
              where session_id = s.session_id or (main and s.session_id = any (past_sessions))
              limit 1) c
          where (s.said_at, s.session_id, s.id) < ($1, $2, $3)
            and (s.said_at, s.session_id, s.id) >= ($4, $5, $6)
            and s.folded like all ($7)
            and ${IS_THEIRS}
            and not ${IS_SAID_BRIEF}
          order by s.said_at desc, s.session_id desc, s.id desc limit $8`,
        [
          ...place,
          ...(end ? [end.at, end.session, end.id] : ["-infinity", "", ""]),
          ...[like, MOST_FOUND - found.length],
        ],
      );
      return [end, rows] as const;
    });
    for (const { text, at, ...row } of rows)
      found.push({ ...row, text: lineWith(text, words), at: at.toISOString() });
    from = end && [end.at, end.session, end.id];
    if (Date.now() - began < QUICK_MS) size *= 2;
  }
  return found;
}
