// The chats that are open, as tabs: the main one first and always there, the others as they were opened.
// Whatever opens a chat only has to go to its address; its tab comes by itself.
import { Tabs as Base } from "@base-ui/react/tabs";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  type MotionValue,
  motionValue,
  Reorder,
  useMotionValueEvent,
  useReducedMotion,
} from "motion/react-sync";
import {
  type CSSProperties,
  createContext,
  type KeyboardEvent as KeyPress,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AgentView, useAgents } from "./agents.tsx";
import {
  beginChat,
  type ChatSummary,
  giveTo,
  keepRow,
  keepTabs,
  keptRow,
  keptTabs,
  loadChat,
  type Message,
  type OpenTab,
} from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import { Menu } from "./menu.tsx";
import { isOver, shutTop } from "./over.ts";
import { askForBox } from "./panel.tsx";
import { Ring } from "./parts/controls.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { Face } from "./parts/people.tsx";
import type { Strip } from "./room.ts";
import { sharedAt, useShared } from "./shared.tsx";
import { type AgentState, IconButton, Mascot } from "./ui.tsx";
import { useWidth } from "./width.ts";

export type Tab = {
  id: string;
  /** A chat that people share, whose tab has their faces. */
  shared: boolean;
  /** The main chat: called as its agent, and never closed. */
  main: boolean;
  /** Unset until the hub has said it. */
  name?: string;
  agent: AgentView;
  /** Nothing has been said in it: it began here, or the hub knows nothing of it. */
  isNew: boolean;
};

export type Tabs = {
  all: readonly Tab[];
  /** Which of them is on the page, or was last. */
  at: number;
  /** Goes to one, by its place. */
  go(index: number): void;
  close(id: string): void;
  /** False for the main chat, the only one that stays. */
  canClose(index: number): boolean;
  /** The order of all but the main one, by id. */
  order(ids: readonly string[]): void;
  /** A new chat with this agent, or the one of before where nothing was said yet. */
  begin(agent?: string): void;
  /** Opens the chat with this agent that is open, or else the last one, or else a new one. */
  talkTo(agent: AgentView): void;
  /** The same with something to say, which goes as that chat opens. */
  tell(agent: AgentView, message: Message): void;
  /** The same in this one of their own chats. */
  tellIn(chat: string, message: Message): void;
  /** The hub has said which there are, and each has its place. Until then nothing of the window glides. */
  isBegun: boolean;
  /** How wide the main one's name is where it is open. */
  mainWide: number;
  /** How far a hand has one from its place, in pixels. Its words and its outline both go by this. */
  pulled(id: string): MotionValue<number>;
};

const TabsContext = createContext<Tabs | undefined>(undefined);

/** For a part that is drawn without the window too: unset there. */
export const useOpenTabs = () => useContext(TabsContext);

export function useTabs(): Tabs {
  const tabs = useContext(TabsContext);
  if (!tabs) throw new Error("useTabs outside TabsProvider");
  return tabs;
}

