// Where everything in the window stands. The outlines and the numbers are those of the drawings, copied from
// their markup; under 900 the drawings end, and what must hold there is said here.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { type Ask, hasSideRoom, type Plan, planOf, type Rect, roomOf, useEdges } from "./room.ts";

const plan = (w: number, h: number, ask: Partial<Ask> = {}) =>
  planOf({ room: roomOf(w, h), kind: "chat", side: true, box: { h: 56 }, ...ask });
const main = { count: 1, open: 0, slim: true };
const second = { count: 2, open: 1 };

describe("as drawn", () => {
  it("the main chat: its tab is a part of the page, which is cut out around the message box", () => {
    const { page, outline, box, column, end, strip } = plan(1280, 820, { tabs: main });
    expect(outline.page).toBe(
      "M244.0 48.0 Q244 48 244.0 48.0 L244.0 48.0 Q244 48 244.0 48.0 L244.0 26.0 Q244 8 262.0 8.0 L380.0 8.0 Q392 8 398.2 18.3 L409.8 37.7 Q416 48 428.0 48.0 L1206.0 48.0 Q1224 48 1224.0 66.0 L1224.0 794.0 Q1224 812 1206.0 812.0 L262.0 812.0 Q244 812 244.0 794.0 ZM390 740A32 32 0 0 0 358 772V772A32 32 0 0 0 390 804H1078A32 32 0 0 0 1110 772V772A32 32 0 0 0 1078 740Z",
    );
    expect(page).toEqual({ x: 244, y: 48, w: 980, h: 764 });
    expect(box).toEqual({ x: 362, y: 744, w: 744, h: 56, r: 28 });
    expect([column, end, strip?.plusX]).toEqual([{ x: 374, w: 720 }, 720, 422]);
  });

  it("a second chat, and the files beside it", () => {
    const { outline, tool, side, strip, share } = plan(1280, 820, {
      tabs: second,
      tool: { row: 4, wide: false },
    });
    expect(side).toBe(false);
    expect(outline.back[0]).toContain(
      "M120.0 52.0 Q120 52 120.0 52.0 L138.3 21.4 Q144 12 155.0 12.0 L247.0 12.0 Q258 12 263.7 21.4 L282.0 52.0 Q282 52 282.0 52.0 Z",
    );
    expect(outline.page).toContain("M8.0 66.0 Q8 48 26.0 48.0 L250.0 48.0 Q262 48 268.2 37.7");
    expect(outline.tool).toContain("M548.0 26.0 Q548 8 566.0 8.0 L1206.0 8.0 Q1224 8 1224.0 26.0");
    expect(tool?.bar).toEqual({ x: 562, y: 8, w: 648, h: 40 });
    expect(tool?.view(true)).toEqual({ x: 556, y: 52, w: 660, h: 684 });
    expect(tool?.foot).toMatchObject({ x: 566, w: 642 });
    expect([strip?.plusX, share]).toEqual([506, 44]);
  });

  it("the agent's own page, whose sheet reaches to their stamp", () => {
    const { outline } = plan(1280, 820, { tabs: main, tool: { row: 0, wide: false } });
    expect(outline.tool).toBe(
      "M548.0 26.0 Q548 8 566.0 8.0 L1184.0 8.0 Q1184 8 1184.0 8.0 L1204.0 8.0 Q1204 8 1204.0 8.0 L1258.0 8.0 Q1276 8 1276.0 26.0 L1276.0 38.0 Q1276 54 1260.6 58.2 L1235.6 64.9 Q1224 68 1224.0 80.0 L1224.0 794.0 Q1224 812 1206.0 812.0 L566.0 812.0 Q548 812 548.0 794.0 Z",
    );
  });

  it("a page that fills the window, with the message box in its foot", () => {
    const { outline, box, tool } = plan(1280, 820, { tool: { row: 2, wide: true } });
    expect(outline.page).toBeUndefined();
    expect(outline.tool).toContain("ZM48 740A32 32 0 0 0 16 772V772");
    expect(box).toMatchObject({ x: 20, w: 640 });
    expect(tool?.bar).toMatchObject({ x: 124, w: 1086 });
    expect(tool?.view(true)).toEqual({ x: 16, y: 52, w: 1200, h: 680 });
  });

  it("Home, and with its cards beside it", () => {
    const home = plan(1280, 820, { kind: "home", side: false, box: { h: 64 } });
    expect(home.box).toEqual({ x: 300, y: 510, w: 680, h: 64, r: 32 });
    expect(home.desk?.words).toMatchObject({ x: 310, w: 660, bottom: 346, size: 40 });
    const open = plan(1280, 820, {
      ...{ kind: "home", side: false, box: { h: 64 } },
      desk: { beside: "cards", cards: 6 },
    });
    expect(open.box?.x).toBe(100);
    expect(open.desk?.cards[0]).toEqual({ x: 836, y: 148, w: 344, h: 176 });
    expect(open.desk?.cards[1]).toMatchObject({ x: 836, y: 332, h: 64 });
  });

  it("room for the sidebar, which Home asks more for and a tool most", () => {
    const has = (w: number, more: Partial<Ask> = {}) =>
      hasSideRoom({ room: roomOf(w, 820), kind: "chat", ...more });
    const tool = { row: 2, wide: false };
    expect([has(899), has(900)]).toEqual([false, true]);
    expect([has(1119, { kind: "home" }), has(1120, { kind: "home" })]).toEqual([false, true]);
    expect([has(999, { kind: "inbox" }), has(1000, { kind: "inbox" })]).toEqual([false, true]);
    expect([has(1559, { tool }), has(1560, { tool })]).toEqual([false, true]);
    expect([has(1207, { tool, sideToo: true }), has(1208, { tool, sideToo: true })]).toEqual([
      ...[false, true],
    ]);
  });
});

