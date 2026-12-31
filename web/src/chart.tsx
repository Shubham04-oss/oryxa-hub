// A `chart` block of a reply or a document, drawn as our own SVG. The model wrote it, so it is read as
// numbers and plain text, and nothing else in it is kept.
import { type KeyboardEvent, memo, type ReactNode, useRef, useState } from "react";
import { useWidth } from "./width.ts";

const MOST_ROWS = 200;
const MOST_SERIES = 20;

/** `null` is missing, and `undefined` something that is no number. */
type Value = number | null | undefined;
type Chart = {
  /** How it is drawn; none where it can only be a table. */
  type?: "bar" | "stacked" | "line";
  title: string;
  unit: string;
  x: string[];
  series: { name: string; values: Value[] }[];
  /** What the table leaves out. */
  left: string;
};

const isNumber = (value: unknown): value is number => typeof value === "number";
const list = (given: unknown): unknown[] => (Array.isArray(given) ? given : []);

/** A text on one line, and not without end: a name is said again with each of its values. */
export function words(given: unknown, most = 120): string {
  if (typeof given !== "string" && !isNumber(given)) return "";
  const letters = [
    ...String(given)
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim(),
  ];
  return letters.length > most ? `${letters.slice(0, most - 1).join("")}…` : letters.join("");
}

/** A number, or a plain one in quotes, as the hub takes them (agent/lib/document.ts). */
function number(given: unknown): Value {
  if (given === null) return null;
  const value = typeof given === "string" && /^-?\d+(\.\d+)?$/.test(given) ? Number(given) : given;
  // Beyond these, a sum of a few or a step between two is no number any more.
  const fits =
    isNumber(value) && (value === 0 || (Math.abs(value) > 1e-300 && Math.abs(value) < 1e300));
  return fits ? value : undefined;
}

