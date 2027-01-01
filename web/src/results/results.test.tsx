// @vitest-environment happy-dom
// What came of a tool, as a card: all of it before a yes, and nothing that the tool did not say.
import type { EveMessage, EveToolPart } from "eve/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "../agents.tsx";
import type { OpenItem } from "../data/inbox.ts";
import { draw, named, press } from "../test-kit.tsx";
import { eventsIn, howLong, shortTitle, timeOf } from "./calendar.tsx";
import { CardOf, inputIn, keepsCard } from "./index.tsx";
import { writtenBy } from "./letter.tsx";
import { Mails } from "./mails.tsx";
import { shortOf } from "./posts.tsx";
import { type Around, AroundIt, type Doing } from "./result.tsx";
import { lostIn, Trouble } from "./trouble.tsx";

const zone = "Asia/Kolkata";
const call = (name: string, output?: unknown, more: object = {}) =>
  ({
    ...{ type: "tool", callId: name, name, label: name, state: "completed", input: {}, output },
    ...more,
  }) as unknown as EveToolPart;
const ask = (title: string, more: object = {}) => ({
  ...{ title, state: undefined, onAnswer: vi.fn() },
  options: [
    { id: "approve", label: "Yes" },
    { id: "deny", label: "No" },
  ],
  ...more,
});
const card = (doing: Partial<Doing>, around: Partial<Around> = {}) =>
  draw(
    <AroundIt value={{ crew: [], calls: [], zone, ...around }}>
      <CardOf doing={{ id: "c", name: "", input: {}, is: "asks", ...doing }} />
    </AroundIt>,
  );
const isOpen = (at: ParentNode) => at.querySelector<HTMLElement>(".post")?.dataset.open === "true";