const inside = (inner: Rect, w: number, h: number) =>
  inner.x >= 0 && inner.y >= 0 && inner.x + inner.w <= w && inner.y + inner.h <= h;
const apart = (a: Rect, b: Rect) =>
  a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

describe("at every size from the least window to a very large one", () => {
  const sizes: [number, number][] = [];
  for (const h of [480, 640, 820, 1440])
    for (let w = 380; w <= 2560; w += w < 1700 ? 7 : 53) sizes.push([w, h]);
  const each = (ask: Partial<Ask>, holds: (now: Plan, w: number, h: number) => void) => {
    for (const [w, h] of sizes) holds(plan(w, h, ask), w, h);
  };

  it.each([
    ["alone", undefined],
    ["with a tool", { row: 0, wide: false }],
    ["with a tool that fills the window", { row: 3, wide: true }],
  ])("the chat %s has everything in the window, and nothing on the other", (_, tool) => {
    each({ tool, tabs: { count: 9, open: 4 }, box: { h: 120, above: 60 } }, (now, w, h) => {
      const at = `${w}x${h}`;
      const { box, tool, strip, column, page, end } = now;
      if (!box) throw new Error("no box");
      expect(inside(box, w, h), at).toBe(true);
      expect(box.w, at).toBeGreaterThanOrEqual(300);
      if (!tool?.wide) {
        expect(column.w, at).toBeGreaterThanOrEqual(320);
        expect(column.x >= page.x && column.x + column.w <= page.x + page.w, at).toBe(true);
        expect(end, at).toBeGreaterThan(48 + 100);
      }
      if (tool) {
        const [view, foot] = [tool.view(true), tool.foot];
        for (const part of [tool, tool.bar, view, foot]) expect(inside(part, w, h), at).toBe(true);
        for (const [a, b] of [
          ...[
            [view, foot],
            [view, box],
            [foot, box],
          ],
          ...(tool.wide ? [] : [[tool, page]]),
        ])
          expect(apart(a, b), at).toBe(true);
        expect(view.h, at).toBeGreaterThan(100);
        // With nothing beside it, the box has the same room on both sides.
        if (tool.wide && foot.y < box.y)
          expect(box.x - tool.x, at).toBe(tool.x + tool.w - box.x - box.w);
        expect(foot.w, at).toBeGreaterThanOrEqual(260);
      }
      // The tabs, the plus and how many more there are end before what stands at the row's end.
      if (strip) {
        const last = strip.x + strip.tabs.reduce((sum, tab) => sum + tab.w, 0);
        const until = strip.tabs.length < 9 ? strip.moreX + 34 : strip.plusX + 30;
        expect(last <= strip.plusX && until <= page.x + page.w, at).toBe(true);
        expect(
          strip.tabs.some(({ open }) => open),
          at,
        ).toBe(true);
      }
    });
  });

  it.each([undefined, "cards", "sheet"] as const)(
    "a page of its own, with %s beside it",
    (beside) => {
      for (const kind of ["home", "inbox", "desk"] as const)
        each({ kind, box: { h: 88 }, desk: { beside, cards: 3 } }, ({ box, desk, side }, w, h) => {
          const at = `${kind} ${w}x${h}`;
          if (!box || !desk) throw new Error("no box");
          expect(inside(box, w, h), at).toBe(true);
          expect(box.w, at).toBeGreaterThanOrEqual(280);
          expect(box.x, at).toBeGreaterThanOrEqual(side ? 244 : 8);
          expect(desk.words.room, at).toBeGreaterThan(140);
          if (!beside) return;
          expect(inside(desk.beside, w, h), at).toBe(true);
          expect(apart(desk.beside, box), at).toBe(true);
          for (const card of desk.cards) expect(card.x + card.w, at).toBeLessThanOrEqual(w);
        });
    },
  );
});

