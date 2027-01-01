// @vitest-environment happy-dom
// The Inbox as a person uses it, in the whole app: what is in front, all of it before its buttons, what an
// answer does, and the keyboard.
import { act } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { askWords } from "../../agent/lib/apps.ts";
import { at } from "../visual/events.ts";
import { ATLAS, LETTER, MAIN, MILA, TRAIN } from "../visual/world.ts";
import { answerIn, type DecidedItem, type OpenItem } from "./data/inbox.ts";
import { forgetSeat, keepSeat, type Seat, type ThisMac } from "./data/this-mac.ts";
import { aboutItem, chosen } from "./pages/inbox.tsx";
import { forStand, morning, open, seen, sentence, settled } from "./stand-kit.tsx";
import { named, press, type } from "./test-kit.tsx";

const stand = forStand();

const bill: OpenItem = {
  ...{ id: "b1", kind: "approval", title: "Pay the bill?", prompt: "₹900, today.", tool: null },
  ...{ options: LETTER.options, freeform: false, since: at("08:50"), conversationId: "notes" },
  agent: ATLAS,
};
const which: OpenItem = {
  ...{ ...bill, id: "q1", kind: "question", title: "", prompt: "Which project first?" },
  ...{ tool: "ask_question", options: [{ id: "hub", label: "The hub" }], freeform: true },
};
const erase = { ...bill, id: "b2", title: "Delete everything?", prompt: "" };

const stack = () => document.querySelector<HTMLElement>(".inbox-stack");
const asked = () => document.querySelector<HTMLElement>(".inbox-asked");
const rows = () =>
  [...document.querySelectorAll(".inbox-row")].map(
    (row) => `${row.querySelector("h3")?.textContent} | ${row.querySelector("p")?.textContent}`,
  );
const again = () => act(async () => void dispatchEvent(new Event("focus")));

