// @vitest-environment happy-dom
// What the agent did in a chat, one row for each step: its words, where and when, and what each opens.
import type { EveMessage } from "eve/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import type { ThisMac } from "./data/this-mac.ts";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { type Did, StepList, stepsIn } from "./steps.tsx";
import { draw, named, press } from "./test-kit.tsx";

const call = (name: string, input: object = {}, output: object | null = {}, more: object = {}) => ({
  ...{ type: "tool", callId: `${name} ${JSON.stringify(input)}`, name, label: `Did ${name}` },
  ...{ state: output ? "completed" : "running", input, output: output ?? undefined },
  ...more,
});
const message = (id: string, ...parts: object[]) =>
  ({ id, role: "assistant", parts }) as unknown as EveMessage;
const steps = (...parts: object[]) =>
  stepsIn([{ messages: [message("m1", ...parts)] }], { agent: "Atlas", isLive: () => true });
const words = ({ name, where }: Did) => [name, where];

const read = (host: string, browser: string) =>
  call("browser_open", { url: `https://${host}/x` }, { browser, url: `https://www.${host}/x` });
const tickets = [
  { label: "Hold Deskhouse", ticket: { big: "Deskhouse", price: "₹9,500" } },
  { label: "Not yet" },
];
const asked = (answer: string) =>
  call("ask_question", { question: "Which room?\nBoth are free.", options: tickets }, { answer });

describe("the words of a step", () => {
  it.each<[part: ReturnType<typeof call>, name: string, where: string | undefined]>([
    [call("web_search", { query: "tea" }, { results: [] }), "Searched “tea”", "Web search"],
    [
      call("web_search", { query: "tea" }, { results: [{ title: "T", url: "https://t.com" }] }),
      "Searched “tea”",
      "Web search, 1 result",
    ],
    [read("deskhouse.example", "mac"), "Read deskhouse.example", "Browser on this Mac"],
    [read("deskhouse.example", "vm_1"), "Read deskhouse.example", "Browser on the cloud computer"],
    [
      call("read_page", { url: "https://a.com" }, { url: "https://a.com", title: "A" }),
      "Read a.com",
      "Web page",
    ],
    [call("bash", { command: "ls\npwd" }, { exitCode: 0 }), "ls …", "Terminal"],
    [call("bash", { command: "ls" }, { exitCode: 2 }), "ls", "Terminal, ended with error 2"],
    [call("share_file", {}, { path: "/w/a.pdf", name: "a.pdf" }), "Made a.pdf", "Files"],
    [
      call("document", {}, { id: "d1", title: "Plan" }, { label: "Changed a document" }),
      "Wrote Plan",
      "Files",
    ],
    [
      call("document", {}, { id: "d1", title: "Plan" }, { label: "Read a document" }),
      "Read Plan",
      "Files",
    ],
    [
      call("skill", { name: "weekly-report" }, { skill: "weekly-report", text: "…" }),
      "Read the skill weekly-report",
      "Skills",
    ],
    [call("gmail__GMAIL_FETCH_EMAILS"), "Searched your Gmail", "Gmail"],
    [
      call("team", { action: "who" }, { people: [] }, { label: "Looked at your team" }),
      "Looked at your team",
      "Your team",
    ],
    [call("mac_command", { text: "pnpm test" }), "pnpm test", "Terminal on this Mac"],
    // One that a newer hub has and this page does not know.
    [call("brew_tea"), "Did brew_tea", undefined],
    [asked("Hold Deskhouse"), "You said yes to Deskhouse", "₹9,500"],
    [asked("Not yet"), "You said “Not yet”", "Which room?"],
    [asked("You decide."), "You left it to Atlas", "Which room?"],
  ])("%#", (part, name, where) => {
    expect(steps(part).map(words)).toEqual([[name, where]]);
  });

  it("one that did not work says why, and one that was refused by whom", () => {
    const failed = { state: "failed", error: { message: "longer than 10 s" } };
    const [slow] = steps(call("browser_open", { url: "https://a.com" }, null, failed));
    expect(words(slow)).toEqual(["Couldn’t open a.com", "It took too long to answer"]);
    expect([slow.tone, slow.mark, slow.opens]).toEqual(["bad", { icon: "alert" }, undefined]);
    const no = { state: "rejected", interaction: { outcome: "declined" } };
    expect(steps(call("bash", { command: "rm x" }, null, no)).map(words)).toEqual([
      ["rm x", "Terminal, you said no"],
    ]);
  });

  it("a yes stands before what it was for, at the time it was given", () => {
    const yes = { interaction: { outcome: "accepted" } };
    const sent = call("gmail__GMAIL_SEND_EMAIL", {}, {}, yes);
    const all = stepsIn(
      [
        {
          messages: [message("m1", sent)],
          timeOf: () => ({ startedAt: "2026-12-31T10:46:00Z", endedAt: "2026-12-31T10:47:00Z" }),
        },
      ],
      { agent: "Atlas", isLive: () => false },
    );
    expect(all.map(({ name, mark, at }) => [name, mark === "you", at])).toEqual([
      ["You said yes", true, "2026-12-31T10:46:00Z"],
      ["Sent an email", false, "2026-12-31T10:47:00Z"],
    ]);
    expect(new Set(all.map(({ id }) => id)).size).toBe(2);
  });

  it("knows what was done on the cloud computer, and what shows it", () => {
    const all = steps(
      read("a.com", "vm_1"),
      call("bash", { command: "ls" }),
      call("share_file", {}, { path: "/w/a.pdf", name: "a.pdf" }),
      read("b.com", "mac"),
      call("web_search", { query: "x" }, { results: [] }),
    );
    expect(all.map(({ isThere }) => isThere)).toEqual([true, true, true, false, false]);
    expect(all.map(({ opens }) => opens)).toEqual([
      ...["computer", "computer", { file: "/w/a.pdf" }],
      ...[{ url: "https://www.b.com/x" }, undefined],
    ]);
    expect(all[0].mark).toEqual({ letter: "A" });
  });

  it("takes a page that is only opening for the Mac app's own, where that has a Browser", () => {
    const opening = call("browser_open", { url: "https://a.com" }, null);
    expect(steps(opening)[0]).toMatchObject({ tone: "live", isThere: true });
    window.thisMac = { browser: {} } as unknown as ThisMac;
    expect(steps(opening)[0]).toMatchObject({ isThere: false, opens: undefined });
    delete window.thisMac;
  });

  it("copes with calls of another shape", () => {
    for (const odd of [null, "x", [], { url: 7, results: {}, name: {} }])
      for (const name of ["web_search", "browser_open", "share_file", "document", "ask_question"])
        expect(steps({ ...call(name), input: odd, output: odd })).toHaveLength(1);
  });
});

