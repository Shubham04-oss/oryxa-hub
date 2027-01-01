// @vitest-environment happy-dom
// The sidebar, against a fake hub: the person's agents and what can be done with each, their
// teammates, and what is theirs.
import { useLocation } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import type { ChatSummary } from "./data/chats.ts";
import type { TeamMember } from "./data/team.ts";
import { FrameView } from "./frame.tsx";
import { Select } from "./menu.tsx";
import { type Panel, PanelProvider, type PanelView, usePanel } from "./panel.tsx";
import { clear, draw, key, named, noop, press, ready, settled, type } from "./test-kit.tsx";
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
    // What else is read on the way is not what these are about.
    if (init.method === "GET")
      return url.includes("/hub/agents")
        ? Response.json({ agents })
        : Response.json({ code: "not_found" }, { status: 404 });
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
/** `beside` is the tool that is open beside the chat. */
const open = async (props: Partial<Props> = {}, at = "/chat/c1", beside?: PanelView) => {
  const page = await draw(
    <SessionProvider value={{ status: "signed-in", person } as unknown as Session}>
      <AgentsProvider chats={props.chats ?? []}>
        <PanelProvider person="ada">
          <FrameView
            person={person}
            frame={ready({ displayName: "Ada", inboxCount: 0 })}
            reachable
            chats={[]}
            onRetry={noop}
            {...props}
          >
            {props.children}
            <Probe />
          </FrameView>
        </PanelProvider>
      </AgentsProvider>
    </SessionProvider>,
    at,
  );
  if (beside) await act(async () => panel.show(beside));
  return page;
};

const side = () => document.querySelector("nav") as HTMLElement;
const rows = () =>
  [...side().querySelectorAll<HTMLElement>("[aria-label=Agents] li")].map((li) => li.textContent);
const pressed = () => side().querySelector("li [aria-current=true]")?.textContent;
/** Whom the strip of tools is about. */
const face = () => document.querySelector(".rail [data-tool=agent]")?.getAttribute("aria-label");
const link = (to: string) => side().querySelector<HTMLElement>(`a[href="${to}"]`);
/** The right button on something. */
const rightOn = (el: Element | undefined) =>
  act(async () => void el?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));

it.each([
  [2, "Inbox2 waiting"],
  [0, "Inbox"],
])("with %i things that wait, the Inbox says %s", async (inboxCount, says) => {
  await open({ frame: ready({ displayName: "Ada", inboxCount }) });
  expect(link("/inbox")?.textContent).toBe(says);
});

it("leads to each page, and marks the one that is open", async () => {
  await open();
  expect(side().querySelector("[aria-current=page]")).toBeNull();
  for (const to of ["/inbox", "/agents", "/teammates"]) {
    if (to === "/teammates") {
      clear();
      await open({ team: [] });
    }
    await act(async () => link(to)?.click());
    expect([where, side().querySelector("[aria-current=page]")]).toEqual([to, link(to)]);
  }
  // Search is no page: whoever draws it is asked for it.
  const asked = vi.fn();
  addEventListener("oryxa-hub:search", asked, { once: true });
  await press("button", "Search⌘K", side());
  expect(asked).toHaveBeenCalledOnce();
});

