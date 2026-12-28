// @vitest-environment happy-dom
// The sidebar, against a fake hub: the person's agents and what can be done with each, their
// teammates, and what is theirs.
import { useLocation } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import type { ChatSummary } from "./data/chats.ts";
import type { TeamMember } from "./data/team.ts";
import { FrameView } from "./frame.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, key, named, noop, press, ready, type } from "./test-kit.tsx";
import { Mascot } from "./ui.tsx";

const row = {
  id: "a1",
  kind: "main",
  name: "Main",
  job: "",
  instructions: "",
  permission: "ask",
  state: "idle",
};
const scout = { ...row, id: "s1", kind: "specialist", name: "Scout", job: "Finds things" };
const person = {
  id: "u1",
  email: "ada@example.com",
  organizationName: "Acme",
  role: "owner",
  standIn: false,
};

let agents: Record<string, unknown>[] = [];
let sent: string[] = [];
/** The code the hub refuses the next change with. */
let refuses: string | undefined;
let where = "";
let panel: Panel;

beforeEach(() => {
  [agents, sent, refuses] = [[{ ...row }, { ...scout }], [], undefined];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const id = url.replace(/^\/eve\/v1\/hub\/agents\/?/, "");
    if (init.method === "GET") return Response.json({ agents });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    sent.push(`${init.method} ${id} ${JSON.stringify(body)}`);
    if (refuses) return Response.json({ ok: false, code: refuses }, { status: 409 });
    if (init.method === "POST") agents = [...agents, { ...scout, id: "s2", job: "", ...body }];
    if (init.method === "DELETE") agents = agents.filter((agent) => agent.id !== id);
    else agents = agents.map((a) => (a.id === (id || "s2") ? { ...a, ...body } : a));
    return Response.json({ ok: true, agent: agents.find((a) => a.id === (id || "s2")) });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function Probe() {
  where = useLocation().href;
  panel = usePanel();
  return <Mascot size={30} className="in-page" />;
}

type Props = Parameters<typeof FrameView>[0];
const open = (props: Partial<Props> = {}, at = "/chat/c1") =>
  draw(
    <AgentsProvider chats={props.chats ?? []}>
      <PanelProvider person="ada">
        <FrameView
          person={person}
          frame={ready({ displayName: "Ada", inboxCount: 0 })}
          reachable
          chats={[]}
          onRetry={noop}
          onSignOut={noop}
          {...props}
        >
          <Probe />
        </FrameView>
      </PanelProvider>
    </AgentsProvider>,
    at,
  );

const side = () => document.querySelector("nav") as HTMLElement;
const rows = () =>
  [...side().querySelectorAll<HTMLElement>("[aria-label=Agents] li")].map((li) => li.textContent);
const pressed = () => side().querySelector("[aria-pressed=true]")?.textContent;
const face = () => document.querySelector("aside h2")?.textContent;

it.each([
  [2, "AAdaAcme2 waiting"],
  [0, "AAdaAcme"],
])("with %i things that wait, the person's name says %s", async (inboxCount, says) => {
  await open({ frame: ready({ displayName: "Ada", inboxCount }) });
  expect(side().querySelector(".side-you button")?.textContent).toBe(says);
});

describe("the agents", () => {
  it("are listed by name, the open conversation's marked, with a way to make one last", async () => {
    agents.push({ ...scout, id: "s3", name: "Ledger", state: "paused" });
    await open();
    expect(rows()).toEqual(["Your agent Idle", "Scout Idle", "Ledger Off", "New agent"]);
    expect(pressed()).toBe("Your agent Idle");
  });

  it("tapping one opens a new conversation with it, and the panel is about it", async () => {
    await open();
    await press("button", "Scout Idle", side());
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=s1$/);
    expect([pressed(), face()]).toEqual(["Scout Idle", "Scout"]);
    // Another with the same one.
    expect(document.querySelector(".new-chat")?.getAttribute("href")).toMatch(/\?agent=s1$/);
  });

  it("the panel lists the conversations of the open one's agent alone", async () => {
    const chat = (id: string, title: string, agent?: string): ChatSummary => ({
      id,
      title,
      lastActive: new Date().toISOString(),
      agent,
    });
    const chats = [
      chat("c1", "Plan the offsite", "a1"),
      chat("c2", "A train to Goa", "s1"),
      chat("c3", "Whose agent is gone", "s9"),
    ];
    await open({ chats }, "/chat/c2");
    expect(face()).toBe("Scout");
    const listed = () => [...document.querySelectorAll(".session-title")].map((e) => e.textContent);
    expect(listed()).toEqual(["A train to Goa"]);
    await press("button", "Your agent Idle", side());
    expect(listed()).toEqual(["Plan the offsite", "Whose agent is gone"]);
  });

  it("a new one is named in the panel first, beside its job, and there is one such at a time", async () => {
    await open();
    await press("button", "New agent", side());
    expect(sent).toEqual(['POST  {"name":"New agent"}']);
    expect(where).toMatch(/\?agent=s2$/);
    expect(named("button", "Showing Job. Switch")).toBeDefined();
    // The one row is the agent itself: there is no second to make until it has a name.
    expect(rows()).toEqual(["Your agent Idle", "Scout Idle", "New agent Idle"]);
    const name = document.querySelector("aside form input") as HTMLInputElement;
    expect(document.activeElement).toBe(name);
    expect([name.value, name.placeholder]).toEqual(["", "Name it"]);
    await type(name, "Ledger");
    await act(async () => (name.form as HTMLFormElement).requestSubmit());
    expect(sent.at(-1)).toBe('PATCH s2 {"name":"Ledger"}');
    expect(rows()).toEqual(["Your agent Idle", "Scout Idle", "Ledger Idle", "New agent"]);
    expect(face()).toBe("Ledger");
  });

  it("one with no name yet asks for it, but never takes the keyboard from the person", async () => {
    agents[1].name = "New agent";
    await open({}, "/chat/c1?agent=s1");
    const box = document.body.appendChild(document.createElement("textarea"));
    onTestFinished(() => box.remove());
    box.focus();
    await act(async () => panel.toggle());
    await act(async () => panel.toggle());
    const name = document.querySelector("aside form input");
    expect(name).not.toBeNull();
    expect(document.activeElement).toBe(box);
    await press("button", "Rename");
    expect(document.activeElement).toBe(name);
  });

  it("says why one was not made", async () => {
    await open();
    refuses = "too_many_agents";
    await press("button", "New agent", side());
    expect(side().textContent).toContain("That is as many agents as you can have.");
    refuses = "http_error";
    await press("button", "New agent", side());
    expect(side().textContent).toContain("Could not add it. Try again.");
    expect(where).toBe("/chat/c1");
  });

  it("says so when another has the name already", async () => {
    await open({}, "/chat/c1?agent=s1");
    await press("button", "Rename");
    const name = document.querySelector("aside form input") as HTMLInputElement;
    await type(name, "Your twin");
    refuses = "name_taken";
    await act(async () => (name.form as HTMLFormElement).requestSubmit());
    expect(document.querySelector("aside")?.textContent).toContain(
      "Another of your agents has that name.",
    );
    refuses = undefined;
    await act(async () => name.focus());
    await type(name, "Scout two");
    await act(async () => (name.form as HTMLFormElement).requestSubmit());
    expect(face()).toBe("Scout two");
  });

  const more = async (name: string) => {
    await press("button", `More for ${name}`);
    return [...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent);
  };

  it("each can be turned off and on; the main one can't be removed", async () => {
    await open();
    expect(await more("Your agent")).toEqual(["Turn off"]);
    await press("menuitem", "Turn off");
    expect(sent).toEqual(['PATCH a1 {"state":"paused"}']);
    expect(rows()[0]).toBe("Your agent Off");
    expect(await more("Your agent")).toEqual(["Turn on"]);
    refuses = "http_error";
    await press("menuitem", "Turn on");
    expect(side().textContent).toContain("Could not save. Try again.");
  });

  it("removing asks first, says what stays, and leaves its conversation for a new one", async () => {
    await open({}, "/chat/c1?agent=s1");
    expect(await more("Scout")).toEqual(["Turn off", "Remove"]);
    await press("menuitem", "Remove");
    const question = document.querySelector("[role=alertdialog]");
    expect(question?.textContent).toContain("Remove Scout?");
    expect(question?.textContent).toContain("Its chats. Your agent goes on with them.");
    await press("button", "Keep it");
    expect(sent).toEqual([]);
    await more("Scout");
    await press("menuitem", "Remove");
    await press("button", "Remove");
    expect(sent).toEqual(["DELETE s1 {}"]);
    expect(rows()).toEqual(["Your agent Idle", "New agent"]);
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}$/);
    expect(face()).toBe("Your agent");
  });

  it("removing another one leaves the open conversation where it is", async () => {
    await open();
    await more("Scout");
    await press("menuitem", "Remove");
    await press("button", "Remove");
    expect(sent).toEqual(["DELETE s1 {}"]);
    expect(where).toBe("/chat/c1");
  });

  it("what is typed about one is saved to it, though another is picked at once", async () => {
    await open({}, "/chat/c1?agent=s1");
    await act(async () => panel.show("job"));
    const job = () => document.querySelector("aside label input") as HTMLInputElement;
    await act(async () => job().focus());
    await type(job(), "Finds trains");
    await act(async () => panel.show("job"));
    await press("button", "Your agent Idle", side());
    expect(job().value).toBe("");
    await act(async () => void (await new Promise((done) => setTimeout(done, 900))));
    expect(sent).toEqual(['PATCH s1 {"job":"Finds trains"}']);
  });

  it("says so when it did not save, though another is open by then", async () => {
    await open({}, "/chat/c1?agent=s1");
    await act(async () => panel.show("job"));
    const job = () => document.querySelector("aside label input") as HTMLInputElement;
    await act(async () => job().focus());
    await type(job(), "Finds trains");
    refuses = "http_error";
    await act(async () => job().blur());
    await press("button", "Your agent Idle", side());
    const aside = () => document.querySelector("aside")?.textContent;
    expect(aside()).toContain("Could not save what you wrote about Scout.");
    refuses = undefined;
    await press("button", "Scout Idle", side());
    expect(job().value).toBe("Finds trains");
    expect(aside()).not.toContain("What you wrote about Scout");
    await act(async () => job().focus());
    await act(async () => job().blur());
    expect(sent.at(-1)).toBe('PATCH s1 {"job":"Finds trains"}');
    expect(aside()).not.toContain("Could not save");
  });

  it("a question about one is not answered for another", async () => {
    await open({}, "/chat/c1?agent=s1");
    await act(async () => panel.show("permission"));
    await act(async () => document.querySelectorAll<HTMLElement>("[role=radio]")[1]?.click());
    expect(document.body.textContent).toContain("Let it do anything?");
    await act(async () => named("button", "Your agent Idle", side())?.click());
    expect(document.body.textContent).not.toContain("Let it do anything?");
    expect(sent).toEqual([]);
  });
});

