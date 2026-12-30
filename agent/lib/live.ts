import { HEARTBEAT_MS } from "#lib/mac-link.ts";

// The open windows of the web app, which hear at once that a shared chat of theirs has changed. Only
// which one: what is new in it they ask for, and get what the database lets that person see.

// ponytail: in this process's memory, like the Mac's lines (mac-link.ts), so the hub runs as one
// instance: with more, Postgres would have to carry the word between them.
const windows = new Map<string, Set<(chat: string) => void>>();

/** Whether they have the app open. One whose Mac fell asleep counts until its line is found dead. */
export const isHere = (person: string) => windows.has(person);

export function tell(people: Iterable<string>, chat: string): void {
  for (const person of people) for (const send of windows.get(person) ?? []) send(chat);
}

/** One window's line, as server-sent events. `turned` is called as they come, and as the last one goes. */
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
        windows.delete(person);
        turned();
      };
      windows.set(person, theirs.add(send));
      write(": ping\n\n");
      if (theirs.size === 1) turned();
    },
    cancel: () => close(),
  });
}
