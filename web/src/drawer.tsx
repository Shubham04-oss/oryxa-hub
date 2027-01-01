// All that the smallest window has no room for, in a drawer from the right: the tools of the open chat,
// then what the sidebar has. It closes as something in it is followed.
import { Drawer as Base } from "@base-ui/react/drawer";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useAgent } from "./agents.tsx";
import { type PanelView, usePanel } from "./panel.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { Stamp } from "./parts/stamp.tsx";
import { type RailTool, useSharedNews } from "./rail.tsx";
import { isLed } from "./side.tsx";
import { useSchedules } from "./times.tsx";
import { type AgentState, IconButton } from "./ui.tsx";

export function Drawer(props: {
  open: boolean;
  onOpen(open: boolean): void;
  tools: readonly RailTool[];
  /** What the open chat's agent is doing. */
  state: AgentState;
  onTool(view: PanelView): void;
  /** What the sidebar has. */
  children: ReactNode;
}) {
  const { onOpen, tools } = props;
  const agent = useAgent();
  const { open: isTool, view } = usePanel();
  // Said on its button too: nothing else of it is in sight while it is closed.
  const news = useSharedNews();
  useSchedules(props.open);
  // Drawn into the window, whose frost and look it has.
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  // Escape in it is no other part's.
  useEffect(() => () => onOpen(false), [onOpen]);
  return (
    <Base.Root swipeDirection="right" open={props.open} onOpenChange={(open) => onOpen(open)}>
      <Base.Trigger
        render={
          <IconButton
            label="Everything else"
            title="Pages, agents and tools"
            icon="panel"
            iconSize={16}
            tip="left"
            className="drawer-button"
            aria-description={news}
            data-news={!!news || undefined}
          />
        }
      />
      <div ref={setPlace} />
      <Base.Portal container={place}>
        <Base.Backdrop className="drawer-dim" data-over />
        <Base.Viewport className="drawer-place">
          {/* The keyboard starts on it, and not on the button that closes it. */}
          <Base.Popup
            className="drawer"
            ref={popup}
            initialFocus={popup}
            onClick={(event) => isLed(event) && onOpen(false)}
          >
            <Base.Title className="sr-only">Everything else</Base.Title>
            <div className="drawer-strip">
              <Base.Close
                // Without its tip, which would come over the tools: the pointer that opened it is here.
                render={<IconButton label="Close" icon="close" iconSize={13} pen={2} tip={false} />}
              />
            </div>
            <fieldset className="drawer-tools" aria-label="In this chat">
              {tools.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  className="drawer-knob"
                  aria-pressed={isTool && view === tool.id}
                  aria-description={tool.says === tool.name ? undefined : tool.says}
                  onClick={() => {
                    onOpen(false);
                    props.onTool(tool.id);
                  }}
                >
                  <span className="drawer-tool">
                    {tool.drawing ? (
                      <Drawing name={tool.drawing} size={24} pen={1.9} />
                    ) : (
                      <Stamp agent={agent} size="xs" state={props.state} />
                    )}
                    {tool.live && <span className="rail-dot" />}
                  </span>
                  {SHORT[tool.id] ?? tool.name}
                </button>
              ))}
            </fieldset>
            {props.children}
          </Base.Popup>
        </Base.Viewport>
      </Base.Portal>
    </Base.Root>
  );
}

/** Under a picture there is room for one word. */
const SHORT: Partial<Record<PanelView, string>> = { computer: "Computer", times: "Reminders" };
