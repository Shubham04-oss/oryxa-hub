// @vitest-environment happy-dom
// Search over the window: what it has without a word and with one, and that what the hub finds late moves
// nothing under the hand.
import { useLocation } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { boxOf, forgetChats, giveTo, heldIn, onGiven } from "./data/chats.ts";
import type { FoundWords } from "./data/search.ts";
import { askFind, Find } from "./find.tsx";
import { PanelProvider } from "./panel.tsx";
import { SharedProvider } from "./shared.tsx";
import { TabsProvider } from "./tabs.tsx";
import { draw, keepsNothing, key, named, press, type } from "./test-kit.tsx";

const NOW = "2026-12-31T10:00:00Z";
const person = {
  ...{ id: "p1", email: "riya@example.com", organizationName: "Sample Studio" },
  ...{ role: "owner", standIn: false },
};
const agent = (id: string, name: string, more: object = {}) => ({
  ...{ id, name, kind: "specialist", job: "", instructions: "", permission: "ask", state: "idle" },
  ...more,
});
const agents = [
  agent("a1", "Atlas", { kind: "main", job: "Mail and plans" }),
  agent("a5", "Mila", { job: "Invoices" }),
];
const chats = [
  { id: "main", title: "Main chat", agent: "a1", lastActive: "2026-12-31T09:00:00Z", main: true },
  { id: "c1", title: "Invoice reminder", agent: "a5", lastActive: "2026-12-30T09:00:00Z" },
  { id: "c2", title: "Résumé for Zoë", agent: "a1", lastActive: "2026-12-01T09:00:00Z" },
] as const;
const mate = (id: string, displayName: string, title: string) => ({
  ...{ id, displayName, title, email: `${id}@example.com`, role: "member" as const },
  ...{ timeZone: "UTC", status: "active" as const, joinedAt: NOW, removedAt: null },
});
const team = [mate("p1", "Riya", "Founder"), mate("p2", "Asha", "Design")];
const said = (conversationId: string, text: string, more: Partial<FoundWords> = {}) => ({
  ...{ conversationId, title: "Invoice reminder", agent: "a1", who: "agent" as const, text },
  ...{ at: "2026-12-30T16:20:00Z", ...more },
});