export function TabsProvider(props: {
  person: string;
  /** The person's conversations; unset until the hub answers. */
  chats?: readonly ChatSummary[];
  /** The hub has not said yet whether people share chats here. */
  isUnsure?: boolean;
  children: ReactNode;
}) {
  const { person, chats, isUnsure } = props;
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const agents = useAgents();
  const { chats: sharedChats, on: shares } = useShared();
  const [kept, setKept] = useState(() => keptTabs(person));
  useEffect(() => keepTabs(person, kept), [person, kept]);

  // Until the list is here it is the one of the last visit, so that no tab has to make room for it then.
  const [last] = useState(() => keptRow(person));
  const main = chats ? chats.find((one) => one.main)?.id : last.main;
  const mainName = agents.all?.find((one) => one.main)?.name;
  const ruler = useRef<HTMLSpanElement>(null);
  const mainWide = useWidth(ruler, last.wide);
  useEffect(() => {
    if (chats) keepRow(person, { main, wide: mainWide });
  }, [person, chats, main, mainWide]);
  const shared = sharedAt(pathname);
  const { chatId } = agents;
  // Settings by its own address lies over a new one, whose id nobody knows but its page.
  const here = shared ?? chatId ?? (pathname === "/settings" ? "" : undefined);
  // The one that was asked for is the open one in the row at once, while its page is still on its way.
  const [going, setGoing] = useState<{ to?: string; from?: string }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is there, or another one is.
  useEffect(() => setGoing(undefined), [here]);
  const now = going && going.from === here ? going.to : here;
  // The one that is opened has its tab from then on. Not before the list is here, which says whether it
  // is the main one.
  const isListed = !!chats;
  useEffect(() => {
    if (!here || !isListed || here === main) return;
    setKept((now) =>
      now.some(({ id }) => id === here)
        ? now
        : [...now, { id: here, ...(shared && { shared: true as const }) }],
    );
  }, [here, shared, main, isListed]);
  const [isBegun, setBegun] = useState(false);
  useEffect(() => {
    // What came with the list has its place by then. A hub that is away holds nothing up for long.
    const soon = setTimeout(setBegun, isListed ? 200 : 4000, true);
    return () => clearTimeout(soon);
  }, [isListed]);

  // What those of the last visit are called that the list does not have, or that they are gone.
  const asked = useRef(new Set<string>());
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each that was kept, and again for one that failed.
  useEffect(() => {
    if (!chats) return;
    let later: ReturnType<typeof setTimeout>;
    for (const { id, shared } of kept) {
      if (shared || id === here || id === main || asked.current.has(id)) continue;
      if (agents.knows(id) || chats.some((one) => one.id === id)) continue;
      asked.current.add(id);
      loadChat(id).then(
        ({ title, agent, askedIn }) => {
          agents.learn(id, agent, title, !!askedIn);
          if (!title) setKept((now) => now.filter((one) => one.id !== id));
        },
        // The hub is away: it stays, without its name, until that is there again.
        () => {
          asked.current.delete(id);
          clearTimeout(later);
          later = setTimeout(setAgain, 10_000, again + 1);
        },
      );
    }
    return () => clearTimeout(later);
  }, [isListed, here, again]);

  const all = useMemo<readonly Tab[]>(() => {
    const tabOf = ({ id, shared }: OpenTab): Tab => {
      const listed = chats?.find((one) => one.id === id);
      const isMain = id === main;
      const agent = agents.of(id);
      const name = shared
        ? sharedChats?.find((one) => one.id === id)?.title
        : isMain
          ? (mainName ?? (isBegun ? agent.name : undefined))
          : (listed?.title ?? agents.titleOf(id));
      // Settings by its own address lies over a new one too.
      const isNew = !shared && !!chats && !name && (!id || agents.knows(id));
      return {
        ...{ id, agent, isNew, main: isMain, shared: !!shared },
        name: isNew ? "New chat" : name,
      };
    };
    const rest = kept.filter(({ id, shared }) => id !== main && (!shared || shares || isUnsure));
    // Open already, and its tab comes with the list.
    const early = now !== undefined && now !== main && !rest.some(({ id }) => id === now);
    return [
      ...(main ? [{ id: main }] : []),
      ...rest,
      ...(early ? [{ id: now, ...(now === shared && { shared: true as const }) }] : []),
    ].map(tabOf);
  }, [agents, chats, kept, main, mainName, isBegun, now, shared, sharedChats, shares, isUnsure]);

  const open = useCallback(
    ({ id, shared }: Pick<Tab, "id" | "shared">) => {
      setGoing({ to: id, from: here });
      void navigate({ to: shared ? "/shared/$id" : "/chat/$id", params: { id } });
    },
    [navigate, here],
  );
  const [pulls] = useState(() => new Map<string, MotionValue<number>>());
  const pulled = useCallback(
    (id: string) => {
      const pull = pulls.get(id) ?? motionValue(0);
      pulls.set(id, pull);
      return pull;
    },
    [pulls],
  );
  const at = Math.max(
    0,
    all.findIndex(({ id }) => id === now),
  );
  const value = useMemo<Tabs>(() => {
    const begin = (agent?: string, message?: Message) => {
      // The one under Settings by its own address has no id here (`here`).
      const empty = all.find((one) => one.isNew && one.id);
      const id = empty && empty.agent.id === agent ? empty.id : beginChat();
      if (message) giveTo(person, id, message);
      // One that nothing was said in makes room for the one with another agent.
      if (empty && empty.id !== id) setKept((now) => now.filter((one) => one.id !== empty.id));
      agents.learn(id, agent);
      setGoing({ to: id, from: here });
      askForBox();
      void navigate({ to: "/chat/$id", params: { id }, search: { agent } });
    };
    const tellIn = (id: string, message: Message) => {
      giveTo(person, id, message);
      open({ id, shared: false });
    };
    /** The chat of the person's with this agent that is open, or else the last one. Never a job's or a routine's. */
    const chatWith = (agent: AgentView): string | undefined => {
      // The main one's is the main chat, or a new one where the hub is too old to have that.
      const mine = (one: { main?: boolean }) => (agent.main ? !!one.main : !one.main);
      const isOpen = (one: Tab) => !one.shared && !one.isNew && !agents.isJob(one.id) && mine(one);
      const chat =
        all.find((one) => isOpen(one) && one.agent.id === agent.id) ??
        chats?.find((one) => mine(one) && agents.of(one.id).id === agent.id);
      return chat?.id;
    };
    return {
      ...{ all, at, isBegun, mainWide, pulled },
      go: (index) => all[index] && open(all[index]),
      canClose: (index) => !!all[index] && !all[index].main,
      close: (id) => {
        const index = all.findIndex((one) => one.id === id);
        const left = all.filter((one) => one.id !== id);
        setKept((now) => now.filter((one) => one.id !== id));
        // Maybe out of a hand that still has it.
        pulls.delete(id);
        if (id !== now) return;
        const next = left[Math.min(index, left.length - 1)];
        if (next) return open(next);
        setGoing({ from: here });
        void navigate({ to: "/" });
      },
      order: (ids) =>
        setKept((now) =>
          [...now].sort((a, b) => {
            const [i, j] = [ids.indexOf(a.id), ids.indexOf(b.id)];
            return i < 0 || j < 0 ? 0 : i - j;
          }),
        ),
      begin: (agent) => begin(agent),
      talkTo: (agent) => {
        const id = chatWith(agent);
        if (id) open({ id, shared: false });
        else begin(agent.id);
      },
      tell: (agent, message) => {
        const id = chatWith(agent);
        if (!id) return begin(agent.id, message);
        tellIn(id, message);
      },
      tellIn,
    };
  }, [all, at, here, now, chats, agents, navigate, open, person, isBegun, mainWide, pulls, pulled]);
  return (
    <TabsContext.Provider value={value}>
      <span className="tab-ruler" aria-hidden="true" ref={ruler}>
        {mainName}
      </span>
      {props.children}
    </TabsContext.Provider>
  );
}