describe("what each is doing", () => {
  const chat = (id: string, agent?: string): ChatSummary => ({
    ...{ id, title: id, lastActive: new Date().toISOString(), agent },
  });
  const asks = (agent: string, conversationId: string | null) =>
    ({ id: `i-${conversationId}`, kind: "approval", agent, conversationId }) as const;
  const waiting = (...items: ReturnType<typeof asks>[]) =>
    ready({ displayName: "Ada", inboxCount: items.length, waiting: items });
  const says = () => rows().slice(0, -1);
  const inPanel = () => document.querySelector(".face-state")?.textContent;
  const drawn = (at: ParentNode | null) =>
    [...(at?.querySelectorAll(".mascot") ?? [])].map((el) => el.getAttribute("data-state"));
  const tell = (doing?: Panel["doing"], of = "c1") =>
    act(async () => panel.setDoing(doing, false, undefined, of));

  it("is on its row in a word, given to its picture, and the panel says the same", async () => {
    agents.push({ ...scout, id: "s3", name: "Ledger", state: "paused" });
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    await open({ chats, frame: waiting(asks("Scout", "c2")) });
    expect(says()).toEqual(["Your agent Idle", "Scout Needs you", "Ledger Off"]);
    expect(drawn(side())).toEqual(["Idle", "Needs you", "Off"]);
    for (const [name, state] of [
      ["Scout", "Needs you"],
      ["Ledger", "Off"],
      ["Your agent", "Idle"],
    ]) {
      await press("button", `${name} ${state}`, side());
      expect([face(), inPanel()]).toEqual([name, state]);
      expect(drawn(document.querySelector("aside"))).toEqual([state]);
    }
  });

  it("each agent looks its own way, and the page and the panel show the open one", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    await open({ chats, frame: waiting(asks("Scout", "c2")) });
    const looks = (at: ParentNode | null | undefined) =>
      [...(at?.querySelectorAll("img") ?? [])].map((el) => /(\d-\w+)/.exec(el.src)?.[1]);
    const [main, theirs] = looks(side());
    expect([main, theirs?.slice(1)]).toEqual(["0-idle", "-waiting"]);
    expect(theirs).not.toContain("0-");
    const shown = () => [
      looks(document.querySelector("aside")),
      looks(document.querySelector("main")),
    ];
    expect(shown()).toEqual([[main], [main]]);
    await press("button", "Scout Needs you", side());
    expect(shown()).toEqual([[theirs], [theirs]]);
  });

  it("what waits is its chat's agent's, whatever name the hub had for that one", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1"), chat("c3", "gone")];
    await open({ chats, frame: waiting(asks("Your agent", "c2")) });
    expect(says()).toEqual(["Your agent Idle", "Scout Needs you"]);
    document.body.replaceChildren();
    // The main one goes on with the chats of one that was removed.
    await open({ chats, frame: waiting(asks("Scout", "c3")) });
    expect(says()).toEqual(["Your agent Needs you", "Scout Idle"]);
  });

  it("goes by the name for a chat the list does not have, unless two could be meant", async () => {
    await open({ frame: waiting(asks("Scout", "old")) });
    expect(says()).toEqual(["Your agent Idle", "Scout Needs you"]);
    document.body.replaceChildren();
    agents[1].name = "Your agent";
    await open({ frame: waiting(asks("Your agent", "old")) });
    expect(says()).toEqual(["Your agent Idle", "Your agent Idle"]);
    document.body.replaceChildren();
    // In no chat of the app's, as in Slack: that is the main one.
    await open({ frame: waiting(asks("Your agent", null)) });
    expect(says()).toEqual(["Your agent Needs you", "Your agent Idle"]);
  });

  it("the open chat hears of an answer first, and speaks for itself alone", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "a1")];
    await open({ chats, frame: waiting(asks("Your agent", "c1")) });
    // Until it has caught up, what the hub said last holds.
    expect(says()[0]).toBe("Your agent Needs you");
    for (const [doing, word] of [
      ["working", "Working"],
      ["idle", "Idle"],
      ["failed", "Did not work"],
      ["waiting", "Needs you"],
      [undefined, "Needs you"],
    ] as const) {
      await tell(doing);
      expect([says()[0], inPanel()]).toEqual([`Your agent ${word}`, word]);
    }
    document.body.replaceChildren();
    await open({ chats, frame: waiting(asks("Your agent", "c2")) });
    await tell("working");
    expect(says()[0]).toBe("Your agent Needs you");
  });

  it("what one chat says is never taken for the agent opened next", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    await open({ chats }, "/chat/c2");
    // The address is there already, and the page is still the one before.
    await tell("working", "c1");
    expect(says()).toEqual(["Your agent Working", "Scout Idle"]);
    expect(inPanel()).toBe("Idle");
  });

  const busy = (...working: { agent: string; conversationId: string | null }[]) =>
    ready({ displayName: "Ada", inboxCount: 0, waiting: [], working });

  it("is that it works, in whichever chat, unless there is more to say of it", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1"), chat("c3", "s1")];
    const theirs = { agent: "s1", conversationId: "c2" };
    await open({ chats, frame: busy(theirs) });
    expect(says()).toEqual(["Your agent Idle", "Scout Working"]);
    expect(drawn(side())).toEqual(["Idle", "Working"]);
    await press("button", "Scout Working", side());
    expect(inPanel()).toBe("Working");
    document.body.replaceChildren();
    // The main one goes on with the chats of one that was removed.
    await open({ chats, frame: busy({ agent: "gone", conversationId: null }) });
    expect(says()).toEqual(["Your agent Working", "Scout Idle"]);
    document.body.replaceChildren();
    const asked = { displayName: "Ada", inboxCount: 1, waiting: [asks("Scout", "c3")] };
    await open({ chats, frame: ready({ ...asked, working: [theirs] }) });
    expect(says()[1]).toBe("Scout Needs you");
    document.body.replaceChildren();
    agents[1].state = "paused";
    await open({ chats, frame: busy(theirs) });
    expect(says()[1]).toBe("Scout Off");
  });

  it("only the picture of one that works moves, in the rows and in the panel", async () => {
    const moving = (at: ParentNode | null) =>
      [...(at?.querySelectorAll(".nod, .bob") ?? [])].map((el) => [
        el.className,
        el.getAttribute("data-state"),
      ]);
    const aside = () => document.querySelector("aside");
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    const frame = busy({ agent: "s1", conversationId: "c2" });
    await open({ chats, frame });
    expect(moving(side())).toEqual([["mascot side-mascot nod", "Working"]]);
    expect(moving(aside())).toEqual([]);
    await press("button", "Scout Working", side());
    expect(moving(aside())).toEqual([["mascot nod", "Working"]]);
    document.body.replaceChildren();
    await open({ chats, frame, reachable: false });
    expect(moving(document)).toEqual([]);
  });

  it("the open chat hears first that its reply is over, and speaks for itself alone", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "a1")];
    await open({ chats, frame: busy({ agent: "a1", conversationId: "c1" }) });
    // Until it has caught up, what the hub said last holds.
    expect(says()[0]).toBe("Your agent Working");
    await tell("idle");
    expect([says()[0], inPanel()]).toEqual(["Your agent Idle", "Idle"]);
    await tell("failed");
    expect(says()[0]).toBe("Your agent Did not work");
    document.body.replaceChildren();
    await open({ chats, frame: busy({ agent: "a1", conversationId: "c2" }) });
    await tell("idle");
    expect(says()[0]).toBe("Your agent Working");
  });

  describe("once it ended where nobody looked", () => {
    let looking: boolean;
    beforeEach(() => {
      looking = true;
      vi.spyOn(document, "hasFocus").mockImplementation(() => looking);
    });
    afterEach(() => vi.restoreAllMocks());
    let turns = 0;
    /** Each a later one: what was seen in a test before is not seen in the next. */
    const ended = (agent: string, conversationId: string, failed = false) => ({
      ...{ agent, conversationId, failed, name: "Scout", turn: "t1", long: true },
      at: new Date(Date.UTC(2026, 11, 28, 0, 0, ++turns)).toISOString(),
    });
    const left = (...unseen: ReturnType<typeof ended>[]) =>
      ready({ displayName: "Ada", inboxCount: 0, waiting: [], working: [], unseen });
    const dots = () =>
      [...document.querySelectorAll('[role=img][aria-label="Not seen yet"]')].map(
        (dot) => dot.closest(".session")?.querySelector(".session-title")?.textContent,
      );
    const chats = [chat("c1", "a1"), chat("c2", "s1"), chat("c3", "s1"), chat("c4", "a1")];
    const seen = (one: ReturnType<typeof ended>) =>
      `PUT /eve/v1/hub/conversations/${one.conversationId}/seen {"at":"${one.at}"}`;

    it("is Finished, or that it did not work, unless there is more to say of it", async () => {
      const [fine, bad] = [ended("s1", "c2"), ended("s1", "c3", true)];
      await open({ chats, frame: left(fine) });
      expect(says()).toEqual(["Your agent Idle", "Scout Finished"]);
      document.body.replaceChildren();
      await open({ chats, frame: left(fine, bad) });
      expect(says()[1]).toBe("Scout Did not work");
      document.body.replaceChildren();
      const works = { agent: "s1", conversationId: "c3" };
      const frame = left(fine, ended("gone", "c4"));
      if (frame.state !== "ready") throw new Error();
      await open({ chats, frame: ready({ ...frame.data, working: [works] }) });
      // The main one has the chats of one that was removed, and its open chat is only idle.
      await tell("idle");
      expect(says()).toEqual(["Your agent Finished", "Scout Working"]);
      expect(dots()).toEqual(["c4"]);
      await tell("working");
      expect(says()[0]).toBe("Your agent Working");
      expect(sent).toEqual([]);
    });

    it("has a dot at its chat, and both go as that is opened, for every window", async () => {
      const [one, two] = [ended("s1", "c2"), ended("s1", "c3")];
      await open({ chats, frame: left(one, two) }, "/chat/c9?agent=s1");
      await press("button", "Scout Finished", side());
      expect([inPanel(), dots()]).toEqual(["Finished", ["c2", "c3"]]);
      const pick = (id: string) =>
        act(async () =>
          document.querySelector<HTMLElement>(`.session[href^="/chat/${id}"]`)?.click(),
        );
      await pick("c2");
      expect([says()[1], dots(), sent]).toEqual(["Scout Finished", ["c3"], [seen(one)]]);
      // Not back with the frame that was read before.
      await pick("c3");
      expect([says()[1], inPanel(), dots()]).toEqual(["Scout Idle", "Idle", []]);
      expect(sent).toEqual([seen(one), seen(two)]);
    });

    it("is not seen in a window behind another, until they come back to it", async () => {
      looking = false;
      const one = ended("s1", "c2");
      await open({ chats, frame: left(one) }, "/chat/c2");
      expect([says()[1], dots(), sent]).toEqual(["Scout Finished", ["c2"], []]);
      looking = true;
      await act(async () => void dispatchEvent(new Event("focus")));
      expect([says()[1], dots(), sent]).toEqual(["Scout Idle", [], [seen(one)]]);
    });

    it("stays marked when the hub could not note it", async () => {
      refuses = "auth_unavailable";
      await open({ chats, frame: left(ended("s1", "c2")) }, "/chat/c2");
      expect([says()[1], dots(), sent.length]).toEqual(["Scout Finished", ["c2"], 1]);
    });
  });

  it("is that none can be reached when the hub does not answer", async () => {
    agents.push({ ...scout, id: "s3", name: "Ledger", state: "paused" });
    await open({ reachable: false, frame: waiting(asks("Scout", "old")) });
    expect(says()).toEqual(["Your agent", "Scout", "Ledger"].map((n) => `${n} Cannot be reached`));
    expect(inPanel()).toBe("Cannot be reached");
  });
});

