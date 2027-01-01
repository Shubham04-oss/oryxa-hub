// What stands beside a page: the tool that is open beside a chat, the sidebar, and what a page of its own
// puts there. The frame draws it all; the chat asks for the browser, and says what its agent is doing.

import {
  createContext,
  type FocusEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import type { Frame } from "./data/frame.ts";
import type { Seat, Work } from "./data/this-mac.ts";
import { useFade } from "./fade.ts";
import { useEscape } from "./over.ts";
import { covers, type DeskAsk, type Plan, type Rect, roomNow, SPLIT, useCovers } from "./room.ts";
import { type AgentState, IconButton, Loading, Mascot } from "./ui.tsx";

/** The tools beside a chat. `browser` is the Mac app's own, and `computer` the agent's in the cloud. */
export const TOOLS = ["agent", "chats", "browser", "computer", "files", "times"] as const;
/** `steps` is what the agent did: the chat opens it, and it has no button on the strip. */
export type PanelView = (typeof TOOLS)[number] | "steps";
/** What can be watched in the small window over the chat. */
export type Small = "browser" | "computer";

/** The person's cloud computer, as browser-pane.tsx has it; `closed` is asleep. */
export type AgentPage = {
  state: "loading" | "live" | "failed" | "closed";
  /** The person has taken it over, and the open conversation's agent works on it. */
  mine: boolean;
  /** That agent is at work on it now. */
  using?: boolean;
  /** Unset while there is nothing to stop, or it is stopping. */
  stop?: () => void;
};

/** Who answers, where that one works, and whether it can, as far as this page knows. */
export type Who = { seat: Seat; work: Work; answers: boolean };

/** The open conversation and each of its jobs: eve's session, whose agent's it is, and whether it works now. */
type Worker = { session: string; agent?: string; works: boolean };
/** Of a chat that says nothing of it: the same one each time, which draws nothing anew. */
const NOBODY: readonly Worker[] = [];

/** Where the person has the sidebar out: beside a chat and most pages, on Home, and beside a tool too. */
type Sides = { page: boolean; home: boolean; tool: boolean; over: boolean };

/** Places in the window that others draw into. */
type Slot = "tool" | "box" | "above" | "beside" | "end" | "rail" | "seat";
type Slots = Readonly<Partial<Record<Slot, HTMLElement | null>>>;

export type Panel = {
  sides: Sides;
  /** `over`: it lies over the page, where there is no room beside it. */
  setSides(change: Partial<Sides>): void;
  /** A tool is open beside the chat, or over it. */
  open: boolean;
  /**
   * The tool that was open when the window was made small, where the chat comes first. It is hidden and not
   * taken away, so what is written in it is there again once there is room for both.
   */
  waits?: PanelView;
  view: PanelView;
  /** The person had it fill the window. The message box stands in its foot then. */
  wide: boolean;
  /** What is in the small window over the chat, which shows while no tool is open. */
  pip: Small | false;
  /** What the open tool begins at (`show`): another object each time it is asked for. */
  begins?: { at: string };
  /**
   * Opens this tool. What was in the small window comes back from it for its own. `at` is where it
   * begins: a file's path or a document's id in Files, the id of a reply in what the agent did.
   */
  show(view: PanelView, at?: string): void;
  /** The same from its own button on the strip, which leaves the small window where it is, and closes it too. */
  pick(view: PanelView): void;
  close(): void;
  /** Opens the last one again, or closes it. */
  toggle(): void;
  /** Has the computer fill the window, unless it is said which. */
  setWide(on: boolean, view?: PanelView): void;
  setPip(which: Small | false): void;
  /** Another page opened: an expanded one stays behind, and the small window with its conversation. */
  leave(conversation: boolean): void;
  setSlot(name: Slot, el: HTMLElement | null): void;
  page?: AgentPage;
  setPage(page: AgentPage | undefined): void;
  /** What goes on in the open conversation, by what it hears itself; unset while it can't know. */
  doing?: "idle" | "working" | "waiting" | "failed";
  /** The conversation that says so: the address changes a moment before the page does. */
  chat?: string;
  /** The page it was last in is in the Mac app's own Browser. */
  onMac: boolean;
  /** Who answers in the open conversation; unset when no one can say. */
  who?: Who;
  workers: readonly Worker[];
  setDoing(
    doing: Panel["doing"],
    onMac?: boolean,
    who?: Who,
    chat?: string,
    workers?: readonly Worker[],
  ): void;
  /** The one that Files shows, and how many times one was opened; unset for the files themselves. */
  document?: { id: string; title: string; times: number };
  /** Shows it, or the files of the chat. `opener` has the keyboard back when they are closed. */
  openDocument(doc: { id: string; title: string } | undefined, opener?: HTMLElement): void;
  /** Goes back to what was open before them, or closes them if nothing was. */
  closeDocuments(): void;
  /** What the person is called, for their face. */
  you: string;
  /** Whose turns run now, and what each is on, as the hub says it by the minute. */
  working: Frame["working"];
  /** What the open page has asked for: its message box, and what stands on its right. */
  asks: { box: boolean; desk: DeskAsk };
  setAsks(change: Partial<Panel["asks"]>): void;
};

const PanelContext = createContext<Panel | undefined>(undefined);
/** Apart from the rest, as each step of the divider changes it, and only the window asks for it. */
const SplitContext = createContext<[split: number, setSplit: (split: number) => void]>([
  SPLIT,
  () => undefined,
]);
/** The chat's share of what it and a tool have. */
export const useSplit = () => useContext(SplitContext);
/** Apart too, as one that comes is news to those alone who draw there. */
const SlotsContext = createContext<Slots>({});
export const useSlots = () => useContext(SlotsContext);

export function usePanel(): Panel {
  const panel = useContext(PanelContext);
  if (!panel) throw new Error("usePanel outside PanelProvider");
  return panel;
}

/** For the open conversation: what its agent does and who answers, which the panel says under its name. */
export function useAgentDoing(
  chat: string,
  doing: Panel["doing"],
  onMac: boolean,
  who: Who | undefined,
  workers: readonly Worker[] = NOBODY,
): void {
  const { setDoing } = usePanel();
  const { seat, work, answers = false } = who ?? {};
  // The same ones again are no news, though the list is another at each draw.
  const at = JSON.stringify(workers);
  useEffect(() => {
    setDoing(doing, onMac, seat && work && { seat, work, answers }, chat, JSON.parse(at));
    return () => setDoing(undefined);
  }, [chat, doing, onMac, seat, work, answers, at, setDoing]);
}

/**
 * A ref for what takes the place of a button that goes away when pressed: the keyboard follows it
 * there, and stays where it is when it is somewhere already.
 */
export const catchFocus = (el: HTMLElement | null) => {
  if (document.activeElement === document.body) el?.focus();
};

/** The keyboard is in a field, or on what somebody came to by the keys, and not on what the pointer pressed. */
export const isKeyboardBusy = () => {
  const { activeElement: has, body } = document;
  return !!has && has !== body && has.matches(":focus-visible");
};

/** Puts the caret after what is in the message box: one that is drawn anew has it at the front. */
export const writeOn = (box: HTMLTextAreaElement | null) => {
  box?.focus({ preventScroll: true });
  box?.setSelectionRange(box.value.length, box.value.length);
};

/**
 * For a page that is there to write in: its message box has the keyboard as it opens, and as it is `another`
 * page, unless that is in use.
 */
export function useWritesHere(box: RefObject<HTMLTextAreaElement | null>, another?: unknown) {
  const panel = useContext(PanelContext);
  // What is in it is drawn a moment before the window shows the box, and until then it takes no keyboard.
  const isThere = !panel || panel.asks.box;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once more for another page.
  useEffect(() => {
    if (isThere && !isKeyboardBusy()) writeOn(box.current);
  }, [isThere, another, box]);
}

/** For a chat that is asked for by name, as with ⌘T: whatever has the keyboard, its message box gets it. */
export const askForBox = () => {
  const { activeElement: had } = document;
  if (had instanceof HTMLElement) had.blur();
  // The one that is there already: a page that comes takes it from there (`useWritesHere`).
  document.querySelector<HTMLElement>(".box textarea")?.focus({ preventScroll: true });
};

/**
 * For a part of the page that can go, or whose buttons do when they are pressed: `catches` gives the
 * keyboard a place when that leaves it none. Not for a mouse or a finger, which need none.
 */
export function useFocusKept(catches: (() => void) | undefined) {
  const here = useRef(false);
  useEffect(() => {
    if (here.current && catches && document.activeElement === document.body) {
      here.current = false;
      catches();
    }
  });
  return {
    onFocus: (event: FocusEvent) => {
      here.current = event.target.matches(":focus-visible");
    },
    // React says nothing of what is taken away with the focus in it, so `here` holds then. A card that
    // turns over (`inert`) loses it in the browser's own time, with no draw after that.
    onBlur: ({ target }: FocusEvent) => {
      const isShut = here.current && !!target.closest("[inert]");
      here.current = false;
      if (isShut && catches)
        queueMicrotask(() => document.activeElement === document.body && catches());
    },
  };
}

type Kept = { open?: boolean; view?: PanelView; side?: boolean; home?: boolean; split?: number };

const isTool = (view: unknown): view is PanelView =>
  // An older Mac app has no Browser of its own.
  TOOLS.some((tool) => tool === view) && (view !== "browser" || !!window.thisMac?.browser);

function recall(key: string | undefined): Kept {
  try {
    const kept = JSON.parse((key && localStorage.getItem(key)) || "{}");
    const { split } = kept;
    return {
      open: kept.open === true && isTool(kept.view),
      view: isTool(kept.view) ? kept.view : undefined,
      side: kept.side !== false,
      home: kept.home === true,
      split: typeof split === "number" && split > 0 && split < 1 ? split : undefined,
    };
  } catch {
    // unreadable, or a browser that keeps nothing: it starts as it is drawn
    return {};
  }
}

function remember(key: string | undefined, change: Kept) {
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify({ ...recall(key), ...change }));
  } catch {
    // a browser that keeps nothing
  }
}

