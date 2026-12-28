// The person's cloud computer, live: watch it, take it over, give it back, stop it and wake it (ORY-389,
// ORY-408, ORY-412). The panel holds it, or it fills the page, or a small window over the chat does; the
// picture is one, and moves between them.
import type { EveMessage } from "eve/react";
import {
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
import { isCode } from "./data/auth.ts";
import { type Control, handBrowser, loadBrowser, turnComputer } from "./data/browser.ts";
import type { LiveViewProps } from "./live-view.tsx";
import { type AgentPage, catchFocus, usePanel } from "./panel.tsx";
import { SmallWindow } from "./small-window.tsx";
import { field, isOnScreen } from "./tool-row.tsx";
import { Button, Icon, Loading, Mascot, Notice } from "./ui.tsx";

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
  /** An approval to act on a site is waiting. */
  asking: boolean;
  /** Incremented when control is handed back from outside the browser pane (e.g. PageHeld card). */
  givenBackSeq?: number;
  onGivenBack?: () => void;
}) {
  const { used, step } = props;
  const panel = usePanel();
  const { setPage, setSlot } = panel;
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const shown = panel.pip || (panel.open && panel.view === "computer");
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

  const onConnect = useCallback(() => {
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

  // The panel draws round it, and its bar has the button that stops it.
  const { state } = view;
  // "Wake it" goes as it wakes. The bar's buttons come only after this, and would take the keyboard.
  const asleep = state === "closed" && busy !== "wake";
  const slept = useRef(asleep);
  const smallAsleep = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it wakes, not as it is shown elsewhere.
  useLayoutEffect(() => {
    // The small window has no panel around it, only what says that it wakes.
    if (slept.current && !asleep) catchFocus(panel.browserSlot ?? smallAsleep.current);
    slept.current = asleep;
  }, [asleep]);
  const mine = state !== "closed" && control === "person";
  const waits = mine && used;
  const canStop = state !== "closed" && !busy;
  useEffect(
    () => setPage({ state, mine: waits, stop: canStop ? stop : undefined }),
    [setPage, state, waits, canStop, stop],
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
    el.className = "browser-host";
    return el;
  });
  const place = useCallback((el: HTMLElement | null) => el?.append(host), [host]);
  const composer = useCallback((el: HTMLElement | null) => setSlot("composer", el), [setSlot]);
  // It falls asleep when nobody uses it for a while. The agent's next step there woke it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once per step, not as it closes.
  useEffect(() => {
    if (state === "closed") retry();
  }, [step]);
  const using = props.using && used;
  const away = (ref?: Ref<HTMLDivElement>) => (
    <Away
      state={state}
      waking={busy === "wake"}
      failed={failed}
      onRetry={retry}
      onWake={wake}
      ref={ref}
    />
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
      {panel.pip && (
        <SmallWindow
          right={panel.open ? panel.widths[panel.watching ? "browser" : "other"] : 0}
          working={using && !mine}
          still={state === "live" || state === "loading"}
          onBack={() => panel.setPip(false)}
          onExpand={state === "closed" ? undefined : () => panel.setWide(true)}
        >
          {state === "live" ? <div className="browser-place" ref={place} /> : away(smallAsleep)}
        </SmallWindow>
      )}
      {panel.browserSlot &&
        createPortal(
          <BrowserView
            state={state}
            control={mine ? "person" : "agent"}
            using={using}
            asking={props.asking}
            busy={busy}
            failed={failed}
            onHand={hand}
            away={away()}
            composer={panel.wide ? <div className="browser-composer" ref={composer} /> : undefined}
          >
            <div className="browser-place" ref={place} />
          </BrowserView>,
          panel.browserSlot,
        )}
    </>
  );
}

/** Who has it is changing, or whether it is on. */
type Busy = "hand" | "stop" | "wake" | undefined;

const NO = "That did not work. Try again.";

/** There is no picture to show: on its way, lost, or the computer is asleep. */
export function Away(props: {
  state: AgentPage["state"];
  waking: boolean;
  failed: boolean;
  onRetry: () => void;
  onWake: () => void;
  /** Its box while the computer is asleep, which can take the keyboard. */
  ref?: Ref<HTMLDivElement>;
}) {
  if (props.state === "loading") return <Loading />;
  if (props.state === "closed")
    return (
      <div className="asleep" ref={props.ref} tabIndex={-1}>
        <Icon name="moon" size={22} />
        <h3>
          <span role="status">{props.waking ? "Waking up" : "Asleep"}</span>
        </h3>
        <p>
          Your files are kept. Some sites may ask you to sign in again. It wakes when your agent
          needs it.
        </p>
        {!props.waking && (
          <Button small onClick={props.onWake}>
            Wake it
          </Button>
        )}
        {props.failed && (
          <p className="error" role="alert">
            {NO}
          </p>
        )}
      </div>
    );
  return (
    <Notice role="alert" loud={{ label: "Try again", onPick: props.onRetry }}>
      Cannot show the computer.
    </Notice>
  );
}

/** The computer in the panel, and who has it. */
export function BrowserView(props: {
  state: AgentPage["state"];
  control: Control;
  using: boolean;
  asking: boolean;
  busy?: Busy;
  failed: boolean;
  onHand: (to: Control) => void;
  /** Where the message box goes while the page fills the window. */
  composer?: ReactNode;
  /** The live picture, and what is there without one. */
  children: ReactNode;
  away: ReactNode;
}) {
  const mine = props.control === "person";
  const turned = props.busy === "stop" ? "Saving your files, then it stops." : props.failed && NO;
  const now = mine ? "mine" : props.asking ? "asking" : props.using ? "using" : "idle";
  return (
    <>
      {props.state === "live" ? (
        // Inert, so no click or key of the person's reaches the page while their agent has it.
        // Nor while it is saved to stop, which would lose what they did.
        <div
          className="browser-page"
          data-control={props.control}
          inert={!mine || props.busy === "stop"}
        >
          {props.children}
        </div>
      ) : (
        <div className="browser-page browser-away">{props.away}</div>
      )}
      {(props.state === "live" || props.state === "closed" || turned || props.composer) && (
        <div className="browser-foot" data-wide={props.composer ? true : undefined}>
          <p role="status" className="browser-now">
            <Mascot size={26} className={`mascot ${now === "using" ? "nod" : "bob"}`} />
            {props.state === "closed" && (
              <span className="trunc">It sleeps after 10 minutes without use.</span>
            )}
            {props.state === "live" && (
              <span className="trunc">
                {turned ||
                  {
                    mine: "You have the computer.",
                    asking: "Your agent is waiting for your yes.",
                    using: "Your agent is using the computer.",
                    idle: "Your agent has it.",
                  }[now]}
              </span>
            )}
            {(props.state === "loading" || props.state === "failed") && turned && (
              <span className="trunc">{turned}</span>
            )}
          </p>
          {props.composer}
          {props.state === "live" && (
            <Button
              small
              kind={mine ? "do" : "other"}
              waiting={!!props.busy}
              onClick={() => props.onHand(mine ? "agent" : "person")}
            >
              {mine ? "Give back" : "Take over"}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
