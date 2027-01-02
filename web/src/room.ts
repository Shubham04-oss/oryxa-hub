// How much room there is, and where everything in the window stands: one answer, for every page. The
// numbers are the drawings' own, from "layout", "folder", "compose" and "desk" in their source. Under 900
// the drawings end, and what holds there is ours.
import { useSyncExternalStore } from "react";

/**
 * `tiny` under 640: the chat alone, all else in the drawer. `small` under 900: one column, a tool lies over
 * the chat. `middle` under 1200: two beside each other. `large`: as drawn.
 */
export type Size = "tiny" | "small" | "middle" | "large";
export type Room = {
  w: number;
  h: number;
  size: Size;
  /** The window has the whole screen, so it has no buttons to leave room for. */
  full: boolean;
  /** How large View → Zoom makes the page. The window's own buttons stay as large as they are. */
  zoom: number;
};

const sizeOf = (w: number): Size =>
  w < 640 ? "tiny" : w < 900 ? "small" : w < 1200 ? "middle" : "large";

export const roomOf = (w: number, h: number, full = false, zoom = 1): Room => ({
  ...{ w, h, full, zoom },
  size: sizeOf(w),
});

/** How much of a row the window's own three buttons take: 14 each and 9 between them, at any zoom. */
const buttonsIn = ({ full, zoom }: Room) => (full ? 0 : Math.round(60 / zoom));

let last: Room | undefined;
/** The room at this moment, for what happens once: as a button is pressed. */
export function roomNow(): Room {
  const { innerWidth: w = 1280, innerHeight: h = 820 } = globalThis;
  // The Mac app marks it (desktop/src/mac-preload.ts); one before 0.7.0 does not.
  const root = globalThis.document?.documentElement;
  const full = root?.hasAttribute("data-full") ?? false;
  // A change of it is one of the window's size too.
  const zoom = Number(root?.style.getPropertyValue("--zoom")) || 1;
  if (last?.w !== w || last.h !== h || last.full !== full || last.zoom !== zoom)
    last = roomOf(w, h, full, zoom);
  return last;
}

/** All who follow the window. They are told in one go, as each listener of its own would draw by itself. */
const followers = new Set<() => void>();
/** What they were told last. A browser has the new size a moment before it says so. */
let told: Room | undefined;
const tellAll = () => {
  told = roomNow();
  for (const tell of followers) tell();
};
let isDragged = false;
const isMoving = () => isDragged || (!!told && told !== roomNow());
let over: ReturnType<typeof setTimeout>;
const resized = () => {
  isDragged = true;
  clearTimeout(over);
  over = setTimeout(() => {
    isDragged = false;
    if (!isMoving()) tellAll();
  }, 200);
  tellAll();
};
let stop: (() => void) | undefined;

function listen(tell: () => void) {
  followers.add(tell);
  if (!stop) {
    told = roomNow();
    addEventListener("resize", resized);
    const marks = new MutationObserver(tellAll);
    marks.observe(document.documentElement, { attributeFilter: ["data-full"] });
    stop = () => {
      removeEventListener("resize", resized);
      marks.disconnect();
      clearTimeout(over);
      isDragged = false;
      told = stop = undefined;
    };
  }
  return () => {
    followers.delete(tell);
    if (!followers.size) stop?.();
  };
}
const useWindow = <T>(now: () => T): T => useSyncExternalStore(listen, now, now);

/** The room there is, at every change in the same frame, so nothing trails behind the window's edge. */
export const useRoom = (): Room => useWindow(roomNow);
/** True while the window is being dragged to another size, and a moment after. */
export const useMoving = (): boolean => useWindow(isMoving);
/** Whether a tool has the chat's place there (`covers`), for who needs no more of the room than that. */
export const useCovers = (): boolean => useWindow(() => covers(roomNow()));

/**
 * How near to the window's edges what pops up comes: `near`, and in the smallest window not as far up as its
 * own three buttons, which the Mac draws over all that is there.
 */
export function useEdges(
  near: number,
): number | Record<"top" | "right" | "bottom" | "left", number> {
  const isUnder = useWindow(() => roomNow().size === "tiny" && !roomNow().full);
  return isUnder ? { top: 46, right: near, bottom: near, left: near } : near;
}

// ---- Outlines

export type Rect = { x: number; y: number; w: number; h: number };
type Point = readonly [x: number, y: number, r: number];

