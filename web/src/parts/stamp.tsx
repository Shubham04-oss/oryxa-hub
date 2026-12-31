// An agent is a postage stamp: its picture on its own colour, in paper with teeth. The chief of staff's is
// black with a silver edge, whoever has the job. A job that is done has the postmark on it.
import type { ReactNode } from "react";
import type { AgentView } from "../agents.tsx";
import { datesIn } from "../data/settings.ts";
import { type AgentState, Mascot } from "../ui.tsx";
import { COMET } from "./comet.ts";

/** Width and height, the bites on each side and how deep, the edge of paper, the picture's corner. */
const sizes = {
  xs: { w: 30, h: 35, across: 5, down: 6, bite: 1.5, edge: 3.4, corner: 3, face: 23 },
  s: { w: 46, h: 54, across: 6, down: 7, bite: 2.1, edge: 5, corner: 4.5, face: 35 },
  m: { w: 62, h: 73, across: 7, down: 8, bite: 2.6, edge: 6.5, corner: 5.5, face: 48 },
  l: { w: 98, h: 115, across: 8, down: 9, bite: 3.8, edge: 10, corner: 8, face: 76 },
};
export type StampSize = keyof typeof sizes;

const short = (value: number) => String(Number(value.toFixed(2)));

/** The outline with its teeth: `across` and `down` bites of radius `r` on each side. */
export function teeth(w: number, h: number, across: number, down: number, r: number): string {
  const bite = `A${r} ${r} 0 0 0 `;
  const at = (length: number, count: number) =>
    Array.from({ length: count }, (_, i) => ((i + 0.5) * length) / count);
  const x = at(w, across);
  const y = at(h, down);
  return [
    "M0 0",
    ...x.map((c) => `H${short(c - r)}${bite}${short(c + r)} 0`),
    `H${w}`,
    ...y.map((c) => `V${short(c - r)}${bite}${w} ${short(c + r)}`),
    `V${h}`,
    ...x.reverse().map((c) => `H${short(c + r)}${bite}${short(c - r)} ${h}`),
    "H0",
    ...y.reverse().map((c) => `V${short(c + r)}${bite}0 ${short(c - r)}`),
    "Z",
  ].join("");
}

// Drawn once for each size, as a page can hold dozens of stamps.
const outline = Object.fromEntries(
  Object.entries(sizes).map(([size, s]) => [size, teeth(s.w, s.h, s.across, s.down, s.bite)]),
) as Record<StampSize, string>;

/** Which tint is whose, by its picture; `none` is the grey of an empty place. */
export type Tint = 0 | 1 | 2 | 3 | 4 | 5 | "none" | "off" | "boss";

