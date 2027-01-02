// @vitest-environment happy-dom
// The row of a reply's tool calls: its words, its steps and its links.
import { describe, expect, it, vi } from "vitest";
import { APPS } from "../../agent/lib/apps.ts";
import { isAppId } from "./data/connections.ts";
import { draw, press, render } from "./test-kit.tsx";
import {
  actLabel,
  describeAppTool,
  isThere,
  profileChanges,
  toolRow as rowOf,
  StepBeside,
  ToolRow,
  ToolSteps,
} from "./tool-row.tsx";

/** With the marks that it draws, each kind once. */
const toolRow = (...about: Parameters<typeof rowOf>) => {
  const row = rowOf(...about);
  return row && { ...row, marks: [...new Set(row.steps.map(({ icon }) => icon))] };
};

describe("tool row", () => {
  type Part = Parameters<typeof rowOf>[0][number];
  const call = (part: Record<string, unknown>) =>
    ({ type: "tool", stepIndex: 0, kind: "tool", ...part }) as unknown as Part;
  const search = (id: string, query: string, results: { title: string; url: string }[] = []) =>
    call({
      callId: id,
      name: "web_search",
      label: `Searched the web for “${query}”`,
      state: "completed",
      input: { query },
      output: { results: results.map((r) => ({ ...r, snippet: "" })) },
    });
  const page = (
    id: string,
    url: string,
    state = "completed",
    label = "Read Hetzner Cloud prices",
  ) =>
    call({
      callId: id,
      name: "read_page",
      label,
      state,
      input: { url },
      output: state === "completed" ? { url, title: "Hetzner Cloud prices", text: "" } : undefined,
    });
  const profile = (state: string, label: string, outcome?: string) =>
    call({
      callId: "p",
      name: "change_profile",
      label,
      state,
      input: { name: "Shubham" },
      interaction: outcome && { status: "settled", outcome },
    });
  const says = (parts: readonly Part[], live = false) => toolRow(parts, live)?.says;

  it("marks the step whose page, or whose work on the computer, is open beside the chat", async () => {
    const bash = call({
      callId: "b",
      name: "bash",
      label: "Ran ls",
      state: "completed",
      input: {},
    });
    const row = rowOf(
      [page("a", "https://a.example/"), page("c", "https://c.example/"), bash],
      false,
    );
    if (!row) throw new Error("no row");
    expect(row.steps.map(isThere)).toEqual([false, false, true]);
    for (const [beside, marks] of [
      [undefined, []],
      ["https://c.example/", [1]],
      ["b", [2]],
    ] as const) {
      const at = await draw(
        <StepBeside value={beside}>
          <ToolRow row={row} />
        </StepBeside>,
      );
      const beads = [...at.querySelectorAll(".tool-bead")];
      expect(beads.flatMap((bead, i) => (bead.matches("[data-beside]") ? i : []))).toEqual(marks);
    }
  });

  it("folds finished calls into one sentence of counts", () => {
    const hetzner = "https://www.hetzner.com/cloud";
    expect(says([search("a", "x"), search("b", "y"), page("c", hetzner)])).toBe(
      "Searched the web twice and read 1 page",
    );
    const many = [search("a", "x"), search("b", "y"), search("c", "z"), page("d", hetzner)];
    expect(says([...many, page("e", hetzner)])).toBe("Searched the web 3 times and read 2 pages");
    const once = toolRow([search("a", "x")], false);
    expect(once).toMatchObject({ says: "Searched the web", live: false, marks: ["search"] });
  });

  it("shows the words it saved to memory", () => {
    const save = (state: string) =>
      call({
        callId: "m",
        name: "person__remember",
        label: state === "completed" ? "Saved to memory" : "Saving to memory",
        state,
        input: { text: "Flies from Pune" },
      });
    expect(toolRow([save("completed")], false)).toMatchObject({
      says: "Saved to memory: “Flies from Pune”",
      changes: [{ label: "Saved", now: "Flies from Pune" }],
      openable: true,
    });
    expect(says([search("a", "x"), save("completed")])).toBe(
      "Searched, and saved to memory: “Flies from Pune”",
    );
    // Nothing is said to be saved that was not.
    expect(says([save("failed")])).not.toContain("Pune");
  });

  it("speaks the running call's own words while live, and counts the steps", () => {
    const reading = page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com");
    expect(toolRow([reading], true)).toMatchObject({ says: "Reading ovhcloud.com", live: true });
    // Alone, there is nothing to count and nothing to open.
    expect(toolRow([reading], true)).toMatchObject({ tail: undefined, openable: false });
    expect(toolRow([reading, search("a", "x"), reading], true)).toMatchObject({
      says: "Reading ovhcloud.com",
      tail: "Step 3",
      marks: ["page", "search"],
      // The ring turns on the last: what runs now.
      steps: [{ tone: "live" }, {}, { tone: "live" }],
    });
    const searching = call({
      callId: "s",
      name: "web_search",
      label: "Searching the web for “x”",
      state: "running",
      input: { query: "x" },
    });
    expect(says([searching], true)).toBe("Searching for “x”");
  });

  it("says what didn't load, and why, in grey", () => {
    const failed = (message: string) =>
      call({
        ...page("c", "https://scaleway.com/en", "failed", "Reading scaleway.com"),
        error: { name: "Error", code: "tool", message },
      });
    // Nothing worked: the row names it.
    expect(toolRow([failed("The page answered with status 503.")], false)).toMatchObject({
      says: "Couldn’t read scaleway.com",
      tail: "It didn’t load",
      marks: ["alert"],
    });
    const some = toolRow(
      [search("a", "x"), failed("The page took longer than 10 seconds.")],
      false,
    );
    expect(some?.says).toBe("Searched, but the site did not open");
    expect(some?.steps[1]).toMatchObject({
      text: "Couldn’t read scaleway.com",
      meta: "It took too long to answer",
      tone: "bad",
    });
    // It found something, and what that is could not be read.
    const found = search("a", "x", [{ title: "Scaleway", url: "https://scaleway.com" }]);
    expect(says([found, failed("The page answered with status 503.")])).toBe(
      "Found it, but the site did not open",
    );
    const lost = call({ callId: "s", name: "web_search", label: "Searching", state: "failed" });
    expect(toolRow([lost], false)).toMatchObject({
      says: "Couldn’t search the web",
      tail: "No answer from the search service",
    });
    const sync = call({ callId: "y", name: "sync", label: "Syncing", state: "failed" });
    expect(says([search("a", "x"), sync])).toBe("Searched the web, but 1 failed");
  });

  it("names a page it couldn't read, or says a page when its address isn't one", () => {
    const failed = (url: string) =>
      toolRow([page("c", url, "failed", "Reading a page")], false)?.steps[0]?.text;
    expect(failed("https://www.scaleway.com/en")).toBe("Couldn’t read scaleway.com");
    expect(failed("hetzner.com/cloud")).toBe("Couldn’t read a page");
  });

  it("says it was stopped when a call never finished, and by whom", () => {
    const running = page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com");
    const calls = [search("a", "x"), running];
    expect(toolRow(calls, false)).toMatchObject({ says: "Stopped", tail: "Searched the web" });
    expect(toolRow(calls, false, { byYou: true })?.says).toBe("You stopped it");
    expect(toolRow(calls, false, { byYou: true, switchedTo: "Codex" })?.says).toBe(
      "Stopped. You switched to Codex",
    );
    expect(toolRow(calls, false)?.steps[1]).toMatchObject({
      text: "Stopped while reading ovhcloud.com",
      icon: "stop",
      tone: "bad",
    });
    const cancelled = page("c", "https://ovhcloud.com", "cancelled", "Reading ovhcloud.com");
    expect(toolRow([cancelled], true)).toMatchObject({
      says: "Stopped",
      tail: "while reading ovhcloud.com",
      live: false,
    });
  });

  it("leaves what waits for a yes to its card", () => {
    const asks = profile("approval", "Changing your profile");
    expect(toolRow([asks], true)).toBeUndefined();
    expect(says([search("a", "x"), asks], true)).toBe("Searched the web");
    const question = call({ callId: "q", name: "ask_question", label: "Ask", state: "blocked" });
    expect(toolRow([question], true)).toBeUndefined();
  });

  it("says the person's answer once given", () => {
    const yes = toolRow([profile("completed", "Changed your profile", "accepted")], false, {
      endedAt: () => new Date(2026, 0, 2, 13, 40).toISOString(),
    });
    expect(yes).toMatchObject({
      says: "Changed your profile",
      tail: "13:40",
      changes: [{ label: "Name", now: "Shubham" }],
      openable: true,
    });
    const no = profile("rejected", "Changing your profile", "declined");
    expect(toolRow([no], false)).toMatchObject({
      says: "You said no, so nothing changed",
      openable: false,
    });
    expect(toolRow([no], false)?.steps[0]?.meta).toBe("you said no");
    // A no after something did change never says that nothing did.
    const synced = call({
      callId: "y",
      name: "sync",
      label: "Synced accounts",
      state: "completed",
    });
    expect(says([synced, no])).toBe("Synced accounts, then you said no");
    // Refused by a rule, not by the person.
    expect(says([profile("rejected", "Changing your profile")])).toBe(
      "Changing your profile, refused",
    );
  });

  it("says what a question was answered with", () => {
    const asked = (id: string, output: unknown) =>
      call({
        callId: id,
        name: "ask_question",
        label: "Ask question",
        state: "completed",
        input: { question: "Who is it for?" },
        output,
      });
    const customers = asked("a", { status: "answered", answer: "Customers" });
    const row = toolRow([customers], false);
    expect(row).toMatchObject({ says: "You answered 1 question", openable: true });
    expect(row?.steps[0]).toMatchObject({ text: "Who is it for?", meta: "Customers" });
    const decided = toolRow([asked("b", { status: "answered", answer: "You decide." })], false);
    expect(decided).toMatchObject({ says: "You left it to your agent", openable: false });
    expect(says([asked("c", { interrupted: true })])).toBe("Asked you a question");
  });

  it("names other tools by their label, once each", () => {
    const sync = (id: string) =>
      call({ callId: id, name: "sync_accounts", label: "Synced accounts", state: "completed" });
    expect(says([sync("a"), sync("b")])).toBe("Synced accounts");
    expect(says([search("s", "x"), sync("a")])).toBe("Searched, and synced accounts");
  });

  it("lists a search's results by site, and links only http and https", () => {
    const row = toolRow(
      [
        search("a", "x", [
          { title: "Hetzner Cloud prices", url: "https://www.hetzner.com/cloud" },
          { title: "Odd", url: "javascript:alert(1)" },
        ]),
      ],
      false,
    );
    expect(row?.steps[0]).toMatchObject({ text: "“x”", meta: "2 results" });
    expect(row?.steps[0]?.results).toEqual([
      { title: "Hetzner Cloud prices", site: "hetzner.com", href: "https://www.hetzner.com/cloud" },
      { title: "Odd", site: "", href: undefined },
    ]);
    expect(row?.openable).toBe(true);
    // Nothing found: said, with nothing to open.
    expect(toolRow([search("a", "x")], false)).toMatchObject({
      steps: [{ meta: "0 results" }],
      openable: false,
    });
  });

  it("links a page read to its address", () => {
    const row = toolRow([page("c", "https://www.hetzner.com/cloud")], false);
    expect(row).toMatchObject({ says: "Read 1 page", openable: true });
    expect(row?.steps[0]).toMatchObject({
      text: "Hetzner Cloud prices",
      meta: "hetzner.com",
      href: "https://www.hetzner.com/cloud",
    });
    const bad = call({
      ...page("c", "javascript:alert(1)"),
      output: { url: "javascript:alert(1)", title: "Odd" },
    });
    expect(toolRow([bad], false)?.steps[0]?.href).toBeUndefined();
  });

  it("shows no row for a reply without shown calls", () => {
    expect(toolRow([{ type: "text", text: "Hi" }], false)).toBeUndefined();
    const hidden = call({
      callId: "h",
      name: "react",
      label: "React",
      state: "completed",
      hidden: true,
    });
    const control = call({ callId: "w", name: "eve__task_wait", kind: "control", label: "Wait" });
    expect(toolRow([hidden, control], false)).toBeUndefined();
  });

  it("copes with output of another shape", () => {
    const odd = call({
      callId: "a",
      name: "web_search",
      label: "Searched the web",
      state: "completed",
      output: "odd",
    });
    expect(toolRow([odd], false)?.steps[0]).toEqual({
      id: "a",
      icon: "search",
      text: "Searched the web",
      where: "Web search",
    });
  });

  it("draws the row folded, the live words shimmering, and opens to its steps", async () => {
    const calls = [
      search("a", "x", [{ title: "Hetzner Cloud prices", url: "https://www.hetzner.com/cloud" }]),
      page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com"),
    ];
    const row = toolRow(calls, true);
    if (!row) throw new Error("no row");
    const at = await draw(<ToolRow row={row} />);
    const button = at.querySelector("button.tool-row");
    // The marks only repeat the steps, so neither the keyboard nor a screen reader meets them.
    expect(at.querySelector(".tool-beads")?.getAttribute("aria-hidden")).toBe("true");
    expect(at.querySelectorAll(".tool-beads > :not([tabindex='-1'])")).toHaveLength(0);
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(button?.textContent).toBe("Reading ovhcloud.comStep 2");
    expect(at.querySelector(".shimmer")?.textContent).toBe("Reading ovhcloud.com");
    expect(at.querySelector("ol")).toBeNull();
    await press("button", "Reading ovhcloud.comStep 2", at);
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(at.querySelectorAll("ol > li")).toHaveLength(2);
    // A search's results stay folded until they are asked for.
    expect(at.querySelector("a")).toBeNull();
    await press("button", "“x”Web search, 1 result", at);
    expect(at.querySelector("a")?.getAttribute("href")).toBe("https://www.hetzner.com/cloud");
  });

  it("offers Watch beside the row when the browser is not showing", async () => {
    const row = toolRow([search("a", "x")], false);
    if (!row) throw new Error("no row");
    const onWatch = vi.fn();
    const at = await draw(<ToolRow row={row} onWatch={onWatch} />);
    await press("button", "Watch", at);
    expect(onWatch).toHaveBeenCalledOnce();
    expect(await render(<ToolRow row={row} />)).not.toContain("Watch");
  });

  it("folds steps in the browser, and names each when opened", () => {
    const opened = call({
      callId: "o",
      name: "browser_open",
      label: "Opened hetzner.com",
      state: "completed",
      input: { url: "https://www.hetzner.com/cloud" },
      output: { url: "https://www.hetzner.com/cloud", title: "Hetzner Cloud", browser: "01A" },
    });
    const act = (id: string, label: string, state = "completed") =>
      call({ callId: id, name: "browser_act", label, state, input: {}, output: {} });
    // One look, and the row says all of it.
    expect(toolRow([opened], false)).toMatchObject({ says: "Opened hetzner.com", openable: false });
    expect(says([act("a", "Clicked “Compare plans”")])).toBe("Clicked “Compare plans”");
    expect(says([opened, act("a", "Clicked “Compare plans”")])).toBe("Used hetzner.com, 2 steps");
    const several = [
      opened,
      act("a", "Clicked “A”"),
      act("b", "Typed in “B”"),
      act("c", "Clicked “C”"),
    ];
    expect(toolRow(several, false)).toMatchObject({
      says: "Used hetzner.com, 4 steps",
      marks: ["globe", "tap"],
    });
    const acting = { ...act("d", "Clicking “D”", "running"), input: { site: "hetzner.com" } };
    expect(toolRow([...several, acting as Part], true)).toMatchObject({
      says: "Clicking “D”",
      tail: "on hetzner.com",
    });
    expect(toolRow(several, false)?.steps.map((s) => [s.text, s.href])).toEqual([
      ["Opened hetzner.com", "https://www.hetzner.com/cloud"],
      ["Clicked “A”", undefined],
      ["Typed in “B”", undefined],
      ["Clicked “C”", undefined],
    ]);
    // Every word it typed, not only where.
    const typed = call({
      callId: "t",
      name: "browser_act",
      label: "Typed in “Filter”",
      state: "completed",
      input: { site: "hetzner.com", action: "type", name: "Filter", text: "2 vCPU" },
    });
    expect(toolRow([opened, typed], false)?.steps[1]).toMatchObject({
      text: "Typed “2 vCPU” in “Filter”",
      icon: "keys",
    });
    // And every one of several steps it did at once.
    const form = call({
      callId: "f",
      name: "browser_act",
      label: "Typed in “Name” and 3 more steps",
      state: "completed",
      input: {
        ...{ site: "hetzner.com", action: "type", name: "Name", text: "Ada" },
        more: [
          { action: "select", name: "Size", text: "Large" },
          { action: "type", name: "Note", text: "" },
          { action: "click", name: "Next" },
        ],
      },
    });
    expect(toolRow([opened, form], false)?.steps[1]).toMatchObject({
      text: "Typed “Ada” in “Name”, chose “Large” in “Size”, typed in “Note”, clicked “Next”",
      icon: "keys",
    });
    expect(toolRow([{ ...form, output: { undone: 2 } } as Part], false)?.steps[0]).toMatchObject({
      text: "Typed “Ada” in “Name”, chose “Large” in “Size”",
    });
    const refused = call({
      callId: "n",
      name: "browser_act",
      label: "Clicking “Order”",
      state: "rejected",
      interaction: { status: "settled", outcome: "declined" },
    });
    expect(says([opened, refused])).toBe("You said no, so it only looked");
    expect(says([...several, refused])).toBe("Used hetzner.com, 4 steps, then you said no");
    // The person had the page: nothing broke, the agent waited.
    const held = call({
      callId: "h",
      name: "browser_act",
      label: "Clicking “Order”",
      state: "failed",
      input: {},
      error: { name: "PageHeld", message: "The person has the page now." },
    });
    expect(says([opened, held])).toBe("Opened hetzner.com, and waited for you");
    expect(says([held])).toBe("Waited for you");
    expect(toolRow([held], false)?.steps[0]).toMatchObject({
      text: "Clicking “Order”",
      meta: "waited for you",
    });
    // The mouse and the keys, on a page and off it.
    const hand = (callId: string, label: string, input: object, more: object = {}) =>
      call({
        ...{ callId, name: "computer", label, state: "completed", input },
        ...{ output: { browser: "vm_1", on: "hetzner.com" }, ...more },
      });
    const look = hand("k1", "Looked at the screen", { action: "look" });
    const click = hand("k2", "Clicked “Trash”", { action: "click", x: 1, y: 1, what: "Trash" });
    const write = hand("k3", "Typed “the search box”", {
      ...{ action: "type", text: "2 vCPU", what: "the search box", site: "hetzner.com" },
    });
    expect(toolRow([look], false)).toMatchObject({
      says: "Looked at the screen",
      marks: ["screen"],
    });
    expect(says([look, click])).toBe("Used the computer, 2 steps");
    expect(says([opened, look, write])).toBe("Used hetzner.com, 3 steps");
    expect(toolRow([look, click, write], false)?.steps.map((s) => [s.text, s.icon])).toEqual([
      ["Looked at the screen", "screen"],
      ["Clicked “Trash”", "tap"],
      ["Typed “2 vCPU” in “the search box”", "keys"],
    ]);
    expect(
      toolRow([{ ...write, output: undefined, state: "running" } as Part], true),
    ).toMatchObject({
      tail: "on hetzner.com",
    });
    expect(
      says([
        hand("k4", "Clicking", {}, { error: { name: "PageHeld", message: "" }, state: "failed" }),
      ]),
    ).toBe("Waited for you");

    const lost = call({ ...opened, state: "failed", output: undefined });
    expect(toolRow([lost], false)).toMatchObject({
      says: "Couldn’t open hetzner.com",
      tail: "It didn’t load",
    });
  });

  it("formats qualified app tool calls with plain-English verbs and recognizable app icons", () => {
    const appCall = (id: string, name: string, state = "completed", interaction?: object) =>
      call({
        callId: id,
        name,
        label: name,
        state,
        input: {},
        interaction,
      });

    expect(toolRow([appCall("1", "gmail__GMAIL_FETCH_EMAILS")], false)).toMatchObject({
      says: "Searched your Gmail",
      marks: ["mail"],
    });
    expect(toolRow([appCall("2", "notion__NOTION_FETCH_PAGE")], false)).toMatchObject({
      says: "Read a Notion page",
      marks: ["notion"],
    });
    expect(toolRow([appCall("3", "linear__LINEAR_CREATE_LINEAR_ISSUE")], false)).toMatchObject({
      says: "Created an issue in Linear",
      marks: ["linear"],
    });
    expect(
      toolRow(
        [
          appCall("4", "gmail__GMAIL_SEND_EMAIL", "completed", {
            status: "settled",
            outcome: "accepted",
          }),
        ],
        false,
      ),
    ).toMatchObject({
      says: "Sent an email",
      marks: ["check", "mail"],
      steps: [{ text: "You said yes", you: true }, {}],
    });
    expect(
      toolRow([appCall("5", "googlecalendar__GOOGLECALENDAR_LIST_EVENTS")], false),
    ).toMatchObject({
      says: "Checked Google Calendar",
      marks: ["calendar"],
    });
    expect(
      toolRow([appCall("6", "slack__SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL")], false),
    ).toMatchObject({
      says: "Sent a Slack message",
      marks: ["slack"],
    });
    expect(toolRow([appCall("6b", "slack__SLACK_SCHEDULE_MESSAGE")], false)).toMatchObject({
      says: "Scheduled a Slack message",
      marks: ["slack"],
    });
    expect(
      toolRow([appCall("6c", "slack__SLACK_SCHEDULE_MESSAGE", "running")], true),
    ).toMatchObject({
      says: "Scheduling a Slack message",
      live: true,
      marks: ["slack"],
    });
    expect(describeAppTool("slack__SLACK_SCHEDULE_MESSAGE")).toMatchObject({
      ask: "Schedule a Slack message?",
      failed: "Couldn’t schedule a Slack message",
    });

    // Its own logo stands for it, and the sign that it did not work where it didn't.
    const sent = (state?: string) =>
      toolRow([appCall("6d", "slack__SLACK_SCHEDULE_MESSAGE", state)], false)?.steps[0];
    expect([sent()?.app, sent("failed")?.app, sent("failed")?.icon]).toEqual([
      "slack",
      undefined,
      "alert",
    ]);

    // Live, failed, declined and multi-app turns all stay in plain English.
    expect(toolRow([appCall("7", "gmail__GMAIL_FETCH_EMAILS", "running")], true)).toMatchObject({
      says: "Searching your Gmail",
      live: true,
      marks: ["mail"],
    });
    expect(toolRow([appCall("8", "gmail__GMAIL_SEND_EMAIL", "failed")], false)).toMatchObject({
      says: "Couldn’t send an email",
      tail: "It didn’t work",
      marks: ["alert"],
    });
    expect(
      toolRow(
        [
          appCall("9", "gmail__GMAIL_FETCH_EMAILS"),
          appCall("10", "gmail__GMAIL_SEND_EMAIL", "rejected", {
            status: "settled",
            outcome: "declined",
          }),
        ],
        false,
      )?.says,
    ).toBe("You said no, so nothing changed");
    expect(
      toolRow(
        [appCall("11", "gmail__GMAIL_FETCH_EMAILS"), appCall("12", "notion__NOTION_FETCH_PAGE")],
        false,
      ),
    ).toMatchObject({
      says: "Searched your Gmail and read a Notion page",
      marks: ["mail", "notion"],
    });

    // Unknown actions under an app prefix still format cleanly instead of exposing raw names.
    const fallback = describeAppTool("gmail__GMAIL_SET_VACATION_RESPONDER");
    expect(fallback).toMatchObject({
      app: "gmail",
      icon: "mail",
      past: "Updated vacation responder in Gmail",
      present: "Updating vacation responder in Gmail",
      ask: "Set vacation responder in Gmail?",
    });
    expect(describeAppTool("web_search")).toBeUndefined();

    // connect_app shows plain-English status and the app's icon.
    const connect = call({
      callId: "c1",
      name: "connect_app",
      label: "connect_app",
      state: "completed",
      input: { app: "gmail" },
      output: { app: "gmail", name: "Gmail", status: "not_connected" },
    });
    expect(toolRow([connect], false)).toMatchObject({
      says: "Checked Gmail",
      marks: ["mail"],
    });
    expect(
      toolRow([{ ...connect, state: "running", output: undefined } as unknown as Part], true),
    ).toMatchObject({
      says: "Checking Gmail",
      live: true,
      marks: ["mail"],
    });
  });

  it("treats Composio completed calls with successful: false as failed across output shapes", () => {
    const accepted = { status: "settled", outcome: "accepted" };
    const sendWith = (id: string, output: unknown) =>
      call({
        callId: id,
        name: "gmail__GMAIL_SEND_EMAIL",
        label: "gmail__GMAIL_SEND_EMAIL",
        state: "completed",
        input: { recipient_email: "ada@example.com" },
        output,
        interaction: accepted,
      });

    for (const [label, output] of [
      ["plain object", { successful: false, error: "No connected account.", data: {} }],
      ["JSON string", JSON.stringify({ successful: false, error: "Invalid recipient" })],
      [
        "MCP content array",
        [{ type: "text", text: JSON.stringify({ successful: false, error: "Denied" }) }],
      ],
      [
        "MCP result wrapper",
        {
          content: [{ type: "text", text: JSON.stringify({ successful: false, error: "Denied" }) }],
        },
      ],
    ] as const) {
      expect(toolRow([sendWith("f", output)], false), label).toMatchObject({
        says: "Couldn’t send an email",
        tail: "It didn’t work",
        marks: ["check", "alert"],
        openable: false,
      });
    }

    // In a multi-step turn, the failed app call counts as failed rather than claiming success with your yes.
    const readOk = call({
      callId: "r",
      name: "gmail__GMAIL_FETCH_EMAILS",
      label: "gmail__GMAIL_FETCH_EMAILS",
      state: "completed",
      input: {},
      output: { successful: true, data: { messages: [] } },
    });
    const mixed = toolRow([readOk, sendWith("s", { successful: false, error: "Boom" })], false);
    expect(mixed?.says).toBe("Searched your Gmail, but 1 failed");
    expect(mixed?.steps[2]).toMatchObject({
      icon: "alert",
      text: "Couldn’t send an email",
      meta: "It didn’t work",
      tone: "bad",
    });

    // Completed calls with successful: true (or plain text) still report success normally.
    for (const output of [
      { successful: true, data: { id: "m1" } },
      JSON.stringify({ successful: true, data: { id: "m1" } }),
      [{ type: "text", text: JSON.stringify({ successful: true, data: {} }) }],
      "not json",
    ]) {
      expect(toolRow([sendWith("ok", output)], false)?.says).toBe("Sent an email");
    }
  });

  // As the hub sends it (agent/lib/mac-model.ts): the words are the input, and the output a word.
  const mac = (kind: string, text: string, state = "completed", outcome = "done") =>
    call({
      callId: `${kind} ${text}`,
      name: `mac_${kind}`,
      label: `Mac ${kind}`,
      state,
      input: { text },
      output: state === "completed" ? outcome : undefined,
      error: state === "failed" ? { code: "ACTION_RESULT_FAILED", message: outcome } : undefined,
    });

  it("says a step on the Mac in its own words, running and done, each kind with its icon", () => {
    for (const [kind, text, icon, done] of [
      ["command", "Pnpm test --run", "terminal", "Ran Pnpm test --run"],
      ["read", "Read src/app.ts", "page", "Read src/app.ts"],
      ["write", "Edit src/app.ts", "pencil", "Edited src/app.ts"],
      ["write", "Write notes.md", "pencil", "Wrote notes.md"],
      ["write", "Delete old.ts", "pencil", "Deleted old.ts"],
      ["write", "Edit a.ts, and move it to b.ts", "pencil", "Edited a.ts, and moved it to b.ts"],
      ["search", "Search for keepSeat", "search", "Searched for keepSeat"],
      ["web", "Search the web for eve", "globe", "Searched the web for eve"],
      ["page", "Read https://eve.dev", "globe", "Read https://eve.dev"],
      ["tool", "Figma: get file", "mac", "Used Figma: get file"],
    ] as const) {
      expect(toolRow([mac(kind, text, "running")], true)).toMatchObject({
        says: text,
        live: true,
        marks: [icon],
      });
      expect(toolRow([mac(kind, text)], false)).toMatchObject({ says: done, marks: [icon] });
    }
    // Nothing to say it with: eve's own label.
    expect(says([mac("write", "", "running")], true)).toBe("Mac write");
    expect(says([mac("write", "")])).toBe("Mac write");
  });

  it("tells steps on the Mac beside the hub's own, and each one when opened", async () => {
    const issue = call({
      callId: "i",
      name: "linear__LINEAR_CREATE_LINEAR_ISSUE",
      label: "LINEAR_CREATE_LINEAR_ISSUE",
      state: "completed",
      input: {},
      output: { successful: true },
    });
    const calls = [mac("write", "Edit src/app.ts"), mac("command", "pnpm test"), issue];
    const row = toolRow(calls, false);
    expect(row).toMatchObject({
      says: "Ran pnpm test, edited src/app.ts and created an issue in Linear",
      marks: ["pencil", "terminal", "linear"],
      openable: true,
    });
    const at = await draw(row && <ToolSteps steps={row.steps} />);
    expect([...at.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Edited src/app.tsOn your Mac",
      "pnpm testOn your Mac",
      "Created an issue in LinearLinear",
    ]);
    const next = toolRow([...calls, mac("read", "Read docs/plan.md", "running")], true);
    expect(next).toMatchObject({ says: "Read docs/plan.md", tail: "Step 4", live: true });
  });

  it("counts several steps of one kind on the Mac, and one said twice as one", () => {
    expect(
      says([
        mac("command", "pnpm test"),
        mac("command", "pnpm build"),
        mac("write", "Edit a.ts"),
        mac("write", "Edit a.ts"),
        mac("search", "Search for a"),
        mac("search", "Search for b"),
      ]),
    ).toBe("Ran 2 commands, edited a.ts and searched files twice");
  });

  it("names the step on the Mac that failed, was refused or was stopped", () => {
    expect(toolRow([mac("command", "pnpm test", "failed", "failed")], false)).toMatchObject({
      says: "pnpm test",
      tail: "It didn’t work",
      marks: ["alert"],
    });
    expect(toolRow([mac("write", "Edit a.ts", "failed", "refused")], false)).toMatchObject({
      says: "Edit a.ts",
      tail: "It wasn’t allowed",
    });
    const cut = [mac("read", "Read a.ts"), mac("command", "Make all", "running")];
    expect(toolRow(cut, false)).toMatchObject({ says: "Stopped", tail: "Read a.ts" });
    expect(toolRow(cut, false)?.steps[1]?.text).toBe("Stopped at Make all");
  });

  it("says of a step that was still running as the reply ended that it was left so, not that it failed", async () => {
    const left = mac("command", "zip -r invoices.zip invoices", "completed", "unfinished");
    const row = toolRow([left], false);
    expect(row).toMatchObject({ says: "Left 1 command running", marks: ["terminal"] });
    // Which one is only in the step.
    expect(row?.openable).toBe(true);
    const at = await draw(row && <ToolSteps steps={row.steps} />);
    const [step] = at.querySelectorAll("li");
    expect(step?.textContent).toBe("zip -r invoices.zip invoicesOn your Mac, left running");
    expect(step?.dataset.tone).toBeUndefined();
    expect(
      says([mac("read", "Read a.ts"), left, mac("command", "make", "completed", "unfinished")]),
    ).toBe("Read a.ts and left 2 commands running");
    const write = toolRow([mac("write", "Write a.ts", "completed", "unfinished")], false);
    expect(write).toMatchObject({ says: "Left 1 step running", steps: [{ text: "Write a.ts" }] });
  });

  it("counts the mails that it read and the calendars that it looked in", () => {
    const app = (name: string, input: object = {}, output: unknown = {}, more: object = {}) =>
      call({ ...{ callId: name, name, label: name, state: "completed", input, output }, ...more });
    const mails = (name: string, n: number) =>
      app(
        `gmail__GMAIL_${name}`,
        {},
        { data: { messages: Array.from({ length: n }, () => ({})) } },
      );
    const look = call({
      ...{ callId: "l", name: "person__list", label: "Looked", state: "completed" },
      ...{ input: {}, output: {} },
    });
    expect(says([mails("FETCH_EMAILS", 17), look])).toBe("Read 17 mails");
    // What it remembers is worth a word only where it did nothing else.
    expect(says([look])).toBe("Looked in its memory");
    const wrote = app("gmail__GMAIL_CREATE_EMAIL_DRAFT");
    const both = [mails("FETCH_EMAILS", 1), mails("FETCH_MESSAGE_BY_THREAD_ID", 4), wrote];
    expect(toolRow(both, false)).toMatchObject({
      says: "Read five mails, wrote one",
      marks: ["mail"],
    });
    const day = app("googlecalendar__GOOGLECALENDAR_EVENTS_LIST");
    const slots = app("googlecalendar__GOOGLECALENDAR_FIND_FREE_SLOTS", {
      // A room is nobody whose calendar counts.
      items: ["asha@example.com", "c_1@resource.calendar.google.com"],
    });
    const move = app(
      "googlecalendar__GOOGLECALENDAR_PATCH_EVENT",
      { start_time: "2026-12-31T15:00:00Z" },
      { successful: true },
    );
    expect(toolRow([day, slots, move], false)).toMatchObject({
      says: "Checked both calendars and moved it",
      marks: ["calendar"],
    });
    const friday = app("googlecalendar__GOOGLECALENDAR_FIND_EVENT", {
      timeMin: "2027-01-01T00:00:00",
      timeMax: "2027-01-02T00:00:00",
    });
    expect(says([search("a", "x"), friday])).toBe("Searched, and checked your Friday");
  });

  it("shows the command that waits for a yes beside what came before it, and not alone", () => {
    const waits = call({
      ...{ callId: "w", name: "bash", label: "Run", state: "approval" },
      input: { command: "make" },
    });
    expect(toolRow([waits], true)).toBeUndefined();
    const row = toolRow([search("a", "x"), waits], true);
    expect(row?.says).toBe("Searched the web, and waits for you");
    expect(row?.steps[1]).toMatchObject({ text: "Wants to run make", tone: "wants" });
  });

  it("is not there where every call has a card of its own", () => {
    const ran = search("a", "x");
    expect(rowOf([ran], false, { hasCard: () => true })).toBeUndefined();
    expect(rowOf([ran, search("b", "y")], false, { hasCard: (id) => id === "a" })?.says).toBe(
      "Searched the web twice",
    );
  });

  it("knows what only looked on the Mac when the person then says no", () => {
    const no = profile("rejected", "Changing your profile", "declined");
    const looked = [mac("read", "Read a.ts"), mac("search", "Search for a"), no];
    expect(says(looked)).toBe("You said no, so nothing changed");
    expect(says([mac("write", "Edit a.ts"), no])).toBe("Edited a.ts, then you said no");
  });

  it("formats cloud VM steps (bash, read_file, write_file, edit_file, share_file) alongside Mac and app steps", () => {
    const cloud = (
      id: string,
      name: "bash" | "read_file" | "write_file" | "edit_file" | "share_file",
      label: string,
      state = "completed",
      interaction?: object,
    ) => call({ callId: id, name, label, state, input: {}, interaction });

    expect(toolRow([cloud("b1", "bash", "Running a command", "running")], true)).toMatchObject({
      says: "Running a command",
      live: true,
      marks: ["terminal"],
    });
    expect(toolRow([cloud("b1", "bash", "Ran a command")], false)).toMatchObject({
      says: "Ran a command",
      marks: ["terminal"],
    });
    expect(
      toolRow(
        [
          cloud("b1", "bash", "Ran a networked command", "completed", {
            status: "settled",
            outcome: "accepted",
          }),
        ],
        false,
      ),
    ).toMatchObject({
      says: "Ran a networked command",
      marks: ["check", "terminal"],
    });
    expect(
      toolRow([cloud("b1", "bash", "Ran a command"), cloud("b2", "bash", "Ran a command")], false),
    ).toMatchObject({ says: "Ran 2 commands", marks: ["terminal"] });

    expect(
      toolRow(
        [
          cloud("r1", "read_file", "Read /workspace/a.ts"),
          cloud("w1", "write_file", "Write /workspace/b.ts"),
          cloud("e1", "edit_file", "Edit /workspace/a.ts"),
        ],
        false,
      ),
    ).toMatchObject({
      says: "Read /workspace/a.ts, wrote /workspace/b.ts and edited /workspace/a.ts",
      marks: ["page", "pencil"],
      openable: true,
    });
    expect(
      says([
        cloud("r1", "read_file", "Read /workspace/a.ts"),
        cloud("r2", "read_file", "Read /workspace/b.ts"),
        cloud("e1", "edit_file", "Edit /workspace/a.ts"),
        cloud("e2", "edit_file", "Edit /workspace/b.ts"),
      ]),
    ).toBe("Read 2 files and edited 2 files");

    const gave = (id: string) => cloud(id, "share_file", `Gave you ${id}.pdf`);
    expect(toolRow([gave("a")], false)).toMatchObject({ says: "Gave you a.pdf", marks: ["page"] });
    expect(says([gave("a"), gave("b")])).toBe("Gave you 2 files");

    // read_file only looks, while edit_file changes something.
    const declinedBash = cloud("bn", "bash", "Running a networked command", "rejected", {
      status: "settled",
      outcome: "declined",
    });
    expect(says([cloud("r1", "read_file", "Read /workspace/a.ts"), declinedBash])).toBe(
      "You said no, so nothing changed",
    );
    expect(says([cloud("e1", "edit_file", "Edit /workspace/a.ts"), declinedBash])).toBe(
      "Edited /workspace/a.ts, then you said no",
    );
  });

  const ran = (
    command: string,
    output: object | undefined = { exitCode: 0 },
    more: { state?: string; network?: boolean; interaction?: object; callId?: string } = {},
  ) =>
    call({
      callId: command,
      name: "bash",
      label: more.network ? "Ran a networked command" : "Ran a command",
      state: "completed",
      input: { command, network: more.network },
      output,
      ...more,
    });

  it("says a cloud command by its first line, running, done, stopped and refused", () => {
    const running = ran("npm test", undefined, { state: "running" });
    expect(toolRow([running], true)).toMatchObject({ says: "npm test", live: true });
    expect(toolRow([running], false)?.steps[0]?.text).toBe("Stopped at npm test");
    expect(toolRow([ran("npm test")], false)).toMatchObject({
      says: "Ran npm test",
      tail: undefined,
      marks: ["terminal"],
      steps: [{ text: "npm test" }],
    });
    // A word that also names a step on the Mac stays the command it is.
    expect(says([ran("Edit notes.md")])).toBe("Ran Edit notes.md");
    // The rest of a longer one is marked, never silently dropped.
    expect(says([ran("\n  cd app\nrm -rf build\n")])).toBe("Ran cd app …");
    expect(says([ran("x".repeat(20_000))])).toBe(`Ran ${"x".repeat(300)} …`);
    const no = { state: "rejected", network: true };
    const step = (outcome: string) =>
      toolRow([ran("curl a.co", undefined, { ...no, interaction: { outcome } })], false)?.steps[0];
    expect(step("declined")).toMatchObject({ text: "curl a.co", meta: "you said no" });
    // As it was written, also where it begins the line.
    expect(says([ran("curl a.co", undefined, no)])).toBe("curl a.co, refused");
    expect(says([ran("npm test"), ran("npm run build")])).toBe("Ran 2 commands");
  });

  it("still says which command had the internet", async () => {
    const online = ran("curl a.co", { exitCode: 0 }, { network: true });
    expect(toolRow([online], false)).toMatchObject({ says: "Ran curl a.co", tail: "online" });
    const row = toolRow([ran("npm test"), online], false);
    expect(row?.steps.map((s) => s.meta)).toEqual([undefined, "online"]);
  });

  it("does not let a failed command, or one stopped at its limit, look like one that worked", () => {
    const failed = ran("npm test", { exitCode: 2, stdout: "", stderr: "no" });
    const cut = ran("sleep 500", { exitCode: 137, timedOut: true });
    expect(toolRow([failed], false)).toMatchObject({
      says: "Ran npm test",
      tail: "ended with error 2",
      marks: ["alert"],
    });
    expect(toolRow([cut], false)).toMatchObject({
      says: "Ran sleep 500",
      tail: "stopped after 2 minutes",
      marks: ["stop"],
    });
    const online = ran("curl a.co", { exitCode: 6 }, { network: true });
    expect(toolRow([online], false)?.tail).toBe("online, ended with error 6");

    const row = toolRow([ran("ls"), failed, cut], false);
    expect(row?.says).toBe("Ran 3 commands, 1 ended with an error, 1 stopped after 2 minutes");
    expect(row?.steps.map(({ icon, tone, meta }) => [icon, tone, meta])).toEqual([
      ["terminal", undefined, undefined],
      ["alert", "bad", "ended with error 2"],
      ["stop", "bad", "stopped after 2 minutes"],
    ]);
  });

  it("an approval's buttons say what the tool that will run does, or what they came with", () => {
    const always = "Yes, always in this chat";
    const says = (tool?: string | null) =>
      [
        { id: "approve", label: "Approve" },
        { id: "deny", label: "Deny" },
        { id: "always", label: always },
      ].map((option) => actLabel(option, tool));
    for (const [tool, act, not] of [
      ["gmail__GMAIL_SEND_EMAIL", "Send", "Don’t send"],
      ["bash", "Run it", "Don’t run"],
      ["browser_open", "Open it", "Don’t open"],
      ["change_profile", "Change", "Don’t change"],
    ])
      expect(says(tool)).toEqual([act, not, always]);
    // A yes to the first two covers more than one step; the third both sets and stops.
    for (const tool of ["browser_act", "computer", "morning_brief", "send_email", "constructor"])
      expect(says(tool)).toEqual(["Yes", "No", always]);
    for (const none of [undefined, null]) expect(says(none)[0]).toBe("Yes");
  });

  it("each app tool that asks has the verb its own question begins with, and no other has one", () => {
    for (const [app, { tools }] of Object.entries(APPS))
      for (const [tool, [kind, label]] of Object.entries(tools))
        expect([tool, actLabel({ id: "approve", label: "Approve" }, `${app}__${tool}`)]).toEqual([
          tool,
          kind === "read" ? "Yes" : label.split(" ")[0],
        ]);
  });

  it("ignores prototype property names like constructor__x instead of throwing", () => {
    expect(isAppId("constructor")).toBe(false);
    expect(isAppId("toString")).toBe(false);
    expect(describeAppTool("constructor__x")).toBeUndefined();
    expect(describeAppTool("toString__foo")).toBeUndefined();
    const odd = call({
      callId: "p",
      name: "constructor__x",
      label: "Custom tool",
      state: "completed",
    });
    expect(toolRow([odd], false)).toMatchObject({ says: "Custom tool", marks: ["terminal"] });

    const teamCall = call({
      callId: "t",
      name: "team",
      label: "Looked at your team",
      state: "completed",
      input: { action: "who" },
    });
    expect(toolRow([teamCall], false)).toMatchObject({
      says: "Looked at your team",
      marks: ["mates"],
    });
  });

  it("draws each step: results and pages as links to the browser, an odd address as text", async () => {
    const row = toolRow(
      [
        search("s1", "x", [
          { title: "Hetzner Cloud prices", url: "https://www.hetzner.com/a" },
          { title: "Odd", url: "javascript:alert(1)" },
        ]),
        page("c", "https://www.hetzner.com/cloud"),
      ],
      false,
    );
    const at = await draw(row && <ToolSteps steps={row.steps} />);
    await press("button", "“x”Web search, 2 results", at);
    const links = [...at.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://www.hetzner.com/a",
      "https://www.hetzner.com/cloud",
    ]);
    for (const link of links) expect(link.getAttribute("target")).toBe("_blank");
    expect(at.innerHTML).not.toContain("javascript:");
    expect(at.textContent).toContain("Odd");
  });
});

