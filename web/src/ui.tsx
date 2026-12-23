// Shared pieces, built once. Every page uses these; their look lives in tokens.css, and Base UI gives
// the harder controls their keyboard and screen-reader behaviour.
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";

/** The sidebars sit over the page on a narrow screen, so they start closed there. */
export const narrow = (upTo = "47.99rem") =>
  typeof window !== "undefined" && window.matchMedia(`(max-width: ${upTo})`).matches;

/** The hub refused this page for this person. Only the data layer throws it. */
export class NotAvailable extends Error {}

export type Load<T> =
  | { state: "loading" }
  | { state: "unreachable" }
  | { state: "not-available" }
  | { state: "ready"; data: T };

/** Runs a data-layer read; any failure other than NotAvailable means the hub cannot be reached. */
export function useLoad<T>(
  read: () => Promise<T>,
): [Load<T>, () => void, (update: (data: T) => T) => void] {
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
  // Applies a saved change without reloading, so the page does not flash "Loading".
  const update = useCallback(
    (change: (data: T) => T) =>
      setLoad((l) => (l.state === "ready" ? { state: "ready", data: change(l.data) } : l)),
    [],
  );
  return [load, retry, update];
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
  if (load.state === "not-available") return <p className="notice">Not available.</p>;
  return props.children(load.data);
}

export type SaveState = "idle" | "saving" | "saved" | "failed";

/** Save, saving, saved, did not save. The form keeps what was typed whatever happens. */
export function useSave(): [SaveState, (write: () => Promise<unknown>) => Promise<void>] {
  const [state, setState] = useState<SaveState>("idle");
  const run = useCallback(async (write: () => Promise<unknown>) => {
    setState("saving");
    try {
      await write();
      setState("saved");
    } catch {
      setState("failed");
    }
  }, []);
  return [state, run];
}

export function SaveStatus({ state }: { state: SaveState }) {
  if (state === "saving") return <span className="caption">Saving</span>;
  if (state === "saved") return <span className="caption">Saved</span>;
  if (state === "failed")
    return (
      <span className="error" role="alert">
        Did not save. Try again.
      </span>
    );
  return null;
}

/** An on/off setting. It shows `on` as given: the owner of the setting says whether it changed. */
export function Switch(props: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <BaseSwitch.Root
      className="switch"
      aria-label={props.label}
      checked={props.on}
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

/** Marks what the hub cannot serve yet, so nobody mistakes it for real data. */
export function StandIn() {
  return <span className="stand-in">Stand-in data</span>;
}

export function Unreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="notice" role="alert">
      Cannot reach the hub.{" "}
      <button type="button" className="button small" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}

export type AgentState = "working" | "idle" | "paused" | "unreachable";

const agentStateWords: Record<AgentState, string> = {
  working: "Working",
  idle: "Idle",
  paused: "Paused",
  unreachable: "Cannot be reached",
};

/** Words, not colour alone; data-state is there for styling. */
export function AgentStateMarker({ state }: { state: AgentState }) {
  return (
    <span className="agent-state" data-state={state}>
      {agentStateWords[state]}
    </span>
  );
}

/** An agent's picture: the planet for the main agent, a moon for a specialist. */
export function Mascot(props: { kind?: "main" | "specialist"; size: number; className?: string }) {
  // Its base is "/" on the web, and the page's own folder in the Mac app's local window.
  const src = `${import.meta.env.BASE_URL}agent-${props.kind ?? "main"}.svg`;
  return (
    <img
      className={props.className ?? "mascot"}
      src={src}
      alt=""
      width={props.size}
      height={props.size}
    />
  );
}

const icons = {
  sidebar: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="4" />
      <path d="M9.5 4v16" />
    </>
  ),
  pane: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="4" />
      <path d="M14.5 4v16" />
    </>
  ),
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  inbox: (
    <>
      <path d="M3 13h4.4c.4 0 .8.3 1 .7l.5 1.1c.2.4.6.7 1 .7h4.2c.4 0 .8-.3 1-.7l.5-1.1c.2-.4.6-.7 1-.7H21" />
      <path d="M3 13.5c0-2 0-3 .4-3.8l1.4-3.1C5.5 5 6.9 4 8.5 4h7c1.6 0 3 1 3.7 2.6l1.4 3.1c.4.8.4 1.8.4 3.8V15c0 2.8 0 4.2-.9 5.1-.9.9-2.3.9-5.1.9H9c-2.8 0-4.2 0-5.1-.9C3 19.2 3 17.8 3 15z" />
    </>
  ),
  agents: (
    <>
      <circle cx="12" cy="12" r="3.5" />
      <ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(-20 12 12)" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  chevron: <path d="M6 9l6 6 6-6" />,
  back: <path d="M15 6l-6 6 6 6" />,
  forward: <path d="M9 6l6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  attach: (
    <path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" />
  ),
  send: <path d="M12 19V5M5 12l7-7 7 7" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="M20 20l-4.5-4.5" />
    </>
  ),
  page: (
    <>
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c1.2-3.5 3.9-5 7-5s5.8 1.5 7 5" />
    </>
  ),
  account: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M3 10h18M7 15h4" />
    </>
  ),
  laptop: <path d="M5 6h14v10H5zM2 19h20" />,
  external: <path d="M13 5h6v6M19 5l-9 9M17 14v5H5V7h5" />,
  spinner: (
    <g className="spin">
      <circle cx="12" cy="12" r="8" opacity="0.3" />
      <path d="M12 4a8 8 0 0 1 8 8" />
    </g>
  ),
};

/** A line icon, always beside words (visible or for screen readers), never alone. */
export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      className="icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {icons[name]}
    </svg>
  );
}