/**
 * ⌘1 to ⌘9, ⌘W, ⌘T, Ctrl Tab and ⇧⌘[ ]: by keys here, or from the menu of a Mac app that has them. Its Main
 * Chat, in the menus, the Dock and by Quick ask, is the main chat: ⌘T and the plus alone begin another.
 */
export function useTabKeys(isChat: boolean) {
  const tabs = useTabs();
  const now = useRef({ ...tabs, isChat });
  now.current = { ...tabs, isChat };
  useEffect(() => {
    const goTo = (index: number) => {
      const { all, go } = now.current;
      if (!all[index]) return;
      askForBox();
      go(index);
    };
    const step = (by: 1 | -1) => {
      const { all, at, isChat } = now.current;
      // From another page the first step is back to the chat that was open.
      goTo(isChat ? (at + by + all.length) % all.length : at);
    };
    const begin = () => now.current.begin(now.current.all[now.current.at]?.agent.id);
    // A hub too old to have a main chat has no such place.
    const toMain = () => (now.current.all[0]?.main ? goTo(0) : begin());
    /** Whether there was one to close, or something that lay over it. */
    const close = () => {
      if (shutTop()) return true;
      const { all, at, isChat, canClose, close } = now.current;
      if (!isChat || isOver() || !canClose(at)) return false;
      close(all[at].id);
      return true;
    };
    const onKey = (event: KeyboardEvent) => {
      const { key, metaKey, ctrlKey, shiftKey, altKey } = event;
      if (event.defaultPrevented || altKey) return;
      let done = true;
      if (ctrlKey && !metaKey && key === "Tab") step(shiftKey ? -1 : 1);
      else if (!metaKey || ctrlKey) return;
      else if (shiftKey && "{[".includes(key)) step(-1);
      else if (shiftKey && "}]".includes(key)) step(1);
      else if (shiftKey) return;
      else if (/^[1-9]$/.test(key)) goTo(Number(key) - 1);
      else if (key === "t") begin();
      else if (key === "w") done = close();
      else return;
      if (done) event.preventDefault();
    };
    const onTab = (event: Event) => {
      const { detail } = event as CustomEvent<unknown>;
      if (detail === "new") begin();
      else if (detail === "next") step(1);
      else if (detail === "previous") step(-1);
      else if (typeof detail === "number") goTo(detail - 1);
    };
    // One that is not closed here closes the window.
    const onClose = (event: Event) => close() && event.preventDefault();
    addEventListener("keydown", onKey);
    addEventListener("oryxa-hub:tab", onTab);
    addEventListener("oryxa-hub:close-tab", onClose);
    addEventListener("oryxa-hub:new-chat", toMain);
    // A Mac app goes to "/" instead where a page does not say that it hears this.
    const { dataset } = document.documentElement;
    dataset.newChat = "yes";
    return () => {
      delete dataset.newChat;
      removeEventListener("oryxa-hub:new-chat", toMain);
      removeEventListener("keydown", onKey);
      removeEventListener("oryxa-hub:tab", onTab);
      removeEventListener("oryxa-hub:close-tab", onClose);
    };
  }, []);
}

