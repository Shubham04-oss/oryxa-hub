// How wide an element is, for what is worked out for its place.
import { type RefObject, useLayoutEffect, useState } from "react";

/** `first` until it is measured, which is before it is painted. */
export function useWidth(at: RefObject<HTMLElement | null>, first: number): number {
  const [width, setWidth] = useState(first);
  useLayoutEffect(() => {
    const el = at.current;
    if (!el) return;
    const read = () => setWidth((was) => el.getBoundingClientRect().width || was);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [at]);
  return width;
}
