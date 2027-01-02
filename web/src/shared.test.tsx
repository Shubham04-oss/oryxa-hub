// @vitest-environment happy-dom
// Chats that people share, against a hub that is played here: who is in one, who said what, letting
// teammates in and taking them out, hearing of what is new without asking, and asking each one's agent.
import { Link, useLocation } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import { boxOf, forgetChats, heldIn, keepHeld, markGone, putBack } from "./data/chats.ts";
import type { Standing } from "./data/shared.ts";
import type { TeamMember } from "./data/team.ts";
import { AuditTab } from "./pages/activity.tsx";
import { SharedPage } from "./pages/shared.tsx";
import { agentLook, SharedProvider, useShared } from "./shared.tsx";
import { SharedBar } from "./shared-bar.tsx";
import { clear, draw, named, press, type } from "./test-kit.tsx";

type Said = {
  person: string;
  text: string;
  byAgent?: boolean;
  asks?: string;
  key?: string;
  at?: string;
};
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
/** How the person's own agent stands there. */
let stands: Record<string, Partial<Standing>>;
/** How often that was read. */
let looks: number;
let sent: string[];
/** What the hub refuses the next change with. */
let refuses: { status: number; code: string } | undefined;
/** What it answers every call with, once the person is out of it all. */
let ended: { status: number; code: string } | undefined;
let away: boolean;
let where: string;
/** Asks the hub again who is signed in. */
const reload = vi.fn();

const refuse = (status: number, code: string) =>
  Response.json({ ok: false, code, error: code }, { status });

/** What came with the last change. */
let body: Record<string, string>;

/** The hub, to Ada. */
async function hub(url: string, init: RequestInit = {}): Promise<Response> {
  if (away) throw new TypeError("Failed to fetch");
  const { pathname, searchParams } = new URL(url, "http://hub");
  const path = pathname.replace("/eve/v1/hub/shared", "").slice(1);
  const method = init.method ?? "GET";
  if (init.body) body = JSON.parse(String(init.body));
  if (method !== "GET") {
    sent.push(`${method} ${path}`.trim());
    if (refuses) return refuse(refuses.status, refuses.code);
  }
  if (ended) return refuse(ended.status, ended.code);
  if (path.includes("conversations/")) return Response.json({ ok: true });
  const mine = chats.filter((chat) => chat.in.includes("ada"));
  if (!path && method === "GET")
    return Response.json({
      chats: mine.map(({ id, title, said }) => ({
        id,
        title,
        lastActive: new Date(Date.UTC(2026, 11, 30) + said.length * 1000).toISOString(),
        agent: works[id] ?? null,
        asked: asksAda(said),
      })),
    });
  if (!path) {
    if (!chats.some(({ id }) => id === body.id))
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
  const { text = "", asks, conversation } = body;
  if (what === "messages") {
    const had = chat.said.findIndex(({ key }) => key === body.key);
    if (had < 0) chat.said.push({ person: "ada", text: text.trim(), asks, key: body.key });
    return Response.json({ ok: true, n: had < 0 ? chat.said.length : had + 1 });
  }
  if (what === "agent" && method === "PUT") {
    works[id] ??= conversation;
    return Response.json({ ok: true, conversation: works[id] });
  }
  if (what === "agent") {
    looks++;
    const stand = { conversation: works[id], state: "idle", heard: 0, ...stands[id] };
    return Response.json({ agent: stand });
  }
  if (what === "answers") {
    const { text: draft = "" } = stands[id] as { text?: string };
    chat.said.push({ person: "ada", text: text || draft, byAgent: !text });
    stands[id] = {};
    return Response.json({ ok: true, n: chat.said.length });
  }
  const after = Number(searchParams.get("after") ?? 0);
  const { title, startedBy, said } = chat;
  return Response.json({
    chat: { id, title, startedBy, last: said.length, agent: works[id] ?? null },
    people: chat.in.map((one) => ({ id: one, name: names[one] ?? "", here: here.includes(one) })),
    messages: said
      .map(({ person, text, byAgent = false, asks, key, at }, index) => ({
        ...{ n: index + 1, person, name: names[person] ?? "", byAgent, text },
        asks: asks ? { id: asks, name: names[asks] ?? "" } : null,
        key: (person === "ada" && key) || null,
        at: at ?? `${new Date().toISOString().slice(0, 11)}10:42:00.000Z`,
      }))
      // As the hub does, so many at a time.
      .slice(after, after + 200),
  });
}

const ALREADY =
  "This answer was sent already, without your last changes. Write a message to add them.";
const NOT_TAKEN =
  "That can't be sent. It has more than 40,000 characters, or some that are not text.";

/** Whether one asks Ada's agent, and neither has said anything since. */
const asksAda = (said: Said[]) =>
  said.findLastIndex(({ asks }) => asks === "ada") >
  said.findLastIndex(({ person }) => person === "ada");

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
  ended = undefined;
  reload.mockClear();
  [stands, looks, body] = [{}, 0, {}];
  Line.all = [];
  // The page says when in the computer's own time zone.
  vi.stubEnv("TZ", "UTC");
  vi.stubGlobal("EventSource", Line);
  vi.stubGlobal("fetch", hub);
});
afterEach(() => {
  forgetChats();
  sessionStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Probe() {
  where = useLocation().pathname;
  return null;
}
/** The chats that there are, and what is new in them, as the tool with every chat has them. */
function List() {
  const { on, chats, fresh } = useShared();
  if (!on) return null;
  return (
    <ul aria-label="Shared chats">
      {chats?.map(({ id, title, asked }) => (
        <li key={id}>
          <Link to="/shared/$id" params={{ id }}>
            {title}
          </Link>
          {asked ? " Asks you" : fresh.has(id) && " New"}
        </li>
      ))}
    </ul>
  );
}

/** The page at that address, with the sidebar's list, for an organization that has shared chats or not. */
const open = (at = "/shared/s1", on = true) =>
  draw(
    <SessionProvider value={{ reload } as unknown as Session}>
      <SharedProvider on={on} person="ada" team={team} chats={[{ id: "c1" }, { id: "c2" }]}>
        <Probe />
        <List />
        <Page />
      </SharedProvider>
    </SessionProvider>,
    at,
  );
/** Goes to that chat from the list. */
const go = (title: string) =>
  act(async () => {
    [...document.querySelectorAll<HTMLElement>("[aria-label='Shared chats'] a")]
      .find((a) => a.textContent === title)
      ?.click();
  });
/** The hub has it, and the answer is lost on the way. */
const loses = (method: string) =>
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const response = await hub(url, init);
    if (init?.method === method) throw new TypeError("Failed to fetch");
    return response;
  });
