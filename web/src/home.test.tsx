// @vitest-environment happy-dom
// Home as a person uses it, in the whole app: what it says, the cards, the first day, and an agent at work in
// the Browser.
import { act } from "react";
import { toast } from "sonner";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { at } from "../visual/events.ts";
import { ATLAS, LETTER, MAIN, mainChat, TRAIN, usual, type World } from "../visual/world.ts";
import type { OpenItem } from "./data/inbox.ts";
import type { MacPage, ThisMac } from "./data/this-mac.ts";
import { cityOf } from "./day.tsx";
import { asksShort } from "./pages/home.tsx";
import { forStand, morning, open, PACKS, sentence as says, seen, settled } from "./stand-kit.tsx";
import { named, press, type } from "./test-kit.tsx";

const stand = forStand();

const box = () => document.querySelector<HTMLTextAreaElement>(".composer textarea");
const pile = () => document.querySelector<HTMLElement>(".pile");
const isOut = () => pile()?.dataset.out === "true";
const titles = () => [...document.querySelectorAll(".pile-card h3")].map((one) => one.textContent);
/** The card that is open: over its title, the title, what is under it, and its buttons. */
const card = () => {
  const one = document.querySelector(".pile-card .postcard, .pile-card .pile-live") as HTMLElement;
  return {
    from: one?.querySelector(".postcard-from")?.textContent,
    title: one?.querySelector("h3")?.textContent,
    line: one?.querySelector(".postcard-line")?.textContent,
    acts: [...(one?.querySelectorAll("button, input") ?? [])].map(
      (act) => act.getAttribute("aria-label") ?? act.textContent,
    ),
  };
};
describe("what Home says", () => {
  it("is a greeting, what needs them, who works on what, and when they are free", async () => {
    await open("/");
    expect(says()).toBe(
      "Good morning, Riya. Two things need you. Juno has “October for the accountant” nearly done, and you are free from 14:00.",
    );
    expect(document.querySelector(".desk-who")?.textContent).toBe("Atlas Chief of staff");
    // The page is called by what it says.
    expect(document.querySelector("section.chat")?.getAttribute("aria-labelledby")).toBe(
      document.querySelector("h1")?.id,
    );
  });

  it("has the cursor in its box, which writes to the main chat", async () => {
    const app = await open("/today");
    expect(box()?.placeholder).toBe("What do you need?");
    expect(document.activeElement).toBe(box());
    expect(app.where()).toBe(`/chat/${MAIN}?start=true`);
    await type(box() as HTMLTextAreaElement, "Move lunch.");
    await press("button", "Send");
    await settled();
    expect(app.where()).toBe(`/chat/${MAIN}`);
    expect(says()).toBeUndefined();
    expect(
      stand.sent.some(
        ([route, body]) => route === "POST session" && JSON.stringify(body).includes("Move lunch."),
      ),
    ).toBe(true);
  });

  it("opens the chat of the one it names, and the main chat from the stamp over it", async () => {
    const app = await open("/");
    await press("button", "Juno");
    expect(app.where()).toBe("/chat/receipts");
    await act(async () => app.navigate({ to: "/" }));
    await settled();
    await act(async () => document.querySelector<HTMLElement>(".desk-who")?.click());
    expect(app.where()).toBe(`/chat/${MAIN}`);
  });

  it("goes on without what the hub does not know", async () => {
    // An older hub: no titles, no progress, no calendar, nobody's name.
    const { calendar: _, ...today } = usual.today;
    stand.hub = morning({
      today,
      open: [],
      working: [{ agent: PACKS.agent, conversationId: PACKS.conversationId }],
    });
    stand.hub.profile.name = "";
    await open("/");
    expect(says()).toBe("Good morning. Nothing needs you. Juno is at work.");
  });

  it("says that the day is away, with a way to try again, and the box works on", async () => {
    stand.down = ["GET hub/today"];
    await open("/");
    expect(says()).toBe("Good morning, Riya. I can’t see your day right now. Try again.");
    await type(box() as HTMLTextAreaElement, "Hello");
    stand.down = [];
    await press("button", "Try again.");
    await settled();
    expect(says()).toContain("Two things need you.");
    expect(box()?.value).toBe("Hello");
  });

  it("shows what it said last while it is read again, and never another person's", async () => {
    const app = await open("/");
    await act(async () => app.navigate({ to: "/inbox" }));
    stand.down = ["GET hub/today"];
    await act(async () => app.navigate({ to: "/" }));
    await settled();
    expect(says()).toContain("you are free from 14:00.");
    await open("/", { id: "p2" });
    expect(says()).toContain("I can’t see your day right now.");
  });
});