/** What goes on in a chat: it waits for the person, or its agent is at work in it. */
export function useStanding(frame: Pick<Frame, "waiting" | "working"> | undefined) {
  const { waiting = [], working = [] } = frame ?? {};
  return ({ id, main }: Tab): "needs" | "works" | undefined => {
    // What a job asks, the main chat that handed it on asks too.
    if (waiting.some((one) => one.conversationId === id || (main && one.askedIn === id)))
      return "needs";
    return working.some((one) => one.conversationId === id) ? "works" : undefined;
  };
}

/**
 * The row of tabs. Their outlines are the frame's to draw, with the page's. Each stands at once where it
 * belongs, for the hand that moves it, and what is in it glides there as its outline does (frame.css).
 */
export function TabRow(props: {
  strip: Strip;
  standing: (tab: Tab) => "needs" | "works" | undefined;
}) {
  const { all, at, go, close, order, begin } = useTabs();
  const { fresh } = useShared();
  const { strip } = props;
  const group = useRef<HTMLDivElement>(null);
  // From then on one that is added comes in by itself. The row is there at once.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => void root.current?.toggleAttribute("data-here", true), []);
  const inHand = useInHand();
  const shown = strip.tabs.flatMap((place) => {
    const tab = all[place.index];
    return tab ? [{ place, tab }] : [];
  });
  const first = shown[0]?.tab.main ? shown[0] : undefined;
  const others = first ? shown.slice(1) : shown;
  const hidden = all.filter((_, i) => !strip.tabs.some(({ index }) => index === i));
  const one = ({ place, tab }: (typeof shown)[number]) => {
    const stands = props.standing(tab);
    const { open, named } = place;
    const state: AgentState = tab.agent.off
      ? "Off"
      : stands === "needs"
        ? "Needs you"
        : stands === "works"
          ? "Working"
          : "Idle";
    const isFresh = tab.shared && fresh.has(tab.id);
    const says = isFresh
      ? ", something new"
      : stands === "needs"
        ? ", needs you"
        : stands === "works"
          ? ", working"
          : "";
    const label = `${tab.name ?? "Chat"}${says}`;
    return (
      <div className="tab-in">
        <Base.Tab
          value={tab.id}
          className="tab-name"
          aria-label={label}
          aria-keyshortcuts={tab.main ? undefined : "Delete"}
          title={label}
          onAuxClick={(event) => event.button === 1 && !tab.main && close(tab.id)}
          onKeyDown={(event) => !tab.main && closeByKey(event, () => close(tab.id))}
        >
          <span className="tab-face">
            {tab.shared ? (
              <Faces chat={tab.id} />
            ) : (
              <Mascot
                character={tab.agent.character}
                state={state}
                size={tab.main && open ? 30 : 24}
                whole
              />
            )}
            {(stands === "needs" || isFresh) && !open && <span className="tab-dot" />}
          </span>
          {named && <span className="trunc">{tab.name}</span>}
          {stands === "works" && !open && named && <Ring size={12} />}
        </Base.Tab>
        {!tab.main && (
          // For the pointer alone: a list of tabs holds nothing else, and the keyboard has Delete.
          <IconButton
            label={`Close ${tab.name ?? "this chat"}`}
            icon="close"
            size={22}
            iconSize={11}
            pen={2.6}
            tip={false}
            className="tab-shut"
            aria-hidden="true"
            tabIndex={-1}
            onClick={() => close(tab.id)}
          />
        )}
      </div>
    );
  };
  const style = ({ index, l, w, pad, mark }: Strip["tabs"][number]) =>
    ({
      ...{ order: index, width: w, "--l": `${l}px`, "--w": `${w}px` },
      ...{ "--pad": `${pad}px`, "--mark": `${mark}px` },
    }) as CSSProperties;
  const data = ({ place, tab }: (typeof shown)[number]) => ({
    className: "chat-tab",
    "data-open": place.open || undefined,
    "data-main": tab.main || undefined,
    style: style(place),
  });
  return (
    <Base.Root
      className="chat-tabs"
      ref={root}
      style={{ width: strip.end }}
      value={all[at]?.id ?? null}
      onValueChange={(id) => go(all.findIndex((tab) => tab.id === id))}
    >
      <Base.List
        className="chat-tabs-list"
        style={{ left: strip.x }}
        aria-label="Open chats"
        activateOnFocus={false}
      >
        {first && <div {...data(first)}>{one(first)}</div>}
        <Reorder.Group
          as="div"
          axis="x"
          role="presentation"
          className="chat-tabs-moving"
          ref={group}
          values={others.map(({ tab }) => tab.id)}
          onReorder={(ids: string[]) => order(ids)}
        >
          {inHand.sorted(others).map((each) => (
            <MovingTab
              key={each.tab.id}
              id={each.tab.id}
              row={group}
              inset={(by) => strip.padAt(each.place.l + by) - each.place.pad}
              onPick={() => {
                inHand.take(others.map(({ tab }) => tab.id));
                // The one in the hand lies on the others, as only the open one does.
                if (!each.place.open) go(each.place.index);
              }}
              onDrop={inHand.drop}
              {...data(each)}
            >
              {one(each)}
            </MovingTab>
          ))}
        </Reorder.Group>
      </Base.List>
      <IconButton
        label="New chat"
        title="New chat, ⌘T"
        icon="plus"
        iconSize={16}
        pen={2}
        tip="bottom"
        className="tabs-new"
        style={{ left: strip.plusX }}
        onClick={() => begin(all[at]?.agent.id)}
      />
      {hidden.length > 0 && (
        <Menu
          label="More chats"
          width={250}
          side="bottom"
          align="start"
          trigger={
            <button
              type="button"
              className="tabs-more"
              aria-label={`${hidden.length} more chats`}
              style={{ left: strip.moreX }}
            >
              +{hidden.length}
            </button>
          }
          items={hidden.map((tab) => ({
            id: tab.id,
            name: tab.name ?? "",
            icon: tab.shared ? "mates" : <Mascot character={tab.agent.character} size={28} whole />,
            onPick: () => go(all.indexOf(tab)),
          }))}
        />
      )}
    </Base.Root>
  );
}

