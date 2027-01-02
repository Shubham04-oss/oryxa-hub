import { randomUUID } from "node:crypto";
import type { Person } from "#lib/auth-person.ts";
import { ALIVE, HUB, join, onWord, tellAll } from "#lib/bus.ts";
import { transaction } from "#lib/db.ts";
import { HEARTBEAT_MS } from "#lib/mac-link.ts";

// The open windows of the web app, which hear at once that a shared chat of theirs has changed, at whichever process
// of the hub they are. Only which one: what is new in it they ask for, and get what the database lets that person
// see. Each line is in the memory of its process, and that it is there in the database (`open_window`).

type Window = { send: (chat: string) => void; letGo: () => void };
const windows = new Map<string, Set<Window>>();

/** More than anyone has open: each holds a line to a process. */
export const MOST_WINDOWS = 50;

/** How long they still count as here with no window left: a page that reloads is back by then. */
const AWAY_MS = 5_000;

const THEIRS = `open_window w join hub_process h on h.id = w.hub_id and ${ALIVE}`;
/**
 * Whether the person with this id, as SQL, has the app open, as SQL too. One whose Mac fell asleep counts until its
 * line is found dead.
 */
export const isHere = (person: string) =>
  `exists (select 1 from ${THEIRS} where w.person_id = ${person})`;

type News = { person: string; chat: string };
/** The word that chats of theirs have changed. */
const CHANGED = "chat";
/** How many fit in one word of the bus, which takes 8,000 bytes: each has 96. */
const MOST_TOLD = 80;

onWord<News[]>(
  CHANGED,
  (news) => {
    for (const { person, chat } of news)
      for (const window of windows.get(person) ?? []) window.send(chat);
  },
  // What they missed nobody knows. A page whose line ends opens another by itself, and then looks at everything.
  () => {
    for (const window of [...windows.values()].flatMap((theirs) => [...theirs])) window.letGo();
  },
);

/** Tells the open windows of each of these people of a chat, without waiting for it. */
export function tellEach(news: readonly News[]): void {
  for (let n = 0; n < news.length; n += MOST_TOLD)
    void tellAll(CHANGED, news.slice(n, n + MOST_TOLD));
}
export const tell = (people: Iterable<string>, chat: string) =>
  tellEach([...people].map((person) => ({ person, chat })));

/**
 * One statement that changes their windows, one after another: two that close at once would each find the other
 * open.
 */
const change = async <Row extends object>(person: Person, sql: string, values: unknown[]) => {
  const alone = `open_window ${person.personId}`;
  const [row] = await transaction(person, (query) => query<Row>(sql, values), { alone });
  return row;
};

/**
 * One window's line, as server-sent events. None when they have too many, or while this process is not there for the
 * others, as when it stops. `turned` is called as they come, and once they are gone.
 */
export async function openWindow(
  person: Person,
  turned: () => void,
): Promise<ReadableStream<Uint8Array> | "too_many" | "not_there"> {
  // One that can't be reached by the others is not on the list either, or is only about to be.
  const isThere = await join().then(
    () => true,
    () => false,
  );
  if (!isThere) return "not_there";
  const id = randomUUID();
  const opened = await change<{ there: boolean; came: boolean | null }>(
    person,
    // The process stays on the list until this is done.
    `with theirs as (select count(*) as here, count(*) filter (where not w.closed) as open
                       from ${THEIRS} where w.person_id = $2),
          me as (select id from hub_process where id = $4 for key share),
          opened as (insert into open_window (id, org_id, person_id, hub_id)
                     select $3, $1, $2, me.id from me, theirs where open < ${MOST_WINDOWS}
                     returning (select here = 0 from theirs) as came)
     select exists (select 1 from me) as there, (select came from opened) as came`,
    [person.orgId, person.personId, id, HUB],
  );
  if (!opened?.there) return "not_there";
  if (opened.came === null) return "too_many";

  /** Whoever closes their last one is away after a while. */
  const gone = async () => {
    try {
      const left = await change<{ here: boolean }>(
        person,
        // To the rest of its own statement the row is there still.
        `with closed as (delete from open_window where id = $1)
         select exists (select 1 from ${THEIRS} where w.person_id = $2 and w.id <> $1) as here`,
        [id, person.personId],
      );
      if (!left?.here) turned();
    } catch {
      // Or they would be here for as long as this process is.
      setTimeout(gone, AWAY_MS).unref();
    }
  };
  const encoder = new TextEncoder();
  let close: () => Promise<void> | undefined = () => undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          // The response went without a word.
          void close();
        }
      };
      const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS).unref();
      const window: Window = {
        send: (chat) => write(`data: ${chat}\n\n`),
        letGo() {
          // Back well within `AWAY_MS`, which some browsers would wait out, and not all of them at once.
          write(`retry: ${Math.round(500 + Math.random() * 2_500)}\n\n`);
          // What takes no words has closed itself just now.
          if (!windows.get(person.personId)?.has(window)) return;
          controller.close();
          void close();
        },
      };
      const theirs = windows.get(person.personId) ?? new Set();
      close = () => {
        clearInterval(heartbeat);
        if (!theirs.delete(window)) return;
        // While another of theirs is open here, nobody can think them away.
        if (theirs.size) return gone();
        if (windows.get(person.personId) === theirs) windows.delete(person.personId);
        setTimeout(gone, AWAY_MS).unref();
        // No more than that one counts a little longer among the most that they may have.
        return transaction(person, (query) =>
          query("update open_window set closed = true where id = $1", [id]),
        ).then(
          () => {},
          () => {},
        );
      };
      windows.set(person.personId, theirs.add(window));
      write(": ping\n\n");
      if (opened.came) turned();
    },
    cancel: () => close(),
  });
}
