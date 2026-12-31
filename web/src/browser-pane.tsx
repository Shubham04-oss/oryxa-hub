// The person's cloud computer, live: watch it, take it over, give it back, stop it and wake it (ORY-389,
// ORY-408, ORY-412). It stands beside the chat with what the agent does there under it, or fills the
// window, or a small window over the chat has it; the picture is one, and moves between them.
import type { EveMessage } from "eve/react";
import {
  type CSSProperties,
  lazy,
  type ReactNode,
  type Ref,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useAgent, useAgents } from "./agents.tsx";
import { isCode } from "./data/auth.ts";
import { type Control, handBrowser, loadBrowser, turnComputer } from "./data/browser.ts";
import type { LiveViewProps } from "./live-view.tsx";
import {
  type AgentPage,
  catchFocus,
  OfChat,
  ToolEmpty,
  ToolFoot,
  ToolSheet,
  usePanel,
  usePlan,
} from "./panel.tsx";
import { Face } from "./parts/people.tsx";
import { Question } from "./question.tsx";
import { SmallWindow, useWatched } from "./small-window.tsx";
import { type Did, StepList } from "./steps.tsx";
import { field, isOnScreen } from "./tool-row.tsx";
import { Button, IconButton, Loading, Mascot } from "./ui.tsx";
import { type Timing, useTimes } from "./work-time.tsx";

/** The player's module did not arrive: said as a picture that was lost, with its "Try again". */
function Unshown({ onLost }: LiveViewProps): ReactNode {
  useEffect(onLost, [onLost]);
  return null;
}
const LiveView = lazy<typeof Unshown>(() =>
  import("./live-view.tsx").catch(() => ({ default: Unshown })),
);

/**
 * The browser this conversation's agent was last in, or the computer round it, by what its last
 * finished step returned: that call.
 */
export function lastBrowser(
  messages: readonly EveMessage[],
): { id: string; step: string } | undefined {
  for (const { parts } of messages.toReversed()) {
    for (const part of parts.toReversed()) {
      if (!isOnScreen(part)) continue;
      const id = field(part.output, "browser");
      if (typeof id === "string") return { id, step: part.callId };
    }
  }
  return undefined;
}

type View =
  { state: "loading" | "failed" | "closed" } | { state: "live"; url: string; protocol: string };

const RECONNECT_BACKOFF_MS = [1_000, 2_000, 4_000] as const;
const HEALTHY_RESET_MS = 5_000;

