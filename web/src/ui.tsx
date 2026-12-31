// Shared pieces, built once, as the design canvas draws them. Every page uses these; their look lives
// in styles/ui.css, and Base UI gives the harder controls their keyboard and screen-reader behaviour.
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import {
  type ComponentProps,
  createContext,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type Side, Tip } from "./parts/tip.tsx";

/** The panel covers the page on a narrow screen, so it starts closed there. */
export const narrow = () =>
  typeof window !== "undefined" && window.matchMedia("(max-width: 47.99rem)").matches;

/** The hub refused this page for this person. Only the data layer throws it. */
export class NotAvailable extends Error {}

export type Load<T> =
  | { state: "loading" }
  | { state: "unreachable" }
  | { state: "not-available" }
  | { state: "ready"; data: T };

/**
 * While `away`, does `again` when the person comes back to this window, and about once a minute. Each
 * window has a minute of its own, so that they do not all ask at once after the hub was restarted.
 */
export function useAgain(away: boolean, again: () => void) {
  const now = useRef(again);
  now.current = again;
  useEffect(() => {
    if (!away) return;
    const ask = () => now.current();
    addEventListener("focus", ask);
    const tick = setInterval(ask, 45_000 + Math.random() * 30_000);
    return () => {
      removeEventListener("focus", ask);
      clearInterval(tick);
    };
  }, [away]);
}

/**
 * Runs a data-layer read; any failure other than NotAvailable means the hub cannot be reached, and is
 * read again by itself, unless the caller does that.
 */