describe("what a change to the profile changes", () => {
  const was = { name: "", timeZone: "Asia/Kolkata", workStart: "09:00", workEnd: "18:00" };

  it("says each thing, was and now, with the working hours as one", () => {
    const input = { name: " Shubham ", workStart: "10:00", workEnd: "19:00" };
    expect(profileChanges(input, was)).toEqual([
      { label: "Name", was: "Not set", now: "Shubham" },
      { label: "Work", was: "09:00 to 18:00", now: "10:00 to 19:00" },
    ]);
    // What was is only said when it is known.
    expect(profileChanges({ name: "Shubham" })).toEqual([{ label: "Name", now: "Shubham" }]);
  });

  it("says one end of the day alone, and what is cleared", () => {
    expect(profileChanges({ workEnd: "19:00", timeZone: "" }, was)).toEqual([
      { label: "Time zone", was: "Asia/Kolkata", now: "Not set" },
      { label: "Work ends", was: "18:00", now: "19:00" },
    ]);
    expect(profileChanges({ workStart: "", workEnd: "" }, was)).toEqual([
      { label: "Work", was: "09:00 to 18:00", now: "Not set" },
    ]);
    expect(profileChanges({ workStart: "10:00", workEnd: "" }, was)).toHaveLength(2);
    expect(profileChanges({ workStart: "10:00", workEnd: "19:00" }, { workEnd: "18:00" })).toEqual([
      { label: "Work starts", was: "Not set", now: "10:00" },
      { label: "Work ends", was: "18:00", now: "19:00" },
    ]);
  });

  it("says nothing of a change it does not know all of, so the agent's words are shown", () => {
    for (const odd of [undefined, null, "x", {}, { name: "A", quietStart: "22:00" }, { name: 3 }])
      expect(profileChanges(odd)).toBeUndefined();
  });
});
