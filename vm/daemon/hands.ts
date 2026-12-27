// The agent's eyes and hands on the desktop: a picture of the screen, its mouse and its keyboard.
// On a web page they go through the browser's own debugging pipe, never the screen: so they reach only
// the page, not the browser's address bar, menus or saved passwords.
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { CDPSession, Frame, Page } from "playwright-core";

export class PageRefused extends Error {
  override name = "PageRefused";
}

export const SECRET_FIELD_SELECTOR = [
  "input[type=password]",
  ...["password", "one-time-code", "cc-"].map((hint) => `input[autocomplete*="${hint}" i]`),
  // One that the page's "show password" button turned into plain text.
  ...["name", "id"].map((where) => `input[type=text][${where}*="passw" i]`),
].join(", ");

/** What may hold a shadow root, besides the page itself: https://dom.spec.whatwg.org/#dom-element-attachshadow */
const MAY_HIDE = "article, aside, blockquote, div, footer, h1, h2, h3, h4, h5, h6, header, main, nav, p, section, span";

/**
 * A way to ask a frame what in it has the keys. `keys=any` finds it; `keys=secret` only where it is a
 * field for a secret; `keys=hidden` where it cannot have them itself, so that a field in it does which it
 * keeps closed; `keys=frame` where they are in a frame of its own; and `keys=of:a.com` where the frame is
 * a.com's. Nothing is found in a frame that does not have them. Playwright runs it apart from the page's
 * own scripts, which could lie to it.
 * ponytail: a closed part of the page's whole body, or of something that takes the keys itself, is missed.
 */
const KEYS_ENGINE = `({
  query(root, which) { return this.queryAll(root, which)[0]; },
  queryAll(root, which) {
    const page = root.ownerDocument ?? root;
    if (!page.hasFocus()) return [];
    let it = page.activeElement ?? page.documentElement;
    while (it.shadowRoot?.activeElement) it = it.shadowRoot.activeElement;
    if (which.startsWith("of:")) return /^https?:\\/\\/(?:www\\.)?(.*)$/.exec(self.origin)?.[1] === which.slice(3) ? [it] : [];
    if (which === "hidden" && (it.tabIndex >= 0 || it.hasAttribute("tabindex") || it.isContentEditable)) return [];
    const secret = ${JSON.stringify(SECRET_FIELD_SELECTOR)};
    const hidden = it.localName.includes("-") ? "*" : ${JSON.stringify(MAY_HIDE)};
    const kinds = { any: "*", frame: "iframe, frame, object, embed", secret, hidden };
    return it.matches(kinds[which]) ? [it] : [];
  },
})`;
/** Before the browser's first page opens: Playwright takes no new way to ask after that. */
export const learnKeys = (selectors: { register(name: string, script: string, how: object): Promise<void> }) =>
  selectors.register("keys", KEYS_ENGINE, { contentScript: true });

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

/** The address of a frame that the page round it wrote, by `srcdoc`. No other page can have it. */
const WRITTEN = "about:srcdoc";
const known = (site: string): string => {
  if (site) return site;
  throw new PageRefused(WHOSE);
};

