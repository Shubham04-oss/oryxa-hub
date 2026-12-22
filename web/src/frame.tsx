// The frame around every signed-in page: navigation, whether something needs you, and the way out.
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useState } from "react";
import { type Person, useSession } from "./auth.tsx";
import { AppElement } from "./browser-pane.tsx";
import {
  type ChatSummary,
  chatsAreStandIn,
  importOldChats,
  listChats,
  newChatId,
  onChatsChange,
} from "./data/chats.ts";
import {
  dockBadge,
  type Frame,
  frameChanges,
  frameIsStandIn,
  hubReachable,
  loadFrame,
} from "./data/frame.ts";
import {
  AgentStateMarker,
  Empty,
  Icon,
  type Load,
  Loading,
  Mascot,
  StandIn,
  Unreachable,
  useLoad,
  waited,
} from "./ui.tsx";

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
  if (session.status === "unreachable")
    return (
      <main className="bare">
        <Unreachable onRetry={session.reload} />
      </main>
    );
  if (session.status === "removed") return <Removed onSignOut={session.signOut} />;
  if (!session.person)
    return (
      <main className="bare">
        <Loading />
      </main>
    );
  return (
    // One frame per person, so nothing one person loaded is ever shown to the next.
    <SignedInFrame
      key={session.person.id}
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
    <main className="bare">
      <p className="notice" role="alert">
        Not available.
      </p>
      <button type="button" className="button" onClick={onSignOut}>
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
  const [frame, retryFrame, updateFrame] = useLoad(loadFrame);
  // A change saved on another page shows here at once, without "Loading" or a reload.
  useEffect(() => {
    const refresh = () =>
      void loadFrame().then(
        (fresh) => updateFrame(() => fresh),
        // the next page load shows it
        () => undefined,
      );
    frameChanges.addEventListener("change", refresh);
    return () => frameChanges.removeEventListener("change", refresh);
  }, [updateFrame]);
  const [reachable, setReachable] = useState(true);
  const [check, setCheck] = useState(0);
  // Unset until the hub answers; a list that cannot load leaves the hub's line to say so.
  const [chats, setChats] = useState<readonly ChatSummary[]>();
  const person = props.person.id;
  useEffect(() => {
    let live = true;
    const load = () =>
      void listChats().then(
        (list) => live && setChats(list),
        () => undefined,
      );
    // First, the conversations an earlier version kept in this browser; one that fails waits for
    // the next load.
    void importOldChats(person)
      .catch(() => undefined)
      .then(load);
    const stop = onChatsChange(load);
    return () => {
      live = false;
      stop();
    };
  }, [person]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-checks once per "Try again".
  useEffect(() => {
    void hubReachable().then(setReachable);
  }, [check]);
  return (
    <FrameView
      person={props.person}
      frame={frame}
      reachable={reachable}
      chats={chats}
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

const titles = [
  ["/today", "Today"],
  ["/inbox", "Inbox"],
  ["/agents", "Agents"],
  ["/settings", "Settings"],
] as const;

// The sidebar sits over the page on a narrow screen, so it starts closed there.
const narrow = () =>
  typeof window !== "undefined" && window.matchMedia("(max-width: 47.99rem)").matches;

export function FrameView(props: {
  person: Person;
  frame: Load<Frame>;
  reachable: boolean;
  /** The person's conversations, newest first; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  onRetry: () => void;
  onSignOut: () => void;
  signOutFailed?: boolean;
  children: ReactNode;
}) {
  const [sideOpen, setSideOpen] = useState(() => !narrow());
  const [app, setApp] = useState<HTMLElement | null>(null);
  const sideId = useId();
  const menuId = useId();
  const { pathname } = useLocation();
  const frame = props.frame.state === "ready" ? props.frame.data : undefined;
  const chats = props.chats ?? [];
  const onChat = pathname === "/" || pathname.startsWith("/chat/");
  const chatId = onChat ? pathname.slice("/chat/".length) : undefined;
  const title = onChat
    ? (chats.find((c) => c.id === chatId)?.title ?? "New conversation")
    : titles.find(([path]) => pathname.startsWith(path))?.[1];
  const name = frame?.displayName ?? props.person.email ?? "You";
  const open = frame?.inboxCount ?? 0;
  const count = open > 0 && (
    <span className="count">
      <span aria-hidden="true">{open}</span>
      <span className="sr-only"> ({open} open)</span>
    </span>
  );
  // On a narrow screen the sidebar covers the page, so following a link closes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per page change.
  useEffect(() => {
    if (narrow()) setSideOpen(false);
  }, [pathname]);
  // The Mac app's View → Toggle Sidebar sends this (desktop/src/main.ts).
  useEffect(() => {
    const toggle = () => setSideOpen((isOpen) => !isOpen);
    addEventListener("oryxa-hub:toggle-sidebar", toggle);
    return () => removeEventListener("oryxa-hub:toggle-sidebar", toggle);
  }, []);
  // In the Mac app the Dock shows the open count, through the web's own Badging API; 0 and
  // signing out clear it.
  useEffect(() => {
    const badge = dockBadge(open);
    if (badge === undefined || !document.documentElement.classList.contains("mac-app")) return;
    void navigator.setAppBadge(badge);
    return () => void navigator.clearAppBadge();
  }, [open]);
  return (
    <div className="app" data-side={sideOpen ? "open" : "closed"} ref={setApp}>
      <header className="app-header">
        <button
          type="button"
          className="icon-button"
          aria-expanded={sideOpen}
          aria-controls={sideId}
          onClick={() => setSideOpen(!sideOpen)}
        >
          <Icon name="sidebar" />
          <span className="sr-only">Navigation</span>
          {/* What needs you stays in sight when the navigation is hidden. */}
          {!sideOpen && count}
        </button>
        {title && <span className="app-title">{title}</span>}
        <Link to="/chat/$id" params={{ id: newChatId() }} className="button pill new-chat">
          <Icon name="plus" />
          New chat
        </Link>
        {/* The hub's stand-in under eve dev, marked where it is always seen. */}
        {props.person.standIn && <span className="stand-in">Stand-in person</span>}
        <button type="button" className="account-button" popoverTarget={menuId}>
          <span className="avatar" aria-hidden="true">
            {name.slice(0, 1).toUpperCase()}
          </span>
          <span className="account-label">{name}</span>
          <span className="sr-only">, account</span>
          <Icon name="chevron" />
        </button>
        <div id={menuId} popover="auto" className="menu">
          <p className="menu-name">{name}</p>
          <p className="caption">{props.person.organizationName}</p>
          {frameIsStandIn && <StandIn />}
          <button type="button" className="menu-item" onClick={props.onSignOut}>
            Sign out
          </button>
        </div>
      </header>
      <nav id={sideId} className="app-side" aria-label="Main" hidden={!sideOpen}>
        <div className="side-inner">
          <Link to="/agents/$id" params={{ id: "main" }} className="agent-tile">
            <Mascot size={72} className="mascot agent-tile-mascot" />
            <span className="agent-tile-name">Your agent</span>
            <span className="agent-tile-state">
              Main agent ·{" "}
              <AgentStateMarker
                state={props.reachable ? (frame?.agentState ?? "idle") : "unreachable"}
              />
            </span>
          </Link>
          <ul className="nav-list">
            <li>
              <Link to="/today" className="nav-item">
                <Icon name="today" />
                Today
              </Link>
            </li>
            <li>
              <Link
                to="/"
                className="nav-item"
                aria-current={onChat ? "page" : undefined}
                activeOptions={{ exact: true }}
              >
                <Icon name="chat" />
                Chat
              </Link>
            </li>
            <li>
              <Link to="/inbox" className="nav-item">
                <Icon name="inbox" />
                Inbox
                {count}
              </Link>
            </li>
            <li>
              <Link to="/agents" className="nav-item" activeOptions={{ exact: false }}>
                <Icon name="agents" />
                Agents
              </Link>
            </li>
            <li>
              <Link to="/settings" className="nav-item">
                <Icon name="settings" />
                Settings
              </Link>
            </li>
          </ul>
          <section className="side-chats" aria-labelledby={`${sideId}-chats`}>
            <h2 id={`${sideId}-chats`} className="side-heading">
              Chats with your agent {chatsAreStandIn && <StandIn />}
            </h2>
            {props.chats === undefined ? null : chats.length === 0 ? (
              <Empty>No conversations yet.</Empty>
            ) : (
              <ul className="chat-list">
                {chats.map((chat) => (
                  <li key={chat.id}>
                    <Link
                      to="/chat/$id"
                      params={{ id: chat.id }}
                      className="chat-row"
                      aria-current={chat.id === chatId ? "page" : undefined}
                    >
                      <span className="trunc">{chat.title}</span>
                      <span className="caption" title={new Date(chat.lastActive).toLocaleString()}>
                        {waited(chat.lastActive)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </nav>
      <main className="app-main">
        {!props.reachable && (
          // The page underneath stays as it was.
          <p className="banner" role="alert">
            Cannot reach the hub.{" "}
            <button type="button" className="button small" onClick={props.onRetry}>
              Try again
            </button>
          </p>
        )}
        {props.signOutFailed && (
          <p className="banner" role="alert">
            Sign-out did not reach the hub. Try again.
          </p>
        )}
        <AppElement value={app}>{props.children}</AppElement>
      </main>
    </div>
  );
}