export function AgentBrowser(props: {
  /** The open conversation's agent has used it, or waits for it. */
  used: boolean;
  /** The call that last did. */
  step?: string;
  /** A turn is running. */
  using: boolean;
  /** That turn ran commands there, or worked on its files, which needs no screen. */
  runs?: boolean;
  /** How long it has worked. */
  work?: Timing;
  /** What it did there, for as long as that is looked at. */
  did?: () => readonly Did[];
  /** An approval to act on a site is waiting. */
  asking: boolean;
  /** Incremented when control is handed back from outside the browser pane (e.g. PageHeld card). */
  givenBackSeq?: number;
  onGivenBack?: () => void;
}) {
  const { used, step } = props;
  const panel = usePanel();
  const { setPage } = panel;
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const shown = panel.open ? panel.view === "computer" : panel.pip === "computer";
  // Disconnect in hidden tabs so idle containers can sleep; reconnect cleanly when visible again.
  const active = shown && !hidden;
  const activeRef = useRef(active);
  activeRef.current = active;
  // Back off up to 3 automatic reconnects and only reset after 5s of stable connection so a rapid
  // open->close loop cannot spin indefinitely.
  const retryCount = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const healthyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearReconnectTimers = useCallback(() => {
    if (retryTimer.current !== null) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    if (healthyTimer.current !== null) {
      clearTimeout(healthyTimer.current);
      healthyTimer.current = null;
    }
  }, []);

  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<View>({ state: "loading" });
  // Who has it, whether it shows here or not.
  const [control, setControl] = useState<Control>("agent");
  // What the person asked for is on its way, and whether the last such did not happen.
  const [busy, setBusy] = useState<Busy>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (props.givenBackSeq) setControl("agent");
  }, [props.givenBackSeq]);

  const asks = active || used;
  // biome-ignore lint/correctness/useExhaustiveDependencies: connects anew once per "Try again".
  useEffect(() => {
    let current = true;
    clearReconnectTimers();
    retryCount.current = 0;
    if (!asks) return;
    const check = () =>
      void loadBrowser().then(
        (fresh) => {
          if (!current) return;
          setControl(fresh.control);
          // Keep the live connection while already connected: replacing it would burn a fresh ticket.
          if (active) {
            setView((was) =>
              was.state === "live"
                ? was
                : { state: "live", url: fresh.url, protocol: fresh.protocol },
            );
          }
        },
        (error) => {
          if (!current) return;
          if (isCode(error, "browser_not_found")) {
            setView({ state: "closed" });
          } else if (active) {
            setView((was) => (was.state === "live" ? was : { state: "failed" }));
          }
        },
      );
    // Asked once before it is shown too, where the agent used it: then the panel says who has it.
    check();
    // ponytail: that it fell asleep, or was woken from elsewhere, is noticed within a minute.
    const timer = active ? setInterval(check, 60_000) : undefined;
    return () => {
      current = false;
      clearInterval(timer);
      clearReconnectTimers();
      // Shown again, it connects anew with a fresh single-use ticket.
      setView((was) => (was.state === "closed" ? was : { state: "loading" }));
    };
  }, [active, asks, attempt, clearReconnectTimers]);

  // As wide as it is high, once: the size of the computer's screen, until its picture says its own.
  const [shape, setShape] = useState(1280 / 800);
  const onConnect = useCallback((shape: number) => {
    if (shape > 0) setShape(shape);
    if (healthyTimer.current !== null) clearTimeout(healthyTimer.current);
    healthyTimer.current = setTimeout(() => {
      retryCount.current = 0;
      healthyTimer.current = null;
    }, HEALTHY_RESET_MS);
  }, []);

  const onLost = useCallback(() => {
    clearReconnectTimers();
    if (!activeRef.current) return;
    if (retryCount.current >= RECONNECT_BACKOFF_MS.length) {
      setView({ state: "failed" });
      loadBrowser().catch((error) => {
        if (activeRef.current && isCode(error, "browser_not_found")) setView({ state: "closed" });
      });
      return;
    }
    const delayMs = RECONNECT_BACKOFF_MS[retryCount.current] ?? 4_000;
    retryCount.current += 1;
    setView({ state: "loading" });
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      if (!activeRef.current) return;
      loadBrowser().then(
        (fresh) => {
          if (!activeRef.current) return;
          setControl(fresh.control);
          setView({ state: "live", url: fresh.url, protocol: fresh.protocol });
        },
        (error) => {
          if (!activeRef.current) return;
          if (isCode(error, "browser_not_found")) setView({ state: "closed" });
          else setView({ state: "failed" });
        },
      );
    }, delayMs);
  }, [clearReconnectTimers]);

  const ask = useCallback((what: Busy, hub: Promise<unknown>, done: () => void) => {
    setBusy(what);
    setFailed(false);
    hub.then(done, () => setFailed(true)).finally(() => setBusy(undefined));
  }, []);
  const hand = (to: Control) =>
    ask("hand", handBrowser(to), () => {
      setControl(to);
      if (to === "agent") props.onGivenBack?.();
    });
  const stop = useCallback(
    () => ask("stop", turnComputer(false), () => setView({ state: "closed" })),
    [ask],
  );
  const retry = useCallback(() => {
    clearReconnectTimers();
    retryCount.current = 0;
    setView({ state: "loading" });
    setAttempt((n) => n + 1);
  }, [clearReconnectTimers]);
  const wake = () => ask("wake", turnComputer(true), retry);

  const { state } = view;
  // "Wake it" goes as it wakes. The bar's buttons come only after this, and would take the keyboard.
  const asleep = state === "closed" && busy !== "wake";
  const slept = useRef(asleep);
  const here = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it wakes, not as it is shown elsewhere.
  useLayoutEffect(() => {
    if (slept.current && !asleep) catchFocus(here.current);
    slept.current = asleep;
  }, [asleep]);
  const isMine = state !== "closed" && control === "person";
  const waits = isMine && used;
  const canStop = state !== "closed" && !busy;
  const isUsed = props.using && (used || !!props.runs);
  const atWork = isUsed && !waits;
  useEffect(
    () => setPage({ state, mine: waits, using: atWork, stop: canStop ? stop : undefined }),
    [setPage, state, waits, atWork, canStop, stop],
  );
  useEffect(() => () => setPage(undefined), [setPage]);

  // What did not work is not for trying again once the computer is asleep, or awake, nor news to who
  // comes back to it later.
  // biome-ignore lint/correctness/useExhaustiveDependencies: whenever that changes.
  useEffect(() => setFailed(false), [state === "closed", active]);

  // One element holds the picture and is itself moved from place to place: drawn again in another
  // place, the player would connect again.
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.className = "computer-host";
    return el;
  });
  const place = useCallback((el: HTMLElement | null) => el?.append(host), [host]);
  // It falls asleep when nobody uses it for a while. The agent's next step there woke it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once per step, not as it closes.
  useEffect(() => {
    if (state === "closed") retry();
  }, [step]);

  const small = useWatched("computer", atWork && state !== "closed");
  // There is nothing to watch on one that sleeps.
  useEffect(() => {
    if (state === "closed" && panel.pip === "computer") panel.setPip(false);
  }, [state, panel]);
  const { name } = useAgent();
  const { chatId } = useAgents();
  const now = panel.working?.find(({ conversationId }) => conversationId === chatId);
  const { progress } = now ?? {};
  const lost = (
    <Button size={36} kind="do" onClick={retry}>
      Try again
    </Button>
  );
  return (
    <>
      {view.state === "live" &&
        createPortal(
          <Suspense fallback={<Loading />}>
            <LiveView
              url={view.url}
              protocol={view.protocol}
              control={control}
              onConnect={onConnect}
              onLost={onLost}
            />
          </Suspense>,
          host,
        )}
      {!panel.open && panel.pip === "computer" && state !== "closed" && (
        <SmallWindow
          title={
            isMine
              ? "You have the computer"
              : atWork
                ? `${name} is on the computer`
                : "Cloud computer"
          }
          line={
            atWork
              ? progress
                ? `${progress.done} of ${progress.of}`
                : (now?.title ?? "At work")
              : waits
                ? `${name} waits until you give it back`
                : isMine
                  ? "It is yours until you give it back"
                  : "Nobody is using it"
          }
          working={atWork}
          pressed={state === "failed"}
          catches={!small.byItself}
          {...small.asks}
        >
          {state === "live" ? (
            <div className="computer-place" style={shapeOf(shape)} ref={place} />
          ) : state === "loading" ? (
            <Loading />
          ) : (
            <p className="small-window-lost" role="alert">
              Cannot show the computer.
              {lost}
            </p>
          )}
        </SmallWindow>
      )}
      <OfChat view="computer">
        {() => (
          <ComputerView
            {...{ state, shape, name, busy, failed, asking: props.asking }}
            control={isMine ? "person" : "agent"}
            using={isUsed}
            waits={waits}
            task={now?.title}
            work={props.work}
            did={props.did?.() ?? []}
            stop={canStop ? stop : undefined}
            onSmall={() => panel.setPip("computer")}
            onHand={hand}
            onRetry={retry}
            onWake={wake}
            ref={here}
          >
            <div className="computer-place" style={shapeOf(shape)} ref={place} />
          </ComputerView>
        )}
      </OfChat>
    </>
  );
}

