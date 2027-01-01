// A place that scrolls without a bar fades at an end where it goes on, as the chat does.
import { type RefObject, useLayoutEffect, useRef } from "react";

/** As far as the chat fades under its head. */
const FAR = 36;

/** Says on the element how far it fades at its top and at its foot; the styles are in frame.css. */
export function useFade(at: RefObject<HTMLElement | null>): void {
  const now = useRef<ReturnType<typeof fading>>(undefined);
  // After every draw, as what is in it may be another then.
  useLayoutEffect(() => {
    if (now.current?.el !== at.current) {
      now.current?.stop();
      now.current = at.current ? fading(at.current) : undefined;
    }
    now.current?.look();
  });
  useLayoutEffect(
    () => () => {
      now.current?.stop();
      now.current = undefined;
    },
    [],
  );
}

function fading(el: HTMLElement) {
  const say = () => {
    const { scrollTop: over, scrollHeight, clientHeight } = el;
    const under = scrollHeight - clientHeight - over;
    el.toggleAttribute("data-goes-on", over > 1 || under > 1);
    el.style.setProperty("--fade-top", `${Math.min(FAR, Math.max(0, over))}px`);
    el.style.setProperty("--fade-foot", `${Math.min(FAR, Math.max(0, under))}px`);
  };
  const watch = new ResizeObserver(say);
  // Each once: one that is watched anew counts as another size, also while sizes are being told.
  const known = new WeakSet<Element>();
  el.addEventListener("scroll", say, { passive: true });
  // Cards glide to where they belong.
  el.addEventListener("transitionend", say);
  return {
    el,
    look: () => {
      for (const one of [el, ...el.children]) {
        if (known.has(one)) continue;
        known.add(one);
        watch.observe(one);
      }
      say();
    },
    stop: () => {
      watch.disconnect();
      el.removeEventListener("scroll", say);
      el.removeEventListener("transitionend", say);
    },
  };
}
