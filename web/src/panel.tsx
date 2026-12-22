// What the right-hand panel shows. The frame draws it; the chat asks it to show the browser.
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { narrow } from "./ui.tsx";

export type PanelView = "sessions" | "browser" | "permission" | "job";

export type Panel = {
  open: boolean;
  view: PanelView;
  /** The browser fills the page, and the message box moves under it. */
  wide: boolean;
  /** The browser is in its small window, over the chat. */
  pip: boolean;
  show(view: PanelView): void;
  toggle(): void;
  setWide(on: boolean): void;
  setPip(on: boolean): void;
  /** Where the live picture and the message box are drawn, when the panel holds them. */
  browserSlot: HTMLElement | null;
  composerSlot: HTMLElement | null;
  setSlot(name: "browser" | "composer", el: HTMLElement | null): void;
};

const PanelContext = createContext<Panel | undefined>(undefined);

export function usePanel(): Panel {
  const panel = useContext(PanelContext);
  if (!panel) throw new Error("usePanel outside PanelProvider");
  return panel;
}

export function PanelProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(() => !narrow());
  // The browser is in one place at a time: beside the chat, filling the page, or in its window.
  const [at, setAt] = useState<{ view: PanelView; wide: boolean; pip: boolean }>({
    view: "sessions",
    wide: false,
    pip: false,
  });
  const [browserSlot, setBrowserSlot] = useState<HTMLElement | null>(null);
  const [composerSlot, setComposerSlot] = useState<HTMLElement | null>(null);
  const panel = useMemo<Panel>(
    () => ({
      open,
      ...at,
      show: (view) => {
        setOpen(true);
        setAt((was) => ({ view, wide: false, pip: was.pip && view !== "browser" }));
      },
      toggle: () => setOpen((isOpen) => !isOpen),
      setWide: (on) => {
        if (on) setOpen(true);
        setAt({ view: "browser", wide: on, pip: false });
      },
      setPip: (on) => setAt({ view: on ? "sessions" : "browser", wide: false, pip: on }),
      browserSlot,
      composerSlot,
      setSlot: (name, el) => (name === "browser" ? setBrowserSlot(el) : setComposerSlot(el)),
    }),
    [open, at, browserSlot, composerSlot],
  );
  return <PanelContext.Provider value={panel}>{children}</PanelContext.Provider>;
}