describe("the cards of Home", () => {
  const show = (words = "Two things need you.") => press("button", words);

  it("come in by the words, and go by them or by Hide", async () => {
    await open("/");
    const words = () => named("button", "Two things need you.");
    expect([isOut(), pile()?.inert, words()?.getAttribute("aria-expanded")]).toEqual([
      false,
      true,
      "false",
    ]);
    await show();
    expect([isOut(), pile()?.inert, words()?.getAttribute("aria-expanded")]).toEqual([
      true,
      false,
      "true",
    ]);
    expect(titles()).toEqual([
      "Send the reminder to Kiran Stores?",
      "Book the 08:10 to Mumbai?",
      "October for the accountant",
      "Design review",
      "Which steps are done so far?",
      "Late invoices listed",
    ]);
    expect(card()).toMatchObject({ from: "Mila asks", acts: ["Send", "Not now"] });
    await act(async () => named("button", "Hide the cards")?.focus());
    await press("button", "Hide the cards");
    expect(isOut()).toBe(false);
    // The keyboard is back where it came from.
    expect(document.activeElement).toBe(words());
  });

  it("open one at a time, and a second press goes to what it is about", async () => {
    const app = await open("/");
    await show();
    await press("button", "Design review");
    expect(card()).toEqual({
      ...{ from: "Next, at 11:30", title: "Design review", line: "Until 12:30", acts: ["Open"] },
    });
    await press("button", "October for the accountant");
    expect(card()).toEqual({
      ...{ from: "Juno, at work", title: "October for the accountant" },
      ...{ line: "31 of 37 done", acts: ["Open"] },
    });
    await press("button", "October for the accountant");
    expect(app.where()).toBe("/chat/receipts");
  });

  it("lead to the teammate who asks, and to what is done", async () => {
    const app = await open("/");
    await show();
    await press("button", "Which steps are done so far?");
    expect(card()).toMatchObject({ from: "From Asha", line: "In “Launch plan”" });
    await press("button", "Late invoices listed");
    expect(card()).toMatchObject({ from: "Done since last night", line: "Two are past due" });
    await press("button", "Open");
    expect(app.where()).toBe("/chat/reminder");
  });

  it("have the stamp of the agent that did a job, which no list of chats has", async () => {
    const job = { ...usual.today.finished[0], id: "job-9", title: "Contract read" };
    const faces = [];
    for (const agent of [ATLAS, PACKS.agent]) {
      stand.hub = morning({ today: { ...usual.today, finished: [{ ...job, agent }] } });
      await open("/");
      await show();
      await press("button", "Contract read");
      expect(card()).toMatchObject({ from: "Done since last night", title: "Contract read" });
      faces.push(document.querySelector(".pile-card .postcard .stamp-face")?.outerHTML);
    }
    expect(faces[0]).toBeTruthy();
    expect(faces[1]).not.toBe(faces[0]);
  });

  const bill: OpenItem = {
    ...{ id: "b1", kind: "approval", title: "Pay the bill?", prompt: "₹900, today.", tool: null },
    ...{ options: LETTER.options, freeform: false, since: at("10:40"), conversationId: "notes" },
    agent: ATLAS,
  };

  it("answer what can be read whole, and the next one takes its place", async () => {
    stand.hub = morning({ open: [bill, LETTER] });
    await open("/");
    await show();
    expect(card()).toMatchObject({
      title: "Pay the bill?",
      line: "₹900, today.",
      acts: ["Yes", "Not now"],
    });
    await seen();
    await press("button", "Yes");
    await settled();
    expect(stand.sent).toContainEqual(["POST hub/inbox/b1", { optionId: "approve" }]);
    expect(says()).toContain("One thing needs you.");
    expect(card().title).toBe("Send the reminder to Kiran Stores?");
    // A second press on Yes is not for this one.
    expect(document.querySelector(".home-acts")?.hasAttribute("inert")).toBe(true);
  });

  it("give no yes to what they do not show: its button leads to all of it", async () => {
    const app = await open("/");
    await show();
    await seen();
    await press("button", "Send", pile() as HTMLElement);
    await settled();
    expect(app.where()).toBe("/inbox?item=i1");
    expect(stand.sent.filter(([route]) => route.startsWith("POST hub/inbox"))).toEqual([]);
    expect(document.body.textContent).toContain("If it is already on its way, please ignore this.");
  });

  it("say whether they show all of it by the hub's own words", () => {
    const whole = (item: Partial<OpenItem>) => asksShort({ ...bill, ...item }).isWhole;
    expect(whole({})).toBe(true);
    expect(whole({ title: "", prompt: "Pay the bill? ₹900, today." })).toBe(true);
    expect(whole({ title: "", prompt: "Which day?\nBoth are free.", kind: "question" })).toBe(true);
    // To whom a mail goes is on its whole card alone.
    const mail = { tool: "gmail__GMAIL_SEND_EMAIL", title: "" };
    expect(whole({ ...mail, prompt: "Send an email with Gmail?\nRecipient email: a@b.test" })).toBe(
      false,
    );
    expect(whole({ ...mail, title: "Send the reminder?", prompt: LETTER.prompt })).toBe(false);
    expect(whole({ prompt: "x".repeat(200) })).toBe(false);
    // Of a tool that this page does not know, its name belongs to it.
    expect(whole({ tool: "pay_bill" })).toBe(false);
    expect(whole({ macPrompt: { kind: "plan" } })).toBe(false);
    // What a choice brings with it is said nowhere on the card, so neither is that it was left out.
    const tidy = { id: "y", label: "Tidy it", description: "Deletes the 214 files for good." };
    expect(whole({ kind: "question", options: [tidy, { id: "n", label: "Leave it" }] })).toBe(
      false,
    );
  });

  it("give no yes to words that are cut off at the width they have", async () => {
    // Nothing has a size in happy-dom, so the lines that a card has no room for are said here.
    let high = 38;
    const sizes = {
      scrollHeight: { get: () => high },
      clientHeight: { get: () => 38 },
    };
    for (const [name, size] of Object.entries(sizes))
      Object.defineProperty(HTMLParagraphElement.prototype, name, { configurable: true, ...size });
    onTestFinished(() => {
      for (const name of Object.keys(sizes))
        Reflect.deleteProperty(HTMLParagraphElement.prototype, name);
    });
    const yesNo = ["Yes", "No"].map((label) => ({ id: label, label }));
    const open2 = [bill, { ...bill, id: "q1", kind: "question" as const, options: yesNo }];
    stand.hub = morning({ open: open2.map((one, i) => ({ ...one, title: `Pay bill ${i}?` })) });
    const app = await open("/");
    await show();
    await seen();
    high = 57;
    await press("button", "Yes");
    await settled();
    expect(app.where()).toBe("/inbox?item=b1");
    expect(stand.sent.filter(([route]) => route.startsWith("POST hub/inbox"))).toEqual([]);
    await act(async () => app.navigate({ to: "/" }));
    await settled();
    await show();
    await press("button", "Pay bill 1?");
    // A question has no button that does what it says then.
    expect(card().acts).toEqual(["Choose"]);
  });

  it("take no press for a moment once one more or one less has moved them", async () => {
    stand.hub = morning({ open: [LETTER, bill] });
    await open("/");
    await show();
    await press("button", "Pay the bill?");
    await seen();
    const isHeld = () =>
      document.querySelector(".pile-card:has(.home-acts)")?.hasAttribute("data-held");
    expect(isHeld()).toBe(false);
    const now = async (...open: OpenItem[]) => {
      stand.hub.open = open;
      await act(async () => void window.dispatchEvent(new Event("focus")));
      await settled();
    };
    await now(bill);
    expect(card().title).toBe("Pay the bill?");
    expect(isHeld()).toBe(true);
    await seen();
    expect(isHeld()).toBe(false);
    // The one that is open stays in sight, however many newer ones come.
    await now({ ...LETTER, id: "i8" }, { ...LETTER, id: "i9" }, bill);
    expect(titles().slice(0, 2)).toEqual(["Pay the bill?", "Two more things need you"]);
    expect(card().title).toBe("Pay the bill?");
  });

  it("say of an answer that came too late that it did not count", async () => {
    await open("/");
    await show();
    await seen();
    stand.says = (route) => {
      if (route !== "POST hub/inbox/i1") return;
      // It was sent from elsewhere meanwhile.
      stand.hub.open = [TRAIN];
      return Response.json({ status: "already" });
    };
    await press("button", "Not now");
    await settled();
    expect(titles()).not.toContain("Send the reminder to Kiran Stores?");
    expect(toast.getToasts()).toContainEqual(
      expect.objectContaining({
        title: "Too late: “Send the reminder to Kiran Stores?” is no longer waiting.",
      }),
    );
  });

  it("take a no at once, and say when an answer did not go", async () => {
    await open("/");
    await show();
    await seen();
    stand.down = ["POST hub/inbox"];
    await press("button", "Not now");
    await settled();
    expect(card()).toMatchObject({
      ...{ title: "Send the reminder to Kiran Stores?" },
      line: "Could not send your answer. Try again.",
    });
    stand.down = [];
    await press("button", "Not now");
    await settled();
    expect(stand.sent.at(-1)).toEqual(["POST hub/inbox/i1", { optionId: "deny" }]);
    expect(titles()).not.toContain("Send the reminder to Kiran Stores?");
  });

  it("give no yes where what went wrong has the place of what it covers", async () => {
    stand.hub = morning({ open: [bill] });
    const app = await open("/");
    await show("One thing needs you.");
    await seen();
    stand.down = ["POST hub/inbox"];
    await press("button", "Yes");
    await settled();
    expect(card().line).toBe("Could not send your answer. Try again.");
    stand.down = [];
    await press("button", "Yes");
    await settled();
    expect(app.where()).toBe("/inbox?item=b1");
  });

  it("have a question's choices where they are few and short, and else lead to them", async () => {
    const choice = {
      ...bill,
      kind: "question" as const,
      tool: "ask_question",
      prompt: "",
      title: "Which day?",
    };
    const options = ["Monday", "Friday"].map((label) => ({ id: label, label }));
    stand.hub = morning({ open: [{ ...choice, options }, TRAIN] });
    const app = await open("/");
    await show();
    expect(card().acts).toEqual(["Monday", "Friday"]);
    await press("button", "Book the 08:10 to Mumbai?");
    expect(card().acts).toEqual(["Choose"]);
    await seen();
    await press("button", "Choose");
    expect(app.where()).toBe("/inbox?item=i2");
  });

  it("count the rest of forty, and leave the others their place", async () => {
    stand.hub = morning({
      open: Array.from({ length: 40 }, (_, i) => ({
        ...bill,
        id: `b${i}`,
        title: `Pay bill ${i}?`,
      })),
    });
    const app = await open("/");
    await show("40 things need you.");
    expect(titles()).toEqual([
      ...["Pay bill 0?", "39 more things need you", "October for the accountant"],
      ...["Design review", "Which steps are done so far?", "Late invoices listed"],
    ]);
    await press("button", "39 more things need you");
    await press("button", "39 more things need you");
    expect(app.where()).toBe("/inbox");
  });

  it("come in glass side up while nothing needs them", async () => {
    stand.hub = morning({ open: [] });
    await open("/");
    const down = () =>
      [...document.querySelectorAll<HTMLElement>(".two-sides")].map((one) => one.dataset.down);
    expect(new Set(down())).toEqual(new Set(["true"]));
    await show("Nothing needs you.");
    expect(new Set(down())).toEqual(new Set(["false"]));
  });
});