/** A closed line through the points, each corner rounded by its own radius. */
export function rounded(points: readonly Point[]): string {
  const n = points.length;
  const near = (p: Point, q: Point) => {
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const t = Math.min(p[2], d / 2) / d;
    return `${(p[0] + (q[0] - p[0]) * t).toFixed(1)} ${(p[1] + (q[1] - p[1]) * t).toFixed(1)}`;
  };
  const corner = (p: Point, i: number) => {
    const [before, after] = [points[(i + n - 1) % n], points[(i + 1) % n]];
    return `${i ? "L" : "M"}${near(p, before)} Q${p[0]} ${p[1]} ${near(p, after)}`;
  };
  return `${points.map(corner).join(" ")} Z`;
}

const PAGE = 18;

/** A whole sheet: a page that has no tabs. */
const plate = ({ x, y, w, h }: Rect) => {
  const [r, right, foot] = [PAGE, x + w, y + h];
  const a = `A${r} ${r} 0 0 1 `;
  return `M${x} ${y + r}${a}${x + r} ${y}L${right - r} ${y}${a}${right} ${y + r}L${right} ${foot - r}${a}${right - r} ${foot}L${x + r} ${foot}${a}${x} ${foot - r}Z`;
};

/** The message box, 4 px out, cut into the sheet so that the frost shows around it as a thin ring. */
const hole = (box: Box | undefined) => {
  if (!box) return "";
  const [l, t, r] = [box.x - 4, box.y - 4, box.r + 4];
  const [right, foot] = [l + box.w + 8, t + box.h + 8];
  const a = `A${r} ${r} 0 0 0 `;
  return `M${l + r} ${t}${a}${l} ${t + r}V${foot - r}${a}${l + r} ${foot}H${right - r}${a}${right} ${foot - r}V${t + r}${a}${right - r} ${t}Z`;
};

// ---- The tabs: the open one is a part of the page, the others stand behind it

type TabPlace = {
  /** Which tab it is, among all of them. */
  index: number;
  open: boolean;
  /** Its name has room; without, there is only its picture. */
  named: boolean;
  /** Where it begins, from the window's left, what it takes in the row, and how far in its words begin. */
  l: number;
  w: number;
  pad: number;
  /** Less than what can be seen, and another one for another outline (`markOf`). */
  mark: number;
};
export type Strip = {
  tabs: readonly TabPlace[];
  /** Where the first begins, the number of those that do not fit, and the page ends. */
  x: number;
  moreX: number;
  end: number;
  /** How far in the words of one begin that stands there: less at the page's own edge, where it is upright. */
  padAt(l: number): number;
};
type TabsAsk = {
  count: number;
  open: number;
  /** The open one is the main chat, whose name is short: its tab is no wider than that, and `name` says how wide it is. */
  slim?: boolean;
  name?: number;
  /** What else stands at the row's end, in pixels. */
  end?: number;
  /** In the smallest window what stands after the tabs moves together, for the name of the open one. */
  tight?: boolean;
};

/**
 * A glide begins anew when its end changes, and what glides beside it has to begin anew with it, also when its
 * own end is the same. So each has this in it, out of the outline that it goes with.
 */
const markOf = (outline: string): number =>
  [...outline].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 0) / 1e6;

