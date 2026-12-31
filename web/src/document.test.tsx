// @vitest-environment happy-dom
// What the agent wrote for the person: its card, the list, and one of them beside the chat, by the app's
// own frame against a hub that keeps a few.
import { readFileSync } from "node:fs";
import type { EveMessage } from "eve/react";
import { act, type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { DocumentCard, documentsIn } from "./document.tsx";
import { FrameView } from "./frame.tsx";
import { AgentText } from "./markdown.tsx";
import { ChatView } from "./pages/chat.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, key, named, noop, press, ready } from "./test-kit.tsx";

type Answer = Response | Promise<Response>;
const no = (status: number, code = "http_error") =>
  Response.json({ ok: false, code, error: "No" }, { status });

/** A hub with these documents, as their texts, the oldest first. `answer` can be changed on the way. */
function hubHas(kept: Record<string, string[]>) {
  const at = "2026-12-31T10:30:00.000Z";
  const of = (id: string) => ({ id, title: `Title ${id}`, version: kept[id].length, updated: at });
  const usual = (path: string): Answer => {
    if (path === "documents") return Response.json({ documents: Object.keys(kept).map(of) });
    const [, id = "", n] = /^documents\/(\w+)(?:\?version=(\d+))?$/.exec(path) ?? [];
    const body = kept[id]?.at(n ? Number(n) - 1 : -1);
    if (!body) return no(404, "document_not_found");
    const versions = kept[id].map((_, i) => ({ n: i + 1, at })).reverse();
    return Response.json({ document: { ...of(id), body, versions } });
  };
  const hub = { kept, usual, answer: usual, asked: [] as string[] };
  vi.stubGlobal("fetch", async (url: string) => {
    const path = url.replace("/eve/v1/hub/", "");
    if (!path.startsWith("documents")) return no(404);
    hub.asked.push(path);
    return hub.answer(path);
  });
  return hub;
}

/** An answer that comes when it is told to. */
function later() {
  let come = (_: Answer) => {};
  const promise = new Promise<Response>((done) => {
    come = done;
  });
  return { promise, come: (answer: Answer) => act(async () => come(answer)) };
}

const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
const page = () => document.body.textContent ?? "";
async function shows(words: string) {
  for (let n = 0; n < 40 && !page().includes(words); n++) await settle();
  expect(page()).toContain(words);
}
const text = () => document.querySelector(".doc-body")?.textContent?.trim();
const statuses = () => [...document.querySelectorAll("[role=status]")].map((el) => el.textContent);
const heading = () => document.querySelector(".doc-text h1");
/** What has the keyboard when one is opened: before the bar, so that Tab goes through all of it. */
const place = () => document.querySelector("section.doc-panel");
const backInFront = () => act(async () => void dispatchEvent(new Event("focus")));

let panel!: Panel;
function Seen() {
  panel = usePanel();
  return null;
}
const person = {
  ...{ id: "u1", email: "ada@example.com", organizationName: "Acme", role: "member" },
  standIn: false,
};
/** The app's frame, with `children` for the chat. */
const open = (children: ReactNode) =>
  draw(
    <AgentsProvider>
      <PanelProvider person="u1">
        <Seen />
        <FrameView
          person={person}
          frame={ready({ displayName: "Ada", inboxCount: 0 })}
          reachable
          chats={[]}
          onRetry={noop}
        >
          {children}
        </FrameView>
      </PanelProvider>
    </AgentsProvider>,
    "/chat/c1",
  );
const card = (id = "d1", version = 1, title = `Title ${id}`) => (
  <DocumentCard key={id} doc={{ id, title, version }} />
);
/** A chat whose cards change. */
let show = (_: ReactNode) => {};
function Chat({ first }: { first: ReactNode }) {
  const [cards, set] = useState(first);
  show = set;
  return cards;
}
/** Opens the first card's document. */
async function openCard(words: string) {
  await click(".doc-row");
  await shows(words);
}
const click = (selector: string, n = 0) =>
  act(async () => document.querySelectorAll<HTMLElement>(selector)[n].click());
async function pick(name: string) {
  await click("[aria-label$='Switch version']");
  await settle();
  const rows = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
  await act(async () => rows.find((row) => row.textContent?.startsWith(name))?.click());
}
/** Opens a tool by its button on the strip. */
const switchTo = (tool: string) => press("button", tool);

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const part = (output: unknown, more: object = {}) =>
  ({
    ...{ type: "tool", kind: "tool", name: "document", label: "Wrote a document", callId: "c1" },
    ...{ stepIndex: 0, state: "completed", output },
    ...more,
  }) as unknown as EveMessage["parts"][number];

describe("the card", () => {
  it("is there once for each that a reply wrote or changed, as it was last", () => {
    const [plan, notes] = [
      { id: "d1", title: "Plan", version: 1 },
      { id: "d2", title: "Notes", version: 4 },
    ];
    const again = { ...plan, version: 2 };
    expect(documentsIn([part(plan), part(notes), part(again)])).toEqual([again, notes]);
    for (const nothing of [
      // As the hub answers `read`, of one and of all.
      part({ document: plan, text: "# Plan" }),
      part({ documents: [plan] }),
      part(plan, { state: "running" }),
      part(undefined, { state: "failed" }),
      part(plan, { name: "share_file" }),
      part({ ...plan, version: "1" }),
      part("Plan"),
    ])
      expect(documentsIn([nothing])).toEqual([]);
  });

  it("stands under the reply, with its title and its version, and opens", async () => {
    hubHas({ d1: ["one", "two"] });
    const message = {
      ...{ id: "m1", role: "assistant" },
      parts: [part({ id: "d1", title: "Title d1", version: 2 })],
    } as unknown as EveMessage;
    const nothing = {
      ...{ onTurnOn: noop, onOurCloud: noop, onDraft: noop, onAttach: noop, onRemove: noop },
      ...{ onSend: noop, onRetry: noop, onStop: noop, onSignOut: noop, onNew: noop },
      ...{ held: [], off: false, mascot: false, working: false, canStop: false, resuming: false },
      ...{ prompts: [], answers: {}, draft: "", files: [], onAnswer: noop },
    };
    await open(<ChatView name="Pluto" messages={[message]} {...nothing} />);
    expect(document.querySelector(".message-cards .doc-row")?.textContent).toBe(
      "Title d1 A document, version 2",
    );
    await openCard("two");
    expect(panel).toMatchObject({ open: true, view: "files" });
  });

  it("brings what the agent changes to the panel at once, once for all cards that come together", async () => {
    const hub = hubHas({ d1: ["first draft"] });
    await open(<Chat first={card()} />);
    await openCard("first draft");
    hub.kept.d1.push("second draft");
    await act(async () => show(card("d1", 2)));
    await shows("second draft");
    expect(statuses()).toContain("Showing Version 2.");

    await press("button", "All documents");
    await shows("Version 2 · ");
    await settle();
    hub.asked.length = 0;
    hub.kept.d2 = ["another"];
    // An old chat opens, with all of its cards.
    await act(async () => show(Array.from({ length: 30 }, (_, n) => card(`d${n + 2}`))));
    const rows = () => document.querySelectorAll(".doc-panel li").length;
    for (let n = 0; n < 40 && rows() < 2; n++) await settle();
    expect(rows()).toBe(2);
    expect(hub.asked).toEqual(["documents"]);
  });
});

describe("an open one", () => {
  it("has its title at once, then the text, by the same rules as a reply", async () => {
    const body = [
      "# Hotels\n\n**Alma** is best, see [its page](https://example.com/alma).",
      "| Night | Price |\n| --- | --- |\n| Mon | 140 |\n\n- [ ] Ring them",
      "```js\nlet a = 1;\n```",
      '<script>alert(1)</script> <img src=x onerror="alert(1)"> [js](javascript:alert(1)) [in](/inbox)',
      "![a picture](https://example.com/seen.png)",
    ].join("\n\n");
    const hub = hubHas({ d1: [body] });
    const slow = later();
    hub.answer = () => slow.promise;
    await open(card());
    await click(".doc-row");
    expect(heading()?.textContent).toBe("Title d1");
    expect(document.activeElement).toBe(place());
    expect(place()?.getAttribute("aria-label")).toBe("Title d1");
    expect(page()).toContain("Loading");
    await slow.come(hub.usual("documents/d1"));
    await shows("Alma is best");
    const reply = await draw(<AgentText text={body} />);
    const shown = document.querySelector(".doc-body");
    expect(shown?.innerHTML).toBe(reply.innerHTML);
    expect(shown?.querySelector("table, li, pre")).not.toBeNull();
    expect(shown?.querySelector("script, img, [href^=javascript], [href='/inbox']")).toBeNull();
  });

  it("keeps the words of a table whole, as a reply does, and lets a wide one scroll", async () => {
    const styles = document.createElement("style");
    styles.textContent = ["chat", "jobs"]
      .map((name) => readFileSync(`src/styles/${name}.css`, "utf8"))
      .join("\n");
    document.head.append(styles);
    onTestFinished(() => styles.remove());
    const wide = "| Nightly | Cancellation |\n| --- | --- |\n| 140 | Free |";
    hubHas({ d1: [wide] });
    await open([
      card(),
      <div key="reply" className="message-body">
        <AgentText text={wide} />
      </div>,
    ]);
    await openCard("NightlyCancellation");
    const tables = [...document.querySelectorAll(":is(.message-body, .doc-body) table")];
    expect(tables).toHaveLength(2);
    // `anywhere`, which both are in, lets a column be as narrow as one letter.
    for (const table of tables) {
      expect(getComputedStyle(table).overflowWrap).toBe("normal");
      const around = [table, table.parentElement as Element];
      expect(around.map((el) => getComputedStyle(el).overflowX)).toContain("auto");
    }
  });

  it("is read again by the minute and when the person is back, and not once it is closed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const hub = hubHas({ d1: ["one"] });
    await open(card());
    await openCard("one");
    hub.kept.d1.push("two");
    await act(async () => void vi.advanceTimersByTime(60_000));
    await shows("two");
    hub.kept.d1.push("three");
    await backInFront();
    await shows("three");
    await press("button", "Close");
    hub.asked.length = 0;
    await act(async () => void vi.advanceTimersByTime(600_000));
    await backInFront();
    expect(hub.asked).toEqual([]);
  });

  it("is drawn again only when its text has changed", async () => {
    const hub = hubHas({ d1: ["See [this](https://example.com)."] });
    await open(card());
    await openCard("See this.");
    const link = document.querySelector(".doc-body a");
    await act(async () => panel.setDoing("working", true));
    await backInFront();
    await settle();
    expect(hub.asked).toHaveLength(2);
    expect(document.querySelector(".doc-body a")).toBe(link);
  });

  it("never goes back to an older text because its answer was slow", async () => {
    const hub = hubHas({ d1: ["one"] });
    // Changed while the first answer is on its way.
    const first = later();
    const one = hub.usual("documents/d1");
    hub.answer = () => first.promise;
    await open(card());
    await click(".doc-row");
    hub.kept.d1.push("two");
    hub.answer = hub.usual;
    await backInFront();
    await settle();
    await first.come(one);
    await shows("two");

    const slow = later();
    const two = await hub.usual("documents/d1");
    hub.answer = () => slow.promise;
    await backInFront();
    hub.kept.d1.push("three");
    hub.answer = hub.usual;
    await backInFront();
    await shows("three");
    await slow.come(two.clone());
    await settle();
    expect(text()).toBe("three");
    hub.answer = () => two.clone();
    await backInFront();
    await settle();
    expect(text()).toBe("three");
  });

  it("gives way to another: neither its slow answer nor its older version stays", async () => {
    const hub = hubHas({ d1: ["one of d1", "two of d1"], d2: ["the other"] });
    await open([card("d1", 2), card("d2")]);
    await openCard("two of d1");
    await pick("Version 1");
    await shows("one of d1");
    await click(".doc-row", 1);
    await shows("the other");
    expect(heading()?.textContent).toBe("Title d2");
    expect(text()).toBe("the other");
    const slow = later();
    hub.answer = (path) => (path === "documents/d1" ? slow.promise : hub.usual(path));
    await click(".doc-row", 0);
    await click(".doc-row", 1);
    await shows("the other");
    await slow.come(hub.usual("documents/d1"));
    await settle();
    expect(text()).toBe("the other");
  });

  it("comes back by itself when the hub was away, and so does the list", async () => {
    const hub = hubHas({ d1: ["one"] });
    hub.answer = () => no(503);
    await open(card());
    await openCard("Cannot reach the hub.");
    hub.answer = hub.usual;
    await backInFront();
    await shows("one");
    hub.answer = () => no(503);
    await press("button", "All documents");
    await shows("Cannot reach the hub.");
    hub.answer = hub.usual;
    await backInFront();
    await shows("Version 1 · ");
  });

  it("takes an empty answer, as from a proxy, for a hub that is away", async () => {
    const hub = hubHas({ d1: ["one", "two"] });
    await open(card("d1", 2));
    await openCard("two");
    hub.answer = () => new Response(null);
    await pick("Version 1");
    await shows("Could not load Version 1.");
    expect(document.querySelector("[aria-busy], .waiting")).toBeNull();
    await openCard("Cannot reach the hub.");
    await press("button", "All documents");
    await shows("Cannot reach the hub.");
    hub.answer = hub.usual;
    await backInFront();
    await shows("Version 2 · ");
    hub.answer = () => new Response(null);
    await backInFront();
    await settle();
    expect(page()).toContain("Version 2 · ");
  });

  it("says that it is not available on an older hub, and keeps a text that is open", async () => {
    const hub = hubHas({ d1: ["one"] });
    await open(card());
    await openCard("one");
    hub.answer = () => no(404);
    await backInFront();
    await settle();
    expect(text()).toBe("one");
    await openCard("Not available.");
    await press("button", "All documents");
    await shows("Not available.");
  });
});

