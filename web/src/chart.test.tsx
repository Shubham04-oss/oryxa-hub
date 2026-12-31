// @vitest-environment happy-dom
// A chart in a reply, judged by what stands on the page: the marks are read back by the grid lines.
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesText } from "../../agent/lib/about.ts";
import { AgentText } from "./markdown.tsx";
import { draw, key, press } from "./test-kit.tsx";

type Values = (number | null)[];
type Type = "bar" | "stacked" | "line";
const chart = (type: Type, x: unknown[], ...all: unknown[][]) => ({
  type,
  title: "Nights",
  x,
  series: all.map((values, s) => ({ name: `S${s + 1}`, values })),
});
const block = (given: unknown) =>
  `\`\`\`chart\n${typeof given === "string" ? given : JSON.stringify(given)}\n\`\`\``;
const upTo = <T,>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));

/** Inside the card of a reply that is 320 and 640 px wide. */
const [PHONE, WIDE] = [272, 592];
let wide = WIDE;
beforeEach(() => {
  wide = WIDE;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ width: wide, height: 180 }) as DOMRect,
  );
});
afterEach(() => void vi.restoreAllMocks());

const show = (given: unknown) => draw(<AgentText text={block(given)} />);
const all = (at: ParentNode, what: string) => [...at.querySelectorAll<HTMLElement>(what)];
const texts = (at: ParentNode, what: string) => all(at, what).map((el) => el.textContent);
const px = (el: Element, name: string) => Number(el.getAttribute(name));
const points = (at: ParentNode) => all(at, ".chart-hits button");
const valuesIn = (at: ParentNode) => at.querySelector(".chart-key")?.textContent;
const hover = (el?: Element) =>
  act(async () => void el?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
const leave = (at: ParentNode) =>
  act(
    async () =>
      void at
        .querySelector(".chart-hits")
        ?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })),
  );

/** One place for many texts in turn, without the router of `draw`, which takes its time. */
const page = () => {
  const at = document.body.appendChild(document.createElement("div"));
  const root = createRoot(at);
  return {
    at,
    say: (text: string, live = true) =>
      act(async () => root.render(<AgentText text={text} live={live} />)),
  };
};

/** The same of bars that have their numbers on them: how high each is, as a share of the highest. */
function readBars(at: ParentNode, series: { values: unknown[] }[]) {
  const groups = all(at, ".chart-bars > :first-child > span");
  const bars = series.map(({ values }, s) =>
    groups.map((group, column) => {
      const bar = group.querySelector(`[data-series="${s}"]`);
      const printed = Number(bar?.textContent?.replace(/[^\d.]/g, ""));
      expect(printed).toBe(values[column]);
      return {
        column,
        printed,
        tall: Number.parseFloat(bar?.querySelector("i")?.style.height ?? ""),
      };
    }),
  );
  const highest = bars.flat().toSorted((a, b) => b.printed - a.printed)[0];
  const each = highest.printed / highest.tall;
  const marks = bars.map((own) =>
    own.map(({ column, tall }) => ({ column, ends: [0, tall * each] as [number, number] })),
  );
  return { marks, each, columnOf: () => -1 };
}