/** What a block says, or nothing where it has no numbers. */
function read(raw: string): Chart | undefined {
  let given: unknown;
  try {
    given = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const { type, title, unit, x, series } = Object(given);
  const labels = list(x);
  const all = list(series);
  const kept = all.slice(0, MOST_SERIES).map((one) => ({
    name: words(Object(one).name),
    values: list(Object(one).values),
  }));
  const rows = Math.max(labels.length, ...kept.map(({ values }) => values.length));
  const chart = {
    title: words(title),
    unit: words(unit, 12),
    x: Array.from({ length: Math.min(rows, MOST_ROWS) }, (_, i) =>
      i < labels.length ? words(labels[i]) : `${i + 1}`,
    ),
    series: kept.map(({ name, values }) => ({
      name,
      values: values.slice(0, MOST_ROWS).map(number),
    })),
    left: [
      rows > MOST_ROWS && `${rows - MOST_ROWS} of ${rows} rows`,
      all.length > MOST_SERIES && `${all.length - MOST_SERIES} of ${all.length} series`,
    ]
      .filter(Boolean)
      .join(" and "),
  };
  if (!chart.series.some(({ values }) => values.some(isNumber))) return undefined;
  const fits =
    ["bar", "stacked", "line"].includes(type) &&
    chart.title &&
    labels.length === rows &&
    rows >= 2 &&
    rows <= 60 &&
    all.length <= 4 &&
    chart.x.every(Boolean) &&
    chart.series.every(
      ({ name, values }) => name && values.length === rows && !values.includes(undefined),
    );
  return { ...chart, type: fits ? type : undefined };
}

const [plain, compact, scientific] = (["standard", "compact", "scientific"] as const).map(
  (notation) => new Intl.NumberFormat("en-US", { notation, maximumSignificantDigits: 15 }),
) as [Intl.NumberFormat, Intl.NumberFormat, Intl.NumberFormat];

/** A value as it is shown and said. */
function said(value: Value, unit = "", format = plain): string {
  if (!isNumber(value)) return value === null ? "no value" : "not a number";
  const size = Math.abs(value);
  const odd = size >= 1e15 || (size > 0 && size < 1e-6);
  const digits = (odd ? scientific : format).format(size);
  const sign = value < 0 ? "-" : "";
  if (/^[$€£¥₹]$/.test(unit)) return `${sign}${unit}${digits}`;
  return `${sign}${digits}${/^[%°‰]|^$/.test(unit) ? "" : " "}${unit}`;
}

/** How wide a text is in the app's font, in em, and rather a little more than less. */
const widthOf = (text: string) =>
  [...text].reduce((sum, letter) => {
    if (letter > "\u2e7f") return sum + 1.3;
    if (/[MW@%mw—…]/.test(letter)) return sum + 1.02;
    if (/[A-Z]/.test(letter)) return sum + 0.8;
    return sum + (/[\s.,:;'!|()/ijlftr]/.test(letter) ? 0.42 : 0.66);
  }, 0);
const widest = (texts: string[]) => Math.max(...texts.map(widthOf));

/** Round numbers for the grid lines, from below the lowest value to above the highest. */
function axis(low: number, high: number, bars: boolean): number[] {
  // Bars stand on zero. A line does where it comes near it, or has no height of its own.
  const isFlat = high - low <= 1e-12 * Math.max(high, -low);
  const from = bars || isFlat || low < high / 4 ? Math.min(0, low) : low;
  const to = bars || isFlat || high > low / 4 ? Math.max(0, high) : high;
  if (from === to) return [0, 1];
  const rough = (to - from) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = power * ([1, 2, 2.5, 5].find((n) => n * power >= rough) ?? 10);
  const first = Math.floor(from / step);
  return Array.from({ length: Math.ceil(to / step) - first + 1 }, (_, n) => (first + n) * step);
}

/** How high it is with its labels, with an axis or without, so that a block still coming has its place. */
const HEIGHT = 143;
/** How far a bar goes up at most where it has its number on it. */
const HIGHEST = 91.2;

/**
 * How wide each bar is where every one can have its number on it, which then needs no axis: a few that begin
 * at zero, with room for their numbers and names. Nothing where they can't.
 */
function roomFor({ type, unit, x, series }: Chart, width: number): number | undefined {
  const values = series.flatMap(({ values }) => values);
  if (type !== "bar" || !values.every((value) => isNumber(value) && value >= 0)) return;
  if (!values.some(Boolean)) return;
  const slot = width / x.length;
  if (widest(x) * 12 + 4 > slot) return;
  const label = widest(values.map((value) => said(value, unit))) * 12 + 2;
  const most = (slot * 0.9 - 2 * (series.length - 1)) / series.length;
  return most < Math.max(16, label) ? undefined : Math.min(most, Math.max(38, label));
}

/** Bars with their numbers on them. The table beside it says the same to a screen reader. */
function Bars({ unit, x, series, thick }: Chart & { thick: number }) {
  const most = Math.max(...series.flatMap(({ values }) => values.filter(isNumber)));
  return (
    <div className="chart-bars" aria-hidden="true">
      <div>
        {x.map((_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two labels can be the same.
          <span key={i}>
            {series.map(({ values }, s) => {
              const value = values[i] ?? 0;
              const tall = Math.round((value / most) * HIGHEST);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: two series can have one name.
                <span key={s} data-series={s} className="chart-bar">
                  {said(value, unit)}
                  <i
                    // A very small one is still seen.
                    style={{ width: thick, height: value && Math.max(2, tall) }}
                  />
                </span>
              );
            })}
          </span>
        ))}
      </div>
      <div>
        {x.map((label, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two labels can be the same.
          <span key={i} className="cut">
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

const Keys = ({ type, series, children }: Chart & { children?: (s: number) => ReactNode }) =>
  series.map(({ name }, s) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: two series can have one name.
    <span key={s} data-series={s}>
      {series.length > 1 && (
        <>
          <svg width={type === "line" ? 14 : 10} height="10" aria-hidden="true">
            {type === "line" ? <path d="M0 5h14" /> : <rect width="10" height="10" rx="3" />}
          </svg>
          <span className="cut">{name}</span>
        </>
      )}
      {children?.(s)}
    </span>
  ));

/** The drawing with an axis, and a column for each label to point at or to reach with the arrow keys. */
function Plot({ width, ...chart }: Chart & { width: number }) {
  const { type, unit, x, series } = chart;
  /** The one stop for the keyboard, which has the focus or had it last. */
  const [stop, setStop] = useState(0);
  const [isFocused, setFocused] = useState(false);
  const [over, setOver] = useState<number>();
  const at = over ?? (isFocused ? stop : undefined);

  const bars = type !== "line";
  const stacked = type === "stacked";
  /** What the parts of a stack before this one come to, of those above zero or of those below. */
  const under = (i: number, before: number, sign: number) =>
    sign *
    series
      .slice(0, before)
      .reduce((sum, { values }) => sum + Math.max(0, sign * (values[i] ?? 0)), 0);
  const ends = stacked
    ? x.flatMap((_, i) => [under(i, series.length, 1), under(i, series.length, -1)])
    : series.flatMap(({ values }) => values.filter(isNumber));
  const ticks = axis(Math.min(...ends), Math.max(...ends), bars);
  const [first, last] = [ticks[0], ticks.at(-1)] as [number, number];
  const format = Math.max(-first, last) < 1e6 ? plain : compact;
  // A longer unit stands beside the title.
  const numbers = ticks.map((tick) => said(tick, unit.length > 2 ? "" : unit, format));

  const label = widest(x) * 11 + 8;
  // The first label may be out by the card's own space, and by no more.
  const left = Math.max(Math.ceil(widest(numbers) * 11) + 8, Math.min(98, label) / 2 - 18);
  const slot = Math.max(1, width - left - 4) / x.length;
  const middle = (i: number) => left + (i + 0.5) * slot;
  // Each of a few has its name, in two rows in turn where one is too short.
  const few = x.length <= (bars ? 8 : 5);
  const rows = few && label > slot ? 2 : 1;
  const step = few ? 1 : Math.ceil(Math.min(98, label) / slot);
  const room = (few ? Math.min(rows * slot, slot + 40) : step * slot) - 8;
  const isLabelled = (i: number) =>
    i % step === 0 && (few || middle(i) + Math.min(room, label - 8) / 2 < width + 14);

  const bottom = HEIGHT - rows * 16 - 4;
  const y = (value: number) => 8 + ((last - value) / (last - first)) * (bottom - 8);
  const thick = Math.min(24, (slot * 0.8) / (stacked ? 1 : series.length));
  const bar = (value: Value, i: number, s: number) => {
    const from = middle(i) + (stacked ? -0.5 : s - series.length / 2) * thick;
    if (!isNumber(value)) {
      const top = stacked ? under(i, series.length, 1) : 0;
      return (
        <circle key={i} className="chart-missing" cx={from + thick / 2} cy={y(top) - 6} r="2" />
      );
    }
    const base = y(stacked ? under(i, s, value < 0 ? -1 : 1) : 0);
    // A very small one is still seen.
    const tall = value && Math.max(2, Math.abs(y(value) - y(0)));
    return (
      <rect
        key={i}
        x={from}
        y={value < 0 ? base : base - tall}
        width={thick - Math.min(2, thick / 4)}
        height={tall}
        rx="1.5"
      />
    );
  };
  const line = (values: Value[]) => (
    <>
      <path
        d={values
          .map((value, i) =>
            isNumber(value) ? `${isNumber(values[i - 1]) ? "L" : "M"}${middle(i)} ${y(value)}` : "",
          )
          .join("")}
      />
      {values.map(
        (value, i) =>
          isNumber(value) &&
          !isNumber(values[i - 1]) &&
          // biome-ignore lint/suspicious/noArrayIndexKey: a value is its place.
          !isNumber(values[i + 1]) && <circle key={i} cx={middle(i)} cy={y(value)} r="2.5" />,
      )}
    </>
  );

  const walk = (event: KeyboardEvent<HTMLElement>) => {
    const all = event.currentTarget.children;
    // From where the focus is by now, which can be ahead of what was drawn.
    const from = [...all].indexOf(event.target as Element);
    const keys: Record<string, number> = {
      ArrowRight: from + 1,
      ArrowDown: from + 1,
      ArrowLeft: from - 1,
      ArrowUp: from - 1,
      Home: 0,
      End: x.length - 1,
    };
    const to = keys[event.key];
    if (to === undefined) return;
    event.preventDefault();
    (all[to] as HTMLElement | undefined)?.focus();
  };
  const values = series.flatMap(({ values }) => values.map((value) => said(value, unit)));
  return (
    <>
      {/* The values and their label have their room from the start, so that nothing moves. */}
      <div className="chart-key" aria-hidden="true">
        <Keys {...chart}>
          {(s) => (
            <b style={{ width: `${widest(values)}em` }}>
              {at !== undefined && said(series[s].values[at], unit)}
            </b>
          )}
        </Keys>
        <b className="cut" style={{ width: `${widest(x)}em` }}>
          {at !== undefined && x[at]}
        </b>
      </div>
      <div className="chart-plot">
        <div aria-hidden="true">
          <svg width="100%" height="100%" aria-hidden="true">
            {ticks.map((tick, n) => (
              <g key={tick} className={tick ? "chart-grid" : "chart-grid zero"}>
                <line x1={left} x2={width - 4} y1={y(tick)} y2={y(tick)} />
                <text x={left - 6} y={y(tick) + 4}>
                  {numbers[n]}
                </text>
              </g>
            ))}
            {series.map(({ values: own }, s) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two series can have one name.
              <g key={s} data-series={s}>
                {bars ? own.map((value, i) => bar(value, i, s)) : line(own)}
              </g>
            ))}
          </svg>
          {x.map(
            (text, i) =>
              isLabelled(i) && (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: two labels can be the same.
                  key={i}
                  className="chart-label cut"
                  style={{ left: middle(i), top: bottom + 4 + (i % rows) * 16, maxWidth: room }}
                >
                  {text}
                </span>
              ),
          )}
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for fields, and this holds none. */}
        <div
          className="chart-hits"
          role="group"
          aria-label="Values"
          onKeyDown={walk}
          onMouseLeave={() => setOver(undefined)}
          onBlur={() => setFocused(false)}
        >
          {x.map((text, i) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: two labels can be the same.
              key={i}
              type="button"
              tabIndex={i === stop ? 0 : -1}
              aria-label={`${text}: ${series.map((one) => `${one.name} ${said(one.values[i], unit)}`).join(", ")}`}
              style={{ left: left + i * slot, width: slot }}
              onMouseEnter={() => setOver(i)}
              onFocus={() => {
                setStop(i);
                setFocused(true);
                setOver(undefined);
              }}
            />
          ))}
        </div>
      </div>
    </>
  );
}

function Figure(chart: Chart) {
  const { type, title, unit, x, series, left } = chart;
  const [numbers, setNumbers] = useState(!type);
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, 592);
  const thick = roomFor(chart, width);
  return (
    <figure className="chart">
      <figcaption>
        <span className="chart-title">
          {title}
          {unit.length > 2 && <span className="chart-unit"> ({unit})</span>}
        </span>
        {type && (
          <button type="button" className="chart-toggle" onClick={() => setNumbers(!numbers)}>
            {numbers ? `Show the ${type === "line" ? "chart" : "bars"}` : "Show the numbers"}
          </button>
        )}
        {/* With one series the title says it all. */}
        {(numbers || thick) && series.length > 1 && (
          <span className="chart-key" aria-hidden="true">
            <Keys {...chart} />
          </span>
        )}
      </figcaption>
      <div ref={box}>
        {!numbers &&
          (thick ? <Bars {...chart} thick={thick} /> : <Plot {...chart} width={width} />)}
      </div>
      <div className={numbers ? "chart-table" : "sr-only"}>
        <table aria-label={title}>
          <thead>
            <tr>
              <td />
              {series.map(({ name }, s) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two series can have one name.
                <th key={s} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {x.map((label, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two labels can be the same.
              <tr key={i}>
                <th scope="row">{label}</th>
                {series.map(({ values }, s) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a value is its place.
                  <td key={s}>{said(i < values.length ? values[i] : null, unit)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {left && <p>{left} are left out here.</p>}
      </div>
    </figure>
  );
}

/** A block of a text, which is `coming` while it is still being written. Read again only when it changes. */
export const ChartBlock = memo(function ChartBlock({
  raw,
  coming,
}: {
  raw: string;
  coming: boolean;
}) {
  if (coming)
    return (
      <div className="chart" role="status">
        <p className="loading" data-text="Drawing a chart">
          Drawing a chart
        </p>
      </div>
    );
  const chart = read(raw);
  // Another text is another chart: nothing that was picked in the one before holds.
  if (chart) return <Figure key={raw} {...chart} />;
  return (
    <pre>
      <code>{raw}</code>
    </pre>
  );
});
