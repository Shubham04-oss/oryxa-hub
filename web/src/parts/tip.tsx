// The word for a button that has only an icon: black, small, and there as soon as it is pointed at.
import { Tooltip } from "@base-ui/react/tooltip";
import {
  cloneElement,
  createContext,
  type ReactElement,
  useContext,
  useEffect,
  useState,
} from "react";
import { flushSync } from "react-dom";

export type Side = "top" | "bottom" | "left" | "right";

/** Every word in it is the system's own (`native`): that page fills the window. */
export const NativeTips = createContext(false);

/** `children` is the button itself; its own name (`aria-label`) is what a screen reader says. */
export function Tip(props: {
  says: string;
  side?: Side;
  /** The system's own word: the Mac app draws the page of its Browser over ours, where no other is seen. */
  native?: boolean;
  children: ReactElement<{ title?: string }>;
}) {
  const { side = "top" } = props;
  const native = useContext(NativeTips) || props.native;
  const [open, setOpen] = useState(false);
  // Gone before anything else hears the key: Base UI would have Escape close only this, and not the
  // window that the button is in.
  useEffect(() => {
    if (!open) return;
    const away = (event: KeyboardEvent) => {
      if (event.key === "Escape") flushSync(() => setOpen(false));
    };
    addEventListener("keydown", away, true);
    return () => removeEventListener("keydown", away, true);
  }, [open]);
  return (
    <Tooltip.Root open={open && !native} onOpenChange={setOpen} disableHoverablePopup>
      <Tooltip.Trigger
        // The same button all along: one drawn anew as it is pressed would lose the keyboard.
        render={cloneElement(props.children, { title: native ? props.says : undefined })}
        delay={0}
        closeDelay={0}
      />
      <Tooltip.Portal>
        <Tooltip.Positioner
          className="tip-place"
          side={side}
          sideOffset={side === "top" || side === "bottom" ? 12 : 10}
        >
          <Tooltip.Popup className="tip" aria-hidden="true">
            {props.says}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
