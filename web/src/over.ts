// What lies over the page, and the key that closes the topmost of it alone.
import { useEffect, useRef } from "react";

/** Whether a menu, a question, Search or the like is there, besides `but`. One on its way out is not. */
export const isOver = (but?: Element | null): boolean =>
  [...document.querySelectorAll(":is(.popup, .dim, [data-over]):not([data-closed])")].some(
    (one) => one !== but,
  );

/**
 * Escape, while `on`, unless something lies over this too (`but` is itself) or a field took it. Looked at
 * before anything hears the key: a menu that closes by it is gone by the time it is here.
 */
export function useEscape(
  act: (event: KeyboardEvent) => void,
  on = true,
  but?: { current: Element | null },
): void {
  const now = useRef(act);
  now.current = act;
  useEffect(() => {
    if (!on) return;
    let wasOver = false;
    const before = () => {
      wasOver = isOver(but?.current);
    };
    const listen = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || wasOver) return;
      now.current(event);
    };
    addEventListener("keydown", before, true);
    addEventListener("keydown", listen);
    return () => {
      removeEventListener("keydown", before, true);
      removeEventListener("keydown", listen);
    };
  }, [on, but]);
}
