// The agent's browser, live beside the chat: watch it, take it over, give it back (ORY-389).
import type { EveMessage } from "eve/react";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { isCode } from "./data/auth.ts";
import { type Control, handBrowser, loadBrowser } from "./data/browser.ts";
import { field, site } from "./tool-row.tsx";
import { Empty, Icon, Loading, narrow } from "./ui.tsx";

/** The app's frame, once drawn: the pane is its third column and the pane's button its header's last. */
export const AppElement = createContext<HTMLElement | null>(null);

/** The player's file did not arrive: said as a picture that was lost, with its "Try again". */
function Unshown({ onLost }: { url: string; onLost: () => void }): ReactNode {
  useEffect(onLost, [onLost]);
  return null;
}
const LiveView = lazy<typeof Unshown>(() =>
  import("./live-view.tsx").catch(() => ({ default: Unshown })),
);

export type BrowserAt = { id: string; url: string };

/** The browser this conversation's agent was last in, by what its last finished step returned. */
export function lastBrowser(messages: readonly EveMessage[]): BrowserAt | undefined {
  for (const { parts } of messages.toReversed()) {
    for (const part of parts.toReversed()) {
      if (part.type !== "tool" || !part.name.startsWith("browser_")) continue;
      const id = field(part.output, "browser");
      const url = field(part.output, "url");
      if (typeof id === "string" && typeof url === "string") return { id, url };
    }
  }
  return undefined;
}

type View =
  | { state: "loading" | "failed" | "closed" | "none" }
  | { state: "live"; url: string; control: Control };