let panel!: Panel;
function Seen() {
  panel = usePanel();
  return null;
}

describe("the rows", () => {
  const show = (all: readonly Did[], more: Partial<Parameters<typeof StepList>[0]> = {}) =>
    draw(
      <AgentsProvider>
        <PanelProvider you="Riya">
          <StepList all={all} label="What Atlas did" opens {...more} />
          <Seen />
        </PanelProvider>
      </AgentsProvider>,
    );
  const did = (id: string, more: Partial<Did> = {}): Did => ({
    ...{ id, of: "m1", name: id, mark: { icon: "page" }, isThere: false },
    ...more,
  });
  const scrolled: (string | undefined)[] = [];
  beforeEach(() => {
    scrolled.length = 0;
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push((this as HTMLElement).dataset.of);
    });
  });
  afterEach(() => {
    delete window.thisMac;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("have the time, the day where that is another one, and Now for what runs", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-31T12:00:00") });
    const page = await show([
      did("a", { at: "2026-12-30T09:05:00" }),
      did("b", { at: "2026-12-31T09:12:00" }),
      did("c", { at: "2026-12-31T09:13:00", tone: "live" }),
    ]);
    vi.useRealTimers();
    expect([...page.querySelectorAll("h3")].map((el) => el.textContent)).toEqual([
      ...["30 Dec", "Today"],
    ]);
    expect([...page.querySelectorAll(".step-at")].map((el) => el.textContent)).toEqual([
      ...["09:05", "09:12", "Now"],
    ]);
  });

  it("begin at the reply that was asked for, else at the newest", async () => {
    const all = [did("a"), did("b", { of: "m2" }), did("c", { of: "m2" }), did("d", { of: "m3" })];
    await show(all);
    expect(scrolled).toEqual(["m3"]);
    scrolled.length = 0;
    await show(all, { begins: { at: "m2" } });
    expect(scrolled).toEqual(["m2"]);
  });

  it("lead to the page, the file, the document or the computer that they are about", async () => {
    const open = vi.fn(async (_: string) => true);
    window.thisMac = { browser: { open } } as unknown as ThisMac;
    await show([
      did("page", { opens: { url: "https://a.com/" } }),
      did("file", { opens: { file: "/w/a.pdf" } }),
      did("doc", { opens: { doc: { id: "d1", title: "Plan" } } }),
      did("computer", { opens: "computer" }),
      did("none"),
    ]);
    expect(named("button", "See it: none")).toBeUndefined();
    await press("button", "See it: page");
    expect(open).toHaveBeenCalledWith("https://a.com/");
    expect(panel).toMatchObject({ open: true, view: "browser" });
    await press("button", "See it: file");
    expect(panel).toMatchObject({ view: "files", begins: { at: "/w/a.pdf" } });
    await press("button", "See it: doc");
    expect(panel).toMatchObject({ view: "files", document: { id: "d1" } });
    await press("button", "See it: computer");
    expect(panel).toMatchObject({ view: "computer" });
  });

  it("open to what a search found, as links, and to what was changed", async () => {
    const results = [
      { title: "Tea", site: "tea.com", href: "https://tea.com/" },
      { title: "Odd", site: "", href: undefined },
    ];
    const page = await show([
      did("search", { results }),
      did("profile", { changes: [{ label: "Name", was: "Ada", now: "Ada L" }] }),
    ]);
    expect(page.querySelector("a")).toBeNull();
    await press("button", "Show what it found");
    expect(page.querySelector("a")?.getAttribute("href")).toBe("https://tea.com/");
    expect(page.textContent).toContain("Odd");
    await press("button", "Hide what it found");
    expect(page.querySelector("a")).toBeNull();
    await press("button", "Show what changed");
    expect(page.querySelector("dd")?.textContent).toContain("Ada L");
  });
});