function folder(page: Rect, lead: number, ask: TabsAsk, box: Box | undefined) {
  const { x, w } = page;
  const { count: n, open: act, end = 0 } = ask;
  const [top, slant] = [page.y, 24];
  const l0 = x + lead;
  // What is kept free after the tabs is as drawn, so that they are as wide as there.
  const [more, free, number] = ask.tight ? [20, 48, 42] : [26, 60, 48];
  const all = x + w - end - free - l0;
  const over = n > 1 && all - (n - 1) * 58 < 176;
  const room = over ? all - number : all;
  const fit = over ? Math.max(1, Math.min(n, 1 + Math.floor((room - 176) / 58))) : n;
  const from = Math.max(0, Math.min(act - fit + 1, n - fit));
  const padAt = (l: number) => 12 + (Math.min(slant, l - x) / slant) * 13;
  // With its picture, and the room around that and the name.
  const slim = Math.max(152, Math.min(218, Math.ceil(padAt(l0) + 56 + (ask.name ?? 0))));
  const mine = Math.min(ask.slim ? slim : 218, room - (fit - 1) * 58);
  const share = fit > 1 ? Math.min(218, Math.floor((room - mine) / (fit - 1))) : 0;
  const rest = share < 104 ? 58 : share;
  let at = l0;
  const edges = Array.from({ length: fit }, (_, i) => {
    const open = i === act - from;
    const l = at;
    at += open ? mine : rest;
    // The first of a page that begins at the window's edge has that edge for its own.
    return { l, r: at + 20, open, flush: !i && !lead, named: open || rest > 58 };
  });
  const e = edges[act - from];
  const foot = top + page.h;
  const outline = (by = 0, wider = 0) => {
    const [l, r] = [e.l + by, e.r + by + wider];
    // On the page's own edge it stands upright, and leans more the further it is from that.
    const lean = Math.min(slant, l - x);
    // Always as many points, so that one outline can move into the next.
    const all = rounded([
      [x, top, lead ? PAGE : 0],
      [l, top, lean / 2],
      [l + lean, 8, PAGE - lean / 4],
      [r - slant, 8, 12],
      [r, top, 12],
      [x + w, top, PAGE],
      [x + w, foot, PAGE],
      [x, foot, PAGE],
    ]);
    return all + hole(box);
  };
  const mark = markOf(outline());
  // The open one has such an outline too: the page covers it, and leaves it there as another one opens.
  const back = edges.map(({ l, r, flush, open }) => {
    const its = rounded([
      ...((flush
        ? [
            [x, 52, 0],
            [x, 12, 14],
          ]
        : [
            [l, 52, 0],
            [l + slant, 12, 11],
          ]) as Point[]),
      [r - slant, 12, 11],
      [r, 52, 0],
    ]);
    // A point that is not drawn.
    return `${its} M0 ${open ? mark : 0}`;
  });
  const strip: Strip = {
    x: l0,
    padAt,
    moreX: at + more,
    end: x + w,
    tabs: edges.map(({ l, r, open, named }, i) => ({
      ...{ index: from + i, open, named, l, w: r - 20 - l },
      ...{ pad: padAt(l), mark: markOf(back[i]) },
    })),
  };
  return { outline, back, strip };
}

// ---- Home, Teammates, Agents and Inbox: one column in the middle, and what comes in on its right

export type DeskAsk = {
  /** What stands on the right: a stack of cards, or one sheet to read or to fill in. It moves the column. */
  beside?: "cards" | "sheet" | false;
  /** How many cards, which of them is open, and whether the first has a live window in it. */
  cards?: number;
  open?: number;
  live?: boolean;
  /** What the open one says needs this much, which can be more than a card has. */
  tall?: number;
  /** A row of faces stands over the words, and not one stamp. */
  faces?: boolean;
};
export type Desk = {
  /** Where its title begins, after the sidebar's button if that is there. */
  titleX: number;
  /** The words over the message box. They stand on `bottom`, from the window's foot, and have `room` over them. */
  words: { x: number; w: number; bottom: number; room: number; size: number };
  /** What is beside it: from the window's left, and from its top for the cards with "Hide" over them. */
  beside: Rect;
  /** Each card; while nothing is asked for they wait, unseen, a little further to the right. */
  cards: readonly Rect[];
  /** The window is too low for all of them, so they go on under the end of their place, which scrolls. */
  long: boolean;
  /** Not enough room for both: what comes in takes the place of the words. */
  one: boolean;
};

/** How high a line in the message box is, and how much room there is for them: more than that scrolls. */
type Lines = { step: number; least: number; most: number; room: number };
/** How many lines it shows at most. `taken` is what else stands in it. */
export const linesIn = ({ step, least, most, room }: Lines, taken = 0): number =>
  Math.max(least, Math.min(most, Math.floor((room - taken) / step)));

const clamp = (lo: number, v: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, v)));