/** `person` is whose tool, sidebar and split this browser keeps; without one, none. */
export function PanelProvider(props: {
  person?: string;
  you?: string | null;
  working?: Frame["working"];
  children: ReactNode;
}) {
  const { person, working, children } = props;
  const you = props.you ?? "You";
  const key = person && `oryxa.panel:${encodeURIComponent(person)}`;
  const [kept] = useState(() => recall(key));
  const small = useCovers();
  const [open, setOpen] = useState(!small && !!kept.open);
  const [waits, setWaits] = useState<PanelView>();
  const [sides, setSidesNow] = useState<Sides>({
    ...{ page: kept.side !== false, home: !!kept.home, tool: false, over: false },
  });
  const [split, setSplitNow] = useState(kept.split ?? SPLIT);
  // The computer is in one place at a time: beside the chat, over it, or in its window.
  const [at, setAt] = useState<Pick<Panel, "view" | "wide" | "pip" | "begins">>({
    ...{ view: kept.view ?? "agent", wide: false, pip: false },
  });
  // A window made small, or zoomed until it is, shows the chat first; made large again, both: the tool that
  // was asked for meanwhile, or the one that waited.
  const [wasSmall, setWasSmall] = useState(small);
  if (wasSmall !== small) {
    setWasSmall(small);
    const last = recall(key);
    const view = open ? at.view : (waits ?? (last.open ? last.view : undefined));
    setWaits(small ? view : undefined);
    setOpen(!small && !!view);
    if (!small && view)
      setAt({
        ...(at.view === view ? at : { view, wide: false }),
        pip: at.pip !== view && at.pip,
      });
  }
  const [doc, setDoc] = useState<Panel["document"]>();
  // Where closing the documents goes back to: what else was shown last, unset for closed.
  const before = useRef<{ view?: PanelView; opener?: HTMLElement }>({});
  if (!(open || waits === "files") || at.view !== "files")
    before.current = { view: open ? at.view : undefined };
  const [slots, setSlots] = useState<Slots>({});
  const [asks, setAsksNow] = useState<Panel["asks"]>({ box: false, desk: {} });
  const [page, setPage] = useState<AgentPage>();
  const [{ doing, onMac, who, chat, workers }, setNow] = useState<
    Pick<Panel, "doing" | "onMac" | "who" | "chat" | "workers">
  >({ onMac: false, workers: NOBODY });
  const setDoing = useCallback<Panel["setDoing"]>(
    (doing, onMac = false, who, chat, workers = NOBODY) =>
      setNow({ doing, onMac, who, chat, workers }),
    [],
  );
  const setSlot = useCallback<Panel["setSlot"]>(
    (name, el) => setSlots((was) => (was[name] === el ? was : { ...was, [name]: el })),
    [],
  );
  const setAsks = useCallback<Panel["setAsks"]>(
    (change) => setAsksNow((was) => ({ ...was, ...change })),
    [],
  );
  const setSides = useCallback<Panel["setSides"]>(
    (change) => {
      setSidesNow((was) => ({ ...was, ...change }));
      if (change.page !== undefined) remember(key, { side: change.page });
      if (change.home !== undefined) remember(key, { home: change.home });
    },
    [key],
  );
  const setSplit = useCallback(
    (split: number) => {
      setSplitNow(split);
      remember(key, { split });
    },
    [key],
  );
  const leave = useCallback(
    (conversation: boolean) =>
      setAt((was) => ({ ...was, wide: false, pip: !conversation && was.pip })),
    [],
  );
  const turn = useCallback(
    (isOpen: boolean, view?: PanelView) => {
      setOpen(isOpen);
      // Beside a tool the sidebar is asked for anew.
      if (!isOpen) setSidesNow((was) => ({ ...was, tool: false }));
      // Over the chat in a small window it comes and goes, which says nothing about a large one.
      if (covers(roomNow())) return;
      // Nor does what one reply did: the next visit begins without it.
      remember(key, view === "steps" ? { open: false } : { open: isOpen, ...(view && { view }) });
    },
    [key],
  );

  // A computer that fell asleep gives the window back, and does not take it as it wakes.
  useEffect(() => {
    if (page?.state === "closed")
      setAt((was) => (was.wide && was.view === "computer" ? { ...was, wide: false } : was));
  }, [page?.state]);

  const panel = useMemo<Panel>(() => {
    const show = (view: PanelView, at?: string) => {
      turn(true, view);
      setAt((was) => ({
        ...{ view, wide: false, begins: at === undefined ? undefined : { at } },
        pip: was.pip !== view && was.pip,
      }));
    };
    const close = () => {
      turn(false);
      setAt((was) => ({ ...was, wide: false }));
    };
    return {
      ...{ sides, setSides, open, waits, ...at, show, close, leave, setSlot, page, setPage },
      ...{ doing, chat, onMac, who, workers, setDoing, asks, setAsks },
      ...{ you, working },
      pick: (view) => (open && at.view === view ? close() : show(view)),
      toggle: () => (open ? close() : show(at.view)),
      setWide: (on, view) => {
        const next = view ?? (on ? "computer" : at.view);
        if (on) turn(true, next);
        setAt((was) => ({ ...was, view: next, wide: on, pip: was.pip !== next && was.pip }));
      },
      setPip: (which) => {
        // It leaves the tools for the chat.
        if (which) turn(false, which);
        // One that waits for a larger window stays what it is.
        setAt((was) =>
          which && !waits ? { view: which, wide: false, pip: which } : { ...was, pip: which },
        );
      },
      document: doc,
      openDocument: (one, opener) => {
        if (opener) before.current.opener = opener;
        // Not kept for the next visit, which would begin with them open and no document in sight.
        setOpen(true);
        // Back at the list, the one that was read is picked there.
        const begins = one || !doc ? undefined : { at: doc.id };
        setAt((was) => ({ view: "files", wide: false, pip: was.pip, begins }));
        setDoc((was) => one && { id: one.id, title: one.title, times: (was?.times ?? 0) + 1 });
      },
      closeDocuments: () => {
        const { view, opener } = before.current;
        // First, as a small window hides the chat, with what opened them, until they are gone.
        flushSync(() => {
          setOpen(!!view);
          setAt((was) => ({ ...was, view: view ?? "files", wide: false }));
          setDoc(undefined);
        });
        opener?.focus();
      },
    };
  }, [
    sides,
    setSides,
    open,
    waits,
    at,
    leave,
    setSlot,
    page,
    doc,
    turn,
    doing,
    chat,
    onMac,
    who,
    workers,
    you,
    working,
    setDoing,
    asks,
    setAsks,
  ]);
  const share = useMemo<[number, typeof setSplit]>(() => [split, setSplit], [split, setSplit]);
  return (
    <PanelContext.Provider value={panel}>
      <SplitContext.Provider value={share}>
        <SlotsContext.Provider value={slots}>{children}</SlotsContext.Provider>
      </SplitContext.Provider>
    </PanelContext.Provider>
  );
}

