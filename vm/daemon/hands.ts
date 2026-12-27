// The agent's eyes and hands on the desktop: a picture of the screen, its mouse and its keyboard.
// On a web page they go through the browser's own debugging pipe, never the screen: so they reach only
// the page, not the browser's address bar, menus or saved passwords.
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { Frame, Page } from "playwright-core";

export class PageRefused extends Error {
  override name = "PageRefused";
}

const SECRET_FIELD_SELECTOR = [
  "input[type=password]",
  ...["password", "one-time-code", "cc-"].map((hint) => `input[autocomplete*="${hint}" i]`),
  // One that the page's "show password" button turned into plain text.
  ...["name", "id"].map((where) => `input:is([type=text], :not([type]))[${where}*="passw" i]`),
].join(", ");

/** What may hold a shadow root, besides the page itself: https://dom.spec.whatwg.org/#dom-element-attachshadow */
const MAY_HIDE = "article, aside, blockquote, div, footer, h1, h2, h3, h4, h5, h6, header, main, nav, p, section, span";

/** What the machine asks a frame, which answers for itself alone. */
type Question =
  /** Whether its tab shows. */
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
  /** Whether a field for a secret is filled in. */
  | "filled"
  /** Whether it is a page of this site's. */
  | `of:${string}`
  /** To let no mouse in until it is told `free`, which says whether any came. */
  | "guard"
  | "guarded"
  | "free";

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
    const filled = (part) =>
      all(part, secret).some((field) => field.value !== "") ||
      all(part, "iframe, frame, object").some((it) => it.contentDocument && filled(it.contentDocument)) ||
      all(part, "*").some((it) => {
        const inner = Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot").get.call(it);
        return inner && filled(inner);
      });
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
    const watch = () => {
      self.unwatch?.();
      self.under = false;
      const note = () => { self.under = true; };
      const kinds = ["pointermove", "mousemove"];
      for (const kind of kinds) self.addEventListener(kind, note, true);
      self.unwatch = () => { for (const kind of kinds) self.removeEventListener(kind, note, true); };
    };
    const guard = () => {
      self.free?.();
      let came = false;
      const stop = (event) => {
        event.stopImmediatePropagation();
        // What is dragged over it is taken only where that is prevented.
        if (/^drag/.test(event.type)) return;
        event.preventDefault();
        came = true;
      };
      const mouse = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "auxclick", "dblclick"];
      const kinds = [...mouse, "contextmenu", "wheel", "dragstart", "dragenter", "dragover", "drop"];
      for (const kind of kinds) self.addEventListener(kind, stop, { capture: true, passive: false });
      self.free = () => {
        for (const kind of kinds) self.removeEventListener(kind, stop, { capture: true });
        self.free = undefined;
        return came;
      };
      // Should nobody come to say so.
      setTimeout(self.free, 60_000);
    };
    const answers = {
      shown: () => !get(page, "hidden"),
      watch,
      under: () => self.under,
      keys: () => Document.prototype.hasFocus.call(page),
      secret: () => active().matches(secret),
      "this-secret": () => root.matches(secret),
      hidden: () => hidden(active()),
      frame: () => active().matches("iframe, frame, object, embed"),
      filled: () => filled(page),
      guard,
      guarded: () => !!self.free,
      free: () => self.free?.(),
    };
    const yes = what.startsWith("of:")
      ? /^https?:\\/\\/(?:www\\.)?(.*)$/.exec(self.origin)?.[1] === what.slice(3)
      : answers[what]();
    return yes ? [get(page, "documentElement")] : [];
  },
})`;
/** Before the browser's first page opens: Playwright takes no new way to ask after that. */
export const learnToAsk = (selectors: { register(name: string, script: string, how: object): Promise<void> }) =>
  selectors.register("asks", ENGINE, { contentScript: true });

/** Asked once more where the frame changed meanwhile. One that is gone has nothing. */
export async function asks(frame: Frame, what: Question): Promise<boolean> {
  const ask = () => frame.locator(`asks=${what}`).count();
  try {
    return (await ask().catch(() => (frame.isDetached() ? 0 : ask()))) > 0;
  } catch {
    if (frame.isDetached()) return false;
    throw new PageRefused(CHANGED);
  }
}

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
const MOST_TYPED = 500;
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
async function mayReach(frame: Frame, named: string): Promise<void> {
  const here = await answered(siteOfFrame(frame));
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

  /** The tabs that show. Behind another window counts as showing. */
  async function shown(): Promise<Page[]> {
    const pages = options.pages();
    const visible = await Promise.all(
      pages.map((page) =>
        Promise.race([asks(page.mainFrame(), "shown"), delay(2_000, true)]).catch(() => false),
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
      /** Whether that came to the site that is named. A page may keep it to itself: then it is the whole one's. */
      const mayUse = async () => {
        await mayReach((await innermost(page, "under")) ?? page.mainFrame(), step.site);
        mayAct();
      };
      type Press = { still: () => Promise<void>; button?: "right"; clickCount?: number; held?: () => Promise<void> };
      const press = async ({ still, button, clickCount, held }: Press) => {
        await mayUse();
        await still();
        mayAct();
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
          await mayUse();
          await page.mouse.wheel(0, step.by * 100);
        } else if (step.action === "drag") {
          const to = on(step.to);
          await press({ still, held: () => page.mouse.move(to.x, to.y, { steps: 12 }) });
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

  /** Why the screen is not shown now, if it is not. */
  async function heldBack(): Promise<string | undefined> {
    for (const page of await shown()) {
      // Its settings list the passwords it keeps.
      if (!/^(?:https?:|about:blank|chrome-error:|chrome:\/\/new)/.test(page.url())) return `The browser shows its own settings. ${ASK_THEM}`;
      try {
        await noSecretIn(page);
      } catch (error) {
        if (error instanceof PageRefused) return error.message;
        throw error;
      }
    }
    return undefined;
  }

  return {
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
      const [page] = await shown();
      const here = page && { url: page.url(), title: await Promise.race([page.title(), delay(1_000, "")]).catch(() => "") };
      const before = await heldBack();
      if (before) return { ...here, held: before };
      const picture = await run("maim", ["--format=jpg", "--quality=8"]);
      mayAct();
      // Filled in just as the picture was taken.
      const after = await heldBack();
      return after ? { ...here, held: after } : { ...here, picture: picture.toString("base64") };
    },
  };
}