export type AnswerState = "idle" | "sending" | "failed" | "already";
export type Answer = { optionId: string } | { text: string };
export type Option = { readonly id: string; readonly label: string };

/** An approval or a question, wherever it is shown: Chat, Today and Inbox. */
export function ApprovalCard(props: {
  who: string;
  what: string;
  why?: string;
  waited?: string;
  /** The full action, shown before the buttons so nobody approves blind. */
  detail?: ReactNode;
  options: readonly Option[];
  freeform?: boolean;
  state?: AnswerState;
  onAnswer: (answer: Answer) => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState("");
  const textId = useId();
  const state = props.state ?? "idle";
  const busy = state === "sending";
  return (
    <article className="approval" aria-busy={busy}>
      <header className="approval-head">
        <Mascot size={26} />
        <span className="approval-who">
          <strong>{props.who}</strong>
          {props.waited && <span className="caption">Waiting {props.waited}</span>}
        </span>
        <span className="needs-you">Needs you</span>
      </header>
      <p className="approval-what">{props.what}</p>
      {props.why && <p className="approval-why">Why: {props.why}</p>}
      {props.detail}
      {state === "already" ? (
        <p className="notice">Already answered.</p>
      ) : (
        <>
          <div className="actions">
            {props.options.map((option, index) => (
              <button
                key={option.id}
                type="button"
                // Gold is the one primary action on something that needs the person.
                className={index === 0 ? "button gold" : "button"}
                disabled={busy}
                onClick={() => props.onAnswer({ optionId: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          {props.freeform && (
            <form
              className="answer"
              onSubmit={(event) => {
                event.preventDefault();
                if (text.trim()) props.onAnswer({ text: text.trim() });
              }}
            >
              <label htmlFor={textId} className="sr-only">
                Your answer
              </label>
              <input
                id={textId}
                className="field"
                placeholder="Your answer"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <button type="submit" className="button" disabled={busy}>
                Answer
              </button>
            </form>
          )}
          {busy && <p className="caption">Sending your answer</p>}
          {state === "failed" && (
            <p className="error" role="alert">
              Your answer did not go through. Try again.
            </p>
          )}
        </>
      )}
      {props.children}
    </article>
  );
}

/** A modal that needs a deliberate yes; with `word`, the person must type it first. */
export function ConfirmDialog(props: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  word?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  const titleId = useId();
  const wordId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const ready = props.word === undefined || typed === props.word;
  return (
    <dialog
      ref={ref}
      className="confirm"
      aria-labelledby={titleId}
      onCancel={props.onCancel}
      // Escape closes this alone, not the window it was asked in.
      onKeyDown={(event) => event.key === "Escape" && event.stopPropagation()}
    >
      <h2 id={titleId}>{props.title}</h2>
      {props.children}
      {props.word !== undefined && (
        <p className="confirm-word">
          <label htmlFor={wordId}>Type "{props.word}" to confirm</label>
          <input
            id={wordId}
            className="field"
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </p>
      )}
      <div className="confirm-actions">
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
        <button type="button" disabled={!ready} onClick={props.onConfirm}>
          {props.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

export type Permission = "ask" | "do_anything";

const permissions: { value: Permission; label: string; line: string }[] = [
  { value: "ask", label: "Ask", line: "Asks you before anything that changes something." },
  { value: "do_anything", label: "Do anything", line: "Acts without asking you first." },
];

/** Raising to "do anything" asks once before it changes. */
export function PermissionControl(props: {
  value: Permission;
  onChange: (value: Permission) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const name = useId();
  return (
    <fieldset className="choices">
      <legend>Permission</legend>
      <div className="choice-grid">
        {permissions.map((p) => (
          <label key={p.value} className="choice">
            <input
              type="radio"
              name={name}
              checked={props.value === p.value}
              onChange={() =>
                p.value === "do_anything" ? setConfirming(true) : props.onChange(p.value)
              }
            />
            <span className="choice-text">
              <span className="choice-label">{p.label}</span>
              <span className="choice-line">{p.line}</span>
            </span>
          </label>
        ))}
      </div>
      {confirming && (
        <ConfirmDialog
          title="Do anything?"
          confirmLabel="Allow"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            props.onChange("do_anything");
          }}
        >
          <p>It will act without asking you first.</p>
        </ConfirmDialog>
      )}
    </fieldset>
  );
}

export type RunMode = "cloud" | "hybrid" | "local";

const runModes: { value: RunMode; label: string; line: string }[] = [
  { value: "cloud", label: "Cloud", line: "Runs on our servers." },
  {
    value: "hybrid",
    label: "Hybrid",
    line: "Runs on your laptop when it is on, otherwise on our servers.",
  },
  { value: "local", label: "Local", line: "Runs only on your laptop." },
];

/** Hybrid and local are shown but switched off until a laptop is paired. */
export function RunModeControl(props: {
  value: RunMode;
  laptopPaired: boolean;
  onChange: (value: RunMode) => void;
}) {
  const name = useId();
  return (
    <fieldset className="choices">
      <legend>Run mode</legend>
      <div className="choice-grid">
        {runModes.map((m) => {
          const off = m.value !== "cloud" && !props.laptopPaired;
          return (
            <label key={m.value} className="choice">
              <input
                type="radio"
                name={name}
                disabled={off}
                checked={props.value === m.value}
                onChange={() => props.onChange(m.value)}
              />
              <span className="choice-text">
                <span className="choice-label">{m.label}</span>
                <span className="choice-line">{m.line}</span>
                {off && <span className="choice-line">Pair a laptop first.</span>}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** How long something has waited, in the largest whole unit: "5 min", "3 h", "2 days". */
export function waited(since: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / (60 * 24));
  return days === 1 ? "1 day" : `${days} days`;
}
