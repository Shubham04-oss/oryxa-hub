// The Mac app's own Browser, in a real browser, frame by frame: its page is drawn over ours at a place that
// we tell. It is never over something of ours that is open, never away while nothing lies over it, never
// outside its sheet, and nothing is worked out once all stands still. And ⌘L leads to its address from every
// page. node web/visual/tools.check.ts [words of a name]
import type { Page } from "playwright";
import { SCREENS } from "./screens.ts";
import { opened, served } from "./shoot.ts";

declare global {
  interface Window {
    /** What was wrong in each painted frame, and how many frames the app itself has asked for. */
    standSite?: { wrong: string[]; asked: number; seen: number };
  }
}

/** Has the page move as it does for a person, and looks at every frame from then on. Runs in the page. */
function watch(): void {
  // The stand's own (`styles` in page.ts).
  for (const { cssRules } of document.styleSheets)
    for (const rule of cssRules)
      if (rule instanceof CSSStyleRule && rule.cssText.includes("caret-color: transparent"))
        rule.parentStyleSheet?.deleteRule([...cssRules].indexOf(rule));
  const now: NonNullable<Window["standSite"]> = { wrong: [], asked: 0, seen: 0 };
  window.standSite = now;
  const own = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (act) => {
    now.asked += 1;
    return own(act);
  };
  const OURS =
    ".box, .popup, .dim, [data-over], .drawer, .side[data-lies], .toast:not([data-visible=false])";
  const look = () => {
    now.seen += 1;
    const site = document.querySelector<HTMLElement>("#stand-site:not([hidden])");
    const room = document.querySelector(".mac-page")?.getBoundingClientRect();
    const at = (site ?? undefined)?.getBoundingClientRect();
    const box = at ?? room;
    if (!box) return;
    const over = [...document.querySelectorAll(OURS)].find((el) => {
      const its = el.getBoundingClientRect();
      if (!its.width || !el.checkVisibility({ visibilityProperty: true })) return false;
      return (
        its.left < box.right - 1 &&
        its.right > box.left + 1 &&
        its.top < box.bottom - 1 &&
        its.bottom > box.top + 1
      );
    });
    const sheet = [...document.querySelectorAll(".sheet")].at(-1);
    const [d] = sheet ? getComputedStyle(sheet).getPropertyValue("d").split(/z/i) : [""];
    const left = Math.min(
      ...(d.match(/-?[\d.]+/g) ?? []).filter((_, i) => i % 2 === 0).map(Number),
    );
    const name = over && `${over.localName}.${over.classList[0]}`;
    if (at && !room) now.wrong.push("the page is there without its tool");
    else if (at && name) now.wrong.push(`the page lies over ${name}`);
    else if (!at && !name) now.wrong.push("the page is away, and nothing lies over it");
    else if (at && at.left < left - 1)
      now.wrong.push(`the page is ${Math.round(left - at.left)} px outside its sheet`);
  };
  const painted = new MessageChannel();
  painted.port1.onmessage = look;
  const next = () =>
    own(() => {
      painted.port2.postMessage(0);
      next();
    });
  next();
}

/** What the Mac app's menu sends. */
const tell = (kind: string) => (page: Page) =>
  page.evaluate((kind) => void dispatchEvent(new Event(`oryxa-hub:${kind}`)), kind);
const button = (name: string | RegExp) => (page: Page) =>
  page.getByRole("button", { name, exact: true }).first().click();
