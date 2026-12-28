// The agent's eyes and hands on the desktop: a picture of the screen, its mouse and its keyboard.
// On a web page they go through the browser's own debugging pipe, never the screen: so they reach only
// the page, not the browser's address bar, menus or saved passwords.
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext, ElementHandle, Frame, Page } from "playwright-core";

export class PageRefused extends Error {
  override name = "PageRefused";
}

const SECRET_FIELD_SELECTOR = [
  // `i`: a page that is XML keeps the letters as they were written.
  "input[type=password i]",
  ...["password", "one-time-code", "cc-"].map((hint) => `input[autocomplete*="${hint}" i]`),
  // One that the page's "show password" button turned into plain text.
  ...["name", "id"].map((where) => `input:is([type=text i], :not([type]))[${where}*="passw" i]`),
].join(", ");

/** What may hold a shadow root, besides the page itself: https://dom.spec.whatwg.org/#dom-element-attachshadow */
const MAY_HIDE = "article, aside, blockquote, div, footer, h1, h2, h3, h4, h5, h6, header, main, nav, p, section, span";

/** Of the text a person copies, in characters: as much as they may paste. */
const MOST_COPIED = 256 * 1024;

/** What the machine asks a frame, which answers for itself alone. */
type Question =
  /** Whether its tab is the one in front in its window. */
  | "shown"
  /** To note from here on whether the pointer comes to it, and whether it did. */
  | "watch"
  | "under"
  /** Whether it has the keys. */
  | "keys"
  /** Whether what has them is a field for a secret. */
  | "secret"
  /** Whether that cannot have them itself, so that a field in it does which it keeps closed. */
  | "hidden"
  /** Whether that is another site's frame. */
  | "frame"
  /** Whether a field for a secret is filled in; and whether this very page has been asked that before. */
  | "filled"
  | "asked"
  /** Whether the screen shows it by now, and no more the page before it. */
  | "drawn"
  /** Whether nothing fades out in it. */
  | "still"
  /** Whether it is a page of this site's. */
  | `of:${string}`
  /** To let no mouse in until it is told `free`, which says whether any came; and whether none has. */
  | "guard"
  | "guarded"
  | "free"
  /**
   * To note what is marked on it and hear the next Ctrl+C; what was, where that came to it; whether any key
   * did since, also one that the page kept to itself; and to stop.
   */
  | "hear"
  | "marked"
  | "pressed"
  | "deaf";

/**
 * Playwright runs this in each frame apart from the page's own scripts, which could lie to it. For the
 * same reason it takes what a document can do from its prototype: `<img name="hidden">` would do for the
 * document's own. A frame that is yet to load answers nothing: what the page wrote into it is asked of
 * the page, which alone can reach it.
 * ponytail: a closed part (shadow root) of the page's body, or of what takes the keys itself, is not seen
 * to have them, and a field that is filled in in any closed part is not seen either.
 */