// ---- Where things stand, for who draws them

const PlanContext = createContext<Plan | undefined>(undefined);
const CoveredContext = createContext(false);
export function PlanProvider({ value, children }: { value: Plan; children: ReactNode }) {
  return (
    <PlanContext.Provider value={value}>
      <CoveredContext.Provider value={!!value.tool?.wide}>{children}</CoveredContext.Provider>
    </PlanContext.Provider>
  );
}

/** Where everything stands now. Unset outside the frame, as in a test of one page alone. */
export const usePlan = (): Plan | undefined => useContext(PlanContext);
/** The tool that is open, if one is. None outside the frame too. */
export function useOpenTool(): PanelView | undefined {
  const panel = useContext(PanelContext);
  return panel?.open ? panel.view : undefined;
}
/** Whether a tool lies over the chat. For who needs no more of the plan, which is another at each step. */
export const useIsCovered = (): boolean => useContext(CoveredContext);

export const placed = ({ x, y, w, h }: Rect) => ({ left: x, top: y, width: w, height: h });

/** The ref of such a place, the same at every draw. */
export function useSlot(name: Slot) {
  const { setSlot } = usePanel();
  return useCallback((el: HTMLElement | null) => setSlot(name, el), [setSlot, name]);
}

/** The place itself, once it is there. Unset outside the frame too. */
export const usePlace = (name: Slot) => useSlots()[name];

