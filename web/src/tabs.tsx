// The chats that are open, as tabs: the main one first and always there, the others as they were opened.
// Whatever opens a chat only has to go to its address; its tab comes by itself.
import { Tabs as Base } from "@base-ui/react/tabs";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Reorder } from "motion/react-sync";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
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
  keepTabs,
  keptTabs,
  loadChat,
  type Message,
  type OpenTab,
} from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import { Menu } from "./menu.tsx";
import { isOver } from "./over.ts";
import { askForBox } from "./panel.tsx";
import { Ring } from "./parts/controls.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { Face } from "./parts/people.tsx";
import type { Strip } from "./room.ts";
import { sharedAt, useShared } from "./shared.tsx";
import { type AgentState, IconButton, Mascot } from "./ui.tsx";

export type Tab = {
  id: string;
  /** A chat that people share, whose tab has their faces. */
  shared: boolean;
  /** The main chat: called as its agent, and never closed. */
  main: boolean;
  /** Unset until the hub has said it. */
  name?: string;
  agent: AgentView;
  /** Nothing has been said in it. */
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
  children: ReactNode;
}) {
  const { person, chats } = props;
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const agents = useAgents();
  const { chats: sharedChats, on: shares } = useShared();
  const [kept, setKept] = useState(() => keptTabs(person));
  useEffect(() => keepTabs(person, kept), [person, kept]);

  const main = chats?.find((one) => one.main)?.id;
  const shared = sharedAt(pathname);
  const { chatId } = agents;
  // Settings by its own address lies over a new one, whose id nobody knows but its page.
  const here = shared ?? chatId ?? (pathname === "/settings" ? "" : undefined);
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

  // What those of the last visit are called that the list does not have, or that they are gone.
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const asked = useRef(new Set<string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for those that were kept.
  useEffect(() => {
    if (!chats) return;
    for (const { id, shared } of kept) {
      if (shared || id === here || id === main || asked.current.has(id)) continue;
      if (chats.some((one) => one.id === id)) continue;
      asked.current.add(id);
      loadChat(id).then(
        ({ title, agent }) => {
          agents.learn(id, agent, title);
          if (title) setNames((now) => ({ ...now, [id]: title }));
          else setKept((now) => now.filter((one) => one.id !== id));
        },
        // The hub is away: it stays, without its name.
        () => asked.current.delete(id),
      );
    }
  }, [isListed]);

  const all = useMemo<readonly Tab[]>(() => {
    const tabOf = ({ id, shared }: OpenTab): Tab => {
      const listed = chats?.find((one) => one.id === id);
      const isMain = id === main;
      const agent = agents.of(id);
      const name = shared
        ? sharedChats?.find((one) => one.id === id)?.title
        : isMain
          ? (agents.all?.find((one) => one.main) ?? agent).name
          : (listed?.title ?? agents.titleOf(id) ?? names[id]);
      const isNew = !shared && !!chats && !name;
      return {
        ...{ id, agent, isNew, main: isMain, shared: !!shared },
        name: isNew ? "New chat" : name,
      };
    };
    const rest = kept.filter(({ id, shared }) => id !== main && (!shared || shares));
    // Open already, and its tab comes with the list.
    const early = here !== undefined && here !== main && !rest.some(({ id }) => id === here);
    return [
      ...(main ? [{ id: main }] : []),
      ...rest,
      ...(early ? [{ id: here, ...(shared && { shared: true as const }) }] : []),
    ].map(tabOf);
  }, [agents, chats, kept, main, here, shared, sharedChats, shares, names]);

  const open = useCallback(
    ({ id, shared }: Pick<Tab, "id" | "shared">) =>
      void navigate({ to: shared ? "/shared/$id" : "/chat/$id", params: { id } }),
    [navigate],
  );
  const last = all.findIndex(({ id }) => id === here);
  const at = Math.max(0, last);
  const value = useMemo<Tabs>(() => {
    const begin = (agent?: string, message?: Message) => {
      // The one under Settings by its own address has no id here (`here`).
      const empty = all.find((one) => one.isNew && one.id);
      const id = empty && empty.agent.id === agent ? empty.id : beginChat();
      if (message) giveTo(person, id, message);
      // One that nothing was said in makes room for the one with another agent.
      if (empty && empty.id !== id) setKept((now) => now.filter((one) => one.id !== empty.id));
      askForBox();
      void navigate({ to: "/chat/$id", params: { id }, search: { agent } });
    };
    const tellIn = (id: string, message: Message) => {
      giveTo(person, id, message);
      open({ id, shared: false });
    };
    /** The chat of the person's with this agent that is open, or else the last one. */
    const chatWith = (agent: AgentView): string | undefined => {
      // The main one's is the main chat, or a new one where the hub is too old to have that.
      const mine = (one: { main?: boolean }) => (agent.main ? !!one.main : !one.main);
      const chat =
        all.find((one) => !one.shared && !one.isNew && mine(one) && one.agent.id === agent.id) ??
        chats?.find((one) => mine(one) && agents.of(one.id).id === agent.id);
      return chat?.id;
    };
    return {
      all,
      at,
      go: (index) => all[index] && open(all[index]),
      canClose: (index) => !!all[index] && !all[index].main,
      close: (id) => {
        const index = all.findIndex((one) => one.id === id);
        const left = all.filter((one) => one.id !== id);
        setKept((now) => now.filter((one) => one.id !== id));
        if (id !== here) return;
        const next = left[Math.min(index, left.length - 1)];
        if (next) open(next);
        else void navigate({ to: "/" });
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
  }, [all, at, here, chats, agents, navigate, open, person]);
  return <TabsContext.Provider value={value}>{props.children}</TabsContext.Provider>;
}

/**
 * ⌘1 to ⌘9, ⌘W, ⌘T, Ctrl Tab and ⇧⌘[ ]: by keys here, or from the menu of a Mac app that has them. Its New
 * Chat, in the menus, the Dock and by Quick ask, is ⌘T too.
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
    /** Whether there was one to close. */
    const close = () => {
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
      if (detail === "next") step(1);
      else if (detail === "previous") step(-1);
      else if (typeof detail === "number") goTo(detail - 1);
    };
    // One that is not closed here closes the window.
    const onClose = (event: Event) => close() && event.preventDefault();
    addEventListener("keydown", onKey);
    addEventListener("oryxa-hub:tab", onTab);
    addEventListener("oryxa-hub:close-tab", onClose);
    addEventListener("oryxa-hub:new-chat", begin);
    // A Mac app goes to "/" instead where a page does not say that it hears this.
    const { dataset } = document.documentElement;
    dataset.newChat = "yes";
    return () => {
      delete dataset.newChat;
      removeEventListener("oryxa-hub:new-chat", begin);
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

/** The row of tabs. Their outlines are the frame's to draw, with the page's. */
export function TabRow(props: {
  strip: Strip;
  standing: (tab: Tab) => "needs" | "works" | undefined;
  /** The window or a sheet's edge is being dragged: nothing glides then. */
  still: boolean;
}) {
  const { all, at, go, close, order, begin } = useTabs();
  const { strip } = props;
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
    const says = stands === "needs" ? ", needs you" : stands === "works" ? ", working" : "";
    return (
      <>
        <Base.Tab
          value={tab.id}
          className="tab-name"
          aria-label={`${tab.name ?? ""}${says}`}
          onAuxClick={(event) => event.button === 1 && !tab.main && close(tab.id)}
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
            {stands === "needs" && !open && <span className="tab-dot" />}
          </span>
          {named && <span className="trunc">{tab.name}</span>}
          {stands === "works" && !open && named && <Ring size={12} />}
        </Base.Tab>
        {!tab.main && (
          <IconButton
            label={`Close ${tab.name ?? "this chat"}`}
            icon="close"
            size={22}
            iconSize={11}
            pen={2.6}
            tip={false}
            className="tab-shut"
            onClick={() => close(tab.id)}
          />
        )}
      </>
    );
  };
  const style = ({ w, pad }: Strip["tabs"][number]) =>
    ({ width: w, "--pad": `${pad}px` }) as CSSProperties;
  const data = ({ place, tab }: (typeof shown)[number]) => ({
    className: "chat-tab",
    "data-open": place.open || undefined,
    "data-main": tab.main || undefined,
    style: style(place),
  });
  return (
    <Base.Root
      className="chat-tabs"
      style={{ left: strip.x }}
      value={all[at]?.id ?? null}
      onValueChange={(id) => go(all.findIndex((tab) => tab.id === id))}
    >
      <Base.List className="chat-tabs-list" aria-label="Open chats" activateOnFocus={false}>
        {first && <div {...data(first)}>{one(first)}</div>}
        <Reorder.Group
          as="div"
          axis="x"
          role="presentation"
          className="chat-tabs-moving"
          values={others.map(({ tab }) => tab.id)}
          onReorder={(ids: string[]) => order(ids)}
        >
          {others.map((each) => (
            <Reorder.Item
              as="div"
              role="presentation"
              key={each.tab.id}
              value={each.tab.id}
              tabIndex={-1}
              layout="position"
              transition={{
                layout: { duration: props.still ? 0 : 0.42, ease: [0.2, 0.8, 0.2, 1] },
              }}
              {...data(each)}
            >
              {one(each)}
            </Reorder.Item>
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
        style={{ left: strip.plusX - strip.x }}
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
              style={{ left: strip.moreX - strip.x }}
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
