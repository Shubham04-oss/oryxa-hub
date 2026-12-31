// @vitest-environment happy-dom
// The day under a new chat's box, and the Inbox: each state by the line it must show, and what an answer
// and a brief's time do.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { frameChanged, frameChanges } from "./data/frame.ts";
import type { Inbox, OpenItem } from "./data/inbox.ts";
import { forgetSeat, keepSeat, type Seat } from "./data/this-mac.ts";
import type { Today } from "./data/today.ts";
import { InboxPage, InboxView } from "./pages/inbox.tsx";
import { YourDay, YourDayView } from "./pages/today.tsx";
import {
  draw,
  loading,
  named,
  noop,
  notAvailable,
  press,
  ready,
  render,
  sharedStates,
  type,
  unreachable,
} from "./test-kit.tsx";

const item: OpenItem = {
  id: "i1",
  kind: "approval",
  title: "",
  prompt: "Send an email with Gmail?\nTo: grace@example.com\nSubject: Hi",
  tool: "gmail__GMAIL_SEND_EMAIL",
  options: [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ],
  freeform: false,
  since: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  conversationId: "c1",
};
const question: OpenItem = {
  ...item,
  id: "i2",
  kind: "question",
  prompt: "Which project first?",
  tool: "ask_question",
  options: [{ id: "hub", label: "The hub" }],
  freeform: true,
  conversationId: null,
};
const quiet: Today = {
  ...{ waiting: [], brief: null, failed: null, schedule: null, finished: [] },
  timeZone: "Asia/Kolkata",
};