export function AgentBrowser(props: {
  at: BrowserAt;
  /** A turn is running. */
  using: boolean;
  /** An approval to act on a site is waiting. */
  asking: boolean;
  onGivenBack: () => void;
}) {
  const app = useContext(AppElement);
  const { id, url } = props.at;
  const [open, setOpen] = useState(
    // With the navigation open there is room for all three only on a wide window (styles/frame.css).
    () => !narrow(app?.dataset.side === "open" ? "61.99rem" : undefined),
  );
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<View>({ state: "loading" });
  /** The person has seen it or asked for it, so its end is said. */
  const known = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const [handing, setHanding] = useState(false);
  const [handFailed, setHandFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: connects anew once per "Try again".
  useEffect(() => {
    if (!open) return;
    let current = true;
    const check = () =>
      void loadBrowser(id).then(
        (fresh) => {
          if (!current) return;
          known.current = true;
          // The address it is connected with stays: another would start the picture again.
          setView((was) =>
            was.state === "live" ? { ...was, control: fresh.control } : { state: "live", ...fresh },
          );
        },
        (error) => {
          if (!current) return;
          if (!isCode(error, "browser_not_found"))
            return setView((was) => (was.state === "live" ? was : { state: "failed" }));
          clearInterval(timer);
          // An old conversation's browser is long gone: there is nothing to say about it.
          setView({ state: known.current ? "closed" : "none" });
        },
      );
    check();
    // ponytail: a browser that ended is noticed within a minute.
    const timer = setInterval(check, 60_000);
    return () => {
      current = false;
      clearInterval(timer);
      // Shown again, it connects anew: an address works for five minutes.
      setView((was) => (was.state === "live" ? { state: "loading" } : was));
    };
  }, [id, open, attempt]);
  const onLost = useCallback(() => {
    setView({ state: "failed" });
    // Lost because it ended, or only the connection? The next check connects again either way.
    loadBrowser(id).catch((error) => {
      if (isCode(error, "browser_not_found")) setView({ state: "closed" });
    });
  }, [id]);
  const hand = (control: Control) => {
    setHanding(true);
    setHandFailed(false);
    handBrowser(id, control)
      .then(
        () => {
          setView((was) => (was.state === "live" ? { ...was, control } : was));
          if (control === "agent") props.onGivenBack();
        },
        () => setHandFailed(true),
      )
      .finally(() => setHanding(false));
  };
  const header = app?.querySelector(".app-header");
  if (!app || !header || view.state === "none") return null;
  return (
    <>
      {createPortal(
        <button
          type="button"
          className="icon-button"
          ref={toggle}
          aria-expanded={open}
          title={open ? "Hide the browser" : "Show the browser"}
          onClick={() => {
            known.current = true;
            setOpen(!open);
          }}
        >
          <Icon name="pane" />
          <span className="sr-only">{open ? "Hide the browser" : "Show the browser"}</span>
        </button>,
        header,
      )}
      {open &&
        createPortal(
          <BrowserView
            url={url}
            state={view.state}
            control={view.state === "live" ? view.control : "agent"}
            using={props.using}
            asking={props.asking}
            handing={handing}
            handFailed={handFailed}
            onHide={() => {
              setOpen(false);
              // The button pressed goes away, so the keyboard moves to the one that brings it back.
              toggle.current?.focus();
            }}
            onHand={hand}
            onRetry={() => {
              setView({ state: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            {view.state === "live" && (
              <Suspense fallback={<Loading />}>
                <LiveView url={view.url} onLost={onLost} />
              </Suspense>
            )}
          </BrowserView>,
          app,
        )}
    </>
  );
}

export function BrowserView(props: {
  url: string;
  state: "loading" | "live" | "failed" | "closed";
  control: Control;
  using: boolean;
  asking: boolean;
  handing: boolean;
  handFailed?: boolean;
  onHide: () => void;
  onHand: (to: Control) => void;
  onRetry: () => void;
  /** The live picture. */
  children: ReactNode;
}) {
  const mine = props.control === "person";
  const now = mine ? "mine" : props.asking ? "asking" : props.using ? "using" : "idle";
  return (
    <aside className="browser" aria-label="Browser">
      <header className="browser-head">
        {/* The address is the agent's last step's: the person may have moved on from it since. */}
        <span className="browser-site">
          {mine ? `Last on ${site(props.url)}` : site(props.url)}
        </span>
        {!mine && <span className="browser-path trunc">{pathOf(props.url)}</span>}
        <button type="button" className="icon-button" onClick={props.onHide}>
          <Icon name="close" />
          <span className="sr-only">Hide the browser</span>
        </button>
      </header>
      {props.state === "live" ? (
        // Inert, so no click or key of the person's reaches the page while their agent has it.
        <div className="browser-page" data-control={props.control} inert={!mine}>
          {props.children}
        </div>
      ) : (
        <div className="browser-page">
          {props.state === "loading" && <Loading />}
          {props.state === "closed" && (
            <Empty>This browser has closed. Ask your agent to open the page again.</Empty>
          )}
          {props.state === "failed" && (
            <p className="notice" role="alert">
              Cannot show the browser.{" "}
              <button type="button" className="button small" onClick={props.onRetry}>
                Try again
              </button>
            </p>
          )}
        </div>
      )}
      {props.state === "live" && (
        <div className="browser-foot">
          <p role="status" className="browser-now" data-now={now}>
            {props.handFailed
              ? "That did not work. Try again."
              : {
                  mine: "You have the page. Your agent waits.",
                  asking: "Your agent is waiting for your yes",
                  using: "Your agent is using this page",
                  idle: "Your agent's browser",
                }[now]}
          </p>
          <button
            type="button"
            className={mine ? "button small solid" : "button small"}
            // Not disabled, which would drop the keyboard's place each time the page changes hands.
            aria-disabled={props.handing || undefined}
            onClick={() => props.handing || props.onHand(mine ? "agent" : "person")}
          >
            {mine ? "Give back" : "Take over"}
          </button>
        </div>
      )}
    </aside>
  );
}

function pathOf(url: string): string {
  try {
    const { pathname } = new URL(url);
    return pathname === "/" ? "" : pathname;
  } catch {
    return "";
  }
}
