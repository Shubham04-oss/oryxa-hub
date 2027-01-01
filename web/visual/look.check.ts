// How the app answers the hand and moves, in a real browser: what is pressed gives way and eases, with the whole
// of it still to press; the drawn moves take their times, and the look changes in one frame; and what a person
// can ask of their Mac (more contrast, less to see through) holds.
// node web/visual/look.check.ts [press | moves | asked] [the names of screens, for press]
import type { Browser, Page } from "playwright";
import { SCREENS } from "./screens.ts";
import { opened, served, settled } from "./shoot.ts";

declare global {
  interface Window {
    /** What has moved since `watch`. */
    standRan?: string[];
  }
}

const SIZE: [number, number] = [1280, 820];
const still = (page: Page) => page.evaluate(settled);

/** Takes away the stand's own rule that nothing moves (`styles` in page.ts). Runs in the page. */
function moves(): void {
  for (const { cssRules } of document.styleSheets)
    for (const rule of cssRules)
      if (rule instanceof CSSStyleRule && rule.cssText.includes("caret-color: transparent"))
        rule.parentStyleSheet?.deleteRule([...cssRules].indexOf(rule));
}

/** Everything that can be pressed and does not give way, does not ease, or jumps as it does. Runs in the page. */
function stiff(): string[] {
  // A script can't point or press, so each rule for that holds for an attribute too.
  const rules = (list: CSSRuleList): void => {
    for (const rule of list) {
      if (rule instanceof CSSStyleRule)
        rule.selectorText = rule.selectorText
          .replace(/:hover/g, ":is(:hover, [data-points])")
          .replace(/:active/g, ":is(:active, [data-presses])");
      if ("cssRules" in rule) rules(rule.cssRules as CSSRuleList);
    }
  };
  for (const sheet of document.styleSheets) rules(sheet.cssRules);
  const halt = document.createElement("style");
  halt.textContent = "*, *::before, *::after { transition: none !important }";
  document.documentElement.append(halt);

  const PRESSED =
    "button, a[href], label.pick-row, [role=radio], [role=checkbox], [role=switch], [role=option], [role^=menuitem]";
  /** The place of the Mac's own page, and what a hand drags: neither is a button to look at. */
  const STAYS = ".mac-page, .small-window-move";
  const EASED = [
    "background-color",
    "background-image",
    "box-shadow",
    "color",
    "opacity",
    "text-decoration-color",
  ];
  const found = new Map<string, string>();
  const nameOf = (el: Element) => {
    const own = el.classList[0] ?? `${el.localName} in .${el.parentElement?.classList[0]}`;
    return `${own} “${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}”`;
  };
  const styleOf = (el: Element) => {
    const style = getComputedStyle(el);
    return EASED.map((name) => style.getPropertyValue(name));
  };
  const placesIn = (el: Element) =>
    [el, ...el.querySelectorAll("*")].map((one) => one.getBoundingClientRect());

  for (const el of document.querySelectorAll<HTMLElement>(PRESSED)) {
    if (
      el.matches(`${STAYS}, :disabled, [aria-disabled=true], [data-disabled]`) ||
      el.closest("[inert], [hidden]") ||
      !el.checkVisibility({ visibilityProperty: true })
    )
      continue;
    const kind = nameOf(el).split(" “")[0];
    if (found.has(kind)) continue;
    const [was, at] = [styleOf(el), placesIn(el)];
    if (!at[0].width) continue;
    el.toggleAttribute("data-points", true);
    const changed = EASED.filter((_, i) => styleOf(el)[i] !== was[i]);
    halt.disabled = true;
    const { transitionProperty, transitionDuration } = getComputedStyle(el);
    const takes = transitionDuration.split(", ");
    const eased = transitionProperty
      .split(", ")
      .filter((_, i) => Number.parseFloat(takes[i % takes.length]) > 0);
    halt.disabled = false;
    el.toggleAttribute("data-points", false);
    const snaps = changed.filter((name) => !eased.includes(name));
    if (snaps.length) found.set(kind, `${nameOf(el)} changes its ${snaps.join(", ")} at once`);

    const isFaint = Number(getComputedStyle(el).opacity);
    el.toggleAttribute("data-presses", true);
    const now = placesIn(el);
    const less = 1 - now[0].width / at[0].width;
    const ends = getComputedStyle(el, "::after");
    // A link in a text is fainter, as it can't be smaller.
    const gives = Math.abs(less - 0.015) < 0.004 || Number(getComputedStyle(el).opacity) < isFaint;
    if (!gives) found.set(kind, `${nameOf(el)} does not give way`);
    else if (now.some((one, i) => at[i].width && far(one, at[i]) > reach(at[0])))
      found.set(kind, `${nameOf(el)}: something in it jumps as it is pressed`);
    else if (less > 0.001 && (ends.position !== "absolute" || Number.parseFloat(ends.top) > -0.1))
      found.set(kind, `${nameOf(el)} takes no click at its edge`);
    el.toggleAttribute("data-presses", false);
  }
  return [...found.values()];

  function far(a: DOMRect, b: DOMRect): number {
    const middle = ({ x, y, width, height }: DOMRect) => [x + width / 2, y + height / 2];
    const [[ax, ay], [bx, by]] = [middle(a), middle(b)];
    return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
  }
  function reach({ width, height }: DOMRect): number {
    return Math.max(width, height) * 0.0076 + 1;
  }
}