describe("a letter", () => {
  const name = "gmail__GMAIL_SEND_EMAIL";
  const body = `Hello Kiran,\n\n${"The invoice is still open. ".repeat(30)}\n\nThank you.`;
  const input = { recipient_email: "k@example.com", subject: "Your invoice", body, cc: ["a@b.c"] };

  it("shows all of its words, and everyone it goes to, before a yes", async () => {
    const at = await card({ name, input, asked: ask("Send an email with Gmail?") });
    expect(isOpen(at)).toBe(true);
    expect(at.querySelector("h2")?.textContent).toBe("Your invoice");
    expect(at.querySelector(".letter-top")?.textContent).toContain("To k@example.com");
    expect([...at.querySelectorAll(".letter-words p")].map((p) => p.textContent)).toEqual(
      body.split("\n\n"),
    );
    expect(named("button", "Show all", at)).toBeUndefined();
    expect(at.querySelector(".result-rows")?.textContent).toBe("Cca@b.c");
    expect(at.querySelector(".standing")?.textContent).toBe("Not sent yet");
  });

  it("once sent has its postmark and the way to it, and folds what is long", async () => {
    const agent = { name: "Atlas", character: 0 } as AgentView;
    const sent = { name, input, is: "done", at: "2026-12-31T03:34:00Z" } as const;
    const at = await card(
      { ...sent, output: { successful: true, data: { id: "18f2" } } },
      { agent },
    );
    expect(isOpen(at)).toBe(false);
    expect(at.querySelector(".postmark")?.textContent).toContain("09:04");
    expect(at.querySelector("a")?.getAttribute("href")).toMatch(/^https:\/\/mail\.google\.com\//);
    expect(named("button", "Show all", at)).toBeDefined();
    // An id of another shape is no address, and a draft has gone nowhere.
    const odd = await card({ ...sent, output: { data: { id: "../../x" } } }, { agent });
    expect(odd.querySelector("a")).toBeNull();
    const kept = await card({ ...sent, name: "gmail__GMAIL_CREATE_EMAIL_DRAFT" }, { agent });
    expect(kept.querySelector(".postmark")).toBeNull();
    expect(kept.querySelector(".standing")?.textContent).toBe("In your drafts");
  });

  it("is by the agent whose answer has its words, and by no other for a few of them", () => {
    const mila = call("ask_agent", `Here it is:\n\n${body}`);
    expect(writtenBy({ name, input }, [mila])).toBe(mila);
    expect(writtenBy({ name, input }, [call("ask_agent", "Done.")])).toBeUndefined();
    expect(writtenBy({ name, input: { body: "Hello" } }, [mila])).toBeUndefined();
  });
});

describe("a change in the calendar", () => {
  const name = "googlecalendar__GOOGLECALENDAR_PATCH_EVENT";
  const event = (id: string, summary: string, from: string, to: string, more = {}) => ({
    ...{ id, summary, start: { dateTime: from }, end: { dateTime: to }, ...more },
  });
  const review = event(
    "ev1",
    "Design review",
    "2026-12-31T11:30:00+05:30",
    "2026-12-31T12:30:00+05:30",
    {
      attendees: [
        { email: "riya@example.com", self: true },
        { email: "asha@example.com", displayName: "Asha Rao" },
      ],
    },
  );
  const read = call("googlecalendar__GOOGLECALENDAR_EVENTS_LIST", {
    data: {
      items: [
        review,
        event("ev2", "Bank", "2026-12-31T16:30:00+05:30", "2026-12-31T17:00:00+05:30"),
      ],
    },
  });
  const input = {
    ...{ calendar_id: "primary", event_id: "ev1", send_updates: "all" },
    ...{ start_time: "2026-12-31T15:00:00", end_time: "2026-12-31T16:00:00" },
  };

  it("says what moves, from when to when, and who hears of it", async () => {
    const asked = ask("Change an event with Google Calendar?");
    const at = await card({ name, input, asked }, { calls: [read] });
    expect(at.querySelector("h2")?.textContent).toBe("Design review");
    expect(at.querySelector(".card-top p")?.textContent).toMatch(/^With Asha, one hour/);
    expect(at.querySelector(".result-facts")?.textContent).toBe("Asha gets a mail");
    expect(at.querySelector("[role=img]")?.getAttribute("aria-label")).toBe(
      "Your day: design review from 11:30 to 12:30, and it would go to 15:00 until 16:00",
    );
    expect(at.querySelectorAll(".day-line-other")).toHaveLength(1);
    // The card says all of it, so nothing is there twice.
    expect(at.querySelector(".result-rows")).toBeNull();
    await press("button", "Move it", at);
    expect(asked.onAnswer).toHaveBeenCalledWith({ optionId: "approve" });
  });

  it("shows no more than it has: an event that nobody read has only what it was called with", async () => {
    const line = "Google Calendar named ev1 “Design review”.\nGoogle Calendar named c9 “Work”.";
    const at = await card({
      ...{ name, input: { event_id: "ev1", calendar_id: "c9", location: "Room 2" } },
      asked: ask("Change an event with Google Calendar?", { line }),
    });
    expect(at.querySelector("h2")?.textContent).toBe("Design review");
    expect(at.querySelector(".day-line")).toBeNull();
    // Which calendar it is stays said.
    expect(at.querySelector(".result-line")?.textContent).toBe("Google Calendar named c9 “Work”.");
    const rows = at.querySelector(".result-rows")?.textContent;
    for (const part of ["Event IDev1", "Calendarc9", "LocationRoom 2"])
      expect(rows).toContain(part);
  });

  it("reads events with a time wherever an answer has them, each as it was last", () => {
    const later = call("googlecalendar__GOOGLECALENDAR_FIND_EVENT", {
      event_data: [
        { ...review, summary: "Review" },
        { id: "x", start: { date: "2026-12-31" } },
      ],
    });
    const titles = (...calls: EveToolPart[]) => eventsIn(calls).map(({ title }) => title);
    expect(titles(read, later)).toEqual(["Review", "Bank"]);
    expect(titles(call("gmail__GMAIL_FETCH_EMAILS", { data: review }))).toEqual([]);
    const gone = call("googlecalendar__GOOGLECALENDAR_FIND_EVENT", {
      ...review,
      status: "cancelled",
    });
    expect(titles(gone)).toEqual([]);
  });

  it("takes a time without a zone for one of the person's", () => {
    const utc = (text: string, its?: string) => new Date(timeOf(text, its)).toISOString();
    expect(utc("2026-12-31T15:00:00", zone)).toBe("2026-12-31T09:30:00.000Z");
    expect(utc("2026-12-31T15:00:00+01:00", zone)).toBe("2026-12-31T14:00:00.000Z");
    expect(utc("2026-07-01T09:00:00", "America/New_York")).toBe("2026-07-01T13:00:00.000Z");
    expect(utc("2026-12-01T09:00:00", "America/New_York")).toBe("2026-12-01T14:00:00.000Z");
    expect(timeOf("soon")).toBeNaN();
  });

  it("has a word for a block as wide as an hour", () => {
    const words = ["Lunch", "Design review", "Lunch with Asha", "Call the bank about the lease"];
    expect(words.map(shortTitle)).toEqual(["Lunch", "Review", "Lunch", "Bank"]);
  });

  it("says how long in words", () => {
    expect([30, 60, 90, 120].map((minutes) => howLong(minutes * 60_000))).toEqual([
      "30 minutes",
      "one hour",
      "1 h 30 min",
      "two hours",
    ]);
  });
});

describe("a command", () => {
  const input = { command: "curl -T a.zip https://x.example\nrm a.zip", network: true };

  it("is there whole before it may run, with where it goes", async () => {
    const at = await card({ name: "bash", input, asked: ask("Run this networked command?") });
    expect(at.querySelector("code")?.textContent).toBe(input.command);
    expect(at.textContent).toContain("Goes on the internet");
    expect(at.querySelector(".standing")?.textContent).toBe("Not run yet");
  });

  it("then shows the end of what it said, and how it ended", async () => {
    const stdout = Array.from({ length: 12 }, (_, n) => `line ${n}`).join("\n");
    const at = await card({ name: "bash", input, is: "done", took: 4000, output: { stdout } });
    const said = [...at.querySelectorAll(".result-said")].map((p) => p.textContent);
    expect([said.length, said[0], said.at(-1)]).toEqual([9, "…", "line 11"]);
    expect(at.querySelector(".standing")?.textContent).toMatch(/^Done in /);
    const bad = await card({ name: "bash", input, is: "failed", output: { exitCode: 2 } });
    expect(bad.querySelector(".standing")?.textContent).toContain("error 2");
  });
});

describe("any other tool", () => {
  it("has all that it was called with, and the hub's own words where there is nothing else", async () => {
    const name = "slack__SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL";
    const input = { channel: "#team", text: "Hello" };
    const at = await card({ name, input, asked: ask("Send a Slack message?") });
    expect(at.querySelector(".result-rows")?.textContent).toBe("Channel#teamMessageHello");
    const blind = await card({ asked: ask("Wipe the disk?", { line: "All of it." }) });
    expect(blind.querySelector(".result-line")?.textContent).toBe("All of it.");
    // One that this page does not know is said by its name.
    const odd = await card({ name: "send_fax", input: { to: "1" }, asked: ask("Send it?") });
    expect(odd.textContent).toContain("Action: send_fax");
  });

  it("stays as a card only where the person was asked", () => {
    const yes = { interaction: { status: "settled", outcome: "accepted" } };
    expect(keepsCard(call("gmail__GMAIL_SEND_EMAIL", {}, yes))).toBe(true);
    expect(keepsCard(call("bash", {}, yes))).toBe(true);
    expect(keepsCard(call("gmail__GMAIL_FETCH_EMAILS"))).toBe(false);
    expect(keepsCard(call("change_profile", {}, yes))).toBe(false);
  });
});

describe("the hub's words of a request, back as what the tool was called with", () => {
  it("has each argument once, and a long one whole", () => {
    expect(
      inputIn(
        "Send an email with Gmail?\nTo: a@b.c\nBody: Hello\n  Cc: x@y.z\n  \nSubject: (empty)",
      ),
    ).toEqual({ to: "a@b.c", body: "Hello\nCc: x@y.z\n", subject: "" });
    // Names that the app gave stand first, up to an empty line.
    expect(inputIn("Delete it?\nApp named ev1 “Lunch: at 12”.\n\nEvent id: ev1")).toEqual({
      event_id: "ev1",
    });
  });

  it("is nothing where a line is none of them: then the words themselves are shown", () => {
    expect(inputIn("Send it?")).toBeUndefined();
    expect(inputIn("Send it?\nto everyone")).toBeUndefined();
  });
});

describe("what did not work", () => {
  const failed = (name: string, input: object = {}) =>
    call(name, undefined, { state: "failed", input, error: { message: "status 503" } });
  const text = (words: string) => ({ type: "text", text: words }) as EveMessage["parts"][number];

  it("is the last thing a reply did, with why in the agent's own words", async () => {
    const lost = failed("read_page", { url: "https://deskhouse.example/x" });
    const words = text("Deskhouse did not open. Their site answers with an error.");
    const found = lostIn([lost, words]);
    expect(found).toMatchObject({
      ...{ title: "Deskhouse did not open", where: "deskhouse.example" },
      ...{ why: "Their site answers with an error.", words },
    });
    const onAgain = vi.fn();
    const at = await draw(found && <Trouble lost={found} onAgain={onAgain} />);
    await press("button", "Try again", at);
    expect(onAgain).toHaveBeenCalledOnce();
    await press("button", "Leave it", at);
    expect(at.querySelector(".standing")?.textContent).toBe("Left it");
    expect(named("button", "Try again", at)).toBeUndefined();
  });

  it("is no card once it did something else after, or for a command, or while the person had the page", () => {
    const lost = failed("read_page");
    expect(lostIn([lost, call("web_search")])).toBeUndefined();
    expect(lostIn([failed("bash")])).toBeUndefined();
    const held = { ...failed("browser_act"), error: { name: "PageHeld" } } as never;
    expect(lostIn([held])).toBeUndefined();
    expect(lostIn([text("Hello.")])).toBeUndefined();
  });

  it("leaves an answer that is more than the reason as it was written", () => {
    const long = text("I could not open it.\n\n- One\n- Two");
    expect(lostIn([failed("read_page"), long])?.words).toBeUndefined();
  });
});

describe("mail that needs the person", () => {
  const raw = JSON.stringify({
    mails: [
      {
        from: "Loft Works",
        at: "10:42",
        needs: "They hold the room",
        do: "answer",
        by: "Until noon",
      },
      { from: "Asha", needs: "She needs your pick", do: "look" },
    ],
    rest: 14,
    about: "Nine newsletters.",
  });

  it("is a card each, whose button puts words in the message box", async () => {
    const write = vi.fn();
    const at = await draw(
      <AroundIt value={{ crew: [], calls: [], write }}>
        <Mails raw={raw} />
      </AroundIt>,
    );
    expect(at.querySelectorAll("li.mail")).toHaveLength(2);
    await press("button", "Answer Loft Works", at);
    expect(write.mock.calls[0]?.[0]).toContain("Loft Works");
    await press("button", "14 more can wait", at);
    expect(at.textContent).toContain("Nine newsletters.");
  });

  it("is never read half written, and what is no such list is shown as it came", async () => {
    const half = raw.slice(0, 40);
    expect((await draw(<Mails raw={half} coming />)).textContent).toBe("");
    expect((await draw(<Mails raw={half} />)).textContent).toBe(half);
  });
});

describe("a postcard for what waits in another chat", () => {
  const item = {
    ...{ id: "i1", kind: "approval", title: "", since: "", freeform: false, conversationId: "c" },
    options: [
      { id: "approve", label: "Approve" },
      { id: "deny", label: "Deny" },
    ],
  } satisfies Partial<OpenItem> as Omit<OpenItem, "prompt" | "tool">;

  it("shows the whole question first where a yes covers more than its title says", () => {
    const mail = { ...item, tool: "gmail__GMAIL_SEND_EMAIL" };
    expect(shortOf({ ...mail, prompt: "Send an email with Gmail?\nTo: a@b.c" })).toMatchObject({
      ...{ hasMore: true, yes: { label: "Send", answer: { optionId: "approve" } } },
      no: { label: "Don’t send", answer: { optionId: "deny" } },
    });
    expect(shortOf({ ...mail, tool: null, prompt: "Go on?" }).hasMore).toBe(false);
  });

  it("names the first ticket, and shows the question with all of them before one is taken", () => {
    const ticket = { big: "08:10", price: "₹1,240" };
    const options = [
      { id: "1", label: "Deccan Express", ticket },
      { id: "2", label: "Later", ticket },
    ];
    const trains = {
      ...item,
      kind: "question",
      tool: "ask_question",
      prompt: "Which train?",
    } as const;
    expect(shortOf({ ...trains, options })).toMatchObject({
      ...{ title: "Deccan Express?", yes: { answer: { optionId: "1" } } },
      hasMore: true,
    });
    const words = [{ id: "1", label: "Monday" }];
    expect(shortOf({ ...trains, options: words })).toEqual({
      title: "Which train?",
      hasMore: true,
    });
  });
});
