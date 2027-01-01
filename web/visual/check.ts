// What a picture can't be compared for: that nothing leaves its box or the window, that no words are cut
// without a sign of it. Then, for window.check.ts, that a mouse reaches every button, that what is typed
// outlives another size, and that the page's outline moves with the window's edge.
// What runs in the page (`faults`, `reach`, `aim`, `hit`, `write`, `read`, `follow`) uses nothing of this file.
import type { Page } from "playwright";

export function faults(): string[] {
  const found = new Map<string, string>();
  const nameOf = (el: Element) => {
    const kind = el.classList[0] ?? el.getAttribute("aria-label") ?? el.id;
    return `${el.localName}${kind ? `.${kind}` : ""}`;
  };
  const note = (el: Element, what: string, words = "") => {
    const line = `${what} in ${nameOf(el)}${words && `: “${words.trim().slice(0, 60)}”`}`;
    found.set(`${nameOf(el)} ${what.split(" ")[0]}`, line);
  };
  const px = (n: number) => `${Math.ceil(n)}px`;
  const [width, height] = [innerWidth, innerHeight];
  if (document.documentElement.scrollWidth > width)
    note(document.body, `scrolls ${px(document.documentElement.scrollWidth - width)} sideways`);

  /** What a box does with what is too wide or too high for it. */
  const cuts = (style: CSSStyleDeclaration, axis: "X" | "Y") => {
    const way = axis === "X" ? style.overflowX : style.overflowY;
    return way === "hidden" || way === "clip" ? "cut" : way === "visible" ? "shown" : "scrolls";
  };
  const isHidden = (el: Element) =>
    !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
    // Words for a screen reader alone.
    !!el.closest(".sr-only, [hidden], #stand-site, [style*='clip-path: inset(50%)']");

  const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = words.nextNode(); node; node = words.nextNode()) {
    const el = node.parentElement;
    const said = node.textContent ?? "";
    if (!el || !said.trim() || /^(script|style|noscript)$/.test(el.localName) || isHidden(el))
      continue;
    // Word by word: the space where a line breaks hangs over its end, and nobody sees it.
    const range = document.createRange();
    const at = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const word of said.matchAll(/\S+/g)) {
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      for (const { left, top, right, bottom, width } of range.getClientRects()) {
        if (!width) continue;
        [at.left, at.top] = [Math.min(at.left, left), Math.min(at.top, top)];
        [at.right, at.bottom] = [Math.max(at.right, right), Math.max(at.bottom, bottom)];
      }
    }
    if (at.right <= at.left) continue;
    // The box of its own line, then every box around it until one that scrolls.
    let [isFirst, dots] = [true, false];
    let [scrollsX, scrollsY] = [false, false];
    for (let box: Element | null = el; box; box = box.parentElement) {
      const style = getComputedStyle(box);
      if (style.display === "inline" || style.display === "contents") continue;
      const its = box.getBoundingClientRect();
      if (style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none") dots = true;
      const [x, y] = [cuts(style, "X"), cuts(style, "Y")];
      const wide = Math.max(at.right - its.right, its.left - at.left);
      const high = Math.max(at.bottom - its.bottom, its.top - at.top);
      const fades = style.maskImage !== "none";
      if (!scrollsX && wide > 1) {
        if (x === "cut" && !dots && !fades) note(box, `cuts ${px(wide)} of words`, said);
        else if (x === "shown" && isFirst) note(box, `words stick out ${px(wide)}`, said);
      }
      // A line's letters may be higher than the line.
      if (!scrollsY && high > (at.bottom - at.top) / 4 && y === "cut" && !dots && !fades)
        note(box, `cuts ${px(high)} of a line`, said);
      scrollsX ||= x === "scrolls" || (x === "cut" && wide > 1);
      scrollsY ||= y === "scrolls" || (y === "cut" && high > 1);
      isFirst = false;
      if (style.position === "fixed") break;
    }
    if (!scrollsX && (at.right > width + 1 || at.left < -1))
      note(el, `leaves the window by ${px(Math.max(at.right - width, -at.left))}`, said);
  }
  for (const el of document.querySelectorAll("body *")) {
    const style = getComputedStyle(el);
    // A bar says it too, and a field of one's own words needs no sign.
    if (cuts(style, "Y") !== "scrolls" || style.scrollbarWidth !== "none" || isHidden(el)) continue;
    const under = el.scrollHeight - el.clientHeight - el.scrollTop;
    const over = under - Number.parseFloat(style.paddingBottom);
    // It fades, its own ground comes over its end, or "More below" stands on its last line
    // (src/styles/asked.css).
    const { backgroundImage, content, opacity } = getComputedStyle(el, "::after");
    if (content.includes("More") && opacity === "1") continue;
    const says = style.maskImage + backgroundImage;
    if (over > 1 && says === "nonenone" && el.localName !== "textarea")
      note(el, `goes on for ${px(over)} with no sign of it`);
  }
  const pen = document.createElement("canvas").getContext("2d");
  for (const field of document.querySelectorAll<HTMLInputElement>(
    ":is(input, textarea)[placeholder]",
  )) {
    const style = getComputedStyle(field);
    if (!pen || field.value || isHidden(field) || style.textOverflow === "ellipsis") continue;
    pen.font = style.font;
    const room = field.clientWidth - Number.parseFloat(style.paddingLeft) * 2;
    const wide = pen.measureText(field.placeholder).width - room;
    if (wide > 1) note(field, `cuts ${px(wide)} of its hint`, field.placeholder);
  }
  const PRESSED = "button, a[href], input, textarea, select, [role=button], [role=tab]";
  for (const el of document.querySelectorAll(PRESSED)) {
    if (isHidden(el)) continue;
    const at = el.getBoundingClientRect();
    if (!at.width || !at.height) continue;
    let scrolls = false;
    for (let box = el.parentElement; box; box = box.parentElement) {
      const style = getComputedStyle(box);
      scrolls ||= cuts(style, "X") !== "shown" || cuts(style, "Y") === "scrolls";
    }
    if (scrolls) continue;
    const out = Math.max(at.right - width, -at.left, at.bottom - height, -at.top);
    if (out > 1) note(el, `leaves the window by ${px(out)}`, el.textContent ?? "");
  }
  return [...found.values()];
}

