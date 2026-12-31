// The frame around every signed-in page: the header, the sidebar, the page, and the panel beside it.
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { AgentPanel, useAgentDrafts, useAgentStates } from "./agent-panel.tsx";
import { AgentsProvider, useAgents } from "./agents.tsx";
import { type Person, useSession } from "./auth.tsx";
import { AgentBrowser } from "./browser-pane.tsx";
import {
  type ChatList,
  type ChatSummary,
  chatsChanged,
  importOldChats,
  listChats,
  newChatId,
  onChatsChange,
  type ReadOlder,
  withPage,
} from "./data/chats.ts";
import {
  dockBadge,
  type Frame,
  forgetTimeZone,
  frameChanges,
  hubReachable,
  loadFrame,
  loadTimeZone,
} from "./data/frame.ts";
import { onUnsaved, type Profile, saveProfile } from "./data/settings.ts";
import { listMembers, type TeamMember } from "./data/team.ts";
import { useMacBrowser } from "./mac-browser.tsx";
import { tellNews } from "./notify.ts";
import { useOwnApps } from "./own-app.tsx";
import { PanelProvider, startWidths, useFocusKept, usePanel } from "./panel.tsx";
import { useUnseen } from "./seen.ts";
import { SharedProvider, sharedAt, useShared } from "./shared.tsx";
import { Side } from "./side.tsx";
import {
  Icon,
  IconButton,
  type Load,
  Loading,
  NotAvailable,
  Notice,
  narrow,
  OpenAgent,
  Unreachable,
  useAgain,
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
  // Asked first, as reading again who is signed in shows "Loading" meanwhile.
  useAgain(
    session.status === "unreachable",
    () => void hubReachable().then((is) => is && session.reload()),
  );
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
        You are no longer in this team.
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
  const [reachable, setReachable] = useState(true);
  const [check, setCheck] = useState(0);
  const was = useRef(true);
  const look = useCallback(
    () =>
      void hubReachable().then((is) => {
        // There again: what did not load meanwhile is read too.
        if (is && !was.current) setCheck((n) => n + 1);
        was.current = is;
        setReachable(is);
      }),
    [],
  );
  // The frame is read by the minute, so that says when the hub went away and when it is back.
  const readFrame = useCallback(async () => {
    try {
      const data = await loadFrame();
      if (!was.current) look();
      return data;
    } catch (error) {
      if (!(error instanceof NotAvailable)) look();
      throw error;
    }
  }, [look]);
  const [frame, retryFrame, refreshFrame] = useFresh(readFrame);
  const [timeZone, setTimeZone] = useState<string>();
  // A change saved on another page shows here at once, without "Loading" or a reload.
  useEffect(() => {
    // One that does not arrive shows with the next page load.
    const readZone = () => void loadTimeZone().then(setTimeZone, () => undefined);
    const refresh = () => {
      refreshFrame();
      readZone();
    };
    forgetTimeZone();
    readZone();
    frameChanges.addEventListener("change", refresh);
    return () => frameChanges.removeEventListener("change", refresh);
  }, [refreshFrame]);
  // Unset until the hub answers; a list that cannot load leaves the hub's line to say so.
  const [list, setList] = useState<ChatList>();
  const person = props.person.id;
  useEffect(() => {
    // The chat of a brief that has come is on the list too.
    if (frame.state === "ready" && tellNews(person, frame.data)) chatsChanged();
  }, [frame, person]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads again once per "Try again" too.
  useEffect(() => {
    let live = true;
    let [asked, shown] = [0, 0];
    const load = () => {
      asked += 1;
      const mine = asked;
      void listChats().then(
        (page) => {
          // One asked for earlier can come later, with the order of before.
          if (!live || mine < shown) return;
          shown = mine;
          setList((now) => withPage(person, now, page));
        },
        () => undefined,
      );
    };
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
  }, [person, check]);
  /** Reads on until there is one that `counts`: a page of others' chats would look like nothing. */
  const readOlder = async (counts: (chat: ChatSummary) => boolean) => {
    let next = list?.next;
    while (next) {
      const page = await listChats(next);
      setList((now) => withPage(person, now, page, true));
      next = page.conversations.some(counts) ? undefined : page.next;
    }
  };
  const chats = list?.chats;
  const [unsaved, setUnsaved] = useState<Profile>();
  useEffect(() => onUnsaved(person, setUnsaved), [person]);
  useEffect(look, [look]);
  // Each read asks WorkOS for the emails too, so not by the minute: once, and after Settings, which is
  // where the team changes.
  const inSettings = useLocation({ select: ({ pathname }) => pathname === "/settings" });
  const [team, setTeam] = useState<readonly TeamMember[]>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads again once per "Try again" too.
  useEffect(() => {
    if (inSettings) return;
    let live = true;
    // One that does not arrive leaves the sidebar without them.
    listMembers().then(
      ({ members }) => live && setTeam(members),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [inSettings, check]);
  return (
    <AgentsProvider chats={chats}>
      <PanelProvider person={person}>
        <SharedProvider
          on={frame.state === "ready" && !!frame.data.shared}
          person={person}
          team={team}
          chats={chats}
        >
          <FrameView
            person={props.person}
            frame={frame}
            reachable={reachable}
            chats={chats}
            onOlder={list?.next ? readOlder : undefined}
            team={team}
            timeZone={timeZone}
            onRetry={() => {
              look();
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
        </SharedProvider>
      </PanelProvider>
    </AgentsProvider>
  );
}

export function FrameView(props: {
  person: Person;
  frame: Load<Frame>;
  reachable: boolean;
  /** The person's conversations, newest first; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  /** Reads older ones; unset when there are none. */
  onOlder?: ReadOlder;
  /** Everyone in the organization, the person included; unset until the hub answers. */
  team?: readonly TeamMember[];
  /** The person's own; this browser's until they give one. */
  timeZone?: string;
  onRetry: () => void;
  onSignOut: () => void;
  signOutFailed?: boolean;
  /** Saves what was set in Settings and did not save before it closed; unset when all is saved. */
  onKeepSettings?: () => void;
  children: ReactNode;
}) {
  const { open: agent, chatId, isStart, title: told } = useAgents();
  const drafts = useAgentDrafts();
  const panel = usePanel();
  useMacBrowser();
  useOwnApps();
  const { pathname } = useLocation();
  const frame = props.frame.state === "ready" ? props.frame.data : undefined;
  // Blank until the hub answers: a conversation of last week must not say "New chat" first. The Inbox
  // has a heading of its own.
  const shared = sharedAt(pathname);
  const sharedChats = useShared().chats;
  const onChat = pathname !== "/inbox" && !shared;
  const title = shared
    ? sharedChats?.find((c) => c.id === shared)?.title
    : onChat &&
      props.chats &&
      (props.chats.find((c) => c.id === chatId)?.title ?? told ?? "New chat");
  const name = frame?.displayName ?? props.person.email ?? "You";
  const openCount = frame?.inboxCount ?? 0;
  const { reachable, chats } = props;
  const { waiting, working } = frame ?? {};
  // The start page shows nothing of the main chat, which is therefore not looked at yet.
  const shownChat = onChat && !isStart ? chatId : undefined;
  const unseen = useUnseen(frame?.unseen, shownChat);
  const stateOf = useAgentStates({ reachable, chats, waiting, working, unseen });

  const { open, leave } = panel;
  const now = useRef(panel);
  now.current = panel;
  const button = useRef<HTMLButtonElement>(null);
  const kept = useFocusKept(open ? undefined : () => button.current?.focus());
  // On a narrow screen the panel covers the page, and in a small window the sidebar does, so following
  // a link closes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per page change.
  useEffect(() => {
    now.current.tuckSide();
    if (narrow() && now.current.open) now.current.toggle();
  }, [pathname]);
  // A browser drops the keyboard where what it was on is hidden.
  const sideButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const side = document.getElementById("side");
    if (!panel.side && side?.contains(document.activeElement)) sideButton.current?.focus();
  }, [panel.side]);
  const lies = panel.side && !panel.sideWidth;
  const putAway = useCallback(() => {
    now.current.tuckSide();
    sideButton.current?.focus();
  }, []);
  useEffect(() => {
    if (!lies) return;
    const listen = (event: KeyboardEvent) => {
      // An open menu or question has taken it by now; what is typed in the panel has its own use for it.
      const typing = ".app-panel :is(input, textarea, [role=tablist])";
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (!(event.target as Element).closest?.(typing)) putAway();
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, [lies, putAway]);
  // Settings opens over the conversation, which stays the page.
  const page = onChat ? chatId : pathname;
  const last = useRef({ page, chatId });
  useEffect(() => {
    const was = last.current;
    last.current = { page, chatId };
    if (was.page !== page) leave(!!was.chatId && was.chatId !== chatId);
  }, [page, chatId, leave]);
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
  /** What the page and the panel share: the window, without the sidebar where that is beside them. */
  const room = () => (globalThis.innerWidth || 1280) - panel.sideWidth;
  const share = (100 * panel.widths[kind]) / room();
  const state = stateOf(agent);
  const app = (
    <div
      className="app"
      data-panel={open ? "open" : "closed"}
      data-side={panel.side || undefined}
      data-wide={wide || undefined}
    >
      <header className="app-header">
        <IconButton
          label="Sidebar"
          icon="sidebar"
          className="panel-button"
          ref={sideButton}
          aria-expanded={panel.side}
          aria-controls="side"
          onClick={panel.toggleSide}
        />
        <span className="app-title trunc">{title}</span>
        <Link
          to="/chat/$id"
          params={{ id: newChatId() }}
          search={{ agent: agent.id }}
          className="btn other new-chat"
        >
          <Icon name="plus" />
          New chat
        </Link>
        {/* The hub's stand-in under eve dev, marked where it is always seen. */}
        {props.person.standIn && <span className="stand-in">Stand-in person</span>}
        <IconButton
          label={agent.name}
          icon="panel"
          className="panel-button"
          ref={button}
          aria-expanded={open}
          onClick={panel.toggle}
        />
      </header>
      <Side
        person={props.person}
        name={name}
        inboxCount={openCount}
        stateOf={stateOf}
        chats={chats}
        team={props.team}
        onSignOut={props.onSignOut}
      />
      {/* Takes the press beside it, so that closing it presses nothing on the page. */}
      {lies && (
        // biome-ignore lint/a11y/noStaticElementInteractions: for the pointer; the keyboard has Escape and the button.
        <div role="presentation" className="side-beside" onClick={putAway} />
      )}
      <Group
        className="app-body"
        disabled={wide}
        // Where this browser last left the edge, until the person moves it here.
        defaultLayout={open ? { page: 100 - share, [kind]: share } : undefined}
        onLayoutChanged={(layout, { isUserInteraction }) => {
          const size = layout[kind];
          if (isUserInteraction && size) {
            panel.setWidth(kind, Math.round((size * room()) / 100));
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
                <Notice role="alert">Could not sign out. Try again.</Notice>
              </div>
            )}
            {props.onKeepSettings && (
              <div className="banner">
                <Notice role="alert" loud={{ label: "Try again", onPick: props.onKeepSettings }}>
                  Could not save your settings.
                </Notice>
              </div>
            )}
            {props.children}
            {/* A conversation has it itself, and says what its agent does there. */}
            {!onChat && <AgentBrowser used={false} using={false} asking={false} />}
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
              state={state}
              chats={props.chats}
              unseen={unseen}
              onOlder={props.onOlder}
              chatId={shownChat}
              timeZone={props.timeZone}
            />
          </Panel>
        )}
      </Group>
    </div>
  );
  return <OpenAgent value={{ character: agent.character, state }}>{app}</OpenAgent>;
}
