// Charts rendered from fenced `chart` JSON blocks: our own SVG in React, no chart library.
// Input is untrusted model text: one parser validates every field and strips anything extra.
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "./ui.tsx";

export type ChartType = "bar" | "stacked" | "line";

export type ChartSeries = {
  name: string;
  values: (number | null)[];
};

export type Chart = {
  type: ChartType;
  title: string;
  unit?: string;
  x: string[];
  series: ChartSeries[];
};

export type FallbackNumbers = {
  title?: string;
  unit?: string;
  x: string[];
  series: { name: string; values: (number | null)[] }[];
};

export type ParseResult =
  { ok: true; chart: Chart } | { ok: false; reason: string; fallback?: FallbackNumbers };

/**
 * Four colour-blind-safe series colours with >= 3:1 contrast on both dark (#1a1a1a, #0b0b0b)
 * and light (#ffffff, #f5f5f5) backgrounds; verified numerically in chart.test.tsx.
 */
export const SERIES_COLORS = ["#1d64cc", "#b88100", "#c1335e", "#009a96"] as const;

/** Distinct dash patterns on line charts so series stay separable even without colour. */
export const SERIES_DASHES = [undefined, "6 3", "2 3", "8 3 2 3"] as const;

const CHART_TYPES = new Set<string>(["bar", "stacked", "line"]);
const PREFIX_UNITS = new Set(["$", "€", "£", "¥", "₹"]);
const TIGHT_SUFFIX_UNITS = new Set(["%", "°", "°C", "°F", "‰"]);
const FALLBACK_MAX_SERIES = 20;
const FALLBACK_MAX_ROWS = 200;
const DEFAULT_WIDTH = 560;
const MIN_WIDTH = 240;
const CHART_HEIGHT = 220;
const LABEL_FONT_SIZE = 11;
const X_LABEL_GAP = 8;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collapses line breaks and strips control characters so untrusted labels stay single-line text. */
function cleanText(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    // Line separators become a space; other C0/DEL control characters are dropped.
    if (code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029) {
      out += " ";
    } else if ((code >= 0x00 && code <= 0x1f) || code === 0x7f) {
      // Skip non-printable control characters.
    } else {
      out += raw[i];
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function cleanFloat(n: number): number {
  return normalizeZero(Number(n.toPrecision(10)));
}

/** Extracts a safe plain-text numbers table from JSON that broke the strict Chart shape. */
function extractFallbackNumbers(obj: Record<string, unknown>): FallbackNumbers | undefined {
  const title =
    Object.hasOwn(obj, "title") && typeof obj.title === "string"
      ? cleanText(obj.title).slice(0, 120) || undefined
      : undefined;
  const rawUnit =
    Object.hasOwn(obj, "unit") && typeof obj.unit === "string" ? cleanText(obj.unit) : undefined;
  const unit = rawUnit && rawUnit.length <= 12 ? rawUnit : undefined;

  if (Object.hasOwn(obj, "series") && Array.isArray(obj.series)) {
    const series: { name: string; values: (number | null)[] }[] = [];
    for (const item of obj.series.slice(0, FALLBACK_MAX_SERIES)) {
      if (!isPlainObject(item) || !Object.hasOwn(item, "values") || !Array.isArray(item.values)) {
        continue;
      }
      const values = item.values
        .slice(0, FALLBACK_MAX_ROWS)
        .map((v) => (typeof v === "number" && Number.isFinite(v) ? normalizeZero(v) : null));
      if (!values.some((v) => v !== null)) continue;
      const rawName =
        Object.hasOwn(item, "name") && typeof item.name === "string" ? cleanText(item.name) : "";
      series.push({
        name: (rawName || `Series ${series.length + 1}`).slice(0, 120),
        values,
      });
    }
    if (series.length > 0) {
      const rawX = Object.hasOwn(obj, "x") && Array.isArray(obj.x) ? obj.x : [];
      const rowCount = Math.min(
        FALLBACK_MAX_ROWS,
        Math.max(rawX.length, ...series.map((s) => s.values.length)),
      );
      const x = Array.from({ length: rowCount }, (_, i) => {
        const entry = rawX[i];
        const cleaned = typeof entry === "string" ? cleanText(entry) : "";
        return cleaned || String(i + 1);
      });
      for (const s of series) {
        while (s.values.length < rowCount) s.values.push(null);
      }
      return { title, unit, x, series };
    }
  }

  // Also salvage simple flat numeric maps like {"Alma": 140, "Rio": 165}.
  const entries = Object.entries(obj).filter(
    ([k, v]) =>
      k !== "__proto__" &&
      k !== "constructor" &&
      k !== "prototype" &&
      typeof v === "number" &&
      Number.isFinite(v),
  );
  if (entries.length > 0) {
    const capped = entries.slice(0, FALLBACK_MAX_ROWS);
    return {
      title,
      unit,
      x: capped.map(([k]) => cleanText(k) || k),
      series: [{ name: "Value", values: capped.map(([, v]) => normalizeZero(v as number)) }],
    };
  }
  return undefined;
}

/**
 * Validates untrusted JSON text from a model against the Chart shape. Never throws, drops all
 * unrecognized keys (colours, styles, links, prototype keys), and extracts fallback numbers if valid.
 */
export function parseChart(raw: string): ParseResult {
  if (typeof raw !== "string") return { ok: false, reason: "not text" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "invalid JSON" };
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: "not an object" };

  const fallback = extractFallbackNumbers(parsed);
  const fail = (reason: string): ParseResult => ({ ok: false, reason, fallback });

  if (!Object.hasOwn(parsed, "type") || typeof parsed.type !== "string") {
    return fail("missing type");
  }
  if (!CHART_TYPES.has(parsed.type)) return fail("unsupported type");
  const type = parsed.type as ChartType;

  if (!Object.hasOwn(parsed, "title") || typeof parsed.title !== "string") {
    return fail("missing title");
  }
  if (parsed.title.length > 120) return fail("title too long");
  const title = cleanText(parsed.title);
  if (title.length === 0) return fail("empty title");

  let unit: string | undefined;
  if (Object.hasOwn(parsed, "unit") && parsed.unit !== undefined) {
    if (typeof parsed.unit !== "string") return fail("invalid unit");
    if (parsed.unit.length > 12) return fail("unit too long");
    const cleanedUnit = cleanText(parsed.unit);
    if (cleanedUnit.length > 0) unit = cleanedUnit;
  }

  if (!Object.hasOwn(parsed, "x") || !Array.isArray(parsed.x)) return fail("missing x");
  if (parsed.x.length < 2 || parsed.x.length > 60) return fail("x out of range");
  const x: string[] = [];
  for (const label of parsed.x) {
    if (typeof label !== "string") return fail("non-string x label");
    const cleaned = cleanText(label);
    if (cleaned.length === 0) return fail("empty x label");
    x.push(cleaned);
  }

  if (!Object.hasOwn(parsed, "series") || !Array.isArray(parsed.series)) {
    return fail("missing series");
  }
  if (parsed.series.length < 1 || parsed.series.length > 4) return fail("series out of range");

  const series: ChartSeries[] = [];
  let hasNumber = false;
  for (const item of parsed.series) {
    if (!isPlainObject(item)) return fail("invalid series entry");
    if (!Object.hasOwn(item, "name") || typeof item.name !== "string") {
      return fail("missing series name");
    }
    const name = cleanText(item.name);
    if (name.length === 0) return fail("empty series name");
    if (!Object.hasOwn(item, "values") || !Array.isArray(item.values)) {
      return fail("missing series values");
    }
    if (item.values.length !== x.length) return fail("values length mismatch");

    const values: (number | null)[] = [];
    for (const v of item.values) {
      if (v === null) {
        values.push(null);
      } else if (typeof v === "number" && Number.isFinite(v)) {
        hasNumber = true;
        values.push(normalizeZero(v));
      } else {
        return fail("invalid value");
      }
    }
    series.push({ name, values });
  }

  if (!hasNumber) return fail("no numeric values");

  const chart: Chart = unit ? { type, title, unit, x, series } : { type, title, x, series };
  return { ok: true, chart };
}

/** Formats a finite number with thousands separators, preserving small decimals, and attaches unit. */
export function formatNumber(value: number, unit?: string): string {
  const n = normalizeZero(value);
  const neg = n < 0;
  const abs = Math.abs(n);
  let digits: string;
  if (abs === 0) {
    digits = "0";
  } else if (abs >= 1e15) {
    digits = abs.toExponential(2).replace(/\.?0+e/, "e");
  } else if (abs >= 1) {
    digits = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(abs);
  } else if (abs >= 1e-6) {
    const places = Math.min(10, Math.max(4, -Math.floor(Math.log10(abs)) + 3));
    digits = new Intl.NumberFormat("en-US", { maximumFractionDigits: places }).format(abs);
  } else {
    digits = abs.toExponential(2).replace(/\.?0+e/, "e");
  }

  const sign = neg ? "-" : "";
  if (!unit) return `${sign}${digits}`;
  if (PREFIX_UNITS.has(unit)) return `${sign}${unit}${digits}`;
  if (TIGHT_SUFFIX_UNITS.has(unit)) return `${sign}${digits}${unit}`;
  return `${sign}${digits} ${unit}`;
}

/** Formats a Y-axis tick, keeping thousands separators below 1e9 and compacting huge values. */
function formatTick(value: number, unit?: string): string {
  const abs = Math.abs(value);
  if (abs >= 1e9 && abs < 1e15) {
    const compact = new Intl.NumberFormat("en-US", {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(abs);
    const sign = value < 0 ? "-" : "";
    if (!unit) return `${sign}${compact}`;
    if (PREFIX_UNITS.has(unit)) return `${sign}${unit}${compact}`;
    if (TIGHT_SUFFIX_UNITS.has(unit)) return `${sign}${compact}${unit}`;
    return `${sign}${compact} ${unit}`;
  }
  return formatNumber(value, unit);
}

/** Conservative deterministic text-width estimate in px so labels never overlap at any width. */
function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp > 0x2e7f) {
      // Emoji, CJK and wide symbols.
      units += 1.1;
    } else if ("WM@%".includes(ch)) {
      units += 0.94;
    } else if ("il1.,:;|!'` ".includes(ch)) {
      units += 0.38;
    } else if (ch >= "A" && ch <= "Z") {
      units += 0.72;
    } else if (ch === "m" || ch === "w") {
      units += 0.84;
    } else {
      units += 0.62;
    }
  }
  return units * fontSize * 1.06;
}

