// What lies over the page, and the key that closes the topmost of it alone.
import { useEffect, useRef } from "react";

const all = () => [
  ...document.querySelectorAll(":is(.popup, .dim, [data-over]):not([data-closed])"),
];

/** Whether a menu, a question, Search or the like is there, besides `but`. One on its way out is not. */
export const isOver = (but?: Element | null): boolean => all().some((one) => one !== but);

/**
 * ⌘W while something lies over the page: the topmost goes, by its own Escape, and no tab or window under it.
 * False where nothing does, and for Settings and Search, which hear it themselves (`oryxa-hub:close-tab`).
 */
export function shutTop(): boolean {
  const top = all().at(-1);
  if (!top || top.matches(".settings, .find-veil")) return false;
  const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(key);
  return true;
}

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

/** What had the keyboard; or, in a drawer or a sidebar that went meanwhile, the button that opens that again. */
export const stillThere = (el: HTMLElement | undefined): HTMLElement | undefined | null =>
  el?.checkVisibility() === false
    ? document.querySelector<HTMLElement>(".drawer-button, .corner > button")
    : el;
