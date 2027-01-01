// A page that is one sheet: Home, Inbox, Agents and Teammates. Its title and what can be done stand at the
// top, a few words over the message box in the middle, and what it is about comes in on the right.
import { type CSSProperties, type ReactNode, useRef } from "react";
import type { AgentView } from "./agents.tsx";
import { useFade } from "./fade.ts";
import { Beside, MessageBox, placed, usePanel, usePlan } from "./panel.tsx";
import { Stamp } from "./parts/stamp.tsx";
import type { DeskAsk, Plan } from "./room.ts";
import type { AgentState } from "./ui.tsx";

/** From the window's corner, as all of the plan is, to the corner of the page that they stand in. */
const inPage = ({ page }: Plan, x: number) => x - page.x;

/** The line at the top. A `quiet` title only says something, as the date on Home. */
export function DeskHead(props: { title: ReactNode; quiet?: boolean; acts?: ReactNode }) {
  const plan = usePlan();
  return (
    <header className="desk-head" style={plan?.desk && { left: inPage(plan, plan.desk.titleX) }}>
      <h2 data-quiet={props.quiet || undefined} className="trunc">
        {props.title}
      </h2>
      <div className="desk-acts">{props.acts}</div>
    </header>
  );
}

/** What it says, large. It stands on the message box, and scrolls where the window is too low for it. */
export function DeskWords({ children }: { children: ReactNode }) {
  const plan = usePlan();
  const desk = plan?.desk;
  const isBeside = !!usePanel().asks.desk.beside;
  const words = useRef<HTMLDivElement>(null);
  useFade(words);
  return (
    <div
      ref={words}
      className="desk-words"
      // Where there is room for one column, what is asked for has it.
      hidden={isBeside && desk?.one}
      style={
        desk &&
        ({
          ...{ left: inPage(plan, desk.words.x), width: desk.words.w },
          // The sheet ends 8 px over the window's foot.
          bottom: desk.words.bottom - 8,
          ...{ maxHeight: desk.words.room - 12, "--big": `${desk.words.size}px` },
          // How large a stamp is among them: no higher than their line.
          "--stamp-zoom": (desk.words.size / 34).toFixed(2),
        } as CSSProperties)
      }
    >
      {children}
    </div>
  );
}

/** Who says it, over the words: an agent, and a line about that one. It opens their chat. */
export const DeskWho = (props: {
  agent: AgentView;
  line: string;
  state?: AgentState;
  onPick(): void;
}) => (
  <button type="button" className="desk-who" onClick={props.onPick}>
    <Stamp agent={props.agent} size="s" state={props.state} />
    <span className="desk-who-words">
      <span className="cut">{props.agent.name}</span>{" "}
      <span className="desk-who-line cut">{props.line}</span>
    </span>
  </button>
);

/** All of such a page. `head` is a `DeskHead`; Home has the frame's own. */
export function Desk(props: {
  head?: ReactNode;
  /** What it says. */
  children: ReactNode;
  /** What is in the message box, and what stands on that. */
  box?: ReactNode;
  above?: ReactNode;
  /** What stands on the right, and what it is called. */
  beside?: DeskAsk & { label: string; children: ReactNode };
}) {
  const { beside } = props;
  return (
    <>
      {props.head}
      <DeskWords>{props.children}</DeskWords>
      {props.box && <MessageBox above={props.above}>{props.box}</MessageBox>}
      {beside && <Beside {...beside}>{beside.children}</Beside>}
    </>
  );
}

/** The whole place on the right as one part that scrolls, for what is not a stack of cards. */
export function BesideSheet({ children }: { children: ReactNode }) {
  const desk = usePlan()?.desk;
  const sheet = useRef<HTMLDivElement>(null);
  useFade(sheet);
  return (
    <div ref={sheet} className="desk-sheet pop-in" style={desk && placed(desk.beside)}>
      {children}
    </div>
  );
}
