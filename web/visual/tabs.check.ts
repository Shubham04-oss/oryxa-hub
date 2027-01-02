// The row of tabs as it moves, in a real browser, frame by frame: the words of a tab are in its outline in
// every frame that is painted, whatever moves them, and with less motion asked for each stands in its new
// place at once. node web/visual/tabs.check.ts [words of a name]
import type { Page } from "playwright";
import { SCREENS } from "./screens.ts";
import { opened, served } from "./shoot.ts";

const OPEN = [
  { id: "reminder" },
  { id: "gift" },
  { id: "receipts" },
  { id: "launch", shared: true },
];
const SIZES: [number, number][] = [
  [1280, 820],
  [1000, 700],
  [700, 700],
  [380, 480],
];

declare global {
  interface Window {
    /** Each painted frame: where every tab's words are, and how far that is from where they belong. `page` is
     * how far the open one's are from the page's own outline. */
    standTabs?: { at: string; off: number; whose: string; page: number }[];
  }
}

/** Has the page move as it does for a person, and looks at every frame from then on. Runs in the page. */
function watch(): void {
  for (const { cssRules } of document.styleSheets)
    for (const rule of cssRules)
      if (rule instanceof CSSStyleRule && rule.selectorText.startsWith("*, "))
        rule.parentStyleSheet?.deleteRule([...cssRules].indexOf(rule));
  const numbers = (path: Element) =>
    (
      getComputedStyle(path)
        .getPropertyValue("d")
        .match(/-?[\d.]+/g) ?? []
    ).map(Number);
  /** From the foot of its left side to that of its right one, and how far it leans: as `folder` in room.ts has them. */
  const behind = (path: Element) => {
    const d = numbers(path);
    const by = Number.parseFloat(getComputedStyle(path).getPropertyValue("translate")) || 0;
    return { l: d[2] + by, r: d[20] + by, lean: d[8] - d[2] };
  };
  const look = () => {
    const sheet = document.querySelector(".sheet");
    const d = sheet ? numbers(sheet) : [];
    const bump = { l: d[8], r: d[26], lean: d[14] - d[8] };
    const backs = [...document.querySelectorAll(".tab-back")].map(behind);
    const all = [...document.querySelectorAll<HTMLElement>(".chat-tab")].map((tab) => {
      const words = tab.querySelector(".tab-in")?.getBoundingClientRect() ?? new DOMRect();
      const far = ({ l, r, lean }: typeof bump) =>
        Math.max(Math.abs(words.left - l - 12 - (lean / 24) * 13), Math.abs(r - 20 - words.right));
      const page = tab.matches("[data-open]") ? far(bump) : 0;
      // The open one has none behind the page while it is in the hand.
      const off = tab.matches("[data-open][data-pulled]") ? 0 : Math.min(...backs.map(far));
      const whose = tab.querySelector("[role=tab]")?.getAttribute("aria-label") ?? "";
      return { off, whose, page, at: words.left.toFixed(1) };
    });
    const worst = all.toSorted((a, b) => b.off - a.off)[0];
    const at = all.map(({ at }) => at).join(" ");
    const page = Math.max(0, ...all.map(({ page }) => page));
    window.standTabs?.push({ off: worst?.off ?? 0, whose: worst?.whose ?? "", page, at });
  };
  window.standTabs = [];
  const painted = new MessageChannel();
  painted.port1.onmessage = look;
  const next = () =>
    requestAnimationFrame(() => {
      painted.port2.postMessage(0);
      next();
    });
  next();
}

type Found = { frames: number; places: number; off: number; whose: string; page: number };
/** What was seen since the last time. */
const seen = (page: Page): Promise<Found> =>
  page.evaluate(() => {
    const all = window.standTabs?.splice(0) ?? [];
    const worst = all.toSorted((a, b) => b.off - a.off)[0];
    return {
      frames: all.length,
      // Without the frames that have none.
      places: new Set(all.flatMap(({ at }) => at || [])).size,
      off: worst?.off ?? 0,
      whose: worst?.whose ?? "",
      page: Math.max(0, ...all.map(({ page }) => page)),
    };
  });

/** Presses what is there by a script: the pointer has its own ways below. */
const press = (what: string) => (page: Page) =>
  page.evaluate((what) => document.querySelector<HTMLElement>(what)?.click(), what);