it("the open card is as high as what it says needs, and the others make place for it", () => {
  const cards = (tall?: number) =>
    planOf({
      ...{ room: roomOf(1280, 820), kind: "home", side: false, box: { h: 64 } },
      desk: { beside: "cards", cards: 3, open: 1, tall },
    }).desk?.cards ?? [];
  const high = (all: ReturnType<typeof cards>) => all.map(({ h }) => h);
  expect(high(cards(120))).toEqual([64, 176, 64]);
  expect(high(cards(190))).toEqual([64, 190, 64]);
  const [, open, last] = cards(190);
  expect(last.y).toBe(open.y + 198);
});

it("with no room to spare the box stands as low as a chat's, and more of the words has a place", () => {
  const home = (w: number, h: number, desk = {}) =>
    planOf({ room: roomOf(w, h), kind: "home", side: false, box: { h: 64 }, desk });
  // One line more than usual, at the size that the words have.
  for (const [w, h, lines] of [
    [380, 480, 6],
    [640, 410, 5],
    [1000, 480, 5],
  ]) {
    const { desk, box } = home(w, h);
    const { size = 0, room = 0 } = desk?.words ?? {};
    expect(room, `${w}x${h}`).toBeGreaterThanOrEqual(74 + lines * size * 1.2);
    expect(box && box.y + box.h).toBeLessThanOrEqual(h - 20);
  }
  const cards = home(390, 640, { beside: "cards", cards: 6 });
  expect(cards.box && cards.box.y + cards.box.h).toBe(620);
});

it("the window's own buttons stand on the middle of the row that they are in, in every window", () => {
  // The Mac draws them 14 high, and a row's own middle is where the page has it (frame.css).
  const middle = (w: number, ask: Partial<Ask> = {}) => plan(w, 640, ask).buttons.y + 7;
  for (const w of [390, 700, 1280]) {
    expect(middle(w, { side: false }), `a chat at ${w}`).toBe(28);
    for (const kind of ["home", "inbox", "desk"] as const)
      expect(middle(w, { kind, side: false }), `${kind} at ${w}`).toBe(32);
  }
  expect(plan(390, 640, { tool: { row: 4, wide: false } }).buttons).toEqual({ x: 18, y: 21 });
  expect(plan(1280, 820).buttons).toEqual({ x: 18, y: 17 });
});