/** What the hub finds, by the word; one that is not here is not answered yet. */
let finds: Record<string, FoundWords[] | number>;
/** Lets the hub answer a word that it was asked for, as it is in `finds` by then. */
let say: Record<string, () => void>;
let asked: { q: string; signal?: AbortSignal }[];
let jobs: object[];
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  // The page writes times as this browser does until the person has said where they are.
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ now: Date.parse(NOW) });
  [finds, say, asked, jobs] = [{}, {}, [], []];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, "http://hub");
    if (pathname.endsWith("/hub/agents")) return Response.json({ agents });
    if (pathname.endsWith("/jobs")) return Response.json({ jobs });
    if (pathname.endsWith("/hub/documents"))
      return Response.json({
        documents: [{ id: "d1", title: "Invoices of October", version: 2, updated: NOW }],
      });
    if (!pathname.endsWith("/hub/search")) return Response.json({}, { status: 404 });
    const q = searchParams.get("q") ?? "";
    asked.push({ q, signal: init?.signal ?? undefined });
    if (!(q in finds)) await new Promise<void>((done) => Object.assign(say, { [q]: done }));
    init?.signal?.throwIfAborted();
    const found = finds[q] ?? [];
    return typeof found === "number"
      ? Response.json({}, { status: found })
      : Response.json({ found });
  });
});
afterEach(() => {
  forgetChats();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

let at = "";
function Where() {
  const { pathname, searchStr } = useLocation();
  at = pathname + searchStr;
  return null;
}
const files: string[] = [];
type Props = Partial<Parameters<typeof Find>[0]>;
async function open(props: Props = {}) {
  files.length = 0;
  await draw(
    <AgentsProvider chats={props.chats ?? chats}>
      <PanelProvider person="p1">
        <SharedProvider on={false} person="p1" team={team}>
          <TabsProvider person="p1" chats={props.chats ?? chats}>
            <Where />
            <Find
              {...{ person, chats, team }}
              onFile={({ title }) => void files.push(title)}
              {...props}
            />
          </TabsProvider>
        </SharedProvider>
      </PanelProvider>
    </AgentsProvider>,
    "/chat/c2",
  );
  await act(async () => askFind());
  await wait(1);
}
const field = () => document.querySelector(".find-field") as HTMLInputElement;
const heads = () => [...document.querySelectorAll(".find-head")].map((el) => el.textContent);
const rows = () => [...document.querySelectorAll("[role=option]")].map((el) => el.textContent);
const picked = () => document.querySelector("[role=option][data-highlighted]")?.textContent;
/** Types it, and lets the hub answer at once if it can. */
const look = async (words: string) => {
  await type(field(), words);
  await wait(100);
};

describe("without a word", () => {
  it("has the main chat, what runs, what was open last, and what can be done", async () => {
    jobs = [
      {
        id: "j1",
        title: "Three hotels",
        agent: "a5",
        state: "working",
        since: "2026-12-29T09:00:00Z",
      },
    ];
    await open({ working: [{ agent: "a5", conversationId: "j1", askedIn: "main" }] });
    expect(heads()).toEqual(["Lately", "Do"]);
    expect(rows()).toEqual([
      "Atlas Your one long chat Now",
      "Three hotels Mila is on it Now",
      "Invoice reminder A chat with Mila Yesterday",
      "New agent For a job that keeps coming back ",
      "Invite someone To Sample Studio ",
      "New chat For a big topic of its own ",
    ]);
    expect(picked()).toContain("Atlas");
    await key(field(), "ArrowDown");
    await key(field(), "Enter");
    expect(at).toBe("/chat/j1");
    await wait(500);
    expect(field()).toBeNull();
  });

  it("offers nobody an invitation who can't send one, and reads well with nothing there", async () => {
    await open({ person: { ...person, role: "member" }, chats: [], team: [] });
    expect(heads()).toEqual(["Do"]);
    expect(rows()).toHaveLength(2);
    await press("option", "New agent For a job that keeps coming back");
    expect(at).toBe("/agents?new=true");
  });
});

describe("with a word", () => {
  it("has the chats' own words, work and chats, people and agents, files, and the way to ask", async () => {
    finds.invoice = [
      said("main", "Remind them of the invoice.", { who: "you", at: "2026-12-31T08:41:00Z" }),
      said("c1", "I sent the Invoice.", { who: "you" }),
      said("c1", "An invoice, older"),
      said("main", "The invoice of October is open."),
    ];
    await open();
    await look("invoice");
    expect(heads()).toEqual([
      ...["In your chat with Atlas", "Work and chats", "People and agents", "Files"],
    ]);
    expect(rows()).toEqual([
      "Remind them of the invoice. You, today 08:41",
      "The invoice of October is open. Atlas, yesterday 16:20",
      // Once, with the newest line that has the word, though its name has it too.
      "Invoice reminder You: I sent the Invoice. Yesterday",
      "Mila Invoices Agent",
      "Invoices of October A document, version 2 Today",
      "Ask Atlas about “invoice” It knows everything you two have talked about ",
    ]);
    expect([...document.querySelectorAll("mark")].map((el) => el.textContent)).toEqual([
      ...["invoice", "invoice", "Invoice"],
    ]);
    await press("option", "Invoices of October A document, version 2 Today");
    expect(files).toEqual(["Invoices of October"]);
  });

  it("looks past accents and capitals, for every word in any order, and marks what it found", async () => {
    finds["zoe resume"] = [said("main", "Zoë’s RÉSUMÉ is done.")];
    await open();
    await look("zoe  resume");
    expect(rows().slice(0, 2)).toEqual([
      "Zoë’s RÉSUMÉ is done. Atlas, yesterday 16:20",
      "Résumé for Zoë A chat with Atlas 1 December",
    ]);
    expect([...document.querySelectorAll("mark")].map((el) => el.textContent)).toEqual([
      ...["Zoë", "RÉSUMÉ"],
    ]);
  });

  it("never lets an older answer stand for a newer word, and calls off what nobody waits for", async () => {
    await open();
    await look("as");
    await look("asha");
    expect(asked.map(({ q, signal }) => [q, signal?.aborted])).toEqual([
      ["as", true],
      ["asha", false],
    ]);
    finds.as = [said("main", "As before, asha.")];
    await act(async () => say.as());
    await wait(1);
    // With the letter in her face.
    expect(rows()[0]).toBe("AAsha Design Teammate");
  });

  it("asks the hub once they pause, and for no word that it can't look for", async () => {
    finds.invoices = [];
    await open();
    for (const words of ["i", "in", "inv", "invo", "invoices"]) await type(field(), words);
    expect(asked).toEqual([]);
    await wait(100);
    expect(asked.map(({ q }) => q)).toEqual(["invoices"]);
    await look("i");
    expect(asked).toHaveLength(1);
    // What it has heard once it still knows.
    await look("invoices");
    expect(asked).toHaveLength(1);
  });

  it("keeps the lines that still have the longer word, until the hub has said", async () => {
    finds.invo = [
      said("main", "The invoice is open."),
      said("main", "An invocation.", { at: NOW }),
    ];
    await open();
    await look("invo");
    expect(rows().filter((row) => row?.includes("Atlas,"))).toHaveLength(2);
    await type(field(), "invoice");
    expect(rows()[0]).toBe("The invoice is open. Atlas, yesterday 16:20");
    expect(rows().filter((row) => row?.includes("Atlas,"))).toHaveLength(1);
  });

  it("puts what comes at once on top, with the highlight, unless they have moved that", async () => {
    await open();
    await type(field(), "invoice");
    expect(picked()).toContain("Invoice reminder");
    finds.invoice = [said("main", "The invoice is open.")];
    await wait(100);
    expect(picked()).toContain("The invoice is open.");
    await type(field(), "invoices");
    await wait(100);
    await key(field(), "ArrowDown");
    const moved = picked();
    finds.invoices = [said("main", "All invoices are paid.")];
    await act(async () => say.invoices());
    await wait(1);
    expect(rows()[0]).toContain("All invoices are paid.");
    expect(picked()).toBe(moved);
  });

  it("puts what comes late under what is there, so that Enter does what they see", async () => {
    await open();
    await look("passport");
    expect(rows()).toEqual([
      // Whether there is nothing it can't say yet.
      "Ask Atlas about “passport” It knows everything you two have talked about ",
    ]);
    await look("invoice");
    const before = rows();
    await wait(600);
    finds.invoice = [said("main", "The invoice is open.")];
    await act(async () => say.invoice());
    await wait(1);
    expect(heads().at(-1)).toBe("In your chats");
    expect(rows()).toEqual([
      ...before.slice(0, -1),
      "The invoice is open. Atlas, yesterday 16:20",
      before.at(-1),
    ]);
    expect(picked()).toBe(before[0]);
  });

  it("says that the hub can't look, keeps the rest, and tries again by itself", async () => {
    finds.mila = 503;
    await open();
    await look("mila");
    expect(document.body.textContent).toContain("Your chats can’t be searched right now.");
    expect(rows()).toContain("Mila Invoices Agent");
    finds.mila = [said("main", "Mila has it.")];
    await wait(5000);
    expect(document.body.textContent).not.toContain("can’t be searched");
    expect(rows().join()).toContain("Mila has it.");
  });

  it("with an older hub finds by name alone, and says nothing of it", async () => {
    finds.mila = 404;
    await open();
    await look("mila");
    expect(rows()).toHaveLength(3);
    expect(document.querySelector(".find-away")).toBeNull();
  });
});

describe("asking about it", () => {
  it("gives the words to the main chat and goes there", async () => {
    finds.passport = [];
    await open();
    await look("passport");
    expect(rows()).toEqual([
      "Ask Atlas about “passport” Nothing here has that name, but Atlas may know ",
    ]);
    await key(field(), "Enter");
    expect(at).toBe("/chat/main");
    expect(heldIn("p1", "main").map(({ text }) => text)).toEqual(["passport"]);
  });

  it("begins a chat with the main agent where the hub has no main one", async () => {
    finds.passport = [];
    await open({ chats: [] });
    await look("passport");
    await key(field(), "Enter");
    const [, id] = /^\/chat\/(.+)\?agent=a1$/.exec(at) ?? [];
    expect(heldIn("p1", id ?? "")).toHaveLength(1);
  });

  it("is heard at once by the chat it is for, where that is open", () => {
    const heard: string[] = [];
    const stop = onGiven("main", ({ text }) => heard.push(text));
    giveTo("p1", "main", "One");
    giveTo("p1", "c1", "For another");
    stop();
    giveTo("p1", "main", "Two");
    expect(heard).toEqual(["One"]);
    expect(heldIn("p1", "main").map(({ text }) => text)).toEqual(["One", "Two"]);
  });

  it("puts the words in its box where this browser keeps nothing", () => {
    keepsNothing();
    giveTo("p2", "main", "Where is it?");
    expect(boxOf("p2", "main", false).now().draft).toBe("Where is it?");
  });
});

it("opens by ⌘K, begins again by it, and closes by Escape", async () => {
  await open();
  await look("mila");
  const again = () =>
    act(async () => {
      const init = { key: "k", metaKey: true, bubbles: true, cancelable: true };
      document.body.dispatchEvent(new KeyboardEvent("keydown", init));
    });
  await again();
  expect([field().value, heads()[0]]).toEqual(["", "Lately"]);
  await look("mila");
  await press("button", "Clear");
  expect([field().value, document.activeElement]).toEqual(["", field()]);
  expect(named("button", "Clear")).toBeUndefined();
  await look("mila");
  await key(field(), "Escape");
  await wait(500);
  expect(field()).toBeNull();
  await again();
  expect(field().value).toBe("");
  // ⌘W takes it, and neither a tab nor the window.
  const taken = new CustomEvent("oryxa-hub:close-tab", { cancelable: true });
  await act(async () => void dispatchEvent(taken));
  await wait(500);
  expect([taken.defaultPrevented, field()]).toEqual([true, null]);
});
