// What the app has and the drawings don't: who and what is named in the message box, and code in a reply.
// node web/visual/shoot.ts Own
import type { Page } from "playwright";
import { chat } from "./events.ts";
import type { Screen } from "./screens.ts";
import { MAIN, mainChat, usual, withMain } from "./world.ts";

const SCRIPT = `\`\`\`python
# One file for each client, newest first.
import csv
from pathlib import Path

def by_client(rows: list[dict]) -> dict[str, float]:
    total = {}
    for row in rows:
        name = row["client"].strip()
        total[name] = total.get(name, 0.0) + float(row["amount"])
    return dict(sorted(total.items(), key=lambda one: -one[1]))

print(f"{len(by_client(rows))} clients, 37 receipts")
\`\`\``;
const QUERY = `\`\`\`sql
select client, sum(amount) as total
  from receipt
 where paid_at >= '2026-10-01' -- October alone
 group by client order by total desc limit 10;
\`\`\``;
const world = {
  chats: withMain(
    mainChat(
      chat([
        {
          you: "Ask @Juno for the October totals, and check @Gmail for what is still open.",
          at: "10:36",
        },
        {
          says: `This adds them up by client:\n\n${SCRIPT}\n\nAnd straight from the table:\n\n${QUERY}`,
        },
      ]),
    ),
  ),
};
const box = (page: Page) => page.getByRole("textbox", { name: /^Message/ }).first();
const path = `/chat/${MAIN}`;

/** In the page: the names whose line is not under them, by where the box itself has its words. */
function apart(): string[] {
  const field = document.querySelector("textarea");
  const over = document.querySelector(".cited-over");
  if (!field || !over) return ["nothing over the box"];
  const [a, b] = [field.getBoundingClientRect(), over.getBoundingClientRect()];
  const same = Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.width - b.width);
  return [
    ...(same > 0.5 || field.scrollHeight !== over.scrollHeight ? ["the two"] : []),
    ...[...over.querySelectorAll(".cited-at")].flatMap((at) =>
      at.getClientRects().length === 1 ? [] : [at.nextElementSibling?.textContent ?? ""],
    ),
  ];
}

/** An invitation that is opened in the app, by who is signed in there. */
const invited = (email: string, more: Screen["world"] = {}): Screen => ({
  ...{ path: "/invite?token=sample", size: [920, 680], behind: "sign" },
  buttons: { x: 18, y: 17 },
  world: {
    auth: {
      next: { next: "done" },
      invite: {
        ...{ ok: true, state: "pending", organizationName: "Sample Studio", email },
        expiresAt: "2027-01-05T10:50:00Z",
      },
    },
    ...more,
  },
});

