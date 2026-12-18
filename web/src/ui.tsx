// Shared pieces, built once. Every page uses these; restyle them in tokens.css.
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";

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

/** Renders the loading, unreachable and not-available states, or the page itself. */
export function Loaded<T>(props: {
  load: Load<T>;
  retry: () => void;
  children: (data: T) => ReactNode;
}) {
  const { load } = props;
  if (load.state === "loading") return <p className="muted">Loading</p>;
  if (load.state === "unreachable") return <Unreachable onRetry={props.retry} />;
  if (load.state === "not-available") return <p>Not available.</p>;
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
  if (state === "saving") return <span className="muted">Saving</span>;
  if (state === "saved") return <span className="muted">Saved</span>;
  if (state === "failed")
    return (
      <span className="error" role="alert">
        Did not save. Try again.
      </span>
    );
  return null;
}

/** One line when a section has nothing to show. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="muted">{children}</p>;
}

/** Marks what the hub cannot serve yet, so nobody mistakes it for real data. */
export function StandIn() {
  return <span className="stand-in">Stand-in data</span>;
}

export function Unreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <p role="alert">
      Cannot reach the hub.{" "}
      <button type="button" onClick={onRetry}>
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
    <article className="card" aria-busy={busy}>
      <p>
        <strong>{props.who}</strong>: {props.what}
      </p>
      {props.why && <p>Why: {props.why}</p>}
      {props.waited && <p className="muted">Waiting {props.waited}</p>}
      {props.detail}
      {state === "already" ? (
        <p>Already answered.</p>
      ) : (
        <>
          <div className="card-actions">
            {props.options.map((option) => (
              <button
                key={option.id}
                type="button"
                disabled={busy}
                onClick={() => props.onAnswer({ optionId: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
          {props.freeform && (
            <form
              className="card-actions"
              onSubmit={(event) => {
                event.preventDefault();
                if (text.trim()) props.onAnswer({ text: text.trim() });
              }}
            >
              <label htmlFor={textId}>Your answer</label>
              <input id={textId} value={text} onChange={(e) => setText(e.target.value)} />
              <button type="submit" disabled={busy}>
                Answer
              </button>
            </form>
          )}
          {busy && <p className="muted">Sending your answer</p>}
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
    <dialog ref={ref} aria-labelledby={titleId} onCancel={props.onCancel}>
      <h2 id={titleId}>{props.title}</h2>
      {props.children}
      {props.word !== undefined && (
        <p>
          <label htmlFor={wordId}>Type "{props.word}" to confirm</label>{" "}
          <input id={wordId} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </p>
      )}
      <div className="card-actions">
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
    <fieldset>
      <legend>Permission</legend>
      {permissions.map((p) => (
        <label key={p.value} className="choice">
          <input
            type="radio"
            name={name}
            checked={props.value === p.value}
            onChange={() =>
              p.value === "do_anything" ? setConfirming(true) : props.onChange(p.value)
            }
          />{" "}
          {p.label}
          <span className="muted"> {p.line}</span>
        </label>
      ))}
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
    <fieldset>
      <legend>Run mode</legend>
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
            />{" "}
            {m.label}
            <span className="muted"> {m.line}</span>
            {off && <span className="muted"> Pair a laptop first.</span>}
          </label>
        );
      })}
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
