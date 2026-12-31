// Small controls that Base UI gives their keyboard and their words: one of a few, two views of a page, a
// field that finds, how far something is, and the ring that turns while something is at work.
import { Progress as BaseProgress } from "@base-ui/react/progress";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Tabs } from "@base-ui/react/tabs";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Icon } from "../ui.tsx";
import { Drawing, type DrawingName } from "./drawing.tsx";

/** One of a few, all in sight. */
export function Segments<Id extends string>(props: {
  /** What is picked here: "Appearance". */
  label: string;
  options: readonly { id: Id; name: string; icon?: ReactElement; off?: boolean }[];
  value: Id;
  onPick(id: Id): void;
  /** `pill` is black in a well; `lift` is a card lifted out of it, as wide as there is room. */
  kind?: "pill" | "lift";
  /** How high it is: 32 in a row of settings, 38 and 46 where it stands for itself, 48 in the message box. */
  size?: 32 | 38 | 46 | 48;
}) {
  return (
    <RadioGroup
      className="segments"
      aria-label={props.label}
      data-kind={props.kind ?? "pill"}
      data-size={props.size}
      value={props.value}
      onValueChange={(id) => props.onPick(id as Id)}
    >
      {props.options.map(({ id, name, icon, off }) => (
        <Radio.Root
          key={id}
          value={id}
          disabled={off}
          nativeButton
          render={<button type="button" />}
          className="segment"
        >
          {icon}
          <span className="cut">{name}</span>
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

/** A quick setting that says what is picked, with a line about it, and opens more of it. */
export function Tile(
  props: ComponentProps<"button"> & { icon: ReactElement; name: string; line: string },
) {
  const { icon, name, line, ...button } = props;
  return (
    <button type="button" {...button} className="tile">
      <span className="tile-icon">{icon}</span>
      <span className="tile-says">
        <span className="cut">{name}</span>
        <span className="cut">{line}</span>
      </span>
      <Icon name="up-down" size={13} pen={2} />
    </button>
  );
}

/** Two or three views of one page; the picked one's drawing has its colour. */
export function TabSet<Id extends string>(props: {
  label: string;
  tabs: readonly { id: Id; name: string; drawing?: DrawingName }[];
  value: Id;
  onPick(id: Id): void;
  /** At the end of the row, such as the button that adds one. */
  beside?: ReactNode;
  /** What the picked one shows. */
  children: ReactNode;
}) {
  const { tabs, value } = props;
  return (
    <Tabs.Root value={value} onValueChange={(id) => props.onPick(id as Id)}>
      <div className="tabs-row">
        <Tabs.List className="tabs-list" aria-label={props.label} activateOnFocus>
          <Tabs.Indicator className="tabs-thumb" />
          {tabs.map(({ id, name, drawing }) => (
            <Tabs.Tab key={id} value={id} className="tabs-tab">
              {drawing && <Drawing name={drawing} size={20} plain={id !== value} />}
              {name}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {props.beside}
      </div>
      {tabs.map(({ id }) => (
        <Tabs.Panel key={id} value={id}>
          {props.children}
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}

/** A field that finds: in a list, a setting, a person. */
export function SearchField({
  label,
  frost,
  className,
  ...input
}: ComponentProps<"input"> & {
  label: string;
  /** It stands on the window's frost and not on the page. */
  frost?: boolean;
}) {
  return (
    <label className={["seek", frost && "frost", className].filter(Boolean).join(" ")}>
      <Icon name="search" />
      <input type="search" aria-label={label} placeholder={label} autoComplete="off" {...input} />
    </label>
  );
}

/** From 0 to 100. */
export function Progress(props: { label: string; value: number; thin?: boolean }) {
  return (
    <BaseProgress.Root aria-label={props.label} value={props.value}>
      <BaseProgress.Track className={props.thin ? "progress thin" : "progress"}>
        <BaseProgress.Indicator className="progress-done" />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

/** A quarter of a ring that turns: something is at work, and the words beside it say what. */
export function Ring(props: { size?: number }) {
  const { size = 13 } = props;
  const pen = size < 13 ? 2.2 : 2.4;
  const middle = size / 2;
  return (
    <svg
      className="ring"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      strokeWidth={pen}
      strokeDasharray={`10 ${size * 3}`}
      aria-hidden="true"
    >
      <circle cx={middle} cy={middle} r={middle - pen / 2} />
    </svg>
  );
}

/** The same around a round button of 36, which stops what it goes around. */
export function RingAround() {
  return (
    <svg
      className="ring ring-around"
      width="42"
      height="42"
      viewBox="0 0 42 42"
      strokeWidth="2.5"
      aria-hidden="true"
    >
      <circle className="ring-track" cx="21" cy="21" r="19.5" />
      <circle cx="21" cy="21" r="19.5" strokeDasharray="34 200" />
    </svg>
  );
}