describe("the agents", () => {
  it("are listed by name with what each is for, and the open conversation's is marked", async () => {
    agents.push({ ...scout, id: "s3", name: "Ledger", state: "paused" }, { ...scout, job: "" });
    await open();
    expect(rows()).toEqual([
      ...["Atlas Chief of staff", "Scout Finds things", "Ledger Off", "Scout Ready"],
    ]);
    expect(pressed()).toBe("Atlas Chief of staff");
  });

  it("tapping one opens a new conversation with it, and the strip of tools is about it", async () => {
    await open();
    await press("button", "Scout Finds things", side());
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}\?agent=s1$/);
    expect([pressed(), face()]).toEqual(["Scout Finds things", "Scout"]);
    // Again, or with the plus beside the tabs: nothing was said in this one, so there is no second.
    const first = where;
    await press("button", "Scout Finds things", side());
    await press("button", "New chat");
    expect(where).toBe(first);
  });

  // One moment for all of them: two a millisecond apart would change places.
  const lastActive = new Date().toISOString();
  const chat = (id: string, title: string, agent?: string): ChatSummary => ({
    ...{ id, title, lastActive, agent },
  });

  it("tapping one that has chats goes to the one that is open as a tab, or to the last", async () => {
    const chats = [
      chat("c3", "Last with Scout", "s1"),
      chat("c2", "A train to Goa", "s1"),
      { ...chat("m1", "Main chat", "a1"), main: true as const },
      chat("c1", "Plan the offsite", "a1"),
    ];
    await open({ chats }, "/chat/c1");
    await press("button", "Scout Finds things", side());
    expect(where).toBe("/chat/c3");
    await press("button", "Close Last with Scout");
    await press("button", "Atlas Chief of staff", side());
    expect(where).toBe("/chat/m1");
    clear();
    localStorage.setItem("oryxa.tabs:u1", '[{"id":"c2"}]');
    await open({ chats }, "/chat/c1");
    await press("button", "Scout Finds things", side());
    expect(where).toBe("/chat/c2");
  });

  it("the list of chats has those of the open one's agent alone", async () => {
    const chats = [
      chat("c1", "Plan the offsite", "a1"),
      chat("c2", "A train to Goa", "s1"),
      chat("c3", "Whose agent is gone", "s9"),
    ];
    await open({ chats }, "/chat/c2");
    await press("button", "Chats");
    const listed = () =>
      [...document.querySelectorAll(".chat-row-words > :first-child")].map((e) => e.textContent);
    expect(listed()).toEqual(["A train to Goa"]);
    await press("button", "Atlas Chief of staff", side());
    expect(listed()).toEqual(["Plan the offsite", "Whose agent is gone"]);
  });

  it("the plus opens the card to make one with, on their page", async () => {
    await open();
    await press("button", "New agent", side());
    expect(where).toBe("/agents?new=true");
  });

  it("one with no name yet asks for it, but never takes the keyboard from the person", async () => {
    agents[1].name = "New agent";
    await open({}, "/chat/c1?agent=s1");
    const box = document.body.appendChild(document.createElement("textarea"));
    onTestFinished(() => box.remove());
    box.focus();
    await act(async () => panel.show("agent"));
    const name = document.querySelector("aside form input");
    expect(name).not.toBeNull();
    expect(document.activeElement).toBe(box);
    await press("button", "Rename");
    expect(document.activeElement).toBe(name);
  });

  it("says so when another has the name already", async () => {
    await open({}, "/chat/c1?agent=s1", "agent");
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
    expect(document.querySelector("aside h2")?.textContent).toBe("Scout two");
  });

  const rowOf = (name: string) =>
    [...side().querySelectorAll("li button")].find((row) => row.textContent?.startsWith(name));
  /** What the right button on one offers. */
  const more = async (name: string) => {
    await rightOn(rowOf(name));
    return [...document.querySelectorAll("[role=menuitem]")].map((el) => el.textContent);
  };

  it("each can be turned off and on; the main one can't be removed", async () => {
    await open();
    expect(await more("Atlas")).toEqual(["Turn off"]);
    await press("menuitem", "Turn off");
    expect(sent).toEqual(['PATCH a1 {"state":"paused"}']);
    expect(rows()[0]).toBe("Atlas Off");
    expect(await more("Atlas")).toEqual(["Turn on"]);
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
    expect(question?.textContent).toContain("Its chats. Atlas goes on with them.");
    await press("button", "Keep it");
    expect(sent).toEqual([]);
    await more("Scout");
    await press("menuitem", "Remove");
    await press("button", "Remove");
    expect(sent).toEqual(["DELETE s1 {}"]);
    expect(rows()).toEqual(["Atlas Chief of staff"]);
    expect(where).toMatch(/^\/chat\/[0-9a-f-]{36}$/);
    expect(face()).toBe("Atlas");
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
    await open({}, "/chat/c1?agent=s1", "agent");
    const job = () => document.querySelector("aside [aria-label=Job] input") as HTMLInputElement;
    await press("button", "Edit");
    expect(document.activeElement).toBe(job());
    await type(job(), "Finds trains");
    await press("button", "Atlas Chief of staff", side());
    expect(job()).toBeNull();
    await act(async () => void (await new Promise((done) => setTimeout(done, 900))));
    expect(sent).toEqual(['PATCH s1 {"job":"Finds trains"}']);
  });

  it("says so when it did not save, though another is open by then", async () => {
    await open({}, "/chat/c1?agent=s1", "agent");
    const job = () => document.querySelector("aside [aria-label=Job] input") as HTMLInputElement;
    await press("button", "Edit");
    await type(job(), "Finds trains");
    refuses = "http_error";
    await act(async () => job().blur());
    await press("button", "Atlas Chief of staff", side());
    const aside = () => document.querySelector("aside")?.textContent;
    expect(aside()).toContain("Could not save what you wrote about Scout.");
    refuses = undefined;
    await press("button", "Scout Finds things", side());
    expect(job().value).toBe("Finds trains");
    expect(aside()).not.toContain("What you wrote about Scout");
    await act(async () => job().focus());
    await act(async () => job().blur());
    expect(sent.at(-1)).toBe('PATCH s1 {"job":"Finds trains"}');
    expect(aside()).not.toContain("Could not save");
  });

  it("a question about one is not answered for another", async () => {
    await open({}, "/chat/c1?agent=s1", "agent");
    await press("button", "Before it changes something: Asks you first");
    await press("radio", "Do anything");
    expect(document.body.textContent).toContain("Let Scout do anything?");
    await act(async () => named("button", "Atlas Chief of staff", side())?.click());
    expect(document.body.textContent).not.toContain("Let Scout do anything?");
    expect(sent).toEqual([]);
  });
});

