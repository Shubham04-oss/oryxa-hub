// The agent's browser, live: watch it, take it over, give it back (ORY-389, ORY-408). The panel
// holds it, or it fills the page, or a small window over the chat does; the picture is one, and
// moves between them.
import type { EveMessage } from "eve/react";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isCode } from "./data/auth.ts";
import { type Control, handBrowser, loadBrowser } from "./data/browser.ts";
import type { LiveViewProps } from "./live-view.tsx";
import { type AgentPage, usePanel } from "./panel.tsx";
import { SmallWindow } from "./small-window.tsx";
import { field, site } from "./tool-row.tsx";
import { Button, Loading, Mascot, Notice } from "./ui.tsx";

/** The player's module did not arrive: said as a picture that was lost, with its "Try again". */
function Unshown({ onLost }: LiveViewProps): ReactNode {
  useEffect(onLost, [onLost]);
  return null;
}
const LiveView = lazy<typeof Unshown>(() =>
  import("./live-view.tsx").catch(() => ({ default: Unshown })),
);

/** `step`: the call that last used it. */
export type BrowserAt = { id: string; url: string; step?: string };

/** The browser this conversation's agent was last in, by what its last finished step returned. */
export function lastBrowser(messages: readonly EveMessage[]): BrowserAt | undefined {
  for (const { parts } of messages.toReversed()) {
    for (const part of parts.toReversed()) {
      if (part.type !== "tool" || !part.name.startsWith("browser_")) continue;
      const id = field(part.output, "browser");
      const url = field(part.output, "url");
      if (typeof id === "string" && typeof url === "string") return { id, url, step: part.callId };
    }
  }
  return undefined;
}

type View =
  { state: "loading" | "failed" | "closed" } | { state: "live"; url: string; protocol: string };

const RECONNECT_BACKOFF_MS = [1_000, 2_000, 4_000] as const;
const HEALTHY_RESET_MS = 5_000;

export function AgentBrowser(props: {
  at: BrowserAt;
  /** A turn is running. */
  using: boolean;
  /** An approval to act on a site is waiting. */
  asking: boolean;
  /** Incremented when control is handed back from outside the browser pane (e.g. PageHeld card). */
  givenBackSeq?: number;
  onGivenBack: () => void;
}) {
  const { id, url, step } = props.at;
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
  // Who has the page, whether it shows here or not.
  const [control, setControl] = useState<Control>("agent");
  const [handing, setHanding] = useState(false);
  const [handFailed, setHandFailed] = useState(false);

  useEffect(() => {
    if (props.givenBackSeq) setControl("agent");
  }, [props.givenBackSeq]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: connects anew once per "Try again".
  useEffect(() => {
    let current = true;
    clearReconnectTimers();
    retryCount.current = 0;
    const check = () =>
      void loadBrowser(id).then(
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
            clearInterval(timer);
            setView({ state: "closed" });
          } else if (active) {
            setView((was) => (was.state === "live" ? was : { state: "failed" }));
          }
        },
      );
    // Asked once before it is shown too, so an old conversation's browser is known to be gone.
    check();
    // ponytail: a browser that ended is noticed within a minute.
    const timer = active ? setInterval(check, 60_000) : undefined;
    return () => {
      current = false;
      clearInterval(timer);
      clearReconnectTimers();
      // Shown again, it connects anew with a fresh single-use ticket.
      setView((was) => (was.state === "closed" ? was : { state: "loading" }));
    };
  }, [id, active, attempt, clearReconnectTimers]);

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
      loadBrowser(id).catch((error) => {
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
      loadBrowser(id).then(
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
  }, [id, clearReconnectTimers]);

  const hand = (to: Control) => {
    setHanding(true);
    setHandFailed(false);
    handBrowser(id, to)
      .then(
        () => {
          setControl(to);
          if (to === "agent") props.onGivenBack();
        },
        () => setHandFailed(true),
      )
      .finally(() => setHanding(false));
  };

  // The panel says where the page is and draws round it.
  const { state } = view;
  const mine = state !== "closed" && control === "person";
  useEffect(() => setPage({ url, state, mine }), [setPage, url, state, mine]);
  useEffect(() => () => setPage(undefined), [setPage]);

  // One element holds the picture and is itself moved from place to place: drawn again in another
  // place, the player would connect again.
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.className = "browser-host";
    return el;
  });
  const place = useCallback((el: HTMLElement | null) => el?.append(host), [host]);
  const composer = useCallback((el: HTMLElement | null) => setSlot("composer", el), [setSlot]);
  const retry = () => {
    clearReconnectTimers();
    retryCount.current = 0;
    setView({ state: "loading" });
    setAttempt((n) => n + 1);
  };
  // It closes when nobody uses it for a while. The agent's next step there opened it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once per step, not as it closes.
  useEffect(() => {
    if (state === "closed") retry();
  }, [step]);
  const working = props.using && !mine;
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
          site={site(url)}
          right={panel.open ? panel.widths[panel.watching ? "browser" : "other"] : 0}
          working={working}
          still={state !== "failed"}
          onBack={() => panel.setPip(false)}
          onExpand={state === "closed" ? undefined : () => panel.setWide(true)}
        >
          {state === "live" ? (
            <div className="browser-place" ref={place} />
          ) : (
            <Away state={state} onRetry={retry} />
          )}
        </SmallWindow>
      )}
      {panel.browserSlot &&
        createPortal(
          <BrowserView
            state={state}
            control={mine ? "person" : "agent"}
            using={props.using}
            asking={props.asking}
            handing={handing}
            handFailed={handFailed}
            onHand={hand}
            onRetry={retry}
            composer={panel.wide ? <div className="browser-composer" ref={composer} /> : undefined}
          >
            <div className="browser-place" ref={place} />
          </BrowserView>,
          panel.browserSlot,
        )}
    </>
  );
}

