// The strip on the right of a chat: the agent it is with, the tools it has at hand, and the people at the
// foot. The smallest window has the same in its drawer.
import { Toolbar } from "@base-ui/react/toolbar";
import { useAgent, useAgents } from "./agents.tsx";
import type { Frame } from "./data/frame.ts";
import { soonest, type Timed } from "./data/schedules.ts";
import { useMacPage, useWhoBrowses } from "./mac-browser.tsx";
import { type PanelView, TOOLS, usePanel, useSlot } from "./panel.tsx";
import { Drawing, type DrawingName } from "./parts/drawing.tsx";
import { Face } from "./parts/people.tsx";
import { Stamp } from "./parts/stamp.tsx";
import { Tip } from "./parts/tip.tsx";
import { RAIL_AT } from "./room.ts";
import { useShared } from "./shared.tsx";
import { isHourly, isIdle, useSchedules, useWhose } from "./times.tsx";
import { type AgentState, Icon } from "./ui.tsx";
import { inWords, quoted } from "./words.ts";

export type RailTool = {
  id: PanelView;
  name: string;
  /** Unset for the agent, whose stamp it is. */
  drawing?: DrawingName;
  /** Someone is at work in it, or something is new in it, as `says` has it. */
  live: boolean;
  says: string;
};

const DAY = 86_400_000;
/** "17:00", when something comes within a day, by the person's own clock. */
export const nextAt = (schedules: readonly Timed[], now: number): string | undefined =>
  soonest(schedules).find(({ next }) => {
    const away = Date.parse(next ?? "") - now;
    return away >= 0 && away < DAY;
  })?.time;

/** What comes next by itself; `none` on a hub that has no reminders. Who shows the tools has it read. */
function useNext(): string | undefined {
  const [load] = useSchedules(false);
  const whose = useWhose();
  if (load.state === "not-available") return "none";
  if (load.state !== "ready" || !load.data.clock) return undefined;
  const comes = load.data.schedules.filter((one) => !isHourly(one) && !isIdle(one, whose(one)));
  return nextAt(comes, Date.now());
}

/** That something is new in a chat that people share, in words; unset when nothing is. */
export function useSharedNews(): string | undefined {
  const { chats, fresh } = useShared();
  const [one, ...more] = chats?.filter(({ id }) => fresh.has(id)) ?? [];
  if (!one) return undefined;
  return `Something new in ${more.length ? `${inWords(more.length + 1)} chats` : quoted(one.title)}`;
}

/** The tools of the open chat, with what goes on in each. One that this app or this hub lacks is left out. */
export function useTools(working: Frame["working"] = []): readonly RailTool[] {
  const { open: agent, all, owner, chatId } = useAgents();
  const { open, view, page } = usePanel();
  const next = useNext();
  const { of, busy } = useWhoBrowses(useMacPage());
  const news = useSharedNews();
  // Of the open chat its page knows better, and sooner than the frame.
  const elsewhere = working.find((one) => one.computer && !(page && one.conversationId === chatId));
  const user = page?.using
    ? agent
    : elsewhere && all?.find(({ id }) => id === owner(elsewhere.agent));
  const every: Record<(typeof TOOLS)[number], Omit<RailTool, "id">> = {
    agent: { name: agent.name, live: false, says: agent.name },
    chats: {
      ...{ name: "Chats", drawing: "chat" },
      ...(news ? { live: true, says: news } : { live: false, says: "Chats" }),
    },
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
        : user
          ? { live: true, says: `${user.name} is using the computer` }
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
  ).map((id) => ({ id, ...every[id], live: every[id].live && !(open && view === id) }));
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
  useSchedules();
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