describe("the tabs, where the drawings end", () => {
  const strip = (w: number, tabs: Ask["tabs"], more: Partial<Ask> = {}) => {
    const { strip, outline } = plan(w, 820, { tabs, ...more });
    if (!strip) throw new Error("no tabs");
    return { ...strip, outline, open: strip.tabs.find(({ open }) => open) };
  };

  it("the main chat's is as wide as its name needs, from the drawn width to that of every other", () => {
    const wide = (name?: number) => strip(1280, { ...main, name }).open?.w;
    // Atlas, Alexandra, Christopher and somebody with two names.
    expect([undefined, 41, 81, 98, 200].map(wide)).toEqual([152, 152, 152, 166, 218]);
    // Where the row does not begin at the page's edge its words begin further in.
    expect(strip(1280, { ...main, name: 98 }, { side: false }).open?.w).toBe(179);
    // One that is not open has what every other has.
    expect(strip(1280, { ...second, name: 98 }).tabs[0].w).toBe(218);
  });

  it("the page goes with the open one while a hand has that, and nothing else of it moves", () => {
    const { outline, open } = strip(1280, { count: 3, open: 1 });
    const numbers = (d = "") => (d.match(/-?[\d.]+/g) ?? []).map(Number);
    const [there, pulled] = [numbers(outline.page), numbers(outline.pulled?.(40))];
    expect(outline.pulled?.(0)).toBe(outline.page);
    const moved = there.flatMap((at, i) => (pulled[i] === at ? [] : [pulled[i] - at]));
    expect(new Set(moved.map(Math.round))).toEqual(new Set([40]));
    // The four points of the tab itself.
    expect(moved).toHaveLength(12);
    expect(open?.l).toBe(462);
  });

  it("at the page's own edge one stands upright, and leans as it is taken away from that", () => {
    const { outline, padAt, tabs } = strip(1280, { count: 2, open: 0 });
    /** How far its left side leans, by the two points that it goes through. */
    const lean = (by: number) => {
      const d = (outline.pulled?.(by).match(/-?[\d.]+/g) ?? []).map(Number);
      return d[14] - d[8];
    };
    expect([0, 12, 24, 80].map(lean)).toEqual([0, 12, 24, 24]);
    expect([244, 256, 268, 462].map(padAt)).toEqual([12, 18.5, 25, 25]);
    expect(tabs.map(({ pad }) => pad)).toEqual([12, 25]);
  });

  it("the words of one begin to glide anew whenever its outline does", () => {
    const marks = (tabs: Ask["tabs"], box = 56) =>
      strip(1280, tabs, { box: { h: box } }).tabs.map(({ mark }) => mark);
    const before = marks({ count: 3, open: 1 });
    expect(marks({ count: 3, open: 1 })).toEqual(before);
    // The page is another one around a higher message box, and so is the open one's.
    const higher = marks({ count: 3, open: 1 }, 120);
    expect(higher.map((mark, i) => mark === before[i])).toEqual([true, false, true]);
    // Nothing that can be seen: under the smallest step of a browser, which is a 64th of a pixel.
    for (const mark of before) expect(mark).toBeLessThan(1 / 64);
  });

  it("in the smallest window the open one has more room, for its name", () => {
    expect(strip(380, { count: 4, open: 3 }).open?.w).toBe(146);
    expect(strip(380, { count: 4, open: 3, end: 40 }).open?.w).toBe(106);
  });
});

it("in full screen there are no buttons of the window to leave room for", () => {
  const full = planOf({ room: roomOf(1280, 820, true), kind: "chat", side: false });
  expect(full.corner?.x).toBe(25);
  expect(full.strip?.x).toBe(60);
});

it("what stands beside the window's buttons is clear of them at every zoom, as those don't change with it", () => {
  for (const kind of ["chat", "home", "inbox"] as const)
    for (const zoom of [0.5, 0.69, 0.83, 1, 1.2, 1.73])
      for (const width of [560, 1000, 1280]) {
        const room = roomOf(width / zoom, 820 / zoom, false, zoom);
        const { corner, strip, desk, buttons } = planOf({ room, kind, side: false });
        // They are in points, and a page's pixel is so many of those.
        const end = buttons.x * zoom + 60;
        const first = Math.min(...[corner, strip, { x: desk?.titleX }].map((it) => it?.x ?? 9999));
        const gap = first * zoom - end;
        expect(gap, `${kind} ${width} at ${zoom}`).toBeGreaterThan(4 * zoom);
        expect(gap, `${kind} ${width} at ${zoom}`).toBeLessThan(15 * zoom);
      }
});

let edges: ReturnType<typeof useEdges> | undefined;
function Popup() {
  edges = useEdges(8);
  return null;
}

it("what pops up stays under the window's own buttons where the window is too small to be beside them", () => {
  onTestFinished(() => void vi.unstubAllGlobals());
  vi.stubGlobal("innerWidth", 390);
  renderToStaticMarkup(<Popup />);
  expect(edges).toEqual({ top: 46, right: 8, bottom: 8, left: 8 });
  vi.stubGlobal("innerWidth", 700);
  renderToStaticMarkup(<Popup />);
  expect(edges).toBe(8);
});