/** Draws into a place of the window. Where there is no window, it stands where it is written. */
function Into({ slot, children }: { slot: Slot; children: ReactNode }) {
  const isFramed = !!usePlan();
  const el = usePlace(slot);
  if (el) return createPortal(children, el);
  return isFramed ? null : children;
}

/**
 * The message box of the open page: the window draws the pill, cuts the sheet around it, and moves both.
 * `children` are what is in it, `above` what stands on it. A page has at most one.
 */
export function MessageBox(props: { above?: ReactNode; children: ReactNode }) {
  const setAsks = useContext(PanelContext)?.setAsks;
  useLayoutEffect(() => {
    setAsks?.({ box: true });
    return () => setAsks?.({ box: false });
  }, [setAsks]);
  return (
    <>
      {props.above && <Into slot="above">{props.above}</Into>}
      <Into slot="box">{props.children}</Into>
    </>
  );
}

/** Who answers, on the agent's own page, while that is open: the chat draws it, as it knows. */
export function SeatPlace({ children }: { children: ReactNode }) {
  const el = usePlace("seat");
  return el ? createPortal(children, el) : null;
}

/** What stands at the end of the row of tabs, as the menu of a shared chat: on the frost. */
export const RowEnd = ({ children }: { children: ReactNode }) => <Into slot="end">{children}</Into>;