describe("its versions", () => {
  const three = () => hubHas({ d1: ["one", "two", "three"] });

  it("shows the one that is picked until the person goes back, also when a newer one comes", async () => {
    const hub = three();
    await open(card("d1", 3));
    await openCard("three");
    const line = document.querySelector(".doc-panel [role=status]");
    expect(line?.textContent).toBe("Showing Version 3.");
    await pick("Version 1");
    await shows("Viewing Version 1 of 3.");
    expect(text()).toBe("one");
    // A screen reader reads out what changes in a line, not a line that comes.
    expect(line?.textContent).toBe("Showing Version 1.");
    hub.kept.d1.push("four");
    await backInFront();
    await shows("Viewing Version 1 of 4.");
    expect(text()).toBe("one");
    await press("button", "Version 1 of 4. Switch version");
    await settle();
    const rows = [...document.querySelectorAll("[role=menuitemradio]")];
    expect(rows.map((row) => row.textContent?.slice(0, 9))).toEqual(
      [4, 3, 2, 1].map((n) => `Version ${n}`),
    );
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
      "false",
      "true",
    ]);
    await key(document.activeElement as Element, "Escape");
    // Open on its card is for the newest.
    await openCard("four");
    expect(text()).toBe("four");
  });

  it("does not go back to one that comes after the person left it", async () => {
    const hub = three();
    const slow = later();
    hub.answer = (path) => (path.endsWith("=1") ? slow.promise : hub.usual(path));
    await open(card("d1", 3));
    await openCard("three");
    await pick("Version 2");
    await shows("two");
    await pick("Version 1");
    const button = named("button", "Version 2 of 3. Switch version");
    expect(button?.getAttribute("aria-busy")).toBe("true");
    // With the mouse too, while it is on its way.
    await pick("Version 3");
    expect(text()).toBe("three");
    await slow.come(hub.usual("documents/d1?version=1"));
    await settle();
    expect(text()).toBe("three");
    expect(button?.getAttribute("aria-busy")).toBeNull();
  });

  it("says when one does not load, and when it is no longer kept, and leaves what was there", async () => {
    const hub = three();
    await open(card("d1", 3));
    await openCard("three");
    hub.answer = () => no(503);
    await pick("Version 2");
    await shows("Could not load Version 2.");
    expect(text()).toBe("three");
    hub.answer = hub.usual;
    named("button", "Try again")?.focus();
    await press("button", "Try again");
    await shows("two");
    expect(page()).not.toContain("Could not load");
    expect(document.activeElement).toBe(place());
    hub.answer = () => no(404, "document_not_found");
    await pick("Version 1");
    await shows("Version 1 is no longer available.");
    expect(named("button", "Try again")).toBeUndefined();
    expect(text()).toBe("two");
  });

  it("goes by keyboard: Escape closes the menu alone, and View latest keeps the keyboard here", async () => {
    three();
    await open(card("d1", 3));
    await openCard("three");
    const button = named("button", "Version 3. Switch version") as HTMLElement;
    button.focus();
    await key(button, "ArrowDown");
    await settle();
    expect(document.activeElement?.textContent).toMatch(/^Version 3/);
    await key(document.activeElement as Element, "Escape");
    await settle();
    expect(named("menu", "Document versions")).toBeUndefined();
    expect(panel.view).toBe("files");
    expect(document.activeElement).toBe(button);
    await pick("Version 1");
    await shows("Viewing Version 1 of 3.");
    named("button", "View latest")?.focus();
    await press("button", "View latest");
    expect(text()).toBe("three");
    expect(document.activeElement).toBe(place());
  });
});