/** What moves from now on, with the times it takes. Runs in the page. */
function watch(): void {
  const ran: string[] = [];
  window.standRan = ran;
  const note = (event: Event) => {
    const el = event.target as Element;
    for (const move of el.getAnimations()) {
      const effect = move.effect as KeyframeEffect;
      const [from] = effect.getKeyframes();
      const what = move instanceof CSSTransition ? move.transitionProperty : undefined;
      const name = what ?? (move as CSSAnimation).animationName;
      const at = el.classList[0] ?? `${el.localName} in .${el.parentElement?.classList[0]}`;
      const curve = what ? effect.getTiming().easing : from.easing;
      const line = `${name} of ${at}: ${effect.getTiming().duration} ${curve} from ${from.transform}`;
      if (!ran.includes(line)) ran.push(line);
    }
  };
  for (const kind of ["transitionrun", "animationstart"]) addEventListener(kind, note, true);
}
/** What of these did not run, or ran otherwise. */
const missing =
  (...moves: string[]) =>
  async (page: Page) => {
    const ran = await page.evaluate(() => window.standRan ?? []);
    return moves.filter((move) => !ran.includes(move)).map((move) => `no ${move}, but ${ran}`);
  };

/** Has the browser say that the person asked for this (`prefers-contrast: more`). */
async function asks(page: Page, name: string, value: string) {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", { features: [{ name, value }] });
}

/** Grounds that what is behind them shows through. Runs in the page. */
function seeThrough(): string[] {
  const found = new Set<string>();
  for (const el of document.querySelectorAll("body *")) {
    if (!el.checkVisibility({ visibilityProperty: true }) || el.closest("#stand-site")) continue;
    const { backgroundColor, backdropFilter } = getComputedStyle(el);
    const alpha = Number(/^rgba\(.*, ([\d.]+)\)$/.exec(backgroundColor)?.[1] ?? 1);
    // A tint is meant to be one.
    if (backdropFilter !== "none" || (alpha > 0.5 && alpha < 1))
      found.add(`.${el.classList[0]} is ${backgroundColor}, ${backdropFilter}`);
  }
  return [...found];
}