/** Stamped paper with anything on it: an agent, a date, a letter. `children` lie over the tint. */
export function Paper(props: {
  size: StampSize;
  /** A colour of tokens.css, where it is not an agent's: "var(--well)". */
  fill?: string;
  tint?: Tint;
  /** The postmark: it is done. */
  marked?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const { w, h, edge, corner } = sizes[props.size];
  return (
    <span
      className={["stamp", props.className].filter(Boolean).join(" ")}
      data-size={props.size}
      data-tint={props.tint}
    >
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <path className="stamp-paper" d={outline[props.size]} />
        <rect
          className="stamp-tint"
          x={edge}
          y={edge}
          width={w - 2 * edge}
          height={h - 2 * edge}
          rx={corner}
          style={props.fill ? { fill: props.fill } : undefined}
        />
      </svg>
      {props.children}
      {props.marked && <Postmark />}
    </span>
  );
}

/** Where a stamp will be: a dashed place, with a plus or a person in it. */
export function StampPlace(props: { size?: "xs" | "s" | "m"; children?: ReactNode }) {
  return (
    <span className="stamp-place" data-size={props.size ?? "m"} aria-hidden="true">
      {props.children}
    </span>
  );
}

/** The round postmark with its waves, over a stamp or by itself. */
export function Postmark({ className = "postmark" }: { className?: string }) {
  return (
    <svg className={className} width="66" height="34" viewBox="0 0 66 34" aria-hidden="true">
      <g strokeWidth="1.3">
        <circle cx="17" cy="17" r="15.5" />
        <circle cx="17" cy="17" r="11.5" />
        <path d="M34 8q4-3.5 8 0t8 0 8 0M34.5 14q4-3.5 8 0t8 0 8 0M34.5 20q4-3.5 8 0t8 0 8 0M34 26q4-3.5 8 0t8 0 8 0" />
      </g>
      <path d="M12.5 17.3l3.2 3.2 6-6.5" strokeWidth="2.2" />
    </svg>
  );
}

/** The large one of a letter that went out, with the time and the day in its middle. */
export function DatedPostmark({ at, zone }: { at: string; zone?: string }) {
  const [time, day] = [Date.parse(at), datesIn(zone)];
  return (
    <svg
      className="postmark dated press-in"
      width="104"
      height="62"
      viewBox="0 0 104 62"
      role="img"
      aria-label={`Sent at ${day.time(time)}`}
    >
      <g strokeWidth="1.6">
        <circle cx="72" cy="31" r="25" />
        <circle cx="72" cy="31" r="19.5" />
        <path d="M2 18q7-5 14 0t14 0 14 0M2 27q7-5 14 0t14 0 12 0M2 36q7-5 14 0t14 0 12 0M2 45q7-5 14 0t14 0 14 0" />
      </g>
      <text x="72" y="30">
        {day.time(time)}
      </text>
      <text x="72" y="40" className="postmark-day">
        {day.day(time).split(" ", 2).join(" ").toUpperCase()}
      </text>
    </svg>
  );
}

/** Which agent it is. An `AgentView` is one. */
export type StampOf = Pick<AgentView, "character" | "main">;

const away = (state: AgentState) => state === "Off" || state === "Cannot be reached";

const tintOf = (agent: StampOf, state: AgentState): Tint =>
  away(state) ? "off" : agent.main ? "boss" : (agent.character as Tint);

/** The word for its state is for whoever draws it to say beside it. */
export function Stamp(props: {
  agent: StampOf;
  size: StampSize;
  state?: AgentState;
  /** It is done: the postmark lies on it. */
  marked?: boolean;
  /** The thin silver line in the chief of staff's, where a large one stands for itself. */
  framed?: boolean;
  className?: string;
  /** What else lies on it, such as a dated postmark. */
  children?: ReactNode;
}) {
  const { agent, size, state = "Idle" } = props;
  const tint = tintOf(agent, state);
  return (
    <Paper size={size} tint={tint} marked={props.marked} className={props.className}>
      <Mascot
        className="stamp-face"
        character={agent.character}
        state={state}
        size={sizes[size].face}
        whole
      />
      {props.framed && tint === "boss" && (
        <svg className="stamp-face" width="98" height="115" viewBox="0 0 98 115" aria-hidden="true">
          <rect
            className="stamp-frame"
            x="13.5"
            y="13.5"
            width="71"
            height="88"
            rx="5.5"
            strokeWidth="0.7"
          />
        </svg>
      )}
      {props.children}
    </Paper>
  );
}

/** Its other side: whose post it is, which of the person's agents, and the seven days it worked or not. */
export function StampBack(props: {
  agent: StampOf;
  /** From 1, as they were made. */
  number: number;
  /** The last seven days, today last. Left out where nobody counts them. */
  days?: readonly boolean[];
  state?: AgentState;
}) {
  const { w, h } = sizes.l;
  return (
    <span
      className="stamp-back paper"
      data-size="l"
      data-tint={tintOf(props.agent, props.state ?? "Idle")}
    >
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <path className="stamp-back-paper" d={outline.l} strokeWidth="0.6" />
        <rect
          className="stamp-back-frame"
          x="7.5"
          y="7.5"
          width="83"
          height="100"
          rx="5"
          strokeWidth="0.7"
        />
        <path
          className="stamp-back-comet"
          d={COMET}
          transform="translate(19 23) scale(.6)"
          fillRule="evenodd"
        />
        {props.days?.map((worked, day) => (
          <circle
            // biome-ignore lint/suspicious/noArrayIndexKey: a day has no other name than its place.
            key={day}
            className="stamp-ring"
            data-worked={worked}
            cx={17.5 + day * 10.5}
            cy="97"
            r="3.4"
          />
        ))}
      </svg>
      <span className="stamp-number">No. {props.number}</span>
    </span>
  );
}

/**
 * The stamp with both its sides, turned over by a press. `children` of the parent say in words what the
 * back shows. Turned, it is as large as a letter can be read.
 */
export function TurnStamp(props: {
  agent: StampOf;
  state?: AgentState;
  number: number;
  days?: readonly boolean[];
  turned: boolean;
  /** "Turn the stamp of Atlas over" */
  label: string;
  onTurn(turned: boolean): void;
}) {
  const { agent, state, number, days, turned } = props;
  return (
    <button
      type="button"
      className="turn-stamp"
      aria-pressed={turned}
      aria-label={props.label}
      onClick={() => props.onTurn(!turned)}
    >
      <span className="turn-stamp-size">
        <span className="turn-stamp-sides">
          <Stamp agent={agent} state={state} size="l" framed />
          <StampBack agent={agent} state={state} number={number} days={days} />
        </span>
      </span>
    </button>
  );
}

const inks = [
  [
    "stamp-ink",
    [
      [0, "#3c3d46"],
      [0.16, "#1b1b20"],
      [0.36, "#08080a"],
      [0.42, "#2b3044"],
      [0.47, "#6f7ea3"],
      [0.52, "#8d7ba6"],
      [0.57, "#3b3040"],
      [0.63, "#0b0b0e"],
      [0.86, "#131318"],
      [1, "#33343d"],
    ],
  ],
  [
    "stamp-foil",
    [
      [0, "#ffffff"],
      [0.2, "#c3c6d2"],
      [0.38, "#fbfbfd"],
      [0.55, "#aeb2c2"],
      [0.72, "#f3f3f8"],
      [1, "#b9bdca"],
    ],
  ],
] as const;

/**
 * The black and the silver of the chief of staff's, the same in both looks. Once on the page
 * (main.tsx), and never `display: none`, which would empty them.
 */
export function StampInks() {
  return (
    <svg className="stamp-inks" width="0" height="0" aria-hidden="true">
      <defs>
        {inks.map(([id, stops]) => (
          <linearGradient key={id} id={id} x1="0" y1="0" x2="1" y2="1">
            {stops.map(([offset, color]) => (
              <stop key={offset} offset={offset} stopColor={color} />
            ))}
          </linearGradient>
        ))}
      </defs>
    </svg>
  );
}