describe("Copy and Download", () => {
  it("copy the text that is shown, and say so", async () => {
    hubHas({ d1: ["# one", "# two"] });
    const writeText = vi.fn(async (_: string) => {});
    vi.spyOn(navigator, "clipboard", "get").mockReturnValue({ writeText } as unknown as Clipboard);
    await open(card("d1", 2));
    await openCard("two");
    await pick("Version 1");
    await shows("Viewing Version 1");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    await press("button", "Copy");
    expect(writeText).toHaveBeenCalledWith("# one");
    expect(named("button", "Copied")).toBeDefined();
    expect(statuses()).toContain("Copied to clipboard.");
    writeText.mockRejectedValueOnce(new Error("no"));
    await press("button", "Copied");
    const wait = () => act(async () => void vi.advanceTimersByTime(3000));
    await wait();
    expect(document.querySelector("[role=alert]")?.textContent).toBe("Could not copy.");
    await press("button", "Copy");
    expect(named("button", "Copied")).toBeDefined();
    await wait();
    expect(named("button", "Copy")).toBeDefined();
  });

  it.each([
    ["Three hotels in Lisbon", "Three hotels in Lisbon.md"],
    ["東京 / 大阪: 2027", "東京 大阪: 2027.md"],
    ["../../etc\u0000/passwd", "etc passwd.md"],
    [".env", "env.md"],
    ["\u202e.in\u200bvoice", "invoice.md"],
    ["/ ..", "document.md"],
    // A Mac takes 255 bytes.
    ["😀".repeat(120), `${"😀".repeat(60)}.md`],
    [`${"a".repeat(59)} cut here`, `${"a".repeat(59)}.md`],
  ])("save %j as %j", async (title, name) => {
    hubHas({ d1: ["# one", "# two"] });
    const saved: string[] = [];
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:it";
    });
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(`${this.href} ${this.download}`);
    });
    await open(card("d1", 2, title));
    await openCard("two");
    await pick("Version 1");
    await shows("Viewing Version 1");
    await press("button", "Download");
    expect(saved).toEqual([`blob:it ${name}`]);
    expect(await blobs[0].text()).toBe("# one");
    // The browser may begin to read it only after the click.
    expect(revoke).not.toHaveBeenCalled();
  });
});