const CURVE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
type Check = {
  title: string;
  screen: string;
  /** Before its steps. */
  first?(page: Page): Promise<unknown>;
  finds(page: Page): Promise<string[]>;
};
const PAGES = Object.keys(SCREENS).filter(
  (name) => !SCREENS[name].board && !SCREENS[name].path.startsWith("/visual/"),
);
const asked = process.argv.slice(2).filter((word) => !word.startsWith("--"));
const named = asked.filter((word) => SCREENS[word]);
const begins = async (page: Page) => {
  await page.evaluate(moves);
  await page.evaluate(watch);
};
const PARTS: Record<string, Check[]> = {
  press: (named.length ? named : PAGES).map((screen) => ({
    title: screen,
    screen,
    finds: async (page) => {
      await page.evaluate(moves);
      return page.evaluate(stiff);
    },
  })),
  moves: [
    {
      title: "a page that is one sheet comes to rest as it opens",
      screen: "MainTalk",
      first: begins,
      finds: async (page) => {
        await page.getByRole("link", { name: "Agents", exact: true }).first().click();
        await still(page);
        return missing(`room of g in .outlines: 360 ${CURVE} from scale(0.985)`)(page);
      },
    },
    {
      title: "each step of signing in comes up",
      screen: "SignCode",
      first: begins,
      finds: missing(
        "rise of stairs-says: 550 cubic-bezier(0.2, 0.9, 0.2, 1) from translateY(70px) scale(0.92)",
      ),
    },
    {
      title: "what was just done comes from a little under its place",
      screen: "SetMemoryEdit",
      first: begins,
      finds: missing(`transform of toast: 220 ${CURVE} from translateY(10px)`),
    },
    {
      // `rotate` has the browser draw the window anew for each frame, for as long as an agent works.
      title: "what turns costs nothing",
      screen: "MainTalk",
      finds: async (page) => {
        await page.evaluate(moves);
        return page.evaluate(() =>
          [...document.querySelectorAll(".ring")]
            .flatMap((ring) => ring.getAnimations())
            .map((turn) => Object.keys((turn.effect as KeyframeEffect).getKeyframes()[1]))
            .filter((of) => of.includes("rotate"))
            .map((of) => `the ring turns by ${of}`),
        );
      },
    },
    ...["Home", "MainTalk", "SetYou", "AgentsOpen"].map((screen) => ({
      title: `the whole of ${screen} has the other look at once`,
      screen,
      finds: async (page: Page) => {
        await page.evaluate(moves);
        return page.evaluate(() => {
          const key = "oryxa.look";
          const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
          const look = document.documentElement.dataset.look === "dark" ? "light" : "dark";
          localStorage.setItem(key, JSON.stringify({ ...kept, look }));
          dispatchEvent(new StorageEvent("storage", { key }));
          const late = document.getAnimations().filter((move) => move instanceof CSSTransition);
          const isTurned = document.documentElement.dataset.look === look;
          return [
            ...(isTurned ? [] : ["it stays as it was"]),
            ...late.map(({ transitionProperty, effect }) => {
              const of = (effect as KeyframeEffect).target;
              return `${transitionProperty} of .${of?.classList[0]} eases over`;
            }),
          ];
        });
      },
    })),
  ],
  asked: [
    {
      title: "with more contrast a field in use is told from the others",
      screen: "SetYou",
      finds: async (page) => {
        await asks(page, "prefers-contrast", "more");
        return page.evaluate(() => {
          const field = document.querySelector<HTMLElement>(".field");
          const ring = () => field && getComputedStyle(field).boxShadow;
          const was = ring();
          field?.focus();
          return !was || ring() === was ? [`a field has ${was}, in use or not`] : [];
        });
      },
    },
    {
      title: "with more contrast the button that waits can be read",
      screen: "SignIn",
      finds: async (page) => {
        await asks(page, "prefers-contrast", "more");
        return page.evaluate(() => {
          const button = document.querySelector(".cap.waiting");
          if (!button) return ["no button waits"];
          const { color, backgroundColor, opacity } = getComputedStyle(button);
          const light = (words: string) => {
            const [r, g, b] = (words.match(/[\d.]+/g) ?? [])
              .map((part) => Number(part) / 255)
              .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
          };
          const [a, b] = [light(color), light(backgroundColor)];
          const ratio = Math.max(a / b, b / a);
          return opacity !== "1" || ratio < 4.5 ? [`${ratio} to 1, at ${opacity}`] : [];
        });
      },
    },
    ...["MainTalk", "Home", "BoxSeat", "SetNotifyRing"].map((screen) => ({
      title: `with less to see through, nothing shows through on ${screen}`,
      screen,
      finds: async (page: Page) => {
        await asks(page, "prefers-reduced-transparency", "reduce");
        return page.evaluate(seeThrough);
      },
    })),
    ...[
      ["SetNotify", ".switch"],
      ["BoxSeat", ".segment"],
      ["SetModels", ".seat-step"],
    ].map(([screen, kind]) => ({
      title: `with the system's own colours each ${kind} says whether it is on`,
      screen,
      finds: async (page: Page) => {
        await asks(page, "forced-colors", "active");
        return page.evaluate((kind) => {
          const grounds = (on: boolean) => {
            const all = [...document.querySelectorAll(kind)].filter(
              (el) => el.matches("[data-checked], [data-on]") === on,
            );
            const bars = kind === ".seat-step" ? "::before" : undefined;
            // The system's colour replaces ours and keeps how much shows through, which nobody can tell.
            return all.map((el) =>
              getComputedStyle(el, bars).backgroundColor.match(/\d+/g)?.slice(0, 3).join(),
            );
          };
          const [on, off] = [grounds(true), grounds(false)];
          return !on.length || !off.length || on.some((ground) => off.includes(ground))
            ? [`on is ${on}, off is ${off}`]
            : [];
        }, kind);
      },
    })),
  ],
};

let wrong = 0;
async function one(browser: Browser, origin: string, { title, screen, first, finds }: Check) {
  const at = SCREENS[screen];
  const says = await opened(
    browser,
    origin,
    { look: "light", size: at.size ?? SIZE, screen: at },
    async ({ page }) => {
      await first?.(page);
      await at.steps?.(page);
      await still(page);
      return finds(page);
    },
  ).catch((error: Error) => [`stopped: ${error.message.split("\n")[0]}`]);
  if (says.length) wrong += 1;
  console.log([`${says.length ? "WRONG" : "right"}  ${title}`, ...says].join("\n       "));
}

const parts = Object.keys(PARTS).filter(
  (part) => asked.includes(part) || !asked.some((word) => PARTS[word]),
);
const queue = parts.flatMap((part) => PARTS[part]);
await served(async (browser, origin) => {
  // Vite makes the app's packages ready as they are first asked for, and loads the page again then.
  await opened(browser, origin, { look: "light", size: SIZE, screen: SCREENS.Home }, ({ page }) =>
    still(page),
  );
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await one(browser, origin, next);
  };
  await Promise.all(Array.from({ length: 3 }, work));
});
console.log(wrong ? `${wrong} wrong` : "All right");
process.exit(wrong ? 1 : 0);