/** Each series' marks as numbers: from where to where, by the grid lines' own printed values. */
function readBack(at: ParentNode, { type, x, series }: ReturnType<typeof chart>) {
  if (at.querySelector(".chart-bars")) return readBars(at, series);
  const grid = all(at, ".chart-grid").map((line) => ({
    y: px(line.querySelector("line") as Element, "y1"),
    value: Number(line.querySelector("text")?.textContent?.replace(/[^\d.-]/g, "")),
  }));
  const [low, high] = [grid[0], grid.at(-1)] as [(typeof grid)[0], (typeof grid)[0]];
  const each = (high.value - low.value) / (low.y - high.y);
  const valueAt = (y: number) => low.value + (low.y - y) * each;
  const columns = points(at).map(({ style }) => ({
    from: Number.parseFloat(style.left),
    to: Number.parseFloat(style.left) + Number.parseFloat(style.width),
  }));
  expect(columns).toHaveLength(x.length);
  expect(columns.at(-1)?.to).toBeGreaterThan(wide - 12);
  expect(columns.at(-1)?.to).toBeLessThanOrEqual(wide);
  const columnOf = (at: number) => columns.findIndex(({ from, to }) => at >= from && at <= to);
  const marks = series.map((_, s) => {
    const own = `.chart-plot [data-series="${s}"]`;
    if (type === "line") {
      const drawn = at.querySelector(`${own} path`)?.getAttribute("d") ?? "";
      return [...drawn.matchAll(/([ML])([\d.]+) ([\d.]+)/g)].map(([, how, left, y]) => ({
        column: columnOf(Number(left)),
        begins: how === "M",
        to: valueAt(Number(y)),
      }));
    }
    return all(at, `${own} rect`).map((bar) => {
      const ends = [valueAt(px(bar, "y") + px(bar, "height")), valueAt(px(bar, "y"))];
      const column = columnOf(px(bar, "x") + px(bar, "width") / 2);
      return { column, ends: ends as [number, number] };
    });
  });
  return { marks, each, columnOf };
}