/** What the router shows. */
function Page() {
  const { pathname } = useLocation();
  const [, kind, id] = pathname.split("/");
  if (kind === "shared") return <SharedPage id={id} />;
  if (kind === "audit") return <AuditTab />;
  return kind === "chat" ? <SharedBar chatId={id} /> : null;
}

const said = () =>
  [...document.querySelectorAll("[role=log] .message")].map((el) =>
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
      "BBen 10:42 Is that a Monday?",
    ]);
    expect(document.querySelector("[role=log] strong")?.textContent).toBe("14th");
    expect(document.querySelector("h1")?.textContent).toBe("The launch");
  });

  it("never draws a person's words as anything but words", async () => {
    chats[0].said = [{ person: "ben", text: "<b>Hi</b> **you**" }];
    await open();
    expect(said()).toEqual(["BBen 10:42 <b>Hi</b> **you**"]);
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

  it("goes to what they say, from further up too", async () => {
    await open();
    const list = document.querySelector(".thread") as HTMLElement;
    list.scrollTop = -900;
    await type(box(), "It is.");
    await press("button", "Send");
    await vi.waitFor(() => expect(list.scrollTop).toBe(0));
  });

  it("shows it as on its way until the hub has it, once", async () => {
    let take = () => {};
    let key = "";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") {
        key = JSON.parse(String(init.body)).key;
        await new Promise<void>((resolve) => (take = resolve));
      }
      return hub(url, init);
    });
    await open();
    await type(box(), "It is.");
    await press("button", "Send");
    expect(said().at(-1)).toBe("You It is. Sending");
    // Said once it stands there, and not twice: this would tell it as another one.
    const going = document.querySelector("[aria-live=off]");
    expect(going?.textContent).toContain("It is.");
    // Word of it can come before the hub's own answer does.
    chats[0].said.push({ person: "ada", text: "It is.", key });
    await Line.last.says("s1");
    expect(said().slice(3)).toEqual(["You It is."]);
    await act(async () => take());
    expect(said().slice(3)).toEqual(["You It is."]);
  });

  it("sends one after another, so that they stand as they were written", async () => {
    const takes: (() => void)[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") await new Promise<void>((resolve) => takes.push(resolve));
      return hub(url, init);
    });
    await open();
    for (const words of ["One", "One", "Two"]) {
      await type(box(), words);
      await press("button", "Send");
    }
    expect(takes).toHaveLength(1);
    await act(async () => takes[0]());
    // The same words twice are two messages, and the second is still on its way.
    expect(said().slice(3)).toEqual(["You One", "You One Sending", "You Two Sending"]);
    await act(async () => takes[1]());
    await act(async () => takes[2]());
    expect(said().slice(3)).toEqual(["You One", "You One", "You Two"]);
  });

  it("sends what was on its way again after a reload, each once and in their order", async () => {
    let drop: (() => void)[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method !== "POST") return hub(url, init);
      // The hub has the first, and its answer is lost with the page.
      await hub(url, init);
      return new Promise<Response>((_, reject) =>
        drop.push(() => reject(new TypeError("Failed to fetch"))),
      );
    });
    await open();
    for (const words of ["One", "Two"]) {
      await type(box(), words);
      await press("button", "Send");
    }
    expect([chats[0].said.length, said().at(-1)]).toEqual([4, "You Two Sending"]);
    await act(async () => {
      for (const one of drop) one();
      drop = [];
    });
    vi.stubGlobal("fetch", hub);
    const kept = { ...sessionStorage };
    chats[0].said.splice(4);
    clear();
    forgetChats();
    for (const [key, value] of Object.entries(kept)) sessionStorage.setItem(key, value);
    await open();
    await vi.waitFor(() => expect(said().slice(3)).toEqual(["You One", "You Two"]));
    expect(chats[0].said.slice(3).map(({ text }) => text)).toEqual(["One", "Two"]);
    expect(box().value).toBe("");
    await vi.waitFor(() => expect(sessionStorage).toHaveLength(0), 2000);
  });

  it("is still on its way for whoever looks at another chat meanwhile and comes back", async () => {
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
      init?.method === "POST" ? new Promise(() => {}) : hub(url, init),
    );
    await open();
    await type(box(), "One");
    await press("button", "Send");
    await go("Hiring");
    await go("The launch");
    expect(said().at(-1)).toBe("You One Sending");
  });

  it("takes one whose answer was lost for sent, as the chat has it", async () => {
    await open();
    loses("POST");
    await type(box(), "It is.");
    await press("button", "Send");
    expect(said().slice(3)).toEqual(["You It is."]);
    expect([box().value, alert()]).toEqual(["", undefined]);
    // Nor does it join what they had begun to write since.
    let fail = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const response = await hub(url, init);
      if (init?.method !== "POST") return response;
      return new Promise<Response>((_, reject) => {
        fail = () => reject(new TypeError("Failed to fetch"));
      });
    });
    await type(box(), "Two");
    await press("button", "Send");
    await type(box(), "Thr");
    await act(async () => fail());
    expect([said().at(-1), box().value]).toEqual(["You Two", "Thr"]);
  });

  it("clears the box once the chat turns out to have it after all", async () => {
    await open();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") {
        await hub(url, init);
        away = true;
      }
      return hub(url, init);
    });
    await type(box(), "It is.");
    await press("button", "Send");
    expect([box().value, alert()]).toEqual(["It is.", "Could not send it. Try again."]);
    away = false;
    await Line.last.says("s1");
    expect(said().slice(3)).toEqual(["You It is."]);
    expect([box().value, alert()]).toEqual(["", undefined]);
  });

  it("knows one that failed again after the person looked at another chat", async () => {
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await open();
    const keys: string[] = [];
    let fail = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method !== "POST") return hub(url, init);
      keys.push(JSON.parse(String(init.body)).key);
      if (keys.length > 1) return hub(url, init);
      return new Promise<Response>((_, reject) => {
        fail = () => reject(new TypeError("Failed to fetch"));
      });
    });
    await type(box(), "It is.");
    await press("button", "Send");
    await go("Hiring");
    await act(async () => fail());
    await go("The launch");
    expect([box().value, alert()]).toEqual(["It is.", "Could not send it. Try again."]);
    await press("button", "Send");
    expect([keys.length, new Set(keys).size]).toEqual([2, 1]);
  });

  it("calls someone who has not set a name as the team does, and says the day of what is older", async () => {
    const mates = team.map((one) =>
      one.id === "ben" ? { ...one, displayName: "", email: "b@x.y" } : one,
    );
    [names.ben, names.cy] = ["", ""];
    onTestFinished(() => {
      [names.ben, names.cy] = ["Ben", "Cy"];
    });
    chats[0].in.push("gone");
    chats[0].said = [
      { person: "ben", text: "Hello", at: "2020-03-01T10:42:00.000Z", asks: "gone" },
      { person: "ben", text: "It is.", byAgent: true },
      { person: "gone", text: "Bye" },
    ];
    await draw(
      <SessionProvider value={{ reload } as unknown as Session}>
        <SharedProvider on person="ada" team={mates} chats={[]}>
          <SharedPage id="s1" />
        </SharedProvider>
      </SessionProvider>,
    );
    expect(said()).toEqual([
      "Bb@x.y 10:42 HelloAsked Unnamed’s agent",
      "b@x.y’s agent 10:42 It is.",
      "UUnnamed 10:42 Bye",
    ]);
    const days = [...document.querySelectorAll(".day-begins")].map((el) => el.textContent);
    expect(days).toEqual(["1 March 2020, 10:42", "Today, 10:42"]);
    expect(people()).toEqual(["You", "b@x.y", "Unnamed away"]);
  });

  it.each([
    [403, "person_removed"],
    [401, "sign_in_required"],
  ])("closes for one who is no longer signed in to it: %s %s", async (status, code) => {
    const page = await open();
    ended = { status, code };
    await Line.last.says("s1");
    expect(reload).toHaveBeenCalled();
    expect(page.textContent).not.toContain("When do we launch?");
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
    expect(alert()).toBe(NOT_TAKEN);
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
    expect(people()).toEqual(["You", "Ben away"]);
    here = ["ada", "ben"];
    await Line.last.says("s1");
    expect(people()).toEqual(["You", "Ben"]);
  });

  it("whoever began it lets a teammate in, once told what they will see", async () => {
    await open();
    await act(async () => named("button", "Invite a teammate")?.focus());
    await press("button", "Invite a teammate");
    const rows = [...document.querySelectorAll("[role=option]")].map((el) => el.textContent);
    expect(rows).toEqual(["Cy"]);
    await press("option", "Cy");
    const question = document.querySelector("[role=alertdialog]")?.textContent;
    expect(question).toContain("Let Cy into this chat?");
    expect(question).toContain("Everything said here so far, by everyone.");
    expect(sent).toEqual([]);
    await answer("Let Cy in");
    expect(sent).toEqual(["PUT s1/people/cy"]);
    expect(people()).toEqual(["You", "Ben", "Cy away"]);
    // Nobody is left to invite, and the keyboard goes on where the button was no more.
    expect(named("button", "Invite a teammate")).toBeUndefined();
    expect(document.activeElement).toBe(box());
  });

  it("a no lets nobody in", async () => {
    await open();
    await press("button", "Invite a teammate");
    await press("option", "Cy");
    await answer("Not now");
    expect(sent).toEqual([]);
  });

  it("whoever began it takes a teammate out", async () => {
    await open();
    await press("button", "More for this chat");
    await press("menuitem", "Take Ben outHere");
    await answer("Take Ben out");
    expect(sent).toEqual(["DELETE s1/people/ben"]);
    expect(people()).toEqual(["You"]);
  });

  it("anyone leaves, and is told first that it can't be opened any more", async () => {
    chats[0].startedBy = "ben";
    await open();
    expect(named("button", "Invite a teammate")).toBeUndefined();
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
    await press("button", "Invite a teammate");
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
    // The button went with its page, so the keyboard goes on in the new one.
    await vi.waitFor(() => expect(document.activeElement).toBe(box()));
    await vi.waitFor(() => expect(listed()).toHaveLength(2));
  });

  it.each([
    ["still_writing", "Your agent is still writing. Try again when it is done."],
    [
      "brief_not_shared",
      "Your brief is in this chat, and it stays yours. Start a new one to share.",
    ],
    ["already_shared", "This chat was shared before. Start a new one to share."],
    ["main_not_shared", "This is your main chat, and it stays yours. Start a new one to share."],
    ["conversation_not_found", "Could not share this chat. Try again."],
  ])("says why it can't be shared: %s", async (code, says) => {
    await open("/chat/c2");
    refuses = { status: 409, code };
    await press("button", "Invite a teammate");
    await press("option", "Ben");
    await answer("Let Ben in");
    expect([alert(), where]).toEqual([says, "/chat/c2"]);
  });

  it("shows that it goes on, and does not fetch back a person who went elsewhere", async () => {
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await open("/chat/c2");
    let take = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") await new Promise<void>((resolve) => (take = resolve));
      return hub(url, init);
    });
    await press("button", "Invite a teammate");
    await press("option", "Ben");
    await answer("Let Ben in");
    expect(named("button", "Sharing…")?.getAttribute("aria-disabled")).toBe("true");
    await go("Hiring");
    await act(async () => take());
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(where).toBe("/shared/s2");
  });

  it("whose answer was lost says that it is shared, and no more", async () => {
    await open("/chat/c2");
    loses("POST");
    await press("button", "Invite a teammate");
    await press("option", "Ben");
    await answer("Let Ben in");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Only you see this."));
    expect(alert()).toBeUndefined();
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
    await go("Hiring");
    expect(where).toBe("/shared/s2");
    expect(listed()).toEqual(["The launch", "Hiring"]);
    // One that they were let into meanwhile is new to them whole.
    chats.push({ id: "s3", title: "Offsite", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await Line.last.says("s3");
    expect(listed()).toEqual(["The launch", "Hiring", "Offsite New"]);
  });

  it("shows nothing and asks for nothing where the organization has none", async () => {
    const asked = vi.fn(hub);
    vi.stubGlobal("fetch", asked);
    const page = await open("/chat/c1", false);
    expect(page.textContent).toBe("");
    expect(asked).not.toHaveBeenCalled();
    expect(Line.all).toHaveLength(0);
  });

  it.each([true, false])("is in the Audit's filter only where there are any: %s", async (on) => {
    const page = await open("/audit", on);
    await press("combobox", "Kind of change: All activity", page);
    const names = [...document.querySelectorAll("[role=option]")].map((el) => el.textContent ?? "");
    expect(names.some((name) => name.startsWith("Chat started"))).toBe(true);
    const shared = names.filter((name) => /shared/i.test(name));
    expect(shared).toHaveLength(on ? 3 : 0);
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

  it("may die without a word, so what is here is read as the person comes back", async () => {
    await open();
    await Line.last.open();
    chats[0].said.push({ person: "ben", text: "Hello?" });
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(said().at(-1)).toContain("Hello?");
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

describe("asking somebody's agent", () => {
  const notes = () =>
    [...document.querySelectorAll("[role=log] .shared-note")].map((el) => el.textContent?.trim());
  const pick = async (from: string, to: string) => {
    await press("button", `To: ${from}`);
    await press("menuitemradio", to);
  };

  it("is said under the message, and who decides on the answer", async () => {
    chats[0].said = [{ person: "ada", text: "When?", asks: "ben" }];
    const page = await open();
    // True before Ben has let it, and after.
    expect(notes()).toEqual(["Asks Ben’s agent. Ben decides what it sends."]);
    here = ["ada"];
    await Line.last.says("s1");
    expect(notes()).toEqual(["Asks Ben’s agent. Ben is away, and sees it when they are back."]);
    chats[0].said.push({ person: "ben", text: "Friday.", byAgent: true });
    await Line.last.says("s1");
    expect(notes()).toEqual(["Asked Ben’s agent"]);
    // Nobody waits for one who is out of the chat.
    chats[0].said.push({ person: "ada", text: "Sure?", asks: "cy" });
    chats[0].said.push({ person: "ben", text: "And you?", asks: "ada" });
    await Line.last.says("s1");
    expect(notes().slice(1)).toEqual(["Asked Cy’s agent", "Asks your agent"]);
    expect(page.textContent).not.toContain("Cy decides");
  });

  it("goes to the chat for a teammate's, once, and to everyone again after", async () => {
    await open();
    await pick("Everyone", "Ben’s agent");
    expect(box().placeholder).toBe("Ask Ben’s agent. Ben lets it answer.");
    await type(box(), "Is the 14th a Monday?");
    await press("button", "Send");
    expect(body).toMatchObject({ text: "Is the 14th a Monday?", asks: "ben" });
    await vi.waitFor(() => expect(notes()).toHaveLength(1));
    await type(box(), "Thanks");
    await press("button", "Send");
    expect(body).toMatchObject({ text: "Thanks" });
    expect(body).not.toHaveProperty("asks");
  });

  it("asks again whom it asked, when it did not go", async () => {
    await open();
    await pick("Everyone", "Ben’s agent");
    await type(box(), "When?");
    refuses = { status: 503, code: "unavailable" };
    await press("button", "Send");
    refuses = undefined;
    expect(named("button", "To: Ben’s agent")).toBeDefined();
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await Line.last.says("s2");
    await go("Hiring");
    await go("The launch");
    await press("button", "Send");
    expect(body).toMatchObject({ text: "When?", asks: "ben" });
  });

  it("goes to one's own in private, and never into the chat", async () => {
    await open();
    await pick("Everyone", "Your agent, in private");
    expect(box().placeholder).toBe("Ask your agent, where only you see it");
    await type(box(), "What do my emails say of the 14th?");
    await press("button", "Send");
    await vi.waitFor(() => expect(where).toBe("/chat/c1"));
    expect(heldIn("ada", "c1").map(({ text }) => text)).toEqual([
      "What do my emails say of the 14th?",
    ]);
    expect([sent, chats[0].said.length]).toEqual([[], 3]);
  });

  it("is still for one's own as they come back to what they had begun to write", async () => {
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await open();
    await pick("Everyone", "Your agent, in private");
    await type(box(), "What do my emails say?");
    await go("Hiring");
    expect(named("button", "To: Everyone")).toBeDefined();
    await go("The launch");
    expect(box().value).toBe("What do my emails say?");
    await press("button", "Send");
    await vi.waitFor(() => expect(where).toBe("/chat/c1"));
    expect(sent).toEqual([]);
    // Once it is off, the next one is for everyone again.
    await go("The launch");
    expect(named("button", "To: Everyone")).toBeDefined();
  });

  it("stays for one's own when what went to everyone before it comes back", async () => {
    await open();
    let fail = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method !== "POST") return hub(url, init);
      await new Promise<void>((resolve) => (fail = resolve));
      return refuse(503, "unavailable");
    });
    await type(box(), "Hi all");
    await press("button", "Send");
    await pick("Everyone", "Your agent, in private");
    await type(box(), "What do my emails say?");
    await act(async () => fail());
    await vi.waitFor(() => expect(alert()).toBe("Could not send it. Try again."));
    expect(box().value).toBe("Hi all\n\nWhat do my emails say?");
    expect(named("button", "To: Your agent")).toBeDefined();
  });

  it("is for one's own again when it could not go there, whomever they picked meanwhile", async () => {
    works = {};
    await open();
    let fail = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method !== "PUT") return hub(url, init);
      await new Promise<void>((resolve) => (fail = resolve));
      return refuse(503, "unavailable");
    });
    await pick("Everyone", "Your agent, in private");
    await type(box(), "What do my emails say?");
    await press("button", "Send");
    await pick("Your agent", "Everyone");
    await act(async () => fail());
    await vi.waitFor(() => expect(alert()).toBe("Could not reach your agent. Try again."));
    expect(box().value).toBe("What do my emails say?");
    expect(named("button", "To: Your agent")).toBeDefined();
  });

  it("is still for one's own on the page they came back to while it was on its way", async () => {
    works = {};
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await open();
    let fail = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method !== "PUT") return hub(url, init);
      await new Promise<void>((resolve) => (fail = resolve));
      return refuse(503, "unavailable");
    });
    await pick("Everyone", "Your agent, in private");
    await type(box(), "What do my emails say?");
    await press("button", "Send");
    await go("Hiring");
    await go("The launch");
    await pick("Your agent", "Everyone");
    await act(async () => fail());
    await vi.waitFor(() => expect(box().value).toBe("What do my emails say?"));
    expect(named("button", "To: Your agent")).toBeDefined();
  });

  it("asks anew when the same words now ask another", async () => {
    await open();
    const keys: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") keys.push(JSON.parse(String(init.body)).key);
      if (init?.method === "POST" && keys.length === 1) throw new TypeError("Failed to fetch");
      return hub(url, init);
    });
    await type(box(), "When?");
    await press("button", "Send");
    await vi.waitFor(() => expect(alert()).toBeDefined());
    await pick("Everyone", "Ben’s agent");
    await press("button", "Send");
    expect(body).toMatchObject({ text: "When?", asks: "ben" });
    expect(new Set(keys).size).toBe(2);
  });

  it("begins one private chat however often it is tried", async () => {
    works = {};
    await open();
    const begun = new Set<string>();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("conversations/")) begun.add(url);
      return init?.method === "PUT" && url.endsWith("/agent")
        ? refuse(503, "unavailable")
        : hub(url, init);
    });
    await pick("Everyone", "Your agent, in private");
    await type(box(), "Read along");
    for (let times = 0; times < 2; times++) {
      await press("button", "Send");
      await vi.waitFor(() => expect(alert()).toBe("Could not reach your agent. Try again."));
    }
    expect(begun.size).toBe(1);
  });

  it("loses no words where this tab has no room to keep them, nor what waits there", async () => {
    const waits = { id: "h0", at: "2026-12-30T10:00:00Z", text: "Look at my calendar", files: [] };
    keepHeld("ada", "c1", [waits]);
    await open();
    await pick("Everyone", "Your agent, in private");
    await type(box(), "Read along");
    const tab = sessionStorage;
    const setItem = (key: string, value: string) => {
      if (value.includes("Read along")) throw new DOMException("full", "QuotaExceededError");
      tab.setItem(key, value);
    };
    const same = { length: 0, removeItem: (key: string) => tab.removeItem(key) };
    vi.stubGlobal("sessionStorage", {
      ...{ ...same, setItem, getItem: (key: string) => tab.getItem(key), clear: () => tab.clear() },
    });
    await press("button", "Send");
    expect([alert(), box().value, where]).toEqual([
      "Could not reach your agent. Try again.",
      "Read along",
      "/shared/s1",
    ]);
    expect(heldIn("ada", "c1")).toEqual([waits]);
  });

  it("goes to one's own as often as they write it, the same words too", async () => {
    await open();
    for (const waits of [1, 2]) {
      await pick("Everyone", "Your agent, in private");
      await type(box(), "Shorter, please");
      await press("button", "Send");
      await vi.waitFor(() => expect(where).toBe("/chat/c1"));
      expect(heldIn("ada", "c1")).toHaveLength(waits);
      await go("The launch");
    }
  });

  it("gives their agent a private chat for it first, where it has none", async () => {
    works = {};
    await open();
    expect(looks).toBe(0);
    await pick("Everyone", "Your agent, in private");
    await type(box(), "Read along");
    await press("button", "Send");
    await vi.waitFor(() => expect(where).toMatch(/^\/chat\/./));
    const id = where.replace("/chat/", "");
    expect(works.s1).toBe(id);
    expect(sent.map((one) => one.replace(id, "it"))).toEqual([
      expect.stringMatching(/^PUT .*conversations\/it$/),
      "PUT s1/agent",
    ]);
    expect(heldIn("ada", id)).toHaveLength(1);
  });

  it("goes to the one that another window of theirs has begun meanwhile", async () => {
    works = {};
    await open();
    works.s1 = "c7";
    await pick("Everyone", "Your agent, in private");
    await type(box(), "Read along");
    await press("button", "Send");
    await vi.waitFor(() => expect(where).toBe("/chat/c7"));
    expect(heldIn("ada", "c7")).toHaveLength(1);
  });

  it("keeps the words when that did not go", async () => {
    works = {};
    refuses = { status: 503, code: "unavailable" };
    await open();
    await pick("Everyone", "Your agent, in private");
    await type(box(), "Read along");
    await press("button", "Send");
    expect([alert(), box().value, where]).toEqual([
      "Could not reach your agent. Try again.",
      "Read along",
      "/shared/s1",
    ]);
  });
});