export function useLoad<T>(
  read: () => Promise<T>,
  byItself = true,
): [Load<T>, () => void, (update: (data: T) => T) => void, (data: T) => void] {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a read runs once per attempt, not per render.
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    read().then(
      (data) => live && setLoad({ state: "ready", data }),
      (error) =>
        live && setLoad({ state: error instanceof NotAvailable ? "not-available" : "unreachable" }),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useAgain(byItself && load.state === "unreachable", () => {
    // Only over the notice: "Try again" may have been quicker.
    const settle = (next: Load<T>) => setLoad((l) => (l.state === "unreachable" ? next : l));
    read().then(
      (data) => settle({ state: "ready", data }),
      (error) => error instanceof NotAvailable && settle({ state: "not-available" }),
    );
  });
  // Applies a saved change without reloading, so the page does not flash "Loading".
  const update = useCallback(
    (change: (data: T) => T) =>
      setLoad((l) => (l.state === "ready" ? { state: "ready", data: change(l.data) } : l)),
    [],
  );
  // Shows what another read brought, after one that failed too; the first is left to finish.
  const show = useCallback(
    (data: T) => setLoad((l) => (l.state === "loading" ? l : { state: "ready", data })),
    [],
  );
  return [load, retry, update, show];
}

/**
 * `useLoad` for what changes without the person, which the hub sends no word of: read again, with the
 * page left as it is, once a minute and when they come back to this window. Its third is that read.
 */
export function useFresh<T>(read: () => Promise<T>): [Load<T>, () => void, () => void] {
  const [load, retry, , show] = useLoad(read, false);
  const asked = useRef(0);
  const refresh = useCallback(() => {
    asked.current += 1;
    const mine = asked.current;
    read().then(
      // Only the last one asked for: an earlier one may be slower, and older.
      (fresh) => mine === asked.current && show(fresh),
      () => undefined,
    );
  }, [read, show]);
  useEffect(() => {
    addEventListener("focus", refresh);
    const tick = setInterval(refresh, 60_000);
    return () => {
      removeEventListener("focus", refresh);
      clearInterval(tick);
    };
  }, [refresh]);
  return [load, retry, refresh];
}

/** The quiet "Loading" line; it shimmers unless the person asked for less motion. */
export function Loading() {
  return (
    <p className="loading" data-text="Loading">
      Loading
    </p>
  );
}

/** Renders the loading, unreachable and not-available states, or the page itself. */
export function Loaded<T>(props: {
  load: Load<T>;
  retry: () => void;
  children: (data: T) => ReactNode;
}) {
  const { load } = props;
  if (load.state === "loading") return <Loading />;
  if (load.state === "unreachable") return <Unreachable onRetry={props.retry} />;
  if (load.state === "not-available") return <Notice>Not available.</Notice>;
  return props.children(load.data);
}

/** Runs a save, and says whether the last one failed. What the person set stays whatever happens. */
export function useSave(): [boolean, (write: () => Promise<unknown>) => Promise<void>] {
  const [failed, setFailed] = useState(false);
  const run = useCallback(async (write: () => Promise<unknown>) => {
    setFailed(false);
    await write().catch(() => setFailed(true));
  }, []);
  return [failed, run];
}

export function NotSaved() {
  return (
    <span className="error" role="alert">
      Could not save. Try again.
    </span>
  );
}

/** What went wrong, under what it is about: "That code is not right, or it has expired." */
export function Wrong({ children }: { children: ReactNode }) {
  return (
    <p className="error wrong" role="alert">
      <Icon name="alert" size={16} pen={2} />
      <span>{children}</span>
    </p>
  );
}

/** An on/off setting. It shows `on` as given: the owner of the setting says whether it changed. */
export function Switch(props: {
  label: string;
  on: boolean;
  /** The one that turns an agent on or off, beside its name. */
  large?: boolean;
  disabled?: boolean;
  ref?: Ref<HTMLElement>;
  onChange: (on: boolean) => void;
}) {
  return (
    <BaseSwitch.Root
      ref={props.ref}
      className="switch"
      data-large={props.large || undefined}
      aria-label={props.label}
      checked={props.on}
      disabled={props.disabled}
      onCheckedChange={(on) => props.onChange(on)}
    >
      <BaseSwitch.Thumb className="switch-knob" />
    </BaseSwitch.Root>
  );
}

/** One line when a section has nothing to show. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Unreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <Notice role="alert" loud={{ label: "Try again", onPick: onRetry }}>
      Cannot reach the hub.
    </Notice>
  );
}

/** What each state is called in the names of its pictures. */
const poses = {
  Idle: "idle",
  Working: "working",
  "Needs you": "waiting",
  Off: "off",
  "Cannot be reached": "gone",
  "Did not work": "bad",
  Finished: "idle",
};

/** What an agent is doing, in the words that every place says it with (`stateOf` in agent-panel.tsx). */
export type AgentState = keyof typeof poses;

/** The addresses of what mascot/render.py draws. As files: inlined, all of them would come with the page. */
const pictures = import.meta.glob<string>("../mascot/*.webp", {
  eager: true,
  query: "?no-inline",
  import: "default",
});
const picture = (name: string) => pictures[`../mascot/${name}.webp`];

const pictureOf = (character: number, state: AgentState, size: number, whole = false) => {
  const name = `${character}-${poses[state]}`;
  // The small ones have a larger face, and the first character a finer picture for where it is large.
  if (size <= 34 && !whole) return picture(`${name}-small`);
  return picture(size >= 100 && name === "0-idle" ? "hero" : name);
};

/** The little ball beside the big one, and what marks now on the day's dial. */
export const drop = picture("drop");

// Held, so the browser keeps them.
const held = new Map<string, HTMLImageElement>();
/** Fetches an agent's own pictures: the next is there before it is shown, and with the hub away too. */
export function preload(character: number) {
  for (const state of Object.keys(poses) as AgentState[]) {
    for (const src of [26, 84].map((size) => pictureOf(character, state, size))) {
      if (held.has(src)) continue;
      const image = new Image();
      image.src = src;
      held.set(src, image);
    }
  }
}

/** The agent that a place shows when it names none: in the frame the open one, elsewhere the first. */
export const OpenAgent = createContext<{ character: number; state: AgentState }>({
  character: 0,
  state: "Idle",
});

/** An agent's picture. The word for its state is for whoever draws it to say beside it. */
export function Mascot(props: {
  character?: number;
  state?: AgentState;
  size: number;
  /** The large picture though it is small, as on a stamp. */
  whole?: boolean;
  className?: string;
}) {
  const open = useContext(OpenAgent);
  const { character = open.character, state = open.state, size } = props;
  return (
    <img
      className={props.className ?? "mascot"}
      data-state={state}
      src={pictureOf(character, state, size, props.whole)}
      alt=""
      width={size}
      height={size}
      // With the words beside it, never a moment later.
      decoding="sync"
    />
  );
}

// One path each on a 24 by 24 grid, copied from the drawings; only `back`, `apps` and the app marks
// are ours. What is drawn as one of our 35 (a bell, a page) stands without its spot too: `Drawing`, `plain`.
const icons = {
  activity: "M3 12h4l3-7 4 14 3-7h4",
  alert: "M12 8v5M12 16.5h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  apps: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  arrow: "M5 12h14M13 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  bell: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 21h4",
  bolt: "M13 3 5 13.5h6L10 21l9-11h-6.5L13 3Z",
  bin: "M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12",
  calendar:
    "M4 6h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM16 3v4M8 3v4M2 11h20",
  card: "M6 5h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM3 10h18M7 15h4",
  chat: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  checklist: "M4 7l1.5 1.5L8 6M4 16l1.5 1.5L8 15M12 7.5h8M12 16.5h8",
  chevron: "M6 9l6 6 6-6",
  close: "M6 6l12 12M18 6L6 18",
  cloud: "M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 11.6 3.5 3.5 0 0 0 7 18.5z",
  cross: "M7 7l10 10M17 7L7 17",
  down: "M12 5v14M5 12l7 7 7-7",
  enter: "M19 6v5a3 3 0 0 1-3 3H6M10 9.5 5.5 14 10 18.5",
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
  forward: "M9 6l6 6-6 6",
  gauge: "M4.5 18.5a9 9 0 1 1 15 0M12 13.5L15.5 9",
  globe:
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z",
  guard: "M12 3l7.5 2.8v5.7c0 4.6-3.1 7.9-7.5 9.5-4.4-1.6-7.5-4.9-7.5-9.5V5.8L12 3Z",
  job: "M6 8h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM9 8V6.5A1.5 1.5 0 0 1 10.5 5h3A1.5 1.5 0 0 1 15 6.5V8M4 13h16",
  key: "M8.5 11.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11.4 12.6L19.5 4.5M16 8l3 3",
  keys: "M4 7h16v10H4zM8 14h8M8 10.5h.01M12 10.5h.01M16 10.5h.01",
  linear: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6.5 14.5l3 3M5.5 11l7.5 7.5M8.5 8.5l7 7",
  mac: "M5 6h14v10H5zM2 19h20",
  mail: "M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM2 8l10 6 10-6",
  mates:
    "M9 5a3.2 3.2 0 1 0 0 6.4A3.2 3.2 0 0 0 9 5zM3 19c.8-3 3-4.5 6-4.5s5.2 1.5 6 4.5M15.5 5.3a3.2 3.2 0 0 1 0 5.8M17.5 14.8c1.9.6 3 2 3.5 4.2",
  memory: "M6 4h12a1 1 0 0 1 1 1v15l-7-4-7 4V5a1 1 0 0 1 1-1z",
  moon: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  notion: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM9 16V8l6 8V8",
  open: "M8 7h9v9M17 7L7 17",
  org: "M4 20h16M6 20V5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v15M9 8h1M14 8h1M9 12h1M14 12h1M10 20v-4h4v4",
  page: "M6.75 3.38H13.88L18.75 8.25V19.12A1.5 1.5 0 0 1 17.25 20.62H6.75A1.5 1.5 0 0 1 5.25 19.12V4.88A1.5 1.5 0 0 1 6.75 3.38ZM13.88 3.38V6.75A1.5 1.5 0 0 0 15.38 8.25H18.75M8.62 12.38H15.38M8.62 15.75H12.75",
  panel: "M7 4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4zM14.5 4v16",
  pen: "M5 19l.8-3.6L16.5 4.7a1.7 1.7 0 0 1 2.4 0l.4.4a1.7 1.7 0 0 1 0 2.4L8.6 18.2Z",
  pencil: "M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z",
  person: "M12 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM5 20c1.2-3.5 3.9-5 7-5s5.8 1.5 7 5",
  "person-add":
    "M10 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM3 20.5v-.5a5.5 5.5 0 0 1 5.5-5.5h2.5M18 14v7M14.5 17.5h7",
  photo:
    "M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5ZM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15.5 8.5h.01",
  pip: "M6 5h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM12.5 12H18v4h-5.5z",
  play: "M6 3.5v17a1 1 0 0 0 1.5.9l14-8.5a1 1 0 0 0 0-1.8l-14-8.5A1 1 0 0 0 6 3.5Z",
  plus: "M12 5v14M5 12h14",
  power: "M12 3.5v8M7 6.8a7.5 7.5 0 1 0 10 0",
  reload: "M20 12a8 8 0 1 1-2.4-5.7M20 4v4h-4",
  screen: "M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9 21h6M12 17v4",
  search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-4.5-4.5",
  send: "M12 19V5M5 12l7-7 7 7",
  sessions: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  settings: "M4 8h9M17 8h3M4 16h3M11 16h9M15 5.5v5M9 13.5v5",
  shield: "M12 3l7 2.5v5.5c0 4.5-3 7.9-7 10-4-2.1-7-5.5-7-10V5.5zM9 12l2.2 2.2L15.2 10",
  shrink: "M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6",
  side: "M4 5h16v14H4zM14 5v14",
  sidebar: "M7 4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4zM9.5 4v16",
  "sign-out": "M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M9 16l-4-4 4-4M5 12h10",
  slack: "M4 9h16M4 15h16M10 3L8 21M16 3l-2 18",
  spinner: "M12 2a10 10 0 0 1 10 10",
  stop: "M8 8h8v8H8z",
  tap: "M9 4l10 8-4.5 1L17 18l-2.5 1.2L12 14.5 9 17z",
  team: "M16 20c0-3-2.5-4.5-6-4.5S4 17 4 20M10 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM20 20c0-2.3-1.4-3.7-3.5-4.2M15.5 5.4a3.5 3.5 0 0 1 0 6.2",
  terminal: "M5 7l5 5-5 5M12.5 17H19",
  ticket:
    "M4 6.5h16V9.3a2.8 2.8 0 0 0 0 5.4v2.8H4v-2.8a2.8 2.8 0 0 0 0-5.4ZM14 6.5v2M14 11v2M14 15.5v2",
  "up-down": "M7 9l5-5 5 5M7 15l5 5 5-5",
};
export type IconName = keyof typeof icons;

/** A line icon, always beside words (visible or for screen readers), never alone. */
export function Icon(props: {
  name: IconName;
  size?: number;
  /** How wide its line is, on the grid of 24. */
  pen?: number;
}) {
  // Three dots are strokes of no length, so they are as large as the line is wide.
  const { name, size = 14, pen = props.name === "more" ? 3 : size < 16 ? 2 : 1.7 } = props;
  return (
    <svg
      className={name === "spinner" ? "icon spin" : "icon"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={name === "play" ? "currentColor" : "none"}
      stroke={name === "play" ? "none" : "currentColor"}
      strokeWidth={pen}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  );
}

/**
 * `do` is the one to press, one of them in sight; `other` the way beside it, on a card. `quiet` lies in
 * a well, `frost` on the window's frost, and `bare` shows no ground until it is pointed at. `danger`
 * can't be undone, and `danger-quiet` asks before that.
 */
export type ButtonKind = "do" | "other" | "quiet" | "frost" | "bare" | "danger" | "danger-quiet";
/** How high it is. What it has at the sides belongs to that. */
export type ButtonSize = 28 | 30 | 32 | 34 | 36 | 38 | 40 | 42 | 48;

/** `waiting` is faint and does nothing, but keeps the keyboard's place, which `disabled` drops. */
export function Button({
  kind = "other",
  size,
  small,
  waiting,
  className,
  onClick,
  ...rest
}: ComponentProps<"button"> & {
  kind?: ButtonKind;
  size?: ButtonSize;
  /** 28 high, as `size={28}` is. */
  small?: boolean;
  waiting?: boolean;
}) {
  const classes = ["btn", kind, waiting && "waiting", small && "small", className];
  return (
    <button
      type="button"
      data-size={size}
      {...rest}
      className={classes.filter(Boolean).join(" ")}
      aria-disabled={waiting || undefined}
      // Prevented, so a waiting submit button sends nothing, Enter in a field included.
      onClick={waiting ? (event) => event.preventDefault() : onClick}
    />
  );
}

/** The long button of Sign in, with a ball at its end that says what kind of step it is. */
export function CapButton({
  icon = "send",
  quiet,
  className,
  children,
  ...rest
}: ComponentProps<"button"> & { icon?: IconName; quiet?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      className={["cap", quiet && "quiet", className].filter(Boolean).join(" ")}
    >
      {children}
      <span className="cap-ball">
        <Icon name={icon} size={16} pen={2.2} />
      </span>
    </button>
  );
}

/**
 * A round button with an icon alone: `label` is its name, and what pointing at it says, unless `title`
 * says that shorter.
 */
export function IconButton({
  label,
  title = label,
  icon,
  size,
  iconSize,
  pen,
  kind = "bare",
  tip = "top",
  className,
  ...rest
}: ComponentProps<"button"> & {
  label: string;
  icon: IconName;
  /** Across: 30 where it is not said. */
  size?: 20 | 22 | 28 | 30 | 32 | 36 | 40 | 44 | 48;
  iconSize?: number;
  pen?: number;
  kind?: "do" | "quiet" | "frost" | "bare";
  /**
   * Where the word for it comes up; false where the same word stands beside it, and the system's own
   * where the page of the Mac app's Browser would lie over ours.
   */
  tip?: Side | "native" | false;
}) {
  const button = (
    <button
      type="button"
      data-kind={kind}
      data-size={size}
      {...rest}
      aria-label={label}
      className={["icon-button", className].filter(Boolean).join(" ")}
    >
      <Icon name={icon} size={iconSize} pen={pen} />
    </button>
  );
  return tip ? (
    <Tip says={title} native={tip === "native"} side={tip === "native" ? undefined : tip}>
      {button}
    </Tip>
  ) : (
    button
  );
}

type Act = { label: string; onPick(): void };

/** A ref for what went wrong, said at the end of a view that scrolls: it may be out of sight there. */
export const inView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/** One line about how things stand, and at most two things to do about it. */
export function Notice(props: {
  /** One of ours, or an app's own logo. */
  icon?: IconName | ReactElement;
  children: ReactNode;
  quiet?: Act;
  loud?: Act;
  /** Buttons that do more than an `Act`, in place of the two. */
  buttons?: ReactNode;
  role?: "status" | "alert";
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div className="notice-line" role={props.role ?? "status"} ref={props.ref}>
      {typeof props.icon === "string" ? <Icon name={props.icon} size={15} /> : props.icon}
      <span className="notice-says">{props.children}</span>
      {props.quiet && (
        <Button small onClick={props.quiet.onPick}>
          {props.quiet.label}
        </Button>
      )}
      {props.loud && (
        <Button kind="do" small onClick={props.loud.onPick}>
          {props.loud.label}
        </Button>
      )}
      {props.buttons}
    </div>
  );
}

// Long enough to see that the question is another one, or moved, short enough not to be in the way.
const SEEN_MS = 700;

/**
 * For what holds a question, keyed by it: one that takes another's place, or comes under the pointer,
 * takes no click or key meant for what was there. `moved` changes with whatever moves it on the page.
 */
export function useHeld(moved?: string | boolean) {
  const [held, setHeld] = useState<"new" | "moved" | undefined>("new");
  const [was, setWas] = useState(moved);
  if (was !== moved) {
    setWas(moved);
    setHeld(held ?? "moved");
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts again with every move.
  useEffect(() => {
    const soon = setTimeout(() => setHeld(undefined), SEEN_MS);
    return () => clearTimeout(soon);
  }, [moved]);
  return {
    // Not when it moved: that would take the keyboard from words being typed in it.
    inert: held === "new",
    style: { pointerEvents: held && ("none" as const) },
  };
}

/** All that a question on the message box asks, which scrolls there, by the keyboard too. */
export function AskScroll({ children }: { children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for fields, and this may hold none.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys scroll what has the keyboard.
    <div className="ask-scroll" role="group" aria-label="All that is asked" tabIndex={0}>
      {children}
    </div>
  );
}

/** A title longer than this may be more than the box shows of one, so the keyboard can scroll it. */
const LONG_TITLE = 100;

export type AnswerState = "idle" | "sending" | "failed" | "sent" | "already";
export type Answer = { optionId: string } | { text: string };
export type Option = { readonly id: string; readonly label: string };

/** Something the agent waits on the person for: the whole of it, then the buttons. */
export function AskCard(props: {
  icon: IconName;
  title: string;
  line?: string;
  /** The full action, shown before the buttons so nobody approves blind. */
  detail?: ReactNode;
  code?: string;
  /** The first is the one that does it. */
  options: readonly Option[];
  freeform?: boolean;
  /** It is the top of the message box, where all but its title and buttons scrolls. */
  onBox?: boolean;
  state?: AnswerState;
  onAnswer(answer: Answer): void;
}) {
  const [text, setText] = useState("");
  const titleId = useId();
  const state = props.state ?? "idle";
  const busy = state === "sending";
  const line = props.line && <p>{props.line}</p>;
  const all = (
    <>
      {props.onBox && line}
      {props.detail}
      {props.code && <pre className="ask-code">{props.code}</pre>}
    </>
  );
  return (
    <section className="ask" aria-labelledby={titleId} aria-busy={busy}>
      <div className="ask-head">
        <span className="ask-icon">
          <Icon name={props.icon} size={15} />
        </span>
        <div
          className="ask-words"
          tabIndex={props.onBox && props.title.length > LONG_TITLE ? 0 : undefined}
        >
          <h2 id={titleId}>{props.title}</h2>
          {!props.onBox && line}
        </div>
      </div>
      {props.onBox && (line || props.detail || props.code) ? <AskScroll>{all}</AskScroll> : all}
      {state === "sent" || state === "already" ? (
        <Closed state={state} />
      ) : (
        <>
          {props.options.length > 0 && (
            <div className="ask-buttons">
              {props.options.map((option, index) => (
                <Button
                  key={option.id}
                  kind={index === 0 ? "do" : "other"}
                  waiting={busy}
                  onClick={() => props.onAnswer({ optionId: option.id })}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          )}
          {props.freeform && (
            <form
              className="ask-answer"
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy && text.trim()) props.onAnswer({ text: text.trim() });
              }}
            >
              <input
                className="field"
                aria-label="Your answer"
                placeholder="Your answer"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <Button type="submit" waiting={busy || !text.trim()}>
                Answer
              </Button>
            </form>
          )}
          {busy && (
            <p className="caption" role="status">
              Sending your answer
            </p>
          )}
          {state === "failed" && (
            <p className="error" role="alert">
              Could not send your answer. Try again.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** Where the buttons were, once nothing more can be answered here. */
export const Closed = ({ state }: { state: "sent" | "already" }) => (
  <p className="caption" role="status">
    {state === "sent" ? "Answered." : "This is no longer waiting."}
  </p>
);

/** How long something has waited, in the largest whole unit: "5 min", "3 h", "2 days". From 1 min. */
export function waited(since: string, now = Date.now()): string {
  const minutes = Math.max(1, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / (60 * 24));
  return days === 1 ? "1 day" : `${days} days`;
}