describe("the teammates", () => {
  const mate = (n: number): TeamMember => ({
    id: `m${n}`,
    displayName: `Mate ${n}`,
    title: "",
    email: null,
    role: "member",
    timeZone: "",
    status: "active",
    // Given newest first, and shown in the order they joined.
    joinedAt: new Date(n * 1000).toISOString(),
    removedAt: null,
  });
  const me = { ...mate(0), id: "u1", displayName: "Ada" };
  const team = (count: number) => [...Array(count).keys()].map((n) => mate(n + 1)).reverse();
  const listed = () =>
    [...side().querySelectorAll("[aria-label=Teammates] li")].map((li) =>
      li.textContent?.replace(/^M/, ""),
    );

  it("are everyone but the person, each in a colour of their own, and open the Team tab", async () => {
    await open({ team: [...team(3), me] });
    expect(listed()).toEqual(["Mate 1", "Mate 2", "Mate 3"]);
    const tones = [...side().querySelectorAll<HTMLElement>("[data-tone]")].map(
      (el) => el.dataset.tone,
    );
    expect(tones).toEqual(["1", "2", "3"]);
    await press("button", "MMate 2");
    expect(where).toBe("/settings?tab=team");
  });

  it("fold away, and say how many there are then", async () => {
    await open({ team: [me, ...team(3)] });
    await press("button", "Teammates");
    expect(listed()).toEqual([]);
    expect(named("button", "Teammates3")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("past six, shows five and the rest when asked", async () => {
    await open({ team: [me, ...team(6)] });
    expect(listed()).toHaveLength(6);
    document.body.replaceChildren();
    await open({ team: [me, ...team(8)] });
    expect(listed()).toEqual(["Mate 1", "Mate 2", "Mate 3", "Mate 4", "Mate 5", "View more3"]);
    await press("button", "View more3");
    expect(listed()).toHaveLength(9);
    expect(listed().at(-1)).toBe("View less");
  });

  it("only an owner or an admin can invite, from here too when they are alone", async () => {
    await open({ team: [me] });
    expect(listed()).toEqual(["Invite someone"]);
    await press("button", "Invite someone");
    expect(where).toBe("/settings?tab=team");
    document.body.replaceChildren();
    await open({ team: [me, ...team(2)], person: { ...person, role: "member" } });
    expect(named("button", "Invite someone")).toBeUndefined();
    document.body.replaceChildren();
    // Nobody to list and nothing to do, or not known yet.
    await open({ team: [me], person: { ...person, role: "member" } });
    expect(side().textContent).not.toContain("Teammates");
    document.body.replaceChildren();
    await open();
    expect(side().textContent).not.toContain("Teammates");
  });
});

describe("the person", () => {
  it("has Inbox with its count and Settings in one menu, and the way out", async () => {
    const signOut = vi.fn();
    await open({ onSignOut: signOut, frame: ready({ displayName: "Ada", inboxCount: 3 }) });
    expect(document.querySelector("header")?.textContent).not.toContain("Ada");
    await press("button", "AAdaAcme3 waiting", side());
    const items = [...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent);
    expect(items).toEqual(["Inbox3", "Settings", "Sign out"]);
    await press("menuitem", "Sign out");
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe("the sidebar itself", () => {
  const shown = () => named("button", "Sidebar")?.getAttribute("aria-expanded") === "true";
  const page = { state: "live", mine: false } as const;

  it("is hidden and shown with its button, and stays as it was left", async () => {
    await open();
    expect([shown(), side().hidden]).toEqual([true, false]);
    await press("button", "Sidebar");
    expect([shown(), side().hidden]).toEqual([false, true]);
    document.body.replaceChildren();
    await open();
    expect(shown()).toBe(false);
  });

  it("makes room for a live page beside the chat, unless it is asked for, and comes back", async () => {
    await open();
    await act(async () => panel.setPage(page));
    await act(async () => panel.show("computer"));
    expect(shown()).toBe(false);
    await press("button", "Sidebar");
    expect(shown()).toBe(true);
    await act(async () => panel.show("sessions"));
    expect(shown()).toBe(true);
    // Asked for once, not from now on.
    await act(async () => panel.show("computer"));
    expect(shown()).toBe(false);
    // Closed, the panel shows no page.
    await act(async () => panel.toggle());
    expect(shown()).toBe(true);
  });

  it("leaves the keyboard on its button when it goes away with it", async () => {
    await open();
    await act(async () => panel.setPage(page));
    const scout = named("button", "Scout Idle", side()) as HTMLElement;
    await act(async () => scout.focus());
    await act(async () => panel.show("computer"));
    expect(document.activeElement).toBe(named("button", "Sidebar"));
  });

  it("folds in a small window, where it covers the page until something is picked", async () => {
    let small = false;
    const resized: (() => void)[] = [];
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return small && query.includes("59.99rem");
      },
      addEventListener: (_: string, listen: () => void) => resized.push(listen),
      removeEventListener() {},
    }));
    await open({}, "/inbox");
    expect(shown()).toBe(true);
    small = true;
    await act(async () => {
      for (const listen of resized) listen();
    });
    expect(shown()).toBe(false);
    // The page it is on already, too.
    await press("button", "Sidebar");
    await press("button", "AAdaAcme", side());
    await press("menuitem", "Inbox");
    expect(shown()).toBe(false);
    await press("button", "Sidebar");
    expect(shown()).toBe(true);
    await press("button", "Scout Idle", side());
    expect(shown()).toBe(false);
    // Nothing of that is kept for a large one.
    expect(JSON.parse(localStorage.getItem("oryxa.panel:ada") ?? "{}").side).not.toBe(false);
  });

  /** A window too small for the sidebar beside the page. */
  const small = () =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("59.99rem"),
      addEventListener() {},
      removeEventListener() {},
    }));
  const leave = () => key(document.activeElement ?? document.body, "Escape");
  const beside = () => document.querySelector<HTMLElement>(".side-beside");

  it("closes on Escape while it lies over, from wherever the keyboard is", async () => {
    small();
    const page = await open({ children: <textarea /> });
    for (const at of [
      () => named("button", "Scout Idle", side()),
      () => page.querySelector("textarea"),
      () => null,
    ]) {
      await press("button", "Sidebar");
      await act(async () => (at() ?? (document.activeElement as HTMLElement))?.focus());
      expect(shown()).toBe(true);
      await leave();
      expect(shown()).toBe(false);
      expect(document.activeElement).toBe(named("button", "Sidebar"));
    }
  });

  it("closes on a press beside it, which presses nothing under it", async () => {
    small();
    await open();
    expect(beside()).toBeNull();
    await press("button", "Sidebar");
    await act(async () => beside()?.click());
    expect(shown()).toBe(false);
    expect(beside()).toBeNull();
    expect(document.activeElement).toBe(named("button", "Sidebar"));
  });

  it("leaves Escape to what is open in it, and to what is being typed in the panel", async () => {
    small();
    await open();
    await press("button", "Sidebar");
    await press("button", "AAdaAcme", side());
    expect(named("menuitem", "Inbox")).toBeDefined();
    await leave();
    expect(named("menuitem", "Inbox")).toBeUndefined();
    expect(shown()).toBe(true);
    await press("button", "More for Scout");
    await press("menuitem", "Remove");
    expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
    await leave();
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(shown()).toBe(true);
    await press("button", "Rename");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Name");
    await leave();
    expect(shown()).toBe(true);
    await leave();
    expect(shown()).toBe(false);
  });

  it("stays on Escape where it is beside the page", async () => {
    await open();
    expect(beside()).toBeNull();
    await leave();
    expect(shown()).toBe(true);
  });
});