/** Truncates text to fit within `maxPx` on whole code points so emoji pairs are never split. */
function truncateToWidth(text: string, maxPx: number, fontSize: number): string {
  if (estimateTextWidth(text, fontSize) <= maxPx) return text;
  const chars = Array.from(text);
  const ellipsis = "…";
  const ellipsisW = estimateTextWidth(ellipsis, fontSize);
  let out = "";
  for (const ch of chars) {
    const next = out + ch;
    if (estimateTextWidth(next, fontSize) + ellipsisW > maxPx) break;
    out = next;
  }
  return out ? `${out}${ellipsis}` : ellipsis;
}

function niceScale(
  rawMin: number,
  rawMax: number,
  includeZero: boolean,
): { domainMin: number; domainMax: number; ticks: number[] } {
  let min = includeZero ? Math.min(0, rawMin) : rawMin;
  let max = includeZero ? Math.max(0, rawMax) : rawMax;

  if (min === max) {
    if (min === 0) return { domainMin: 0, domainMax: 1, ticks: [0, 1] };
    if (min > 0) {
      min = 0;
      max = max * 1.2;
    } else {
      min = min * 1.2;
      max = 0;
    }
  }

  const multipliers = [1, 2, 2.5, 5, 10];
  const span = max - min;
  const rough = span / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));

  // Step upward until tick count stays quiet (<= 6 gridlines).
  for (let exp = 0; exp < 3; exp++) {
    const scale = mag * 10 ** exp;
    for (const m of multipliers) {
      const step = m * scale;
      if (step < rough * 0.999) continue;
      let start = Math.floor(min / step) * step;
      let end = Math.ceil(max / step) * step;
      if (includeZero) {
        start = Math.min(0, start);
        end = Math.max(0, end);
      }
      const lo = Math.round(start / step);
      const hi = Math.round(end / step);
      if (hi - lo <= 5) {
        const ticks: number[] = [];
        for (let i = lo; i <= hi; i++) ticks.push(cleanFloat(i * step));
        return { domainMin: ticks[0], domainMax: ticks[ticks.length - 1], ticks };
      }
    }
  }

  return { domainMin: min, domainMax: max, ticks: [cleanFloat(min), cleanFloat(max)] };
}

