// What stands beside a page: the tool that is open beside a chat, the sidebar, and what a page of its own
// puts there. The frame draws it all; the chat asks for the browser, and says what its agent is doing.
import {
  createContext,
  type FocusEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import type { Seat, Work } from "./data/this-mac.ts";
import { covers, type DeskAsk, type Plan, type Rect, roomNow, SPLIT, useRoom } from "./room.ts";
import { IconButton } from "./ui.tsx";

/** The tools beside a chat. `browser` is the Mac app's own, and `computer` the agent's in the cloud. */
export const TOOLS = ["agent", "chats", "browser", "computer", "files", "times"] as const;
export type PanelView = (typeof TOOLS)[number];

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

/** Where the person has the sidebar out: beside a chat and most pages, on Home, and beside a tool too. */
export type Sides = { page: boolean; home: boolean; tool: boolean; over: boolean };

/** Places in the window that others draw into. */
type Slot = "browser" | "box" | "above" | "beside" | "end" | "rail" | "seat";

export type Panel = {
  sides: Sides;
  /** `over`: it lies over the page, where there is no room beside it. */
  setSides(change: Partial<Sides>): void;
  /** A tool is open beside the chat, or over it. */
  open: boolean;
  view: PanelView;
  /** The person had it fill the window. The message box stands in its foot then. */
  wide: boolean;
  /** The computer is in its small window, over the chat. */
  pip: boolean;
  /** Opens this tool. The computer comes back from its small window for it. */
  show(view: PanelView): void;
  /** The same from its own button on the strip, which leaves the small window where it is, and closes it too. */
  pick(view: PanelView): void;
  close(): void;
  /** Opens the last one again, or closes it. */
  toggle(): void;
  /** Has the computer fill the window, unless it is said which. */
  setWide(on: boolean, view?: PanelView): void;
  setPip(on: boolean): void;
  /** Another page opened: an expanded one stays behind, and the small window with its conversation. */
  leave(conversation: boolean): void;
  slots: Readonly<Partial<Record<Slot, HTMLElement | null>>>;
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
  setDoing(doing: Panel["doing"], onMac?: boolean, who?: Who, chat?: string): void;
  /** The one that Files shows, and how many times one was opened; unset for the list of them. */
  document?: { id: string; title: string; times: number };
  /** Shows it, or the list. `opener` has the keyboard back when they are closed. */
  openDocument(doc: { id: string; title: string } | undefined, opener?: HTMLElement): void;
  /** Goes back to what was open before them, or closes them if nothing was. */
  closeDocuments(): void;
  /** The chat's share of what it and a tool have. */
  split: number;
  setSplit(split: number): void;
  /** What the open page has asked for: its message box, and what stands on its right. */
  asks: { box: boolean; desk: DeskAsk };
  setAsks(change: Partial<Panel["asks"]>): void;
};

const PanelContext = createContext<Panel | undefined>(undefined);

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
): void {
  const { setDoing } = usePanel();
  const { seat, work, answers = false } = who ?? {};
  useEffect(() => {
    setDoing(doing, onMac, seat && work && { seat, work, answers }, chat);
    return () => setDoing(undefined);
  }, [chat, doing, onMac, seat, work, answers, setDoing]);
}

/**
 * A ref for what takes the place of a button that goes away when pressed: the keyboard follows it
 * there, and stays where it is when it is somewhere already.
 */