function deskOf(room: Room, x: number, ask: DeskAsk, tall: number, above: number) {
  const { h: H, size } = room;
  const w = room.w - 8 - x;
  // The window's buttons, then the sidebar's own.
  const spare = buttonsIn(room) + (size === "tiny" ? 0 : 47);
  const inner = Math.min(w - (size === "tiny" ? 32 : 88), 1240);
  const n = ask.cards ?? 0;
  const out = !!ask.beside;
  const wide = ask.beside === "sheet" || (!!ask.live && n === 1);
  const gap = w < 1000 ? 36 : 56;
  const want = wide ? clamp(360, inner * 0.42, 470) : clamp(292, w * 0.28, 344);
  const left = Math.min(680, inner - want - gap);
  // Less than this is no column to write in.
  const one = size === "tiny" || size === "small" || left < 320;
  const cw = one ? Math.min(440, inner) : want;
  const both = out && !one;
  const bw = both ? left : Math.min(680, inner);
  const bx = x + Math.round((w - (both ? bw + gap + cw : bw)) / 2);
  const besideX = one
    ? x + Math.round((w - cw) / 2)
    : x + Math.round((w - left - gap - cw) / 2) + left + gap;
  const top = 58;
  const [hw, head, lines] = [bw - 20, ask.faces ? 103 : 74, bw - 20 < 440 ? 5 : 4];
  // With no room to spare it stands as low as a chat's, and the words are so large that one line more fits.
  const isLow = H < 600;
  const low = H - (one || isLow ? 20 : 48);
  // What stands on the box, as a notice does, is no part of the words.
  const over = above ? above + 34 : 36;
  // What two lines more than usual need over it, at their smallest.
  const need = top + head + 28.8 * (lines + 2) + over;
  // It grows down from the middle, and up once it is at the foot. With one column the cards need its place.
  const y = one && out ? low - tall : Math.round(Math.min(Math.max(H / 2 + 100, need), low - tall));
  const box: Box = { x: bx, y, w: bw, h: tall, r: 32 };
  // What the words over it need at their smallest, and what stands around those in it.
  const writes = low - top - 40 - head - 28.8 * lines - 82;
  const end = y - over;
  const size1 = clamp(
    24,
    Math.min(hw / 16.5, (end - top - head) / (isLow ? lines + 1 : lines) / 1.2 - 0.5),
    H < 800 ? 36 : 40,
  );
  // "Hide" stands over a stack of cards.
  const from = top + (wide ? 0 : 38);
  const middle = Math.round(H / 2) + 6;
  // One sheet stands in the middle, as the cards do.
  const until = one ? end : wide ? 2 * middle - top : H - 40;
  const at = ask.open ?? 0;
  const pic = Math.round((cw - 16) * (wide ? 0.456 : 0.405));
  const live = ask.live ? pic + 115 : 176;
  const first = Math.max(ask.tall ?? 0, at === 0 ? live : 176);
  const fits = n > 1 ? Math.min(72, Math.floor((until - from - first) / (n - 1))) : 72;
  // A line and what is said about it need 48, and the gap 6.
  const long = first > until - from || fits < 54;
  const strip = long ? 72 : fits;
  const thin = strip >= 60 ? 8 : 6;
  const total = first + Math.max(0, n - 1) * strip;
  const y0 = clamp(from, middle - total / 2, until - total);
  const desk: Desk = {
    ...{ titleX: x + (size === "tiny" ? 16 : 44) + (x > 8 ? 0 : spare), one, long },
    words: { x: bx + 10, w: hw, bottom: H - end, room: end - top, size: size1 },
    beside: { x: besideX, y: from, w: cw, h: until - from },
    cards: Array.from({ length: n }, (_, i) => ({
      x: besideX + (out ? 0 : 72),
      y: y0 + i * strip + (i > at ? first - strip + thin : 0),
      w: cw,
      h: i === at ? first : strip - thin,
    })),
  };
  return {
    desk,
    box,
    writes: { step: 24, least: 2, most: Number.POSITIVE_INFINITY, room: writes },
  };
}

// ---- The window

export type Box = Rect & { r: number };

/** The tools' own strip: the agent's stamp, then a button every 42. */
export const RAIL_AT = [0, 62, 104, 146, 188, 230] as const;

export type Ask = {
  room: Room;
  /** `chat` has tabs over it and the tools beside it. The others are one sheet. */
  kind: "home" | "inbox" | "desk" | "chat";
  /** The person has the sidebar out; `sideToo` beside a tool as well. */
  side: boolean;
  sideToo?: boolean;
  tabs?: TabsAsk;
  /** The tool that is open: which button of the strip it is, and whether it is to fill the window. */
  tool?: { row: number; wide: boolean };
  /** The chat's share of what it and a tool have. */
  split?: number;
  /** How tall the message box is, and what stands on it. Unset on a page without one. */
  box?: { h: number; above?: number };
  desk?: DeskAsk;
  /** Something live is shown in a small window in the chat, which makes room for it. */
  pop?: boolean;
};