/** The page's frames with something in them: one that is yet to load never answers. */
const framesOf = (page: Page) => page.frames().filter((frame) => frame.url() !== "");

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
        Promise.race([
          page.evaluate(() => (globalThis as unknown as { document: { hidden: boolean } }).document.hidden === false),
          delay(2_000, true),
        ]).catch(() => false),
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

  /**
   * Whose page a frame holds, by what the browser itself says: a page could lie about what is under the
   * pointer, to have the agent use another site inside it. `round` is the frame that it is in.
   * ponytail: of a page within a page within a page, the middle one's.
   */
  async function siteOfFrame(cdp: CDPSession, frame: string, round: string): Promise<string> {
    type Tree = { frame: { id: string; parentId?: string; url: string }; childFrames?: Tree[] };
    const flat = ({ frame, childFrames = [] }: Tree): Tree["frame"][] => [frame, ...childFrames.flatMap(flat)];
    const frames = flat(((await cdp.send("Page.getFrameTree")) as { frameTree: Tree }).frameTree);
    const called = (name?: string) => frames.find(({ id }) => id === name);
    let it = called(frame);
    if (!it) {
      // One in a process of its own, where only its address is known.
      const { targetInfos } = await cdp.send("Target.getTargets");
      const url = targetInfos.find(({ targetId }) => targetId === frame)?.url;
      if (url === undefined) throw new PageRefused(CHANGED);
      if (url !== WRITTEN) return known(siteOf(url));
      it = called(round);
    }
    while (it?.url === WRITTEN) it = called(it.parentId);
    if (!it) throw new PageRefused(CHANGED);
    if (siteOf(it.url)) return siteOf(it.url);
    // `about:blank` may be anyone's: asked apart from the page's own scripts.
    const { executionContextId: contextId } = await cdp.send("Page.createIsolatedWorld", { frameId: it.id });
    const { result } = await cdp.send("Runtime.evaluate", { contextId, expression: "self.origin" });
    return known(siteOf(String(result.value)));
  }

  /** The site that a click there would reach. */
  async function reaches(page: Page, at: Point): Promise<string> {
    const cdp = await page.context().newCDPSession(page);
    try {
      // It counts from the top of the whole page, not of the part that shows.
      const { cssVisualViewport: seen } = await cdp.send("Page.getLayoutMetrics");
      const { backendNodeId, frameId } = await cdp.send("DOM.getNodeForLocation", {
        x: Math.floor(at.x + seen.pageX),
        y: Math.floor(at.y + seen.pageY),
      });
      const { node } = await cdp.send("DOM.describeNode", { backendNodeId });
      return await siteOfFrame(cdp, node.frameId ?? frameId, frameId);
    } finally {
      await cdp.detach().catch(() => {});
    }
  }

  /** Refuses a page where a field for a password, a code or a card is filled in, or may be. */
  async function noSecretIn(page: Page): Promise<void> {
    const filled = framesOf(page).map((frame) =>
      frame
        .locator(SECRET_FIELD_SELECTOR)
        .evaluateAll((fields) => (fields as unknown as { value?: string }[]).some((el) => el.value !== ""))
        .catch(() => false),
    );
    if ((await answered(Promise.all(filled))).includes(true)) throw new PageRefused(SECRET_THERE);
  }

  /** Refuses a page that nothing may be done on now. */
  async function mayBeUsed(page: Page): Promise<void> {
    if (!siteOf(page.url())) throw new PageRefused("The browser is not on a web page. Open one first.");
    await noSecretIn(page);
  }

  /** Refuses another site than the one the call names, and has a yes for. */
  const mayReach = (here: string, named: string) => {
    if (here !== named)
      throw new PageRefused(`That is on ${here}. To use the mouse or the keys there, name it as the site.`);
  };

  /** Refuses the next key unless it goes to the site that is named, and to no field for a secret. */
  async function mayPress(page: Page, named: string): Promise<void> {
    const frames = framesOf(page);
    const has = (frame: Frame, which: "any" | "secret" | "hidden" | "frame" | `of:${string}`) =>
      frame
        .locator(`keys=${which}`)
        .count()
        .then(Boolean, () => {
          // One that goes away as it is asked has the keys no more.
          if (which === "any") return false;
          throw new PageRefused(CHANGED);
        });
    const found = await answered(Promise.all(frames.map((frame) => has(frame, "any"))));
    // Those round it say so too.
    const [it] = frames.filter(
      (frame, i) => found[i] && !frame.childFrames().some((inner) => found[frames.indexOf(inner)]),
    );
    if (!it || (await has(it, "frame"))) throw new PageRefused(CHANGED);
    let owner: Frame | null = it;
    while (owner?.url() === WRITTEN) owner = owner.parentFrame();
    if (!owner) throw new PageRefused(CHANGED);
    let round: Frame | null = owner;
    while (round && !siteOf(round.url())) round = round.parentFrame();
    const here = siteOf(round?.url() ?? "");
    // `about:blank` may be anyone's: it is asked.
    if (round !== owner && !(await has(owner, `of:${here}`))) throw new PageRefused(WHOSE);
    mayReach(here, named);
    if (await has(it, "hidden")) throw new PageRefused(`That field hides what it is for. ${ASK_THEM}`);
    if (await has(it, "secret")) throw new PageRefused(`Never type a password, a code or a card. ${ASK_THEM}`);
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
      mayReach(await reaches(page, at), step.site);
      // What is dropped on another site's part of the page is given to that site.
      if (step.action === "drag") mayReach(await reaches(page, on(step.to)), step.site);
      if (step.action === "right_click") await withoutBrowsersMenu(page);
      mayAct();
      // In front, as a click brings it there.
      await xdo("windowactivate", win.id);
      await page.mouse.move(at.x, at.y);
      // Again: the page may have held the pointer up for a while.
      mayAct();
      if (step.action === "scroll") await page.mouse.wheel(0, step.by * 100);
      else if (step.action === "drag") {
        const to = on(step.to);
        await page.mouse.down();
        try {
          await page.mouse.move(to.x, to.y, { steps: 12 });
        } finally {
          await page.mouse.up();
        }
        await xdo("mousemove", step.to.x, step.to.y);
      } else {
        const button = step.action === "right_click" ? "right" : "left";
        for (let clickCount = 1; clickCount <= (step.action === "double_click" ? 2 : 1); clickCount++) {
          mayAct();
          await page.mouse.down({ button, clickCount });
          await page.mouse.up({ button, clickCount });
        }
      }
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
        await mayPress(page, step.site);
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