describe("a teammate who asked one's own agent", () => {
  beforeEach(() => {
    chats[0].said.push({ person: "ben", text: "What is still open?", asks: "ada" });
  });
  const card = () => document.querySelector(".asking")?.textContent;

  it("starts nothing: it waits for the person's press", async () => {
    await open();
    expect(card()).toContain("Ben asked your agent");
    expect([sent, where]).toEqual([[], "/shared/s1"]);
    await press("button", "Let it answer");
    await vi.waitFor(() => expect(where).toBe("/chat/c1"));
    // Nothing of the teammate's, whose name may say anything, goes in as the person's own words.
    expect(heldIn("ada", "c1").map(({ text }) => text)).toEqual([
      "Answer what a teammate asked you in the chat.",
    ]);
  });

  it("names everyone who did, and is over once the person has said something", async () => {
    chats[0].in.push("cy");
    chats[0].said.push({ person: "cy", text: "And who does it?", asks: "ada" });
    await open();
    expect(card()).toContain("Ben and Cy asked your agent");
    await type(box(), "Only the pricing page. Me.");
    await press("button", "Send");
    await vi.waitFor(() => expect(card()).toBeUndefined());
  });

  it("is not asked for again once their agent is on it, but is when that came to nothing", async () => {
    stands.s1 = { state: "working", heard: 4 };
    await open();
    expect(card()).toBeUndefined();
    // Asked again, after what it was told.
    chats[0].said.push({ person: "ben", text: "And the video?", asks: "ada" });
    await Line.last.says("s1");
    expect(card()).toContain("Ben asked your agent");
    stands.s1 = { state: "stopped", heard: 5 };
    await Line.last.says("s1");
    expect(card()).toContain("Ben asked your agent");
  });

  it("waits while their agent does: what they press would be its answer", async () => {
    stands.s1 = { state: "asks", heard: 3 };
    await open();
    expect(card()).toBeUndefined();
    stands.s1 = { state: "working", heard: 3 };
    await Line.last.says("s1");
    expect(card()).toContain("Ben asked your agent");
  });

  it("is not offered before it is known how their agent stands", async () => {
    let tell = () => {};
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/agent")) await new Promise<void>((resolve) => (tell = resolve));
      return hub(url, init);
    });
    await open();
    expect(said()).toHaveLength(4);
    expect(card()).toBeUndefined();
    await act(async () => tell());
    await vi.waitFor(() => expect(card()).toContain("Ben asked your agent"));
  });

  const LET_IT = "Answer what a teammate asked you in the chat.";
  const line = { id: "h1", at: "2026-12-30T10:00:00Z", text: LET_IT, files: [] };
  const waiting = () => heldIn("ada", "c1").map(({ text }) => text);

  it("goes once, however often it is pressed before it went", async () => {
    await open();
    for (let times = 0; times < 2; times++) {
      await press("button", "Let it answer");
      await vi.waitFor(() => expect(where).toBe("/chat/c1"));
      await go("The launch");
    }
    expect(waiting()).toEqual([LET_IT]);
  });

  /** Presses it, which leads to the private chat. That one sends what waits, and is left before it hears more. */
  const letAndLeave = async () => {
    await press("button", "Let it answer");
    await vi.waitFor(() => expect(where).toBe("/chat/c1"));
    const to = { seat: "cloud", work: "cloud" } as never;
    const sent = heldIn("ada", "c1").map((message) => ({
      key: message.id,
      message,
      to,
      seen: 0,
      by: {},
    }));
    boxOf("ada", "c1", false).put(({ out }) => ({ out: [...out, ...sent] }));
    keepHeld("ada", "c1", []);
    await go("The launch");
    return sent.length;
  };

  it("goes once where it is on its way, too", async () => {
    await open();
    expect([await letAndLeave(), await letAndLeave()]).toEqual([1, 0]);
  });

  it("goes on the next press where this tab had no room for it at first", async () => {
    await open();
    expect(await letAndLeave()).toBe(1);
    chats[0].said.push({ person: "ben", text: "And the video?", asks: "ada" });
    stands.s1 = { state: "idle", heard: 4 };
    await Line.last.says("s1");
    const tab = sessionStorage;
    const setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    vi.stubGlobal("sessionStorage", { length: 0, getItem: () => null, removeItem() {}, setItem });
    await press("button", "Let it answer");
    expect(alert()).toBe("Could not reach your agent. Try again.");
    vi.stubGlobal("sessionStorage", tab);
    expect(await letAndLeave()).toBe(1);
  });

  it.each([
    ["that came to nothing", { state: "stopped", heard: 4 }, []],
    ["that failed, which the hub takes for not heard", { state: "stopped", heard: 3 }, []],
    [
      "they ask again",
      { state: "idle", heard: 4 },
      [{ person: "ben", text: "And the video?", asks: "ada" }],
    ],
  ])("goes anew once %s, whatever is left of the first", async (_, stand, more) => {
    await open();
    expect(await letAndLeave()).toBe(1);
    stands.s1 = stand as Partial<Standing>;
    chats[0].said.push(...more);
    await Line.last.says("s1");
    expect(await letAndLeave()).toBe(1);
    // That one is on its way as well.
    if (more.length) expect(await letAndLeave()).toBe(0);
  });

  it.each([
    ["", true],
    [", and the app was loaded again", false],
  ])("goes anew after it failed%s, and keeps nothing else from its way", async (_, inBox) => {
    // As its private chat leaves them: marked, still kept, and in the box again.
    const other = { ...line, id: "h0", text: "Look at my calendar" };
    keepHeld("ada", "c1", [other, line]);
    for (const one of [other, line]) markGone(one);
    const there = boxOf("ada", "c1", false);
    if (inBox) putBack(there, [line]);
    await open();
    await press("button", "Let it answer");
    await vi.waitFor(() => expect(where).toBe("/chat/c1"));
    expect(waiting()).toEqual([LET_IT]);
    expect(heldIn("ada", "c1")[0].id).not.toBe("h1");
    // What was the person's own is theirs to send, and the line is not in their box twice.
    expect(there.now().draft).toBe("Look at my calendar");
  });

  it("does not go later, once nobody waits for it any more", async () => {
    keepHeld("ada", "c1", [{ ...line, id: "h0", text: "Look at my calendar" }, line]);
    await open();
    expect(waiting()).toHaveLength(2);
    await type(box(), "Only the pricing page. Me.");
    await press("button", "Send");
    await vi.waitFor(() => expect(waiting()).toEqual(["Look at my calendar"]));
  });

  it("can wait: the card goes, until somebody asks again", async () => {
    await open();
    await vi.waitFor(() =>
      expect(document.querySelector(".asking")?.hasAttribute("inert")).toBe(false),
    );
    await act(async () => named("button", "Not now")?.focus());
    await press("button", "Not now");
    expect([card(), sent, where]).toEqual([undefined, [], "/shared/s1"]);
    expect(document.activeElement).toBe(box());
    // Nobody is told, and it stays marked.
    expect(listed()).toEqual(["The launch Asks you"]);
    chats[0].said.push({ person: "ben", text: "Thanks!" });
    await Line.last.says("s1");
    expect(card()).toBeUndefined();
    chats[0].said.push({ person: "ben", text: "And the video?", asks: "ada" });
    await Line.last.says("s1");
    expect(card()).toContain("Ben asked your agent");
  });

  it("is marked in the list, too", async () => {
    await open("/");
    expect(listed()).toEqual(["The launch Asks you"]);
  });
});