describe("the drawing says the numbers", () => {
  const cases: [string, unknown[], ...Values[]][] = [
    ["one series", ["a", "b", "c", "d"], [140, 165, 190, 125]],
    ["below and above zero", ["a", "b", "c", "d"], [-40, 120, -15, 60], [30, -80, 0, 20]],
    ["all below zero", ["a", "b", "c"], [-80, -30, -5]],
    ["missing at both ends and between", upTo(6, String), [null, 3, 5, null, 8, null]],
    ["all zeros", ["a", "b"], [0, 0]],
    [
      "60 of 4 series",
      upTo(60, String),
      ...upTo(4, (s) => upTo(60, (i) => ((i * 7 + s) % 20) - 5)),
    ],
    ["101 to 104", ["a", "b", "c", "d"], [101, 102, 103.5, 104]],
    ["all the same", ["a", "b"], [100, 100]],
  ];
  for (const width of [PHONE, WIDE])
    for (const [name, x, ...values] of cases)
      it(`${name}, ${width} px wide`, async () => {
        wide = width;
        for (const type of ["bar", "stacked", "line"] as const) {
          const given = chart(type, x, ...values);
          const { marks, each } = readBack(await show(given), given);
          for (const [s, own] of values.entries()) {
            const there = own.flatMap((value, column) =>
              value === null ? [] : [{ value, column }],
            );
            expect(marks[s]?.map(({ column }) => column)).toEqual(
              there.map(({ column }) => column),
            );
            for (const [n, { value, column }] of there.entries()) {
              const mark = marks[s]?.[n] as (typeof marks)[0][0];
              if ("to" in mark) {
                expect(Math.abs(mark.to - value) / each).toBeLessThan(0.1);
                // A gap stays a gap: the line begins again after it.
                expect(mark.begins).toBe((own[column - 1] ?? null) === null);
                continue;
              }
              // A part of a stack stands on those of its own sign before it.
              const before =
                type === "stacked" ? values.slice(0, s).map((v) => v[column] ?? 0) : [];
              const from = before.filter((v) => v < 0 === value < 0).reduce((a, b) => a + b, 0);
              const ends = [from, from + value].sort((a, b) => a - b) as [number, number];
              expect(Math.abs(mark.ends[0] - ends[0]) / each).toBeLessThan(2.1);
              expect(Math.abs(mark.ends[1] - ends[1]) / each).toBeLessThan(2.1);
              if (Math.abs(value) / each > 2)
                // One with its number on it stands on whole pixels.
                expect(Math.abs(mark.ends[1] - mark.ends[0] - Math.abs(value)) / each).toBeLessThan(
                  0.7,
                );
            }
          }
        }
      });

  it("shows a very small value as a sliver, zero as nothing and a missing one as a quiet mark", async () => {
    const given = chart("bar", ["huge", "small", "zero", "none"], [4_000_000, -8, 0, null]);
    const at = await show(given);
    expect(all(at, ".chart-plot rect").map((bar) => px(bar, "height") > 0)).toEqual([
      true,
      true,
      false,
    ]);
    expect(px(all(at, ".chart-plot rect")[1] as Element, "height")).toBe(2);
    const missing = all(at, ".chart-missing");
    expect(missing).toHaveLength(1);
    expect(readBack(at, given).columnOf(px(missing[0] as Element, "cx"))).toBe(3);
    await hover(points(at)[3]);
    expect(valuesIn(at)).toContain("no value");
  });

  it("marks a value alone between two gaps, which a line cannot show", async () => {
    const at = await show(chart("line", upTo(5, String), [1, 2, null, 3, null]));
    expect(all(at, "[data-series] circle")).toHaveLength(1);
  });

  it("prints a different number at each grid line, however near or large they are", async () => {
    const printed = async (...values: number[]) =>
      texts(await show(chart("line", upTo(values.length, String), values)), ".chart-grid text");
    expect(await printed(1.01e9, 1.02e9, 1.04e9)).toEqual(["1.01B", "1.02B", "1.03B", "1.04B"]);
    expect(await printed(1.2e9, 2.2e9)).toEqual(["1B", "1.25B", "1.5B", "1.75B", "2B", "2.25B"]);
    expect(await printed(1.08341, 1.08352)).toEqual(["1.0834", "1.08345", "1.0835", "1.08355"]);
    expect(await printed(0, 2_000_000)).toEqual(["0", "500K", "1M", "1.5M", "2M"]);
  });

  it("has its number on each bar where that fits, and else an axis", async () => {
    const isPlain = async (given: object) => {
      const at = await show(given);
      expect(at.querySelector(".chart-bars, .chart-plot")).not.toBeNull();
      return !!at.querySelector(".chart-bars");
    };
    const nights = {
      ...chart("bar", ["Alma", "Rio", "Baixa House"], [140, 165, 128], [165, 190, 172]),
      unit: "€",
    };
    expect(await isPlain(nights)).toBe(true);
    const at = await show(nights);
    expect(texts(at, ".chart-bar")).toEqual(["€140", "€165", "€165", "€190", "€128", "€172"]);
    expect(all(at, ".chart-bar i").map(({ style }) => style.height)).toEqual([
      "67px",
      "79px",
      "79px",
      "91px",
      "61px",
      "83px",
    ]);
    // A screen reader has the table for it.
    expect(at.querySelector(".chart-bars")?.getAttribute("aria-hidden")).toBe("true");
    wide = PHONE;
    expect(await isPlain(nights)).toBe(true);
    wide = 150;
    expect(await isPlain(nights)).toBe(false);
    wide = WIDE;
    // Below zero, missing, nothing at all, too many, numbers or names that are too long, and other kinds.
    for (const given of [
      chart("bar", ["a", "b"], [-1, 2]),
      chart("bar", ["a", "b"], [null, 2]),
      chart("bar", ["a", "b"], [0, 0]),
      chart(
        "bar",
        upTo(30, String),
        upTo(30, (i) => i + 100),
      ),
      chart(
        "bar",
        upTo(8, String),
        upTo(8, () => 1_234_567.89),
      ),
      chart("bar", ["a", "b".repeat(60)], [1, 2]),
      chart("stacked", ["a", "b"], [1, 2], [3, 4]),
      chart("line", ["a", "b"], [1, 2]),
    ])
      expect(await isPlain(given), JSON.stringify(given)).toBe(false);
  });

  it("has a key only where there is more than one series", async () => {
    const keys = async (...values: Values[]) =>
      texts(await show(chart("bar", ["a", "b"], ...values)), "figcaption .chart-key > span");
    expect(await keys([1, 2])).toEqual([]);
    expect(await keys([1, 2], [3, 4])).toEqual(["S1", "S2"]);
  });

  it("gives each series a colour of its own", () => {
    const css = readFileSync(`${import.meta.dirname}/styles/jobs.css`, "utf8");
    const colours = upTo(
      4,
      (s) => RegExp(`data-series="${s}"\\] \\{\\s+--series: var\\((--[\\w-]+)\\)`).exec(css)?.[1],
    );
    expect(colours).toEqual(["--ink", "--off", "--series-3", "--series-4"]);
  });

  it("is drawn again when its place gets another width", async () => {
    let changed = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(tell: () => void) {
          changed = tell;
        }
        observe() {}
        disconnect() {}
      },
    );
    const given = chart("line", ["a", "b"], [1, 2]);
    const at = await show(given);
    wide = PHONE;
    await act(async () => changed());
    readBack(at, given);
    vi.unstubAllGlobals();
  });
});