const ENGINE = `({
  query(root, what) { return this.queryAll(root, what)[0]; },
  queryAll(root, what) {
    const page = root.ownerDocument ?? root;
    const get = (of, name) =>
      Object.getOwnPropertyDescriptor((of.nodeType === 9 ? Document : ShadowRoot).prototype, name).get.call(of);
    const all = (of, css) =>
      [...(of.nodeType === 9 ? Document : DocumentFragment).prototype.querySelectorAll.call(of, css)];
    const secret = ${JSON.stringify(SECRET_FIELD_SELECTOR)};
    // The page and what it alone may reach into: its open shadow roots, and its own frames.
    const parts = (part) => {
      const roots = all(part, "*").map((it) => Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot").get.call(it));
      const frames = all(part, "iframe, frame, object").map((it) => it.contentDocument);
      return [part, ...[...roots, ...frames].filter(Boolean).flatMap(parts)];
    };
    const filled = () => parts(page).some((part) => all(part, secret).some((field) => field.value !== ""));
    const active = () => {
      for (let it = get(page, "activeElement") ?? get(page, "documentElement"); ; ) {
        const inner = it.shadowRoot ?? it.contentDocument;
        const next = inner && get(inner, "activeElement");
        if (!next) return it;
        it = next;
      }
    };
    const hidden = (it) =>
      it.matches(it.localName.includes("-") ? "*" : ${JSON.stringify(MAY_HIDE)}) &&
      it.tabIndex < 0 && !it.hasAttribute("tabindex") && !it.isContentEditable;
    // Not by a name: an element's id would do for one that is not there.
    const ours = (self[Symbol.for("oryxa")] ??= {});
    /** Hears what comes to the page, and to its frames that are yet to load, which cannot answer for themselves. */
    const listen = (kinds, hear) => {
      const how = { capture: true, passive: false };
      const windows = parts(page).filter((part) => part.nodeType === 9).map((part) => get(part, "defaultView"));
      for (const it of windows) for (const kind of kinds) it.addEventListener(kind, hear, how);
      return () => { for (const it of windows) for (const kind of kinds) it.removeEventListener(kind, hear, how); };
    };
    const watch = () => {
      ours.unwatch?.();
      ours.under = false;
      ours.unwatch = listen(["pointermove", "mousemove"], () => { ours.under = true; });
    };
    const guard = () => {
      ours.free?.();
      ours.came = false;
      const mouse = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "auxclick", "dblclick"];
      const deafen = listen([...mouse, "contextmenu", "wheel", "dragstart", "dragenter", "dragover", "drop"], (event) => {
        // What its own scripts do there is not ours.
        if (!event.isTrusted) return;
        event.stopImmediatePropagation();
        // What is dragged over it is taken only where that is prevented.
        if (/^drag/.test(event.type)) return;
        event.preventDefault();
        ours.came = true;
      });
      ours.free = () => {
        clearTimeout(late);
        deafen();
        ours.free = undefined;
        return ours.came;
      };
      // Should nobody come to say so.
      const late = setTimeout(ours.free, 60_000);
    };
    // The browser's own count of the keys, which no page can keep one from or change.
    const presses = () =>
      parts(page).filter((part) => part.nodeType === 9)
        .reduce((sum, part) => sum + get(part, "defaultView").performance.eventCounts.get("keydown"), 0);
    // Only a real key counts, which no script can make. What is marked is noted before it comes, so that a
    // page cannot answer it by marking something. A password field is not copied, as in any browser; what the
    // page shows as plain text is, and so is a code: they are the person's own to copy.
    const hear = () => {
      ours.deaf?.();
      const it = active();
      const text = it.matches("input[type=password i]") ? "" : String(get(it.ownerDocument, "defaultView").getSelection());
      const unlisten = listen(["keydown"], (event) => {
        if (event.isTrusted && event.ctrlKey && event.key.toLowerCase() === "c")
          ours.marked = { text: text.length > ${MOST_COPIED} ? "" : text };
      });
      const before = presses();
      ours.pressed = () => presses() !== before;
      ours.deaf = () => { unlisten(); ours.deaf = ours.marked = ours.pressed = undefined; };
    };
    // One behind another is out of its window, and takes itself for all there is: it says it is visible.
    const behind = () => {
      const near = (a, b) => Math.abs(a - b) < 20;
      const alone = near(outerWidth, innerWidth * devicePixelRatio) && near(outerHeight, innerHeight * devicePixelRatio);
      // Or it fills the screen.
      return alone && !(near(outerWidth, screen.width) && near(outerHeight, screen.height));
    };
    // Asked of the frame's element, on the page round it. One out of view counts as seen for half a second more:
    // it may come back with the page it has left.
    const unseen = () => {
      ours.eyes ??= new WeakMap();
      if (!ours.eyes.has(root)) {
        ours.eyes.set(root, Infinity);
        new IntersectionObserver((seen) => ours.eyes.set(root, seen.at(-1).isIntersecting ? Infinity : seen.at(-1).time)).observe(root);
      }
      return performance.now() - ours.eyes.get(root) > 500 || !root.clientWidth || !root.clientHeight ||
        !root.checkVisibility({ visibilityProperty: true });
    };
    // What was there before may fade out over it.
    const still = () => !all(page, ":active-view-transition").length;
    const answers = {
      shown: () => !behind(),
      watch,
      under: () => ours.under,
      keys: () => Document.prototype.hasFocus.call(page),
      secret: () => active().matches(secret),
      "this-secret": () => root.matches(secret),
      hidden: () => hidden(active()),
      frame: () => active().matches("iframe, frame, object, embed"),
      filled: () => {
        ours.asked = page;
        return filled();
      },
      asked: () => ours.asked === page,
      unseen,
      still,
      // One with nothing on it is never said to be drawn: it is by a second after it has loaded.
      drawn: () => still() && (performance.getEntriesByType("paint").length > 0 ||
        (get(page, "readyState") === "complete" && performance.now() > (performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? 0) + 1000)),
      guard,
      guarded: () => ours.free && !ours.came,
      free: () => ours.free?.(),
      hear,
      marked: () => ours.marked,
      // One that was not asked before the key cannot tell.
      pressed: () => ours.pressed?.() ?? true,
      deaf: () => ours.deaf?.(),
    };
    const yes = what.startsWith("of:")
      ? /^https?:\\/\\/(?:www\\.)?(.*)$/.exec(self.origin)?.[1] === what.slice(3)
      : answers[what]();
    // Its answer is how many: one for no, since none is what Playwright makes of a page that left.
    if (!yes?.text) return yes ? [page, new Comment()] : [page];
    const said = Document.prototype.createElementNS.call(page, "http://www.w3.org/1999/xhtml", "i");
    said.textContent = yes.text;
    return [page, said];
  },
})`;
/** Before the browser's first page opens: Playwright takes no new way to ask after that. */
export const learnToAsk = (selectors: { register(name: string, script: string, how: object): Promise<void> }) =>
  selectors.register("asks", ENGINE, { contentScript: true });

