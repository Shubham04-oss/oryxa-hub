// How a chat scrolls. Its list is a reversed column (`.thread`), so it begins at its end and stays there as more
// comes; and what is read further up stays where it is, which the browser sees to. This is the rest.
import { animate } from "motion/react-sync";
import {
  type RefObject,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
} from "react";

/** The list, which scrolls. What is in it is its first child. */
type Box = RefObject<HTMLElement | null>;

const isStill = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- A long chat comes in parts, its end first

const PART = 200;

/**
 * How many of `all`, from the first, are not drawn yet. Drawn in one go, a long chat holds up the whole window
 * until each of its words is read.
 */
// ponytail: 3,000 take three seconds, and a day that is picked before its part is there is not gone to.
export function useInParts(all: number): number {
  // In a ref, so that words which come meanwhile bring a part along and don't have it begun again.
  const drawn = useRef(0);
  const [, more] = useReducer((n: number) => n + 1, 0);
  const left = Math.max(0, all - drawn.current - PART);
  useEffect(() => {
    drawn.current = all - left;
    if (left) startTransition(more);
  });
  return left;
}

// ---- The line at the top stays there as the chat gets another width

/** The innermost part at the top: how much of it is out of sight, of 1, or how far down it begins. */
type Place = { part: Element; over: number; down: number };

/** What is higher than this fades out, and at the foot what is lower, while the chat goes on there. */
export const FADE = 36;
/** No further apart than two parts of a chat: one inside a paragraph may be lines away. */
const NEAR = 24;

const topOf = (el: Element) => el.getBoundingClientRect().top;

/** Of parts that stand one under the other, the first that goes on below `edge`. */
function firstBelow({ children }: Element, edge: number): Element | undefined {
  let [from, to] = [0, children.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (children[middle].getBoundingClientRect().bottom > edge) to = middle;
    else from = middle + 1;
  }
  return children[from];
}

function placeIn(lines: Element, edge: number): Place | undefined {
  let part: Element | undefined;
  for (let next = firstBelow(lines, edge); next; next = firstBelow(next, edge)) {
    if (part && topOf(next) - edge > NEAR) break;
    part = next;
    if (topOf(next) > edge) break;
  }
  if (!part) return undefined;
  const { top, height } = part.getBoundingClientRect();
  return top > edge
    ? { part, over: 0, down: top - edge }
    : { part, over: (edge - top) / height, down: 0 };
}

/**
 * Keeps the line that is read at the top. Its words break elsewhere at another width, and the browser keeps
 * how far it is to the end, which is another line by then.
 */
export function useReadingPlace(box: Box) {
  useLayoutEffect(() => {
    const el = box.current;
    const lines = el?.firstElementChild;
    if (!el || !lines) return;
    let place: Place | undefined;
    let wide = lines.clientWidth;
    /** Where this has scrolled it to: no new place, or each width would take the line a little further. */
    let put = 0;
    const note = () => {
      if (lines.clientWidth !== wide) return;
      // At its end it stays by itself.
      if (el.scrollTop > -1) place = undefined;
      else if (el.scrollTop !== put) place = placeIn(lines, topOf(el) + FADE);
    };
    const watch = new ResizeObserver(() => {
      if (lines.clientWidth === wide) return;
      wide = lines.clientWidth;
      if (!place?.part.isConnected) return;
      const { top, height } = place.part.getBoundingClientRect();
      el.scrollTop += top + height * place.over - place.down - topOf(el) - FADE;
      put = el.scrollTop;
    });
    watch.observe(lines);
    el.addEventListener("scroll", note, { passive: true });
    return () => {
      watch.disconnect();
      el.removeEventListener("scroll", note);
    };
  }, [box]);
}

// ---- To the newest, or to where a day begins

/** What a person does in the list to go somewhere themselves. */
const OWN = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** As far under the top as one that stands there when it is gone to. */
const UNDER = 44;

/**
 * Goes to the top of `line`, or else to the end, until the person scrolls by themselves. The browser would glide
 * to where that is as it begins: more may be written on the way, and what was out of sight is another size once
 * it is drawn.
 */
export function useGlide(box: Box): (line?: Element) => void {
  const going = useRef<{ stop: () => void }>(undefined);
  useEffect(() => {
    const el = box.current;
    const stop = () => going.current?.stop();
    for (const what of OWN) el?.addEventListener(what, stop, { passive: true });
    return () => {
      stop();
      for (const what of OWN) el?.removeEventListener(what, stop);
    };
  }, [box]);
  return useCallback(
    (line) => {
      const el = box.current;
      if (!el) return;
      going.current?.stop();
      const start = el.scrollTop;
      const go = (done: number) => {
        const to = line ? el.scrollTop + topOf(line) - topOf(el) - UNDER : 0;
        // From two windows away at most: all that is between would have to be drawn.
        const far = 2 * el.clientHeight;
        const from = Math.min(Math.max(start, to - far), to + far);
        el.scrollTop = from + (to - from) * done;
      };
      if (isStill()) return go(1);
      going.current = animate(0, 1, { duration: 0.45, ease: [0.3, 0.7, 0.2, 1], onUpdate: go });
    },
    [box],
  );
}

// ---- What comes rises in

const isMine = (one: HTMLElement) => one.dataset.role === "user";

/**
 * Each message that comes from when `isOpen`. What else stands in the list has a way in of its own, and what the
 * person said and waited is there already as it goes.
 */
export function useRises(box: Box, isOpen: boolean) {
  useEffect(() => {
    const lines = box.current?.firstElementChild;
    if (!isOpen || !lines) return;
    const watch = new MutationObserver((changes) => {
      if (isStill()) return;
      const messages = (of: "addedNodes" | "removedNodes") =>
        changes
          .flatMap((change) => [...change[of]] as HTMLElement[])
          .filter(({ localName }) => localName === "article");
      const went = messages("removedNodes").some(isMine);
      for (const one of messages("addedNodes"))
        if (!(went && isMine(one)))
          one.animate?.(
            { opacity: [0, 1], transform: ["translateY(12px)", "none"] },
            { duration: 360, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
          );
    });
    watch.observe(lines, { childList: true });
    return () => watch.disconnect();
  }, [box, isOpen]);
}
