// @vitest-environment happy-dom
// Chats that people share, against a hub that is played here: who is in one, who said what, letting
// teammates in and taking them out, and hearing of what is new without asking.
import { useLocation } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetChats } from "./data/chats.ts";
import type { TeamMember } from "./data/team.ts";
import { SharedPage } from "./pages/shared.tsx";
import { SharedChats, SharedProvider } from "./shared.tsx";
import { SharedBar } from "./shared-bar.tsx";
import { draw, named, press, type } from "./test-kit.tsx";

type Said = { person: string; text: string; byAgent?: boolean };
type Chat = { id: string; title: string; startedBy: string; in: string[]; said: Said[] };

const names: Record<string, string> = { ada: "Ada", ben: "Ben", cy: "Cy" };
const team = Object.keys(names).map(
  (id, index) =>
    ({ id, displayName: names[id], joinedAt: `2026-0${index + 1}-01`, email: null }) as TeamMember,
);

let chats: Chat[];
/** Who has the app open. */
let here: string[];
/** Which of the person's own chats their agent works in, for each shared one. */
let works: Record<string, string>;
let sent: string[];
/** What the hub refuses the next change with. */
let refuses: { status: number; code: string } | undefined;
let away: boolean;
let where: string;

const refuse = (status: number, code: string) =>
  Response.json({ ok: false, code, error: code }, { status });

/** The hub, to Ada. */
async function hub(url: string, init: RequestInit = {}): Promise<Response> {
  if (away) throw new TypeError("Failed to fetch");
  const { pathname, searchParams } = new URL(url, "http://hub");
  const path = pathname.replace("/eve/v1/hub/shared", "").slice(1);
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  if (method !== "GET") {
    sent.push(`${method} ${path}`.trim());
    if (refuses) return refuse(refuses.status, refuses.code);
  }
  const mine = chats.filter((chat) => chat.in.includes("ada"));
  if (!path && method === "GET")
    return Response.json({
      chats: mine.map(({ id, title, said }) => ({
        id,
        title,
        lastActive: new Date(Date.UTC(2026, 11, 30) + said.length * 1000).toISOString(),
        agent: works[id] ?? null,
        asked: false,
      })),
    });
  if (!path) {
    chats.push({ id: body.id, title: "The launch", startedBy: "ada", in: ["ada"], said: [] });
    works[body.id] = body.conversation;
    return Response.json({ ok: true });
  }
  const [id, what, who] = path.split("/");
  const chat = mine.find((one) => one.id === id);
  if (!chat) return refuse(404, "shared_chat_not_found");
  if (what === "people" && who) {
    chat.in = method === "PUT" ? [...chat.in, who] : chat.in.filter((one) => one !== who);
    return Response.json({ ok: true });
  }
  if (what === "messages") {
    chat.said.push({ person: "ada", text: body.text.trim() });
    return Response.json({ ok: true, n: chat.said.length });
  }
  const after = Number(searchParams.get("after") ?? 0);
  const { title, startedBy, said } = chat;
  return Response.json({
    chat: { id, title, startedBy, last: said.length, agent: works[id] ?? null },
    people: chat.in.map((one) => ({ id: one, name: names[one], here: here.includes(one) })),
    messages: said
      .map(({ person, text, byAgent = false }, index) => ({
        ...{ n: index + 1, person, name: names[person], byAgent, asks: null, text },
        at: "2026-12-30T10:42:00.000Z",
      }))
      // As the hub does, so many at a time.
      .slice(after, after + 200),
  });
}

/** The line that the hub tells of changes on. */
class Line {
  static readonly CLOSED = 2;
  static all: Line[] = [];
  static get last() {
    return Line.all.at(-1) as Line;
  }
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  constructor(readonly url: string) {
    Line.all.push(this);
  }
  close() {
    this.readyState = Line.CLOSED;
  }
  open = () => act(async () => this.onopen?.());
  says = (chat: string) => act(async () => this.onmessage?.({ data: chat }));
  /** The hub refused it, so the browser gives up. */
  refused = () =>
    act(async () => {
      this.readyState = Line.CLOSED;
      this.onerror?.();
    });
}