/** Asked once more where the frame changed meanwhile, and refused if it did again. One that is gone has nothing. */
export async function asks(frame: Frame, what: Question): Promise<boolean> {
  for (let i = 0; i < 2 && !frame.isDetached(); i++) {
    const said = await frame.locator(`asks=${what}`).count().catch(() => 0);
    if (said) return said > 1;
  }
  if (frame.isDetached()) return false;
  throw new PageRefused(CHANGED);
}

/** Whether a field is for a secret. It counts as one where it cannot say. */
export const isSecret = async (field: ElementHandle) => (await field.$$("asks=this-secret")).length !== 1;

/** Whether nothing of a frame is on the screen: hidden, without a size, or scrolled away. It counts as seen where that cannot be told. */
const isUnseen = async (frame: Frame) => {
  const element = await frame.frameElement().catch(() => undefined);
  const said = (await element?.$$("asks=unseen").catch(() => [])) ?? [];
  // Asked over and over, they would keep the page's memory.
  for (const it of [element, ...said]) void it?.dispose().catch(() => {});
  return said.length === 2;
};

/** When each frame got the page it has now, and those that had one before: the screen shows that until the new one is drawn. */
const came = new WeakMap<Frame, number>();
const left = new WeakSet<Frame>();
/** From the browser's start on, which may itself have opened pages. */
export function noteLeaving(browser: BrowserContext) {
  const note = (frame: Frame) => came.set(frame, performance.now());
  const opened = (page: Page) => framesOf(page).forEach(note);
  browser.pages().forEach(opened);
  browser.on("page", opened);
  browser.on("framenavigated", (frame) => {
    if (came.has(frame)) left.add(frame);
    note(frame);
  });
}
/**
 * Chromium itself takes the page before away after 4 seconds, drawn or not.
 * ponytail: a frame that is seen, draws nothing and gets a new address before it has loaded has the picture wait anew.
 */
const LEFT_SHOWS_MS = 6_000;