describe("the labels under it", () => {
  const under = (at: ParentNode) =>
    all(at, ".chart-label").map(({ textContent, style }) => ({
      text: textContent,
      left: Number.parseFloat(style.left),
      row: style.top,
      room: Number.parseFloat(style.maxWidth),
    }));
  const day = (i: number) => `2026-03-${String(i + 1).padStart(2, "0")}`;

  it("are whole, at a regular step and apart, for days and months", async () => {
    // How wide the longest of each is in the app's own font, at 11 px.
    const sets: [string[], number][] = [
      [upTo(30, day), 68],
      [upTo(30, (i) => `Mar ${i + 1}`), 39],
      [
        upTo(12, (i) =>
          day(0)
            .replace("03", String(i + 1).padStart(2, "0"))
            .slice(0, 7),
        ),
        49,
      ],
      [upTo(60, (i) => `Day ${i + 1}`), 39],
    ];
    for (const width of [PHONE, WIDE])
      for (const type of ["bar", "line"] as const)
        for (const [x, widest] of sets) {
          wide = width;
          const labels = under(
            await show(
              chart(
                type,
                x,
                x.map((_, i) => i),
              ),
            ),
          );
          const at = labels.map(({ text }) => x.indexOf(text as string));
          const step = at[1] as number;
          expect(labels.length).toBeGreaterThan(1);
          expect(at).toEqual(labels.map((_, n) => n * step));
          for (const [n, { left, room }] of labels.entries()) {
            expect(room).toBeGreaterThanOrEqual(widest);
            if (n) expect(left - (labels[n - 1]?.left ?? 0)).toBeGreaterThanOrEqual(room + 6);
            // It stays on the card, which has 16 px around the drawing.
            expect(left + widest / 2).toBeLessThanOrEqual(width + 16);
          }
        }
  });

  it("name every bar of up to eight on a phone, in two rows in turn where one is too short", async () => {
    wide = PHONE;
    const quarters = under(await show(chart("stacked", ["Q1", "Q2", "Q3", "Q4"], [1, 2, 3, 4])));
    expect(quarters.map(({ text }) => text)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    expect(new Set(quarters.map(({ row }) => row)).size).toBe(1);

    const hotels = [
      "Hotel Alma",
      "Hotel Rio",
      "Sol",
      "Bairro",
      "Avenida",
      "Lisboa",
      "Porto",
      "Faro",
    ];
    for (const x of [hotels.slice(0, 6), hotels]) {
      const names = under(
        await show(
          chart(
            "stacked",
            x,
            x.map((_, i) => i + 1),
          ),
        ),
      );
      expect(names.map(({ text }) => text)).toEqual(x);
      expect(new Set(names.map(({ row }) => row)).size).toBe(2);
      for (const [n, { left, row, room }] of names.entries()) {
        const before = names[n - 2];
        if (before) expect(row).toBe(before.row);
        if (before) expect(left - before.left).toBeGreaterThanOrEqual(room + 6);
      }
    }
  });

  it("let one very long name leave room for the others", async () => {
    wide = PHONE;
    const labels = under(await show(chart("line", ["W".repeat(80), "b", "c", "d"], [1, 2, 3, 4])));
    expect(labels.length).toBeGreaterThan(1);
  });

  it("stay on the card on the left too, however short the numbers of the axis are", async () => {
    const x = upTo(30, (i) => `Product Alpha ${i + 1}`);
    for (const width of [PHONE, WIDE])
      for (const type of ["bar", "line"] as const) {
        wide = width;
        const [first] = under(
          await show(
            chart(
              type,
              x,
              upTo(30, (i) => (i % 5) + 1),
            ),
          ),
        );
        expect(first?.text).toBe(x[0]);
        // The longest is some 90 px, and the card has 16 px around the drawing.
        expect((first?.left ?? 0) - Math.min(first?.room ?? 0, 90) / 2).toBeGreaterThanOrEqual(-16);
      }
  });

  it("name each of a few points of a line, however long the names and the numbers are", async () => {
    for (const width of [200, PHONE]) {
      wide = width;
      const x = ["Before the move to the new office", "After the move to the new office"];
      const labels = under(await show({ ...chart("line", x, [900_000, 912_500]), unit: "€" }));
      expect(labels.map(({ text }) => text)).toEqual(x);
      for (const { left, room } of labels) {
        expect(left - room / 2).toBeGreaterThanOrEqual(-16);
        expect(left + room / 2).toBeLessThanOrEqual(width + 16);
      }
    }
    // Days of a week on a phone: rather some of them whole than each of them cut.
    const week = under(await show(chart("line", upTo(7, day), upTo(7, Number))));
    for (const { room } of week) expect(room).toBeGreaterThanOrEqual(68);
  });

  it("never have less than no room: a place narrower than its own axis", async () => {
    wide = 20;
    for (const type of ["bar", "stacked", "line"] as const) {
      const at = await show(chart(type, ["a", "b"], [1000, 2000]));
      for (const bar of all(at, ".chart-plot rect")) expect(px(bar, "width")).toBeGreaterThan(0);
      for (const { style } of points(at)) expect(Number.parseFloat(style.width)).toBeGreaterThan(0);
    }
  });
});

describe("pointing at it, the keyboard and a screen reader", () => {
  const sales = {
    ...chart("bar", ["Q1", "Q2", "Q3", "Q4"], [1200, 1450, 1600, 1950], [400, 520, null, 610]),
    unit: "$",
  };

  it("says the values pointed at in room that was already there, so that nothing moves", async () => {
    const at = await show(sales);
    const room = () =>
      all(at, ".chart-key *").map((el) => `${el.tagName} ${el.getAttribute("style")}`);
    const before = room();
    expect(valuesIn(at)).toBe("S1S2");
    await hover(points(at)[2]);
    expect(valuesIn(at)).toBe("S1$1,600S2no valueQ3");
    expect(room()).toEqual(before);
    await leave(at);
    expect(valuesIn(at)).toBe("S1S2");
  });

  it("keeps what has the focus apart from what is pointed at", async () => {
    const at = await show(sales);
    const stops = points(at);
    await act(async () => stops[0]?.focus());
    await hover(stops[2]);
    expect(valuesIn(at)).toContain("Q3");
    expect(stops.map((stop) => stop.tabIndex)).toEqual([0, -1, -1, -1]);
    await leave(at);
    expect(valuesIn(at)).toContain("Q1");
    // On from the focus, and to where it goes, though the pointer still rests on another.
    await hover(stops[3]);
    await key(stops[0] as Element, "ArrowRight");
    expect(document.activeElement).toBe(stops[1]);
    expect(valuesIn(at)).toContain("Q2");
    // The focus goes, and what is pointed at stays.
    await hover(stops[2]);
    await act(async () => stops[1]?.blur());
    expect(valuesIn(at)).toContain("Q3");
    await leave(at);
    expect(valuesIn(at)).toBe("S1S2");
  });

  it("takes two quick presses of an arrow as two", async () => {
    const stops = points(await show(sales));
    await act(async () => stops[0]?.focus());
    const right = () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    await act(async () => {
      right();
      right();
    });
    expect(document.activeElement).toBe(stops[2]);
  });

  it("is one stop for the keyboard, and the arrows go to every value", async () => {
    const at = await show(sales);
    const stops = points(at);
    expect(stops.map((stop) => stop.tabIndex)).toEqual([0, -1, -1, -1]);
    await act(async () => stops[0]?.focus());
    for (const [name, to] of [
      ["ArrowRight", 1],
      ["End", 3],
      ["ArrowRight", 3],
      ["ArrowLeft", 2],
      ["Home", 0],
    ] as const) {
      await key(document.activeElement as Element, name);
      expect(document.activeElement).toBe(stops[to]);
      expect(valuesIn(at)).toContain(`Q${to + 1}`);
      expect(stops.filter((stop) => stop.tabIndex === 0)).toEqual([stops[to]]);
    }
  });

  it("names each value once, with its label, series and unit", async () => {
    const at = await show(sales);
    expect(points(at)[2]?.getAttribute("aria-label")).toBe("Q3: S1 $1,600, S2 no value");
    expect(all(at, "[aria-live]")).toEqual([]);
    expect(at.querySelector(".chart-key")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("has a real table, for a screen reader always and for everyone on asking", async () => {
    const at = await show(sales);
    const rows = () => all(at, "tr").map((row) => texts(row, "td, th"));
    const numbers = [
      ["", "S1", "S2"],
      ["Q1", "$1,200", "$400"],
      ["Q2", "$1,450", "$520"],
      ["Q3", "$1,600", "no value"],
      ["Q4", "$1,950", "$610"],
    ];
    expect(at.querySelector("table")?.closest(".sr-only")).not.toBeNull();
    expect(rows()).toEqual(numbers);
    expect(all(at, "tbody th[scope=row]")).toHaveLength(4);
    await press("button", "Show the numbers", at);
    expect(at.querySelector(".chart-plot")).toBeNull();
    expect(at.querySelector("table")?.closest(".sr-only")).toBeNull();
    expect(rows()).toEqual(numbers);
    await press("button", "Show the bars", at);
    expect(at.querySelector(".chart-plot")).not.toBeNull();
  });

  it("says a number as it was written, with the unit where it belongs", async () => {
    const said = async (value: number, unit?: string) => {
      const at = await show({ ...chart("line", ["a", "b"], [value, 0]), unit });
      return at.querySelector("tbody td")?.textContent;
    };
    expect(await said(-1200, "€")).toBe("-€1,200");
    expect(await said(42.5, "%")).toBe("42.5%");
    expect(await said(1200, "ms")).toBe("1,200 ms");
    expect(await said(1.08341)).toBe("1.08341");
    expect(await said(0.0003)).toBe("0.0003");
    expect(await said(123_456_789_012)).toBe("123,456,789,012");
  });
});

describe("a reply that is still being written", () => {
  const nights = block(chart("line", ["a", "b"], [1, 2]));

  it("leaves the finished blocks before its end alone, and reads none again", async () => {
    const { at, say } = page();
    const text = `${nights}\n\n\`\`\`js\nconst x = 1;\n\`\`\`\n\n${nights}\n\nAnd`;
    await say(text);
    await press("button", "Show the numbers", at);
    const before = all(at, "figure, svg, pre, table");
    expect(before.length).toBeGreaterThan(5);
    const parse = vi.spyOn(JSON, "parse");
    for (let n = 1; n < 12; n++) await say(text + " so it goes on".slice(0, n));
    await say(`${text} so it goes on.`, false);
    expect(all(at, "figure, svg, pre, table")).toEqual(before);
    for (const [n, el] of all(at, "figure, svg, pre, table").entries()) expect(el).toBe(before[n]);
    expect(parse).not.toHaveBeenCalled();
  });

  it('says "Drawing a chart" while the block grows, and draws it when the text goes on or ends', async () => {
    const { at, say } = page();
    for (let n = "```chart".length; n <= nights.length; n += 7) {
      await say(`Prices:\n\n${nights.slice(0, n)}`);
      expect(at.querySelector("[role=status]")?.textContent).toBe("Drawing a chart");
      expect(at.textContent).not.toContain("{");
    }
    await say(`Prices:\n\n${nights}\n\nS`);
    expect(at.querySelector("figure")).not.toBeNull();
    await say(`Prices:\n\n${nights}`, false);
    expect(at.querySelector("figure")).not.toBeNull();
    expect(at.textContent).not.toContain("Drawing");
  });

  it("does so in a quote and in a list too, at each letter", async () => {
    const { at, say } = page();
    // A line of its own for each of the few parts it takes.
    const lines =
      '```chart\n{"type":"line","title":"T",\n"x":[1,2],\n"series":[{"name":"S","values":[1,2]}]}\n```';
    const parse = vi.spyOn(JSON, "parse");
    for (const [first, next] of [
      ["> ", "> "],
      ["> > ", "> > "],
      [">", ">"],
      ["- ", "  "],
      ["- > ", "  > "],
    ] as const) {
      const text = first + lines.replaceAll("\n", `\n${next}`);
      for (let n = first.length + "```chart".length; n <= text.length; n++) {
        await say(text.slice(0, n));
        expect(at.textContent?.trim(), JSON.stringify(text.slice(0, n))).toBe("Drawing a chart");
      }
      expect(parse).not.toHaveBeenCalled();
      await say(text, false);
      expect(at.querySelector("figure svg")).not.toBeNull();
      parse.mockClear();
    }
  });

  it("shows what came of a block that was cut off, and draws a whole one that only was not closed", async () => {
    const cut = await draw(<AgentText text={'```chart\n{"type":"bar","ti'} />);
    expect(cut.querySelector("pre")?.textContent).toBe('{"type":"bar","ti');
    const open = await draw(<AgentText text={nights.slice(0, -4)} />);
    expect(open.querySelector("figure svg")).not.toBeNull();
  });
});

describe("what the model writes", () => {
  it("is drawn as the agent is told to write it", async () => {
    const told = capabilitiesText({ tools: [], connected: [], connectable: [] });
    const example = /^- Charts: .*?`(\{.*\})`/m.exec(told)?.[1] as string;
    const at = await show(example);
    expect(at.querySelector(".chart-plot")).not.toBeNull();
    expect(at.querySelector("table")?.textContent).toContain("no value");
    // As many numbers as it asks for, and a line on both sides of the gap.
    expect(texts(at, "tbody td").filter((text) => text !== "no value").length).toBeGreaterThan(3);
    expect(at.querySelector(".chart-plot path")?.getAttribute("d")).toMatch(/^M[^M]+L[^M]+M.+L/);
  });

  it("may have numbers as labels, numbers in quotes, more keys, and `Chart` as its name", async () => {
    const at = await draw(
      <AgentText
        text={block({ ...chart("line", [2024, 2025], ["10", 20]), note: "x" }).replace(
          "chart",
          "Chart",
        )}
      />,
    );
    expect(at.querySelector(".chart-plot")).not.toBeNull();
    expect(texts(at, "tbody tr")).toEqual(["202410", "202520"]);
  });

  it("is a table where it is no chart: another type, more series, one label, a word for a value", async () => {
    const two = chart("bar", ["a", "b"], [1, 2]);
    for (const given of [
      { ...two, type: "pie" },
      { ...two, title: undefined },
      chart("bar", ["a", ""], [1, 2]),
      chart("bar", ["a", null], [1, 2]),
      { ...two, series: [{ name: " ", values: [1, 2] }] },
      { ...two, series: [{ values: [1, 2] }] },
      chart("bar", ["a"], [1]),
      chart("bar", ["a", "b", "c"], [1, 2]),
      chart("bar", ["a", "b"], ...upTo(5, () => [1, 2])),
      chart("bar", ["a", "b"], [1, "many"]),
      chart("stacked", ["a", "b"], [1.7e308, 1], [1.7e308, 1]),
    ]) {
      const at = await show(given);
      expect(at.querySelector("figure table")?.closest(".sr-only")).toBeNull();
      expect(at.querySelector(".chart-plot, .chart-bars, .chart button")).toBeNull();
    }
    const at = await show(chart("bar", ["a", "b", "c"], [1, "many"]));
    expect(texts(at, "tbody td")).toEqual(["1", "not a number", "no value"]);
  });

  it("says how much a table leaves out", async () => {
    const long = await show(chart("line", upTo(300, String), upTo(300, Number)));
    expect(all(long, "tbody tr")).toHaveLength(200);
    expect(long.querySelector("figure p")?.textContent).toBe("100 of 300 rows are left out here.");
    const broad = await show(chart("line", ["a"], ...upTo(23, () => [1])));
    expect(broad.querySelector("figure p")?.textContent).toBe("3 of 23 series are left out here.");
    expect((await show(chart("bar", ["a"], [1]))).querySelector("figure p")).toBeNull();
  });

  it("is its own text where it has no numbers", async () => {
    for (const given of [
      "{not json",
      '{"hello":"world"}',
      "42",
      "null",
      '["a"]',
      '{"series":[{"values":[null]}]}',
    ]) {
      const at = await show(given);
      expect(at.querySelector("figure")).toBeNull();
      expect(at.querySelector("pre code")?.textContent).toBe(given);
    }
  });

  it("stays text on one line, never an element, a link or a style, and no name is without end", async () => {
    const evil = '<img src=x onerror="alert(1)">';
    const at = await show({
      ...chart("bar", [`[a](javascript:alert(1))\n${evil}`, "🔥".repeat(300)], [1, 2]),
      ...{
        title: `<script>alert(1)</script>\n${evil}`,
        unit: "<b>€</b>",
        color: "#ff0000",
        style: "fill:red",
      },
      series: [
        {
          name: `${evil}${"n".repeat(50_000)}`,
          values: [1, 2],
          color: "#ff0000",
          href: "javascript:x",
        },
      ],
    });
    expect(at.querySelector("script, img, a")).toBeNull();
    expect(at.querySelector(".chart-title")?.textContent).toBe(
      `<script>alert(1)</script> ${evil} (<b>€</b>)`,
    );
    expect(at.innerHTML).not.toMatch(/#ff0000|fill:red|href/);
    expect(at.innerHTML.length).toBeLessThan(10_000);
    // Cut between letters, never inside one.
    expect(texts(at, "tbody th")[1]).toMatch(/^(🔥)+…$/u);
  });

  it("never stops the page: odd values, deep and broken ones", async () => {
    const odd = [
      null,
      -0,
      5e-324,
      1e308,
      "",
      " ",
      [],
      {},
      { length: 5 },
      true,
      "\ud83d\u0000",
      "[".repeat(9),
    ];
    const whole = chart("stacked", ["a", "b"], [1, 2], [-3, 4]) as Record<string, unknown>;
    const { at, say } = page();
    const values = [
      ...odd,
      ...odd.map((one) => [one, one]),
      ...odd.map((one) => [{ name: one, values: [one, 1] }]),
    ];
    for (const name of ["type", "title", "unit", "x", "series", "__proto__", "constructor"]) {
      // All in one reply: each is a chart, a table or its own text.
      await say(values.map((value) => block({ ...whole, [name]: value })).join("\n\n"), false);
      expect(at.innerHTML).not.toMatch(/NaN|Infinity/);
      expect(all(at, "figure, pre")).toHaveLength(values.length);
    }
    const deep = "[".repeat(100_000) + "]".repeat(100_000);
    await say(block(`{"title":"x","x":${deep},"series":[{"values":[1]}]}`), false);
  });
});

it("leaves other code as it was", async () => {
  const at = await draw(<AgentText text={"`chart`\n\n```js\nconst x = 1;\n```\n\n    plain\n"} />);
  expect(all(at, "pre").map((pre) => pre.innerHTML)).toEqual([
    '<code class="language-js">const x = 1;\n</code>',
    "<code>plain\n</code>",
  ]);
  expect(at.querySelector("figure")).toBeNull();
});
