// What the hub said last of a page, shown at once when that is opened again: until it has answered anew, and
// while it is away, which the frame says. Kept in this page alone and by whose it is, so nobody sees another
// person's, and signing out forgets it.
import { useCallback } from "react";
import { type Load, useFresh } from "./ui.tsx";

const kept = new Map<string, { person: string; data: unknown }>();
export const forgetLast = (): void => kept.clear();

/** `useFresh` for one page, which `what` names. `read` has to be the same at every draw. */
export function useLast<T>(
  what: string,
  person: string,
  read: () => Promise<T>,
): [Load<T>, () => void, () => void] {
  const noted = useCallback(async () => {
    const data = await read();
    kept.set(what, { person, data });
    return data;
  }, [what, person, read]);
  const [load, retry, refresh] = useFresh(noted);
  const last = kept.get(what);
  const isWaiting = load.state === "loading" || load.state === "unreachable";
  if (!isWaiting || last?.person !== person) return [load, retry, refresh];
  return [{ state: "ready", data: last.data as T }, retry, refresh];
}