describe("closing them", () => {
  const ways = {
    Close: () => press("button", "Close"),
    Escape: () => key(document.activeElement as Element, "Escape"),
  };
  const kept = () => JSON.parse(localStorage.getItem("oryxa.panel:u1") ?? "{}").open;

  it.each([
    ["Close", "chats"],
    ["Escape", "chats"],
    ["Close", "times"],
    ["Escape", undefined],
    ["Close", undefined],
  ] as const)("%s goes back to the tool that was open: %s", async (way, view) => {
    hubHas({ d1: ["one"] });
    await open(card());
    if (view) await act(async () => panel.show(view));
    const button = document.querySelector(".doc-row") as HTMLElement;
    button.focus();
    let toolWas: string | undefined;
    button.addEventListener("focus", () => {
      toolWas = document.querySelector<HTMLElement>(".app")?.dataset.tool;
    });
    for (const from of ["it", "the list"]) {
      await openCard("one");
      // For the next visit nothing has changed.
      expect(!!kept(), from).toBe(!!view);
      if (from === "the list") {
        await press("button", "All documents");
        await shows("Version 1 · ");
      }
      await ways[way]();
      expect([panel.open, panel.open && panel.view], from).toEqual([!!view, view ?? false]);
      expect(!!kept(), from).toBe(!!view);
      expect(document.activeElement, from).toBe(button);
      // A small window hides the chat, and takes no focus there, until the tool is gone.
      expect(toolWas, from).toBe(view);
    }
  });

  it("goes back to the tool that was left for them last, with the keyboard on its button", async () => {
    hubHas({ d1: ["one"] });
    await open(card());
    await openCard("one");
    await switchTo("Chats");
    await switchTo("Files");
    // The one they were reading.
    await shows("one");
    named("button", "Close")?.focus();
    await press("button", "Close");
    expect(panel).toMatchObject({ open: true, view: "chats" });
    expect(document.activeElement).toBe(named("button", "Chats"));
    // Closed is closed: the next time begins with the list.
    await switchTo("Files");
    await shows("Version 1 · ");
  });

  it("keeps nothing of them for the next visit, only the tool that was opened by hand", async () => {
    hubHas({ d1: ["one"] });
    await open(card());
    await openCard("one");
    expect(!!kept()).toBe(false);
    await switchTo("Chats");
    await openCard("one");
    await press("button", "Close");
    expect(panel).toMatchObject({ open: true, view: "chats" });
    expect(JSON.parse(localStorage.getItem("oryxa.panel:u1") ?? "")).toMatchObject({
      ...{ open: true, view: "chats" },
    });
  });

  it("takes the key, so that nothing else goes by it too", async () => {
    hubHas({ d1: ["one"] });
    await open(card());
    await openCard("one");
    const pressed = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => heading()?.dispatchEvent(pressed));
    expect(pressed.defaultPrevented).toBe(true);
  });
});