describe("an agent in the Browser", () => {
  const browses = { agent: ATLAS, conversationId: "office", askedIn: MAIN, title: "Rooms" };
  const show = vi.fn(async () => {});
  /** Its page belongs to one of eve's sessions, and the Mac app says no more of it. */
  function browser(agent: MacPage["agent"] | undefined) {
    const page = {
      whose: "person",
      other: true,
      url: "https://mine.example",
      failed: false,
      agent,
    };
    window.thisMac = {
      browser: {
        watch(tell: (now: MacPage) => void) {
          tell(page as MacPage);
          return () => {};
        },
        ...{ show, place: async () => {}, picture: async () => "data:image/webp;base64,AA==" },
      },
      check: async () => ({ status: "ready" }),
    } as unknown as ThisMac;
    onTestFinished(() => void delete window.thisMac);
  }
  const page = { session: "s-office", url: "https://loftworks.example/rooms", busy: true };

  it("comes in by itself, alone, and the words bring the rest", async () => {
    browser(page);
    stand.hub = morning({ working: [PACKS, browses] });
    await open("/");
    await settled();
    expect(isOut()).toBe(true);
    expect(card()).toMatchObject({ title: "Atlas is browsing", acts: ["Watch", "Stop"] });
    expect(document.querySelector(".mini-bar")?.textContent).toBe("loftworks.example");
    expect(document.querySelector(".mini-page img")).not.toBeNull();
    // Its card says it, so the sentence does not.
    expect(says()).not.toContain("Atlas");
    expect(named("button", "Hide the cards")).toBeUndefined();
    await press("button", "Two things need you.");
    expect(isOut()).toBe(false);
    expect(says()).toContain("Atlas is at work too");
    await press("button", "Two things need you.");
    expect(titles()[0]).toBe("Atlas is browsing");
    expect(titles()).toHaveLength(6);
    await press("button", "Hide the cards");
    expect(isOut()).toBe(false);
  });

  it("can be watched beside the chat that asked for it", async () => {
    browser(page);
    stand.hub = morning({ working: [browses] });
    const app = await open("/");
    await settled();
    await press("button", "Watch");
    await settled();
    expect(show).toHaveBeenCalledWith("agent");
    expect(app.where()).toBe(`/chat/${MAIN}`);
    expect(document.querySelector(".tool")?.getAttribute("aria-label")).toBe(
      "Beside the chat: Browser",
    );
  });

  it("can be stopped, and is gone then", async () => {
    browser(page);
    stand.hub = morning({ working: [browses] });
    await open("/");
    await settled();
    await press("button", "Stop");
    await settled();
    expect(stand.sent).toContainEqual(["POST hub/jobs/stop", { id: "office" }]);
    expect(isOut()).toBe(false);
  });

  it("is not there once it has done with the page, for another's, or with an older Mac app", async () => {
    for (const agent of [
      { ...page, busy: false },
      { ...page, session: "s-else" },
      null,
      undefined,
    ]) {
      browser(agent);
      stand.hub = morning({ working: [browses] });
      await open("/");
      await settled();
      expect(isOut()).toBe(false);
    }
  });
});

