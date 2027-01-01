// A place that scrolls without a bar fades at an end where it goes on, as the chat does.
import { type RefObject, useLayoutEffect } from "react";

/** As far as the chat fades under its head. */
const FAR = 36;

/** Says on the element how far it fades at its top and at its foot; the styles are in frame.css. */
export function useFade(at: RefObject<HTMLElement | null>): void {
  // After every draw, as what is in it may be another then.
  useLayoutEffect(() => {
    const el = at.current;
    if (!el) return;
    const look = () => {
      const { scrollTop: over, scrollHeight, clientHeight } = el;
      const under = scrollHeight - clientHeight - over;
      el.toggleAttribute("data-goes-on", over > 1 || under > 1);
      el.style.setProperty("--fade-top", `${Math.min(FAR, Math.max(0, over))}px`);
      el.style.setProperty("--fade-foot", `${Math.min(FAR, Math.max(0, under))}px`);
    };
    look();
    const watch = new ResizeObserver(look);
    for (const one of [el, ...el.children]) watch.observe(one);
    el.addEventListener("scroll", look, { passive: true });
    // Cards glide to where they belong.
    el.addEventListener("transitionend", look);
    return () => {
      watch.disconnect();
      el.removeEventListener("scroll", look);
      el.removeEventListener("transitionend", look);
    };
  });
}