// ---- By a real mouse: a click by script reaches a button that something lies over

declare global {
  interface Window {
    /** What can be pressed on this page, and what the last press landed on. */
    standReach?: { all: Element[]; on?: EventTarget | null };
    /** Where the page's outline was in the worst frame, in words. */
    standTrails?: string[];
  }
}

/** Finds all that is there to press, and has each press only noted from now on: nothing opens or is sent. */
function reach(): number {
  const PRESSED =
    "button, a[href], input, textarea, select, [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], [role=radio], [role=checkbox], [role=separator]";
  // While a menu is open, the next press is for that alone.
  const menu = [...document.querySelectorAll(".popup")].at(-1);
  const all = [...document.querySelectorAll(PRESSED)].filter(
    (el) =>
      (!menu || menu.contains(el)) &&
      el.checkVisibility({ visibilityProperty: true }) &&
      // What stands still for a question, or is there for a screen reader or a form alone.
      !el.closest("[inert], [aria-hidden=true], .sr-only, #stand-site") &&
      !el.matches(":disabled, [aria-disabled=true], input[type=file]"),
  );
  const now: NonNullable<Window["standReach"]> = { all };
  window.standReach = now;
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
    addEventListener(
      type,
      (event) => {
        if (type === "pointerdown") now.on = event.target;
        event.stopImmediatePropagation();
        event.preventDefault();
      },
      true,
    );
  return all.length;
}

/** The middle of one, scrolled to as far from the edges as it goes: what stands over those is in no way then. */
function aim(n: number): { x: number; y: number } | undefined {
  const el = window.standReach?.all[n];
  if (!el?.isConnected) return undefined;
  const middle = (of: Element) => {
    // Of a link in a line of words, where that breaks: between two lines it is not there.
    const { left, top, width, height } = of.getClientRects()[0] ?? of.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2, width, height };
  };
  for (let box = el.parentElement; box; box = box.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(box);
    if (!/auto|scroll/.test(overflowX + overflowY)) continue;
    const [at, its] = [middle(el), middle(box)];
    // At once, also where it glides for a person.
    box.scrollBy({ top: at.y - its.y, left: at.x - its.x, behavior: "instant" });
  }
  const { x, y, width, height } = middle(el);
  return width && height ? { x, y } : undefined;
}

