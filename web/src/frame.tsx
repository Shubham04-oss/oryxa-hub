// The window around every signed-in page: the sheets on its frost, the sidebar, the tabs, the tools beside a
// chat, and the message box, which is one thing wherever the page has it. room.ts says where each stands.

import { Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { type MotionValue, useMotionValueEvent } from "motion/react-sync";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { AgentTool, useAgentDrafts, useAgentStates } from "./agent-panel.tsx";
import { AgentsProvider, useAgents } from "./agents.tsx";
import { type Person, useSession } from "./auth.tsx";
import { AgentBrowser } from "./browser-pane.tsx";
import {
  type ChatList,
  type ChatSummary,
  chatsChanged,
  importOldChats,
  keepRow,
  keptRow,
  listChats,
  onChatsChange,
  type ReadOlder,
  withPage,
} from "./data/chats.ts";
import type { Kept } from "./data/documents.ts";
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
import { isOldMac } from "./data/this-mac.ts";
import { DeskHead } from "./desk.tsx";
import { DocumentsPanel } from "./document.tsx";
import { Drawer } from "./drawer.tsx";
import { FilesTool, filesOf } from "./files.tsx";
import { askFind, Find } from "./find.tsx";
import { MacBrowser, useMacBrowser } from "./mac-browser.tsx";
import { useNoticePictures } from "./notice-picture.tsx";
import { tellNews } from "./notify.ts";
import { NowProvider } from "./now.ts";
import { useEscape } from "./over.ts";
import { useOwnApps } from "./own-app.tsx";
import {
  PanelProvider,
  type PanelView,
  PlanProvider,
  placed,
  ToolPlace,
  useFocusKept,
  usePanel,
  useSlot,
  useSlots,
  useSplit,
} from "./panel.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { NativeTips } from "./parts/tip.tsx";
import { Rail, useSharedNews, useTools } from "./rail.tsx";
import {
  type Ask,
  covers,
  hasSideRoom,
  type Plan,
  planOf,
  SPLIT,
  useMoving,
  useRoom,
} from "./room.ts";
import { useUnseen } from "./seen.ts";
import { ChatsTool } from "./sessions.tsx";
import { SharedProvider, sharedAt, useShared } from "./shared.tsx";
import { isLed, poseOf, SideRows } from "./side.tsx";
import { Bad, Foot, NotInTeam, Says, Stairs } from "./stairs.tsx";
import { TabRow, TabsProvider, useStanding, useTabKeys, useTabs } from "./tabs.tsx";
import { Times, TimesProvider } from "./times.tsx";
import {
  type AgentState,
  CapButton,
  Icon,
  IconButton,
  type Load,
  Loading,
  NotAvailable,
  Notice,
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
      const returnTo = session.hasLeft ? "/" : pathname + search;
      void navigate({ to: "/sign-in", search: { returnTo }, replace: true });
    }
  }, [session.status, session.hasLeft, navigate]);
  // Asked first, as reading again who is signed in shows "Loading" meanwhile.
  useAgain(
    session.status === "unreachable",
    () => void hubReachable().then((is) => is && session.reload()),
  );
  if (session.status === "unreachable")
    return (
      <Stairs>
        <Says
          title={["No", "answer"]}
          drawing="phone"
          line="Cannot reach the hub. Oryxa tries again by itself."
        >
          <Foot>
            <CapButton icon="reload" onClick={session.reload}>
              Try again
            </CapButton>
          </Foot>
        </Says>
      </Stairs>
    );
  if (session.status === "removed")
    return <Removed onSignOut={session.signOut} failed={session.signOutFailed} />;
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
      signOutFailed={session.signOutFailed}
    >
      <Outlet />
    </SignedInFrame>
  );
}

/** Removed from the organization: nothing here works any more, so only the way out is offered. */
export function Removed(props: { onSignOut: () => void; failed?: boolean }) {
  return (
    <Stairs>
      <NotInTeam>
        <button type="button" className="stairs-quiet" onClick={props.onSignOut}>
          Use another email
        </button>
        {props.failed && <Bad>Could not sign out. Try again.</Bad>}
      </NotInTeam>
    </Stairs>
  );
}