describe("the morning brief", () => {
  const today = usual.today;
  const front = async (title: string) => {
    await open("/");
    await press("button", "Two things need you.");
    if (!titles().includes(title)) return;
    await press("button", title);
    return card();
  };
  const chat = "brief-1";

  it("is a card until it was read", async () => {
    const brief = { conversationId: chat, items: ["**Two** things, see [it](https://x.test)."] };
    const unseen = [
      {
        ...{ conversationId: chat, agent: ATLAS, name: "Atlas", turn: "t", at: at("08:00") },
        ...{ failed: false, long: false },
      },
    ];
    stand.hub = morning({ today: { ...today, brief }, unseen });
    expect(await front("Your brief is here")).toMatchObject({
      ...{ from: "Morning brief", line: "Two things, see it.", acts: ["Open"] },
    });
    stand.hub = morning({ today: { ...today, brief } });
    expect(await front("Your brief is here")).toBeUndefined();
    // In the main chat, whose mark is of something newer by now.
    const main = { ...brief, conversationId: MAIN, read: true as const };
    const newer = unseen.map((one) => ({ ...one, conversationId: MAIN }));
    stand.hub = morning({ today: { ...today, brief: main }, unseen: newer });
    expect(await front("Your brief is here")).toBeUndefined();
  });

  it("says that it did not work, or why it will not come, and leads to its time", async () => {
    stand.hub = morning({ today: { ...today, brief: null, failed: { conversationId: null } } });
    expect(await front("Today’s brief did not work")).toBeDefined();
    const time = { time: "08:00", days: null };
    stand.hub = morning({
      today: { ...today, brief: null, schedule: { ...time, skipped: "quiet" } },
    });
    expect((await front("It will not come"))?.line).toBe("08:00 is in your quiet hours.");
    await press("button", "Open");
    await settled();
    expect(document.querySelector(".tool")?.getAttribute("aria-label")).toBe(
      "Beside the chat: Reminders and routines",
    );
  });

  it("can be turned on where there is none, at a time that is not refused", async () => {
    stand.hub = morning({ today: { ...today, brief: null, schedule: null } });
    stand.hub.profile.timeZone = "";
    // Which becomes their own with it.
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(await front("A brief each morning")).toMatchObject({
      line: `By this Mac’s clock, in ${cityOf(timeZone)}.`,
      acts: ["When your brief comes", "Turn it on"],
    });
    stand.down = ["PUT hub/brief"];
    await press("button", "Turn it on");
    expect(document.querySelector(".home-brief")?.textContent).toContain(
      "Could not save. Try again.",
    );
    stand.down = [];
    const field = document.querySelector<HTMLInputElement>(".home-brief input");
    await type(field as HTMLInputElement, "07:30");
    await press("button", "Turn it on");
    await settled();
    expect(stand.sent).toContainEqual(["PUT hub/brief", { time: "07:30", timeZone }]);
    expect(titles()).not.toContain("A brief each morning");
  });

  it("names no clock where the person has their own", async () => {
    stand.hub = morning({ today: { ...today, brief: null, schedule: null } });
    expect((await front("A brief each morning"))?.line).toBeUndefined();
  });

  it("is not offered where the hub sends none", async () => {
    stand.hub = morning({ today: { ...today, brief: null, schedule: "unavailable" } });
    expect(await front("A brief each morning")).toBeUndefined();
  });
});

