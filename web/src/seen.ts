// Which chats ended a turn that the person has not looked at. The hub keeps that for all their windows
// and devices; this window knows first of what they look at here, and tells it.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Frame } from "./data/frame.ts";
import { hub } from "./data/hub.ts";
import { isLooking } from "./notify.ts";

export type Unseen = NonNullable<Frame["unseen"]>;

/** Up to when each chat was looked at here: the frame that was read before still marks it. */
let seen: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();
const listen = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
const seenNow = () => seen;
function keep(chat: string, at?: string) {
  const next = new Map(seen);
  if (at) next.set(chat, at);
  else next.delete(chat);
  seen = next;
  for (const tell of listeners) tell();
}

/** The person has looked at this chat since a turn of it ended, `at` that time of eve's. */
export function sawChat(chat: string, at: string): void {
  if ((seen.get(chat) ?? "") >= at) return;
  keep(chat, at);
  hub("PUT", `conversations/${chat}/seen`, { at }).catch(() => {
    // Still marked everywhere else, so here too: the frame's next read has it said again.
    if (seen.get(chat) === at) keep(chat);
  });
}

/** The frame's marks, without what was looked at here: the `open` chat's goes as they look at it. */
export function useUnseen(marks: Frame["unseen"], open?: string): Unseen {
  const here = useSyncExternalStore(listen, seenNow, seenNow);
  useEffect(() => {
    const mark = marks?.find(({ conversationId }) => conversationId === open);
    if (!mark) return;
    const look = () => isLooking() && sawChat(mark.conversationId, mark.at);
    look();
    // Either can come first, and only after both do they look.
    addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [marks, open]);
  return useMemo(
    () => (marks ?? []).filter((one) => (here.get(one.conversationId) ?? "") < one.at),
    [marks, here],
  );
}
