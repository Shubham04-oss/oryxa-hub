// The word for a button that has only an icon: black, small, and there as soon as it is pointed at.
import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";

export type Side = "top" | "bottom" | "left" | "right";

/** `children` is the button itself; its own name (`aria-label`) is what a screen reader says. */
export function Tip(props: { says: string; side?: Side; children: ReactElement }) {
  const { side = "top" } = props;
  return (
    <Tooltip.Root disableHoverablePopup>
      <Tooltip.Trigger render={props.children} delay={0} closeDelay={0} />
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