export const catchFocus = (el: HTMLElement | null) => {
  if (document.activeElement === document.body) el?.focus();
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
    // React says nothing of what is taken away with the focus in it, so `here` holds then.
    onBlur: () => {
      here.current = false;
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
export function PanelProvider({ person, children }: { person?: string; children: ReactNode }) {
  const key = person && `oryxa.panel:${encodeURIComponent(person)}`;
  const [kept] = useState(() => recall(key));
  const small = covers(useRoom());
  const [open, setOpen] = useState(!small && !!kept.open);
  // A window made small, or zoomed until it is, shows the chat first; made large again, both.
  const [wasSmall, setWasSmall] = useState(small);
  if (wasSmall !== small) {
    setWasSmall(small);
    setOpen(!small && !!recall(key).open);
  }
  const [sides, setSidesNow] = useState<Sides>({
    ...{ page: kept.side !== false, home: !!kept.home, tool: false, over: false },
  });
  const [split, setSplitNow] = useState(kept.split ?? SPLIT);
  // The computer is in one place at a time: beside the chat, over it, or in its window.
  const [at, setAt] = useState<{ view: PanelView; wide: boolean; pip: boolean }>({
    ...{ view: kept.view ?? "agent", wide: false, pip: false },
  });
  const [doc, setDoc] = useState<Panel["document"]>();
  // Where closing the documents goes back to: what else was shown last, unset for closed.
  const before = useRef<{ view?: PanelView; opener?: HTMLElement }>({});
  if (!open || at.view !== "files") before.current = { view: open ? at.view : undefined };
  const [slots, setSlots] = useState<Panel["slots"]>({});
  const [asks, setAsksNow] = useState<Panel["asks"]>({ box: false, desk: {} });
  const [page, setPage] = useState<AgentPage>();
  const [{ doing, onMac, who, chat }, setNow] = useState<
    Pick<Panel, "doing" | "onMac" | "who" | "chat">
  >({ onMac: false });
  const setDoing = useCallback<Panel["setDoing"]>(
    (doing, onMac = false, who, chat) => setNow({ doing, onMac, who, chat }),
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
  const setSplit = useCallback<Panel["setSplit"]>(
    (split) => {
      setSplitNow(split);
      remember(key, { split });
    },
    [key],
  );
  const leave = useCallback(
    (conversation: boolean) =>
      setAt((was) => ({ ...was, wide: false, pip: was.pip && !conversation })),
    [],
  );
  const turn = useCallback(
    (isOpen: boolean, view?: PanelView) => {
      setOpen(isOpen);
      // Beside a tool the sidebar is asked for anew.
      if (!isOpen) setSidesNow((was) => ({ ...was, tool: false }));
      // Over the chat in a small window it comes and goes, which says nothing about a large one.
      if (!covers(roomNow())) remember(key, { open: isOpen, ...(view && { view }) });
    },
    [key],
  );

  // A computer that fell asleep gives the window back, and does not take it as it wakes.
  useEffect(() => {
    if (page?.state === "closed")
      setAt((was) => (was.wide && was.view === "computer" ? { ...was, wide: false } : was));
  }, [page?.state]);

  const panel = useMemo<Panel>(() => {
    const show = (view: PanelView) => {
      turn(true, view);
      setAt((was) => ({ view, wide: false, pip: was.pip && view !== "computer" }));
    };
    const close = () => {
      turn(false);
      setAt((was) => ({ ...was, wide: false }));
    };
    return {
      ...{ sides, setSides, open, ...at, show, close, leave, slots, setSlot, page, setPage },
      ...{ doing, chat, onMac, who, setDoing, split, setSplit, asks, setAsks },
      pick: (view) => (open && at.view === view ? close() : show(view)),
      toggle: () => (open ? close() : show(at.view)),
      setWide: (on, view) => {
        const next = view ?? (on ? "computer" : at.view);
        if (on) turn(true, next);
        setAt({ view: next, wide: on, pip: false });
      },
      setPip: (on) => {
        // It leaves the tools for the chat, and comes back to them.
        turn(!on, "computer");
        setAt({ view: "computer", wide: false, pip: on });
      },
      document: doc,
      openDocument: (one, opener) => {
        if (opener) before.current.opener = opener;
        // Not kept for the next visit, which would begin with them open and no document in sight.
        setOpen(true);
        setAt((was) => ({ view: "files", wide: false, pip: was.pip }));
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
    at,
    leave,
    slots,
    setSlot,
    page,
    doc,
    turn,
    doing,
    chat,
    onMac,
    who,
    setDoing,
    split,
    setSplit,
    asks,
    setAsks,
  ]);
  return <PanelContext.Provider value={panel}>{children}</PanelContext.Provider>;
}

// ---- Where things stand, for who draws them

const PlanContext = createContext<Plan | undefined>(undefined);
export const PlanProvider = PlanContext.Provider;

/** Where everything stands now. Unset outside the frame, as in a test of one page alone. */
export const usePlan = (): Plan | undefined => useContext(PlanContext);

export const placed = ({ x, y, w, h }: Rect) => ({ left: x, top: y, width: w, height: h });

/** The ref of such a place, the same at every draw. */
export function useSlot(name: Slot) {
  const { setSlot } = usePanel();
  return useCallback((el: HTMLElement | null) => setSlot(name, el), [setSlot, name]);
}

/** The place itself, once it is there. Unset outside the frame too. */
export const usePlace = (name: Slot) => useContext(PanelContext)?.slots[name];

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

/** What stands at the end of the row of tabs, as the day that is read: on the frost. */
export const RowEnd = ({ children }: { children: ReactNode }) => <Into slot="end">{children}</Into>;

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
  const { beside, cards, open, live, faces } = ask;
  useLayoutEffect(() => {
    setAsks?.({ desk: { beside, cards, open, live, faces } });
    return () => setAsks?.({ desk: {} });
  }, [setAsks, beside, cards, open, live, faces]);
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
  const { view, wide, setWide, close } = usePanel();
  const tool = usePlan()?.tool;
  const isPage = view === "browser" || view === "computer";
  return (
    <>
      <div className="tool-bar" style={tool && placed(tool.bar)}>
        {props.bar ?? (
          <>
            <h2 className="trunc">{props.title}</h2>
            <span className="tool-more trunc">{props.more}</span>
          </>
        )}
        {props.acts}
        {!tool?.must && (
          <IconButton
            label={wide ? "Back beside the chat" : "Fill the window"}
            icon={wide ? "shrink" : "expand"}
            iconSize={14}
            pen={2}
            tip="bottom"
            onClick={() => setWide(!wide, view)}
          />
        )}
        <IconButton
          label="Close"
          icon="close"
          iconSize={13}
          pen={2}
          tip="bottom"
          onClick={props.onClose ?? close}
        />
      </div>
      <div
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