export type Tool = Rect & {
  /** It lies over the chat: there is no room for both, or the person had it fill the window. */
  wide: boolean;
  /** The first of the two: it can't go back beside the chat. */
  must: boolean;
  bar: Rect;
  /** What it shows, with or without something at its foot. */
  view(foot?: boolean): Rect;
  foot: Rect;
};

export type Plan = {
  room: Room;
  kind: Ask["kind"];
  /** The sidebar stands beside the page. */
  side: boolean;
  /** Else its button stands here, after the window's own three. None in the smallest window. */
  corner?: { x: number; y: number };
  /** The window's own three, where the Mac app can move them. */
  buttons: { x: number; y: number };
  /** The page's sheet, under its tabs. A tool that lies over the chat has its place. */
  page: Rect;
  /** Where what is said stands: a column of a readable width. */
  column: { x: number; w: number };
  /** What is said ends here, from the window's top: over the message box and what stands on it. */
  end: number;
  box?: Box;
  /** What there is room for in it. */
  writes: Lines;
  strip?: Strip;
  tool?: Tool;
  desk?: Desk;
  /** The small live window. */
  pop?: Rect;
  /** The chat's share now, in whole percent, and what the two share. */
  share: number;
  avail: number;
  /**
   * The outlines of the page, of the tool's sheet, and of each tab in the row as it is behind the page.
   * `pulled` is the page's with the open tab so many pixels from its place, and so much wider.
   */
  outline: {
    page?: string;
    tool?: string;
    back: readonly string[];
    pulled?(by: number, wider?: number): string;
  };
};

/** A tool has the chat's place there, so it is closed until it is asked for. */
export const covers = ({ w }: Room): boolean => w < 960;

const SIDE = 244;
export const SPLIT = 0.44;
/** A chat as wide as this makes room for the small live window; in a narrower one it lies over the words. */
const POP_FROM = 800;
export const hasPopRoom = ({ tool, page }: Plan): boolean => !tool && page.w >= POP_FROM;

/** Whether there is room for the sidebar beside this page, were it asked for. */
export function hasSideRoom({ room: { w }, kind, tool, sideToo }: Omit<Ask, "side">): boolean {
  if (kind !== "chat") return w >= { home: 1120, inbox: 1000, desk: 900 }[kind];
  if (!tool) return w >= 900;
  return (!!sideToo && w >= 1208) || (w >= 1560 && !tool.wide);
}

