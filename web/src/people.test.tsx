// @vitest-environment happy-dom
// Agents and Teammates, in the whole app and against the stand-in hub of web/visual: what each page says of
// somebody, what can be set and done there, and what is written to them.
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASHA,
  ATLAS,
  answer,
  DEV,
  JUNO,
  MILA,
  NILO,
  RIYA,
  type World,
  world,
} from "../visual/world.ts";
import type { AgentView } from "./agents.tsx";
import type { OpenShared } from "./data/shared.ts";
import type { TeamAgentState, TeamMember } from "./data/team.ts";
import { type AgentFacts, aboutAgent, jobIn } from "./pages/agents.tsx";
import {
  aboutMate,
  agentPose,
  agentStateWords,
  nameIn,
  namesOf,
  worksFor,
} from "./pages/teammates.tsx";
import { Toasts } from "./parts/toast.tsx";
import { forStand, open as openAt, settled } from "./stand-kit.tsx";
import { key, named, place, press, type } from "./test-kit.tsx";
import { quoted } from "./words.ts";

// It would open a line to the computer.
vi.mock("./live-view.tsx", () => ({ default: () => null }));

type Call = { method: string; path: string; body: Record<string, unknown> };
/** The hub's own answer in the place of the stand's, for what a test has otherwise. */
type Instead = (call: Call) => { status: number; body: unknown } | undefined;

const stand = forStand();
let hub: World;
let instead: Instead;
beforeEach(() => {
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 820);
  hub = world();
  stand.hub = hub;
  instead = () => undefined;
  stand.says = (route, body) => {
    const [method, path] = route.split(" ");
    const said = instead({ method, path, body: (body ?? {}) as Call["body"] });
    return said && Response.json(said.body, { status: said.status });
  };
});
const refuses = (code: string, status = 409) => ({ status, body: { ok: false, code } });
/** Every write to the hub, with what it brought. */
const calls = () =>
  stand.sent.map(([route, body]) => (body ? `${route} ${JSON.stringify(body)}` : route));

async function open(path: string, role: "owner" | "admin" | "member" = "owner") {
  const { where } = await openAt(path, { role });
  // What is said at the foot of the window is drawn beside the app (main.tsx).
  await act(async () => place().root.render(<Toasts />));
  return () => where().split("?")[0];
}
const main = () => document.querySelector("main") as HTMLElement;
const says = () => main().querySelector("h1")?.textContent;
/** The page and not the sidebar, which has buttons of the same names. */
const pick = (name: string) => press("button", name, main());
const row = () =>
  [...main().querySelectorAll('[aria-label="Who it is about"] button')].map((one) =>
    one.getAttribute("aria-label"),
  );
/** The cards that are out: each one's title, and the open one's with a star. */
const cards = () =>
  [...document.querySelectorAll('.pile[data-out="true"] .pile-press')].map(
    (one) =>
      `${one.getAttribute("aria-expanded") === "true" ? "*" : ""}${one.getAttribute("aria-label")}`,
  );
const field = (name: string) =>
  document.querySelector(`:is(input, textarea)[aria-label="${name}"]`) as HTMLInputElement;
const send = (name: string) => act(async () => field(name).form?.requestSubmit());
const page = () => document.body.textContent ?? "";
/** What was just said at the foot of the window comes a moment later. */
const told = (words: string) => act(async () => vi.waitFor(() => expect(page()).toContain(words)));