/** Who has it is changing, or whether it is on. */
type Busy = "hand" | "stop" | "wake" | undefined;

const shapeOf = (shape: number) => ({ "--shape": shape }) as CSSProperties;

const NO = "That did not work. Try again.";
/** Under the picture, this much shows the last steps there: less is better left empty. */
const LEAST = 190;

/** The computer beside the chat: its picture, what the agent did there, and who has it. */
export function ComputerView(props: {
  state: AgentPage["state"];
  /** The picture, as wide as it is high. */
  shape: number;
  /** The open conversation's agent. */
  name: string;
  control: Control;
  /** That one is at work there. */
  using: boolean;
  /** It waits until the person gives it back. */
  waits?: boolean;
  asking: boolean;
  busy?: Busy;
  failed: boolean;
  /** What it is on, and for how long. */
  task?: string;
  work?: Timing;
  did?: readonly Did[];
  /** Unset while there is nothing to stop, or it is stopping. */
  stop?: () => void;
  onSmall?: () => void;
  onHand: (to: Control) => void;
  onRetry?: () => void;
  onWake?: () => void;
  ref?: Ref<HTMLElement>;
  /** The live picture. */
  children: ReactNode;
}) {
  const { state, shape, name, busy, failed, did = [] } = props;
  const { you } = usePanel();
  const tool = usePlan()?.tool;
  const isMine = props.control === "person";
  const isWaking = busy === "wake";
  const isStopping = busy === "stop";
  const isAwake = state !== "closed";
  const more = !isAwake
    ? isWaking
      ? "Waking up"
      : "Asleep"
    : isMine
      ? "You have it"
      : props.using
        ? `${name} is using it`
        : state === "live"
          ? "Nobody is using it"
          : undefined;
  const title = isMine
    ? "You have the computer"
    : props.asking
      ? `${name} waits for your yes`
      : props.using
        ? `${name} is using the computer`
        : "Your agents have it";
  // No line of our own there, and no foot: the empty tool says it all.
  const foot = isAwake && (state !== "failed" || isStopping || failed) && (
    <ToolFoot
      face={
        isMine ? (
          <Face name={you} size={28} tone={0} />
        ) : (
          <Mascot
            size={34}
            whole
            state={props.asking ? "Needs you" : props.using ? "Working" : "Idle"}
          />
        )
      }
      title={title}
      loud={failed}
      line={
        isStopping ? (
          "Saving your files, then it stops"
        ) : failed ? (
          NO
        ) : isMine ? (
          props.waits ? (
            `${name} waits until you give it back`
          ) : (
            "Your mouse and keys work here"
          )
        ) : props.using ? (
          <OnIt task={props.task} work={props.work} />
        ) : (
          "It sleeps after 10 minutes without use"
        )
      }
    >
      {state === "live" && (
        <Button
          size={34}
          kind={isMine ? "do" : "other"}
          waiting={!!busy}
          onClick={() => props.onHand(isMine ? "agent" : "person")}
        >
          {isMine ? "Give back" : "Take over"}
        </Button>
      )}
    </ToolFoot>
  );
  const place = tool?.view(!!foot);
  const hasRoom = !place || place.h - Math.round(place.w / shape) - 18 >= LEAST;
  return (
    <ToolSheet
      title="Cloud computer"
      more={more}
      acts={isAwake && <Acts stop={props.stop} onSmall={props.onSmall} />}
      foot={foot}
    >
      {/* It can hold the keyboard itself, where a key presses nothing. */}
      <section
        className="computer"
        aria-label="Your cloud computer"
        tabIndex={-1}
        ref={props.ref}
        data-control={props.control}
        style={shapeOf(shape)}
      >
        {state === "closed" ? (
          <ToolEmpty
            state="Off"
            title={<span role="status">{isWaking ? "Waking up" : "The computer is asleep"}</span>}
            line="Your files are kept. It wakes up when an agent needs it, or when you do."
          >
            {!isWaking && (
              <Button size={36} kind="do" onClick={props.onWake}>
                Wake it
              </Button>
            )}
            {failed && (
              <p className="error" role="alert">
                {NO}
              </p>
            )}
          </ToolEmpty>
        ) : state === "failed" ? (
          <ToolEmpty
            state="Did not work"
            title={<span role="alert">Cannot show the computer</span>}
          >
            <Button size={36} kind="do" onClick={props.onRetry}>
              Try again
            </Button>
          </ToolEmpty>
        ) : (
          // Inert, so no click or key of the person's reaches the page while their agent has it.
          // Nor while it is saved to stop, which would lose what they did.
          <div className="computer-screen" inert={!isMine || isStopping}>
            {state === "live" ? props.children : <Loading />}
          </div>
        )}
        {isAwake && state !== "failed" && did.length > 0 && hasRoom && (
          <section className="computer-did" aria-label="On the computer">
            <h3>{`What ${name} does there`}</h3>
            <StepList all={did} label={`What ${name} does there`} />
          </section>
        )}
      </section>
    </ToolSheet>
  );
}

