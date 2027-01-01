// A chat as a page, in a real browser: where a person reads stays where it is, the newest is in reach, and a long
// one opens at once. node web/visual/thread.check.ts [words of a name]
import type { Page } from "playwright";
import { chat, type Line, type Step } from "./events.ts";
import type { Screen } from "./screens.ts";
import { opened, served } from "./shoot.ts";
import { mainChat, withMain } from "./world.ts";

const SIZES = [1280, 1000, 480, 390] as const;

// ---- The chats

/** Every word is another one, so that a line is known by its words. */
function wordsOf() {
  let n = 0;
  return (count: number) => Array.from({ length: count }, () => `w${n++}`).join(" ");
}
/** So many messages over ten days, with long and short ones, lists and tables among them. */
function long(count: number): Step[] {
  const words = wordsOf();
  const [from, turns] = [Date.parse("2026-12-22T04:00:00Z"), count / 2];
  return Array.from({ length: turns }, (_, i): Step[] => {
    const at = new Date(from + (i * 9.1 * 86_400_000) / turns).toISOString();
    const rows = Array.from({ length: 4 }, () => `| ${words(8)} | ${words(8)} |`).join("\n");
    const more = [words(300), `- ${words(30)}\n- ${words(50)}`, `| a | b |\n|--|--|\n${rows}`];
    return [
      { you: words(i % 7 === 3 ? 200 : 5 + (i % 30)), at },
      { says: `${words(60)}\n\n${more[i % 3]}`, at },
    ];
  }).flat();
}
const HOTELS = `| Hotel | Neighbourhood | Price per night | Breakfast | Cancellation | Distance |
|---|---|--:|---|---|---|
| Solar do Castelo | Castelo | €168.00 | Included | Until 48 h | 1.2 km |`;
const wide: Step[] = [
  { you: "Compare them" },
  { says: `${HOTELS}\n\n\`\`\`\nconst line = ${"'abcdefghij' + ".repeat(20)}1;\n\`\`\`` },
  { says: `- in a list\n\n${HOTELS.replaceAll(/^/gm, "  ")}` },
];
const arabic: Step[] = [
  { you: "مرحبا، هل يمكنك حجز القطار؟" },
  { says: "نعم، لقد حجزت القطار.\n\n1. التذكرة الأولى.\n2. Second ticket.\n\nAnd in English." },
];

// ---- What is done and seen on the page

const st = (page: Page) =>
  page.evaluate(() => Math.round(document.querySelector(".thread")?.scrollTop ?? Number.NaN));
const scroll = async (page: Page, to: number) => {
  await page.evaluate((to) => document.querySelector(".thread")?.scrollTo(0, to), to);
  await page.waitForTimeout(300);
};
const resize = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: 820 });
  await page.waitForTimeout(150);
};
const newest = (page: Page) => page.getByRole("button", { name: "To the newest" }).click();
/** The first word of the line that is at the top, as it is not faded, and how far down that line is. */
const topLine = (page: Page) =>
  page.evaluate(() => {
    const list = document.querySelector(".thread")?.getBoundingClientRect() ?? new DOMRect();
    const lines = document.querySelector(".thread-lines")?.getBoundingClientRect() ?? list;
    for (let y = list.top + 37; y < list.bottom; y += 3)
      for (const part of [0.5, 0.25, 0.75, 0.05, 0.95]) {
        const at = document.caretRangeFromPoint(lines.left + lines.width * part, y);
        const said = at?.startContainer.textContent ?? "";
        const begins = said.lastIndexOf(" ", at?.startOffset) + 1;
        const word = /^w(\d+)/.exec(said.slice(begins))?.[1];
        const down = Math.round((at?.getBoundingClientRect().top ?? 0) - list.top);
        if (word && down > 10 && down < 80) return { word: Number(word), down };
      }
    return { word: Number.NaN, down: Number.NaN };
  });
/** The agent begins to write; what is given back has it write so many words more. */
async function writes(page: Page, turn: number) {
  const tell = (lines: readonly object[]) =>
    page.evaluate(
      (lines) => window.standTells?.("s-main", lines),
      lines.map((line) => `${JSON.stringify(line)}\n`),
    );
  const from = "2026-12-31T05:00:00Z";
  const begun: Line[] = chat([{ you: "One more" }, { says: "x" }], {
    ...{ first: turn, goesOn: true, from },
  });
  await tell(begun.slice(0, 3));
  const [turnId, runId] = [`turn_${turn}`, `run_${turn}_0`];
  return async (count: number, ms = 25) => {
    for (let n = 0; n < count; n++) {
      const data = { partId: `${runId}.0`, runId, kind: "text", phase: "reply" };
      const delta = n % 10 === 9 ? "so\n\n" : "so ";
      const scope = { turnId, runId };
      await tell([{ progress: { type: "content.delta", scope, data: { ...data, delta } } }]);
      await page.waitForTimeout(ms);
    }
  };
}

