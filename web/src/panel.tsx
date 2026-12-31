// What the right-hand panel shows. The frame draws it (agent-panel.tsx); the chat asks it to show the
// browser, and tells it what the agent is doing.
import {
  createContext,
  type FocusEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Seat, Work } from "./data/this-mac.ts";
import { narrow } from "./ui.tsx";

/** `browser` is the Mac app's own, and `computer` the agent's in the cloud. */
export type PanelView =
  "sessions" | "documents" | "browser" | "computer" | "permission" | "job" | "tools";

/** The person's cloud computer, as browser-pane.tsx has it; `closed` is asleep. */
export type AgentPage = {
  state: "loading" | "live" | "failed" | "closed";
  /** The person has taken it over, and the open conversation's agent works on it. */
  mine: boolean;
  /** Unset while there is nothing to stop, or it is stopping. */
  stop?: () => void;
};

/** A page is wider than the rest, so each kind of view keeps a width of its own. */
export type PanelWidths = { browser: number; other: number };

/** Who answers, where that one works, and whether it can, as far as this page knows. */
export type Who = { seat: Seat; work: Work; answers: boolean };

export type Panel = {
  /** The sidebar on the left is shown. */
  side: boolean;
  /** What it takes of the window's width: nothing while it lies over the page. */
  sideWidth: number;
  toggleSide(): void;
  /** Puts it away where it lies over the page, as following a link there does. */
  tuckSide(): void;
  open: boolean;
  view: PanelView;
  /** What it shows fills the page, and the message box moves under it. */
  wide: boolean;
  /** The computer is in its small window, over the chat. */
  pip: boolean;
  /** Opens the panel on this view. The computer comes back from its small window for it. */
  show(view: PanelView): void;
  /** The same from the panel's own switcher, which leaves the small window where it is. */
  pick(view: PanelView): void;
  toggle(): void;
  /** Expands the computer, unless it is said which. */
  setWide(on: boolean, view?: "browser" | "computer"): void;
  setPip(on: boolean): void;
  /** Another page opened: an expanded one stays behind, and the small window with its conversation. */
  leave(conversation: boolean): void;
  /** Where the live picture and the message box are drawn, when the panel holds them. */
  browserSlot: HTMLElement | null;
  composerSlot: HTMLElement | null;
  setSlot(name: "browser" | "composer", el: HTMLElement | null): void;
  page?: AgentPage;
  setPage(page: AgentPage | undefined): void;
  /** It shows a page or the computer, which takes the agent's own room and more width. */
  watching: boolean;
  /** What goes on in the open conversation, by what it hears itself; unset while it can't know. */
  doing?: "idle" | "working" | "waiting" | "failed";
  /** The conversation that says so: the address changes a moment before the page does. */
  chat?: string;
  /** The page it was last in is in the Mac app's own Browser. */
  onMac: boolean;
  /** Who answers in the open conversation; unset when no one can say. */
  who?: Who;
  setDoing(doing: Panel["doing"], onMac?: boolean, who?: Who, chat?: string): void;
  /** The document open in the Documents view, or unset to list all documents. */
  documentId?: string;
  /** Title shown immediately while the document loads. */
  documentTitle?: string;
  /** Increments on each explicit open so focus moves into the document view. */
  documentOpenSeq: number;
  /** Opens the panel on this document at its latest version, remembering what opened it. */
  openDocument(id: string, options?: { title?: string; opener?: HTMLElement | null }): void;
  /** Opens the list of all documents in the panel. */
  showDocuments(): void;
  /** Closes the panel from Documents, returning focus to the card button that opened it if still shown. */
  closeDocument(): void;
  widths: PanelWidths;
  setWidth(kind: keyof PanelWidths, width: number): void;
};

const PanelContext = createContext<Panel | undefined>(undefined);

export function usePanel(): Panel {
  const panel = useContext(PanelContext);
  if (!panel) throw new Error("usePanel outside PanelProvider");
  return panel;
}

