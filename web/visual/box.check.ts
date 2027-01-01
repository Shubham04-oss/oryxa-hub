// What a person types lands in the message box, in a real browser: wherever they came from, whatever they
// pressed in it, and never out of another field. node web/visual/box.check.ts [words of a name]
import type { Locator, Page } from "playwright";
import { oldNewChat } from "./old-mac.ts";
import { SCREENS, type Screen } from "./screens.ts";
import { opened, served } from "./shoot.ts";
import { usual, type World } from "./world.ts";

type Way = {
  at: keyof typeof SCREENS;
  size?: [number, number];
  world?: Partial<World>;
  /** After the screen's own steps. */
  does?(page: Page): Promise<unknown>;
  /** The field that the words go to, where it is not the message box. */
  into?: string;
  /** What has the keyboard in place of a field. */
  stays?: string;
  /** What the address is by then. */
  on?: RegExp;
  /** What is not on the page any more. */
  gone?: string;
  /** What else is wrong by then, in words. */
  finds?(page: Page): Promise<string | undefined>;
};

const BOX = ".box textarea";
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const press = (name: string | RegExp) => (page: Page) => button(page, name).first().click();
const keys =
  (...all: string[]) =>
  async (page: Page) => {
    for (const key of all) await page.keyboard.press(key);
  };
const tell = (kind: string, detail?: unknown) => (page: Page) =>
  page.evaluate(
    ([kind, detail]) => {
      dispatchEvent(new CustomEvent(`oryxa-hub:${kind}`, { detail }));
    },
    [kind, detail] as const,
  );
const then =
  (...steps: ((page: Page) => Promise<unknown>)[]) =>
  async (page: Page) => {
    for (const step of steps) await step(page);
  };
const box = (page: Page): Locator => page.locator(BOX);
/** Presses so far below the top of a field's pill, and from its left. */
const pressAt = (pill: string, down: number, right?: number) => async (page: Page) => {
  const at = await page.evaluate((pill) => {
    const { x, y, width } = document.querySelector(pill)?.getBoundingClientRect() ?? new DOMRect();
    return { x, y, width };
  }, pill);
  await page.mouse.move(at.x + (right ?? at.width / 2), at.y + down);
  await page.mouse.down();
  await page.mouse.up();
};
const search = (words: string) => async (page: Page) => {
  await page.keyboard.press("Meta+k");
  await page.getByRole("combobox", { name: "Search, or ask Atlas" }).fill(words);
  await page.keyboard.press("Enter");
};
const old = (page: Page) =>
  page.evaluate(
    (script) => new Function(script.replace("ORIGIN", location.origin))(),
    oldNewChat("ORIGIN"),
  );
const tabsOf = (...ids: string[]) => ({
  storage: { "oryxa.tabs:p1": ids.map((id) => ({ id })) },
});
const given = (name: string, mb: number) => ({
  ...{ name, mimeType: "application/pdf", buffer: Buffer.alloc(mb * 1e6) },
});
const pause = (page: Page) => page.waitForTimeout(700);