beforeEach(() => {
  chats = [
    {
      id: "s1",
      title: "The launch",
      startedBy: "ada",
      in: ["ada", "ben"],
      said: [
        { person: "ada", text: "When do we launch?" },
        { person: "ada", text: "On the **14th**.", byAgent: true },
        { person: "ben", text: "Is that a Monday?" },
      ],
    },
  ];
  [here, works, sent, refuses, away] = [["ada", "ben"], { s1: "c1" }, [], undefined, false];
  Line.all = [];
  vi.stubGlobal("EventSource", Line);
  vi.stubGlobal("fetch", hub);
});
afterEach(() => {
  forgetChats();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Probe() {
  where = useLocation().pathname;
  return null;
}

/** The page at that address, with the sidebar's list, for an organization that has shared chats or not. */
const open = (at = "/shared/s1", on = true) =>
  draw(
    <SharedProvider on={on} person="ada" team={team} chats={[{ id: "c1" }, { id: "c2" }]}>
      <Probe />
      <SharedChats />
      <Page />
    </SharedProvider>,
    at,
  );
/** What the router shows. */
function Page() {
  const { pathname } = useLocation();
  const [, kind, id] = pathname.split("/");
  if (kind === "shared") return <SharedPage id={id} />;
  return kind === "chat" ? <SharedBar chatId={id} /> : null;
}

const said = () =>
  [...document.querySelectorAll("[role=log] article")].map((el) =>
    (el.textContent ?? "").replace(/\s+/g, " ").trim(),
  );
const box = () => document.querySelector("textarea") as HTMLTextAreaElement;
const listed = () =>
  [...document.querySelectorAll("[aria-label='Shared chats'] li")].map((li) => li.textContent);
const people = () =>
  [...document.querySelectorAll("[aria-label='In this chat'] li")].map((li) => li.textContent);
const alert = () => document.querySelector("[role=alert]")?.textContent;
/** Says yes or no in the open question, and lets it close. */
const answer = async (name: string) => {
  await press("button", name, document.querySelector("[role=alertdialog]") ?? undefined);
  await vi.waitFor(() => expect(document.querySelector("[role=alertdialog]")).toBeNull());
};

describe("a shared chat", () => {
  it("says who said what, a person's own words and an agent's each under their name", async () => {
    await open();
    expect(said()).toEqual([
      "You When do we launch?",
      "Your agent 10:42 On the 14th.",
      "B Ben 10:42 Is that a Monday?",
    ]);
    expect(document.querySelector("[role=log] strong")?.textContent).toBe("14th");
    expect(document.querySelector("h1")?.textContent).toBe("The launch");
  });

  it("never draws a person's words as anything but words", async () => {
    chats[0].said = [{ person: "ben", text: "<b>Hi</b> **you**" }];
    await open();
    expect(said()).toEqual(["B Ben 10:42 <b>Hi</b> **you**"]);
  });

  it("reads a long one to its end", async () => {
    chats[0].said = Array.from({ length: 450 }, (_, i) => ({ person: "ben", text: `No. ${i}` }));
    await open();
    await vi.waitFor(() => expect(said().at(-1)).toContain("No. 449"));
    expect(said()).toHaveLength(450);
  });

  it("shows what a teammate says at once, and only what is new is read", async () => {
    await open();
    await Line.last.open();
    const asked = vi.fn(hub);
    vi.stubGlobal("fetch", asked);
    chats[0].said.push({ person: "ben", text: "Hello?" });
    await Line.last.says("s1");
    expect(said().at(-1)).toBe("Ben 10:42 Hello?");
    expect(asked.mock.calls.map(([url]) => url)).toContain("/eve/v1/hub/shared/s1?after=3");
    // Another chat's news reads nothing here.
    asked.mockClear();
    await Line.last.says("s2");
    expect(asked.mock.calls.map(([url]) => url)).toEqual(["/eve/v1/hub/shared"]);
  });

  it("sends what the person writes, to everyone in it", async () => {
    await open();
    await type(box(), "  It is.\n");
    await press("button", "Send");
    expect(said().at(-1)).toBe("You It is.");
    expect(said()).toHaveLength(4);
    expect(box().value).toBe("");
    expect(sent).toEqual(["POST s1/messages"]);
  });

  it("shows it as on its way until the hub has it, once", async () => {
    let take = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") await new Promise<void>((resolve) => (take = resolve));
      return hub(url, init);
    });
    await open();
    await type(box(), "It is.");
    await press("button", "Send");
    expect(said().at(-1)).toBe("You It is. Sending");
    // Word of it can come before the hub's own answer does.
    chats[0].said.push({ person: "ada", text: "It is." });
    await Line.last.says("s1");
    expect(said().slice(3)).toEqual(["You It is."]);
    chats[0].said.pop();
    await act(async () => take());
    expect(said().slice(3)).toEqual(["You It is."]);
  });

  it("puts what did not go back in the box, and sends the same once", async () => {
    await open();
    const keys: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") keys.push(JSON.parse(String(init.body)).key);
      return hub(url, init);
    });
    away = true;
    await type(box(), "It is.");
    await press("button", "Send");
    expect([box().value, alert()]).toEqual(["It is.", "Could not send it. Try again."]);
    expect(said()).toHaveLength(3);
    away = false;
    await press("button", "Send");
    expect([box().value, alert()]).toEqual(["", undefined]);
    expect(said().at(-1)).toBe("You It is.");
    expect(new Set(keys).size).toBe(1);
  });

  it("says when a message is too long", async () => {
    await open();
    refuses = { status: 400, code: "invalid_message" };
    await type(box(), "Long");
    await press("button", "Send");
    expect(alert()).toBe("That is too long to send. A message can have 40,000 characters.");
    expect(box().value).toBe("Long");
  });

  it("says that it loads, that the hub is away, and opens by itself once it is back", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const page = await open();
    expect(page.textContent).toContain("Loading");
    vi.stubGlobal("fetch", hub);
    away = true;
    const second = await open();
    expect(second.textContent).toContain("Cannot reach the hub.");
    away = false;
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(second.textContent).toContain("Is that a Monday?");
  });

  it("closes for whoever is taken out, old messages too", async () => {
    const page = await open();
    chats[0].in = ["ben"];
    await Line.last.says("s1");
    expect(page.textContent).toContain("You are no longer in this chat.");
    expect(page.textContent).not.toContain("When do we launch?");
    expect(document.querySelector("textarea")).toBeNull();
    expect(listed()).toEqual([]);
  });

  it("one that is not theirs, or not there, says no more than that", async () => {
    const page = await open("/shared/s9");
    expect(page.textContent).toContain("You are not in this chat.");
  });

  it("with nothing said in it says so", async () => {
    chats[0].said = [];
    const page = await open();
    expect(page.textContent).toContain("Nothing has been said yet.");
  });
});