describe("the first day", () => {
  const first = (over: Partial<World> = {}) =>
    morning({
      ...{ agents: usual.agents.slice(0, 1), chats: [mainChat([])], working: [], open: [] },
      today: { brief: null, failed: null, schedule: null, finished: [] },
      apps: usual.apps.map((app) => ({ ...app, state: "not_connected" as const })),
      ...over,
    });

  it("says who the agent is, and shows how to begin", async () => {
    stand.hub = first();
    const app = await open("/");
    expect(says()).toBe(
      "Welcome, Riya. I am Atlas, your chief of staff. Ask me for anything, or start here.",
    );
    await press("button", "start here.");
    expect(titles()).toEqual([
      "Shall I look after your mail and calendar?",
      "Invite someone",
      "Give it an agent of its own",
    ]);
    await press("button", "Later");
    expect(titles()).toEqual(["Invite someone", "Give it an agent of its own"]);
    await press("button", "Invite someone");
    expect(app.where()).toBe("/teammates?new=true");
  });

  it("asks for what is not connected yet, and offers a member no invitation", async () => {
    const apps = usual.apps.map((app) => ({
      ...app,
      state: app.app === "gmail" ? ("connected" as const) : ("not_connected" as const),
    }));
    stand.hub = first({ apps });
    await open("/", { role: "member" });
    await press("button", "start here.");
    expect(titles()).toEqual([
      "Shall I look after your calendar too?",
      "Give it an agent of its own",
    ]);
    stand.down = ["PUT hub/connections"];
    await press("button", "Connect Google");
    await settled();
    expect(stand.sent).toContainEqual(["PUT hub/connections/googlecalendar", {}]);
  });

  it("is over once something was said, though the main chat was never used", async () => {
    stand.hub = morning({ open: [], working: [] });
    await open("/");
    expect(says()).toMatch(/^Good morning, Riya\. Nothing needs you\./);
  });
});