const NEW = /\/chat\/(?!main)[\w-]{36}/;
const ways: Record<string, Way> = {
  "Home as it opens": { at: "Home" },
  "a chat as it opens": { at: "MainTalk" },
  "a shared chat as it opens": { at: "Shared" },
  "Cmd T in a chat": { at: "MainTalk", does: keys("Meta+t"), on: NEW },
  "Cmd T on Home": { at: "Home", does: keys("Meta+t"), on: NEW },
  "Cmd T in the Inbox": { at: "Inbox", does: keys("Meta+t"), on: NEW },
  "Cmd T from the field of a tool": {
    at: "ToolTimesAdd",
    does: then(
      (page) => page.locator(".tool textarea, .tool input").first().click(),
      keys("Meta+t"),
    ),
    on: NEW,
  },
  "the plus": { at: "MainTalk", does: press("New chat"), on: NEW },
  "the plus by the keyboard": {
    at: "MainTalk",
    does: then((page) => button(page, "New chat").first().focus(), keys("Enter")),
    on: NEW,
  },
  "the plus in the new chat": { at: "ChatNew", does: then(pause, press("New chat")) },
  "the Mac app's New Chat": { at: "MainTalk", does: tell("new-chat"), on: NEW },
  "the Mac app's New Chat from the Inbox": { at: "Inbox", does: tell("new-chat"), on: NEW },
  "the Mac app's New Chat from Settings": { at: "SetYou", does: tell("new-chat"), on: NEW },
  "the Mac app's New Chat in a new chat": {
    at: "MainTalk",
    does: then(tell("new-chat"), pause, press(/^Juno/), tell("new-chat")),
    on: NEW,
  },
  "Home from a chat, by the menu": { at: "MainTalk", does: then(tell("navigate", "/"), pause) },
  "Home from a chat, by the sidebar": {
    at: "MainTalk",
    does: then((page) => page.locator(".side").getByText("Home").click(), pause),
  },
  "a tab": {
    at: "MainTalk",
    world: tabsOf("train", "notes"),
    does: then((page) => page.getByRole("tab", { name: /^Notes/ }).click(), pause),
    on: /notes/,
  },
  "Cmd 2": {
    at: "MainTalk",
    world: tabsOf("train", "notes"),
    does: then(keys("Meta+2"), pause),
    on: /train/,
  },
  "Ctrl Tab out of a tool's field": {
    at: "ToolTimesAdd",
    world: tabsOf("train", "notes"),
    does: then(
      (page) => page.locator(".tool textarea, .tool input").first().click(),
      keys("Control+Tab"),
      pause,
    ),
    on: /train/,
  },
  "a tab out of the menu of more": {
    at: "MainTalk",
    size: [660, 700],
    world: tabsOf("train", "notes", "gift", "keyboard", "receipts", "reminder"),
    does: then(press(/more chats$/), (page) => page.getByRole("menuitem").first().click(), pause),
    on: /chat\/(?!main)/,
  },
  "an agent in the sidebar": {
    at: "MainTalk",
    does: then((page) => page.locator(".side").getByText("Juno").first().click(), pause),
    on: /receipts/,
  },
  "a new chat out of Search": { at: "MainTalk", does: then(search("new chat"), pause), on: NEW },
  "a chat out of Search": { at: "Home", does: then(search("notes for"), pause), on: /notes/ },
  "an agent in the drawer": {
    at: "MainTalk",
    size: [390, 640],
    does: then(
      press("Everything else"),
      (page) => page.getByRole("dialog").getByText("Juno").first().click(),
      pause,
    ),
    on: /receipts/,
  },
  "Home in the drawer": {
    at: "MainTalk",
    size: [390, 640],
    does: then(
      press("Everything else"),
      (page) => page.getByRole("dialog").getByText("Home").first().click(),
      pause,
    ),
  },
  "the plus at the smallest size": {
    at: "MainTalk",
    size: [380, 480],
    does: press("New chat"),
    on: NEW,
  },
  "Send by the pointer": {
    at: "MainTalk",
    does: then((page) => box(page).fill("One"), press("Send"), pause),
  },
  "Stop by the pointer": { at: "MainJob", does: then(press("Stop"), pause) },
  "Send by the keyboard": {
    at: "MainTalk",
    does: then((page) => box(page).fill("One"), keys("Tab", "Tab", "Enter"), pause),
  },
  "Send from Home": {
    at: "Home",
    does: then((page) => box(page).fill("One"), press("Send"), pause),
  },
  "another agent out of the box's menu": {
    at: "ChatNew",
    does: then(
      press(/^Atlas$/),
      pause,
      (page) => page.getByRole("menuitemradio", { name: /Juno/ }).click(),
      pause,
    ),
    on: NEW,
  },
  "another agent by its stamp": {
    at: "ChatNew",
    does: then(press(/^Juno, Receipts/), pause),
    on: NEW,
  },
  "the menu of who answers, left by Escape": {
    at: "MainTalk",
    does: then(press(/^Who answers/), pause, keys("Escape"), pause),
    gone: ".pop",
  },
  "the menu of who answers, after a pick": {
    at: "MainTalk",
    does: then(
      press(/^Who answers/),
      (page) => page.getByRole("radio", { name: /^Sonnet/ }).click(),
      keys("Escape"),
      pause,
    ),
  },
  "the menu of who answers, closed by its button": {
    at: "MainTalk",
    does: then(press(/^Who answers/), pause, press(/^Who answers/), pause),
    gone: ".pop",
  },
  "who reads a message in a shared chat": {
    at: "Shared",
    does: then(press(/^To: /), (page) => page.getByRole("menuitemradio").nth(2).click(), pause),
  },
  ...Object.fromEntries(
    [3, 12, 42, 53].map((down) => [
      `a press ${down} px down the box`,
      { at: "MainTalk", does: then(pressAt(".thread", 300, 5), pressAt(".box", down)) } as Way,
    ]),
  ),
  ...Object.fromEntries(
    [3, 14, 50, 61].map((down) => [
      `a press ${down} px down Home's box`,
      { at: "Home", does: then(pressAt(".app-main", 120, 9), pressAt(".box", down)) } as Way,
    ]),
  ),
  ...Object.fromEntries(
    [3, 55].flatMap((down) => [
      [
        `a press ${down} px down the field of Sign in`,
        {
          at: "SignIn",
          does: pressAt(".stairs-field", down, 120),
          into: ".stairs-field input",
        } as Way,
      ],
      [
        `a press ${down} px down the field of Name your team`,
        {
          at: "SignTeam",
          does: then(pressAt("h1", 5), pressAt(".stairs-field", down, 180)),
          into: ".stairs-field input",
        } as Way,
      ],
      [
        `a press ${down > 9 ? 47 : 3} px down the small window's box`,
        {
          at: "OutBar",
          does: then(pressAt(".bar-name", 5), pressAt(".bar-box", down > 9 ? 47 : 3)),
          into: ".bar-box input",
        } as Way,
      ],
      [
        `a press ${down} px down the box to a teammate`,
        { at: "Mates", does: pressAt(".write-to", down, 420), into: ".write-to input" } as Way,
      ],
    ]),
  ),
  ...Object.fromEntries(
    (["MainTalk", "Inbox", "SetYou"] as const).map((at) => [
      `an older Mac app's New chat from ${at}`,
      { at, does: then(old, pause), on: /start=true/ } as Way,
    ]),
  ),
  "an older Mac app's New chat on Home": { at: "Home", does: old, on: /main/ },
  "an older Mac app's New chat in an empty new one": {
    at: "MainTalk",
    does: then(keys("Meta+t"), pause, pressAt("h1", 5), old, pause),
    on: NEW,
  },

  // ---- The menu of who answers stands still while the Mac is slow to say what its apps have
  ...Object.fromEntries(
    [0, 1, 4, 9, -1].map((count) => [
      count < 0
        ? "the menu of who answers, of a Mac that never says its models"
        : `the menu of who answers, as ${count} models come late`,
      {
        at: "MainTalk",
        world: {
          mac: {
            ...usual.mac,
            checks: { claude: { status: "ready" }, codex: { status: "ready" } },
          },
        },
        does: then(
          (page) =>
            page.evaluate((count) => {
              const mac = window.thisMac;
              const late = <T>(given: T) =>
                new Promise<T>((done) => count >= 0 && setTimeout(done, 700, given));
              const efforts = ["low", "medium", "high"];
              if (!mac) return;
              mac.models = () =>
                late(
                  Array.from({ length: count }, (_, i) => ({
                    id: `${i}`,
                    name: `M ${i}`,
                    efforts,
                  })),
                );
              mac.usage = () => late({ at: "2026-12-31T05:00:00Z", week: { used: 61 } });
            }, count),
          press(/^Who answers/),
          pause,
          (page) =>
            page.evaluate(() => {
              const at = () =>
                document.querySelector(".pop[data-open]")?.getBoundingClientRect().top;
              const before = at();
              const moved = () => {
                const now = at();
                if (now !== undefined && now !== before)
                  document.documentElement.dataset.moved = `${before} to ${now}`;
                requestAnimationFrame(moved);
              };
              moved();
            }),
          pause,
          (page) => page.getByRole("radio", { name: "Codex" }).click(),
          pause,
          pause,
          keys("Escape"),
          pause,
        ),
        finds: (page) =>
          page.evaluate(() => {
            const { moved } = document.documentElement.dataset;
            return moved && `it moved from ${moved}`;
          }),
      } as Way,
    ]),
  ),

  // ---- Files
  "a file that can't go, among nine": {
    at: "MainTalk",
    does: then(
      (page) =>
        page
          .locator("input[type=file]")
          .setInputFiles([1, 2, 3, 4, 5, 9, 1, 1, 1].map((mb, i) => given(`${i} of ${mb} MB`, mb))),
      (page) => page.locator(".file-refused").waitFor(),
    ),
    finds: (page) =>
      page.evaluate(() => {
        const [tray, file] = [".composer-files", ".file-refused"].map(
          (one) => document.querySelector(one)?.getBoundingClientRect() ?? new DOMRect(),
        );
        const isSeen = file.left >= tray.left && file.right <= tray.right;
        return isSeen ? undefined : `it stands at ${file.left} in a tray up to ${tray.right}`;
      }),
  },
  "Enter as soon as five large files are dropped": {
    at: "MainTalk",
    does: then(
      (page) => box(page).fill("Look at these, "),
      (page) =>
        page.evaluate(() => {
          const dataTransfer = new DataTransfer();
          for (let i = 0; i < 5; i++)
            dataTransfer.items.add(new File([new Uint8Array(7.9e6)], `${i}.pdf`));
          dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
        }),
      keys("Enter"),
    ),
    finds: async (page) => {
      const there = await page.locator(".composer-files > li").count();
      return there === 5 ? undefined : `${there} files stand there`;
    },
  },

  // ---- And where it stays away
  "the field of a tool": {
    at: "ToolTimesAdd",
    does: then((page) => page.locator(".tool textarea, .tool input").first().click(), pause),
    into: ".tool :is(textarea, input)",
  },
  "the field of another tool, with the menu of who answers open before": {
    at: "ToolTimesAdd",
    does: then(
      press(/^Who answers/),
      pause,
      (page) => page.locator(".tool textarea, .tool input").first().click(),
      pause,
    ),
    into: ".tool :is(textarea, input)",
  },
  "what the keys brought somebody to": {
    at: "MainTalk",
    does: then((page) => button(page, /^Juno/).first().focus(), keys("Enter"), pause),
    on: /receipts/,
    stays: ".side-row",
  },
  "the field of Search": { at: "MainTalk", does: then(keys("Meta+k"), pause), into: ".find input" },
};