/** "Sorting receipts, 14 min", as far as either is known. */
function OnIt({ task, work }: { task?: string; work?: Timing }) {
  return (
    <>
      {task ?? "At work"}
      {work && <For work={work} />}
    </>
  );
}
/** Never read out: it changes every second. */
function For({ work }: { work: Timing }) {
  const { time } = useTimes(work);
  return time && <span aria-hidden="true">{`, ${time}`}</span>;
}

/** How to stop it, and the small window over the chat that it can be shown in. */
function Acts({ stop, onSmall }: { stop?: () => void; onSmall?: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <IconButton
        label="Stop the computer"
        icon="power"
        iconSize={14}
        tip="bottom"
        // Not `disabled`, which would drop the keyboard while it stops.
        aria-disabled={!stop || undefined}
        onClick={() => stop && setAsking(true)}
      />
      <IconButton
        label="Small window"
        icon="pip"
        iconSize={15}
        pen={2}
        tip="bottom"
        onClick={onSmall}
      />
      {asking && (
        <Question
          title="Stop the computer?"
          line="Whatever runs on it ends. Your files are kept, but some sites may ask you to sign in again. Your agent can wake it again."
          no="Keep it on"
          yes="Stop"
          onNo={() => setAsking(false)}
          onYes={() => {
            setAsking(false);
            stop?.();
          }}
        />
      )}
    </>
  );
}