describe("the words", () => {
  it("of a job stand in a sentence, small where they are no name", () => {
    expect(
      ["Invoices", " Hiring. ", "SEO", "LinkedIn posts", "Mail and plans", "R&D"].map(jobIn),
    ).toEqual(["invoices", "hiring", "SEO", "LinkedIn posts", "mail and plans", "R&D"]);
    // A sentence of its own, or nothing.
    expect(["", "Reads every contract I get", "Finds trains; books them", "x".repeat(40)].map(jobIn))
      // biome-ignore format: one for each
      .toEqual([undefined, undefined, undefined, undefined]);
  });

  it("of others are on one line, not too long, and in quotes", () => {
    expect(quoted(" Launch\nplan. ")).toBe("“Launch plan”");
    expect(quoted("Three hotels in Lisbon for the trip in March")).toBe(
      "“Three hotels in Lisbon for the trip…”",
    );
    expect(quoted("x".repeat(50), 10)).toBe(`“${"x".repeat(10)}…”`);
  });

  const agent = (more: Partial<AgentView> = {}) =>
    ({ name: "Juno", main: false, off: false, job: "Receipts", ...more }) as AgentView;
  const about = (one: AgentView, facts: Partial<AgentFacts> = {}) =>
    aboutAgent(one, {
      ...{ main: "Atlas", isAlone: false, isNew: false, asks: [] },
      ...{ onCards: () => {}, onAsks: () => {}, onChange: () => {} },
      ...facts,
    })
      .map(({ says }) => says)
      .join("");
  const works = { agent: JUNO, conversationId: "c" };
  it.each<[string, AgentView, Partial<AgentFacts>]>([
    ["Juno looks after your receipts. It is ready.", agent(), {}],
    [
      "Juno looks after your receipts. “October” is at 31 of 37.",
      agent(),
      { works: { ...works, title: "October", progress: { done: 31, of: 37 } } },
    ],
    [
      "Juno looks after your receipts. “October” is under way.",
      agent(),
      { works: { ...works, title: "October" } },
    ],
    ["Juno looks after your receipts. It is at work now.", agent(), { works }],
    [
      "Juno looks after your receipts. One thing waits for your yes.",
      agent(),
      { asks: ["approval"] },
    ],
    [
      "Juno looks after your receipts. Two things wait for you.",
      agent(),
      { asks: ["approval", "question"] },
    ],
    ["Juno is ready. Atlas hands it the receipts work from now on.", agent(), { isNew: true }],
    ["Juno is ready. It has no job yet.", agent({ job: "" }), { isNew: true }],
    [
      "Juno does one job: “Reads every contract I get”. It is ready.",
      agent({ job: "Reads every contract I get." }),
      {},
    ],
    ["Juno has no job yet. It is ready.", agent({ job: " " }), {}],
    ["Juno is off. Atlas does its work for now.", agent({ off: true }), { works }],
    [
      "Atlas is off. Nobody answers you until you turn it on.",
      agent({ name: "Atlas", main: true, off: true }),
      {},
    ],
    [
      "Atlas does all of it for now. When one job grows, give it an agent of its own.",
      agent({ name: "Atlas", main: true }),
      { isAlone: true },
    ],
  ])("%s", (sentence, one, facts) => expect(about(one, facts)).toBe(sentence));

  it("name a guest by their address, and people by their first name where that is one person", () => {
    expect(["maya@example.com", "sam.lee@x.io", "@x"].map(nameIn)).toEqual(["Maya", "Sam", "@x"]);
    const mate = (id: string, displayName: string, email: string | null = null) =>
      ({ id, displayName, email }) as TeamMember;
    const team = [
      mate("1", "Asha Rao"),
      mate("2", "Asha Iyer"),
      mate("3", "Dev Shah"),
      mate("4", " ", "noor@example.com"),
      mate("5", ""),
    ];
    expect([...namesOf(team).values()]).toEqual([
      ...["Asha Rao", "Asha Iyer", "Dev", "Noor", "Unnamed"],
    ]);
  });

  it("of an invitation say how long it works", () => {
    const now = Date.parse("2026-12-31T05:20:00Z");
    const left = (hours: number) =>
      worksFor({ expiresAt: new Date(now + hours * 3_600_000).toISOString() }, now);
    expect([left(168), left(121), left(24), left(5), left(-1)]).toEqual([
      "The invitation works for seven more days.",
      "The invitation works for five more days.",
      "The invitation works for one more day.",
      "The invitation works for less than a day.",
      "The invitation has run out.",
    ]);
  });

  const dev = { id: DEV, timeZone: "", joinedAt: "2026-10-05T05:00:00.000Z" } as TeamMember;
  const shared = (title: string, here: boolean) =>
    ({ chat: { title }, people: [{ id: DEV, here }] }) as unknown as OpenShared;
  it.each<[string, Partial<Parameters<typeof aboutMate>[0]>]>([
    ["Dev is on your team. They joined on 5 October.", {}],
    [
      "Dev is on your team. It is 05:20 there now.",
      { mate: { ...dev, timeZone: "Europe/London" } },
    ],
    [
      "Dev is away until Monday. Their agent can answer for them, once they let it.",
      { on: true, chats: [shared("Launch", true)], mate: { ...dev, awayUntil: "2027-01-04" } },
    ],
    [
      "Dev is away until Monday. They joined on 5 October.",
      { mate: { ...dev, awayUntil: "2027-01-04" } },
    ],
    [
      "Dev is on your team. They joined on 5 October.",
      { mate: { ...dev, awayUntil: "2026-12-31" } },
    ],
    ["Dev is on your team. What you write to them begins a chat that you share.", { on: true }],
    ["Dev is here. You share “Launch”.", { on: true, chats: [shared("Launch", true)] }],
    [
      "Dev is away. You share two chats.",
      { on: true, chats: [shared("Launch", false), shared("Hall", false)] },
    ],
  ])("%s", (sentence, facts) =>
    expect(
      aboutMate({
        ...{ name: "Dev", mate: dev, main: "Atlas", chats: [], on: false },
        ...{ zone: "Asia/Kolkata", now: Date.parse("2026-12-31T05:20:00Z"), onCards: () => {} },
        ...facts,
      })
        .map(({ says }) => says)
        .join(""),
    ).toBe(sentence),
  );
});