/** For components that work inside the frame and in standalone tests without a panel. */
export function useOptionalPanel(): Panel | undefined {
  return useContext(PanelContext);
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

export const startWidths: PanelWidths = { browser: 560, other: 320 };

type Kept = Partial<PanelWidths & { open: boolean; side: boolean }>;

// Under this the sidebar, the page and the panel do not fit beside each other (styles/frame.css).
const SMALL = "(max-width: 59.99rem)";

function recall(key: string | undefined): Kept {
  try {
    const kept = JSON.parse((key && localStorage.getItem(key)) || "{}");
    const width = (n: unknown) => (typeof n === "number" && n > 0 ? n : undefined);
    return {
      open: kept.open !== false,
      side: kept.side !== false,
      browser: width(kept.browser),
      other: width(kept.other),
    };
  } catch {
    // unreadable, or a browser that keeps nothing: the panel starts as it is drawn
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

/** `person` is whose widths, and what of both sides is open, this browser keeps; without one, none. */
export function PanelProvider({ person, children }: { person?: string; children: ReactNode }) {
  const key = person && `oryxa.panel:${encodeURIComponent(person)}`;
  const [open, setOpen] = useState(() => !narrow() && recall(key).open !== false);
  const [wantsSide, setWantsSide] = useState(() => recall(key).side !== false);
  const [small, setSmall] = useState(
    () => typeof window !== "undefined" && matchMedia(SMALL).matches,
  );
  // Shown though there is no room for it, because the person asked.
  const [squeezed, setSqueezed] = useState(false);
  const [widths, setWidths] = useState<PanelWidths>(() => {
    const { browser = startWidths.browser, other = startWidths.other } = recall(key);
    return { browser, other };
  });
  // The computer is in one place at a time: beside the chat, filling the page, or in its window.
  const [at, setAt] = useState<{ view: PanelView; wide: boolean; pip: boolean }>({
    view: "sessions",
    wide: false,
    pip: false,
  });
  const [doc, setDoc] = useState<{ id?: string; title?: string; seq: number }>({ seq: 0 });
  const docOpener = useRef<HTMLElement | null>(null);
  const [browserSlot, setBrowserSlot] = useState<HTMLElement | null>(null);
  const [composerSlot, setComposerSlot] = useState<HTMLElement | null>(null);
  const [page, setPage] = useState<AgentPage>();
  const [{ doing, onMac, who, chat }, setNow] = useState<
    Pick<Panel, "doing" | "onMac" | "who" | "chat">
  >({ onMac: false });
  const setDoing = useCallback<Panel["setDoing"]>(
    (doing, onMac = false, who, chat) => setNow({ doing, onMac, who, chat }),
    [],
  );
  const setSlot = useCallback<Panel["setSlot"]>(
    (name, el) => (name === "browser" ? setBrowserSlot(el) : setComposerSlot(el)),
    [],
  );
  const setWidth = useCallback<Panel["setWidth"]>(
    (kind, width) => {
      setWidths((was) => ({ ...was, [kind]: width }));
      remember(key, { [kind]: width });
    },
    [key],
  );
  const leave = useCallback(
    (conversation: boolean) =>
      setAt((was) => ({ ...was, wide: false, pip: was.pip && !conversation })),
    [],
  );
  const turn = useCallback(
    (isOpen: boolean) => {
      setOpen(isOpen);
      // Over the chat on a narrow screen it comes and goes, which says nothing about a wide one.
      if (!narrow()) remember(key, { open: isOpen });
    },
    [key],
  );

  // A window made narrow, or zoomed until it is, shows the chat first; made wide again, both.
  useEffect(() => {
    const query = matchMedia("(max-width: 47.99rem)");
    const fit = () => setOpen(!query.matches && recall(key).open !== false);
    query.addEventListener("change", fit);
    return () => query.removeEventListener("change", fit);
  }, [key]);

  useEffect(() => {
    const query = matchMedia(SMALL);
    const fit = () => setSmall(query.matches);
    query.addEventListener("change", fit);
    return () => query.removeEventListener("change", fit);
  }, []);

  // The Browser, documents, and the computer asleep keep their wide place too.
  const watching =
    at.view === "browser" || at.view === "documents" || (at.view === "computer" && !at.pip);
  // A page beside the chat needs the room, so the sidebar steps aside until the person asks for it.
  const tight = small || (open && watching);
  const side = tight ? squeezed : wantsSide;
  const [wasTight, setWasTight] = useState(tight);
  if (wasTight !== tight) {
    setWasTight(tight);
    setSqueezed(false);
  }

  // A computer that fell asleep gives the window back, and does not take it as it wakes.
  useEffect(() => {
    if (page?.state === "closed")
      setAt((was) => (was.wide && was.view === "computer" ? { ...was, wide: false } : was));
  }, [page?.state]);

  const panel = useMemo<Panel>(
    () => ({
      side,
      // As --side-width in styles/tokens.css.
      sideWidth: side && !small ? 252 : 0,
      toggleSide: () => {
        if (tight) return setSqueezed(!squeezed);
        setWantsSide(!wantsSide);
        remember(key, { side: !wantsSide });
      },
      tuckSide: () => {
        if (small) setSqueezed(false);
      },
      open,
      ...at,
      show: (view) => {
        if (view !== "documents") docOpener.current = null;
        turn(true);
        setAt((was) => ({ view, wide: false, pip: was.pip && view !== "computer" }));
      },
      pick: (view) => {
        if (view !== "documents") docOpener.current = null;
        setAt((was) => ({ view, wide: false, pip: was.pip }));
      },
      toggle: () => {
        if (open) {
          docOpener.current = null;
          setDoc((was) => ({ seq: was.seq }));
        }
        turn(!open);
        setAt((was) => ({ view: "sessions", wide: false, pip: was.pip }));
      },
      setWide: (on, view) => {
        if (on) turn(true);
        setAt((was) => ({ view: view ?? (on ? "computer" : was.view), wide: on, pip: false }));
      },
      setPip: (on) => {
        if (!on) turn(true);
        // There is no chat to be over while the panel covers it.
        else if (narrow()) turn(false);
        setAt({ view: on ? "sessions" : "computer", wide: false, pip: on });
      },
      leave,
      browserSlot,
      composerSlot,
      setSlot,
      page,
      setPage,
      watching,
      doing,
      chat,
      onMac,
      who,
      setDoing,
      documentId: doc.id,
      documentTitle: doc.title,
      documentOpenSeq: doc.seq,
      openDocument: (id, options) => {
        if (options && "opener" in options) docOpener.current = options.opener ?? null;
        turn(true);
        setAt((was) => ({ view: "documents", wide: false, pip: was.pip }));
        setDoc((was) => ({ id, title: options?.title, seq: was.seq + 1 }));
      },
      showDocuments: () => {
        turn(true);
        setAt((was) => ({ view: "documents", wide: false, pip: was.pip }));
        setDoc((was) => ({ seq: was.seq }));
      },
      closeDocument: () => {
        const opener = docOpener.current;
        docOpener.current = null;
        turn(false);
        setAt((was) => ({ view: "sessions", wide: false, pip: was.pip }));
        setDoc((was) => ({ seq: was.seq }));
        if (opener?.isConnected) opener.focus();
      },
      widths,
      setWidth,
    }),
    [
      key,
      side,
      small,
      tight,
      squeezed,
      wantsSide,
      open,
      at,
      doc,
      watching,
      browserSlot,
      composerSlot,
      page,
      doing,
      chat,
      onMac,
      who,
      setDoing,
      widths,
      turn,
      leave,
      setSlot,
      setWidth,
    ],
  );
  return <PanelContext.Provider value={panel}>{children}</PanelContext.Provider>;
}
