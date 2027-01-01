// What only a real browser can say of a screen, as where a press lands and where the keyboard is: each goes
// on from the drawn state, and tells what is wrong. They run with the pictures, at every size.
import type { Page } from "playwright";
import type { OpenItem } from "../src/data/inbox.ts";
import { covered } from "./check.ts";
import { LETTER, type World } from "./world.ts";

export type Proof = (page: Page, hub: World, tell: (wrong: string) => void) => Promise<void>;

/** Longer than a card that has moved takes no press (`useHeld` in src/ui.tsx). */
const HELD = 900;

/** Home while the hub does not say which chat that is: what it says, and its way out, can be read and pressed. */
export const homeLost: Proof = async (page, _hub, tell) => {
  await page.route("**/eve/v1/hub/main", (route) => route.fulfill({ status: 503, body: "" }));
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: "/" })),
  );
  await page.getByRole("button", { name: "Try again", exact: true }).waitFor();
  for (const wrong of await covered(page)) tell(`without the hub: ${wrong}`);
};

/** Home's cards: no press is for another one than was there, and no yes for words that are cut off. */
export const homeOpen: Proof = async (page, hub, tell) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true }).first();
  const where = () =>
    page.evaluate(() => {
      const on = document.activeElement;
      return on === document.body ? "" : (on?.getAttribute("aria-label") ?? on?.textContent ?? "");
    });
  /** The hub has these now, and the page has read it. */
  const waits = async (...open: OpenItem[]) => {
    hub.open = open;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const isThere = (title: string) =>
      document.querySelector(".pile-card .pile-press")?.getAttribute("aria-label") === title;
    await page.waitForFunction(isThere, open[0].title);
  };
  const site = (id: string, title: string, address: string): OpenItem => ({
    ...{ ...LETTER, id, title, tool: "browser_open", conversationId: "office" },
    prompt: address,
  });

  const first = site("one", "Open this page?", "https://a.example");
  await waits(first, LETTER);
  await button(LETTER.title).click();
  await waits(LETTER);
  await page.waitForTimeout(HELD);
  await waits(first, LETTER);
  const at = await button("Not now").boundingBox();
  if (at) await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await page.waitForTimeout(HELD);
  if (!hub.open.includes(LETTER)) tell("a press answers a card that has just moved there");

  await waits(site("two", "Open that page?", "https://b.example"), first);
  await page.waitForTimeout(HELD);
  // As someone who walks there by keyboard.
  await page.keyboard.press("Tab");
  await button("Not now").press("Enter");
  await page.waitForTimeout(HELD);
  const on = await where();
  if (on !== first.title) tell(`after a no the keyboard is on “${on || "nothing"}”`);

  const long = `https://calendar.example/share/accept/?${"on=friday&".repeat(3)}to=x%40y.example`;
  await waits(site("long", "Open this one?", long));
  await page.waitForTimeout(HELD);
  // A wide card has room for all of it.
  const isCut = await page.evaluate(() => {
    const line = document.querySelector(".pile-card .postcard-line");
    return !!line && line.scrollHeight > line.clientHeight + 1;
  });
  await button("Open it").click();
  await page.waitForTimeout(HELD);
  if (isCut !== page.url().endsWith("/inbox?item=long") || isCut !== hub.open.length > 0)
    tell(`an address that the card ${isCut ? "cuts off" : "shows whole"} is taken for the other`);
};