describe("how one's own agent stands", () => {
  const line = () => document.querySelector(".shared-side .notice-line")?.textContent;
  /** What a screen reader says as it comes. */
  const spoken = () => document.querySelector(".sr-only[role=status]")?.textContent;
  const draft = { state: "draft", turn: "turn_3", text: "Only the **pricing page**.", heard: 3 };
  const card = () => document.querySelector("section.shared-draft");
  const words = () =>
    document.querySelector("section.shared-draft textarea") as HTMLTextAreaElement;
  const EVERYONE = "Send to everyone";

  it.each([
    ["working", "Your agent is working, where only you see it.", "See it work"],
    ["asks", "Your agent waits for your answer.", "Answer it"],
    [
      "stopped",
      "Your agent stopped before it had an answer, so there is nothing to send.",
      "Open its chat",
    ],
  ] as const)("is said, with the way there: %s", async (state, says, to) => {
    stands.s1 = { state };
    await open();
    expect(line()).toContain(says);
    await press("button", to);
    expect(where).toBe("/chat/c1");
  });

  it("is heard as it changes, and nothing is said while there is nothing", async () => {
    await open();
    expect([line(), card(), spoken()]).toEqual([undefined, null, ""]);
    stands.s1 = { state: "working" };
    await Line.last.says("s1");
    expect(line()).toContain("Your agent is working");
    stands.s1 = draft as Standing;
    await Line.last.says("s1");
    expect(card()?.textContent).toContain("Only you see it.");
    expect(spoken()).toBe("Your agent's answer is here. Only you see it until you send it.");
  });

  it("does not keep the chat from the person when the hub can't say", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      url.endsWith("/agent") ? new Response("", { status: 500 }) : hub(url, init),
    );
    await open();
    expect(said()).toHaveLength(3);
    expect(alert()).toBeUndefined();
  });

  it("sends its answer to everyone on the person's press alone, as it is", async () => {
    stands.s1 = draft as Standing;
    await open();
    expect(card()?.querySelector("strong")?.textContent).toBe("pricing page");
    expect([sent, said().length]).toEqual([[], 3]);
    await vi.waitFor(() => expect(card()?.closest("[inert]")).toBeNull());
    await act(async () => named("button", EVERYONE)?.focus());
    await press("button", EVERYONE);
    expect(sent).toEqual(["POST s1/answers"]);
    expect(body).toEqual({ conversation: "c1", turn: "turn_3", words: draft.text });
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(said().at(-1)).toContain("Your agent");
    // The keyboard goes on from where the card was.
    expect(document.activeElement).toBe(box());
  });

  it("goes out as the person's own words once they changed it", async () => {
    stands.s1 = draft as Standing;
    await open();
    // One that just came takes no press that was meant for what was there.
    expect(card()?.closest("[inert]")).not.toBeNull();
    await vi.waitFor(() => expect(card()?.closest("[inert]")).toBeNull());
    await press("button", "Change it");
    expect([words().value, document.activeElement]).toEqual([draft.text, words()]);
    expect(card()?.textContent).toContain("under your name");
    await type(words(), "Only the pricing page. It's mine.");
    // The card goes with the press, however long the hub takes to say how their agent stands now.
    let take = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "GET" && url.endsWith("/agent")) await new Promise(() => {});
      if (init?.method === "POST") await new Promise<void>((resolve) => (take = resolve));
      return hub(url, init);
    });
    await press("button", EVERYONE);
    // What they would write now would be lost.
    expect(words().readOnly).toBe(true);
    await act(async () => take());
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(body).toEqual({
      ...{ conversation: "c1", turn: "turn_3", words: draft.text },
      text: "Only the pricing page. It's mine.",
    });
    await vi.waitFor(() => expect(said().at(-1)).toBe("You Only the pricing page. It's mine."));
  });

  it("is still the agent's own when nothing was changed after all", async () => {
    stands.s1 = draft as Standing;
    await open();
    await press("button", "Change it");
    await type(words(), "Something else");
    await type(words(), `${draft.text} `);
    await press("button", EVERYONE);
    expect(body).toEqual({ conversation: "c1", turn: "turn_3", words: draft.text });
  });

  it("goes without what was on the screen to a hub that is older, and takes no such word", async () => {
    stands.s1 = draft as Standing;
    await open();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!String(init?.body ?? "").includes('"words"')) return hub(url, init);
      return refuse(400, "invalid_answer");
    });
    await vi.waitFor(() => expect(card()?.closest("[inert]")).toBeNull());
    await press("button", EVERYONE);
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(sent).toEqual(["POST s1/answers"]);
    expect(body).toEqual({ conversation: "c1", turn: "turn_3" });
  });

  it("can have its own words back, and none at all can't be sent", async () => {
    stands.s1 = draft as Standing;
    await open();
    await press("button", "Change it");
    await type(words(), "  ");
    await press("button", EVERYONE);
    expect(sent).toEqual([]);
    await press("button", "Undo changes");
    expect(card()?.textContent).toContain("Only the pricing page.");
  });

  it.each([
    [409, "no_whole_answer", "This answer can't be sent any more."],
    [400, "invalid_message", NOT_TAKEN],
    [409, "already_said", ALREADY],
    [409, "other_answer", "Your agent has another answer there now. Reload this page to read it."],
    [503, "unavailable", "Could not send it. Try again."],
  ])("says why it did not go, and keeps what was changed: %s %s", async (status, code, says) => {
    stands.s1 = draft as Standing;
    await open();
    await press("button", "Change it");
    await type(words(), "Mine");
    refuses = { status, code };
    await press("button", EVERYONE);
    expect([alert(), words().value]).toEqual([says, "Mine"]);
  });

  it("stays with what was changed in it, whatever their agent does since", async () => {
    stands.s1 = draft as Standing;
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await open();
    await press("button", "Change it");
    await type(words(), "Mine");
    stands.s1 = { state: "working", heard: 4 };
    await Line.last.says("s1");
    expect([words()?.value, line()]).toEqual(["Mine", expect.stringContaining("is working")]);
    stands.s1 = { ...draft, turn: "turn_4", text: "Another." } as Standing;
    await go("Hiring");
    await go("The launch");
    await vi.waitFor(() => expect(words()?.value).toBe("Mine"));
    await press("button", EVERYONE);
    // With what it was made of, though their agent has another one by now.
    const shown = { conversation: "c1", turn: "turn_3", words: draft.text };
    expect(body).toEqual({ ...shown, text: "Mine" });
    await vi.waitFor(() => expect(said().at(-1)).toBe("You Mine"));
    // Then comes the other one, which the hub has still.
    stands.s1 = { ...draft, turn: "turn_4", text: "Another." } as Standing;
    await Line.last.says("s1");
    expect(card()?.textContent).toContain("Another.");
  });

  it("gives way to a newer one as the person undoes what they changed", async () => {
    stands.s1 = draft as Standing;
    await open();
    await press("button", "Change it");
    await type(words(), "Mine");
    stands.s1 = { ...draft, turn: "turn_4", text: "Another." } as Standing;
    await Line.last.says("s1");
    expect(words().value).toBe("Mine");
    expect(card()?.textContent).toContain("Your agent has a newer answer.");
    expect(spoken()).toContain("Your agent has a newer answer.");
    await act(async () => named("button", "Undo changes")?.focus());
    await press("button", "Undo changes");
    expect(card()?.textContent).toContain("Another.");
    expect(card()?.textContent).not.toContain("newer");
    expect(document.activeElement).toBe(box());
  });

  it("gives way to a newer one by itself where nothing was changed yet", async () => {
    stands.s1 = draft as Standing;
    await open();
    await vi.waitFor(() => expect(card()?.closest("[inert]")).toBeNull());
    await press("button", "Change it");
    stands.s1 = { ...draft, turn: "turn_4", text: "Another." } as Standing;
    await Line.last.says("s1");
    expect([words(), card()?.textContent]).toEqual([null, expect.stringContaining("Another.")]);
    // What they were in is gone.
    expect(document.activeElement).toBe(box());
    await press("button", EVERYONE);
    expect(body).toEqual({ conversation: "c1", turn: "turn_4", words: "Another." });
  });

  it.each([
    ["at work again", { state: "working", heard: 4 }],
    ["done with another", { ...draft, turn: "turn_4", text: "Another." }],
  ])("stays under what they type, also through the words that it had: %s", async (_, stand) => {
    stands.s1 = draft as Standing;
    await open();
    await vi.waitFor(() => expect(card()?.closest("[inert]")).toBeNull());
    await press("button", "Change it");
    await type(words(), `${draft.text} Mine`);
    stands.s1 = stand as Partial<Standing>;
    await Line.last.says("s1");
    const field = words();
    await type(field, `${draft.text} `);
    expect([words(), document.activeElement]).toEqual([field, field]);
    await type(field, `${draft.text} Yours`);
    await press("button", EVERYONE);
    expect(body).toMatchObject({ turn: "turn_3", text: `${draft.text} Yours` });
  });

  it("keeps what they wrote in it since, where they left while it was on its way", async () => {
    stands.s1 = draft as Standing;
    chats.push({ id: "s2", title: "Hiring", startedBy: "ben", in: ["ada", "ben"], said: [] });
    await open();
    await press("button", "Change it");
    await type(words(), "Mine");
    let take = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init?.method === "POST") await new Promise<void>((resolve) => (take = resolve));
      return hub(url, init);
    });
    await press("button", EVERYONE);
    await go("Hiring");
    await go("The launch");
    await vi.waitFor(() => expect(words()?.value).toBe("Mine"));
    await type(words(), "Mine, and more");
    await act(async () => take());
    await vi.waitFor(() => expect(chats[0].said.at(-1)?.text).toBe("Mine"));
    expect(words()?.value).toBe("Mine, and more");
  });

  it("comes back with what they changed, put off, once there is a newer one", async () => {
    stands.s1 = draft as Standing;
    await open();
    await press("button", "Change it");
    await type(words(), "Mine");
    stands.s1 = { state: "working", heard: 4 };
    await Line.last.says("s1");
    await press("button", "Not now");
    expect(card()).toBeNull();
    stands.s1 = { ...draft, turn: "turn_4", text: "Another." } as Standing;
    await Line.last.says("s1");
    expect(words()?.value).toBe("Mine");
    // And that one put off as well, neither comes back as their agent goes on.
    await press("button", "Not now");
    expect(card()).toBeNull();
    stands.s1 = { state: "working", heard: 5 };
    await Line.last.says("s1");
    expect(card()).toBeNull();
  });

  it("put off, it is out of the way until there is another", async () => {
    stands.s1 = draft as Standing;
    await open();
    await press("button", "Not now");
    expect(card()).toBeNull();
    await Line.last.says("s1");
    expect(card()).toBeNull();
    stands.s1 = { ...draft, turn: "turn_4", text: "Nothing." } as Standing;
    await Line.last.says("s1");
    expect(card()?.textContent).toContain("Nothing.");
  });

  it("is told in its private chat as well, with the way to send it", async () => {
    stands.s1 = draft as Standing;
    const page = await open("/chat/c1");
    expect(page.textContent).toContain("Your agent's answer is not in “The launch” yet.");
    const to = [...page.querySelectorAll("a")].find((a) => a.textContent === "Read it and send");
    expect(to?.getAttribute("href")).toBe("/shared/s1");
  });

  it("draws shared-chat agents by their picked look, falling back to 0 for own and agentOf(tone) for teammates", () => {
    const faces = new Map([
      ["p1", { name: "Riya", tone: 0, look: null }],
      ["p2", { name: "Asha", tone: 1, look: 4 }],
      ["p3", { name: "Dev", tone: 2, look: null }],
      ["p4", { name: "Noor", tone: 4, look: null }],
      ["p5", { name: "Me", tone: 0, look: 3 }],
    ]);
    // Own main agent defaults to 0 when unpicked, or uses their picked look.
    expect(agentLook(faces, "p1", "p1")).toBe(0);
    expect(agentLook(faces, "p5", "p5")).toBe(3);
    // Teammates use picked look when set, else agentOf(tone) (never 0).
    expect(agentLook(faces, "p2", "p1")).toBe(4);
    expect(agentLook(faces, "p3", "p1")).toBe(4); // agentOf(2) -> 4
    expect(agentLook(faces, "p4", "p1")).toBe(1); // agentOf(4) -> 1
  });
});