export const OWN: Record<string, Screen> = {
  /** Where the hub sends its own email. */
  OwnNotifyMail: {
    path: "/settings?tab=notify",
    world: { profile: { ...usual.profile, waitingMail: true } },
  },
  /** One of ours put in, a copy that is another on the Mac by now, and one with a long name that is only there. */
  OwnSkills: {
    path: "/settings?tab=skills",
    steps: (page) => page.getByRole("button", { name: "Copy release-notes again" }).click(),
    world: {
      skills: {
        ours: [
          ...[{ name: "meeting-prep", description: "Gets you ready for a meeting. Use it for…" }],
          { name: "weekly-report", description: "Writes up your week. Use it for…" },
        ].map((one, at) => ({ ...one, installed: at === 0 })),
        own: ["brand-voice", "release-notes"].map((name) => ({
          ...{ name, hash: "a" },
          description: "How we write to clients, from the first line to the last. Use it for…",
        })),
      },
      mac: {
        ...usual.mac,
        skills: [
          { name: "brand-voice", description: "", from: "Claude Code", hash: "a" },
          { name: "quarterly-board-pack-with-notes-and-appendix", description: "", from: "Cursor" },
          { name: "release-notes", description: "", from: "Codex", hash: "b" },
        ],
      },
    },
  },
  /** The code on the smallest phone. */
  OwnMailSmall: { path: "/visual/mail.html?mail=code", size: [320, 620] },
  /** Names as long as the hub takes them, in a mail. */
  OwnMailPlace: { path: "/visual/mail.html?mail=long-place", size: [800, 640] },
  OwnMailYes: { path: "/visual/mail.html?mail=long-yes", size: [800, 560] },
  OwnJoin: invited("riya@example.com"),
  OwnJoinOther: invited("dev@example.com"),
  OwnJoinOver: { ...invited(""), world: { me: null, auth: { next: { next: "done" } } } },
  OwnJoinDone: {
    ...invited(""),
    world: {
      me: null,
      auth: {
        next: { next: "done" },
        invite: { ok: true, state: "accepted", organizationName: "Sample Studio" },
      },
    },
  },

  /** Both buttons: one has just copied, and the keyboard is on the other. */
  OwnCode: {
    ...{ path, world },
    steps: async (page) => {
      const button = (name: string) => page.getByRole("button", { name }).first();
      await page.evaluate(() => {
        const keeps = async (items: ClipboardItem[]) => {
          const [item] = items;
          const words = async (type: string) => (await item.getType(type)).text();
          document.title = `${await words("text/plain")} ${await words("text/html")}`;
        };
        navigator.clipboard.write = keeps;
        // A browser without a window allows neither.
        navigator.clipboard.writeText = async (text) => {
          document.title = text;
        };
      });
      await button("Copy the reply").click();
      const both = await page.evaluate(() => document.title);
      if (!both.includes("```sql") || !both.includes("<pre><code>") || both.includes("class="))
        throw new Error(`copied: ${both}`);
      await button("Copy the code").click();
      await page.locator(".code-copy[data-done]").waitFor();
      await button("Copy the reply").focus();
    },
  },
  /** "@" opens the list; Enter takes one and sends nothing, and a name that is typed whole is taken as it ends. */
  OwnNamed: {
    ...{ path, world },
    steps: async (page) => {
      await box(page).focus();
      await page.keyboard.type("Ask @ju");
      await page.keyboard.press("Enter");
      await page.keyboard.type(
        "to pack October, have @mila write to Kiran Stores from @gmail, and put it in @goo",
      );
      await page.keyboard.press("Tab");
      await page.keyboard.type("for Friday.");
      const now = await page.evaluate(() => document.querySelector("textarea")?.value);
      const is =
        "Ask @\u00a0Juno to pack October, have @\u00a0Mila write to Kiran Stores from @\u00a0Gmail, and put it in @\u00a0Google Calendar for Friday.";
      if (now !== is) throw new Error(`the box has “${now}”`);
      const off = await page.evaluate(apart);
      if (off.length) throw new Error(`not in one place: ${off}`);
    },
  },
  /** One piece for the keys: past a stamp at one press, out at one, and back by ⌘Z. */
  OwnKeys: {
    ...{ path, world },
    steps: async (page) => {
      const now = () => page.evaluate(() => document.querySelector("textarea")?.value);
      const is = async (what: string, words: string) => {
        if ((await now()) !== words) throw new Error(`${what}: “${await now()}”`);
      };
      await box(page).focus();
      await page.keyboard.type("Ask @juno now");
      for (let n = 0; n < " now".length; n++) await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Backspace");
      await is("taken out", "Ask  now");
      await page.keyboard.press("Control+z");
      await is("brought back", "Ask @\u00a0Juno now");
      await page.keyboard.press("End");
      for (let n = 0; n < "Juno now".length + 1; n++) await page.keyboard.press("ArrowLeft");
      await page.keyboard.type("also ");
      await is("before it", "Ask also @\u00a0Juno now");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Backspace");
      await is("its stamp alone", "Ask also Juno now");
    },
  },
  /** More than the box shows, all of it picked: the words in sight are those at the end. */
  OwnLong: {
    ...{ path, world },
    steps: async (page) => {
      await box(page).focus();
      await page.keyboard.type("Ask @juno and @gmail about ");
      await box(page).fill(
        `${await page.evaluate(() => document.querySelector("textarea")?.value)}${"each of the clients, one after the other. ".repeat(60)}And @\u00a0Mila too, in @\u00a0Notion.`,
      );
      await page.keyboard.press("Control+a");
      await page.waitForTimeout(200);
      const off = await page.evaluate(() => {
        const [a, b] = [document.querySelector("textarea"), document.querySelector(".cited-over")];
        return Math.abs((a?.scrollTop ?? 0) - (b?.scrollTop ?? 0)) + (a?.scrollTop ? 0 : 1000);
      });
      if (off > 1) throw new Error(`${off} px apart`);
    },
  },
  OwnList: {
    ...{ path, world },
    steps: async (page) => {
      await box(page).focus();
      await page.keyboard.type("Could @juno ask @");
      await page.getByRole("option", { name: /^Gmail/ }).waitFor();
      await page.keyboard.press("ArrowDown");
    },
  },
  OwnHome: {
    ...{ path: "/", world },
    steps: async (page) => {
      await page
        .getByRole("textbox", { name: /^Message/ })
        .first()
        .focus();
      await page.keyboard.type("Ask @juno for the October totals, and look in @slack, please.");
    },
  },
};