/**
 * While a hand moves one they stay in the document as they were, and only look moved: one that is taken out
 * and put in again doesn't glide. In their new order, by which the arrow keys go, a moment after.
 */
function useInHand() {
  const [were, setWere] = useState<readonly string[]>();
  const over = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(over.current), []);
  return {
    take: (ids: readonly string[]) => {
      clearTimeout(over.current);
      setWere((was) => was ?? ids);
    },
    drop: () => {
      over.current = setTimeout(setWere, 500, undefined);
    },
    sorted: <T extends { tab: Tab }>(all: readonly T[]) => {
      // One that came meanwhile stands at the end.
      const at = ({ tab }: T) => (were && (were.indexOf(tab.id) + 1 || Infinity)) ?? 0;
      return all.toSorted((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
    },
  };
}

/** Delete, or ⌫, on a tab: the one beside it has the keyboard then. */
function closeByKey(event: KeyPress<HTMLElement>, close: () => void) {
  if (event.key !== "Delete" && event.key !== "Backspace") return;
  event.preventDefault();
  const tabs = [...document.querySelectorAll<HTMLElement>(".tab-name")];
  const at = tabs.indexOf(event.currentTarget);
  (tabs[at + 1] ?? tabs[at - 1])?.focus();
  close();
}

/** One that can be dragged to another place. */
function MovingTab(props: {
  id: string;
  row: RefObject<HTMLDivElement | null>;
  /** How much further in its words begin when it is so far from its place. */
  inset(by: number): number;
  onPick(): void;
  onDrop(): void;
  className: string;
  style: CSSProperties;
  children: ReactNode;
}) {
  const { id, row, inset, onPick, onDrop, style, ...rest } = props;
  const el = useRef<HTMLDivElement>(null);
  const pull = useTabs().pulled(id);
  const isCalm = useReducedMotion();
  useMotionValueEvent(pull, "change", (by) => {
    el.current?.toggleAttribute("data-pulled", by !== 0);
    el.current?.style.setProperty("--inset", `${inset(by)}px`);
  });
  return (
    <Reorder.Item
      as="div"
      role="presentation"
      ref={el}
      value={id}
      // The tab in it has the keyboard, and nothing around that in a list of tabs may.
      tabIndex={undefined}
      layout="position"
      transition={{ layout: { duration: 0 } }}
      dragConstraints={row}
      dragElastic={0}
      dragTransition={isCalm ? undefined : { bounceStiffness: 500, bounceDamping: 45 }}
      onDragStart={onPick}
      onDragEnd={onDrop}
      style={{ ...style, x: pull }}
      {...rest}
    />
  );
}

/** Who is in a shared chat, one over the other, once that is known. */
function Faces({ chat }: { chat: string }) {
  const people = useShared().peopleIn(chat);
  if (!people.length) return <Drawing name="chat" size={24} />;
  return (
    <span className="tab-faces">
      {people.map(({ id, name, tone }) => (
        <Face key={id} name={name} tone={tone} size={19} />
      ))}
    </span>
  );
}
