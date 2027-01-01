// What is written in a card and neither sent nor cancelled: there again when the card is, as the words of a
// message box are. Kept in this page alone and by whose it is, and signing out forgets it.
import { useMemo, useReducer } from "react";

const kept = new Map<string, unknown>();
export const forgetUnsent = (): void => kept.clear();

/** `of` names the card and the person. Gives what is in it, the way to change some of that, and to let go of it. */
export function useUnsent<T extends object>(
  of: string,
  begin: () => T,
): [now: T, change: (some: Partial<T>) => void, drop: () => void] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it begins with, once for each.
  const is = useMemo(() => ({ now: (kept.get(of) as T | undefined) ?? begin() }), [of]);
  return [
    is.now,
    (some) => {
      is.now = { ...is.now, ...some };
      kept.set(of, is.now);
      redraw();
    },
    // What the card shows stays until that is gone.
    () => void kept.delete(of),
  ];
}