describe("Agents", () => {
  it("begins with the main one, and shows the cards of whoever is picked", async () => {
    const where = await open("/agents");
    expect(row()).toEqual(["Atlas", "Mila", "Juno", "Nilo"]);
    expect(says()).toMatch(/^Atlas is your chief of staff\. It answers at once/);
    expect(cards()).toEqual([]);
    await pick("Juno");
    expect(where()).toBe(`/agents/${JUNO}`);
    expect(says()).toBe("Juno looks after your receipts. “Packing October” is at 31 of 37.");
    const all = ["Packing October", "It asks you first", "Sort by client, then by month."];
    expect(cards()).toEqual([`*${all[0]}`, all[1], all[2], "Juno is on"]);
    // One of them is open at a time.
    await press("button", all[1]);
    expect(cards()).toEqual([all[0], `*${all[1]}`, all[2], "Juno is on"]);
    // The same one again puts them away, as Hide does, and the name brings them back.
    await pick("Juno");
    expect(cards()).toEqual([]);
    await press("button", "Juno", main().querySelector("h1") as HTMLElement);
    expect(cards()[0]).toBe(`*${all[0]}`);
    await press("button", "Hide the cards");
    expect(cards()).toEqual([]);
  });

  it("goes to where it works, and stops it: a chat by eve, a job by the hub", async () => {
    const where = await open(`/agents/${JUNO}`);
    await press("button", "Stop");
    expect(calls()).toEqual(["POST session/s-receipts/cancel {}"]);
    expect(cards()[0]).toBe("*It asks you first");
    await pick("Atlas");
    await press("button", "Stop");
    expect(calls().at(-1)).toBe('POST hub/jobs/stop {"id":"hotels"}');
    hub.working = [{ agent: ATLAS, conversationId: "hotels", askedIn: "main", title: "Prices" }];
    await act(async () => void dispatchEvent(new Event("focus")));
    await press("button", "Open");
    expect(where()).toBe("/chat/hotels");
  });

  it("Watch shows its computer over the chat too, where there is no room beside that", async () => {
    vi.stubGlobal("innerWidth", 940);
    const where = await open(`/agents/${JUNO}`);
    await press("button", "Watch");
    await settled();
    expect(where()).toBe("/chat/receipts");
    expect(document.querySelector(".tool:not([hidden])")?.getAttribute("aria-label")).toBe(
      "Beside the chat: Cloud computer",
    );
  });

  it("says that it could not stop it, and lets it be tried again", async () => {
    await open(`/agents/${JUNO}`);
    instead = ({ path }) => (path.endsWith("/cancel") ? refuses("http_error", 503) : undefined);
    await press("button", "Stop");
    await told("Could not stop it. Try again.");
    expect(named("button", "Stop")?.getAttribute("aria-disabled")).toBeNull();
  });

  it("asks before it may act alone, and not before it asks again", async () => {
    await open(`/agents/${MILA}`);
    // What waits for the person comes first, in its own words.
    expect(cards()[0]).toBe("*Send the reminder to Kiran Stores?");
    await press("button", "It asks you first");
    await press("button", "Let it act alone");
    expect(page()).toContain("Let it do anything?");
    expect(calls()).toEqual([]);
    await press("button", "Allow");
    await settled();
    expect(calls()).toEqual([`PATCH hub/agents/${MILA} {"permission":"do_anything"}`]);
    expect(cards()).toContain("*It does anything");
    await press("button", "Make it ask");
    expect(calls().at(-1)).toBe(`PATCH hub/agents/${MILA} {"permission":"ask"}`);
  });

  it("changes how it works on the card that makes one, and comes back to that", async () => {
    await open(`/agents/${JUNO}`);
    await press("button", "Sort by client, then by month.");
    await press("button", "Change");
    expect(says()).toBe("Juno, your way. What you change here counts from the next job on.");
    expect(field("Its name").value).toBe("Juno");
    // Its face is picked as it is made.
    expect(document.querySelector('[aria-label="Its face"]')).toBeNull();
    await type(field("How it should work"), "By month only.");
    await send("Its name");
    expect(calls()).toEqual([
      `PATCH hub/agents/${JUNO} {"name":"Juno","job":"Receipts","instructions":"By month only.","permission":"ask"}`,
    ]);
    expect(cards()).toContain("*By month only.");
  });

  it("turns one off and on, and removes it only once that is said twice", async () => {
    const where = await open(`/agents/${NILO}`);
    expect(says()).toBe("Nilo is off. Atlas does its work for now.");
    expect(cards()[0]).toBe("*Nilo is off");
    await press("button", "Turn it on");
    expect(says()).toBe("Nilo is ready. Atlas hands it the travel work from now on.");
    await press("button", "Nilo is on");
    await press("button", "Remove…");
    expect(cards()).toContain("*Remove Nilo?");
    await press("button", "Keep it");
    expect(cards()).toContain("*Nilo is on");
    await press("button", "Remove…");
    instead = ({ method }) => (method === "DELETE" ? refuses("http_error", 503) : undefined);
    await press("button", "Remove");
    await told("Could not remove Nilo. Try again.");
    instead = () => undefined;
    await press("button", "Remove");
    expect([where(), row()]).toEqual(["/agents", ["Atlas", "Mila", "Juno"]]);
    // The chief of staff stays.
    await pick("Atlas");
    await press("button", "Atlas is on");
    expect(named("button", "Turn it off")).toBeDefined();
    expect(named("button", "Remove…")).toBeUndefined();
  });

  it("makes one by its name first, and introduces it", async () => {
    const where = await open("/agents");
    await pick("New agent");
    expect(says()).toBe("A new agent. Give it one steady job, and Atlas hands it that work.");
    const make = () => named("button", field("Its name").value ? "Make Lumi" : "Make it");
    expect(make()?.getAttribute("aria-disabled")).toBe("true");
    await type(field("Its name"), "Lumi");
    // Without a job nobody would know what to hand it.
    expect(make()?.getAttribute("aria-disabled")).toBe("true");
    await type(field("One or two words"), "Hiring");
    // The first face that nobody has.
    expect(named("button", "Yellow")?.getAttribute("aria-pressed")).toBe("true");
    await press("button", "Pink");
    await send("Its name");
    expect(calls()).toEqual([
      'POST hub/agents {"name":"Lumi"}',
      'PATCH hub/agents/a7 {"job":"Hiring","instructions":"","permission":"ask","look":4}',
    ]);
    expect(where()).toBe("/agents/a7");
    expect(says()).toBe("Lumi is ready. Atlas hands it the hiring work from now on.");
    expect(cards()).toEqual([]);
  });

  it("says why one was not made, and keeps what was written", async () => {
    const where = await open("/agents?new=true");
    await type(field("Its name"), "Mila");
    await type(field("One or two words"), "Mail");
    for (const [code, says] of [
      ["name_taken", "Another of your agents has that name."],
      ["too_many_agents", "That is as many agents as you can have."],
      ["http_error", "Could not make it. Try again."],
    ]) {
      instead = ({ method }) => (method === "POST" ? refuses(code) : undefined);
      await send("Its name");
      expect(page()).toContain(says);
    }
    expect(field("Its name").value).toBe("Mila");
    await key(field("Its name"), "Escape");
    expect([where(), field("Its name")]).toEqual(["/agents", null]);
  });

  it("what was written of a new one is there again after Escape, until it is cancelled", async () => {
    await open("/agents");
    await pick("New agent");
    await type(field("Its name"), "Lumi");
    await type(field("How it should work"), "In short words.");
    await key(field("Its name"), "Escape");
    expect(field("Its name")).toBeNull();
    await pick("Mila");
    await pick("New agent");
    expect([field("Its name").value, field("How it should work").value]).toEqual([
      ...["Lumi", "In short words."],
    ]);
    await press("button", "Cancel");
    await pick("New agent");
    expect(field("Its name").value).toBe("");
  });

  it("asks before one that is made or changed may act alone", async () => {
    const may = () => named("radio", "Does anything")?.getAttribute("aria-checked");
    await open("/agents?new=true");
    await type(field("Its name"), "Lumi");
    await type(field("One or two words"), "Hiring");
    await press("radio", "Does anything");
    await send("Its name");
    expect(page()).toContain("Let it do anything?");
    expect(calls()).toEqual([]);
    await press("button", "Keep asking");
    await settled();
    // It is not made yet, and the card says what it will be.
    expect([calls(), may(), field("Its name").value]).toEqual([[], "false", "Lumi"]);
    await press("radio", "Does anything");
    await send("Its name");
    await press("button", "Allow");
    await settled();
    expect(calls().at(-1)).toContain('"permission":"do_anything"');
    // What it may already is not asked about again.
    await press("button", "It does anything");
    await pick("Juno");
    await press("button", "Sort by client, then by month.");
    await press("button", "Change");
    await press("radio", "Does anything");
    await send("Its name");
    await press("button", "Allow");
    await settled();
    expect(calls().at(-1)).toContain(`PATCH hub/agents/${JUNO}`);
    const had = calls().length;
    await press("button", "Change");
    await send("Its name");
    expect(calls()).toHaveLength(had + 1);
  });

  it("where only the name was saved, says so", async () => {
    await open("/agents?new=true");
    await type(field("Its name"), "Lumi");
    await type(field("One or two words"), "Hiring");
    instead = ({ method }) => (method === "PATCH" ? refuses("http_error", 503) : undefined);
    await send("Its name");
    await told("Only its name was saved. Set the rest once more.");
    expect(says()).toBe("Lumi is ready. It has no job yet.");
  });

  it("an older hub keeps no face, so none is offered or sent", async () => {
    instead = ({ method, path }) =>
      method === "GET" && path === "hub/agents"
        ? { status: 200, body: { agents: hub.agents } }
        : undefined;
    await open("/agents?new=true");
    expect(document.querySelector('[aria-label="Its face"]')).toBeNull();
    await type(field("Its name"), "Lumi");
    await type(field("One or two words"), "Hiring");
    await send("Its name");
    expect(calls().at(-1)).toBe(
      'PATCH hub/agents/a7 {"job":"Hiring","instructions":"","permission":"ask"}',
    );
  });

  it("somebody with one agent is shown what another could do", async () => {
    hub.agents = hub.agents.filter(({ id }) => id === ATLAS);
    [hub.working, hub.open] = [[], []];
    await open("/agents");
    expect(row()).toEqual(["Atlas", "New"]);
    await press("button", "an agent of its own.");
    expect(cards()).toEqual(["*Invoices", "Receipts", "Travel", "Your own"]);
    await press("button", "Travel");
    await press("button", "Make it");
    expect([field("One or two words").value, field("How it should work").value]).toEqual([
      ...["Travel", "Finds trains and rooms."],
    ]);
  });

  it("shows those that the row has room for, the picked one always, and the rest behind More", async () => {
    const { agents } = hub;
    hub.agents = [
      agents[0],
      ...Array.from({ length: 19 }, (_, i) => ({ ...agents[2], id: `s${i}`, name: `Agent ${i}` })),
    ];
    const where = await open("/agents/s18");
    expect(row()).toHaveLength(8);
    expect(row().slice(-2)).toEqual(["Agent 18", "All 20"]);
    await pick("All 20");
    await press("option", "Agent 12");
    expect(where()).toBe("/agents/s12");
    expect(row().slice(-2)).toEqual(["Agent 12", "All 20"]);
  });

  it("without the hub it says so, and has them once that answers", async () => {
    instead = () => refuses("http_error", 503);
    await open("/agents");
    expect(says()).toMatch(/^Your agents are out of reach\./);
    instead = () => undefined;
    await act(async () => void dispatchEvent(new Event("focus")));
    await settled();
    expect(row()).toHaveLength(4);
  });

  it("where there is room for one column, the cards wait to be asked for, and take the words' place", async () => {
    vi.stubGlobal("innerWidth", 760);
    await open(`/agents/${JUNO}`);
    const words = () => document.querySelector<HTMLElement>(".desk-words")?.hidden;
    expect([cards(), words()]).toEqual([[], false]);
    await press("button", "Juno", main().querySelector("h1") as HTMLElement);
    expect([cards().length, words()]).toEqual([4, true]);
    await key(document.querySelector(".pile-press") as HTMLElement, "Escape");
    expect([cards(), words()]).toEqual([[], false]);
    await pick("New agent");
    expect(words()).toBe(true);
    await press("button", "Cancel");
    expect(words()).toBe(false);
  });
});

