// The frame around every signed-in page: navigation, whether something needs you, and the way out.
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { type Person, useSession } from "./auth.tsx";
import { type Frame, frameIsStandIn, hubReachable, loadFrame } from "./data/frame.ts";
import { AgentStateMarker, type Load, StandIn, Unreachable, useLoad } from "./ui.tsx";

export function AppFrame() {
  const session = useSession();
  const navigate = useNavigate();
  useEffect(() => {
    // Signed out: the sign-in page, which returns here afterwards.
    if (session.status === "signed-out") {
      const { pathname, search } = window.location;
      void navigate({ to: "/sign-in", search: { returnTo: pathname + search }, replace: true });
    }
  }, [session.status, navigate]);
  if (session.status === "unreachable") return <Unreachable onRetry={session.reload} />;
  if (session.status === "removed") return <Removed onSignOut={session.signOut} />;
  if (!session.person) return <p className="muted">Loading</p>;
  return (
    <SignedInFrame
      person={session.person}
      onSignOut={session.signOut}
      signOutFailed={session.signOutFailed}
    >
      <Outlet />
    </SignedInFrame>
  );
}

/** Removed from the organization: nothing here works any more, so only the way out is offered. */
export function Removed({ onSignOut }: { onSignOut: () => void }) {
  return (
    <main className="frame-main">
      <p role="alert">Not available.</p>
      <button type="button" onClick={onSignOut}>
        Sign out
      </button>
    </main>
  );
}

function SignedInFrame(props: {
  person: Person;
  onSignOut: () => void;
  signOutFailed: boolean;
  children: ReactNode;
}) {
  const [frame, retryFrame] = useLoad(loadFrame);
  const [reachable, setReachable] = useState(true);
  const [check, setCheck] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-checks once per "Try again".
  useEffect(() => {
    void hubReachable().then(setReachable);
  }, [check]);
  return (
    <FrameView
      person={props.person}
      frame={frame}
      reachable={reachable}
      onRetry={() => {
        setCheck((n) => n + 1);
        retryFrame();
      }}
      onSignOut={props.onSignOut}
      signOutFailed={props.signOutFailed}
    >
      {props.children}
    </FrameView>
  );
}

const pages = [
  { to: "/today", label: "Today" },
  { to: "/inbox", label: "Inbox" },
  { to: "/agents", label: "Agents" },
  { to: "/settings", label: "Settings" },
] as const;

export function FrameView(props: {
  person: Person;
  frame: Load<Frame>;
  reachable: boolean;
  onRetry: () => void;
  onSignOut: () => void;
  signOutFailed?: boolean;
  children: ReactNode;
}) {
  const [navOpen, setNavOpen] = useState(false);
  const { pathname } = useLocation();
  const frame = props.frame.state === "ready" ? props.frame.data : undefined;
  const onChat = pathname === "/" || pathname.startsWith("/chat");
  return (
    <div className="frame">
      {!props.reachable && (
        // The page underneath stays as it was.
        <p className="banner" role="alert">
          Cannot reach the hub.{" "}
          <button type="button" onClick={props.onRetry}>
            Try again
          </button>
        </p>
      )}
      <nav className="frame-nav" aria-label="Main" data-open={navOpen}>
        <button
          type="button"
          className="frame-nav-toggle"
          aria-expanded={navOpen}
          onClick={() => setNavOpen(!navOpen)}
        >
          Menu
        </button>
        <div className="frame-nav-items">
          <ul className="plain">
            <li>
              <Link
                to="/"
                aria-current={onChat ? "page" : undefined}
                activeOptions={{ exact: true }}
              >
                Chat
              </Link>
            </li>
            {pages.map((page) => (
              <li key={page.to}>
                <Link to={page.to} activeOptions={{ exact: page.to !== "/agents" }}>
                  {page.label}
                </Link>
                {page.to === "/inbox" && frame && frame.inboxCount > 0 && (
                  <span> ({frame.inboxCount} open)</span>
                )}
              </li>
            ))}
          </ul>
          <p>
            Agent:{" "}
            <AgentStateMarker
              state={props.reachable ? (frame?.agentState ?? "idle") : "unreachable"}
            />
          </p>
          <section aria-label="Account">
            <p>
              {frame?.displayName ?? props.person.email}
              {props.person.standIn && <span className="stand-in">Stand-in person</span>}
              <br />
              <span className="muted">{props.person.organizationName}</span>
            </p>
            {frameIsStandIn && <StandIn />}
            <p>
              <button type="button" onClick={props.onSignOut}>
                Sign out
              </button>
            </p>
            {props.signOutFailed && (
              <p role="alert" className="error">
                Sign-out did not reach the hub. Try again.
              </p>
            )}
          </section>
        </div>
      </nav>
      <main className="frame-main">{props.children}</main>
    </div>
  );
}