export function planOf(ask: Ask): Plan {
  const { room, kind, tool, split = SPLIT } = ask;
  const { w: W, h: H, size } = room;
  const tiny = size === "tiny";
  const side = (ask.side || !!(tool && ask.sideToo)) && hasSideRoom(ask);
  const x = side ? SIDE : 8;
  const b = H - 8;
  const inset = (kind === "chat" ? 25 : 59) + buttonsIn(room);
  const corner = side || tiny ? undefined : { x: inset, y: kind === "chat" ? 13 : 17 };
  // On the middle of the row they stand in: the sidebar's, the tabs' or a tool's, or that of a page.
  const buttons = side
    ? { x: 18, y: 17 }
    : kind === "chat"
      ? { x: tiny ? 18 : 20, y: 21 }
      : { x: tiny ? 18 : 52, y: 25 };
  const none = { share: 100, avail: W - 8 - x };
  if (kind !== "chat") {
    const page = { x, y: 8, w: W - 8 - x, h: H - 16 };
    const { desk, box, writes } = deskOf(
      room,
      x,
      ask.desk ?? {},
      ask.box?.h ?? 64,
      ask.box?.above ?? 0,
    );
    const has = ask.box && box;
    return {
      ...{ room, kind, side, corner, buttons, page, desk, box: has, writes, ...none },
      column: { x: desk.words.x, w: desk.words.w },
      end: has ? has.y - 24 : b,
      outline: { page: plate(page) + hole(has), back: [] },
    };
  }
  // The strip of tools has the right edge; the smallest window has them in its drawer.
  const R = W - (tiny ? 8 : 56);
  const avail = R - 8 - x;
  const must = !!tool && covers(room);
  const wide = !!tool && (must || (tool.wide && !(ask.sideToo && W >= 1208)));
  const cw = !tool
    ? R - x
    : wide
      ? 0
      : Math.max(400, Math.min(avail - 480, Math.round(avail * split)));
  const [tx, tw] = wide ? [x, R - x] : [x + cw + 8, R - x - cw - 8];
  // Behind a tool that lies over it the chat keeps its shape, so that nothing in it is worked out twice.
  const chat = cw || R - x;
  const popW =
    ask.pop && !tool && chat >= POP_FROM
      ? clamp(312, Math.min(420, Math.round(chat * 0.36)), 420)
      : 0;
  const cl = popW ? chat - popW - 24 : chat;
  // The box stands in the foot of a tool that lies over the chat, and what that says beside it, or on it.
  const stacked = wide && tw < 700;
  const bw = !wide
    ? Math.min(744, cl - (tiny ? 24 : 48))
    : stacked
      ? tw - 24
      : Math.min(640, tw - 336);
  const bh = ask.box?.h ?? 56;
  const box = ask.box && {
    x: wide ? tx + 12 : Math.round(x + (cl - bw) / 2),
    y: b - 12 - bh,
    w: bw,
    h: bh,
    r: 28,
  };
  const above = ask.box?.above ? ask.box.above + 10 : 0;
  const boxTop = (box?.y ?? b) - above;
  const colW = Math.min(720, cl - (tiny ? 40 : 72));
  const page = { x, y: 48, w: chat, h: b - 48 };
  const lead = side ? 0 : (tiny ? 24 : 52) + buttonsIn(room);
  const tabs = ask.tabs ?? { count: 1, open: 0, slim: true };
  const end = (tabs.end ?? 0) + (tiny ? 44 : 0);
  const strip = folder(page, lead, { ...tabs, end, tight: tiny }, box);
  const popH = Math.round(((popW || 312) - 16) * 0.456) + 115;
  return {
    ...{ room, kind, side, corner, buttons, page, box, avail },
    column: { x: Math.round(x + (cl - colW) / 2), w: colW },
    end: box ? boxTop - 24 : b - above,
    writes: { step: 22, least: 3, most: 14, room: H * 0.46 - 103 },
    strip: wide ? undefined : strip.strip,
    share: Math.round((cw / avail) * 100),
    pop:
      ask.pop && !tool
        ? popW
          ? { x: x + chat - popW - 28, y: Math.round((48 + b - popH) / 2), w: popW, h: popH }
          : { x: x + chat - 322, y: 64, w: 312, h: popH }
        : undefined,
    tool: tool && {
      ...{ x: tx, y: 8, w: tw, h: H - 16, wide, must },
      bar: (() => {
        // Room for the window's buttons and the sidebar's, where it has the window's corner.
        const from = wide && !side ? lead + 4 : 14;
        return { x: tx + from, y: 8, w: tw - from - 14 - (tiny ? 36 : 0), h: 40 };
      })(),
      view(foot) {
        const until = !wide ? b - 8 - (foot ? 68 : 0) : boxTop - 12 - (foot && stacked ? 60 : 0);
        return { x: tx + 8, y: 52, w: tw - 16, h: until - 52 };
      },
      foot: !wide
        ? { x: tx + 18, y: b - 60, w: tw - 34, h: 40 }
        : stacked
          ? { x: tx + 18, y: boxTop - 62, w: tw - 34, h: 40 }
          : { x: tx + 12 + bw + 24, y: b - 60, w: tw - 54 - bw, h: 40 },
    },
    outline: {
      ...(wide ? { back: [] } : { page: strip.outline(), pulled: strip.outline, back: strip.back }),
      tool: tool && toolOutline(tx, R, W, b, tiny ? undefined : tool.row) + (wide ? hole(box) : ""),
    },
  };
}

/** The tool's sheet. On the agent's own page it reaches to their stamp on the strip. */
function toolOutline(x: number, R: number, W: number, b: number, row: number | undefined) {
  const reach = 2 + RAIL_AT[row ?? 1];
  const out: Point[] =
    row === 0
      ? [
          [R - 40, 8, 0],
          [R - 20, 8, 0],
          [W - 4, 8, PAGE],
          [W - 4, reach + 52, 16],
          [R, reach + 66, 12],
        ]
      : // The same number of points, so that one outline moves into the other.
        [
          [R, 8, PAGE],
          [R, reach - 14, 0],
          [R, reach, 0],
          [R, reach + 52, 0],
          [R, reach + 66, 0],
        ];
  return rounded([[x, 8, PAGE], ...out, [R, b, PAGE], [x, b, PAGE]]);
}
