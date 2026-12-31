// The strip on the right of a chat: the agent it is with, the tools it has at hand, and the people at the
// foot. The smallest window has the same in its drawer.
import { Toolbar } from "@base-ui/react/toolbar";
import { useEffect, useState } from "react";
import { useAgent } from "./agents.tsx";
import { listSchedules, type Timed } from "./data/schedules.ts";
import { useMacPage, useWhoBrowses } from "./mac-browser.tsx";
import { type PanelView, TOOLS, usePanel, useSlot } from "./panel.tsx";
import { Drawing, type DrawingName } from "./parts/drawing.tsx";
import { Face } from "./parts/people.tsx";
import { Stamp } from "./parts/stamp.tsx";
import { Tip } from "./parts/tip.tsx";
import { RAIL_AT } from "./room.ts";
import { type AgentState, Icon, NotAvailable } from "./ui.tsx";

export type RailTool = {
  id: PanelView;
  name: string;
  /** Unset for the agent, whose stamp it is. */
  drawing?: DrawingName;
  /** Someone is at work in it, or what it says beside its name. */
  live: boolean;
  says: string;
};

const DAY = 86_400_000;
/** "17:00", when something comes within a day, by the person's own clock. */
export function nextAt(schedules: readonly Timed[], now: number): string | undefined {
  const [first] = schedules
    .filter(({ on, next }) => on && next && Date.parse(next) >= now && Date.parse(next) - now < DAY)
    .sort((a, b) => Date.parse(a.next ?? "") - Date.parse(b.next ?? ""));
  return first?.time;
}

/** What comes next by itself; `none` on a hub that has no reminders. Read again as their tool closes. */
function useNext(isOpen: boolean): string | undefined {
  const [next, setNext] = useState<string>();
  useEffect(() => {
    if (isOpen) return;
    let live = true;
    const read = () =>
      void listSchedules().then(
        ({ schedules }) => live && setNext(nextAt(schedules, Date.now())),
        (error) => live && error instanceof NotAvailable && setNext("none"),
      );
    read();
    addEventListener("focus", read);
    return () => {
      live = false;
      removeEventListener("focus", read);
    };
  }, [isOpen]);
  return next;
}

/** The tools of the open chat, with what goes on in each. One that this app or this hub lacks is left out. */
export function useTools(): readonly RailTool[] {
  const agent = useAgent();
  const { open, view, page } = usePanel();
  const next = useNext(open && view === "times");
  const { of, busy } = useWhoBrowses(useMacPage());
  const all: Record<(typeof TOOLS)[number], Omit<RailTool, "id">> = {
    agent: { name: agent.name, live: false, says: agent.name },
    chats: { name: "Chats", drawing: "chat", live: false, says: "Chats" },
    browser: {
      ...{ name: "Browser", drawing: "globe" },
      ...(busy
        ? { live: true, says: `${of?.name ?? agent.name} is reading a page` }
        : { live: false, says: "Browser" }),
    },
    computer: {
      ...{ name: "Cloud computer", drawing: "screen" },
      ...(page?.mine
        ? { live: true, says: "You have the computer" }
        : page?.using
          ? { live: true, says: `${agent.name} is using the computer` }
          : { live: false, says: "Cloud computer" }),
    },
    files: { name: "Files", drawing: "page", live: false, says: "Files" },
    times: {
      ...{ name: "Reminders and routines", drawing: "clock", live: false },
      says: next ? `Reminders and routines, next at ${next}` : "Reminders and routines",
    },
  };
  return TOOLS.filter(
    (id) => (id !== "browser" || window.thisMac?.browser) && (id !== "times" || next !== "none"),
  ).map((id) => ({ id, ...all[id], live: all[id].live && !(open && view === id) }));
}

/** `on` is the button of the tool that is open; its place in the strip is for the sheet's outline. */
export function Rail(props: {
  tools: readonly RailTool[];
  state: AgentState;
  /** Who else is in this chat. */
  people?: readonly { id: string; name: string; tone?: number }[];
  /** Unset for who may not. */
  onInvite?: () => void;
}) {
  const agent = useAgent();
  const { open, view, pick } = usePanel();
  const own = useSlot("rail");
  const { tools } = props;
  // The page of the Mac app's Browser reaches to the strip, and would lie over our own words for a button.
  const isUnder = open && view === "browser";
  const on = open ? tools.findIndex(({ id }) => id === view) : -1;
  const at = (index: number) => RAIL_AT[index] ?? 0;
  return (
    <Toolbar.Root className="rail" orientation="vertical" aria-label="In this chat">
      <span className="rail-plate" style={{ height: at(tools.length - 1) + 40 - at(1) }} />
      {/* The agent's own page reaches to their stamp, so nothing has to say that it is the one. */}
      <span
        className="rail-ball"
        data-on={on > 0 || undefined}
        style={{ top: at(Math.max(1, on)) }}
      />
      {tools.map((tool, index) => (
        <Tip key={tool.id} says={tool.says} side="left" native={isUnder}>
          <Toolbar.Button
            className="rail-knob"
            data-tool={tool.id}
            aria-label={tool.name}
            aria-description={tool.says === tool.name ? undefined : tool.says}
            aria-pressed={index === on}
            style={{ top: at(index) }}
            onClick={() => pick(tool.id)}
          >
            {tool.drawing ? (
              <Drawing name={tool.drawing} size={24} pen={1.9} plain={index === on} />
            ) : (
              <Stamp agent={agent} size="xs" state={props.state} className="rail-stamp" />
            )}
            {tool.live && <span className="rail-dot" />}
          </Toolbar.Button>
        </Tip>
      ))}
      <div className="rail-foot">
        {props.people?.map(({ id, name, tone }) => (
          <Tip key={id} says={name} side="left" native={isUnder}>
            <span role="img" aria-label={name}>
              <Face name={name} tone={tone} />
            </span>
          </Tip>
        ))}
        {/* A chat that can be shared puts its own way to let someone in here (shared-bar.tsx). */}
        <div className="rail-own" ref={own} />
        {props.onInvite && (
          <Tip says="Invite" side="left" native={isUnder}>
            <Toolbar.Button
              className="rail-knob"
              aria-label="Invite a teammate"
              onClick={props.onInvite}
            >
              <Icon name="person-add" size={19} pen={1.9} />
            </Toolbar.Button>
          </Tip>
        )}
      </div>
    </Toolbar.Root>
  );
}