/** What the press on this one landed on instead; unset where it came through. */
function hit(n: number): string | undefined {
  const { all, on } = window.standReach ?? { all: [] };
  const el = all[n];
  const nameOf = (one: Element) => {
    const said = (one.getAttribute("aria-label") ?? one.textContent ?? "").trim();
    return `${one.localName}.${one.classList[0] ?? ""} “${said.replace(/\s+/g, " ").slice(0, 40)}”`;
  };
  if (!(on instanceof Element)) return `${nameOf(el)} hears no press at its middle`;
  // A label hands the press on to its field.
  if (el.contains(on) || on.closest("label")?.contains(el)) return undefined;
  // Under what has just been opened it can't be pressed, and is not meant to be. Nor is the place of the page
  // in the Mac app's Browser, which the Mac draws over it.
  const opened = on.closest(".popup, .dim, [data-over], [role=presentation]:empty, #stand-site");
  if (opened && !opened.contains(el)) return undefined;
  return `${nameOf(el)} can't be pressed: ${nameOf(on)} lies over it`;
}

/** Presses the middle of every button with a real mouse, and says which ones something else lies over. */
export async function covered(page: Page): Promise<string[]> {
  const found: string[] = [];
  const count = await page.evaluate(reach);
  for (let n = 0; n < count; n++) {
    const at = await page.evaluate(aim, n);
    if (!at) continue;
    await page.evaluate(() => {
      if (window.standReach) window.standReach.on = undefined;
    });
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();
    const over = await page.evaluate(hit, n);
    if (over) found.push(over);
  }
  return found;
}

// ---- What is typed, through every size of the window

const FIELDS = "input:not([type=file], [type=checkbox], [type=radio]), textarea";

/** What can be seen of the fields, with what is in each, and of the headings and parts by their names. */
function read(fields: string): string[] {
  const seen = (what: string) =>
    [...document.querySelectorAll<HTMLInputElement>(what)].filter(
      (el) => el.checkVisibility() && !el.closest("[inert], [aria-hidden=true], .sr-only"),
    );
  return [
    ...seen(fields).map((el) => `${el.ariaLabel ?? el.placeholder}: ${el.value}`),
    ...seen("section[aria-label], h2, h3").map((el) => el.ariaLabel ?? el.textContent ?? ""),
  ];
}

/** Writes into each field, makes the window small and large again, and says what is not as it was. */
export async function kept(page: Page, settled: () => Promise<void>): Promise<string[]> {
  const from = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const fields = page.locator(FIELDS);
  for (let n = 0; n < (await fields.count()); n++) {
    const can = await page.evaluate(write, { fields: FIELDS, n });
    if (can) await page.keyboard.type("so ");
  }
  await settled();
  const before = await page.evaluate(read, FIELDS);
  for (const width of [940, 700, 390, 700, 940, from.width]) {
    await page.setViewportSize({ width, height: from.height });
    await settled();
  }
  const after = await page.evaluate(read, FIELDS);
  return before.filter((one) => !after.includes(one)).map((one) => `lost on the way: ${one}`);
}

/** Puts the keyboard into one of them, if it is there to be written in. */
function write({ fields, n }: { fields: string; n: number }): boolean {
  const el = document.querySelectorAll<HTMLInputElement>(fields)[n];
  if (!el?.checkVisibility() || el.closest("[inert], [aria-hidden=true]") || el.readOnly)
    return false;
  el.focus();
  return document.activeElement === el;
}

// ---- The window's edge, dragged

/**
 * Drags the window's edge with the app's own motion on, and says by how much the page's outline, or the
 * message box, was not where the page is in the worst frame.
 */
export async function trails(page: Page): Promise<string[]> {
  await page.evaluate(() => {
    // The stand holds all still.
    document.querySelector("html > style")?.remove();
  });
  // What was opened on the way here has come to rest.
  await page.waitForTimeout(600);
  await page.evaluate(follow);
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  // Fast, then so slowly that it stands still between two steps.
  for (const [step, pause] of [
    [6, 16],
    [40, 260],
  ])
    for (let w = width; w >= 620; w -= step) {
      await page.setViewportSize({ width: w, height });
      await page.waitForTimeout(pause);
    }
  return page.evaluate(() => window.standTrails ?? ["nobody looked"]);
}

/** Looks at each frame from now on. */
function follow(): void {
  const found: string[] = [];
  window.standTrails = found;
  let worst = 2;
  const look = () => {
    const at = document.querySelector(".app-main")?.getBoundingClientRect();
    const sheet = document.querySelector<SVGPathElement>(".sheet")?.getBBox();
    if (at && sheet) {
      const by = Math.max(Math.abs(sheet.x - at.x), Math.abs(sheet.x + sheet.width - at.right));
      if (by > worst) {
        worst = by;
        found.splice(0, 1, `the page's outline is ${Math.round(by)} px beside it at ${innerWidth}`);
      }
    }
    requestAnimationFrame(look);
  };
  look();
}