const isAnyoneAtWork = ({ working }: Frame) => !!working?.length;

/** Keeps emails already loaded when a no-email refresh brings fresher states. */
function keepEmails(
  prev: readonly TeamMember[] | undefined,
  next: readonly TeamMember[],
): readonly TeamMember[] {
  if (!prev?.length) return next;
  const emails = new Map(prev.map((member) => [member.id, member.email]));
  return next.map((member) => ({
    ...member,
    email: member.email ?? emails.get(member.id) ?? null,
  }));
}

/** Keeps fresher states while filling in emails from an earlier full read. */
function takeEmails(
  prev: readonly TeamMember[],
  full: readonly TeamMember[],
): readonly TeamMember[] {
  const emails = new Map(full.map((member) => [member.id, member.email]));
  return prev.map((member) => ({
    ...member,
    email: emails.get(member.id) ?? member.email,
  }));
}

function SignedInFrame(props: { person: Person; signOutFailed: boolean; children: ReactNode }) {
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
  const [frame, retryFrame, refreshFrame] = useFresh(readFrame, isAnyoneAtWork);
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
  // Unset until the hub answers.
  const [list, setList] = useState<ChatList>();
  const [isListAway, setListAway] = useState(false);
  useAgain(isListAway, chatsChanged);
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
          setListAway(false);
        },
        () => live && setListAway(true),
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
  // Each full read asks WorkOS for the emails too, so once on mount and after Settings, where the team
  // changes. While Teammates is open, states alone refresh without emails on open, focus, and frame rhythm.
  const inSettings = useLocation({ select: ({ pathname }) => pathname === "/settings" });
  const inTeammates = useLocation({
    select: ({ pathname }) => /^\/teammates(\/|$)/.test(pathname),
  });
  const [team, setTeam] = useState<readonly TeamMember[]>();
  const [hasAgentDirectory, setHasAgentDirectory] = useState(true);
  const teamRequest = useRef(0);
  const justReadTeam = useRef(false);
  const liveFrame = useRef(true);
  useEffect(() => {
    liveFrame.current = true;
    return () => {
      liveFrame.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads again once per "Try again" too.
  useEffect(() => {
    if (inSettings) return;
    justReadTeam.current = true;
    const mine = ++teamRequest.current;
    let live = true;
    // One that does not arrive leaves the sidebar without them.
    listMembers().then(
      ({ members }) => {
        if (!live) return;
        if (mine === teamRequest.current) setTeam(members);
        else setTeam((prev) => (prev ? takeEmails(prev, members) : members));
        // An older hub sends no `agent`: stop polling it.
        if (members.length > 0 && !members.some((m) => m.agent)) setHasAgentDirectory(false);
        else if (members.some((m) => m.agent)) setHasAgentDirectory(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [inSettings, check]);

  const refreshTeamStates = useCallback(() => {
    const mine = ++teamRequest.current;
    listMembers("active", { emails: false }).then(
      ({ members }) => {
        if (!liveFrame.current || mine !== teamRequest.current) return;
        if (members.length > 0 && !members.some((m) => m.agent)) {
          setHasAgentDirectory(false);
          return;
        }
        setTeam((prev) => keepEmails(prev, members));
      },
      () => undefined,
    );
  }, []);

  useEffect(() => {
    if (!inTeammates || inSettings || !hasAgentDirectory) return;
    // A full read already started on this render (mount or leaving Settings), so skip a duplicate read.
    if (justReadTeam.current) {
      justReadTeam.current = false;
      return;
    }
    refreshTeamStates();
  }, [inTeammates, inSettings, hasAgentDirectory, refreshTeamStates]);

  useEffect(() => {
    if (!inTeammates) justReadTeam.current = false;
  }, [inTeammates]);

  const isMateWorking = !!team?.some((m) => m.agent?.state === "working");
  useEffect(() => {
    if (!inTeammates || inSettings || !hasAgentDirectory) return;
    const each = isMateWorking ? 15_000 : 60_000;
    addEventListener("focus", refreshTeamStates);
    const tick = setInterval(refreshTeamStates, each);
    return () => {
      removeEventListener("focus", refreshTeamStates);
      clearInterval(tick);
    };
  }, [inTeammates, inSettings, hasAgentDirectory, isMateWorking, refreshTeamStates]);
  const isReady = frame.state === "ready";
  const you = (isReady && frame.data.displayName) || props.person.email;
  return (
    <AgentsProvider chats={chats}>
      <PanelProvider person={person} you={you} working={isReady ? frame.data.working : undefined}>
        <SharedProvider
          on={frame.state === "ready" && !!frame.data.shared}
          person={person}
          name={you ?? undefined}
          team={team}
          chats={chats}
        >
          <FrameView
            person={props.person}
            frame={frame}
            reachable={reachable}
            chats={chats}
            onOlder={list?.next ? readOlder : undefined}
            onChatsAgain={isListAway ? chatsChanged : undefined}
            team={team}
            timeZone={timeZone}
            onRetry={() => {
              look();
              retryFrame();
            }}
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

/** What the page is, by its address. Under Settings the conversation stays the page. */
function kindAt(pathname: string, isStart: boolean): Ask["kind"] {
  if (pathname === "/inbox") return "inbox";
  if (/^\/(agents|teammates)(\/|$)/.test(pathname)) return "desk";
  if (sharedAt(pathname)) return "chat";
  return /^\/(chat\/|settings)/.test(pathname) && !isStart ? "chat" : "home";
}

/** How tall this is, before it is drawn as well as after each change. */
function useTall(el: HTMLElement | null | undefined, usual: number): number {
  const [tall, setTall] = useState(usual);
  useLayoutEffect(() => {
    if (!el) return setTall(usual);
    const read = () => setTall(el.offsetHeight || usual);
    read();
    // At once, so that the outline of the sheet never trails behind what is in it.
    const watch = new ResizeObserver(() => flushSync(read));
    watch.observe(el);
    return () => watch.disconnect();
  }, [el, usual]);
  return el ? tall : usual;
}

type FrameProps = {
  person: Person;
  frame: Load<Frame>;
  reachable: boolean;
  /** The person's conversations, newest first; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  /** Reads older ones; unset when there are none. */
  onOlder?: ReadOlder;
  /** Reads them again; set while they cannot be read. */
  onChatsAgain?: () => void;
  /** Everyone in the organization, the person included; unset until the hub answers. */
  team?: readonly TeamMember[];
  /** The person's own; this browser's until they give one. */
  timeZone?: string;
  onRetry: () => void;
  signOutFailed?: boolean;
  /** Saves what was set in Settings and did not save before it closed; unset when all is saved. */
  onKeepSettings?: () => void;
  children: ReactNode;
};

export function FrameView(props: FrameProps) {
  return (
    <TabsProvider
      person={props.person.id}
      chats={props.chats}
      isUnsure={props.frame.state !== "ready"}
    >
      <TimesProvider>
        <Window {...props} />
      </TimesProvider>
    </TabsProvider>
  );
}

function Window(props: FrameProps) {
  const { open: agent, chatId, isStart } = useAgents();
  const drafts = useAgentDrafts();
  const panel = usePanel();
  const tabs = useTabs();
  const { peopleIn } = useShared();
  useMacBrowser((view) => showTool(view));
  useOwnApps();
  useNoticePictures();
  const { pathname } = useLocation();
  const frame = props.frame.state === "ready" ? props.frame.data : undefined;
  const kind = kindAt(pathname, isStart);
  // It has the whole window then, and what is under it stays as it was, unseen.
  const inSettings = pathname === "/settings";
  const isChat = kind === "chat";
  const shared = sharedAt(pathname);
  const onChat = !shared && kind !== "inbox" && kind !== "desk";
  const name = frame?.displayName ?? props.person.email ?? "You";
  const openCount = frame?.inboxCount ?? 0;
  const { reachable, chats } = props;
  const { waiting, working } = frame ?? {};
  // The start page shows nothing of the main chat, which is therefore not looked at yet.
  const shownChat = isChat && !shared && !inSettings ? chatId : undefined;
  const unseen = useUnseen(frame?.unseen, shownChat);
  const stateOf = useAgentStates({ reachable, chats, waiting, working, unseen });
  const standing = useStanding(frame);
  const tools = useTools(working);
  useTabKeys(isChat);
  // A tool was asked for, so it stays as the page changes under it.
  const stays = useRef(false);
  /** The chat that was open last, from whatever page, for a tool beside it. */
  const toChat = () => {
    if (isChat) return;
    stays.current = true;
    tabs.go(tabs.at);
  };
  const showTool = (view: PanelView) => {
    toChat();
    panel.show(view);
  };
  const showFile = (doc: Kept) => {
    toChat();
    panel.openDocument(doc);
  };
  // Settings opens over the conversation, which stays the page.
  const page = onChat ? chatId : pathname;
  const { leave } = panel;
  const last = useRef({ page, chatId });
  useEffect(() => {
    const was = last.current;
    last.current = { page, chatId };
    if (was.page !== page) leave(!!was.chatId && was.chatId !== chatId);
  }, [page, chatId, leave]);
  // In the Mac app the Dock shows the open count, through the web's own Badging API; 0 and
  // signing out clear it.
  useEffect(() => {
    const badge = dockBadge(openCount);
    if (badge === undefined || !document.documentElement.classList.contains("mac-app")) return;
    void navigator.setAppBadge?.(badge);
    return () => void navigator.clearAppBadge?.();
  }, [openCount]);

  const state = stateOf(agent);
  const pose = poseOf(agent, state, frame);
  const side = (
    <SideRows
      {...{ person: props.person, name, stateOf, frame, chats }}
      inboxCount={openCount}
      team={props.team}
    />
  );
  const views: Record<PanelView, () => ReactNode> = {
    agent: () => <AgentTool drafts={drafts} state={pose} />,
    chats: () => (
      <ChatsTool
        chats={chats}
        unseen={unseen}
        onOlder={props.onOlder}
        onAgain={props.onChatsAgain}
        chatId={shownChat}
        frame={frame}
        timeZone={props.timeZone}
      />
    ),
    browser: () => <MacBrowser />,
    // Who knows them draws these there: the open chat, or this frame for a page without one.
    computer: () => <ToolPlace />,
    steps: () => <ToolPlace />,
    files: () => <DocumentsPanel timeZone={props.timeZone} />,
    times: () => <Times />,
  };
  const others = shared ? peopleIn(shared).filter(({ id }) => id !== props.person.id) : undefined;
  return (
    <OpenAgent value={{ character: agent.character, state }}>
      <NowProvider value={{ frame, chats, stateOf, reachable }}>
        <Laid
          {...props}
          {...{ kind, inSettings, pathname, tools, pose, stays, showTool, openCount, side }}
          standing={standing}
          tool={isChat && (panel.open || panel.waits) && views[panel.view]()}
          toolName={tools.find(({ id }) => id === panel.view)?.name ?? `What ${agent.name} did`}
          rail={isChat && <Rail tools={tools} state={pose} people={others} />}
          find={
            <Find
              {...{ person: props.person, team: props.team, chats, working }}
              onFile={showFile}
            />
          }
        >
          {props.children}
          {/* A conversation has it itself, and says what its agent does there. */}
          {!onChat && (
            <>
              <AgentBrowser used={false} using={false} asking={false} />
              <FilesTool read={() => filesOf([])} />
            </>
          )}
        </Laid>
      </NowProvider>
    </OpenAgent>
  );
}

type LaidProps = Pick<
  FrameProps,
  "person" | "reachable" | "timeZone" | "onRetry" | "signOutFailed" | "onKeepSettings"
> & {
  kind: Ask["kind"];
  inSettings: boolean;
  pathname: string;
  tools: ReturnType<typeof useTools>;
  /** How the open chat's agent looks. */
  pose: AgentState;
  stays: { current: boolean };
  showTool(view: PanelView): void;
  openCount: number;
  standing: ReturnType<typeof useStanding>;
  /** What is in the sidebar, and in the drawer that has its place in the smallest window. */
  side: ReactNode;
  /** What is in the tool that is open, or waits; unset without one. */
  tool: ReactNode;
  toolName: string;
  rail: ReactNode;
  find: ReactNode;
  /** The page. */
  children: ReactNode;
};

/**
 * Where everything stands. What is in it comes from `Window`: each step of the window's edge, or of the one
 * beside a tool, draws this anew, and nothing that it only moves.
 */
function Laid(props: LaidProps) {
  const { kind, inSettings, pathname, tools, pose, stays, showTool } = props;
  const { side, standing, openCount } = props;
  const isChat = kind === "chat";
  const panel = usePanel();
  const tabs = useTabs();
  const room = useRoom();
  // Nothing glides while a hand moves the window's edge, or the one between the chat and a tool.
  const [isDragged, setDragged] = useState(false);
  const still = useMoving() || isDragged;
  const { sides, setSides, asks, close } = panel;
  const slots = useSlots();
  const [split] = useSplit();
  const [endSlot, besideSlot] = [useSlot("end"), useSlot("beside")];
  const isTool = isChat && panel.open;
  const isBrowser = isTool && panel.view === "browser";
  const tall = useTall(slots.box, isChat ? 56 : 64);
  const above = useTall(slots.above, 0);
  const end = useWide(slots.end, props.person.id);
  const ask: Ask = {
    ...{ room, kind, split, sideToo: sides.tool, desk: asks.desk },
    side: kind === "home" ? sides.home : sides.page,
    tabs: {
      ...{ count: Math.max(1, tabs.all.length), open: tabs.at, end },
      ...{ slim: tabs.all[tabs.at]?.main, name: tabs.mainWide },
    },
    tool: isTool
      ? {
          row: Math.max(
            0,
            tools.findIndex(({ id }) => id === panel.view),
          ),
          wide: panel.wide,
        }
      : undefined,
    box: asks.box ? { h: tall, above } : undefined,
    pop: isChat && !!panel.pip,
  };
  const plan = planOf(ask);
  const isTiny = room.size === "tiny";
  // For the toasts, which main.tsx draws beside all of this, in the middle of the page.
  const shift = `${plan.side ? 122 : 0}px`;
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty("--toast-shift", shift);
    return () => void style.removeProperty("--toast-shift");
  }, [shift]);
  // Asked for where there is no room beside the page, it lies over that.
  const lies = sides.over && !plan.side && !isTiny;
  // Settings has them where a page with its sidebar does, and so has the sidebar that lies over the page.
  const { x: buttonsX, y: buttonsY } = inSettings || lies ? { x: 18, y: 17 } : plan.buttons;
  // The app reckons with the zoom of that moment.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again with every zoom.
  useEffect(
    () => void window.thisMac?.placeButtons?.({ x: buttonsX, y: buttonsY }),
    [buttonsX, buttonsY, room.zoom],
  );
  // As the window grows, it stands beside the page, like one that was asked for there.
  const fits = sides.over && !isTiny && !plan.tool?.wide && hasSideRoom({ ...ask, sideToo: true });
  useLayoutEffect(() => {
    if (!fits) return;
    setSides({ over: false, [isTool ? "tool" : kind === "home" ? "home" : "page"]: true });
  }, [fits, isTool, kind, setSides]);
  const [drawer, setDrawer] = useState(false);

  const showSide = () => {
    if (isTiny) return setDrawer(!drawer);
    if (lies) return setSides({ over: false });
    const home = kind === "home";
    if (plan.side) {
      if (!isTool) return setSides(home ? { home: false } : { page: false });
      // In a very large window it is there beside a tool too, until it is put away.
      return setSides({
        tool: false,
        ...(hasSideRoom({ ...ask, sideToo: false }) && { page: false }),
      });
    }
    if (isTool && room.w >= 1208) {
      panel.setWide(false, panel.view);
      return setSides({ tool: true });
    }
    // There is room for one of the two.
    if (isTool && !covers(room)) {
      close();
      return setSides({ page: true });
    }
    if (hasSideRoom(ask)) return setSides(home ? { home: true } : { page: true });
    setSides({ over: true });
  };

  const now = useRef({ panel, room, showSide });
  now.current = { panel, room, showSide };
  const { waits } = panel;
  // A tool that closes with the keyboard in it, or gives way to another, leaves that on its button.
  const toButton = () =>
    document
      .querySelector<HTMLElement>(`.rail [data-tool="${panel.view}"], .drawer-button`)
      ?.focus();
  const kept = useFocusKept(toButton);
  // So does one that waits: a browser drops the keyboard only once it has drawn the window without it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it begins to wait.
  useEffect(() => {
    if (waits && document.activeElement?.closest(".tool")) toButton();
  }, [waits]);
  // Where a tool covers the chat, and the sidebar the page, following a link closes them.
  const before = useRef(pathname);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per page change.
  useEffect(() => {
    // Settings is no other page: back from it, all is as it was.
    if (inSettings || before.current === pathname) return;
    before.current = pathname;
    const { panel, room } = now.current;
    if (panel.sides.over) setSides({ over: false });
    setDrawer(false);
    if (covers(room) && panel.open && !stays.current) panel.close();
    stays.current = false;
  }, [pathname]);
  // A browser drops the keyboard where what it was on is hidden.
  const sideButton = useRef<HTMLButtonElement>(null);
  const isSide = plan.side || lies;
  useEffect(() => {
    const side = document.getElementById("side");
    if (!isSide && side?.contains(document.activeElement)) sideButton.current?.focus();
  }, [isSide]);
  const putAway = () => {
    // At once, as the button stands in another place then.
    flushSync(() => setSides({ over: false }));
    sideButton.current?.focus();
  };
  useEscape((event) => {
    // What is typed in a tool has its own use for it.
    if (!(event.target as Element).closest?.(".tool :is(input, textarea)")) putAway();
  }, lies);
  // View → Show or Hide Sidebar. An older app has it say "Panel", which is now the tool.
  useEffect(() => {
    const listen = () => (isOldMac() ? now.current.panel.toggle() : now.current.showSide());
    addEventListener("oryxa-hub:toggle-sidebar", listen);
    return () => removeEventListener("oryxa-hub:toggle-sidebar", listen);
  }, []);
  const sideShown = (
    <IconButton
      label={isSide ? "Hide the sidebar" : "Show the sidebar"}
      icon="sidebar"
      iconSize={16}
      tip="bottom"
      ref={sideButton}
      aria-expanded={isSide}
      aria-controls="side"
      onClick={() => {
        flushSync(showSide);
        sideButton.current?.focus();
      }}
    />
  );
  const app = (
    <div
      className="app"
      inert={inSettings}
      data-kind={kind}
      data-size={room.size}
      data-tool={isTool ? panel.view : undefined}
      data-wide={plan.tool?.wide || undefined}
      // The Mac draws the Browser's page over its sheet, and at its new place at once: so is all around it.
      data-still={still || isBrowser || !tabs.isBegun || undefined}
      style={
        {
          "--column-x": `${plan.column.x - plan.page.x}px`,
          "--column-w": `${plan.column.w}px`,
          "--under": `${plan.page.y + plan.page.h - plan.end}px`,
        } as CSSProperties
      }
    >
      <div className="strip" />
      {/* Hidden rather than taken away, so what is open in it stays so. */}
      {!isTiny && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: a key on what is in it is a click too.
        <nav
          className="side"
          id="side"
          aria-label="Main"
          hidden={!isSide}
          data-lies={lies || undefined}
          onClick={(event) => lies && isLed(event) && setSides({ over: false })}
        >
          <div className="side-strip">{isSide && sideShown}</div>
          {side}
        </nav>
      )}
      {/* After the sidebar, as the page's shadow falls on what is picked there. */}
      <Outlines plan={plan} />
      {/* Takes the press beside it, so that closing it presses nothing on the page. */}
      {lies && (
        // biome-ignore lint/a11y/noStaticElementInteractions: for the pointer; the keyboard has Escape and the button.
        <div role="presentation" className="side-beside" onClick={putAway} />
      )}
      {!isSide && plan.corner && (
        <div className="corner" style={{ left: plan.corner.x, top: plan.corner.y }}>
          {sideShown}
        </div>
      )}
      {plan.strip && <TabRow strip={plan.strip} standing={standing} />}
      {isChat && !plan.tool?.wide && <div className="tabs-end" ref={endSlot} />}
      <main
        className="app-main"
        style={placed(plan.page)}
        // Behind a tool that lies over it, it goes on, keeps its place and takes no key.
        inert={plan.tool?.wide}
      >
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
        {kind === "home" && (
          <DeskHead
            quiet
            title={<Today timeZone={props.timeZone} />}
            acts={<HomeActs count={openCount} onChats={() => showTool("chats")} />}
          />
        )}
        {props.children}
      </main>
      <MessagePlace plan={plan} />
      {!isChat && <div className="app-beside" ref={besideSlot} />}
      {props.tool && (
        // Hidden while it waits, so what is in it stays so.
        <section
          className="tool"
          aria-label={`Beside the chat: ${props.toolName}`}
          hidden={!isTool}
          {...kept}
        >
          {props.tool}
        </section>
      )}
      {plan.tool && !plan.tool.wide && <Edge plan={plan} setStill={setDragged} />}
      {isTiny ? (
        <Drawer open={drawer} onOpen={setDrawer} tools={tools} state={pose} onTool={showTool}>
          {side}
        </Drawer>
      ) : (
        props.rail
      )}
      {props.find}
      {/* The hub's stand-in under eve dev, marked where it is always seen. */}
      {props.person.standIn && <span className="stand-in">Stand-in person</span>}
    </div>
  );
  return (
    <PlanProvider value={plan}>
      <NativeTips value={isBrowser && !!plan.tool?.wide}>{app}</NativeTips>
    </PlanProvider>
  );
}

/** How much of the row of tabs is taken at its end: as it was last, until the chat says (`RowEndComes`). */
function useWide(el: HTMLElement | null | undefined, person: string): number {
  const [wide, setWide] = useState(() => keptRow(person).end);
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => {
      if (el.querySelector("[data-comes]")) return;
      const end = el.offsetWidth ? el.offsetWidth + 10 : 0;
      setWide(end);
      keepRow(person, { end });
    };
    read();
    const again = () => flushSync(read);
    const [size, parts] = [new ResizeObserver(again), new MutationObserver(again)];
    size.observe(el);
    parts.observe(el, { childList: true });
    return () => {
      size.disconnect();
      parts.disconnect();
    };
  }, [el, person]);
  return wide;
}

/** The sheets on the frost, as one drawing under all that stands on them. */
function Outlines({ plan: { outline, strip } }: { plan: Plan }) {
  const { page, tool, back, pulled } = outline;
  const { all, at, pulled: pullOf } = useTabs();
  const sheet = useRef<SVGPathElement>(null);
  const open = all[at]?.id ?? "";
  const pull = pullOf(open);
  const draw = (...to: [by: number, wider?: number]) => {
    const d = pulled?.(...to);
    if (!d || !sheet.current) return;
    sheet.current.setAttribute("d", d);
    sheet.current.style.setProperty("d", `path("${d}")`);
  };
  // While a hand has the open tab, the page's outline is where that is, and nothing of the page glides.
  const follow = (by: number) => {
    const app = sheet.current?.closest(".app");
    if (by) app?.toggleAttribute("data-pulled", true);
    draw(by);
    if (by || !sheet.current || !app?.hasAttribute("data-pulled")) return;
    // It is there before anything glides again.
    void getComputedStyle(sheet.current).d;
    app.removeAttribute("data-pulled");
  };
  useMotionValueEvent(pull, "change", follow);
  useLayoutEffect(() => follow(pull.get()));
  // One that opens as the one before it closes has the outline from where it is, and glides to that one's place
  // with it. As the one before stays, the outline glides over from there.
  const last = useRef(open);
  useLayoutEffect(() => {
    const isClosed = !all.some(({ id }) => id === last.current);
    last.current = open;
    if (!isClosed) return;
    const place = strip?.tabs.find(({ index }) => index === at);
    const now = document.querySelector(".chat-tab[data-open] > .tab-in")?.getBoundingClientRect();
    if (!sheet.current || !place || !now || pull.get()) return;
    const by = now.left - place.l - place.pad;
    if (Math.abs(by) < 1) return;
    sheet.current.style.transition = "none";
    draw(by, now.width - place.w + place.pad);
    void getComputedStyle(sheet.current).d;
    sheet.current.style.transition = "";
    draw(0);
  });
  // Always in the same order, as one that is taken out and put in again doesn't glide.
  const behind = (strip?.tabs ?? [])
    .map(({ index, open }, i) => ({ id: all[index]?.id ?? "", open, d: back[i] }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return (
    <svg className="outlines" aria-hidden="true">
      {behind.map(({ id, ...rest }) => (
        <TabBehind key={id} pull={pullOf(id)} {...rest} />
      ))}
      <g>
        {page && <path ref={sheet} className="sheet" {...shape(page)} />}
        {tool && <path className="sheet" {...shape(tool)} />}
      </g>
    </svg>
  );
}

/** As a style it glides from one shape to the next. */
const shape = (d: string) => ({ d, style: { d: `path("${d}")` } as CSSProperties });

/** The outline of one tab as it is behind the page, which goes with the hand that has the tab. */
function TabBehind(props: { d: string; open: boolean; pull: MotionValue<number> }) {
  const { d, open, pull } = props;
  const path = useRef<SVGPathElement>(null);
  const follow = (by: number) => {
    path.current?.toggleAttribute("data-pulled", by !== 0);
    path.current?.style.setProperty("translate", `${by}px`);
  };
  useMotionValueEvent(pull, "change", follow);
  useLayoutEffect(() => follow(pull.get()));
  return <path ref={path} className="tab-back" data-open={open || undefined} {...shape(d)} />;
}

/** The one message box. What is in it is the page's own (`MessageBox` in panel.tsx). */
function MessagePlace({ plan: { box, room } }: { plan: Plan }) {
  const [inner, above] = [useSlot("box"), useSlot("above")];
  return (
    <div
      className="box"
      hidden={!box}
      style={
        box && {
          ...{ left: box.x, width: box.w, height: box.h, borderRadius: box.r },
          bottom: room.h - box.y - box.h,
        }
      }
    >
      <div className="box-above" ref={above} />
      <div className="box-in" ref={inner} />
    </div>
  );
}

/** The gap between the chat and a tool, which can be dragged, or moved with the arrow keys. */
function Edge({ plan, setStill }: { plan: Plan; setStill: (still: boolean) => void }) {
  const [, setSplit] = useSplit();
  const { page, avail, share } = plan;
  const drag = useRef<{ from: number; w: number }>(undefined);
  const to = (w: number) => setSplit(Math.max(0.2, Math.min(0.8, w / avail)));
  const keys: Record<string, number> = { ArrowLeft: page.w - 24, ArrowRight: page.w + 24 };
  const end = () => {
    if (drag.current) setStill(false);
    drag.current = undefined;
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a rule can't be moved.
    <div
      role="separator"
      tabIndex={0}
      className="edge"
      aria-orientation="vertical"
      aria-label="Width of the chat"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={share}
      style={{ left: page.x + page.w - 4 }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { from: event.clientX, w: page.w };
        setStill(true);
      }}
      onPointerMove={(event) => {
        if (drag.current) to(drag.current.w + event.clientX - drag.current.from);
      }}
      onLostPointerCapture={end}
      onDoubleClick={() => setSplit(SPLIT)}
      onKeyDown={(event) => {
        const w = keys[event.key];
        if (w === undefined) return;
        event.preventDefault();
        to(w);
      }}
    />
  );
}

/** "Thursday, 31 December", which is another one after midnight. */
function Today({ timeZone }: { timeZone?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Date(now).toLocaleDateString("en-GB", { ...options, timeZone });
  return `${part({ weekday: "long" })}, ${part({ day: "numeric", month: "long" })}`;
}

/** What Home has in the place of the sidebar. The smallest window has all of it in its drawer. */
function HomeActs({ count, onChats }: { count: number; onChats: () => void }) {
  const navigate = useNavigate();
  const news = useSharedNews();
  if (useRoom().size === "tiny") return null;
  return (
    <>
      <IconButton
        label="Search"
        title="Search, ⌘K"
        icon="search"
        size={32}
        iconSize={15}
        tip="bottom"
        onClick={askFind}
      />
      <button type="button" className="desk-act" onClick={() => void navigate({ to: "/inbox" })}>
        <Icon name="bell" size={15} />
        Inbox
        {count > 0 && <span>{count}</span>}
      </button>
      <button type="button" className="desk-act" aria-description={news} onClick={onChats}>
        <Drawing name="chat" size={15} pen={2.27} plain />
        Chats
        {news && <span className="dot" />}
      </button>
    </>
  );
}