const WORDS = "hello";
async function look(way: Way, run: Parameters<Parameters<typeof served>[0]>) {
  const { at, size, world, does, on, gone, stays, finds, into = BOX } = way;
  const its: Screen = SCREENS[at];
  const screen = { ...its, world: { ...its.world, ...world } };
  const shot = {
    look: "dark" as const,
    screen,
    size: size ?? its.size ?? ([1280, 820] as [number, number]),
  };
  return opened(...run, shot, async ({ page, notes }) => {
    const says: string[] = [];
    try {
      await screen.steps?.(page);
      await does?.(page);
      // As soon as a person could.
      await page.waitForTimeout(60);
      await page.keyboard.type(WORDS);
      await page.waitForTimeout(300);
    } catch (error) {
      says.push((error as Error).message.split("\n").slice(0, 3).join(" "));
    }
    const [value, has, where] = await page.evaluate((into) => {
      const field =
        [...document.querySelectorAll<HTMLInputElement>(into)].find(
          (one) => one === document.activeElement,
        ) ?? document.querySelector<HTMLInputElement>(into);
      const { activeElement: el } = document;
      return [
        field?.value,
        `${el?.localName}.${el?.className}`,
        location.pathname + location.search,
      ];
    }, into);
    if (stays ? !has?.includes(stays) : !value?.includes(WORDS))
      says.push(`the words did not come: ${JSON.stringify(value)}, the keyboard is on ${has}`);
    if (on && !on.test(where ?? "")) says.push(`it is on ${where}`);
    if (gone && (await page.locator(gone).count())) says.push(`${gone} is still there`);
    says.push(...[await finds?.(page)].flatMap((one) => one ?? []), ...notes);
    return says;
  });
}

const wanted = process.argv.slice(2).join(" ");
let wrong = 0;
await served(async (...run) => {
  const queue = Object.entries(ways).filter(([name]) => name.includes(wanted));
  const next = async () => {
    for (let one = queue.shift(); one; one = queue.shift()) {
      const says = await look(one[1], run);
      if (says.length) wrong += 1;
      console.log([`${says.length ? "WRONG" : "right"}  ${one[0]}`, ...says].join("\n       "));
    }
  };
  // The first page has Vite read all of the app.
  await look({ at: "Home" }, run);
  await Promise.all([next(), next(), next()]);
});
console.log(wrong ? `${wrong} wrong` : "All right");
process.exit(wrong ? 1 : 0);