/** Nobody knows yet what will stand there: the tabs leave it the room that it had last. */
export const RowEndComes = () => (
  <RowEnd>
    <span data-comes />
  </RowEnd>
);

/**
 * What a chat has in the window before it is there: the end of its row, and its message box, as the outline
 * can't glide from one tab to another without that.
 */
export const ChatComes = () => (
  <>
    <MessageBox>{null}</MessageBox>
    <RowEndComes />
  </>
);

/**
 * What stands on the right of a page that is one sheet: a stack of cards, or one sheet to read or to fill
 * in. The words and the message box move left for it, or go where there is room for one column alone.
 * Without `beside` it waits there unseen. `usePlan().desk` says where it and each card stand.
 */
export function Beside({
  label,
  children,
  ...ask
}: DeskAsk & { label: string; children: ReactNode }) {
  const setAsks = useContext(PanelContext)?.setAsks;
  const { beside, cards, open, live, tall, faces } = ask;
  useLayoutEffect(() => {
    setAsks?.({ desk: { beside, cards, open, live, tall, faces } });
    return () => setAsks?.({ desk: {} });
  }, [setAsks, beside, cards, open, live, tall, faces]);
  return (
    <Into slot="beside">
      <section aria-label={label}>{children}</section>
    </Into>
  );
}

/**
 * One tool, on the sheet beside the chat. `bar` stands in place of its name, `more` is said beside that,
 * and `acts` stand before Fill the window and Close. `foot` stays while the rest scrolls.
 */