describe("who is in it", () => {
  it("is said by name, and who does not have the app open", async () => {
    here = ["ada"];
    await open();
    expect(people()).toEqual(["AYou", "BBen away"]);
    here = ["ada", "ben"];
    await Line.last.says("s1");
    expect(people()).toEqual(["AYou", "BBen"]);
  });

  it("whoever began it lets a teammate in, once told what they will see", async () => {
    await open();
    await press("button", "Invite");
    const rows = [...document.querySelectorAll("[role=option]")].map((el) => el.textContent);
    expect(rows).toEqual(["Cy"]);
    await press("option", "Cy");
    const question = document.querySelector("[role=alertdialog]")?.textContent;
    expect(question).toContain("Let Cy into this chat?");
    expect(question).toContain("Everything said here so far, by everyone.");
    expect(sent).toEqual([]);
    await answer("Let Cy in");
    expect(sent).toEqual(["PUT s1/people/cy"]);
    expect(people()).toEqual(["AYou", "BBen", "CCy away"]);
    // Nobody is left to invite.
    expect(named("button", "Invite")).toBeUndefined();
  });

  it("a no lets nobody in", async () => {
    await open();
    await press("button", "Invite");
    await press("option", "Cy");
    await answer("Not now");
    expect(sent).toEqual([]);
  });

  it("whoever began it takes a teammate out", async () => {
    await open();
    await press("button", "More for this chat");
    await press("menuitem", "Take Ben out");
    await answer("Take Ben out");
    expect(sent).toEqual(["DELETE s1/people/ben"]);
    expect(people()).toEqual(["AYou"]);
  });

  it("anyone leaves, and is told first that it can't be opened any more", async () => {
    chats[0].startedBy = "ben";
    await open();
    expect(named("button", "Invite")).toBeUndefined();
    await press("button", "More for this chat");
    expect([...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent)).toEqual([
      "Leave this chat",
    ]);
    await press("menuitem", "Leave this chat");
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain(
      "You can't open it any more",
    );
    await answer("Leave");
    expect(sent).toEqual(["DELETE s1/people/ada"]);
    expect(where).toBe("/");
    expect(listed()).toEqual([]);
  });

  it("says when a change did not go through", async () => {
    await open();
    refuses = { status: 503, code: "unavailable" };
    await press("button", "Invite");
    await press("option", "Cy");
    await answer("Let Cy in");
    expect(alert()).toBe("Could not let Cy in. Try again.");
  });
});