/** There is no picture to show: on its way, lost, or over. */
function Away({ state, onRetry }: { state: AgentPage["state"]; onRetry: () => void }) {
  if (state === "loading") return <Loading />;
  if (state === "closed") return <p>This browser has closed.</p>;
  return (
    <Notice role="alert" loud={{ label: "Try again", onPick: onRetry }}>
      Cannot show the browser.
    </Notice>
  );
}

/** The page in the panel, and who has it. */
export function BrowserView(props: {
  state: AgentPage["state"];
  control: Control;
  using: boolean;
  asking: boolean;
  handing: boolean;
  handFailed?: boolean;
  onHand: (to: Control) => void;
  onRetry: () => void;
  /** Where the message box goes while the page fills the window. */
  composer?: ReactNode;
  /** The live picture. */
  children: ReactNode;
}) {
  const mine = props.control === "person";
  const now = mine ? "mine" : props.asking ? "asking" : props.using ? "using" : "idle";
  return (
    <>
      {props.state === "live" ? (
        // Inert, so no click or key of the person's reaches the page while their agent has it.
        <div className="browser-page" data-control={props.control} inert={!mine}>
          {props.children}
        </div>
      ) : (
        <div className="browser-page browser-away">
          <Away state={props.state} onRetry={props.onRetry} />
        </div>
      )}
      {(props.state === "live" || props.composer) && (
        <div className="browser-foot" data-wide={props.composer ? true : undefined}>
          <p role="status" className="browser-now">
            <Mascot size={26} className={`mascot ${now === "using" ? "nod" : "bob"}`} />
            {props.state === "live" && (
              <span className="trunc">
                {props.handFailed
                  ? "That did not work. Try again."
                  : {
                      mine: "You have the page.",
                      asking: "Your agent is waiting for your yes.",
                      using: "Your agent is using this page.",
                      idle: "Your agent’s browser.",
                    }[now]}
              </span>
            )}
          </p>
          {props.composer}
          {props.state === "live" && (
            <Button
              small
              kind={mine ? "do" : "other"}
              waiting={props.handing}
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