describe("the list", () => {
  it("has them all, opens one, and has the keyboard on its row after", async () => {
    const hub = hubHas({ d1: ["one", "two"], d2: ["other"] });
    await open(null);
    await switchTo("Files");
    await shows("Title d2");
    const rows = () => [...document.querySelectorAll<HTMLElement>(".doc-panel li button")];
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Title d1Version 2 · 31 Dec/),
      expect.stringMatching(/^Title d2Version 1 · 31 Dec/),
    ]);
    rows()[1].focus();
    await act(async () => rows()[1].click());
    await shows("other");
    expect(document.activeElement).toBe(place());
    const slow = later();
    hub.answer = () => slow.promise;
    named("button", "All documents")?.focus();
    await press("button", "All documents");
    expect(document.activeElement).toBe(place());
    await slow.come(hub.usual("documents"));
    await settle();
    expect(document.activeElement).toBe(rows()[1]);
  });

  it("leaves the keyboard where the person has gone meanwhile", async () => {
    const hub = hubHas({ d1: ["one"] });
    await open([card(), <input key="box" />]);
    await openCard("one");
    const slow = later();
    hub.answer = () => slow.promise;
    await press("button", "All documents");
    const box = document.querySelector("input");
    box?.focus();
    await slow.come(hub.usual("documents"));
    await shows("Version 1 · ");
    expect(document.activeElement).toBe(box);
  });

  it("stays as it was read last when an earlier answer is slow", async () => {
    const hub = hubHas({ d1: ["one"] });
    await open(null);
    await switchTo("Files");
    await shows("Title d1");
    const slow = later();
    const before = await hub.usual("documents");
    hub.answer = () => slow.promise;
    await backInFront();
    hub.kept.d2 = ["two"];
    hub.answer = hub.usual;
    await backInFront();
    await shows("Title d2");
    await slow.come(before);
    await settle();
    expect(page()).toContain("Title d2");
  });

  it("is read again by the minute, and says when there are none", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const hub = hubHas({});
    await open(null);
    await switchTo("Files");
    await shows("No documents yet");
    hub.kept.d1 = ["one"];
    await act(async () => void vi.advanceTimersByTime(60_000));
    await shows("Title d1");
  });
});