describe("a chat of their own", () => {
  it("becomes one with a teammate in it, on a yes to what that shows them", async () => {
    await open("/chat/c2");
    await press("button", "Invite a teammate");
    await press("option", "Ben");
    const question = document.querySelector("[role=alertdialog]")?.textContent;
    expect(question).toContain("Everything said here: what you asked, and your agent's answers");
    expect(question).toContain("What your agent read, its steps and your files.");
    expect(sent).toEqual([]);
    await answer("Let Ben in");
    const [, id] = /^\/shared\/([0-9a-f-]{36})$/.exec(where) ?? [];
    expect(sent).toEqual(["POST", `PUT ${id}/people/ben`]);
    expect(works[id]).toBe("c2");
    await vi.waitFor(() => expect(listed()).toHaveLength(2));
  });

  it.each([
    ["still_writing", "Your agent is still writing. Try again when it is done."],
    [
      "brief_not_shared",
      "Your brief is in this chat, and it stays yours. Start a new one to share.",
    ],
    ["conversation_not_found", "Could not share this chat. Try again."],
  ])("says why it can't be shared: %s", async (code, says) => {
    await open("/chat/c2");
    refuses = { status: 409, code };
    await press("button", "Invite a teammate");
    await press("option", "Ben");
    await answer("Let Ben in");
    expect([alert(), where]).toEqual([says, "/chat/c2"]);
  });

  it("tried again makes no second one", async () => {
    await open("/chat/c2");
    const begun: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method !== "POST") return hub(url, init);
      begun.push(JSON.parse(String(init.body)).id);
      if (begun.length > 1) return hub(url, init);
      throw new TypeError("Failed to fetch");
    });
    for (let times = 0; times < 2; times++) {
      await press("button", "Invite a teammate");
      await press("option", "Ben");
      await answer("Let Ben in");
    }
    expect(begun).toHaveLength(2);
    expect(new Set(begun).size).toBe(1);
  });

  it("says so when it began and the teammate could not be let in", async () => {
    await open("/chat/c2");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
      init?.method === "PUT" ? refuse(503, "unavailable") : hub(url, init),
    );
    await press("button", "Invite a teammate");
    await press("option", "Ben");
    await answer("Let Ben in");
    // It is a shared one by now, so inviting goes on there.
    await vi.waitFor(() => expect(named("button", "Invite a teammate")).toBeUndefined());
    expect(alert()).toBe("Could not let Ben in. Open the chat and invite them there.");
  });

  it("is not offered for one with nothing in it yet, nor with nobody to invite", async () => {
    await open("/chat/c9");
    expect(named("button", "Invite a teammate")).toBeUndefined();
  });

  it("says that it is private where their agent works for a shared one, and leads back", async () => {
    const page = await open("/chat/c1");
    expect(page.textContent).toContain(
      "Only you see this. Your agent works here for “The launch”.",
    );
    expect(named("button", "Invite a teammate")).toBeUndefined();
    const back = [...page.querySelectorAll("a")].find((a) => a.textContent === "Open the chat");
    expect(back?.getAttribute("href")).toBe("/shared/s1");
  });
});

describe("the list of them", () => {
  it("names each, and marks one where something is new until it is opened", async () => {
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await open();
    expect(listed()).toEqual(["The launch", "Hiring"]);
    expect(document.querySelector("[aria-current=page]")?.textContent).toBe("The launch");
    chats[1].said.push({ person: "ben", text: "Hi" });
    chats[0].said.push({ person: "ben", text: "Hi" });
    await Line.last.says("s2");
    // The open one is being read.
    expect(listed()).toEqual(["The launch", "Hiring New"]);
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>("nav a, li a")]
        .find((a) => a.textContent === "Hiring New")
        ?.click();
    });
    expect(where).toBe("/shared/s2");
    expect(listed()).toEqual(["The launch", "Hiring"]);
  });

  it("shows nothing and asks for nothing where the organization has none", async () => {
    const asked = vi.fn(hub);
    vi.stubGlobal("fetch", asked);
    const page = await open("/chat/c1", false);
    expect(page.textContent).toBe("");
    expect(asked).not.toHaveBeenCalled();
    expect(Line.all).toHaveLength(0);
  });
});

describe("the line that says what is new", () => {
  it("is one for the window, and what came while it was down is read as it opens", async () => {
    await open();
    expect(Line.all.map(({ url }) => url)).toEqual(["/eve/v1/hub/live"]);
    chats[0].said.push({ person: "ben", text: "While you were away" });
    await Line.last.open();
    expect(said().at(-1)).toContain("While you were away");
  });

  it("is opened again once the hub has renewed who is signed in, and not over and over", async () => {
    await open();
    await Line.last.open();
    await Line.last.refused();
    expect(Line.all).toHaveLength(2);
    // Refused again before it opened: the next try waits for the person to come back, or a minute.
    await Line.last.refused();
    expect(Line.all).toHaveLength(2);
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(Line.all).toHaveLength(3);
  });
});