export type YTick = { value: number; text: string; y: number; isZero: boolean };
export type XTick = {
  index: number;
  label: string;
  fullLabel: string;
  x: number;
  left: number;
  right: number;
};
export type BarMark = {
  seriesIndex: number;
  pointIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  value: number;
};
export type LinePoint = { index: number; x: number; y: number; value: number };
export type LineSeriesLayout = {
  seriesIndex: number;
  segments: { d: string; points: LinePoint[] }[];
  isolated: LinePoint[];
  points: (LinePoint | null)[];
};
export type HitColumn = { index: number; x: number; width: number; cx: number };

export type ChartLayout = {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  plotWidth: number;
  plotHeight: number;
  domainMin: number;
  domainMax: number;
  ticks: number[];
  yTicks: YTick[];
  unitOnHeader: boolean;
  zeroY: number;
  xTicks: XTick[];
  columns: HitColumn[];
  bars: BarMark[];
  lines: LineSeriesLayout[];
};

/** Pure SVG layout computation for bar, stacked and line charts at any container width. */
export function computeLayout(chart: Chart, rawWidth = DEFAULT_WIDTH): ChartLayout {
  const width = Math.max(MIN_WIDTH, Math.round(rawWidth));
  const height = CHART_HEIGHT;
  const pointCount = chart.x.length;
  const seriesCount = chart.series.length;
  const unit = chart.unit ? cleanText(chart.unit) : undefined;
  const labels = chart.x.map(cleanText);

  let rawMin = Number.POSITIVE_INFINITY;
  let rawMax = Number.NEGATIVE_INFINITY;
  if (chart.type === "stacked") {
    for (let i = 0; i < pointCount; i++) {
      let pos = 0;
      let neg = 0;
      for (const s of chart.series) {
        const v = s.values[i];
        if (v === null) continue;
        if (v >= 0) pos += v;
        else neg += v;
      }
      rawMax = Math.max(rawMax, pos);
      rawMin = Math.min(rawMin, neg);
    }
  } else {
    for (const s of chart.series) {
      for (const v of s.values) {
        if (v === null) continue;
        rawMin = Math.min(rawMin, v);
        rawMax = Math.max(rawMax, v);
      }
    }
  }
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
    rawMin = 0;
    rawMax = 0;
  }

  // Bars always anchor at zero; line charts start at zero when data is near zero.
  const includeZero =
    chart.type !== "line" ||
    (rawMin >= 0 && rawMin <= rawMax * 0.25) ||
    (rawMax <= 0 && rawMax >= rawMin * 0.25);
  const { domainMin, domainMax, ticks } = niceScale(rawMin, rawMax, includeZero);

  // Put unit on ticks unless repeating a long unit would squeeze narrow widths.
  const ticksWithUnit = ticks.map((v) => formatTick(v, unit));
  const maxUnitTickW = Math.max(...ticksWithUnit.map((t) => estimateTextWidth(t, LABEL_FONT_SIZE)));
  const unitOnHeader = Boolean(unit && maxUnitTickW > width * 0.34);
  const tickStrings = unitOnHeader ? ticks.map((v) => formatTick(v)) : ticksWithUnit;
  const maxTickW = Math.max(...tickStrings.map((t) => estimateTextWidth(t, LABEL_FONT_SIZE)));

  const marginTop = unitOnHeader ? 24 : 12;
  const marginRight = 12;
  const marginBottom = 26;
  const marginLeft = Math.ceil(Math.min(width * 0.4, Math.max(36, maxTickW + 10)));
  const plotWidth = Math.max(80, width - marginLeft - marginRight);
  const plotHeight = height - marginTop - marginBottom;

  const span = domainMax - domainMin || 1;
  const yOf = (value: number) => marginTop + ((domainMax - value) / span) * plotHeight;
  const zeroY = yOf(Math.min(domainMax, Math.max(domainMin, 0)));

  const yTicks: YTick[] = ticks.map((value, i) => ({
    value,
    text: tickStrings[i],
    y: yOf(value),
    isZero: value === 0,
  }));

  // Interactive column geometry.
  const columns: HitColumn[] = [];
  if (chart.type === "line") {
    const pad = pointCount <= 8 ? Math.min(18, plotWidth / (pointCount * 2)) : 6;
    const inner = Math.max(1, plotWidth - pad * 2);
    const centers = Array.from(
      { length: pointCount },
      (_, i) => marginLeft + pad + (pointCount > 1 ? (i / (pointCount - 1)) * inner : inner / 2),
    );
    for (let i = 0; i < pointCount; i++) {
      const left = i === 0 ? marginLeft : (centers[i - 1] + centers[i]) / 2;
      const right =
        i === pointCount - 1 ? marginLeft + plotWidth : (centers[i] + centers[i + 1]) / 2;
      columns.push({ index: i, x: left, width: Math.max(1, right - left), cx: centers[i] });
    }
  } else {
    const slot = plotWidth / pointCount;
    for (let i = 0; i < pointCount; i++) {
      const x = marginLeft + i * slot;
      columns.push({ index: i, x, width: slot, cx: x + slot / 2 });
    }
  }

  // Non-overlapping X-axis labels guaranteed at 320 px and above.
  const maxCandidateCount = Math.max(2, Math.floor(plotWidth / 52));
  const stride = pointCount <= maxCandidateCount ? 1 : Math.ceil(pointCount / maxCandidateCount);
  const candidates: number[] = [];
  for (let i = 0; i < pointCount; i += stride) candidates.push(i);
  if (candidates[candidates.length - 1] !== pointCount - 1) candidates.push(pointCount - 1);

  let minCenterSpacing = plotWidth;
  for (let k = 1; k < candidates.length; k++) {
    const dist = columns[candidates[k]].cx - columns[candidates[k - 1]].cx;
    if (dist < minCenterSpacing) minCenterSpacing = dist;
  }
  const maxLabelPx = Math.max(
    24,
    Math.min(
      minCenterSpacing - X_LABEL_GAP,
      (plotWidth - X_LABEL_GAP * Math.max(0, candidates.length - 1)) / candidates.length,
    ),
  );
  const xTicks: XTick[] = [];
  for (const idx of candidates) {
    const fullLabel = labels[idx];
    const label = truncateToWidth(fullLabel, maxLabelPx, LABEL_FONT_SIZE);
    const w = estimateTextWidth(label, LABEL_FONT_SIZE);
    const cx = columns[idx].cx;
    const tx = Math.max(2 + w / 2, Math.min(width - 2 - w / 2, cx));
    const left = tx - w / 2;
    const right = tx + w / 2;
    const prev = xTicks[xTicks.length - 1];
    if (prev && left < prev.right + X_LABEL_GAP) continue;
    xTicks.push({ index: idx, label, fullLabel, x: tx, left, right });
  }

  // Marks for bar, stacked and line.
  const bars: BarMark[] = [];
  const lines: LineSeriesLayout[] = [];

  if (chart.type === "bar") {
    const slot = plotWidth / pointCount;
    const innerGap = slot > 16 ? 2 : slot > 8 ? 1 : 0;
    const maxGroup = Math.min(slot * 0.85, seriesCount * 24 + (seriesCount - 1) * innerGap);
    const available = Math.max(0.5, maxGroup - innerGap * Math.max(0, seriesCount - 1));
    const barW = Math.min(20, available / seriesCount);
    const totalW = barW * seriesCount + innerGap * Math.max(0, seriesCount - 1);

    for (let i = 0; i < pointCount; i++) {
      const startX = columns[i].cx - totalW / 2;
      for (let s = 0; s < seriesCount; s++) {
        const v = chart.series[s].values[i];
        if (v === null) continue;
        const x = startX + s * (barW + innerGap);
        const targetY = yOf(v);
        let y = Math.min(zeroY, targetY);
        let barH = Math.abs(targetY - zeroY);
        // Keep tiny non-zero values (e.g. 0.0003 next to 4,000,000) visible as a thin sliver.
        if (v !== 0 && barH < 2) {
          barH = 2;
          y = v > 0 ? Math.max(marginTop, zeroY - 2) : Math.min(marginTop + plotHeight - 2, zeroY);
        }
        bars.push({ seriesIndex: s, pointIndex: i, x, y, width: barW, height: barH, value: v });
      }
    }
  } else if (chart.type === "stacked") {
    const slot = plotWidth / pointCount;
    const barW = Math.max(2, Math.min(24, slot * 0.64));
    for (let i = 0; i < pointCount; i++) {
      const x = columns[i].cx - barW / 2;
      let posAcc = 0;
      let negAcc = 0;
      for (let s = 0; s < seriesCount; s++) {
        const v = chart.series[s].values[i];
        if (v === null) continue;
        let y: number;
        let barH: number;
        if (v >= 0) {
          const y0 = yOf(posAcc);
          const y1 = yOf(posAcc + v);
          posAcc += v;
          y = y1;
          barH = Math.abs(y0 - y1);
          if (v > 0 && barH < 1.5) {
            barH = 1.5;
            y = Math.max(marginTop, y0 - 1.5);
          }
        } else {
          const y0 = yOf(negAcc);
          const y1 = yOf(negAcc + v);
          negAcc += v;
          y = y0;
          barH = Math.abs(y1 - y0);
          if (barH < 1.5) {
            barH = 1.5;
            y = Math.min(marginTop + plotHeight - 1.5, y0);
          }
        }
        bars.push({ seriesIndex: s, pointIndex: i, x, y, width: barW, height: barH, value: v });
      }
    }
  } else {
    for (let s = 0; s < seriesCount; s++) {
      const segments: { d: string; points: LinePoint[] }[] = [];
      const isolated: LinePoint[] = [];
      const points: (LinePoint | null)[] = [];
      let current: LinePoint[] = [];

      const flush = () => {
        if (current.length >= 2) {
          const d = current
            .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(2)},${p.y.toFixed(2)}`)
            .join(" ");
          segments.push({ d, points: current });
        } else if (current.length === 1) {
          isolated.push(current[0]);
        }
        current = [];
      };

      for (let i = 0; i < pointCount; i++) {
        const v = chart.series[s].values[i];
        if (v === null) {
          flush();
          points.push(null);
        } else {
          const pt: LinePoint = { index: i, x: columns[i].cx, y: yOf(v), value: v };
          current.push(pt);
          points.push(pt);
        }
      }
      flush();
      lines.push({ seriesIndex: s, segments, isolated, points });
    }
  }

  return {
    width,
    height,
    marginTop,
    marginRight,
    marginBottom,
    marginLeft,
    plotWidth,
    plotHeight,
    domainMin,
    domainMax,
    ticks,
    yTicks,
    unitOnHeader,
    zeroY,
    xTicks,
    columns,
    bars,
    lines,
  };
}

function seriesVar(index: number): string {
  const safe = index % SERIES_COLORS.length;
  return `var(--chart-${safe + 1}, ${SERIES_COLORS[safe]})`;
}

function pointLabel(chart: Chart, index: number): string {
  const xLabel = cleanText(chart.x[index]);
  const unit = chart.unit ? cleanText(chart.unit) : undefined;
  const parts = chart.series.map((s) => {
    const v = s.values[index];
    const formatted = v === null ? "no value" : formatNumber(v, unit);
    return `${cleanText(s.name)}: ${formatted}`;
  });
  return `${xLabel} — ${parts.join(", ")}`;
}

function NumbersTable(props: {
  title?: string;
  unit?: string;
  x: readonly string[];
  series: readonly { name: string; values: readonly (number | null)[] }[];
  hidden?: boolean;
}) {
  const table = (
    <table className="chart-table">
      {props.title && <caption className="sr-only">{props.title}</caption>}
      <thead>
        <tr>
          <th scope="col">
            <span className="sr-only">Category</span>
          </th>
          {props.series.map((s, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two series could share a label in fallback data.
            <th key={idx} scope="col">
              {cleanText(s.name)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.x.map((label, rowIdx) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: duplicate x labels can occur across points.
          <tr key={rowIdx}>
            <th scope="row">{cleanText(label)}</th>
            {props.series.map((s, colIdx) => {
              const v = s.values[rowIdx] ?? null;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: column position matches series index.
                <td key={colIdx}>
                  {v === null ? (
                    <span role="img" aria-label="no value">
                      —
                    </span>
                  ) : (
                    formatNumber(v, props.unit)
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
  if (props.hidden) return <div className="sr-only">{table}</div>;
  return <div className="chart-table-wrap">{table}</div>;
}

/** Renders a validated Chart as an accessible SVG with hover/focus readouts and a numbers table. */
export function ChartView({ chart, width }: { chart: Chart; width?: number }) {
  const titleId = useId();
  const plotRef = useRef<HTMLDivElement>(null);
  const hitRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [measured, setMeasured] = useState(width ?? DEFAULT_WIDTH);
  const [showTable, setShowTable] = useState(false);
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [tabStop, setTabStop] = useState(0);

  useEffect(() => {
    if (width !== undefined) {
      setMeasured(width);
      return;
    }
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setMeasured(w);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [width]);

  const title = cleanText(chart.title);
  const unit = chart.unit ? cleanText(chart.unit) : undefined;
  const layout = computeLayout(chart, width ?? measured);
  const active = hovered ?? focused;
  const pointCount = chart.x.length;

  const moveFocus = (next: number) => {
    const clamped = Math.max(0, Math.min(pointCount - 1, next));
    setTabStop(clamped);
    setFocused(clamped);
    hitRefs.current[clamped]?.focus();
  };

  const onPointKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(index + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveFocus(0);
    } else if (event.key === "End") {
      event.preventDefault();
      moveFocus(pointCount - 1);
    } else if (event.key === "Escape") {
      setHovered(null);
      setFocused(null);
    }
  };

  return (
    <figure className="chart" aria-labelledby={titleId}>
      <div className="chart-head">
        <figcaption id={titleId} className="chart-title">
          {title}
        </figcaption>
        <Button small className="chart-toggle" onClick={() => setShowTable((prev) => !prev)}>
          {showTable ? "Show the chart" : "Show the numbers"}
        </Button>
      </div>

      {!showTable && chart.series.length >= 2 && (
        <ul className="chart-legend" aria-label="Series">
          {chart.series.map((s, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: series order is fixed for the chart.
            <li key={idx}>
              {chart.type === "line" ? (
                <svg className="chart-swatch-line" width="14" height="10" aria-hidden="true">
                  <line
                    x1="0"
                    y1="5"
                    x2="14"
                    y2="5"
                    stroke={seriesVar(idx)}
                    strokeWidth="2"
                    strokeDasharray={SERIES_DASHES[idx]}
                  />
                </svg>
              ) : (
                <span className="chart-swatch" data-series={idx} aria-hidden="true" />
              )}
              <span className="chart-legend-name">{cleanText(s.name)}</span>
            </li>
          ))}
        </ul>
      )}

      {!showTable && (
        <>
          <div className="chart-readout" aria-live="polite">
            {active !== null ? (
              <>
                <span className="chart-readout-x">{cleanText(chart.x[active])}</span>
                <span className="chart-readout-items">
                  {chart.series.map((s, idx) => {
                    const v = s.values[active];
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: series order matches chart.series.
                      <span key={idx} className="chart-readout-item">
                        <span className="chart-swatch" data-series={idx} aria-hidden="true" />
                        {chart.series.length >= 2 && (
                          <span className="chart-readout-name">{cleanText(s.name)}</span>
                        )}
                        <span className="chart-readout-val">
                          {v === null ? "—" : formatNumber(v, unit)}
                        </span>
                      </span>
                    );
                  })}
                </span>
              </>
            ) : (
              <span className="chart-readout-empty">&nbsp;</span>
            )}
          </div>

          <div className="chart-plot" ref={plotRef}>
            <svg
              className="chart-svg"
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              aria-hidden="true"
            >
              {layout.unitOnHeader && unit && (
                <text
                  x={layout.marginLeft}
                  y={12}
                  textAnchor="start"
                  fill="var(--ink-muted)"
                  className="chart-axis-text"
                >
                  {unit}
                </text>
              )}

              {layout.yTicks.map((tick) => (
                <g key={tick.value}>
                  <line
                    data-grid="true"
                    x1={layout.marginLeft}
                    y1={tick.y}
                    x2={layout.marginLeft + layout.plotWidth}
                    y2={tick.y}
                    className={tick.isZero ? "chart-zero" : "chart-grid"}
                  />
                  <text
                    data-axis="y"
                    x={layout.marginLeft - 6}
                    y={tick.y + 3.5}
                    textAnchor="end"
                    fill="var(--ink-muted)"
                    className="chart-axis-text"
                  >
                    {tick.text}
                  </text>
                </g>
              ))}

              {active !== null && layout.columns[active] && (
                <line
                  data-guide="true"
                  x1={layout.columns[active].cx}
                  y1={layout.marginTop}
                  x2={layout.columns[active].cx}
                  y2={layout.marginTop + layout.plotHeight}
                  className="chart-guide"
                />
              )}

              {layout.bars.map((bar) => (
                <rect
                  key={`${bar.seriesIndex}-${bar.pointIndex}`}
                  data-mark="bar"
                  data-series={bar.seriesIndex}
                  x={bar.x}
                  y={bar.y}
                  width={bar.width}
                  height={bar.height}
                  rx={Math.min(2, bar.width / 2, bar.height / 2)}
                  fill={seriesVar(bar.seriesIndex)}
                  opacity={active !== null && active !== bar.pointIndex ? 0.55 : 1}
                />
              ))}

              {layout.lines.map((line) => (
                <g key={line.seriesIndex}>
                  {line.segments.map((seg, segIdx) => (
                    <path
                      // biome-ignore lint/suspicious/noArrayIndexKey: segment index within one series.
                      key={segIdx}
                      data-mark="line"
                      data-series={line.seriesIndex}
                      d={seg.d}
                      fill="none"
                      stroke={seriesVar(line.seriesIndex)}
                      strokeWidth={1.75}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={SERIES_DASHES[line.seriesIndex]}
                    />
                  ))}
                  {line.isolated.map((pt) => (
                    <circle
                      key={`iso-${pt.index}`}
                      data-mark="isolated"
                      cx={pt.x}
                      cy={pt.y}
                      r={2.5}
                      fill={seriesVar(line.seriesIndex)}
                    />
                  ))}
                  {active !== null && line.points[active] && (
                    <circle
                      data-mark="active"
                      cx={line.points[active].x}
                      cy={line.points[active].y}
                      r={3.5}
                      fill={seriesVar(line.seriesIndex)}
                      stroke="var(--card)"
                      strokeWidth={1.5}
                    />
                  )}
                </g>
              ))}

              {layout.xTicks.map((tick) => (
                <text
                  key={tick.index}
                  data-axis="x"
                  x={tick.x}
                  y={layout.height - 6}
                  textAnchor="middle"
                  fill="var(--ink-muted)"
                  className="chart-axis-text"
                >
                  {tick.label}
                </text>
              ))}
            </svg>

            {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for fields, not chart points. */}
            <div
              className="chart-hits"
              role="group"
              aria-label={`${title} values`}
              onMouseLeave={() => setHovered(null)}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setFocused(null);
                }
              }}
            >
              {layout.columns.map((col) => (
                <button
                  key={col.index}
                  ref={(el) => {
                    hitRefs.current[col.index] = el;
                  }}
                  type="button"
                  className="chart-hit"
                  tabIndex={col.index === tabStop ? 0 : -1}
                  aria-label={pointLabel(chart, col.index)}
                  style={{
                    left: `${(col.x / layout.width) * 100}%`,
                    width: `${(col.width / layout.width) * 100}%`,
                    top: `${(layout.marginTop / layout.height) * 100}%`,
                    height: `${(layout.plotHeight / layout.height) * 100}%`,
                  }}
                  onMouseEnter={() => setHovered(col.index)}
                  onClick={() => {
                    setTabStop(col.index);
                    setFocused(col.index);
                  }}
                  onFocus={() => {
                    setTabStop(col.index);
                    setFocused(col.index);
                  }}
                  onKeyDown={(event) => onPointKeyDown(col.index, event)}
                />
              ))}
            </div>
          </div>
        </>
      )}

      <NumbersTable
        title={title}
        unit={unit}
        x={chart.x}
        series={chart.series}
        hidden={!showTable}
      />
    </figure>
  );
}

/**
 * Entry point for a fenced `chart` block: shows "Drawing a chart" while streaming, a validated SVG
 * chart when valid, a fallback numbers table when shape fails with numbers, or safe plain text.
 */
export function ChartBlock({
  raw,
  streaming = false,
  width,
}: {
  raw: string;
  streaming?: boolean;
  width?: number;
}) {
  const titleId = useId();
  if (streaming) {
    return (
      <div className="chart chart-drawing" role="status">
        <p className="loading" data-text="Drawing a chart">
          Drawing a chart
        </p>
      </div>
    );
  }

  const parsed = parseChart(raw);
  if (parsed.ok) return <ChartView chart={parsed.chart} width={width} />;

  if (parsed.fallback) {
    return (
      <figure className="chart" aria-labelledby={parsed.fallback.title ? titleId : undefined}>
        {parsed.fallback.title && (
          <div className="chart-head">
            <figcaption id={titleId} className="chart-title">
              {parsed.fallback.title}
            </figcaption>
          </div>
        )}
        <NumbersTable
          title={parsed.fallback.title}
          unit={parsed.fallback.unit}
          x={parsed.fallback.x}
          series={parsed.fallback.series}
        />
      </figure>
    );
  }

  return (
    <pre className="chart-raw">
      <code>{raw}</code>
    </pre>
  );
}