export function ToolSheet(props: {
  title: string;
  more?: string;
  bar?: ReactNode;
  acts?: ReactNode;
  foot?: ReactNode;
  /** Where closing it does more than that, as for a document that was opened from the chat. */
  onClose?: () => void;
  children: ReactNode;
}) {
  const { open, view, wide, setWide, close } = usePanel();
  const { tool, room } = usePlan() ?? {};
  const isPage = view === "browser" || view === "computer";
  const tip = view === "browser" ? "native" : "bottom";
  const rest = useRef<HTMLDivElement>(null);
  useFade(rest);
  useEscape((event) => {
    event.preventDefault();
    setWide(false, view);
  }, open && wide);
  return (
    <>
      <div className="tool-bar" style={tool && placed(tool.bar)}>
        {props.bar ?? (
          <>
            <h2 className="trunc">{props.title}</h2>
            {/* In the smallest window the buttons leave no room for it, and the foot says it too. */}
            <span className="tool-more trunc">
              {!(props.acts && room?.size === "tiny") && props.more}
            </span>
          </>
        )}
        {props.acts}
        {!tool?.must && (
          <IconButton
            label={wide ? "Back beside the chat" : "Fill the window"}
            icon={wide ? "shrink" : "expand"}
            iconSize={14}
            pen={2}
            tip={tip}
            onClick={() => setWide(!wide, view)}
          />
        )}
        <IconButton
          label="Close"
          icon="close"
          iconSize={13}
          pen={2}
          tip={tip}
          onClick={props.onClose ?? close}
        />
      </div>
      <div
        ref={rest}
        className="tool-view"
        data-page={isPage || undefined}
        style={tool && placed(tool.view(!!props.foot))}
      >
        {props.children}
      </div>
      {props.foot && (
        <div className="tool-foot" style={tool && placed(tool.foot)}>
          {props.foot}
        </div>
      )}
    </>
  );
}

/** The foot of a tool: a picture, two lines on how things stand, and what can be done about it. */
export function ToolFoot(props: {
  face: ReactNode;
  title: string;
  line?: ReactNode;
  /** Something went wrong: said at once. */
  loud?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      {props.face}
      <p className="foot-says" role={props.loud ? "alert" : "status"}>
        <span className="cut">{props.title}</span>
        {props.line && <span className="cut">{props.line}</span>}
      </p>
      {props.children}
    </>
  );
}

/** A tool with nothing in it: whose chat it is, why it is empty, and what fills it. */
export function ToolEmpty(props: {
  title: ReactNode;
  line?: string;
  state?: AgentState;
  children?: ReactNode;
}) {
  return (
    <div className="tool-empty">
      <Mascot size={104} state={props.state} />
      <h3>{props.title}</h3>
      {props.line && <p>{props.line}</p>}
      {props.children}
    </div>
  );
}

/** Where the open chat draws a tool of its own: the computer, its files, what its agent did. */
export function ToolPlace() {
  return <div className="tool-place" ref={useSlot("tool")} />;
}
const OF_CHAT = { computer: "Cloud computer", files: "Files", steps: "What it did" };

/**
 * One of those, drawn for as long as it is open. It is always there itself, so that the keyboard is on the
 * tool's button, or in the message box where it has none, once the tool has gone with that in it.
 */
export function OfChat(props: {
  view: keyof typeof OF_CHAT;
  /** Something else is in its place. */
  not?: boolean;
  children: () => ReactNode;
}) {
  const { open, waits, view } = usePanel();
  const place = usePlace("tool");
  // Nothing is written in the computer, whose one picture goes to the small window meanwhile.
  const isThere = open || (waits && view !== "computer");
  const kept = useFocusKept(() =>
    (
      document.querySelector<HTMLElement>(`.rail [data-tool="${props.view}"], .drawer-button`) ??
      document.querySelector<HTMLElement>(".box textarea")
    )?.focus(),
  );
  if (!isThere || view !== props.view || props.not || !place) return null;
  return createPortal(
    <div className="tool-place" {...kept}>
      {props.children()}
    </div>,
    place,
  );
}

/** Those while the chat is not there yet, or can't be read: the name of each, and the way to close it. */
export function ToolWaits({ comes }: { comes: boolean }) {
  const { document } = usePanel();
  return Object.entries(OF_CHAT).map(([view, title]) => (
    <OfChat key={view} view={view as keyof typeof OF_CHAT} not={view === "files" && !!document}>
      {() => (
        <ToolSheet title={title}>
          {comes ? (
            <Loading />
          ) : (
            <ToolEmpty
              title="Cannot reach the hub"
              line="This is here again as soon as the chat is."
              state="Cannot be reached"
            />
          )}
        </ToolSheet>
      )}
    </OfChat>
  ));
}
