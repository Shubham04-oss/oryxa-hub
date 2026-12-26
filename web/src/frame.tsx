// The frame around every signed-in page: the header, the page, and the panel beside it.
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { AgentPanel, useAgentDrafts } from "./agent-panel.tsx";
import { type Person, useSession } from "./auth.tsx";
import {
  type ChatSummary,
  importOldChats,
  listChats,
  newChatId,
  onChatsChange,
} from "./data/chats.ts";
import {
  dockBadge,
  type Frame,
  frameChanges,
  hubReachable,
  loadFrame,
  loadTimeZone,
} from "./data/frame.ts";
import { onUnsaved, type Profile, saveProfile } from "./data/settings.ts";
import { MainAgentProvider, useMainAgent } from "./main-agent.tsx";
import { Menu } from "./menu.tsx";
import { PanelProvider, startWidths, useFocusKept, usePanel } from "./panel.tsx";
import {
  Icon,
  IconButton,
  type Load,
  Loading,
  Notice,
  narrow,
  Unreachable,
  useFresh,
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
      <Notice role="alert" quiet={{ label: "Sign out", onPick: onSignOut }}>
        Not available.
      </Notice>
    </main>
  );
}

function SignedInFrame(props: {
  person: Person;
  onSignOut: () => void;
  signOutFailed: boolean;
  children: ReactNode;
}) {
  const [frame, retryFrame, refreshFrame] = useFresh(loadFrame);
  const [timeZone, setTimeZone] = useState<string>();
  // A change saved on another page shows here at once, without "Loading" or a reload.
  useEffect(() => {
    // One that does not arrive shows with the next page load.
    const readZone = () => void loadTimeZone().then(setTimeZone, () => undefined);
    const refresh = () => {
      refreshFrame();
      readZone();
    };
    readZone();
    frameChanges.addEventListener("change", refresh);
    return () => frameChanges.removeEventListener("change", refresh);
  }, [refreshFrame]);
  const [reachable, setReachable] = useState(true);
  const [check, setCheck] = useState(0);
  // Unset until the hub answers; a list that cannot load leaves the hub's line to say so.
  const [chats, setChats] = useState<readonly ChatSummary[]>();
  const person = props.person.id;
  useEffect(() => {
    let live = true;
    const load = () =>
      void listChats(person).then(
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
  const [unsaved, setUnsaved] = useState<Profile>();
  useEffect(() => onUnsaved(person, setUnsaved), [person]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-checks once per "Try again".
  useEffect(() => {
    void hubReachable().then(setReachable);
  }, [check]);
  return (
    <MainAgentProvider>
      <PanelProvider person={person}>
        <FrameView
          person={props.person}
          frame={frame}
          reachable={reachable}
          chats={chats}
          timeZone={timeZone}
          onRetry={() => {
            setCheck((n) => n + 1);
            retryFrame();
          }}
          onSignOut={props.onSignOut}
          signOutFailed={props.signOutFailed}
          onKeepSettings={
            unsaved &&
            (() =>
              void saveProfile(unsaved).then(
                () => setUnsaved(undefined),
                () => undefined,
              ))
          }
        >
          {props.children}
        </FrameView>
      </PanelProvider>
    </MainAgentProvider>
  );
}

export function FrameView(props: {
  person: Person;
  frame: Load<Frame>;
  reachable: boolean;
  /** The person's conversations, newest first; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  /** The person's own; this browser's until they give one. */
  timeZone?: string;
  onRetry: () => void;
  onSignOut: () => void;
  signOutFailed?: boolean;
  /** Saves what was set in Settings and did not save before it closed; unset when all is saved. */
  onKeepSettings?: () => void;
  children: ReactNode;
}) {
  const agent = useMainAgent();
  const drafts = useAgentDrafts();
  const panel = usePanel();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const frame = props.frame.state === "ready" ? props.frame.data : undefined;
  const openChat = pathname.startsWith("/chat/") ? pathname.slice("/chat/".length) : undefined;
  // Settings opens over a conversation, which goes on behind it and stays the one that is open.
  const [chatId, setChatId] = useState(openChat);
  if (openChat && openChat !== chatId) setChatId(openChat);
  // Blank until the hub answers: a conversation of last week must not say "New chat" first. Today
  // and Inbox have a heading of their own.
  const onChat = pathname !== "/today" && pathname !== "/inbox";
  const title =
    onChat && props.chats && (props.chats.find((c) => c.id === chatId)?.title ?? "New chat");
  const name = frame?.displayName ?? props.person.email ?? "You";
  const openCount = frame?.inboxCount ?? 0;

  const { open, leave } = panel;
  const now = useRef(panel);
  now.current = panel;
  const button = useRef<HTMLButtonElement>(null);
  const kept = useFocusKept(open ? undefined : () => button.current?.focus());
  // On a narrow screen the panel covers the page, so following a link closes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per page change.
  useEffect(() => {
    if (narrow() && now.current.open) now.current.toggle();
  }, [pathname]);
  const lastChat = useRef(chatId);
  useEffect(() => {
    if (lastChat.current && lastChat.current !== chatId) leave();
    lastChat.current = chatId;
  }, [chatId, leave]);
  // The Mac app's View → Show or Hide Panel sends this (desktop/src/main.ts).
  useEffect(() => {
    const listen = () => now.current.toggle();
    addEventListener("oryxa-hub:toggle-sidebar", listen);
    return () => removeEventListener("oryxa-hub:toggle-sidebar", listen);
  }, []);
  // In the Mac app the Dock shows the open count, through the web's own Badging API; 0 and
  // signing out clear it.
  useEffect(() => {
    const badge = dockBadge(openCount);
    if (badge === undefined || !document.documentElement.classList.contains("mac-app")) return;
    void navigator.setAppBadge?.(badge);
    return () => void navigator.clearAppBadge?.();
  }, [openCount]);

  // A page beside the chat has its own width, and so its own place in the group's memory.
  const kind = panel.watching ? "browser" : "other";
  const wide = open && panel.wide && panel.watching;
  const share = (100 * panel.widths[kind]) / (globalThis.innerWidth || 1280);
  return (
    <div className="app" data-panel={open ? "open" : "closed"} data-wide={wide || undefined}>
      <header className="app-header">
        <span className="app-title trunc">{title}</span>
        <Link to="/chat/$id" params={{ id: newChatId() }} className="btn other new-chat">
          <Icon name="plus" />
          New chat
        </Link>
        {/* The hub's stand-in under eve dev, marked where it is always seen. */}
        {props.person.standIn && <span className="stand-in">Stand-in person</span>}
        <Menu
          label="Account"
          width={184}
          trigger={
            <button type="button" className="account-button">
              <span className="avatar" aria-hidden="true">
                {name.slice(0, 1).toUpperCase()}
              </span>
              <span className="account-label trunc">{name}</span>
              <span className="sr-only">, account</span>
              <Icon name="chevron" />
            </button>
          }
          items={[
            {
              id: "inbox",
              name: "Inbox",
              icon: "bell",
              more: openCount ? String(openCount) : undefined,
              onPick: () => void navigate({ to: "/inbox" }),
            },
            {
              id: "today",
              name: "Today",
              icon: "calendar",
              onPick: () => void navigate({ to: "/today" }),
            },
            {
              id: "settings",
              name: "Settings",
              icon: "settings",
              // The Mac app's own menu has the shortcut; a browser does not.
              more: document.documentElement.classList.contains("mac-app") ? "⌘," : undefined,
              onPick: () => void navigate({ to: "/settings" }),
            },
            {
              id: "sign-out",
              name: "Sign out",
              icon: "sign-out",
              ruleAbove: true,
              onPick: props.onSignOut,
            },
          ]}
        />
        <IconButton
          label={agent.name}
          icon="panel"
          className="panel-button"
          ref={button}
          aria-expanded={open}
          onClick={panel.toggle}
        />
      </header>
      <Group
        className="app-body"
        disabled={wide}
        // Where this browser last left the edge, until the person moves it here.
        defaultLayout={open ? { page: 100 - share, [kind]: share } : undefined}
        onLayoutChanged={(layout, { isUserInteraction }) => {
          const size = layout[kind];
          if (isUserInteraction && size) {
            panel.setWidth(kind, Math.round((size * globalThis.innerWidth) / 100));
          }
        }}
      >
        <Panel id="page" className="app-page" minSize="22rem">
          <main className="app-main">
            {!props.reachable && (
              // The page underneath stays as it was.
              <div className="banner">
                <Unreachable onRetry={props.onRetry} />
              </div>
            )}
            {props.signOutFailed && (
              <div className="banner">
                <Notice role="alert">Sign-out did not reach the hub. Try again.</Notice>
              </div>
            )}
            {props.onKeepSettings && (
              <div className="banner">
                <Notice role="alert" loud={{ label: "Try again", onPick: props.onKeepSettings }}>
                  Your settings did not save.
                </Notice>
              </div>
            )}
            {props.children}
          </main>
        </Panel>
        {open && !wide && (
          <Separator
            id="edge"
            className="edge"
            aria-label="Panel width"
            // Its own value is the page's share, in percent.
            aria-valuetext={`${panel.widths[kind]} pixels`}
            title="Drag to resize. Double-click to reset."
          />
        )}
        {open && (
          <Panel
            id={kind}
            className="app-panel"
            defaultSize={startWidths[kind]}
            minSize={260}
            maxSize={868}
            groupResizeBehavior="preserve-pixel-size"
            {...kept}
          >
            <AgentPanel
              drafts={drafts}
              reachable={props.reachable}
              chats={props.chats}
              chatId={chatId}
              timeZone={props.timeZone}
            />
          </Panel>
        )}
      </Group>
    </div>
  );
}
