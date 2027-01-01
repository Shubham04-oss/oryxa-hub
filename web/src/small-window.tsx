// What an agent works on, small and over the chat: the cloud computer, or the page in the Mac app's
// Browser. It is there by itself where the chat has room for it, until the person hides it. It is moved
// with the mouse or with the arrow keys, and never past the edge of the chat.
// `motion/react` fetches its drag code when it is first needed, which a deploy since then has replaced.
import { motion, useDragControls, useMotionValue } from "motion/react-sync";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { catchFocus, placed, type Small, useFocusKept, usePanel, usePlan } from "./panel.tsx";
import { Ring } from "./parts/controls.tsx";
import { hasPopRoom } from "./room.ts";
import { Button } from "./ui.tsx";

/** How far an arrow key moves it. */
const STEP = 24;
const steps: Record<string, readonly [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
};

const within = (n: number, most: number) => Math.max(0, Math.min(most, n));

/**
 * Has it come by itself while an agent of the open chat works there, and go as that ends. Once it was
 * hidden, or opened beside the chat, it comes no more by itself in this chat.
 */
export function useWatched(which: Small, works: boolean) {
  const { open, pip, setPip, show } = usePanel();
  const plan = usePlan();
  const [had, setHad] = useState(false);
  const byItself = useRef(false);
  const comes = works && !had && !open && !!plan && hasPopRoom(plan);
  useEffect(() => {
    if (comes && !pip) {
      byItself.current = true;
      setPip(which);
    } else if (pip !== which) {
      // The next time it is there because somebody asked for it.
      byItself.current = false;
    } else if (byItself.current && !works) {
      setPip(false);
    }
  }, [comes, works, pip, setPip, which]);
  // Whichever of its buttons goes, the keyboard is on the tool's own then.
  const kept = useFocusKept(() =>
    document.querySelector<HTMLElement>(`.rail [data-tool="${which}"]`)?.focus(),
  );
  return {
    /** Nobody asked for it, so it takes no keyboard. */
    byItself: byItself.current,
    asks: {
      kept,
      onHide() {
        setHad(true);
        setPip(false);
      },
      onWatch() {
        setHad(true);
        show(which);
      },
    },
  };
}

export function SmallWindow(props: {
  title: string;
  line?: string;
  /** A ring turns before the line. */
  working: boolean;
  /** There is something to press in what it shows, so that takes the mouse. */
  pressed?: boolean;
  /** The button that opened it went as it was pressed: the keyboard is on this one then. */
  catches?: boolean;
  onWatch: () => void;
  onHide: () => void;
  kept?: ReturnType<typeof useFocusKept>;
  /** What it shows, as large as there is room over its words. */
  children: ReactNode;
}) {
  const plan = usePlan();
  const room = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  const drag = useDragControls();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const move = useCallback(
    (dx: number, dy: number) => {
      const [all, at] = [room.current, box.current];
      if (!all || !at) return;
      // From where it is going, not where it is drawn: keys can come faster than frames.
      const left = within(at.offsetLeft + x.get() + dx, all.clientWidth - at.offsetWidth);
      const top = within(at.offsetTop + y.get() + dy, all.clientHeight - at.offsetHeight);
      x.set(left - at.offsetLeft);
      y.set(top - at.offsetTop);
    },
    [x, y],
  );
  const { page, pop } = plan ?? {};
  // The window can shrink from under it, or the sidebar take its room.
  const place = page && pop && `${page.w} ${page.h} ${pop.x} ${pop.y}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: whenever the chat has another size.
  useEffect(() => move(0, 0), [move, place]);
  if (!page || !pop) return null;
  const onKeyDown = (event: KeyboardEvent) => {
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    move(...step);
  };
  return (
    <div className="small-window-room" ref={room} style={placed(page)} {...props.kept}>
      <motion.section
        ref={box}
        className="small-window pop-in"
        aria-label={props.title}
        style={{ ...placed({ ...pop, x: pop.x - page.x, y: pop.y - page.y }), x, y }}
        drag
        dragControls={drag}
        dragListener={false}
        dragConstraints={room}
        dragElastic={0}
        dragMomentum={false}
      >
        {/* All of it but its buttons. */}
        <button
          type="button"
          className="small-window-move"
          aria-label="Move the small window"
          ref={props.catches ? catchFocus : undefined}
          onPointerDown={(event) => drag.start(event)}
          onKeyDown={onKeyDown}
        />
        <div className="small-window-picture" inert={!props.pressed}>
          {props.children}
        </div>
        <div className="small-window-says">
          <h2 className="cut">{props.title}</h2>
          <p>
            {props.working && <Ring size={11} />}
            <span className="cut">{props.line}</span>
          </p>
        </div>
        <div className="small-window-acts">
          <Button size={34} kind="do" onClick={props.onWatch}>
            Watch
          </Button>
          <Button size={34} kind="quiet" onClick={props.onHide}>
            Hide
          </Button>
        </div>
      </motion.section>
    </div>
  );
}