describe("what each is doing", () => {
  const lastActive = new Date().toISOString();
  const chat = (id: string, agent?: string): ChatSummary => ({
    ...{ id, title: id, lastActive, agent },
  });
  const asks = (agent: string, conversationId: string | null) =>
    ({ id: `i-${conversationId}`, kind: "approval", agent, conversationId }) as const;
  const waiting = (...items: ReturnType<typeof asks>[]) =>
    ready({ displayName: "Ada", inboxCount: items.length, waiting: items });
  const says = () => rows();
  /** After what it is for: "Chief of staff, ready". */
  const inPanel = () => document.querySelector(".agent-state")?.textContent?.split(", ").at(-1);
  const drawn = (at: ParentNode | null) =>
    [...(at?.querySelectorAll("img[data-state]") ?? [])].map((el) => el.getAttribute("data-state"));
  const tell = (doing?: Panel["doing"], of = "c1") =>
    act(async () => panel.setDoing(doing, false, undefined, of));

  it("is on its row in a few words, given to its picture, and its own page says the same", async () => {
    agents.push({ ...scout, id: "s3", name: "Ledger", state: "paused" });
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    await open({ chats, frame: waiting(asks("Scout", "c2")) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas Chief of staff", "Scout Needs your yes", "Ledger Off"]);
    expect(drawn(side())).toEqual(["Idle", "Needs you", "Off"]);
    for (const [name, says, state, word] of [
      ["Scout", "Needs your yes", "Needs you", "needs you"],
      ["Ledger", "Off", "Off", "off"],
      ["Atlas", "Chief of staff", "Idle", "ready"],
    ]) {
      await press("button", `${name} ${says}`, side());
      expect([face(), inPanel()]).toEqual([name, word]);
      expect(drawn(document.querySelector("aside"))).toEqual([state]);
    }
  });

  it("each agent looks its own way, and the page and the panel show the open one", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    await open({ chats, frame: waiting(asks("Scout", "c2")) }, "/chat/c1", "agent");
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
    await press("button", "Scout Needs your yes", side());
    expect(shown()).toEqual([[theirs], [theirs]]);
  });

  it("what waits is its chat's agent's, whatever name the hub had for that one", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1"), chat("c3", "gone")];
    await open({ chats, frame: waiting(asks("Atlas", "c2")) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas Chief of staff", "Scout Needs your yes"]);
    clear();
    // The main one goes on with the chats of one that was removed.
    await open({ chats, frame: waiting(asks("Scout", "c3")) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas Needs your yes", "Scout Finds things"]);
  });

  it("goes by the name for a chat the list does not have, unless two could be meant", async () => {
    await open({ frame: waiting(asks("Scout", "old")) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas Chief of staff", "Scout Needs your yes"]);
    clear();
    agents[1].name = "Atlas";
    await open({ frame: waiting(asks("Atlas", "old")) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas Chief of staff", "Atlas Finds things"]);
    clear();
    // In no chat of the app's, as in Slack: that is the main one.
    await open({ frame: waiting(asks("Atlas", null)) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas Needs your yes", "Atlas Finds things"]);
  });

  it("the open chat hears of an answer first, and speaks for itself alone", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "a1")];
    await open({ chats, frame: waiting(asks("Atlas", "c1")) }, "/chat/c1", "agent");
    // Until it has caught up, what the hub said last holds.
    expect(says()[0]).toBe("Atlas Needs your yes");
    for (const [doing, word, line] of [
      ["working", "working", "Working"],
      ["idle", "ready", "Chief of staff"],
      ["failed", "did not work", "Did not work"],
      ["waiting", "needs you", "Needs your yes"],
      [undefined, "needs you", "Needs your yes"],
    ] as const) {
      await tell(doing);
      expect([says()[0], inPanel()]).toEqual([`Atlas ${line}`, word]);
    }
    clear();
    await open({ chats, frame: waiting(asks("Atlas", "c2")) }, "/chat/c1", "agent");
    await tell("working");
    expect(says()[0]).toBe("Atlas Needs your yes");
  });

  it("what one chat says is never taken for the agent opened next", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    await open({ chats }, "/chat/c2", "agent");
    // The address is there already, and the page is still the one before.
    await tell("working", "c1");
    expect(says()).toEqual(["Atlas Working", "Scout Finds things"]);
    expect(inPanel()).toBe("ready");
  });

  const busy = (...working: { agent: string; conversationId: string | null }[]) =>
    ready({ displayName: "Ada", inboxCount: 0, waiting: [], working });

  it("is that it works, in whichever chat, unless there is more to say of it", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1"), chat("c3", "s1")];
    const theirs = { agent: "s1", conversationId: "c2" };
    await open({ chats, frame: busy(theirs) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas Chief of staff", "Scout Working"]);
    expect(drawn(side())).toEqual(["Idle", "Working"]);
    await press("button", "Scout Working", side());
    expect(inPanel()).toBe("working");
    clear();
    // The main one goes on with the chats of one that was removed.
    await open(
      { chats, frame: busy({ agent: "gone", conversationId: null }) },
      "/chat/c1",
      "agent",
    );
    expect(says()).toEqual(["Atlas Working", "Scout Finds things"]);
    clear();
    const asked = { displayName: "Ada", inboxCount: 1, waiting: [asks("Scout", "c3")] };
    await open({ chats, frame: ready({ ...asked, working: [theirs] }) }, "/chat/c1", "agent");
    expect(says()[1]).toBe("Scout Needs your yes");
    clear();
    agents[1].state = "paused";
    await open({ chats, frame: busy(theirs) }, "/chat/c1", "agent");
    expect(says()[1]).toBe("Scout Off");
  });

  it("shows on its stamp: the chief is at hand in its own chat while a job runs, and at work from elsewhere", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    const job = { agent: "a1", conversationId: "j1", askedIn: "c1" };
    await open({ chats, frame: busy(job) }, "/chat/c1");
    expect(drawn(side())).toEqual(["Idle", "Idle"]);
    await press("button", "Scout Finds things", side());
    expect(drawn(side())).toEqual(["Working", "Idle"]);
  });

  it("a ring turns on the row of one that works, and its stamp shows it at work on its own page", async () => {
    const rings = () =>
      [...side().querySelectorAll(".ring")].map((el) => el.closest("li")?.textContent);
    const aside = () => document.querySelector("aside");
    const chats = [chat("c1", "a1"), chat("c2", "s1")];
    const frame = busy({ agent: "s1", conversationId: "c2" });
    await open({ chats, frame }, "/chat/c1", "agent");
    expect(rings()).toEqual(["Scout Working"]);
    expect(drawn(aside())).toEqual(["Idle"]);
    await press("button", "Scout Working", side());
    expect(drawn(aside())).toEqual(["Working"]);
    clear();
    await open({ chats, frame, reachable: false }, "/chat/c1", "agent");
    expect([rings(), drawn(aside())]).toEqual([[], ["Cannot be reached"]]);
  });

  it("the open chat hears first that its reply is over, and speaks for itself alone", async () => {
    const chats = [chat("c1", "a1"), chat("c2", "a1")];
    await open({ chats, frame: busy({ agent: "a1", conversationId: "c1" }) }, "/chat/c1", "agent");
    // Until it has caught up, what the hub said last holds.
    expect(says()[0]).toBe("Atlas Working");
    await tell("idle");
    expect([says()[0], inPanel()]).toEqual(["Atlas Chief of staff", "ready"]);
    await tell("failed");
    expect(says()[0]).toBe("Atlas Did not work");
    clear();
    await open({ chats, frame: busy({ agent: "a1", conversationId: "c2" }) }, "/chat/c1", "agent");
    await tell("idle");
    expect(says()[0]).toBe("Atlas Working");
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
        (dot) =>
          dot.closest(".chat-row")?.querySelector(".chat-row-words > :first-child")?.textContent,
      );
    const chats = [chat("c1", "a1"), chat("c2", "s1"), chat("c3", "s1"), chat("c4", "a1")];
    const seen = (one: ReturnType<typeof ended>) =>
      `PUT /eve/v1/hub/conversations/${one.conversationId}/seen {"at":"${one.at}"}`;

    it("is Finished, or that it did not work, unless there is more to say of it", async () => {
      const [fine, bad] = [ended("s1", "c2"), ended("s1", "c3", true)];
      await open({ chats, frame: left(fine) }, "/chat/c1", "chats");
      expect(says()).toEqual(["Atlas Chief of staff", "Scout Finished"]);
      clear();
      await open({ chats, frame: left(fine, bad) }, "/chat/c1", "chats");
      expect(says()[1]).toBe("Scout Did not work");
      clear();
      const works = { agent: "s1", conversationId: "c3" };
      const frame = left(fine, ended("gone", "c4"));
      if (frame.state !== "ready") throw new Error();
      await open({ chats, frame: ready({ ...frame.data, working: [works] }) }, "/chat/c1", "chats");
      // The main one has the chats of one that was removed, and its open chat is only idle.
      await tell("idle");
      expect(says()).toEqual(["Atlas Finished", "Scout Working"]);
      expect(dots()).toEqual(["c4"]);
      await tell("working");
      expect(says()[0]).toBe("Atlas Working");
      expect(sent).toEqual([]);
    });

    it("has a dot at its chat, and both go as that is opened, for every window", async () => {
      const [one, two] = [ended("s1", "c2"), ended("s1", "c3")];
      await open({ chats, frame: left(one, two) }, "/chat/c9?agent=s1", "chats");
      expect(says()[1]).toBe("Scout Finished");
      expect(dots()).toEqual(["c2", "c3"]);
      const pick = (id: string) =>
        act(async () =>
          document.querySelector<HTMLElement>(`.chat-row[href^="/chat/${id}"]`)?.click(),
        );
      await pick("c2");
      expect([says()[1], dots(), sent]).toEqual(["Scout Finished", ["c3"], [seen(one)]]);
      // Not back with the frame that was read before.
      await pick("c3");
      expect([says()[1], dots()]).toEqual(["Scout Finds things", []]);
      expect(sent).toEqual([seen(one), seen(two)]);
    });

    it("is not seen in a window behind another, until they come back to it", async () => {
      looking = false;
      const one = ended("s1", "c2");
      await open({ chats, frame: left(one) }, "/chat/c2", "chats");
      expect([says()[1], dots(), sent]).toEqual(["Scout Finished", ["c2"], []]);
      looking = true;
      await act(async () => void dispatchEvent(new Event("focus")));
      expect([says()[1], dots(), sent]).toEqual(["Scout Finds things", [], [seen(one)]]);
    });

    it("stays marked when the hub could not note it", async () => {
      refuses = "auth_unavailable";
      await open({ chats, frame: left(ended("s1", "c2")) }, "/chat/c2", "chats");
      expect([says()[1], dots(), sent.length]).toEqual(["Scout Finished", ["c2"], 1]);
    });
  });

  it("is that none can be reached when the hub does not answer", async () => {
    agents.push({ ...scout, id: "s3", name: "Ledger", state: "paused" });
    await open({ reachable: false, frame: waiting(asks("Scout", "old")) }, "/chat/c1", "agent");
    expect(says()).toEqual(["Atlas", "Scout", "Ledger"].map((n) => `${n} Cannot be reached`));
    expect(inPanel()).toBe("cannot be reached");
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

  it("are everyone but the person, each in a colour of their own, and open their page", async () => {
    await open({
      team: [...team(3), { ...me, title: "Founder" }, { ...mate(9), title: "Design" }],
    });
    expect(listed()).toEqual([
      ...["Mate 1 Member", "Mate 2 Member", "Mate 3 Member", "Mate 9 Design"],
    ]);
    const tones = [...side().querySelectorAll<HTMLElement>("li [data-tone]")].map(
      (el) => el.dataset.tone,
    );
    expect(tones).toEqual(["1", "2", "3", "4"]);
    await press("button", "MMate 2 Member");
    expect(where).toBe("/teammates/m2");
  });

  it("who is away until a day says so, in the place of what they do", async () => {
    const until = (ahead: number) =>
      new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
    const sales = { title: "Sales", timeZone: "UTC" };
    await open({
      team: [
        { ...mate(1), ...sales, awayUntil: until(2) },
        { ...mate(2), ...sales, awayUntil: until(0) },
      ],
    });
    expect(listed()[0]).toMatch(/^Mate 1 Away until [A-Z]?[a-z]+$/);
    expect(listed()[1]).toBe("Mate 2 Sales");
  });

  it("past six, shows five and the rest when asked", async () => {
    await open({ team: [me, ...team(6)] });
    expect(listed()).toHaveLength(6);
    clear();
    await open({ team: [me, ...team(8)] });
    expect(listed()).toHaveLength(6);
    await press("button", "View 3 more");
    expect(listed()).toHaveLength(9);
    expect(listed().at(-1)).toBe("View less");
  });

  it("only an owner or an admin can invite, from here too when they are alone", async () => {
    await open({ team: [me] });
    expect(listed()).toEqual([]);
    await press("button", "Invite a teammate", side());
    expect(where).toBe("/teammates?new=true");
    clear();
    await open({ team: [me, ...team(2)], person: { ...person, role: "member" } });
    expect(named("button", "Invite a teammate")).toBeUndefined();
    clear();
    // Nobody to list and nothing to do, or not known yet.
    await open({ team: [me], person: { ...person, role: "member" } });
    expect(side().textContent).not.toContain("Teammates");
    clear();
    await open();
    expect(side().textContent).not.toContain("Teammates");
  });
});

it("the person at the foot leads to Settings", async () => {
  await open();
  const you = side().querySelector<HTMLElement>(".side-you");
  expect(you?.textContent).toBe("AAda Acme Settings");
  await act(async () => you?.click());
  expect(where).toBe("/settings");
});

describe("the sidebar itself", () => {
  const button = () => named("button", "Hide the sidebar") ?? named("button", "Show the sidebar");
  const shown = () => {
    const isShown = named("button", "Hide the sidebar") !== undefined;
    expect(button()?.getAttribute("aria-expanded") ?? "false").toBe(String(isShown));
    expect(side().hidden).toBe(!isShown);
    return isShown;
  };
  const turn = () => act(async () => button()?.click());
  const leave = () => key(document.activeElement ?? document.body, "Escape");
  /** What takes the press beside it, where it lies over the page. */
  const beside = () => document.querySelector<HTMLElement>(".side-beside");
  /** The window at another width, as its edge is dragged. */
  const resize = (width: number) =>
    act(async () => {
      vi.stubGlobal("innerWidth", width);
      window.dispatchEvent(new Event("resize"));
    });

  it("is hidden and shown with its button, and stays as it was left", async () => {
    await open();
    expect(shown()).toBe(true);
    await turn();
    expect(shown()).toBe(false);
    // Its word goes with the keyboard, before the page is begun again.
    await act(async () => button()?.blur());
    clear();
    await open();
    expect(shown()).toBe(false);
  });

  it("is not there on Home until it is asked for, which says nothing about the other pages", async () => {
    vi.stubGlobal("innerWidth", 1280);
    await open({}, "/");
    expect(shown()).toBe(false);
    // Home has the way to the three by itself then.
    for (const name of ["Search", "Inbox", "Chats"])
      expect(named("button", name), name).toBeDefined();
    await turn();
    expect(shown()).toBe(true);
    await turn();
    await act(async () => link("/inbox")?.click());
    expect(shown()).toBe(true);
  });

  it.each([
    ["/inbox", 1000],
    ["/", 1300],
    ["/chat/c1", 1000],
  ])(
    "one that lay over %s stands beside it as the window grows, and goes with one press",
    async (at, wide) => {
      vi.stubGlobal("innerWidth", 760);
      await open({}, at);
      await turn();
      expect([shown(), !!beside()]).toEqual([true, true]);
      await resize(wide);
      expect([shown(), !!beside()]).toEqual([true, false]);
      await turn();
      expect(shown()).toBe(false);
      await resize(760);
      expect(shown()).toBe(false);
    },
  );

  it("makes room for a tool, stands beside both where it is asked for, and comes back", async () => {
    vi.stubGlobal("innerWidth", 1280);
    await open();
    await act(async () => panel.show("files"));
    expect(shown()).toBe(false);
    await turn();
    expect([shown(), panel.open]).toEqual([true, true]);
    await act(async () => panel.show("chats"));
    expect(shown()).toBe(true);
    await act(async () => panel.close());
    expect(shown()).toBe(true);
    // Asked for once, not from now on.
    await act(async () => panel.show("files"));
    expect(shown()).toBe(false);
  });

  it("has the tool's place in a window that has room for one of the two, and a very large one has both", async () => {
    vi.stubGlobal("innerWidth", 1100);
    await open();
    await act(async () => panel.show("files"));
    expect(shown()).toBe(false);
    await turn();
    expect([shown(), panel.open]).toEqual([true, false]);
    await act(async () => panel.show("files"));
    await resize(1720);
    expect([shown(), panel.open]).toEqual([true, true]);
    await turn();
    expect([shown(), panel.open]).toEqual([false, true]);
  });

  it("leaves the keyboard on its button when it goes away with it", async () => {
    await open();
    const scout = named("button", "Scout Finds things", side()) as HTMLElement;
    await act(async () => scout.focus());
    await act(async () => panel.show("files"));
    expect(document.activeElement).toBe(button());
  });

  it("folds in a small window, where it covers the page until something is picked", async () => {
    await open({}, "/inbox");
    expect(shown()).toBe(true);
    await resize(760);
    expect(shown()).toBe(false);
    // The page it is on already, too.
    await turn();
    expect([shown(), beside()]).not.toContain(null);
    for (let n = 0; n < 2; n++) {
      await act(async () => link("/agents")?.click());
      expect(shown()).toBe(false);
      await turn();
      expect(shown()).toBe(true);
    }
    await press("button", "Scout Finds things", side());
    expect(shown()).toBe(false);
    // Nothing of that is kept for a large one.
    await resize(1280);
    expect(shown()).toBe(true);
  });

  it("closes on Escape while it lies over, from wherever the keyboard is", async () => {
    vi.stubGlobal("innerWidth", 760);
    const page = await open({ children: <textarea /> });
    for (const at of [
      () => named("button", "Scout Finds things", side()),
      () => page.querySelector("textarea"),
      () => null,
    ]) {
      await turn();
      await act(async () => (at() ?? (document.activeElement as HTMLElement))?.focus());
      expect(shown()).toBe(true);
      await leave();
      expect(shown()).toBe(false);
      expect(document.activeElement).toBe(button());
    }
  });

  it("closes on a press beside it, which presses nothing under it", async () => {
    vi.stubGlobal("innerWidth", 760);
    await open();
    expect(beside()).toBeNull();
    await turn();
    await act(async () => beside()?.click());
    expect(shown()).toBe(false);
    expect(beside()).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it("leaves Escape to what is open in it, and to what is being typed in a tool", async () => {
    vi.stubGlobal("innerWidth", 760);
    await open({}, "/chat/c1", "agent");
    await turn();
    const scout = named("button", "Scout Finds things", side());
    await rightOn(scout);
    expect(named("menuitem", "Remove")).toBeDefined();
    await leave();
    expect(named("menuitem", "Remove")).toBeUndefined();
    expect(shown()).toBe(true);
    await rightOn(scout);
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

  it("leaves Escape to a list to find in, which takes it without saying so", async () => {
    vi.stubGlobal("innerWidth", 760);
    const options = [{ id: "pune", name: "Pune" }];
    await open({
      children: <Select label="City" value="pune" {...{ options }} onPick={noop} find />,
    });
    await turn();
    await press("combobox", "City: Pune");
    await settled();
    expect(document.querySelector(".popup")).not.toBeNull();
    await leave();
    await settled();
    expect([document.querySelector(".popup"), shown()]).toEqual([null, true]);
    await leave();
    expect(shown()).toBe(false);
  });

  it("says on the document how far the middle of the page is from the window's, for the toasts", async () => {
    const shift = () => document.documentElement.style.getPropertyValue("--toast-shift");
    await open();
    expect(shift()).toBe("122px");
    await resize(760);
    expect(shift()).toBe("0px");
  });

  it("stays on Escape where it is beside the page", async () => {
    await open();
    expect(beside()).toBeNull();
    await leave();
    expect(shown()).toBe(true);
  });
});