/** What is wrong, in words. `before`: what was said in eve's sessions before this one, the oldest first. */
type Check = {
  says: readonly Step[];
  before?: readonly Step[][];
  does: (page: Page) => Promise<(string | false)[]>;
};
const SIXTY = long(60);

/** Goes through the widths, and says at which the line at the top is another one. */
async function through(page: Page, widths: readonly number[]) {
  const before = await topLine(page);
  const wrong: string[] = [];
  for (const width of widths) {
    await resize(page, width);
    const now = await topLine(page);
    // The words of one line, at the widest.
    if (!(Math.abs(now.word - before.word) < 25))
      wrong.push(`at ${width} the line at the top has w${now.word} and not w${before.word}`);
  }
  return wrong;
}

const checks: Record<string, Check> = {
  "a wide table and wide code end at the column, and scroll": {
    says: wide,
    does: async (page) => {
      const wrong: string[] = [];
      for (const width of SIZES) {
        await resize(page, width);
        const out = await page.evaluate(() => {
          const end = document.querySelector(".thread-lines")?.getBoundingClientRect().right ?? 0;
          return [...document.querySelectorAll(".message-body :is(table, pre)")].flatMap((el) => {
            const over = Math.round(el.getBoundingClientRect().right - end);
            return over > 1 ? [`${el.localName} by ${over}px`] : [];
          });
        });
        wrong.push(...out.map((one) => `at ${width} it goes over the column: ${one}`));
      }
      return wrong;
    },
  },
  "words run their own way": {
    says: arabic,
    does: async (page) => {
      const sides = await page.evaluate(() => {
        const column = document.querySelector(".thread-lines")?.getBoundingClientRect();
        return [...document.querySelectorAll(".message-body :is(p, li)")].map((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const { left, right } = range.getBoundingClientRect();
          return right - (column?.left ?? 0) < (column?.right ?? 0) - left ? "left" : "right";
        });
      });
      const should = ["right", "right", "right", "left"];
      return [sides.join() !== should.join() && `they are at the ${sides.join(", ")}`];
    },
  },
  "the line at the top stays there through every width": {
    says: SIXTY,
    does: async (page) => {
      const wrong: string[] = [];
      for (const up of [-700, -4000, -9000]) {
        await scroll(page, up);
        const before = await topLine(page);
        wrong.push(...(await through(page, [1100, 900, 700, 500, 390, 480, 1000, 1280])));
        const { word, down } = await topLine(page);
        if (word !== before.word || Math.abs(down - before.down) > 2)
          wrong.push(`from ${up} it is w${word} at ${down}, and was w${before.word}`);
      }
      return wrong;
    },
  },
  "and while the agent writes, as the end does": {
    says: SIXTY,
    does: async (page) => {
      const more = await writes(page, 30);
      const writing = more(100);
      for (const width of SIZES) await resize(page, width);
      const end = await st(page);
      await resize(page, 1280);
      await scroll(page, -4000);
      const wrong = await through(page, [1000, 480, 390, 1280]);
      await writing;
      return [end !== 0 && `it is ${end} from the end`, ...wrong];
    },
  },
  "to the newest, while the agent writes, and it stays there": {
    says: SIXTY,
    does: async (page) => {
      const more = await writes(page, 30);
      await more(5);
      const wrong: string[] = [];
      for (const up of [-1500, -90_000]) {
        await scroll(page, up);
        const writing = more(60);
        await page.waitForTimeout(150);
        await newest(page);
        await writing;
        const at = await st(page);
        if (at !== 0) wrong.push(`from ${up} it is ${at} from the end`);
      }
      return wrong;
    },
  },
  "a wheel on the way there stops it": {
    says: SIXTY,
    does: async (page) => {
      await scroll(page, -4000);
      await newest(page);
      await page.waitForTimeout(100);
      await page.mouse.move(700, 400);
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(700);
      return [(await st(page)) === 0 && "it went on to the end"];
    },
  },
  "what they say from further up is in sight": {
    says: SIXTY,
    does: async (page) => {
      await scroll(page, -2000);
      await page.getByRole("textbox", { name: "Message" }).fill("Where does this go?");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(900);
      const at = await st(page);
      return [at !== 0 && `it is ${at} from the end`];
    },
  },
  "a day that is picked is at the top": {
    says: SIXTY,
    does: async (page) => {
      const wrong: string[] = [];
      for (const day of ["23 December", "Tuesday"]) {
        await page.locator(".day-pick").first().click();
        await page.getByRole("menuitemradio", { name: new RegExp(`^${day}`) }).click();
        await page.waitForTimeout(900);
        const down = await page.evaluate((day) => {
          const line = [...document.querySelectorAll(".day-begins")].find(
            (one) => one.textContent === day,
          );
          const list = document.querySelector(".thread")?.getBoundingClientRect().top ?? 0;
          return Math.round((line?.getBoundingClientRect().top ?? Number.NaN) - list);
        }, day);
        if (!(Math.abs(down - 44) < 3)) wrong.push(`${day} is ${down} down, and not 44`);
      }
      return wrong;
    },
  },
  "what was said before comes over what is read, which stays": {
    says: SIXTY,
    before: [long(40), long(600)],
    does: async (page) => {
      const drawn = page.locator(".thread .message");
      const wrong: string[] = [];
      for (const all of [660, 700]) {
        await scroll(page, -900_000);
        // By its own mark, as it is not the first any more once those come.
        const top = (mark: string) =>
          page.evaluate((mark) => {
            const first = document.querySelector(".thread .message");
            if (!document.getElementById(mark) && first) first.id = mark;
            return document.getElementById(mark)?.getBoundingClientRect().top ?? Number.NaN;
          }, mark);
        const before = await top(`at ${all}`);
        await page.getByRole("button", { name: "Earlier" }).click();
        await drawn.nth(all - 1).waitFor({ state: "attached" });
        await page.waitForTimeout(300);
        const moved = Math.round((await top(`at ${all}`)) - before);
        if (!(Math.abs(moved) < 3)) wrong.push(`with ${all} what was at the top is ${moved} lower`);
      }
      return wrong;
    },
  },
  "what comes in the open chat rises in, and nothing else does": {
    says: SIXTY,
    does: async (page) => {
      const rising = () =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".thread-lines > *")].flatMap((one) =>
            one.getAnimations().length ? [one.dataset.role ?? one.className] : [],
          ),
        );
      const before = await rising();
      await writes(page, 30);
      const now = await rising();
      return [
        before.length > 0 && `${before} rose as the chat was opened`,
        now[0] !== "user" && `the new message does not rise, ${now.join() || "nothing"} does`,
      ];
    },
  },
  "3,000 messages come without a standstill, the newest first": {
    says: long(3000),
    does: async (page) => {
      const drawn = page.locator(".thread .message");
      await drawn.nth(2999).waitFor({ state: "attached" });
      const tasks = await page.evaluate(
        () =>
          new Promise<number[]>((done) => {
            new PerformanceObserver((list) =>
              done(list.getEntries().map(({ duration }) => Math.round(duration))),
            ).observe({ type: "longtask", buffered: true });
            setTimeout(() => done([]), 2000);
          }),
      );
      const longest = Math.max(0, ...tasks);
      console.log(`       the page stood still for ${longest} ms at most`);
      // Drawn in one go it was twice this or more, on the same busy computer.
      return [longest > 2500 && `the page stood still for ${longest} ms`];
    },
  },
};

const wanted = process.argv
  .slice(2)
  .filter((one) => !one.startsWith("--"))
  .join(" ");
let wrong = 0;
await served(async (...run) => {
  for (const [name, { says, before = [], does }] of Object.entries(checks)) {
    if (!name.includes(wanted)) continue;
    const main = mainChat(chat(says));
    const old = before.map((says, n) => ({
      ...main,
      id: `old${n}`,
      main: undefined,
      lines: chat(says),
    }));
    const earlier = old.map(({ id }) => `s-${id}`);
    const screen: Screen = {
      path: "/chat/main",
      world: { chats: withMain({ ...main, earlier }, ...old), working: [], open: [] },
    };
    const shot = { look: "dark" as const, screen, size: [1280, 820] as [number, number] };
    const found = await opened(...run, shot, async ({ page, notes }) => {
      const said = await does(page).catch((error: Error) => [error.message.split("\n")[0]]);
      return [...said.filter((one) => one !== false), ...notes];
    });
    if (found.length) wrong += 1;
    console.log([`${found.length ? "WRONG" : "right"}  ${name}`, ...found].join("\n       "));
  }
});
console.log(wrong ? `${wrong} wrong` : "All right");
process.exit(wrong ? 1 : 0);