export function siteOf(address: string): string {
  try {
    // By its origin: `blob:https://a.com/1` is a page of a.com's.
    const url = new URL(/:\/\/|^data:/.test(address) ? new URL(address).origin : `https://${address}`);
    return /^https?:$/.test(url.protocol) ? url.host.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

export const SCREEN = { width: 1280, height: 800 } as const;
/** Each letter asks every frame of the page first: this many take up to half a minute, and the hub waits one. */
const MOST_TYPED = 300;
const MOST_SCROLLED = 30;

export type Point = { x: number; y: number };
export type Step =
  | { action: "look" }
  | { action: "click" | "double_click" | "right_click"; at: Point; site: string }
  | { action: "drag"; at: Point; to: Point; site: string }
  | { action: "scroll"; at: Point; by: number; site: string }
  | { action: "type"; text: string; site: string }
  | { action: "press"; keys: Keys; site: string };
type MouseStep = Extract<Step, { at: Point }>;
type KeyStep = Extract<Step, { action: "type" | "press" }>;

/** A key as the browser names it, and as the screen does. */
type Keys = { page: string; screen: string };
const KEYS: Record<string, string> = {
  Enter: "Return",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "BackSpace",
  Delete: "Delete",
  Space: "space",
  Home: "Home",
  End: "End",
  PageUp: "Prior",
  PageDown: "Next",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};
/** Those that write nothing, wherever they go. */
const MOVES = /^(?:Shift\+)?(?:Tab|Escape|Home|End|Page\w+|Arrow\w+)$/;
const HELD: Record<string, string> = { Control: "ctrl", Shift: "shift", Alt: "alt" };

/** `Control+Shift+ArrowLeft`, `Enter`, `a`: nothing else, since the screen's own names do more. */
export function keysIn(value: unknown): Keys | undefined {
  if (typeof value !== "string") return undefined;
  const held = value.split("+");
  const key = held.pop() ?? "";
  if (new Set(held).size !== held.length || held.some((name) => !Object.hasOwn(HELD, name))) return undefined;
  const last = Object.hasOwn(KEYS, key) ? KEYS[key] : /^(?:[A-Za-z0-9]|F[1-9]|F1[0-2])$/.test(key) && key;
  return last ? { page: value, screen: [...held.map((name) => HELD[name]), last].join("+") } : undefined;
}

/** What the hub asked for, or why not, in words for the model. */
export function stepIn(body: Record<string, unknown>): Step {
  const { action } = body;
  const site = typeof body.site === "string" ? siteOf(body.site) : "";
  const point = (x: unknown, y: unknown): Point => {
    const inside = (n: unknown, size: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < size;
    if (inside(x, SCREEN.width) && inside(y, SCREEN.height)) return { x, y };
    throw new PageRefused(`That needs a place on the picture, which is ${SCREEN.width} wide and ${SCREEN.height} high.`);
  };
  if (action === "look") return { action };
  if (action === "click" || action === "double_click" || action === "right_click")
    return { action, at: point(body.x, body.y), site };
  if (action === "drag") return { action, at: point(body.x, body.y), to: point(body.toX, body.toY), site };
  if (action === "scroll") {
    const { amount } = body;
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount as number) > MOST_SCROLLED)
      throw new PageRefused(`Say how far to scroll: 1 to ${MOST_SCROLLED} down, or as many below zero for up.`);
    return { action, at: point(body.x, body.y), by: amount as number, site };
  }
  if (action === "type") {
    const { text } = body;
    if (typeof text !== "string" || !text || text.length > MOST_TYPED)
      throw new PageRefused(`Say what to type, up to ${MOST_TYPED} characters at a time.`);
    // A Tab in the middle would carry the rest into the next field, whatever that is for.
    if (/[^\P{Cc}\n]/u.test(text)) throw new PageRefused("Only text and new lines. Press Tab by itself.");
    return { action, text, site };
  }
  if (action === "press") {
    const keys = keysIn(body.keys);
    if (!keys) throw new PageRefused("There is no such key here. Say it like Enter, ArrowDown or Control+A.");
    return { action, keys, site };
  }
  throw new PageRefused("There is no such action.");
}

type Box = Point & { w: number; h: number };
type Win = { id: string; is: keyof typeof CLASSES | "wallpaper" | "unknown"; box: Box };
const CLASSES = { browser: /^chromium/i, terminal: /^terminal\./, files: /^files\./, panel: /^tint2\./ };

/** Whether a page's own account of its window is this one of the screen's: its shadow adds a little. */
export const isSameWindow = (page: Box, win: Box, most = 40) =>
  [page.x - win.x, page.y - win.y, win.x + win.w - page.x - page.w, win.y + win.h - page.y - page.h].every(
    (edge) => edge >= -2 && edge <= most,
  );

const BROWSERS_OWN = "That is a menu or a window of the browser's own. For a list to choose from, use browser_act.";
const TWO_WINDOWS = "The browser has two windows open. Close one first.";
const ASK_THEM = "Ask the person to take over for it.";
const SECRET_THERE = `A password, a code or a card is filled in there. ${ASK_THEM}`;
const BUSY = "The page does not answer. Look at it again.";
const CHANGED = "The page changed just then. Look again.";
const LOADING = "The page is still loading. Look again in a moment.";
const WHOSE = `Whose that part of the page is cannot be told. ${ASK_THEM}`;
const THEIR_TERMINAL = "The Terminal window is the person's. To run a command, use bash.";

/** What a page answers, or a refusal: one that is stuck never does. */
const answered = <T>(answer: Promise<T>) =>
  Promise.race([
    answer,
    delay(2_000).then(() => {
      throw new PageRefused(BUSY);
    }),
  ]);

/** The page's frames that can answer: one that is yet to load never does. */
const framesOf = (page: Page) => page.frames().filter((frame) => frame.url() !== "");

/** What is always the page's round it: what that wrote by `srcdoc`, and the browser's own viewer of papers. */
const PART_OF_ANOTHER = /^(?:about:srcdoc(?:#|$)|chrome-extension:\/\/mhjfbmdgcfjbbpaeojofohoefgiehjai\/)/;

/** Whose page a frame holds; empty where that cannot be told. */
async function siteOfFrame(frame: Frame): Promise<string> {
  let it: Frame | null = frame;
  while (it && PART_OF_ANOTHER.test(it.url())) it = it.parentFrame();
  let round = it;
  while (round && !siteOf(round.url())) round = round.parentFrame();
  const site = siteOf(round?.url() ?? "");
  // `about:blank` may be anyone's, not only the page's round it: it is asked.
  return it && (it === round || (await asks(it, `of:${site}`))) ? site : "";
}

/** The frame that says yes, and none in it does: those round it may say so too. */
async function innermost(page: Page, what: "under" | "keys"): Promise<Frame | undefined> {
  const frames = framesOf(page);
  const said = await answered(Promise.all(frames.map((frame) => asks(frame, what))));
  return frames.find(
    (frame, i) => said[i] && !frame.childFrames().some((inner) => said[frames.indexOf(inner)]),
  );
}

/** Refuses another site than the one the call names, and has a yes for. */
async function mayReach(frame: Frame | undefined, named: string): Promise<void> {
  const here = frame && (await answered(siteOfFrame(frame)));
  if (!here) throw new PageRefused(WHOSE);
  if (here !== named)
    throw new PageRefused(`That is on ${here}. To use the mouse or the keys there, name it as the site.`);
}

export type Seen = { picture?: string; held?: string; url?: string; title?: string };

export function createHands(options: {
  /** What a program needs to use the main screen. */
  env(): NodeJS.ProcessEnv;
  /** The browser's tabs; none while it is closed. */
  pages(): Page[];
}) {
  const run = (program: string, args: readonly string[]) =>
    new Promise<Buffer>((resolve, reject) => {
      const how = { env: options.env(), encoding: "buffer", timeout: 45_000, maxBuffer: 8 * 1024 * 1024 } as const;
      execFile(program, args, how, (error, out) => (error ? reject(error) : resolve(out)));
    });
  const xdo = async (...args: (string | number)[]) => (await run("xdotool", args.map(String))).toString("utf8");

  /**
   * The tab in front in each of the browser's windows. Behind another window counts as showing, and so does
   * one that cannot say as it changes: left out, a password in it would go unasked and be in the picture.
   */
  async function shown(): Promise<Page[]> {
    const pages = options.pages();
    const visible = await Promise.all(
      pages.map((page) =>
        Promise.race([asks(page.mainFrame(), "shown"), delay(2_000, true)]).catch(() => !page.isClosed()),
      ),
    );
    return pages.filter((_, i) => visible[i]);
  }

  /** Which one it is: the window itself or the frame round it. */
  async function windowOf(id: string): Promise<Win> {
    const [tree, listed] = (await Promise.all([run("xwininfo", ["-id", id, "-tree"]), run("wmctrl", ["-lx"])])).map(String);
    const none = { id, is: "unknown", box: { x: 0, y: 0, w: 0, h: 0 } } as const;
    // The first line is about it, the next two about what it is in, and the rest about what is in it.
    const [itself = "", ...rest] = tree?.trim().split("\n") ?? [];
    if (itself.endsWith("(the root window)")) return { ...none, is: "wallpaper" };
    const inside = new Set(
      [itself, ...rest.filter((line) => /^ {5,}0x/.test(line))].map((line) => Number(/0x[0-9a-f]+/.exec(line)?.[0])),
    );
    for (const line of listed?.split("\n") ?? []) {
      // Its class comes before its title, which is a page's to choose.
      const [, hex, name = ""] = /^(0x\w+) +-?\d+ +(.*)$/.exec(line) ?? [];
      if (!hex || !inside.has(Number(hex))) continue;
      const is = (Object.keys(CLASSES) as (keyof typeof CLASSES)[]).find((kind) => CLASSES[kind].test(name));
      const says = String(await run("xwininfo", ["-id", hex]));
      const [x, y, w, h] = ["Absolute upper-left X", "Absolute upper-left Y", "Width", "Height"].map((what) =>
        Number(new RegExp(`${what}: +(-?\\d+)`).exec(says)?.[1]),
      ) as [number, number, number, number];
      return { id: hex, is: is ?? "unknown", box: { x, y, w, h } };
    }
    return none;
  }

  /** What is under the pointer once it is there. Only moving it uses nothing. */
  async function windowAt({ x, y }: Point): Promise<Win> {
    const said = await xdo("mousemove", x, y, "getmouselocation", "--shell");
    return windowOf(/^WINDOW=(\d+)$/m.exec(said)?.[1] ?? "");
  }

  /** The page in a window of the browser's, and where a place on the screen is on it. */
  async function pageIn(win: Win): Promise<{ page: Page; on(place: Point): Point }> {
    const found: { page: Page; on(place: Point): Point }[] = [];
    for (const page of await shown()) {
      const { box, corner, zoom } = await answered(
        page.evaluate(() => {
          const w = globalThis as unknown as Record<string, number>;
          const [x, y, width, height] = [w.screenX, w.screenY, w.outerWidth, w.outerHeight] as [number, number, number, number];
          const zoom = w.devicePixelRatio as number;
          return {
            box: { x, y, w: width, h: height },
            corner: { x: x + (width - (w.innerWidth as number) * zoom) / 2, y: y + height - (w.innerHeight as number) * zoom },
            zoom,
          };
        }),
      );
      if (isSameWindow(box, win.box))
        found.push({ page, on: ({ x, y }) => ({ x: (x - corner.x) / zoom, y: (y - corner.y) / zoom }) });
    }
    // Two in the same place: which of them is in front cannot be told.
    if (found[0] && !found[1]) return found[0];
    throw new PageRefused(found[0] ? TWO_WINDOWS : BROWSERS_OWN);
  }

  /** Refuses a page where a field for a password, a code or a card is filled in, or may be. */
  async function noSecretIn(page: Page): Promise<void> {
    const filled = framesOf(page).map((frame) => asks(frame, "filled"));
    if ((await answered(Promise.all(filled))).includes(true)) throw new PageRefused(SECRET_THERE);
  }

  /** Refuses a page that nothing may be done on now. */
  async function mayBeUsed(page: Page): Promise<void> {
    if (!siteOf(page.url())) throw new PageRefused("The browser is not on a web page. Open one first.");
    await noSecretIn(page);
  }

  /** Refuses the next key unless it goes to the site that is named, and to no field for a secret. */
  async function mayPress(page: Page, named: string, writes = true): Promise<void> {
    const it = await innermost(page, "keys");
    if (!it || (await asks(it, "frame"))) throw new PageRefused(CHANGED);
    await mayReach(it, named);
    if (writes && (await asks(it, "hidden"))) throw new PageRefused(`That field hides what it is for. ${ASK_THEM}`);
    if (await asks(it, "secret")) throw new PageRefused(`Never type a password, a code or a card. ${ASK_THEM}`);
  }

  /**
   * Has every other site's frame let no mouse in, for as long as `use` takes: a page could take away what
   * lies over one, or put one under the pointer, just as the button goes down. `still` refuses once there
   * is one that came, or loaded anew, since.
   */
  async function keepingOthersOut(
    page: Page,
    named: string,
    use: (still: () => Promise<void>) => Promise<void>,
  ): Promise<void> {
    const others = (what: "guard" | "guarded") =>
      answered(
        Promise.all(framesOf(page).map(async (frame) => (await siteOfFrame(frame)) === named || asks(frame, what))),
      );
    await others("guard");
    let came: boolean[] = [];
    try {
      await use(async () => {
        if ((await others("guarded")).includes(false)) throw new PageRefused(CHANGED);
      });
    } finally {
      came = await Promise.race([
        Promise.all(framesOf(page).map((frame) => asks(frame, "free").catch(() => false))),
        delay(2_000, []),
      ]);
    }
    if (came.includes(true)) throw new PageRefused("That went to another site's part of the page, which did not take it. Look again.");
  }

  /**
   * For a second, a right click opens only a menu of the page's own: the browser's would stay over the
   * page, where the agent can neither use nor close it.
   */
  const withoutBrowsersMenu = (page: Page) =>
    Promise.race([
      Promise.all(
        framesOf(page).map((frame) =>
          frame
            .evaluate(() => {
              const w = globalThis as unknown as EventTarget;
              // Last of all, since a page may look whether it was done before it shows its own.
              const keep = (event: Event) => event.preventDefault();
              // Or as the page keeps the click to itself.
              const early = (event: Event) => {
                Object.defineProperty(event, "cancelBubble", { set: (stop) => stop && event.stopPropagation() });
                for (const stop of ["stopPropagation", "stopImmediatePropagation"] as const)
                  event[stop] = () => {
                    event.preventDefault();
                    Event.prototype[stop].call(event);
                  };
              };
              w.addEventListener("contextmenu", early, true);
              w.addEventListener("contextmenu", keep);
              setTimeout(() => {
                w.removeEventListener("contextmenu", early, true);
                w.removeEventListener("contextmenu", keep);
              }, 1_000);
            })
            .catch(() => {}),
        ),
      ),
      delay(1_000),
    ]);

  async function useMouse(step: MouseStep, mayAct: () => void): Promise<void> {
    const win = await windowAt(step.at);
    if (win.is === "unknown") throw new PageRefused(BROWSERS_OWN);
    if (win.is === "terminal") throw new PageRefused(THEIR_TERMINAL);
    if (win.is === "browser") {
      const { page, on } = await pageIn(win);
      const at = on(step.at);
      if (at.x < 0 || at.y < 0)
        throw new PageRefused("That is the browser's own bar. To go to an address, use browser_open.");
      await mayBeUsed(page);
      mayAct();
      // In front, as a click brings it there.
      await xdo("windowactivate", win.id);
      const pointAt = async (place: Point) => {
        await answered(Promise.all(framesOf(page).map((frame) => asks(frame, "watch"))));
        await page.mouse.move(place.x, place.y);
      };
      /** Whether that came to the site that is named. */
      const mayUse = async (still = async () => {}) => {
        await mayReach(await innermost(page, "under"), step.site);
        await still();
        mayAct();
      };
      type Press = { still: () => Promise<void>; button?: "right"; clickCount?: number; held?: () => Promise<void> };
      const press = async ({ still, button, clickCount, held }: Press) => {
        await mayUse(still);
        await page.mouse.down({ button, clickCount });
        try {
          mayAct();
          await held?.();
          // Again: what came just before the button went down gets no click, for that takes both.
          await still();
          mayAct();
        } catch (error) {
          // Let go beside the page, so that it is no click.
          await page.mouse.move(-10, -10);
          throw error;
        } finally {
          await page.mouse.up({ button, clickCount });
        }
      };
      if (step.action === "drag") {
        // What is dropped on another site's part of the page is given to that site.
        await pointAt(on(step.to));
        await mayUse();
      }
      if (step.action === "right_click") await withoutBrowsersMenu(page);
      await pointAt(at);
      await keepingOthersOut(page, step.site, async (still) => {
        if (step.action === "scroll") {
          await mayUse(still);
          await page.mouse.wheel(0, step.by * 100);
        } else if (step.action === "drag") {
          const to = on(step.to);
          const held = async () => {
            for (let i = 1; i <= 12; i++) {
              await page.mouse.move(at.x + ((to.x - at.x) * i) / 12, at.y + ((to.y - at.y) * i) / 12);
              mayAct();
            }
          };
          await press({ still, held });
          await xdo("mousemove", step.to.x, step.to.y);
        } else if (step.action === "right_click") await press({ still, button: "right" });
        else for (let click = 1; click <= (step.action === "double_click" ? 2 : 1); click++) await press({ still, clickCount: click });
      });
      await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => {});
      return;
    }
    mayAct();
    if (step.action === "scroll") {
      await xdo("click", "--repeat", Math.abs(step.by), "--delay", 20, step.by > 0 ? 5 : 4);
    } else if (step.action === "drag") {
      const { at, to } = step;
      const way = Array.from({ length: 12 }, (_, i) => (i + 1) / 12).flatMap((part) => [
        ...["sleep", 0.02, "mousemove"],
        ...[Math.round(at.x + (to.x - at.x) * part), Math.round(at.y + (to.y - at.y) * part)],
      ]);
      try {
        await xdo("mousedown", 1, ...way);
      } finally {
        await xdo("mouseup", 1);
      }
    } else if (step.action === "double_click") await xdo("click", "--repeat", 2, "--delay", 80, 1);
    else await xdo("click", step.action === "click" ? 1 : 3);
  }

  async function useKeys(step: KeyStep, mayAct: () => void): Promise<void> {
    if (step.site) {
      const [page, other] = await shown();
      if (!page) throw new PageRefused("The browser is not on a web page. Open one first.");
      if (other) throw new PageRefused(TWO_WINDOWS);
      await mayBeUsed(page);
      if (step.action === "press") {
        await mayPress(page, step.site, !MOVES.test(step.keys.page));
        mayAct();
        await page.keyboard.press(step.keys.page);
      } else {
        // Letter by letter: a page can hand the keys on at any of them, to another field or site.
        const letters = [...step.text];
        for (const [typed, letter] of letters.entries()) {
          try {
            if (letters[typed - 1] === "\n") {
              // Time for it to begin to leave, where Enter leads to another page.
              await delay(100);
              await mayBeUsed(page);
            }
            await mayPress(page, step.site);
          } catch (error) {
            if (!typed || !(error instanceof PageRefused)) throw error;
            throw new PageRefused(`Only the first ${typed} characters went in. ${error.message}`);
          }
          mayAct();
          await page.keyboard.type(letter);
        }
      }
      await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => {});
      return;
    }
    const active = await xdo("getactivewindow").catch(() => "");
    const { is } = active.trim() ? await windowOf(active.trim()) : { is: undefined };
    if (is === "browser") throw new PageRefused("The browser has the keys. Name the site its page is on.");
    if (is === "terminal") throw new PageRefused(THEIR_TERMINAL);
    if (is !== "files") throw new PageRefused("Nothing has the keys. Click where they should go first.");
    if (step.action === "type" && /[^\n -~]/.test(step.text))
      throw new PageRefused("Only a US keyboard's letters and signs reach this window.");
    mayAct();
    // Held for a moment, as a finger does: a window's own small screen misses some keys otherwise.
    if (step.action === "press") {
      await xdo("keydown", step.keys.screen, "sleep", 0.08, "keyup", step.keys.screen);
      return;
    }
    // A few at a time, for as long as the same window has the keys and the agent the screen.
    for (const some of step.text.match(/[^]{1,10}/g) ?? []) {
      if ((await xdo("getactivewindow").catch(() => "")) !== active)
        throw new PageRefused("Another window took the keys halfway. Look again.");
      mayAct();
      await xdo("type", "--delay", 30, "--", some);
    }
  }

  /** Whether the screen shows nothing of what was there before. A frame's first page has none before it, and may never load. */
  async function isDrawn(page: Page): Promise<boolean> {
    const drawn = framesOf(page).map(async (frame) => {
      const own = frame === page.mainFrame();
      const mayShowLeft = (own || left.has(frame)) && performance.now() - (came.get(frame) ?? 0) < LEFT_SHOWS_MS;
      // Chromium draws no frame that nobody sees, nor does it end a fade there.
      return (await asks(frame, mayShowLeft ? "drawn" : "still")) || (!own && (await isUnseen(frame)));
    });
    return !(await answered(Promise.all(drawn))).includes(false);
  }

  /** Refuses the screen as it is now, unless nothing on it is a secret. */
  async function mayBeShown(): Promise<void> {
    for (const page of await shown()) {
      // Its settings list the passwords it keeps.
      if (!/^(?:https?:|about:blank|chrome-error:|chrome:\/\/new)/.test(page.url()))
        throw new PageRefused(`The browser shows its own settings. ${ASK_THEM}`);
      for (const from = Date.now(); ; await delay(50)) {
        await noSecretIn(page);
        if (await isDrawn(page)) break;
        if (Date.now() - from > 2_000) throw new PageRefused(LOADING);
      }
    }
  }

  /**
   * Whether the screen still is as `mayBeShown` let it pass. Before a page that was not asked then, there may
   * have been another; and one that is not drawn now may have come into view with the page before it.
   */
  async function isAsAsked(): Promise<boolean> {
    const pages = await shown();
    const asked = pages.flatMap(framesOf).map((frame) => asks(frame, "asked"));
    if ((await answered(Promise.all(asked))).includes(false)) return false;
    if ((await Promise.all(pages.map(isDrawn))).includes(false)) return false;
    await Promise.all(pages.map(noSecretIn));
    return true;
  }

  /** The page in front. */
  async function here(): Promise<Pick<Seen, "url" | "title">> {
    const [page] = await shown();
    return page
      ? { url: page.url(), title: await Promise.race([page.title(), delay(1_000, "")]).catch(() => "") }
      : {};
  }

  /** Taken again where a page changed as it was, so that its address is that of the page in it. */
  async function takePicture(mayAct: () => void): Promise<Seen> {
    for (const from = Date.now(); Date.now() - from < 2_000; ) {
      await mayBeShown();
      const page = await here();
      const picture = await run("maim", ["--format=jpg", "--quality=8"]);
      mayAct();
      if (await isAsAsked()) return { ...page, picture: picture.toString("base64") };
    }
    throw new PageRefused(CHANGED);
  }

  /** What was marked, of the frame that heard the key; nothing where none did. */
  async function markedIn(frames: Frame[]): Promise<string | undefined> {
    const heard = frames.map(async (frame) => {
      if (!(await asks(frame, "marked"))) throw new PageRefused(CHANGED);
      const said = await frame.$$("asks=marked");
      const text = await said[1]?.textContent().catch(() => "");
      for (const it of said) void it.dispose().catch(() => {});
      return text ?? "";
    });
    return Promise.any(heard).catch(() => undefined);
  }

  /**
   * Has `press` press Ctrl+C in the browser, and says what the person copied by it. That is what was marked on
   * the page the key came to, never what the clipboard holds: a page can put there what it likes, whenever.
   * Where the key came to no page, the browser's own bar had it: then only a whole address, that of a tab in front.
   * Every page has to say so, and none may have come, gone or changed meanwhile: it could have had the key.
   */
  async function copied(press: () => Promise<void>): Promise<string> {
    const pages = options.pages();
    let changed = false;
    const note = () => {
      changed = true;
    };
    const kinds = ["frameattached", "framedetached", "framenavigated"] as const;
    for (const page of pages) for (const kind of kinds) page.on(kind as "framedetached", note);
    const browser = pages[0]?.context();
    browser?.on("page", note);
    const frames = pages.flatMap(framesOf);
    /** Whether all of them did so in time. A tab that is stuck answers never, and is not the one in use. */
    const all = (what: "hear" | "deaf") =>
      Promise.race([
        Promise.all(frames.map((frame) => asks(frame, what).then(() => true, () => false))).then((did) => !did.includes(false)),
        delay(700, false),
      ]);
    const heard = await all("hear");
    try {
      await press();
      for (const from = Date.now(); Date.now() - from < 400; await delay(30)) {
        const text = await Promise.race([markedIn(frames), delay(300, undefined)]);
        if (text !== undefined) return text;
      }
      if (!heard) return "";
      const [text, tabs] = await Promise.race([
        Promise.all([run("xclip", ["-o", "-selection", "clipboard"]).then(String, () => ""), shown()]),
        delay(400, ["", []] as [string, Page[]]),
      ]);
      if (!tabs.some((page) => page.url() === text)) return "";
      const pressed = await Promise.race([
        Promise.all(frames.map((frame) => asks(frame, "pressed"))).catch(() => [true]),
        delay(400, [true]),
      ]);
      return changed || pressed.includes(true) ? "" : text;
    } finally {
      for (const page of pages) for (const kind of kinds) page.off(kind as "framedetached", note);
      browser?.off("page", note);
      void all("deaf");
    }
  }

  return {
    shown,
    copied,
    /** `mayAct` throws once the person has taken over. */
    async use(step: Step, mayAct: () => void): Promise<Seen> {
      // Neither the first step nor the first picture is of a desktop that is still being drawn.
      await run("timeout", ["5", "xdotool", "search", "--sync", "--onlyvisible", "--name", "^dock$"]).catch(() => {});
      if (step.action !== "look") {
        await ("at" in step ? useMouse(step, mayAct) : useKeys(step, mayAct));
        // What a click does is rarely drawn at once.
        await delay(700);
        mayAct();
      }
      try {
        return await takePicture(mayAct);
      } catch (error) {
        if (!(error instanceof PageRefused)) throw error;
        const page = await here();
        mayAct();
        return { ...page, held: error.message };
      }
    },
  };
}
