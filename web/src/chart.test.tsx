// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { describe, expect, it } from "vitest";
import {
  type Chart,
  ChartBlock,
  ChartView,
  computeLayout,
  formatNumber,
  parseChart,
  SERIES_COLORS,
} from "./chart.tsx";
import { AgentText } from "./markdown.tsx";
import { draw, key, named, press } from "./test-kit.tsx";

// --- Colour science helpers for numeric verification (WCAG 2.1 + Machado 2009 CVD + CIEDE2000) ---

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function srgbToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(srgbToLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// Machado et al. (2009) severity 1.0 dichromacy simulation matrices in linear sRGB.
const CVD_MATRICES: Record<string, readonly (readonly [number, number, number])[]> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function simulateCvdLinear(
  hex: string,
  matrix: readonly (readonly [number, number, number])[],
): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map(srgbToLinear);
  return matrix.map(([mr, mg, mb]) => Math.max(0, Math.min(1, mr * r + mg * g + mb * b))) as [
    number,
    number,
    number,
  ];
}

function linearRgbToLab([r, g, b]: [number, number, number]): [number, number, number] {
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function ciede2000([L1, a1, b1]: [number, number, number], [L2, a2, b2]: [number, number, number]) {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cbar ** 7 / (Cbar ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h1p = C1p === 0 ? 0 : (Math.atan2(b1, a1p) * deg + 360) % 360;
  const h2p = C2p === 0 ? 0 : (Math.atan2(b2, a2p) * deg + 360) % 360;
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    const d = h2p - h1p;
    dhp = Math.abs(d) <= 180 ? d : d > 180 ? d - 360 : d + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * rad);
  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;
  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    hbarp =
      Math.abs(h1p - h2p) <= 180 ? hbarp / 2 : hbarp < 360 ? (hbarp + 360) / 2 : (hbarp - 360) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * rad) +
    0.24 * Math.cos(2 * hbarp * rad) +
    0.32 * Math.cos((3 * hbarp + 6) * rad) -
    0.2 * Math.cos((4 * hbarp - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hbarp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbarp ** 7 / (Cbarp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbarp - 50) ** 2) / Math.sqrt(20 + (Lbarp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbarp;
  const Sh = 1 + 0.015 * Cbarp * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  const tL = dLp / Sl;
  const tC = dCp / Sc;
  const tH = dHp / Sh;
  return Math.sqrt(tL * tL + tC * tC + tH * tH + Rt * tC * tH);
}

const sampleBar: Chart = {
  type: "bar",
  title: "Nights in March",
  unit: "€",
  x: ["Alma", "Rio", "Sol", "Bairro"],
  series: [{ name: "Price", values: [140, 165, 190, 125] }],
};

const sampleMulti: Chart = {
  type: "bar",
  title: "Quarterly revenue",
  unit: "$",
  x: ["Q1", "Q2", "Q3", "Q4"],
  series: [
    { name: "Product", values: [1200, 1450, 1600, 1950] },
    { name: "Services", values: [400, 520, 480, 610] },
  ],
};

describe("series colours, contrast and colour-blind separation", () => {
  it("meets WCAG non-text contrast (>= 3:1) on both dark and light backgrounds and matches ui.css", () => {
    const tokensCss = readFileSync(resolve(import.meta.dirname, "styles/tokens.css"), "utf8");
    const uiCss = readFileSync(resolve(import.meta.dirname, "styles/ui.css"), "utf8");

    const cardDark = /--card:\s*(#[0-9a-fA-F]{6})/.exec(tokensCss)?.[1];
    const surfaceDark = /--surface-100:\s*(#[0-9a-fA-F]{6})/.exec(tokensCss)?.[1];
    expect(cardDark).toBe("#1a1a1a");
    expect(surfaceDark).toBe("#0b0b0b");

    // ui.css defines the exact four series tokens that chart.tsx exports.
    for (let i = 0; i < 4; i++) {
      const cssColor = new RegExp(`--chart-${i + 1}:\\s*(#[0-9a-fA-F]{6})`, "i").exec(uiCss)?.[1];
      expect(cssColor?.toLowerCase(), `--chart-${i + 1} in ui.css`).toBe(
        SERIES_COLORS[i].toLowerCase(),
      );
    }

    const backgrounds = [cardDark as string, surfaceDark as string, "#ffffff", "#f5f5f5"];
    for (const color of SERIES_COLORS) {
      for (const bg of backgrounds) {
        const ratio = contrastRatio(color, bg);
        expect(ratio, `${color} on ${bg} contrast ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("keeps all four series clearly distinguishable under normal vision and colour-blindness", () => {
    expect(SERIES_COLORS).toHaveLength(4);
    for (const [mode, matrix] of Object.entries(CVD_MATRICES)) {
      const labs = SERIES_COLORS.map((c) => linearRgbToLab(simulateCvdLinear(c, matrix)));
      const minThreshold = mode === "normal" ? 30 : 14;
      for (let i = 0; i < labs.length; i++) {
        for (let j = i + 1; j < labs.length; j++) {
          const d = ciede2000(labs[i], labs[j]);
          expect(d, `${mode} pair ${i + 1}-${j + 1} ΔE2000=${d.toFixed(2)}`).toBeGreaterThanOrEqual(
            minThreshold,
          );
        }
      }
    }
  });

  it("uses text tokens for all text and never colours text with a series colour", async () => {
    const uiCss = readFileSync(resolve(import.meta.dirname, "styles/ui.css"), "utf8");
    expect(uiCss).not.toMatch(/\bcolor:\s*var\(--chart-[1-4]/);

    const at = await draw(<ChartView chart={sampleMulti} width={480} />);
    const forbidden = SERIES_COLORS.map((c) => c.toLowerCase());
    for (const textEl of at.querySelectorAll("svg text")) {
      const fill = (textEl.getAttribute("fill") ?? "").toLowerCase();
      for (const hex of forbidden) expect(fill).not.toContain(hex);
      expect(fill).not.toContain("--chart-");
    }
    for (const el of at.querySelectorAll(".chart-title, .chart-legend-name, .chart-readout")) {
      const style = (el.getAttribute("style") ?? "").toLowerCase();
      for (const hex of forbidden) expect(style).not.toContain(hex);
      expect(style).not.toContain("--chart-");
    }
  });
});

describe("chart rendering and layout", () => {
  it("draws bar, stacked and line charts as our own SVG", async () => {
    const barAt = await draw(<ChartView chart={sampleBar} width={480} />);
    expect(barAt.querySelector("svg")).not.toBeNull();
    expect(barAt.querySelectorAll("svg rect[data-mark='bar']")).toHaveLength(4);
    expect(barAt.querySelector(".chart-title")?.textContent).toBe("Nights in March");

    const stackedChart: Chart = { ...sampleMulti, type: "stacked" };
    const stackedAt = await draw(<ChartView chart={stackedChart} width={480} />);
    expect(stackedAt.querySelectorAll("svg rect[data-mark='bar']")).toHaveLength(8);
    // Stacked Y-axis must reach at least the max column sum (1950 + 610 = 2560).
    const stackedLayout = computeLayout(stackedChart, 480);
    expect(stackedLayout.domainMin).toBe(0);
    expect(stackedLayout.domainMax).toBeGreaterThanOrEqual(2560);

    const lineChart: Chart = {
      type: "line",
      title: "Latency",
      unit: "ms",
      x: ["Mon", "Tue", "Wed", "Thu"],
      series: [
        { name: "p50", values: [42, 38, 45, 40] },
        { name: "p99", values: [120, 115, 140, 128] },
      ],
    };
    const lineAt = await draw(<ChartView chart={lineChart} width={480} />);
    const paths = lineAt.querySelectorAll("svg path[data-mark='line']");
    expect(paths).toHaveLength(2);
    // Second line uses a dash pattern so lines differ without colour too.
    expect(paths[0]?.getAttribute("stroke-dasharray")).toBeNull();
    expect(paths[1]?.getAttribute("stroke-dasharray")).toBeTruthy();
  });

  it("shows a legend only when there are two or more series", async () => {
    const one = await draw(<ChartView chart={sampleBar} width={480} />);
    expect(one.querySelector(".chart-legend")).toBeNull();

    const two = await draw(<ChartView chart={sampleMulti} width={480} />);
    const items = [...two.querySelectorAll(".chart-legend li")].map((li) => li.textContent?.trim());
    expect(items).toEqual(["Product", "Services"]);
  });

  it("starts bars at zero, draws few quiet grid lines, and formats numbers with separators and unit", async () => {
    const highBar: Chart = {
      type: "bar",
      title: "Active accounts",
      unit: "users",
      x: ["Jan", "Feb", "Mar", "Apr"],
      series: [{ name: "Count", values: [1200, 1450, 1380, 1600] }],
    };
    const layout = computeLayout(highBar, 480);
    expect(layout.domainMin).toBe(0);
    expect(layout.ticks.length).toBeGreaterThanOrEqual(2);
    expect(layout.ticks.length).toBeLessThanOrEqual(6);

    const at = await draw(<ChartView chart={highBar} width={480} />);
    const gridLines = at.querySelectorAll("svg line[data-grid='true']");
    expect(gridLines.length).toBe(layout.ticks.length);
    const tickTexts = [...at.querySelectorAll("svg text[data-axis='y']")].map((t) => t.textContent);
    expect(tickTexts[0]).toContain("0");
    expect(tickTexts.some((t) => t?.includes("1,600") || t?.includes("2,000"))).toBe(true);

    expect(formatNumber(1200, "€")).toBe("€1,200");
    expect(formatNumber(-1200, "€")).toBe("-€1,200");
    expect(formatNumber(42.5, "%")).toBe("42.5%");
    expect(formatNumber(1200, "ms")).toBe("1,200 ms");
  });
});

describe("hard cases", () => {
  it("handles negative numbers in bar, stacked and line charts", async () => {
    const negBar: Chart = {
      type: "bar",
      title: "Monthly net",
      unit: "€",
      x: ["Jan", "Feb", "Mar", "Apr"],
      series: [{ name: "Net", values: [-40, 120, -15, 60] }],
    };
    const barLayout = computeLayout(negBar, 420);
    expect(barLayout.domainMin).toBeLessThan(0);
    expect(barLayout.domainMax).toBeGreaterThan(0);
    expect(barLayout.ticks).toContain(0);
    const barAt = await draw(<ChartView chart={negBar} width={420} />);
    const rects = [...barAt.querySelectorAll("svg rect[data-mark='bar']")];
    expect(rects).toHaveLength(4);
    for (const r of rects) {
      expect(Number(r.getAttribute("height"))).toBeGreaterThan(0);
    }
    // Negative bar sits below the zero line, positive bar ends at the zero line.
    expect(Number(rects[0]?.getAttribute("y"))).toBeCloseTo(barLayout.zeroY, 1);
    expect(
      Number(rects[1]?.getAttribute("y")) + Number(rects[1]?.getAttribute("height")),
    ).toBeCloseTo(barLayout.zeroY, 1);

    const negStacked: Chart = {
      type: "stacked",
      title: "Cash flow",
      unit: "€",
      x: ["Jan", "Feb"],
      series: [
        { name: "In", values: [100, -20] },
        { name: "Out", values: [-40, -30] },
      ],
    };
    const stackLayout = computeLayout(negStacked, 420);
    expect(stackLayout.domainMin).toBeLessThanOrEqual(-50);
    expect(stackLayout.domainMax).toBeGreaterThanOrEqual(100);
    const stackAt = await draw(<ChartView chart={negStacked} width={420} />);
    expect(stackAt.innerHTML).not.toContain("NaN");

    // All-negative bars still include 0 at the top.
    const allNeg: Chart = {
      type: "bar",
      title: "Loss",
      x: ["A", "B"],
      series: [{ name: "Delta", values: [-80, -30] }],
    };
    expect(computeLayout(allNeg, 420).domainMax).toBe(0);
    expect(formatNumber(-40, "€")).toBe("-€40");
  });

  it("handles null gaps in line, bar and stacked charts", async () => {
    const gapLine: Chart = {
      type: "line",
      title: "Daily sign-ups",
      x: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      series: [{ name: "Sign-ups", values: [10, 20, null, 30, null, 40, 50] }],
    };
    const lineAt = await draw(<ChartView chart={gapLine} width={480} />);
    // Two multi-point segments ([10,20] and [40,50]) plus one isolated point circle (30).
    expect(lineAt.querySelectorAll("svg path[data-mark='line']")).toHaveLength(2);
    expect(lineAt.querySelectorAll("svg circle[data-mark='isolated']")).toHaveLength(1);

    const gapBar: Chart = {
      type: "bar",
      title: "Visits",
      x: ["Mon", "Tue", "Wed"],
      series: [{ name: "Visits", values: [10, null, 30] }],
    };
    const barAt = await draw(<ChartView chart={gapBar} width={420} />);
    expect(barAt.querySelectorAll("svg rect[data-mark='bar']")).toHaveLength(2);
    const hitButtons = barAt.querySelectorAll<HTMLButtonElement>(".chart-hit");
    expect(hitButtons[1]?.getAttribute("aria-label")).toContain("no value");
    await press("button", "Show the numbers", barAt);
    const cells = [...barAt.querySelectorAll("tbody td")].map((td) => td.textContent?.trim());
    expect(cells).toEqual(["10", "—", "30"]);
  });

  it("handles a series of all zeros without NaN or division by zero", async () => {
    for (const type of ["bar", "stacked", "line"] as const) {
      const zeros: Chart = {
        type,
        title: "Errors",
        x: ["Mon", "Tue", "Wed", "Thu"],
        series: [{ name: "Errors", values: [0, 0, 0, 0] }],
      };
      const layout = computeLayout(zeros, 320);
      expect(layout.domainMin).toBe(0);
      expect(layout.domainMax).toBeGreaterThan(0);
      expect(Number.isFinite(layout.zeroY)).toBe(true);

      const at = await draw(<ChartView chart={zeros} width={320} />);
      expect(at.innerHTML).not.toContain("NaN");
      expect(at.innerHTML).not.toContain("Infinity");
      const firstHit = at.querySelector<HTMLButtonElement>(".chart-hit");
      expect(firstHit?.getAttribute("aria-label")).toContain("0");
    }
  });

  it("handles 0.0003 next to 4,000,000 with full precision and a visible tiny bar", async () => {
    const extreme: Chart = {
      type: "bar",
      title: "Extreme range",
      x: ["Tiny", "Huge", "Zero", "Mid"],
      series: [{ name: "Value", values: [0.0003, 4_000_000, 0, 250_000] }],
    };
    const at = await draw(<ChartView chart={extreme} width={400} />);
    expect(at.innerHTML).not.toContain("NaN");

    // Non-zero 0.0003 bar gets a thin visible sliver (>= 2px), whereas 0 stays at height 0.
    const bars = [...at.querySelectorAll("svg rect[data-mark='bar']")];
    expect(Number(bars[0]?.getAttribute("height"))).toBeGreaterThanOrEqual(2);
    expect(Number(bars[2]?.getAttribute("height"))).toBe(0);

    // Focus the tiny point: readout preserves 0.0003 instead of rounding to 0.
    const hits = at.querySelectorAll<HTMLButtonElement>(".chart-hit");
    await act(async () => hits[0]?.focus());
    expect(at.querySelector(".chart-readout")?.textContent).toContain("0.0003");
    await act(async () => hits[1]?.focus());
    expect(at.querySelector(".chart-readout")?.textContent).toContain("4,000,000");

    await press("button", "Show the numbers", at);
    const cells = [...at.querySelectorAll("tbody td")].map((td) => td.textContent?.trim());
    expect(cells).toEqual(["0.0003", "4,000,000", "0", "250,000"]);
  });

  it("handles 60 points at 320 px wide with zero overlapping labels and all points reachable", async () => {
    const sixty: Chart = {
      type: "line",
      title: "Sixty days",
      x: Array.from({ length: 60 }, (_, i) => `Day ${i + 1}`),
      series: [{ name: "Load", values: Array.from({ length: 60 }, (_, i) => 50 + (i % 17) * 3) }],
    };
    const layout = computeLayout(sixty, 320);
    expect(layout.xTicks.length).toBeGreaterThanOrEqual(2);
    expect(layout.xTicks.length).toBeLessThanOrEqual(8);
    for (const tick of layout.xTicks) {
      expect(tick.left).toBeGreaterThanOrEqual(0);
      expect(tick.right).toBeLessThanOrEqual(320);
    }
    for (let i = 1; i < layout.xTicks.length; i++) {
      expect(layout.xTicks[i].left - layout.xTicks[i - 1].right).toBeGreaterThanOrEqual(6);
    }

    // Also verify 60 points with 4 grouped bars at 320 px never overlap between groups.
    const sixtyGrouped: Chart = {
      type: "bar",
      title: "Four series over 60 points",
      x: Array.from({ length: 60 }, (_, i) => `D${i + 1}`),
      series: [0, 1, 2, 3].map((s) => ({
        name: `S${s + 1}`,
        values: Array.from({ length: 60 }, (_, i) => (i + s) % 10),
      })),
    };
    const groupedLayout = computeLayout(sixtyGrouped, 320);
    for (let i = 1; i < 60; i++) {
      const prevEnd = groupedLayout.bars[(i - 1) * 4 + 3];
      const nextStart = groupedLayout.bars[i * 4];
      expect(nextStart.x).toBeGreaterThanOrEqual(prevEnd.x + prevEnd.width - 0.01);
    }

    const at = await draw(<ChartView chart={sixty} width={320} />);
    expect(at.querySelectorAll("svg text[data-axis='x']")).toHaveLength(layout.xTicks.length);
    expect(at.querySelectorAll(".chart-hit")).toHaveLength(60);
    await press("button", "Show the numbers", at);
    expect(at.querySelectorAll("tbody tr")).toHaveLength(60);
  });

  it("handles one long label (80 wide letters) and line breaks at 320 px without overlap", async () => {
    const wideLabel = "W".repeat(80);
    const longChart: Chart = {
      type: "bar",
      title: `Quarterly\n${"W".repeat(60)}`,
      x: [wideLabel, "Short", "Also short"],
      series: [{ name: "Score", values: [12, 24, 18] }],
    };
    const layout = computeLayout(longChart, 320);
    for (const tick of layout.xTicks) {
      expect(tick.left).toBeGreaterThanOrEqual(0);
      expect(tick.right).toBeLessThanOrEqual(320);
    }
    for (let i = 1; i < layout.xTicks.length; i++) {
      expect(layout.xTicks[i].left - layout.xTicks[i - 1].right).toBeGreaterThanOrEqual(6);
    }
    expect(layout.xTicks[0]?.label).toContain("…");
    expect(layout.xTicks[0]?.label.length).toBeLessThan(wideLabel.length);

    // Even when every label is 80 wide letters at 320 px, both show without overlap.
    const allWide: Chart = {
      type: "bar",
      title: "Both long",
      x: [wideLabel, wideLabel],
      series: [{ name: "Score", values: [12, 24] }],
    };
    const allWideLayout = computeLayout(allWide, 320);
    expect(allWideLayout.xTicks).toHaveLength(2);
    expect(allWideLayout.xTicks[1].left - allWideLayout.xTicks[0].right).toBeGreaterThanOrEqual(6);

    const at = await draw(<ChartView chart={longChart} width={320} />);
    // Title collapses embedded line break cleanly.
    expect(at.querySelector(".chart-title")?.textContent).not.toContain("\n");
    // Full untruncated 80-W label is preserved on focus readout and in the table.
    const hits = at.querySelectorAll<HTMLButtonElement>(".chart-hit");
    await act(async () => hits[0]?.focus());
    expect(at.querySelector(".chart-readout")?.textContent).toContain(wideLabel);
    await press("button", "Show the numbers", at);
    expect(at.querySelector("tbody th")?.textContent).toBe(wideLabel);
  });

  it("handles emoji and quotes in titles and labels without breaking surrogate pairs", async () => {
    const emojiLabel = `${"🔥".repeat(25)} "Deal"`;
    const quoted: Chart = {
      type: "bar",
      title: "Hotel \"Alma\" & 'Rio' 🏨",
      unit: "€",
      x: [emojiLabel, "☕ \"Café\" & 'Bar'"],
      series: [{ name: 'Rate "A"', values: [140, 165] }],
    };
    const hasLoneSurrogate = (text: string) => {
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = text.charCodeAt(i + 1);
          if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
          i++;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          return true;
        }
      }
      return false;
    };
    const layout = computeLayout(quoted, 320);
    for (const tick of layout.xTicks) {
      // No lone UTF-16 surrogates left behind by truncation.
      expect(hasLoneSurrogate(tick.label)).toBe(false);
      expect(tick.left).toBeGreaterThanOrEqual(0);
      expect(tick.right).toBeLessThanOrEqual(320);
    }
    for (let i = 1; i < layout.xTicks.length; i++) {
      expect(layout.xTicks[i].left - layout.xTicks[i - 1].right).toBeGreaterThanOrEqual(6);
    }

    const at = await draw(<ChartView chart={quoted} width={320} />);
    expect(at.querySelector(".chart-title")?.textContent).toBe("Hotel \"Alma\" & 'Rio' 🏨");
    const hits = at.querySelectorAll<HTMLButtonElement>(".chart-hit");
    await act(async () => hits[1]?.focus());
    expect(at.querySelector(".chart-readout")?.textContent).toContain("☕ \"Café\" & 'Bar'");
    expect(at.querySelector(".chart-readout")?.textContent).toContain("€165");
  });
});

describe("keyboard, hover, screen reader and table toggle", () => {
  it("reaches every value by hover and by keyboard arrow keys with screen-reader labels", async () => {
    const at = await draw(<ChartView chart={sampleMulti} width={480} />);
    const hits = [...at.querySelectorAll<HTMLButtonElement>(".chart-hit")];
    expect(hits).toHaveLength(4);

    // Roving tabindex: one tab stop into the chart, arrows visit every point.
    expect(hits.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);

    // Hover updates readout; mouseLeave on plot clears hover readout.
    await act(async () => {
      hits[2]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const readout = at.querySelector(".chart-readout");
    expect(readout?.textContent).toContain("Q3");
    expect(readout?.textContent).toContain("$1,600");
    expect(readout?.textContent).toContain("$480");

    const hitsGroup = at.querySelector(".chart-hits");
    await act(async () => {
      hitsGroup?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(readout?.textContent?.trim()).toBe("");

    // Keyboard navigation reaches Q1 -> Q2 -> Q4 (End) -> Q1 (Home) -> Q2 (ArrowRight) -> Q1 (ArrowLeft).
    await act(async () => hits[0]?.focus());
    expect(document.activeElement).toBe(hits[0]);
    expect(readout?.textContent).toContain("Q1");
    expect(readout?.textContent).toContain("$1,200");
    expect(hits[0]?.getAttribute("aria-label")).toContain("Product");
    expect(hits[0]?.getAttribute("aria-label")).toContain("$1,200");
    expect(hits[0]?.getAttribute("aria-label")).toContain("Services");
    expect(hits[0]?.getAttribute("aria-label")).toContain("$400");

    await key(hits[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(hits[1]);
    expect(readout?.textContent).toContain("Q2");
    expect(readout?.textContent).toContain("$1,450");

    await key(hits[1] as HTMLElement, "End");
    expect(document.activeElement).toBe(hits[3]);
    expect(readout?.textContent).toContain("Q4");
    expect(readout?.textContent).toContain("$1,950");

    await key(hits[3] as HTMLElement, "Home");
    expect(document.activeElement).toBe(hits[0]);

    await key(hits[0] as HTMLElement, "ArrowRight");
    await key(hits[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(hits[0]);
  });

  it('gives a real table via "Show the numbers" and exposes it to screen readers', async () => {
    const at = await draw(<ChartView chart={sampleMulti} width={480} />);
    // In chart view, a real table is present for screen readers inside .sr-only.
    expect(at.querySelector(".sr-only table")).not.toBeNull();
    expect(at.querySelector(".chart-table-wrap")).toBeNull();
    expect(named("button", "Show the numbers", at)).toBeDefined();

    await press("button", "Show the numbers", at);
    expect(at.querySelector("svg")).toBeNull();
    const visibleTable = at.querySelector(".chart-table-wrap table");
    expect(visibleTable).not.toBeNull();
    expect(visibleTable?.querySelector("caption")?.textContent).toBe("Quarterly revenue");
    const headers = [...(visibleTable?.querySelectorAll("thead th") ?? [])].map((th) =>
      th.textContent?.trim(),
    );
    expect(headers).toEqual(["Category", "Product", "Services"]);
    const firstRowCells = [
      ...(visibleTable?.querySelectorAll("tbody tr:first-child > *") ?? []),
    ].map((el) => el.textContent?.trim());
    expect(firstRowCells).toEqual(["Q1", "$1,200", "$400"]);

    await press("button", "Show the chart", at);
    expect(at.querySelector("svg")).not.toBeNull();
    expect(at.querySelector(".chart-table-wrap")).toBeNull();
  });
});

describe("markdown integration, streaming, fallbacks and untrusted input", () => {
  it("renders a chart fence inside AgentText while keeping other code blocks and inline code intact", async () => {
    const md = [
      "Comparison:",
      "",
      "```chart",
      JSON.stringify(sampleBar),
      "```",
      "",
      "And code `chart`:",
      "",
      "```js",
      "const x = 1;",
      "```",
    ].join("\n");
    const at = await draw(<AgentText text={md} />);
    expect(at.querySelector(".chart svg")).not.toBeNull();
    expect(at.querySelector(".chart-title")?.textContent).toBe("Nights in March");
    expect(at.querySelector("pre code")?.textContent).toContain("const x = 1;");
    expect(at.textContent).toContain("And code chart:");
  });

  it('says "Drawing a chart" while a chart block is cut off mid-JSON as it streams', async () => {
    const streaming = [
      "Looking at prices:",
      "",
      "```chart",
      '{"type":"bar","title":"Nights in March","x":["Alma","Ri',
    ].join("\n");
    const at = await draw(<AgentText text={streaming} />);
    expect(at.querySelector("[role='status']")?.textContent).toContain("Drawing a chart");
    expect(at.querySelector("svg")).toBeNull();
    expect(at.textContent).not.toContain('"type":"bar"');

    // Even right after the opening fence arrives with no JSON yet.
    const justOpened = await draw(<AgentText text={"```chart"} />);
    expect(justOpened.textContent).toContain("Drawing a chart");

    // Once the closing fence arrives, the chart renders.
    const finished = await draw(
      <AgentText text={`\`\`\`chart\n${JSON.stringify(sampleBar)}\n\`\`\``} />,
    );
    expect(finished.querySelector("svg")).not.toBeNull();
    expect(finished.textContent).not.toContain("Drawing a chart");
  });

  it("shows a fallback table of numbers when valid JSON breaks the Chart shape", async () => {
    const brokenCases = [
      // Unsupported chart type
      {
        type: "pie",
        title: "Budget",
        unit: "$",
        x: ["Rent", "Food"],
        series: [{ name: "Cost", values: [1200, 400] }],
      },
      // Too many series (5 > 4)
      {
        type: "bar",
        title: "Five series",
        x: ["A", "B"],
        series: [1, 2, 3, 4, 5].map((n) => ({ name: `S${n}`, values: [n, n * 2] })),
      },
      // Only 1 x label (min is 2)
      {
        type: "bar",
        title: "Single point",
        x: ["Only"],
        series: [{ name: "Count", values: [42] }],
      },
      // Values length mismatch
      {
        type: "bar",
        title: "Short values",
        x: ["A", "B", "C"],
        series: [{ name: "Count", values: [10, 20] }],
      },
      // Title longer than 120 characters
      {
        type: "bar",
        title: "A".repeat(121),
        x: ["A", "B"],
        series: [{ name: "Count", values: [10, 20] }],
      },
    ];

    for (const bad of brokenCases) {
      const raw = JSON.stringify(bad);
      const parsed = parseChart(raw);
      expect(parsed.ok, bad.title.slice(0, 20)).toBe(false);
      const at = await draw(<AgentText text={`\`\`\`chart\n${raw}\n\`\`\``} />);
      expect(at.querySelector("svg")).toBeNull();
      expect(at.querySelector(".chart-table-wrap table")).not.toBeNull();
    }
  });

  it("shows raw text safely when a finished chart block is unreadable or has no numbers", async () => {
    for (const bad of ["{not valid json", '{"hello":"world"}', "42", '["a","b"]']) {
      const at = await draw(<AgentText text={`\`\`\`chart\n${bad}\n\`\`\``} />);
      expect(at.querySelector("svg")).toBeNull();
      expect(at.querySelector("table")).toBeNull();
      expect(at.querySelector("pre.chart-raw code")?.textContent).toBe(bad);
    }
  });

  it("parser never throws and renders untrusted HTML, links, styles and colours strictly as plain text", async () => {
    const fuzzInputs = [
      "",
      "   ",
      "{",
      "null",
      "true",
      "[]",
      '{"__proto__":{"polluted":true}}',
      JSON.stringify({
        type: "bar",
        title: "Bad unit",
        unit: "1234567890123",
        x: ["A", "B"],
        series: [{ name: "S", values: [1, 2] }],
      }),
      JSON.stringify({
        type: "bar",
        title: "Too many points",
        x: Array.from({ length: 61 }, (_, i) => `P${i}`),
        series: [{ name: "S", values: Array.from({ length: 61 }, (_, i) => i) }],
      }),
      JSON.stringify({
        type: "bar",
        title: "All nulls",
        x: ["A", "B"],
        series: [{ name: "S", values: [null, null] }],
      }),
      JSON.stringify({
        type: "bar",
        title: "String values",
        x: ["A", "B"],
        series: [{ name: "S", values: ["10", "20"] }],
      }),
    ];
    for (const raw of fuzzInputs) {
      expect(() => parseChart(raw)).not.toThrow();
      expect(parseChart(raw).ok, raw.slice(0, 40)).toBe(false);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Untrusted block attempting HTML injection, links, inline styles and custom colours.
    const malicious = JSON.stringify({
      type: "bar",
      title: '<script>alert(1)</script><img src=x onerror="alert(1)">',
      unit: "<b>€</b>",
      color: "#ff0000",
      colors: ["#00ff00", "red"],
      style: "background:red",
      href: "javascript:alert(1)",
      x: ["[click](javascript:alert(1))", "https://evil.test"],
      series: [
        {
          name: '<a href="https://evil.test">Evil</a>',
          color: "#ff0000",
          style: "fill:red",
          values: [10, 20],
        },
      ],
    });
    const parsed = parseChart(malicious);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect("color" in parsed.chart).toBe(false);
      expect("colors" in parsed.chart).toBe(false);
      expect("style" in parsed.chart).toBe(false);
      expect("href" in parsed.chart).toBe(false);
      expect("color" in parsed.chart.series[0]).toBe(false);
    }

    const at = await draw(<ChartBlock raw={malicious} />);
    expect(at.querySelector("script")).toBeNull();
    expect(at.querySelector("img")).toBeNull();
    expect(at.querySelector("a")).toBeNull();
    expect(at.querySelector("b")).toBeNull();
    expect(at.innerHTML).not.toContain("#ff0000");
    expect(at.innerHTML).not.toContain("#00ff00");
    expect(at.innerHTML).not.toContain("background:red");
    expect(at.innerHTML).not.toContain("fill:red");
    // Dangerous markup appears only as literal escaped text.
    expect(at.querySelector(".chart-title")?.textContent).toBe(
      '<script>alert(1)</script><img src=x onerror="alert(1)">',
    );
  });
});