describe("Teammates", () => {
  /** An organization without chats that people share. */
  const withoutShared: Instead = ({ path }) => {
    if (path !== "hub/frame") return undefined;
    const { shared: _, ...frame } = answer(hub, "GET", path).body as { shared: true };
    return { status: 200, body: frame };
  };

  it("says what one asks, and has the person's agent answer on their own press alone", async () => {
    const where = await open("/teammates");
    expect(row()).toEqual(["Asha", "Dev", "Sam"]);
    expect(says()).toBe(
      "Asha asks: “Which steps are done so far?” Atlas can answer, and you see it first.",
    );
    expect(cards()).toEqual([]);
    await press("button", "Asha", main().querySelector("h1") as HTMLElement);
    expect(cards()).toEqual([
      "*Which steps are done so far?",
      "Launch plan",
      "The price page is on Asha’s list for Wednesday.",
      "Design",
    ]);
    expect(calls()).toEqual([]);
    await press("button", "Let it answer");
    expect(where()).toMatch(/^\/chat\/[0-9a-f-]{36}$/);
    expect(calls().some((call) => call.startsWith("PUT hub/shared/launch/agent"))).toBe(true);
  });

  it("puts off what one asks, and says how they stand", async () => {
    await open(`/teammates/${ASHA}`);
    await press("button", "Not now");
    expect(says()).toBe("Asha is here. You share “Launch plan”.");
    expect(cards()).toEqual(["*Which steps are done so far?", "Launch plan", "Design"]);
  });

  it.each([
    ["working", "Atlas works on it, and you see it first.", "See it work", "/chat/private"],
    ["asks", "Atlas needs you for that.", "Answer your agent", "/chat/private"],
    [
      "draft",
      "Atlas has an answer, which only you see until you send it.",
      "Read the answer",
      "/shared/launch",
    ],
  ] as const)("with their agent %s on it, leads there", async (state, sentence, button, to) => {
    hub.shared.open.launch.chat.agent = "private";
    hub.shared.standing = {
      conversation: "private",
      heard: 4,
      state,
      turn: "t",
      text: "Two.",
    } as never;
    const where = await open(`/teammates/${ASHA}`);
    expect(says()).toBe(`Asha asks: “Which steps are done so far?” ${sentence}`);
    await press("button", button);
    expect(where()).toBe(to);
  });

  it("what is written to one is in a chat of the two alone, begun with it, once", async () => {
    const where = await open(`/teammates/${DEV}`);
    expect(says()).toBe(
      "Dev is away until Monday. Their agent can answer for them, once they let it.",
    );
    await type(field("Message"), "Can you look at the prices?");
    let refused = 0;
    instead = ({ path }) =>
      path.endsWith("/messages") && !refused++ ? refuses("http_error", 503) : undefined;
    await send("Message");
    expect(page()).toContain("Could not send it to Dev. Try again.");
    expect(field("Message").value).toBe("Can you look at the prices?");
    const [, begun] = calls();
    stand.sent = [];
    await send("Message");
    const { id, conversation, title } = JSON.parse(begun.replace("POST hub/shared ", ""));
    expect(title).toBe("Can you look at the prices?");
    // Tried again, it is the same chat and the same words.
    const [touch, begin, letIn, say] = calls();
    expect(touch).toContain(`PUT hub/conversations/${conversation} `);
    expect(begin).toBe(begun);
    expect(letIn).toBe(`PUT hub/shared/${id}/people/${DEV}`);
    expect(say).toContain('"text":"Can you look at the prices?"');
    expect(where()).toBe(`/shared/${id}`);
  });

  it("the next goes to that chat, and one for their agent asks it", async () => {
    const { launch } = hub.shared.open;
    const both = launch.people.filter(({ id }) => id !== ASHA);
    hub.shared.open.prices = { ...launch, chat: { ...launch.chat, id: "prices" }, people: both };
    const [theirs] = hub.shared.list;
    // It is older than ten others, which Dev is not in: those are not read.
    const others = Array.from({ length: 10 }, (_, n) => ({
      ...{ ...theirs, id: `other${n}`, asked: false },
      people: theirs.people?.filter(({ id }) => id !== DEV),
    }));
    hub.shared.list = [...others, { ...theirs, id: "prices", asked: false, people: both }];
    const where = await open(`/teammates/${DEV}`);
    expect(cards().at(-2)).toBe("Ask Dev’s agent");
    await press("button", "Ask Dev’s agent");
    await press("button", "Write to it");
    expect(cards()).toEqual([]);
    expect(field("Message").placeholder).toBe("Ask Dev’s agent. Dev lets it answer");
    await type(field("Message"), "When is he back?");
    await send("Message");
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain(`"text":"When is he back?","asks":"${DEV}"`);
    expect(where()).toBe("/shared/prices");
  });

  it("an older hub takes no title, and begins the chat all the same", async () => {
    const where = await open(`/teammates/${DEV}`);
    instead = ({ path, body }) =>
      path === "hub/shared" && "title" in body ? refuses("invalid_shared_chat", 400) : undefined;
    await type(field("Message"), "Hello");
    await send("Message");
    expect(where()).toMatch(/^\/shared\//);
  });

  it("without shared chats says who they are, and the box invites one more", async () => {
    instead = withoutShared;
    await open(`/teammates/${DEV}`);
    expect(says()).toBe("Dev is away until Monday. It is 05:20 there now.");
    expect(cards()).toEqual(["*Sales"]);
    expect(field("Message")).toBeNull();
    expect(field("Their work email").placeholder).toBe("Somebody else’s work email");
  });

  it("a member sees no invitation, no way to send one, and no dead button", async () => {
    instead = (call) =>
      call.path === "hub/team/invitations" ? refuses("forbidden", 403) : withoutShared(call);
    await open("/teammates?new=true", "member");
    expect(row()).toEqual(["Asha", "Dev"]);
    expect(named("button", "Invite", main())).toBeUndefined();
    expect(field("Their work email")).toBeNull();
    await press("button", "Asha", main().querySelector("h1") as HTMLElement);
    expect(named("button", "Manage")).toBeUndefined();
  });

  it("invites by the card, as an admin only where the person is the owner", async () => {
    const where = await open("/teammates");
    await pick("Invite");
    expect(says()).toBe("Invite someone. They get an agent of their own, linked to yours.");
    await type(field("Their work email"), "maya@example");
    expect(named("button", "Send it")?.getAttribute("aria-disabled")).toBe("true");
    await type(field("Their work email"), "maya@example.com");
    await press("radio", "Admin");
    expect(page()).toContain("Can also invite and remove people.");
    await press("button", "Send it");
    expect(calls()).toEqual([
      'POST hub/team/invitations {"email":"maya@example.com","role":"admin"}',
    ]);
    expect(where()).toBe("/teammates/v2");
    expect(row()).toEqual(["Asha", "Dev", "Sam", "Maya"]);
    expect(says()).toBe("Maya has not joined yet. You invited them just now.");
  });

  it("an address that was written is there again after Escape, until it is cancelled or sent", async () => {
    await open("/teammates");
    await pick("Invite");
    await type(field("Their work email"), "maya@exa");
    await press("radio", "Admin");
    await key(field("Their work email"), "Escape");
    expect(named("button", "Send it")).toBeUndefined();
    await pick("Invite");
    expect(field("Their work email").value).toBe("maya@exa");
    expect(named("radio", "Admin")?.getAttribute("aria-checked")).toBe("true");
    await press("button", "Cancel");
    await pick("Invite");
    expect(field("Their work email").value).toBe("");
    await type(field("Their work email"), "maya@example.com");
    await press("button", "Send it");
    await pick("Invite");
    expect(field("Their work email").value).toBe("");
  });

  it("an admin invites members, by the box", async () => {
    await open("/teammates/v1", "admin");
    await type(field("Their work email"), "maya@example.com");
    await send("Their work email");
    expect(calls()).toEqual(['POST hub/team/invitations {"email":"maya@example.com"}']);
    await pick("Invite");
    expect(named("radio", "Admin")).toBeUndefined();
  });

  it("says why one was not sent, and leads to the one there is", async () => {
    const where = await open("/teammates/v1");
    const tries = async (code: string, more = {}) => {
      instead = ({ method }) =>
        method === "POST" ? { status: 409, body: { ok: false, code, ...more } } : undefined;
      await type(field("Their work email"), "x@example.com");
      await send("Their work email");
    };
    await tries("already_member");
    expect(page()).toContain("They are on your team already.");
    await tries("invitation_exists", { invitationId: "v1" });
    expect(page()).toContain("They are invited already.");
    await press("button", "Show it");
    expect(where()).toBe("/teammates/v1");
    await tries("member_removed");
    await press("button", "Let them back in");
    expect(where()).toBe("/settings");
  });

  it("sends one again, and takes it back", async () => {
    const where = await open("/teammates/v1");
    expect(says()).toBe("Sam has not joined yet. The invitation works for five more days.");
    expect(page()).toContain("Sent on 29 December");
    await press("button", "Send it again");
    expect(page()).toContain("Sent again just now");
    expect(says()).toBe("Sam has not joined yet. The invitation works for seven more days.");
    await press("button", "Take it back");
    expect(calls()).toEqual([
      "POST hub/team/invitations/v1/resend",
      "DELETE hub/team/invitations/v1",
    ]);
    expect([where(), row()]).toEqual(["/teammates", ["Asha", "Dev"]]);
  });

  it("somebody who is alone is asked to invite, or told who can", async () => {
    hub.members = hub.members.filter(({ id }) => id === RIYA);
    hub.invitations = [];
    await open("/teammates");
    expect(row()).toEqual(["You", "Invite"]);
    expect(says()).toBe(
      "It is just you here. A teammate gets an agent of their own, linked to yours.",
    );
    expect(field("Their work email").placeholder).toBe("Their work email");
    await open("/teammates", "member");
    expect(row()).toEqual(["You"]);
    expect(says()).toContain("An owner or an admin can invite the others.");
  });

  it("shows each teammate's agent name, character look and plain-word state on existing stamps and cards", async () => {
    expect(
      (["off", "waiting", "working", "ready"] as const).map((s) => agentStateWords(s, "Asha")),
    ).toEqual(["Off", "Waiting for Asha", "Working", "Ready"]);
    expect((["off", "waiting", "working", "ready"] as const).map(agentPose)).toEqual([
      "Off",
      "Needs you",
      "Working",
      "Idle",
    ]);

    for (const [state, words, pose] of [
      ["off", "Off", "Off"],
      ["waiting", "Waiting for Asha", "Needs you"],
      ["working", "Working", "Working"],
      ["ready", "Ready", "Idle"],
    ] as [TeamAgentState, string, string][]) {
      hub = world();
      stand.hub = hub;
      hub.members = hub.members.map((m) =>
        m.id === ASHA
          ? { ...m, agent: { id: "ag-asha", name: "Nova", look: 4, state } }
          : m.id === DEV
            ? { ...m, agent: { id: "ag-dev", name: "Atlas", look: null, state: "ready" } }
            : m,
      );
      await open(`/teammates/${ASHA}`);
      // Existing stamps in MateCards use the agent's real look (4) and pose.
      const stamp = document.querySelector(".pile .stamp");
      expect(stamp?.getAttribute("data-tint")).toBe(state === "off" ? "off" : "4");
      expect(stamp?.querySelector("img")?.getAttribute("data-state")).toBe(pose);
      // Opening the picked teammate's card shows agent name and plain-word state in its existing line.
      await press("button", "Design");
      expect(page()).toContain(`Nova · ${words}`);
    }

    // Main agent with look: null draws with agentOf(tone) (tone 2 -> character 4), never 0 (own Atlas).
    await open(`/teammates/${DEV}`);
    const devStamp = document.querySelector(".pile .stamp");
    expect(devStamp?.getAttribute("data-tint")).toBe("4");
    await press("button", "Sales");
    expect(page()).toContain("Atlas · Ready");
  });

  it("uses the page's disambiguated name in Waiting for when two teammates share a first name", async () => {
    const base = hub.members.find((m) => m.id === ASHA);
    expect(base).toBeDefined();
    if (!base) return;
    const asha1 = {
      ...base,
      displayName: "Asha Rao",
      agent: { id: "ag-a1", name: "Nova", look: 4, state: "waiting" as const },
    };
    const asha2 = {
      ...asha1,
      id: "p9",
      displayName: "Asha Patel",
      email: "asha.patel@example.com",
      joinedAt: "2026-10-10T05:00:00.000Z",
      agent: { id: "ag-a2", name: "Atlas", look: null, state: "waiting" as const },
    };
    hub.members = [...hub.members.filter((m) => m.id !== ASHA), asha1, asha2];
    await open(`/teammates/${ASHA}`);
    await press("button", "Design");
    expect(page()).toContain("Nova · Waiting for Asha Rao");
  });

  it("refreshes agent states without emails on Teammates open, focus, and frame rhythm, nowhere else, keeping emails", async () => {
    vi.useFakeTimers({
      now: Date.parse("2027-01-02T10:50:00Z"),
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    const requests: string[] = [];
    let ashaState: TeamAgentState = "ready";
    hub.members = hub.members.map((m) =>
      m.id === ASHA
        ? { ...m, agent: { id: "ag-asha", name: "Nova", look: 4, state: ashaState } }
        : { ...m, agent: { id: `ag-${m.id}`, name: "Atlas", look: null, state: "ready" } },
    );
    stand.says = (route) => {
      if (route.startsWith("GET hub/team/members")) {
        requests.push(route);
        const noEmails = route.includes("emails=false");
        return Response.json({
          members: hub.members
            .filter((m) => m.status === "active")
            .map((m) => ({
              ...m,
              email: noEmails ? null : m.email,
              agent: m.id === ASHA && m.agent ? { ...m.agent, state: ashaState } : m.agent,
            })),
          emailsUnavailable: false,
        });
      }
    };

    // Starting on Home: one full read, and zero no-email polls on focus or timers.
    const app = await openAt("/");
    expect(requests).toEqual(["GET hub/team/members"]);
    await act(async () => void dispatchEvent(new Event("focus")));
    await vi.advanceTimersByTimeAsync(120_000);
    await settled();
    expect(requests).toEqual(["GET hub/team/members"]);

    // Opening Teammates fetches fresh states without emails and keeps emails already loaded.
    ashaState = "working";
    await act(async () => void app.history.push(`/teammates/${ASHA}`));
    await settled();
    expect(requests).toEqual(["GET hub/team/members", "GET hub/team/members?emails=false"]);
    await press("button", "Design");
    expect(page()).toContain("Nova · Working");
    expect(page()).toContain("asha@example.com");

    // While someone's agent is working, polls every 15s (frame moving rhythm).
    ashaState = "ready";
    await vi.advanceTimersByTimeAsync(15_000);
    await settled();
    expect(requests.length).toBe(3);
    expect(requests.at(-1)).toBe("GET hub/team/members?emails=false");
    expect(page()).toContain("Nova · Ready");
    expect(page()).toContain("asha@example.com");

    // Once nobody is working, polls every 60s (not 15s).
    await vi.advanceTimersByTimeAsync(15_000);
    await settled();
    expect(requests.length).toBe(3);
    ashaState = "waiting";
    await vi.advanceTimersByTimeAsync(45_000);
    await settled();
    expect(requests.length).toBe(4);
    expect(page()).toContain("Nova · Waiting for Asha");

    // Window focus while on Teammates reads immediately without emails.
    ashaState = "off";
    await act(async () => void dispatchEvent(new Event("focus")));
    await settled();
    expect(requests.length).toBe(5);
    expect(page()).toContain("Nova · Off");
    expect(page()).toContain("asha@example.com");

    // Leaving Teammates stops focus and timer refreshes.
    await act(async () => void app.history.push("/"));
    await settled();
    await act(async () => void dispatchEvent(new Event("focus")));
    await vi.advanceTimersByTimeAsync(120_000);
    await settled();
    expect(requests.length).toBe(5);
  });

  it("an older hub sends no agent: Teammates shows what it does today and never polls again and again", async () => {
    vi.useFakeTimers({
      now: Date.parse("2027-01-02T10:50:00Z"),
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    const requests: string[] = [];
    stand.says = (route) => {
      if (route.startsWith("GET hub/team/members")) {
        requests.push(route);
        return Response.json({
          members: hub.members.filter((m) => m.status === "active"),
          emailsUnavailable: false,
        });
      }
    };
    // world() members carry no `agent` field, as an older hub answers.
    const app = await openAt("/");
    await act(async () => void app.history.push(`/teammates/${ASHA}`));
    await settled();
    await act(async () => void dispatchEvent(new Event("focus")));
    await vi.advanceTimersByTimeAsync(120_000);
    await settled();
    expect(requests).toEqual(["GET hub/team/members"]);

    await press("button", "Design");
    expect(page()).toContain("asha@example.com");
    expect(page()).not.toContain("· Ready");
    expect(page()).not.toContain("· Working");
    expect(page()).not.toContain("· Waiting for");
    expect(page()).not.toContain("· Off");
  });
});
