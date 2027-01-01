// The window itself, in a real browser: whether a mouse reaches every button of every page, whether what is
// open and typed outlives another size, and whether all of it moves with the window's edge.
// node web/visual/window.check.ts [press | walk | edge] [the names of screens]
import type { Browser, Page } from "playwright";
import { covered, kept, trails } from "./check.ts";
import { SCREENS } from "./screens.ts";
import { opened, served, settled } from "./shoot.ts";

type Size = [number, number];
const DRAWN: Size = [1280, 820];
const still = (page: Page) => page.evaluate(settled);
/** Longer than a card that has just come, or moved, takes no press (`useHeld` in src/ui.tsx). */
const pressed = async (page: Page) => {
  await page.waitForTimeout(900);
  return covered(page);
};

const PARTS: Record<
  string,
  { sizes: Size[]; on?: string[]; finds(page: Page): Promise<string[]> }
> = {
  // As drawn, two beside each other, one column, and the chat alone: each of `Size` in src/room.ts.
  press: { sizes: [DRAWN, [1000, 700], [760, 700], [390, 640]], finds: pressed },
  walk: { sizes: [DRAWN], finds: (page) => kept(page, () => still(page)) },
  edge: { sizes: [DRAWN], on: ["MainTalk", "Chat", "HomeOpen", "Mates"], finds: trails },
};

const asked = process.argv.slice(2).filter((word) => !word.startsWith("--"));
const names = asked.filter((word) => !PARTS[word]);
for (const name of names)
  if (!SCREENS[name]) throw new Error(`No screen is called ${name}. shoot.ts --list has them all.`);
/** A sheet of parts is no page that anybody presses or writes on. */
const PAGES = Object.keys(SCREENS).filter(
  (name) => !SCREENS[name].board && !SCREENS[name].path.startsWith("/visual/"),
);

const queue = Object.entries(PARTS)
  .filter(([part]) => asked.includes(part) || names.length === asked.length)
  .flatMap(([part, { sizes, on, finds }]) =>
    (names.length ? names : (on ?? PAGES)).flatMap((name) =>
      sizes.map((size) => ({ title: `${part}  ${name} ${size.join("x")}`, name, size, finds })),
    ),
  );

let wrong = 0;
async function one(
  browser: Browser,
  origin: string,
  { title, name, size, finds }: (typeof queue)[0],
) {
  const screen = SCREENS[name];
  const says = await opened(
    browser,
    origin,
    { look: "light", size, screen },
    async ({ page, notes }) => {
      await still(page);
      try {
        await screen.steps?.(page);
      } catch {
        // ponytail: what is not out at this size, as a card in a narrow window, is not looked at; the rest is.
        console.log(`       ${title}: not all the way to its state`);
      }
      await still(page);
      const found = await finds(page);
      return [...notes, ...found];
    },
  ).catch((error: Error) => [`stopped: ${error.message.split("\n")[0]}`]);
  if (says.length) wrong += 1;
  console.log([`${says.length ? "WRONG" : "right"}  ${title}`, ...says].join("\n       "));
}

await served(async (browser, origin) => {
  // Vite makes the app's packages ready as they are first asked for, and loads the page again then.
  await opened(browser, origin, { look: "light", size: DRAWN, screen: SCREENS.Home }, ({ page }) =>
    still(page),
  );
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await one(browser, origin, next);
  };
  await Promise.all(Array.from({ length: 4 }, work));
});
console.log(wrong ? `${wrong} wrong` : "All right");
process.exit(wrong ? 1 : 0);
