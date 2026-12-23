// The agent's page in a window of its own, over the chat: dragged by its picture, or moved with the
// arrow keys, and never past the edge of the app.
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
import { catchFocus } from "./panel.tsx";
import { IconButton, Mascot } from "./ui.tsx";

/** How far an arrow key moves it. */
const STEP = 24;
const steps: Record<string, readonly [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
};

const within = (n: number, most: number) => Math.max(0, Math.min(most, n));

export function SmallWindow(props: {
  site: string;
  /** How much room the panel takes at the right: it opens beside that, over the chat. */
  right: number;
  working: boolean;
  /** There is nothing to press in it, so all of it can be dragged by. */
  still: boolean;
  onBack: () => void;
  onExpand?: () => void;
  children: ReactNode;
}) {
  const room = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  const drag = useDragControls();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  // Where it opens; from there on it is the person's to move, whatever the panel does.
  const [right] = useState(props.right + 22);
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
  // The app's own window can shrink from under it.
  useEffect(() => {
    const keep = () => move(0, 0);
    keep();
    addEventListener("resize", keep);
    return () => removeEventListener("resize", keep);
  }, [move]);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    move(...step);
  };
  return (
    <div className="small-window-room" ref={room}>
      <motion.section
        ref={box}
        className="small-window"
        aria-label="Live page, small window"
        style={{ x, y, right }}
        drag
        dragControls={drag}
        dragListener={false}
        dragConstraints={room}
        dragElastic={0}
        dragMomentum={false}
      >
        <div className="small-window-page">
          <div className="small-window-picture" inert={props.still}>
            {props.children}
          </div>
          {props.still && (
            <button
              type="button"
              className="small-window-move"
              aria-label="Move the small window"
              ref={catchFocus}
              onPointerDown={(event) => drag.start(event)}
              onKeyDown={onKeyDown}
            />
          )}
        </div>
        <div className="small-window-bar">
          <Mascot size={24} className={`mascot ${props.working ? "nod" : "bob"}`} />
          <span className="small-window-site trunc">{props.site}</span>
          <IconButton label="Back to the panel" icon="side" onClick={props.onBack} />
          {props.onExpand && <IconButton label="Expand" icon="expand" onClick={props.onExpand} />}
        </div>
      </motion.section>
    </div>
  );
}
