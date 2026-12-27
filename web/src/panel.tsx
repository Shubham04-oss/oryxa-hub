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
import { narrow } from "./ui.tsx";

/** `browser` is the Mac app's own, and `computer` the agent's in the cloud. */
export type PanelView = "sessions" | "browser" | "computer" | "permission" | "job";

/** The page the agent of the open conversation was last in on its computer (browser-pane.tsx). */
export type AgentPage = {
  url: string;
  state: "loading" | "live" | "failed" | "closed";
  /** The person has taken it over. */
  mine: boolean;
};

/** A page is wider than the rest, so each kind of view keeps a width of its own. */
export type PanelWidths = { browser: number; other: number };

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
  /** Another conversation opened: the last one's small window and expanded page stay behind. */
  leave(): void;
  /** Where the live picture and the message box are drawn, when the panel holds them. */
  browserSlot: HTMLElement | null;
  composerSlot: HTMLElement | null;
  setSlot(name: "browser" | "composer", el: HTMLElement | null): void;
  page?: AgentPage;
  setPage(page: AgentPage | undefined): void;
  /** The browser view has a page in it, which takes the agent's own room and more width. */
  watching: boolean;
  /** Unset when the open conversation's agent is neither at work nor waiting for the person. */
  doing?: "working" | "waiting";
  /** The page it was last in is in the Mac app's own Browser. */
  onMac: boolean;
  setDoing(doing: Panel["doing"], onMac?: boolean): void;
  widths: PanelWidths;
  setWidth(kind: keyof PanelWidths, width: number): void;
};

const PanelContext = createContext<Panel | undefined>(undefined);

export function usePanel(): Panel {
  const panel = useContext(PanelContext);
  if (!panel) throw new Error("usePanel outside PanelProvider");
  return panel;
}

/** For the open conversation: what its agent is doing, which the panel says under its name. */
export function useAgentDoing(doing: Panel["doing"], onMac: boolean): void {
  const { setDoing } = usePanel();
  useEffect(() => {
    setDoing(doing, onMac);
    return () => setDoing(undefined);
  }, [doing, onMac, setDoing]);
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
  const [browserSlot, setBrowserSlot] = useState<HTMLElement | null>(null);
  const [composerSlot, setComposerSlot] = useState<HTMLElement | null>(null);
  const [page, setPage] = useState<AgentPage>();
  const [{ doing, onMac }, setNow] = useState<Pick<Panel, "doing" | "onMac">>({ onMac: false });
  const setDoing = useCallback<Panel["setDoing"]>(
    (doing, onMac = false) => setNow({ doing, onMac }),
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
    () => setAt((was) => (was.wide || was.pip ? { ...was, wide: false, pip: false } : was)),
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

  // There is a page in it, or the Mac's own Browser, whose bar is there without one too.
  const watching =
    at.view === "browser" ||
    (at.view === "computer" && !at.pip && page !== undefined && page.state !== "closed");
  // A page beside the chat needs the room, so the sidebar steps aside until the person asks for it.
  const tight = small || (open && watching);
  const side = tight ? squeezed : wantsSide;
  const [wasTight, setWasTight] = useState(tight);
  if (wasTight !== tight) {
    setWasTight(tight);
    setSqueezed(false);
  }

  // A page that closed gives the room back, and the next one the agent opens does not take it.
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
        turn(true);
        setAt((was) => ({ view, wide: false, pip: was.pip && view !== "computer" }));
      },
      pick: (view) => setAt((was) => ({ view, wide: false, pip: was.pip })),
      toggle: () => {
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
      onMac,
      setDoing,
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
      watching,
      browserSlot,
      composerSlot,
      page,
      doing,
      onMac,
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
