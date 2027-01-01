import { HEARTBEAT_MS } from "#lib/mac-link.ts";

// The open windows of the web app, which hear at once that a shared chat of theirs has changed. Only
// which one: what is new in it they ask for, and get what the database lets that person see.

// ponytail: in this process's memory, like the Mac's lines (mac-link.ts), so the hub runs as one
// instance: with more, Postgres would have to carry the word between them.
const windows = new Map<string, Set<(chat: string) => void>>();
/** For each person whose last window has just closed, what will count them as away. */
const leaving = new Map<string, NodeJS.Timeout>();

/** More than anyone has open: each holds a line to this process. */
export const MOST_WINDOWS = 50;

/** How long they still count as here with no window left: a page that reloads is back by then. */
const AWAY_MS = 5_000;

export const isFull = (person: string) => (windows.get(person)?.size ?? 0) >= MOST_WINDOWS;

/** Whether they have the app open. One whose Mac fell asleep counts until its line is found dead. */
export const isHere = (person: string) => windows.has(person);

export function tell(people: Iterable<string>, chat: string): void {
  for (const person of people) for (const send of windows.get(person) ?? []) send(chat);
}

/** One window's line, as server-sent events. `turned` is called as they come, and once they are gone. */
export function openWindow(person: string, turned: () => void): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let close = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          // The response went without a word.
          close();
        }
      };
      const send = (chat: string) => write(`data: ${chat}\n\n`);
      const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS).unref();
      const theirs = windows.get(person) ?? new Set();
      close = () => {
        clearInterval(heartbeat);
        if (!theirs.delete(send) || theirs.size) return;
        const away = () => {
          windows.delete(person);
          turned();
        };
        leaving.set(person, setTimeout(away, AWAY_MS).unref());
      };
      clearTimeout(leaving.get(person));
      const came = !isHere(person);
      windows.set(person, theirs.add(send));
      write(": ping\n\n");
      if (came) turned();
    },
    cancel: () => close(),
  });
}