describe("what is in front", () => {
  it("is one thing: who asks, what it is about, and all of it before its buttons", async () => {
    const app = await open("/inbox");
    expect(document.querySelector(".desk-who")?.textContent).toBe("Mila 12 min ago");
    expect(sentence()).toBe("Send this to Kiran Stores? It is for “Invoice reminder”.");
    const says = stack()?.textContent ?? "";
    for (const words of ["Kiran Stores", "A quick note on your invoice", "please ignore this."])
      expect(says).toContain(words);
    const last = [...(asked()?.querySelectorAll("*") ?? [])].findLast((one) =>
      one.textContent?.includes("please ignore this."),
    );
    const send = named("button", "Send", asked() as HTMLElement) as HTMLElement;
    expect(last?.compareDocumentPosition(send)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Under it, what else waits and what was decided.
    expect(rows()).toEqual([
      "Book the 08:10 to Mumbai? | Atlas asks",
      "Deskhouse for Tuesday | You said hold it, 1 h ago",
      "The notes to Asha | You said send, 5 h ago",
    ]);
    await act(async () => document.querySelector<HTMLElement>(".desk-who")?.click());
    expect(app.where()).toBe("/chat/reminder");
  });

  it("is another one once that is picked, or as Home leads to it", async () => {
    await open("/inbox");
    await press("button", "Book the 08:10 to Mumbai?");
    expect(sentence()).toBe("Which train to Mumbai? Both leave on Friday morning.");
    expect(rows()[0]).toBe("Send the reminder to Kiran Stores? | Mila asks");
    await open("/inbox?item=i2");
    expect(sentence()).toContain("Which train to Mumbai?");
    // One that is answered by now leaves the newest there.
    await open("/inbox?item=gone");
    expect(sentence()).toContain("Send this to Kiran Stores?");
  });

  it("hides nothing of what a yes covers, though it names the tool", async () => {
    const says = "To: grace@example.com\nBody: run gmail__GMAIL_SEND_EMAIL, then pay 900";
    for (const prompt of [
      `Send an email with Gmail?\n${says}`,
      `Send an email with Gmail? ${says}`,
      `Allow gmail__GMAIL_SEND_EMAIL?\n${says}`,
    ])
      for (const title of ["", "Send an email with Gmail?"]) {
        stand.hub = morning({ open: [{ ...LETTER, title, prompt }] });
        await open("/inbox");
        expect(asked()?.textContent).toContain("then pay 900");
      }
  });

  it("opens the chat of what was decided, and shows the rest of a long list when it is asked", async () => {
    const decided = Array.from(
      { length: 20 },
      (_, i): DecidedItem => ({
        ...{ id: `d${i}`, title: `Question ${i}`, tool: null, choice: "Approve", at: at("09:50") },
        // An older hub does not say where.
        ...(i ? { conversationId: "notes", agent: ATLAS } : {}),
      }),
    );
    stand.hub = morning({ open: [bill], decided });
    const app = await open("/inbox");
    expect(rows()).toHaveLength(2);
    expect(named("button", "Question 0")).toBeUndefined();
    await press("button", "18 more that you decided");
    expect(rows()).toHaveLength(20);
    await press("button", "Question 19");
    expect(app.where()).toBe("/chat/notes");
  });
});

describe("the sentence about it", () => {
  it("is what is asked and one thing more, by what the hub knows", () => {
    expect(aboutItem(which)).toEqual({ asks: "Which project first?" });
    expect(aboutItem(bill)).toEqual({ asks: "Pay the bill?" });
    expect(aboutItem(bill, "Notes for the review")).toEqual({
      ...{ asks: "Pay the bill?", more: "It is for “Notes for the review”." },
    });
    const job = { id: "j", title: "Remind Kiran Stores", askedIn: MAIN };
    expect(aboutItem({ ...LETTER, job }, "Another")).toEqual({
      ...{ asks: "Send this to Kiran Stores?", more: "It is for “Remind Kiran Stores”." },
    });
  });

  it("names the one that a mail goes to, and nobody where others get it too", () => {
    const asks = (more: object) => {
      const input = { recipient_email: "asha@example.com", subject: "Hi", ...more };
      const prompt = askWords({ toolName: LETTER.tool ?? "", input });
      return aboutItem({ ...LETTER, title: "", prompt }).asks;
    };
    expect(asks({ bcc: [], cc: null })).toBe("Send this to asha@example.com?");
    for (const key of ["cc", "bcc", "extra_recipients"])
      expect(asks({ [key]: ["drop@example.net"] })).toBe("Send an email with Gmail?");
  });

  it("leaves what is too long, or more than one thing, to the card", () => {
    const long = "x ".repeat(100).trim();
    expect(aboutItem({ ...bill, title: long }).asks).toBe("Shall it do this?");
    expect(aboutItem({ ...which, prompt: long }).asks).toBe("What do you say?");
    const one = { question: "Who for?", options: [], many: false };
    const ask = { session: "s", questions: [one] };
    expect(aboutItem({ ...which, ask }).asks).toBe("Who for?");
    expect(aboutItem({ ...which, ask: { ...ask, questions: [one, one] } }).asks).toBe(
      "2 questions for you.",
    );
  });

  it("goes on from “You said” with what the button said", () => {
    const said = (choice: string, tool?: string | null) =>
      chosen({ id: "d", title: "Send it?", tool, choice, at: at("09:00") });
    expect(said("Approve", LETTER.tool)).toBe("send");
    expect(said("Deny", LETTER.tool)).toBe("don’t send");
    expect(said("Approve", "computer")).toBe("yes");
    // A hub older than this page does not say which tool.
    expect(said("Approve")).toBe("yes");
    // A choice that a question came with keeps its words, whatever they are.
    expect(said("The hub", "ask_question")).toBe("“The hub”");
    expect(said("Approve", "ask_question")).toBe("“Approve”");
  });
});

describe("an answer", () => {
  it("goes to the hub, and the next one is there without a blank page", async () => {
    await open("/inbox");
    await seen();
    await press("button", "Send", asked() as HTMLElement);
    await settled();
    expect(stand.sent).toContainEqual(["POST hub/inbox/i1", { optionId: "approve" }]);
    expect(sentence()).toContain("Which train to Mumbai?");
    expect(rows()[0]).toMatch(/^Send the reminder to Kiran Stores\? \| You said send, /);
    // Not to be pressed before it can have been seen.
    expect(asked()?.inert).toBe(true);
    await seen();
    expect(asked()?.inert).toBe(false);
  });

  it("to the last one leaves the page to say so, with what was decided behind its words", async () => {
    stand.hub = morning({ open: [bill] });
    const app = await open("/inbox");
    await seen();
    await press("button", "No", asked() as HTMLElement);
    await settled();
    expect(sentence()).toBe(
      "All answered. When an agent needs a yes, it asks here and in your chat with Atlas.",
    );
    await press("button", "All answered.");
    const card = document.querySelector(".pile-card .postcard");
    expect(card?.textContent).toMatch(/^You said no, \d+ min agoPay the bill\?Open$/);
    await press("button", "Open");
    expect(app.where()).toBe("/chat/notes");
  });

  it("says when it is on its way and when it did not go, and is there to give again", async () => {
    stand.hub = morning({ open: [bill] });
    stand.down = ["POST hub/inbox"];
    await open("/inbox");
    await seen();
    await press("button", "Yes", asked() as HTMLElement);
    await settled();
    expect(asked()?.textContent).toContain("Could not send your answer. Try again.");
    stand.down = ["GET hub/inbox"];
    await press("button", "Yes", asked() as HTMLElement);
    await settled();
    // The list could not be read again, and it takes no second press.
    expect(asked()?.textContent).toContain("Answered.");
    expect(named("button", "Yes", asked() as HTMLElement)).toBeUndefined();
  });

  it("given elsewhere leaves the list at once, and the card stays to say it", async () => {
    stand.hub = morning({ open: [bill, erase] });
    await open("/inbox");
    await seen();
    stand.hub.open = [erase];
    await press("button", "Yes", asked() as HTMLElement);
    await settled();
    await again();
    await settled();
    expect(asked()?.textContent).toContain("This is no longer waiting.");
    expect(sentence()).toContain("Pay the bill?");
    await press("button", "Delete everything?");
    expect(sentence()).toContain("Delete everything?");
    expect(asked()?.textContent).not.toContain("no longer waiting");
  });

  it("picks one of a question's choices, or is in their own words", async () => {
    stand.hub = morning({ open: [which] });
    await open("/inbox");
    await seen();
    const choice = [...(asked()?.querySelectorAll<HTMLElement>("label, [role=radio]") ?? [])].find(
      (one) => (one.getAttribute("aria-label") ?? one.textContent)?.includes("The hub"),
    );
    expect(choice).toBeDefined();
    expect(asked()?.querySelector("textarea, input:not([type=radio])")).not.toBeNull();
  });
});

describe("what the page keeps in place", () => {
  it("a newer one never takes the place of the one in front, where a click would answer it", async () => {
    stand.hub = morning({ open: [bill] });
    await open("/inbox");
    await seen();
    stand.hub.open = [erase, bill];
    await again();
    await settled();
    expect(sentence()).toContain("Pay the bill?");
    // It moved, so a press meant for what was there is not for it.
    expect(asked()?.style.pointerEvents).toBe("none");
    await seen();
    await press("button", "Yes", asked() as HTMLElement);
    expect(stand.sent.at(-1)).toEqual(["POST hub/inbox/b1", { optionId: "approve" }]);
  });

  it("the one that is picked is brought into view, whole", async () => {
    stand.hub = morning({ open: [bill, erase] });
    await open("/inbox");
    const sheet = stack()?.parentElement as HTMLElement;
    sheet.scrollTop = 300;
    await press("button", "Delete everything?");
    expect(sheet.scrollTop).toBe(0);
    expect(stack()?.textContent).toContain("Delete everything?");
  });

  it("the keyboard stays with it when what it answered goes", async () => {
    stand.hub = morning({ open: [bill, erase] });
    await open("/inbox");
    await seen();
    const yes = named("button", "Yes", asked() as HTMLElement) as HTMLElement;
    await act(async () => yes.focus());
    await press("button", "Yes", asked() as HTMLElement);
    await settled();
    expect(document.activeElement).toBe(stack());
  });

  it("is there once the hub is back, and read again as they come back to the window", async () => {
    stand.down = ["GET hub/inbox"];
    await open("/inbox");
    expect(sentence()).toBe("Your Inbox is out of reach. Try again.");
    stand.down = [];
    await press("button", "Try again.");
    await settled();
    expect(sentence()).toContain("Send this to Kiran Stores?");
    stand.hub.open = [TRAIN];
    await again();
    await settled();
    expect(sentence()).toContain("Which train to Mumbai?");
  });
});

describe("what their own Claude or Codex asks", () => {
  const [who, what] = ["Who for?", "What in it?"];
  const mine: OpenItem = {
    ...{ ...which, id: "i4", tool: "mac_ask", options: [], conversationId: "c1", agent: MILA },
    prompt: `${who}\n- Investors\n\n${what}\n- The price`,
    ask: {
      session: "ses_1",
      questions: [
        { question: who, many: false, options: [{ label: "Investors", description: "" }] },
        { question: what, many: true, options: [{ label: "The price", description: "" }] },
      ],
    },
  };
  /** Picks the first choice of each, presses Answer, and gives what went to eve and with which headers. */
  async function answerIt(answer: Response) {
    stand.hub = morning({ open: [mine] });
    stand.says = (route) => {
      if (!route.startsWith("POST session/")) return;
      if (answer.ok) stand.hub.open = [];
      return answer;
    };
    await open("/inbox");
    await seen();
    for (const choice of ["Investors", "The price"])
      await act(async () =>
        [...(asked()?.querySelectorAll<HTMLElement>("label") ?? [])]
          .find((label) => label.textContent?.includes(choice))
          ?.click(),
      );
    await press("button", "Answer", asked() as HTMLElement);
    await settled();
    const to = stand.sent.findIndex(([route]) => route.startsWith("POST session/"));
    return [...stand.sent[to], stand.headers[to]] as const;
  }
  const taken = () => Response.json({ ok: true }, { status: 202 });

  it("shows every question, and the answer is their next message in that chat", async () => {
    const [route, body, headers] = await answerIt(taken());
    expect([route, body]).toEqual([
      "POST session/ses_1",
      { message: `${who}\nInvestors\n\n${what}\nThe price` },
    ]);
    expect(headers).toEqual({
      ...{ "x-oryxa-answers": "i4", "x-oryxa-chat": "c1" },
      "x-oryxa-draws": "mail, ticket",
    });
    expect(sentence()).toContain("All answered.");
  });

  it("goes to the one they picked on this Mac, where that one works", async () => {
    window.thisMac = {
      browser: { watch: () => () => {} },
      check: async () => ({ status: "ready" }),
    } as unknown as ThisMac;
    keepSeat("p1", "claude", "mac");
    onTestFinished(() => {
      window.thisMac = undefined;
      forgetSeat();
    });
    const [, , headers] = await answerIt(taken());
    expect(headers).toMatchObject({ "x-oryxa-seat": "claude", "x-oryxa-work": "mac" });
    // One that is not offered: the hub refuses it, and our cloud does not step in.
    keepSeat("p1", "opencode" as Seat, "mac");
    stand.sent.length = 0;
    stand.headers.length = 0;
    const [, , gone] = await answerIt(Response.json({ ok: false }, { status: 409 }));
    expect(gone).toMatchObject({ "x-oryxa-seat": "opencode" });
  });

  it("says when it was answered elsewhere, or did not go through", async () => {
    const no = (code: string) => Response.json({ ok: false, code }, { status: 409 });
    await answerIt(no("not_asked"));
    expect(asked()?.textContent).toContain("no longer waiting");
    stand.sent.length = stand.headers.length = 0;
    await answerIt(no("mac_not_connected"));
    expect(asked()?.textContent).toContain("Could not send your answer.");
    expect(named("button", "Answer", asked() as HTMLElement)).toBeDefined();
  });
});

describe("the box under it", () => {
  const box = () => document.querySelector(".composer textarea") as HTMLTextAreaElement;
  const write = async (text: string) => {
    await type(box(), text);
    await press("button", "Send", document.querySelector(".box") as HTMLElement);
    await settled();
  };

  it("answers in words what takes them, and keeps the words until they have arrived", async () => {
    stand.hub = morning({ open: [which] });
    stand.down = ["POST hub/inbox"];
    await open("/inbox");
    expect(box().placeholder).toBe("Or change it");
    await write("The hub, then the app");
    expect(asked()?.textContent).toContain("Could not send your answer.");
    expect(box().value).toBe("The hub, then the app");
    stand.down = [];
    await press("button", "Send", document.querySelector(".box") as HTMLElement);
    await settled();
    expect(stand.sent.at(-1)).toEqual(["POST hub/inbox/q1", { text: "The hub, then the app" }]);
    expect(sentence()).toContain("All answered.");
    expect([box().placeholder, box().value]).toEqual(["Message Atlas", ""]);
  });

  it("says anything else in the chat that asks, which opens", async () => {
    // Without a session yet, so that no stream has to be answered.
    const chats = morning().chats.map((one) => (one.id === "notes" ? { ...one, lines: [] } : one));
    stand.hub = morning({ open: [bill], chats });
    const app = await open("/inbox");
    await write("Only half of it");
    await settled();
    expect(app.where()).toBe("/chat/notes");
    expect(stand.sent.filter(([route]) => route.startsWith("POST hub/inbox"))).toEqual([]);
    expect(
      stand.sent.some(
        ([route, body]) =>
          route.startsWith("POST session") && JSON.stringify(body).includes("Only half of it"),
      ),
    ).toBe(true);
  });

  it("goes to the main chat once all is answered", async () => {
    stand.hub = morning({ open: [] });
    const app = await open("/inbox");
    await write("What is on today?");
    expect(app.where()).toBe(`/chat/${MAIN}`);
  });

  it("takes a plan of their own agent back with what to change, and one question's answer", () => {
    const own = (macPrompt: OpenItem["macPrompt"]) => ({ ...which, tool: "mac_prompt", macPrompt });
    const said = (item: OpenItem) => {
      const answer = answerIn(item, "Smaller");
      return answer && "text" in answer ? JSON.parse(answer.text) : answer;
    };
    expect(said(own({ kind: "plan" }))).toMatchObject({ decision: "reject", feedback: "Smaller" });
    const one = { question: "How large?", options: [], many: false };
    expect(said(own({ kind: "question", questions: [one] }))).toMatchObject({
      answers: { "How large?": "Smaller" },
    });
    // Of more than one nobody knows which it answers, and a form has fields of its own.
    expect(said(own({ kind: "question", questions: [one, one] }))).toBeUndefined();
    const form = { kind: "elicitation", serverName: "x", message: "", mode: "form" } as const;
    expect(said(own(form))).toBeUndefined();
    expect(answerIn(bill, "Smaller")).toBeUndefined();
  });
});