const tell = (kind: string, detail?: unknown) => (page: Page) =>
  page.evaluate(
    ([kind, detail]) => {
      dispatchEvent(new CustomEvent(`oryxa-hub:${kind}`, { detail }));
    },
    [kind, detail] as const,
  );
/** Takes one with the pointer, moves it far to the right and back to the left, and lets go. */
const drag = (which: string) => async (page: Page) => {
  const at = await page.evaluate((which) => {
    const { x, width } = document.querySelector(which)?.getBoundingClientRect() ?? new DOMRect();
    return x + Math.min(60, width / 2);
  }, which);
  await page.mouse.move(at, 28);
  await page.mouse.down();
  for (const to of [320, -480])
    for (let step = 1; step <= 24; step++) {
      await page.mouse.move(at + (to * step) / 24, 28);
      await page.waitForTimeout(8);
    }
  await page.mouse.up();
};

/**
 * What is done, and how many places a tab may stand in with less motion: the one before, and those it is put in.
 * `opens`: the page's outline glides from one tab to another then, whose words are there already.
 */
const ways: [name: string, does: (page: Page) => Promise<unknown>, calm: number, opens?: true][] = [
  ["another one opens", tell("tab", "previous"), 2, true],
  ["a new one", tell("tab", "new"), 3, true],
  ["the open one closes", press("[data-open] .tab-shut"), 3],
  ["one behind closes", press(".chat-tab:not([data-open]) .tab-shut"), 3],
  ["the sidebar goes", tell("toggle-sidebar"), 3],
  ["the sidebar comes", tell("toggle-sidebar"), 3],
  ["a tool opens", press('.rail [data-tool="files"]'), 3],
  ["a tool closes", press('.tool [aria-label="Close"]'), 3],
  ["the open one is dragged", drag(".chat-tab[data-open]:not([data-main])"), Infinity],
  ["one behind is dragged", drag(".chat-tab:not([data-open], [data-main])"), Infinity],
  [
    "one after the other",
    async (page) => {
      for (const does of [tell("tab", "new"), press("[data-open] .tab-shut"), tell("tab", 1)]) {
        await does(page);
        await page.waitForTimeout(120);
      }
    },
    Infinity,
    true,
  ],
];

const wanted = process.argv.slice(2).join(" ");
let wrong = 0;
const say = (name: string, says: string[]) => {
  if (says.length) wrong += 1;
  console.log([`${says.length ? "WRONG" : "right"}  ${name}`, ...says].join("\n       "));
};
const screen = {
  ...SCREENS.MainTalk,
  path: "/chat/gift",
  world: { ...SCREENS.MainTalk.world, storage: { "oryxa.tabs:p1": OPEN } },
};
await served(async (browser, origin) => {
  for (const calm of [false, true])
    for (const size of SIZES)
      await opened(browser, origin, { look: "light", size, screen }, async ({ page, notes }) => {
        if (calm) await page.emulateMedia({ reducedMotion: "reduce" });
        await page.evaluate(watch);
        for (const [name, does, places, opens] of ways) {
          const title = `${size.join("x")}${calm ? ", less motion" : ""}: ${name}`;
          if (wanted && !title.includes(wanted)) continue;
          await seen(page);
          await does(page);
          await page.waitForTimeout(900);
          const found = await seen(page);
          const says = [...notes];
          notes.clear();
          if (found.off > 1)
            says.push(
              `the words of ${found.whose} were ${found.off.toFixed(1)} px off their outline`,
            );
          if (!opens && found.page > 1)
            says.push(`the page's outline was ${found.page.toFixed(1)} px off the open one`);
          if (calm && found.places > places) says.push(`they stood in ${found.places} places`);
          if (!found.frames) says.push("no frame was painted");
          say(title, says);
        }
      });
  // The second time, all of it stands where it stays from the first frame on.
  for (const path of ["/chat/main", "/chat/gift", "/shared/launch"]) {
    const title = `the start in ${path}`;
    if (wanted && !title.includes(wanted)) continue;
    const at = { look: "light", size: SIZES[0], screen: { ...screen, path } } as const;
    await opened(browser, origin, at, async ({ page }) => {
      await page.addInitScript(watch);
      await page.goto(origin + path, { waitUntil: "load" });
      await page.waitForTimeout(3000);
      const { places } = await seen(page);
      say(title, places === 1 ? [] : [`they stood in ${places} places`]);
    });
  }
});
console.log(wrong ? `${wrong} wrong` : "All right");
process.exit(wrong ? 1 : 0);
