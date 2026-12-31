// The way in, as the drawings have it: a staircase in the window's frost, and on the sheet beside it one
// question. For somebody new each stair is a question and their agent climbs along; for others three stand
// on it. Sign in, Sign up, /invite, the first steps, and the few pages that a browser shows are all this.
import {
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import { COMET } from "./parts/comet.ts";
import { Drawing, type DrawingName } from "./parts/drawing.tsx";
import { type Room, rounded, useRoom } from "./room.ts";
import { CapButton, Icon, type IconName, Mascot } from "./ui.tsx";

/** What a stair asks, by the drawing that stands on it. */
export type Stair = "mail" | "code" | "team" | "you" | "brain" | "apps";

export const drawingOf: Record<Stair, DrawingName> = {
  mail: "mail",
  code: "key",
  team: "org",
  you: "person",
  brain: "spark",
  apps: "apps",
};

/** The three who stand there: which, how large, and how far each sinks into its stair. */
const three = [
  { character: 1, size: 92, sinks: 9, up: 0.13 },
  { character: 2, size: 100, sinks: 10, up: 0.29 },
  { character: 0, size: 132, sinks: 8, up: 0.47 },
] as const;

/** The widest that the words get (`sign-in.css` too). */
const COLUMN = 440;

/**
 * Where the staircase stands, by "stairs" in the drawings' source, which draws a window of 920 by 680. It
 * is narrower under 900 and gone under 640: both are ours.
 */
export function stairsOf({ w, h, size }: Pick<Room, "w" | "h" | "size">, count: number) {
  const [W, H] = [w - 16, h - 16];
  const [narrow, tiny] = [size === "small", size === "tiny"];
  const wide = tiny ? 0 : Math.round(W * (narrow ? 0.34 : 0.46));
  const n = count || three.length;
  const up = (i: number) => (count ? 0.1 + (0.42 * i) / Math.max(1, n - 1) : three[i].up);
  const tops = Array.from({ length: n }, (_, i) => Math.round(H * (1 - up(i))));
  const cuts = Array.from({ length: n + 1 }, (_, i) => Math.round((wide * i) / n));
  const small = Math.min(1, wide / 416);
  /** Its corner, standing in the middle of a stair. */
  const on = (i: number, size: number, sinks: number) => ({
    x: 8 + (cuts[i] + cuts[i + 1] - size * small) / 2,
    y: 8 + tops[i] + (sinks - size) * small,
    size: size * small,
  });
  // Beside the stairs as drawn, and in the middle of what a larger window has there.
  const beside = Math.max(narrow ? 32 : 52, Math.round((W - wide - COLUMN) / 2));
  return {
    /** Where the words begin, and how much is left beside them. */
    left: tiny ? 32 : 8 + wide + beside,
    right: narrow || tiny ? 32 : 56,
    outline: rounded(
      tiny
        ? [
            [0, 0, 18],
            [W, 0, 18],
            [W, H, 18],
            [0, H, 18],
          ]
        : [
            [wide, 0, 14],
            [W, 0, 18],
            [W, H, 18],
            [0, H, 18],
            ...tops.flatMap((y, i) => [
              [cuts[i], y, 12] as const,
              ...(i < n - 1 ? [[cuts[i + 1], y, 12] as const] : []),
            ]),
            [wide, tops[n - 1], 12],
          ],
    ),
    on,
  };
}

type Place = ReturnType<ReturnType<typeof stairsOf>["on"]>;
const placed = ({ x, y, size }: Place) =>
  ({ "--x": `${x}px`, "--y": `${y}px`, "--size": `${size}px` }) as CSSProperties;

export function Stairs(props: {
  /** The questions of somebody new, from the lowest; none for the three. */
  steps?: readonly Stair[];
  /** The one that they are at. */
  at?: number;
  /** Says which step it is, of how many. */
  counted?: boolean;
  /** `Says`, with what belongs to it. */
  children: ReactNode;
}) {
  const room = useRoom();
  const { steps = [], at = 0 } = props;
  const { left, right, outline, on } = stairsOf(room, steps.length);
  return (
    <div className="stairs" data-size={room.size} data-low={room.h < 560 || undefined}>
      <div className="strip" aria-hidden="true" />
      <svg className="stairs-sheet" aria-hidden="true">
        <path d={outline} transform="translate(8 8)" />
      </svg>
      {room.size !== "tiny" && (
        <div aria-hidden="true">
          {steps.length === 0 &&
            three.map(({ character, size, sinks }, i) => (
              <span key={character} className="stairs-one" style={placed(on(i, size, sinks))}>
                <Mascot character={character} state="Idle" size={size} />
              </span>
            ))}
          {steps.map((step, i) => (
            <span
              key={step}
              className="stairs-one stairs-door"
              data-at={i < at ? "done" : i > at ? "later" : "here"}
              style={placed(on(i, 40, -3))}
            >
              <Drawing name={drawingOf[step]} size={40} pen={1.6} plain={i > at} />
            </span>
          ))}
          {steps.length > 0 && (
            <span className="stairs-one stairs-me" style={placed(on(at, 78, 7))}>
              <Mascot character={0} state="Idle" size={132} />
            </span>
          )}
        </div>
      )}
      <main
        className="stairs-page"
        style={{ "--left": `${left}px`, "--right": `${right}px` } as CSSProperties}
      >
        <div className="stairs-room">
          <div className="stairs-brand">
            <svg
              width="24"
              height="24"
              viewBox="0 0 100 100"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d={COMET} fillRule="evenodd" />
            </svg>
            <span>Oryxa</span>
            {props.counted && (
              <small>
                Step {at + 1} of {steps.length}
              </small>
            )}
          </div>
          {props.children}
        </div>
      </main>
    </div>
  );
}

/** One question, or how things stand: a word or two on each of two lines, and what goes with it. */
export function Says(props: {
  title: readonly [one: string, two: string];
  drawing?: DrawingName;
  line?: ReactNode;
  children?: ReactNode;
}) {
  const [one, two] = props.title;
  const about = `${one} ${two}`;
  // A long second line, as a team's name, begins at the edge.
  const inset = two.length > 11 ? 0 : 44;
  const letters = Math.max(one.length, two.length);
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  // What was pressed can be gone with what stood here before, and with it the keyboard's place. It goes on
  // from here then, unless a field took it.
  useEffect(() => {
    if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
  });
  return (
    <section
      className="stairs-says"
      aria-labelledby={id}
      aria-describedby={props.line ? `${id}-line` : undefined}
    >
      <div role="status" key={about} className="rise-in">
        {props.drawing && (
          <span className="stairs-drawing">
            <Drawing name={props.drawing} size={58} pen={1.35} />
          </span>
        )}
        <h1
          id={id}
          ref={title}
          tabIndex={-1}
          data-long={letters > 24 || undefined}
          style={{ "--inset": `${inset}px`, "--letters": letters } as CSSProperties}
        >
          <span>{one}</span> <span>{two}</span>
        </h1>
        {props.line && (
          <p id={`${id}-line`} className="stairs-line">
            {props.line}
          </p>
        )}
      </div>
      <div key={`${about}, below`} className="rise-in">
        {props.children}
      </div>
    </section>
  );
}

/**
 * Puts the person back in the field with every `answer`, at a code's next empty box: a request that was
 * sent, or a button that was pressed too early, left them on the button.
 */
export function useBackInField(answer: unknown, typed = 0) {
  const fields = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per answer, not per letter.
  useEffect(() => {
    // One that the boxes for a code keep for the form is hidden.
    const all = fields.current?.querySelectorAll<HTMLElement>("input:not([aria-hidden])") ?? [];
    all[typed % all.length]?.focus();
  }, [answer]);
  return fields;
}

/** A field in its pill, with the button that sends it if that belongs there. */
export function Pill({
  label,
  bad,
  children,
  ...input
}: ComponentProps<"input"> & { label: string; bad?: boolean }) {
  return (
    <div className="stairs-field" data-bad={bad || undefined}>
      <input {...input} aria-label={label} placeholder={label} />
      {children}
    </div>
  );
}

/**
 * The step's one button. It is faint until what is typed could be right, but can still be pressed: the
 * line under it then says what is missing. While a request is on its way it keeps the keyboard's place.
 */
export function Next({
  ready = true,
  busy,
  ...button
}: ComponentProps<"button"> & { ready?: boolean; busy?: boolean }) {
  return (
    <CapButton
      type="submit"
      {...button}
      className={ready ? undefined : "waiting"}
      icon={busy ? "spinner" : "send"}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
    />
  );
}

/** The ball at the end of that button, for a link that looks like it: `<a className="cap">`. */
export const Ball = ({ icon }: { icon: IconName }) => (
  <span className="cap-ball">
    <Icon name={icon} size={16} pen={2.2} />
  </span>
);

/** What stands under the question: the button, if it has none of its own, and the ways round it. */
export const Foot = ({ hint, children }: { hint?: boolean; children: ReactNode }) => (
  <div className="stairs-foot" data-hint={hint || undefined}>
    {children}
  </div>
);

/** What went wrong, and what helps. */
export function Bad(props: { id?: string; children: ReactNode; onRetry?: () => void }) {
  return (
    <p id={props.id} role="alert" className="error wrong stairs-bad">
      <Icon name="alert" size={16} pen={2} />
      <span>
        {props.children}
        {props.onRetry && (
          <>
            {" "}
            <button type="button" className="stairs-link" onClick={props.onRetry}>
              Try again
            </button>
          </>
        )}
      </span>
    </p>
  );
}

/** One of a few to pick, or to connect. */
export function StairRow(props: {
  picture: ReactNode;
  name: string;
  line?: string;
  on?: boolean;
  /** Picks it, by a press anywhere on it. Without, there is only its button. */
  onPick?: () => void;
  /** It can't be picked now. */
  off?: boolean;
  act?: ReactNode;
}) {
  const words = (
    <>
      <strong className="cut">{props.name}</strong>
      {props.line && <span className="cut">{props.line}</span>}
    </>
  );
  return (
    <li className="stairs-row" data-on={props.on || undefined}>
      {props.picture}
      {props.onPick ? (
        <button
          type="button"
          className="stairs-row-says"
          aria-pressed={props.on}
          aria-disabled={props.off || undefined}
          onClick={props.off ? undefined : props.onPick}
        >
          {words}
        </button>
      ) : (
        <div className="stairs-row-says">{words}</div>
      )}
      {props.act}
      {props.on && !props.act && (
        <span className="stairs-row-end">
          <Icon name="check" size={17} pen={2.6} />
        </span>
      )}
    </li>
  );
}

/** Somebody who was taken out of the team. `children` is the one way on. */
export const NotInTeam = ({ children }: { children: ReactNode }) => (
  <Says
    title={["Not in", "this team"]}
    drawing="home"
    line="You are no longer in it. Ask its admin if that is a mistake."
  >
    <Foot>{children}</Foot>
  </Says>
);