/** A hub that answers each `METHOD path` with what `routes` says now, and what it was sent. */
function fakeHub(routes: Record<string, unknown>) {
  const sent: [string, unknown][] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${url.replace("/eve/v1/hub/", "")}`;
    if (init?.body) sent.push([route, JSON.parse(String(init.body))]);
    const answer = routes[route];
    return answer instanceof Response
      ? answer.clone()
      : Response.json(answer ?? { ok: false, code: "unexpected" }, { status: answer ? 200 : 500 });
  });
  return sent;
}
/** Stops the clock for this test, and gives what lets a second pass. */
function holdTime() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  return () => act(async () => void vi.advanceTimersByTime(1000));
}
let counted = 0;
const count = () => {
  counted += 1;
};
beforeEach(() => {
  counted = 0;
  frameChanges.addEventListener("change", count);
});
afterEach(() => {
  frameChanges.removeEventListener("change", count);
  vi.unstubAllGlobals();
});

describe("the day", () => {
  // This computer's, wherever the tests run.
  beforeEach(() => void vi.stubEnv("TZ", "UTC"));
  afterEach(() => void vi.unstubAllEnvs());

  const view = (load: Parameters<typeof YourDayView>[0]["load"]) => (
    <YourDayView load={load} retry={noop} refresh={noop} states={{}} onAnswer={noop} />
  );
  const day = (data: Partial<Today>) => render(view(ready({ ...quiet, ...data })));
  const nine = { time: "09:00", days: null };
  const field = (page: ParentNode) => page.querySelector<HTMLInputElement>("input[type=time]");

  it("says in one quiet line that it cannot be read, with a way to try again", async () => {
    expect(await render(view(loading))).toContain("Loading");
    const html = await render(view(unreachable));
    expect(html).toContain("Could not load your day.");
    expect(html).toContain("Try again");
    // The person may be writing: it does not break in.
    expect(html).not.toContain('role="alert"');
    // A hub that has none for them: nothing to try again.
    expect(await render(view(notAvailable))).not.toMatch(/Not available|Try again/);
  });

  it("is read again with Try again, which keeps the keyboard's place", async () => {
    const routes: Record<string, unknown> = {};
    fakeHub(routes);
    const page = await draw(<YourDay />);
    routes["GET today"] = { ...quiet, waiting: [item] };
    await act(async () => named("button", "Try again", page)?.focus());
    await press("button", "Try again", page);
    expect(page.textContent).toContain("Send an email with Gmail?");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Your day");
  });

  it("leaves out what has nothing in it, but for the brief, which can be turned on", async () => {
    const html = await day({});
    expect(html).not.toContain("Waiting on you");
    expect(html).not.toContain("Recently finished");
    expect(html).toContain("No morning brief is set. It can come at 09:00, every day.");
    expect(html).toContain("Turn on");
    expect(html).not.toContain("Turn off");
    expect(html).not.toContain('type="time"');
  });

  it("says when the brief comes, and on which days", async () => {
    const at = (days: number[] | null) => day({ schedule: { time: "09:00", days } });
    const daily = await at(null);
    expect(daily).toContain("No brief yet today. Comes at 09:00 Kolkata time, every day.");
    expect(daily).toContain("Change the time");
    expect(daily).toContain("Turn off");
    expect(await at([1, 5])).toContain("Kolkata time, Mon, Fri.");
    expect(await at([1, 2, 3, 4, 5])).toContain("Kolkata time, Mon to Fri.");
    expect(await at([0, 1])).toContain("Kolkata time, Sun, Mon.");
  });

  it("names no city where the person's clock is this computer's, by whichever name", async () => {
    vi.stubEnv("TZ", "Asia/Calcutta");
    expect(await day({ schedule: nine })).toContain("Comes at 09:00, every day.");
  });

  it("promises no brief that will be skipped, and says why", async () => {
    const hushed = await day({ schedule: { ...nine, skipped: "quiet" } });
    expect(hushed).toContain("in your quiet hours, so it will not come");
    const off = await day({ schedule: { ...nine, skipped: "off" } });
    expect(off).toContain("your main agent is off, so it will not come");
    for (const html of [hushed, off]) {
      expect(html).toContain("No brief today.");
      expect(html).not.toContain("Comes at");
      expect(html).not.toContain("No brief yet");
    }
  });

  it("says that today's brief waits for the Mac app, unless it will not come", async () => {
    const html = await day({ schedule: { ...nine, waits: true } });
    expect(html).toContain("It waits until the Mac app is open. Comes at 09:00 Kolkata time");
    expect(html).not.toContain("No brief yet");
    const off = await day({ schedule: { ...nine, waits: true, skipped: "off" } });
    expect(off).toContain("No brief today.");
    expect(off).not.toContain("It waits");
  });

  it("says when today's brief failed, and leads to its chat", async () => {
    const html = await day({ schedule: nine, failed: { conversationId: "b9" } });
    expect(html).toContain("Today’s brief did not work.");
    expect(html).toContain('href="/chat/b9"');
    expect(html).not.toContain("No brief yet");
    // It failed before it had a chat.
    const early = await day({ schedule: nine, failed: { conversationId: null } });
    expect(early).toContain("Today’s brief did not work.");
    expect(early).not.toContain("/chat/");
  });

  it("shows a brief's Markdown as the chat does, and what it looks at first", async () => {
    const html = await day({
      brief: {
        conversationId: "b1",
        items: ["**Invoice 42** is due, see [it](https://x.test/42)"],
      },
      schedule: { ...nine, focus: "invoices" },
    });
    expect(html).toContain("<strong>Invoice 42</strong>");
    expect(html).toContain('href="https://x.test/42"');
    expect(html).toContain("It looks at this first: invoices");
    expect(html).not.toContain("No brief");
  });

  it("turns on in this computer's time zone while the person has none, and says so", async () => {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const routes: Record<string, unknown> = {
      "GET today": { ...quiet, timeZone: "" },
      "PUT brief": { ok: true },
    };
    const sent = fakeHub(routes);
    const page = await draw(<YourDay />);
    expect(page.textContent).toContain("Your time zone is not set, so this computer’s is used: ");
    routes["GET today"] = { ...quiet, timeZone: here, schedule: nine };
    await press("button", "Turn on");
    expect(sent.pop()).toEqual(["PUT brief", { time: "09:00", timeZone: here }]);
    // The rest of the app reads the new zone too.
    expect(counted).toBe(1);
    expect(page.textContent).not.toContain("is not set");
  });

  it("offers no time where briefs are not switched on", async () => {
    const html = await day({ schedule: "unavailable" });
    expect(html).toContain("Morning briefs are not switched on yet.");
    expect(html).not.toContain("Turn on");
  });

  it("leads with what is waiting, then the brief, then what finished", async () => {
    const html = await day({
      waiting: [item],
      brief: { conversationId: "b1", items: ["Two invoices are due"] },
      finished: [{ id: "c2", title: "Notes", summary: "Filed them.", at: item.since }],
    });
    const order = ["Send an email with Gmail?", "Two invoices are due", "Notes", "Filed them."].map(
      (words) => html.indexOf(words),
    );
    expect(order).not.toContain(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const href of ["/chat/b1", "/chat/c2", "/inbox"]) expect(html).toContain(`href="${href}"`);
  });

  it("shows the newest waiting item in front and how many wait", async () => {
    const html = await day({ waiting: [item, question] });
    expect(html).toContain("Send an email with Gmail?");
    expect(html).not.toContain("Which project first?");
    expect(html).toContain("1 of 2");
    expect(html).toContain("Next");
    expect(html).toContain("Open the chat");
  });

  it("shows the time only when it is asked for, and saves another one", async () => {
    const routes: Record<string, unknown> = {
      "GET today": { ...quiet, schedule: nine },
      "PUT brief": { ok: true },
    };
    const sent = fakeHub(routes);
    const page = await draw(<YourDay />);
    expect(field(page)).toBeNull();
    await press("button", "Change the time");
    expect(field(page)?.value).toBe("09:00");
    expect(document.activeElement).toBe(field(page));
    // As it was: nothing to save.
    await press("button", "Save");
    expect(field(page)).toBeNull();
    expect(sent).toEqual([]);

    await press("button", "Change the time");
    await type(field(page) as HTMLInputElement, "10:15");
    routes["GET today"] = { ...quiet, schedule: { time: "10:15", days: null } };
    await press("button", "Save");
    expect(sent.pop()).toEqual(["PUT brief", { time: "10:15" }]);
    expect(page.textContent).toContain("Comes at 10:15 Kolkata time, every day.");
    expect(field(page)).toBeNull();
    // The field went with the keyboard in it.
    expect(document.activeElement).toBe(named("button", "Change the time", page));
  });

  it("asks for another time when that one is refused, and takes the keyboard from nothing", async () => {
    const refused = Response.json({ ok: false, code: "brief_refused" }, { status: 409 });
    const routes: Record<string, unknown> = { "GET today": quiet, "PUT brief": refused };
    const sent = fakeHub(routes);
    const page = await draw(
      <>
        <textarea />
        <YourDay />
      </>,
    );
    const box = page.querySelector("textarea");
    const error = () => page.querySelector("[role=alert]")?.textContent;
    // They write on while it is asked.
    await act(async () => {
      named("button", "Turn on", page)?.click();
      box?.focus();
    });
    expect(error()).toContain("quiet hours");
    expect(document.activeElement).toBe(box);
    await type(field(page) as HTMLInputElement, "10:15");
    routes["PUT brief"] = { ok: true };
    routes["GET today"] = { ...quiet, schedule: { time: "10:15", days: null } };
    await press("button", "Turn on");
    expect(sent.pop()).toEqual(["PUT brief", { time: "10:15" }]);
    expect(error()).toBeUndefined();

    routes["PUT brief"] = undefined;
    await press("button", "Turn off");
    expect(error()).toContain("Could not save. Try again.");
    routes["PUT brief"] = { ok: true };
    routes["GET today"] = quiet;
    await act(async () => named("button", "Turn off", page)?.focus());
    await press("button", "Turn off");
    expect(sent.pop()).toEqual(["PUT brief", { time: null }]);
    expect(page.textContent).toContain("No morning brief is set.");
    expect(document.activeElement).toBe(named("button", "Turn on", page));
  });

  it("is right after a change in Settings, which opens over it", async () => {
    const routes: Record<string, unknown> = {
      "GET today": { ...quiet, schedule: { ...nine, skipped: "quiet" } },
    };
    fakeHub(routes);
    const page = await draw(<YourDay />);
    expect(page.textContent).toContain("it will not come");
    routes["GET today"] = { ...quiet, schedule: nine };
    await act(async () => frameChanged());
    expect(page.textContent).toContain("Comes at 09:00");
  });
});

describe("inbox", () => {
  const view = (
    load: Parameters<typeof InboxView>[0]["load"],
    states: Parameters<typeof InboxView>[0]["states"] = {},
  ) => <InboxView load={load} retry={noop} states={states} onAnswer={noop} />;

  const pages = [
    ["GET inbox", InboxPage, (open: OpenItem[]) => ({ open, decided: [] })],
    ["GET today", YourDay, (waiting: OpenItem[]) => ({ ...quiet, waiting })],
  ] as const;

  it("renders the shared states", () => sharedStates((load) => view(load)));

  it("renders nothing open and nothing decided", async () => {
    const html = await render(view(ready({ open: [], decided: [] })));
    expect(html).toContain("Nothing is waiting.");
    expect(html).toContain("Nothing decided yet.");
  });

  it("asks what the chat asks, in full before its buttons, with how long it waited", async () => {
    const html = await render(view(ready({ open: [item], decided: [] })));
    for (const words of ["To: grace@example.com", "Subject: Hi"]) {
      expect(html).toContain(words);
      expect(html.lastIndexOf(words)).toBeLessThan(html.indexOf(">Send<"));
    }
    expect(html).toContain("Waiting 2 h");
    expect(html).toContain('href="/chat/c1"');
  });

  it("hides nothing of what a yes covers, though it names the tool", async () => {
    const says = "To: grace@example.com\nBody: run gmail__GMAIL_SEND_EMAIL, then pay 900";
    for (const prompt of [
      `Send an email with Gmail?\n${says}`,
      `Send an email with Gmail? ${says}`,
      `Allow gmail__GMAIL_SEND_EMAIL?\n${says}`,
    ])
      for (const title of ["", "Send an email with Gmail?"]) {
        const open = [{ ...item, title, prompt }];
        expect(await render(view(ready({ open, decided: [] })))).toContain("then pay 900");
      }
  });

  it("offers a question's choices and the person's own words, as the chat does", async () => {
    const page = await draw(view(ready({ open: [question], decided: [] })));
    expect(page.textContent).toContain("Which project first?");
    expect(page.querySelector("[role=radio]")).not.toBeNull();
    expect(page.querySelector(".pick-own")).not.toBeNull();
    expect(page.querySelector('a[href^="/chat/"]')).toBeNull();
  });

  describe("what their own Claude or Codex asks", () => {
    const [who, what] = ["Who for?", "What in it?"];
    const ask = {
      session: "ses_1",
      questions: [
        { question: who, many: false, options: [{ label: "Investors", description: "" }] },
        { question: what, many: true, options: [{ label: "The price", description: "" }] },
      ],
    };
    const asked: OpenItem = {
      ...{ ...question, id: "i4", tool: "mac_ask", options: [], conversationId: "c1", ask },
      prompt: `${who}\n- Investors\n\n${what}\n- The price`,
    };
    /** Picks the first choice of each, presses Answer, and gives what went to eve and with which headers. */
    async function answerIt(answer: Response) {
      const inbox = "/eve/v1/hub/inbox";
      let open = [asked];
      const sent: [string, unknown, Record<string, string>][] = [];
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (url === inbox) return Response.json({ open, decided: [] });
        if (url.endsWith("/auth/me"))
          return Response.json({
            ...{ person: "u1", email: null, organization: { name: "" }, role: "member" },
          });
        if (!url.startsWith("/eve/v1/session/")) return Response.json({ ok: true });
        const { "content-type": _, ...headers } = (init?.headers ?? {}) as Record<string, string>;
        sent.push([url, JSON.parse(String(init?.body)), headers]);
        if (answer.ok) open = [];
        return answer;
      });
      const page = await draw(<InboxPage />);
      for (const choice of ["Investors", "The price"])
        await act(async () =>
          [...page.querySelectorAll<HTMLElement>("label")]
            .find((label) => label.textContent?.includes(choice))
            ?.click(),
        );
      await press("button", "Answer", page);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      await act(async () => {});
      return { page, sent };
    }
    const words = `${who}\nInvestors\n\n${what}\nThe price`;
    const taken = () => Response.json({ ok: true }, { status: 202 });

    it("shows every question, and the answer is their next message in that chat", async () => {
      const { page, sent } = await answerIt(taken());
      const headers = { "x-oryxa-answers": "i4", "x-oryxa-chat": "c1" };
      expect(sent).toEqual([["/eve/v1/session/ses_1", { message: words }, headers]]);
      await vi.waitFor(() => expect(page.textContent).toContain("Nothing is waiting."));
    });

    it("goes to the one they picked on this Mac, where that one works", async () => {
      window.thisMac = { browser: {} } as typeof window.thisMac;
      keepSeat("u1", "claude", "mac");
      onTestFinished(() => {
        window.thisMac = undefined;
        forgetSeat();
      });
      const { sent } = await answerIt(taken());
      expect(sent[0]?.[2]).toMatchObject({ "x-oryxa-seat": "claude", "x-oryxa-work": "mac" });
      // One that is not offered: the hub refuses it, and our cloud does not step in.
      keepSeat("u1", "opencode" as Seat, "mac");
      const refused = await answerIt(Response.json({ ok: false }, { status: 409 }));
      expect(refused.sent[0]?.[2]).toMatchObject({ "x-oryxa-seat": "opencode" });
    });

    it("says when it was answered elsewhere, or did not go through", async () => {
      const no = (code: string) => Response.json({ ok: false, code }, { status: 409 });
      const late = await answerIt(no("not_asked"));
      await vi.waitFor(() => expect(late.page.textContent).toContain("no longer waiting"));
      const away = await answerIt(no("mac_not_connected"));
      await vi.waitFor(() =>
        expect(away.page.textContent).toContain("Could not send your answer."),
      );
      expect(named("button", "Answer", away.page)).toBeDefined();
    });
  });

  it("renders sending, sent, no longer waiting and did not go through, for both kinds", async () => {
    for (const one of [item, question]) {
      const load = ready({ open: [one], decided: [] });
      const at = (state: "sending" | "sent" | "already" | "failed") =>
        render(view(load, { [one.id]: state }));
      expect(await at("sending")).toContain("Sending your answer");
      for (const [state, says] of [
        ["sent", "Answered."],
        ["already", "This is no longer waiting."],
      ] as const) {
        const html = await at(state);
        expect(html).toContain(says);
        expect(html).not.toContain(">Send<");
        expect(html).not.toContain(">Answer<");
      }
      expect(await at("failed")).toContain("Could not send your answer.");
    }
  });

  it("renders a decided item", async () => {
    const chose = async (choice: string, tool?: string | null) => {
      const decided = [{ id: "d", title: "Send it?", tool, choice, at: item.since }];
      return /You chose: ([^<]*)/.exec(await render(view(ready({ open: [], decided }))))?.[1];
    };
    // As the button said it, and as the hub has it where the button did too.
    expect(await chose("Approve", item.tool)).toBe("Send");
    expect(await chose("Deny", item.tool)).toBe("Don’t send");
    expect(await chose("Approve", "computer")).toBe("Yes");
    expect(await chose("The hub", "ask_question")).toBe("The hub");
    // A choice that a question came with keeps its words, whatever they are.
    expect(await chose("Approve", "ask_question")).toBe("Approve");
    // A hub older than this page does not say which tool.
    expect(await chose("Approve")).toBe("Yes");
  });

  it("an answer goes to the hub, and the list and the count follow without a blank page", async () => {
    const routes: Record<string, unknown> = {
      "GET inbox": { open: [item], decided: [] } satisfies Inbox,
      "POST inbox/i1": { ok: true, status: "ok" },
    };
    const sent = fakeHub(routes);
    const page = await draw(<InboxPage />);
    routes["GET inbox"] = {
      open: [],
      decided: [
        {
          ...{ id: "i1", title: "Send an email with Gmail?", tool: item.tool },
          ...{ choice: "Approve", at: item.since },
        },
      ],
    } satisfies Inbox;
    await press("button", "Send");
    expect(sent).toEqual([["POST inbox/i1", { optionId: "approve" }]]);
    expect(page.textContent).toContain("Nothing is waiting.");
    expect(page.textContent).toContain("You chose: Send");
    expect(counted).toBe(1);
  });

  it("a newer item never takes the place of the one in front, where a click would answer it", async () => {
    for (const [route, Page, data] of pages) {
      const routes: Record<string, unknown> = { [route]: data([item]) };
      routes["POST inbox/i1"] = { ok: true, status: "ok" };
      const sent = fakeHub(routes);
      const page = await draw(<Page />);
      routes[route] = data([{ ...item, id: "i3", prompt: "Delete everything?" }, item]);
      await act(async () => void dispatchEvent(new Event("focus")));
      expect(page.querySelector(".ask h2")?.textContent).toBe("Send an email with Gmail?");
      await press("button", "Send", page);
      expect(sent).toEqual([["POST inbox/i1", { optionId: "approve" }]]);
    }
  });

  it("an answered one takes no second press, though the list cannot be read again", async () => {
    for (const [route, Page, data] of pages) {
      const routes: Record<string, unknown> = { [route]: data([item]) };
      routes["POST inbox/i1"] = { ok: true, status: "ok" };
      fakeHub(routes);
      const page = await draw(<Page />);
      routes[route] = undefined;
      await press("button", "Send", page);
      expect(page.textContent).toContain("Answered.");
      expect(named("button", "Send", page)).toBeUndefined();
    }
  });

  it("one answered elsewhere leaves the list and the count at once, and stays to be read", async () => {
    const look = holdTime();
    for (const [route, Page, data] of pages) {
      const next = { ...item, id: "i3", prompt: "Delete everything?" };
      const last = { ...item, id: "i4", prompt: "Pay the bill?" };
      const routes: Record<string, unknown> = { [route]: data([item, next, last]) };
      routes["POST inbox/i1"] = { ok: true, status: "already" };
      fakeHub(routes);
      const page = await draw(<Page />);
      const count = () => page.querySelector(".needs-count")?.textContent;
      const front = () => page.querySelector(".ask h2")?.textContent;
      const again = () => act(async () => void dispatchEvent(new Event("focus")));
      await look();
      expect(count()).toBe("3");
      routes[route] = data([next, last]);
      await act(async () => named("button", "Send", page)?.focus());
      await press("button", "Send", page);
      expect(count()).toBe("2");
      // Its card says so for as long as the person looks at it, whatever is read again meanwhile.
      await look();
      await again();
      expect(front()).toBe("Send an email with Gmail?");
      expect(page.textContent).toContain("This is no longer waiting.");
      expect(page.textContent).not.toContain("Waiting 2 h");
      expect(named("button", "Send", page)).toBeUndefined();
      // The buttons went from under the keyboard, which has a place all the same.
      expect(document.activeElement?.matches("section[aria-labelledby]")).toBe(true);
      // One left is still a step away.
      routes[route] = data([next]);
      await again();
      if (Page === YourDay) {
        expect(page.textContent).not.toMatch(/\d of \d/);
        await press("button", "Next", page);
      } else await press("button", "Delete everything?2 h", page);
      expect(front()).toBe("Delete everything?");
      expect(page.textContent).not.toContain("This is no longer waiting.");
      await look();
    }
  });

  it("brings the one that is picked into view, whole", async () => {
    const inView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(noop);
    onTestFinished(() => inView.mockRestore());
    const next = { ...item, id: "i3", prompt: "Delete everything?" };
    fakeHub({ "GET inbox": { open: [item, next], decided: [] } });
    const page = await draw(<InboxPage />);
    expect(inView).not.toHaveBeenCalled();
    let shown: string | null | undefined;
    inView.mockImplementation(function (this: Element) {
      shown = this.querySelector(".ask h2")?.textContent;
    });
    await press("button", "Delete everything?2 h", page);
    // The new one, not the one that was there when it was pressed.
    expect(shown).toBe("Delete everything?");
    expect((inView.mock.contexts[0] as Element).textContent).toContain("Waiting 2 h.");
  });

  it("from one that is gone, Next is the first that waits and Previous the last", async () => {
    const others = ["i3", "i4", "i5"].map((id) => ({ ...item, id, prompt: `Do ${id}?` }));
    for (const [way, to] of [
      ["Next", "Do i3?"],
      ["Previous", "Do i5?"],
    ] as const) {
      const routes: Record<string, unknown> = { "GET today": { ...quiet, waiting: [item] } };
      routes["POST inbox/i1"] = { ok: true, status: "already" };
      fakeHub(routes);
      const page = await draw(<YourDay />);
      routes["GET today"] = { ...quiet, waiting: others };
      await press("button", "Send", page);
      await press("button", way, page);
      expect(page.querySelector(".ask h2")?.textContent).toBe(to);
    }
  });

  it("one that takes another's place cannot be pressed until the person can have seen it", async () => {
    const look = holdTime();
    for (const [route, Page, data] of pages) {
      const next = { ...item, id: "i3", prompt: "Delete everything?" };
      const routes: Record<string, unknown> = { [route]: data([item, next]) };
      fakeHub(routes);
      const page = await draw(<Page />);
      const held = () => page.querySelector(".ask")?.closest("[inert]") != null;
      await look();
      expect(held()).toBe(false);
      routes[route] = data([next]);
      await act(async () => void dispatchEvent(new Event("focus")));
      expect(page.querySelector(".ask h2")?.textContent).toBe("Delete everything?");
      expect(held()).toBe(true);
      await look();
      expect(held()).toBe(false);
    }
  });

  it("one that moved takes no press meant for what was there, and keeps what is typed in it", async () => {
    const look = holdTime();
    const [first, last] = [item, { ...item, id: "i3", prompt: "Delete everything?" }];
    const open = [first, question, last];
    for (const [route, Page, data] of pages) {
      const routes: Record<string, unknown> = { [route]: data(open) };
      fakeHub(routes);
      const page = await draw(<Page />);
      const deck = () => page.querySelector<HTMLElement>(".deck");
      const held = () => deck()?.style.pointerEvents === "none";
      const field = () => page.querySelector(".deck :is(textarea, input:not([type=radio]))");
      const read = async (items: OpenItem[]) => {
        routes[route] = data(items);
        await act(async () => void dispatchEvent(new Event("focus")));
      };
      const pick =
        Page === YourDay
          ? () => press("button", "Next", page)
          : () => press("button", "Which project first?2 h", page);
      await look();
      await pick();
      expect(held()).toBe(true);
      await look();
      expect(held()).toBe(false);
      const words = field() as HTMLInputElement;
      await act(async () => words.focus());
      await type(words, "The hub");
      // Its row again, which brings it into view: the second press of two is over the card by then.
      if (Page === InboxPage) {
        await pick();
        expect(held()).toBe(true);
        await look();
      }
      // Another is answered elsewhere, or comes: a row above it, or Previous and Next, with it.
      for (const items of [open.slice(1), [question], open]) {
        expect(held()).toBe(false);
        await read(items);
        expect(page.querySelector(".ask h2")?.textContent).toBe("Which project first?");
        expect(held()).toBe(Page === InboxPage || items.length !== 2);
        // The keyboard is not where the pointer is, and may be in it.
        expect(deck()?.inert).toBeFalsy();
        await look();
      }
      expect(field()).toBe(words);
      expect(words.value).toBe("The hub");
    }
  });

  it("keeps the keyboard's place when what it answered goes", async () => {
    const look = holdTime();
    for (const [route, Page, data] of pages) {
      const routes: Record<string, unknown> = { [route]: data([item]) };
      routes["POST inbox/i1"] = { ok: true, status: "ok" };
      fakeHub(routes);
      const page = await draw(<Page />);
      routes[route] = data([]);
      await look();
      await act(async () => named("button", "Send", page)?.focus());
      await press("button", "Send", page);
      expect(document.activeElement?.textContent).toMatch(/Nothing (is waiting|needs you)\./);
      expect(document.activeElement?.matches("section[aria-labelledby]")).toBe(true);
    }
  });

  it("shows itself once the hub is back, without being asked", async () => {
    for (const [route, Page, data] of pages) {
      const routes: Record<string, unknown> = {};
      fakeHub(routes);
      const page = await draw(<Page />);
      expect(page.textContent).not.toContain("Send an email with Gmail?");
      routes[route] = data([item]);
      await act(async () => void dispatchEvent(new Event("focus")));
      expect(page.textContent).toContain("Send an email with Gmail?");
    }
  });

  it("is read again when the person comes back to the window", async () => {
    const routes: Record<string, unknown> = { "GET inbox": { open: [], decided: [] } };
    fakeHub(routes);
    const page = await draw(<InboxPage />);
    expect(page.textContent).toContain("Nothing is waiting.");
    routes["GET inbox"] = { open: [item], decided: [] };
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(page.textContent).toContain("Send an email with Gmail?");
    // One that fails leaves what is there.
    routes["GET inbox"] = undefined;
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(named("button", "Send")).toBeDefined();
  });
});