const keys = (key: string) => (page: Page) => page.keyboard.press(key);
type Way = [name: string, does: (page: Page) => Promise<unknown>];
const SIDEBAR: Way[] = [
  ["the sidebar comes, by the menu", tell("toggle-sidebar")],
  ["the sidebar goes, by the menu", tell("toggle-sidebar")],
];
const REST: Way[] = [
  ["the page fills the window", button("Fill the window")],
  ["and is beside the chat again", button("Back beside the chat")],
  ["who answers is picked", button(/^Who answers/)],
  ["and that closes", keys("Escape")],
  ["Search", keys("Meta+k")],
  ["and that closes", keys("Escape")],
  [
    "two toasts over each other",
    async (page) => {
      await page.locator('.rail [data-tool="times"]').click();
      for (let n = 0; n < 2; n++) {
        await page.locator(".slip-open").first().click();
        await button("Remove")(page);
      }
      await page.locator('.rail [data-tool="browser"]').click();
    },
  ],
  ["and those go", (page) => page.waitForTimeout(9000)],
  [
    "Settings",
    (page) =>
      page.evaluate(
        () => void dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: "/settings" })),
      ),
  ],
];
const SIZES: [size: [number, number], ways: Way[]][] = [
  [
    [1280, 820],
    [...SIDEBAR, ...REST],
  ],
  [
    [860, 760],
    [...SIDEBAR, ...REST.slice(2)],
  ],
  [
    [520, 760],
    [...SIDEBAR, ...REST.slice(2, 6), ...REST.slice(8)],
  ],
];

const wanted = process.argv.slice(2).join(" ");
let wrong = 0;
const say = (name: string, says: readonly string[]) => {
  if (says.length) wrong += 1;
  console.log([`${says.length ? "WRONG" : "right"}  ${name}`, ...says].join("\n       "));
};
const AWAY = "the page is away, and nothing lies over it";
/** The same words once, with how many frames had them. It may come back a moment after a toast has slid out. */
const counted = (all: readonly string[]) =>
  [...new Set(all)].flatMap((one) => {
    const { length } = all.filter((each) => each === one);
    return one === AWAY && length < 8 ? [] : [`${one}, ${length} frames`];
  });

await served(async (browser, origin) => {
  const { Chat: screen } = SCREENS;
  for (const [size, ways] of SIZES)
    await opened(browser, origin, { look: "light", size, screen }, async ({ page, notes }) => {
      // Written over six lines, the message box reaches as high as the page's foot.
      await page.locator(".box textarea").fill("Six\nlines\nof\nwhat\nthey\nwrite");
      await page.evaluate(watch);
      const open: Way = ["the Browser opens", (page) => screen.steps?.(page) ?? Promise.resolve()];
      for (const [name, does] of [open, ...ways]) {
        const title = `${size.join("x")}: ${name}`;
        await does(page);
        await page.waitForTimeout(900);
        const found = await page.evaluate(async () => {
          const now = window.standSite;
          if (!now) return { wrong: ["nobody looked"], asked: 0 };
          const wrong = now.wrong.splice(0);
          now.asked = 0;
          await new Promise((done) => setTimeout(done, 500));
          return { wrong, asked: now.asked };
        });
        if (wanted && !title.includes(wanted)) continue;
        const idle = found.asked > 2 ? [`${found.asked * 2} frames a second once it is still`] : [];
        say(title, [...notes, ...counted(found.wrong), ...idle]);
        notes.clear();
      }
    });
  for (const size of [
    [1280, 820],
    [700, 700],
    [390, 640],
  ] as [number, number][])
    for (const at of [
      "Home",
      "Inbox",
      "Agents",
      "Mates",
      "Make",
      "Find",
      "MainTalk",
      "Shared",
      "Chat",
    ]) {
      const title = `${size.join("x")}: ⌘L on ${at}`;
      if (wanted && !title.includes(wanted)) continue;
      await opened(
        browser,
        origin,
        { look: "light", size, screen: SCREENS[at] },
        async ({ page, notes }) => {
          await SCREENS[at].steps?.(page);
          await tell("address")(page);
          await page.waitForTimeout(1200);
          const says = await page.evaluate(() => {
            const field = document.querySelector(".address-box input");
            const here = document.activeElement;
            if (!field) return ["the Browser did not open"];
            return here === field ? [] : [`the cursor is in ${here?.localName}.${here?.className}`];
          });
          say(title, [...notes, ...says]);
        },
      );
    }
});
console.log(wrong ? `${wrong} wrong` : "All right");
process.exit(wrong ? 1 : 0);
