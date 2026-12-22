// The row of a reply's tool calls: its words, its steps and its links.
import { describe, expect, it } from "vitest";
import { render } from "./test-kit.tsx";
import { ToolCalls, ToolRow, toolRow } from "./tool-row.tsx";

describe("tool row", () => {
  type Part = Parameters<typeof toolRow>[0][number];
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
  const texts = (parts: readonly Part[], live = false) =>
    toolRow(parts, live)?.parts.map((p) => p.text);

  it("folds finished calls into counts", () => {
    const hetzner = "https://www.hetzner.com/cloud";
    expect(texts([search("a", "x"), search("b", "y"), page("c", hetzner)])).toEqual([
      "Searched the web twice",
      "Read 1 page",
    ]);
    const many = [search("a", "x"), search("b", "y"), search("c", "z"), page("d", hetzner)];
    expect(texts([...many, page("e", hetzner)])).toEqual([
      "Searched the web 3 times",
      "Read 2 pages",
    ]);
    expect(texts([search("a", "x")])).toEqual(["Searched the web"]);
    expect(toolRow([search("a", "x")], false)?.glyph).toBe("done");
  });

  it("ends with the running call's own words while live", () => {
    const row = toolRow(
      [search("a", "x"), page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com")],
      true,
    );
    expect(row?.parts.at(-1)).toEqual({ text: "Reading ovhcloud.com", tone: "live" });
    expect(row?.glyph).toBe("running");
  });

  it("says what didn't load, in grey", () => {
    const row = toolRow(
      [page("c", "https://scaleway.com/en", "failed", "Reading scaleway.com")],
      false,
    );
    expect(row?.parts).toEqual([{ text: "1 didn't load", tone: "plain" }]);
    expect(row?.calls[0]).toMatchObject({
      text: "Couldn't read scaleway.com",
      meta: "didn't load",
    });
  });

  it("names a page it couldn't read, or says a page when its address isn't one", () => {
    const failed = (url: string) =>
      toolRow([page("c", url, "failed", "Reading a page")], false)?.calls[0]?.text;
    expect(failed("https://www.scaleway.com/en")).toBe("Couldn't read scaleway.com");
    expect(failed("hetzner.com/cloud")).toBe("Couldn't read a page");
  });

  it("ends with Stopped when a call never finished", () => {
    const running = page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com");
    expect(texts([search("a", "x"), running])).toEqual(["Searched the web", "Stopped"]);
    expect(toolRow([running], false)?.glyph).toBe("stopped");
    const cancelled = page("c", "https://ovhcloud.com", "cancelled", "Reading ovhcloud.com");
    expect(toolRow([cancelled], true)?.glyph).toBe("stopped");
  });

  it("waits for a yes, and marks what waits", () => {
    const row = toolRow([profile("approval", "Changing your profile")], true);
    expect(row?.parts).toEqual([
      { text: "Changing your profile", tone: "plain" },
      { text: "Waiting for your yes", tone: "needs-you" },
    ]);
    expect(row?.glyph).toBe("waiting");
  });

  it("says the person's answer once given", () => {
    expect(texts([profile("completed", "Changed your profile", "accepted")])).toEqual([
      "Changed your profile",
      "you said yes",
    ]);
    const no = toolRow([profile("rejected", "Changing your profile", "declined")], false);
    expect(no?.parts.map((p) => p.text)).toEqual(["Changing your profile", "you said no"]);
    expect(no?.glyph).toBe("refused");
    expect(no?.calls[0]?.meta).toBe("you said no");
  });

  it("names other tools by their label, once each", () => {
    const sync = (id: string) =>
      call({ callId: id, name: "sync_accounts", label: "Synced accounts", state: "completed" });
    expect(texts([sync("a"), sync("b")])).toEqual(["Synced accounts"]);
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
    expect(row?.calls[0]).toMatchObject({ text: "Searched the web for “x”", meta: "2 results" });
    expect(row?.calls[0]?.results).toEqual([
      { title: "Hetzner Cloud prices", site: "hetzner.com", href: "https://www.hetzner.com/cloud" },
      { title: "Odd", site: "", href: undefined },
    ]);
    expect(row?.openable).toBe(true);
  });

  it("links a page read to its address", () => {
    const row = toolRow([page("c", "https://www.hetzner.com/cloud")], false);
    expect(row?.calls[0]).toMatchObject({
      text: "Read Hetzner Cloud prices",
      meta: "hetzner.com",
      href: "https://www.hetzner.com/cloud",
    });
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
    expect(toolRow([odd], false)?.calls[0]).toEqual({ id: "a", text: "Searched the web" });
    expect(toolRow([profile("approval", "Changing your profile")], true)?.openable).toBe(false);
  });

  it("draws the row folded, the live words shimmering", async () => {
    const row = toolRow(
      [search("a", "x"), page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com")],
      true,
    );
    const html = await render(row && <ToolRow row={row} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Searched the web");
    expect(html).toContain('data-text="Reading ovhcloud.com"');
    expect(html).not.toContain("<ul");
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
    expect(texts([opened, act("a", "Clicked “Compare plans”")])).toEqual([
      "Opened hetzner.com",
      "Clicked “Compare plans”",
    ]);
    const several = [
      opened,
      act("a", "Clicked “A”"),
      act("b", "Typed in “B”"),
      act("c", "Clicked “C”"),
    ];
    expect(texts(several)).toEqual(["Opened hetzner.com", "3 steps"]);
    expect(texts([...several, act("d", "Clicking “D”", "running")], true)).toEqual([
      "Opened hetzner.com",
      "3 steps",
      "Clicking “D”",
    ]);
    expect(toolRow(several, false)?.calls.map((c) => [c.text, c.meta, c.href])).toEqual([
      ["Opened Hetzner Cloud", "hetzner.com", "https://www.hetzner.com/cloud"],
      ["Clicked “A”", undefined, undefined],
      ["Typed in “B”", undefined, undefined],
      ["Clicked “C”", undefined, undefined],
    ]);
    // The person had the page: nothing broke, the agent waited.
    const held = call({
      callId: "h",
      name: "browser_act",
      label: "Clicking “Order”",
      state: "failed",
      input: {},
      error: { name: "PageHeld", message: "The person has the page now." },
    });
    expect(texts([opened, held])).toEqual(["Opened hetzner.com", "waited for you"]);
    expect(texts([held])).toEqual(["Waited for you"]);
    expect(toolRow([held], false)?.calls[0]).toMatchObject({
      text: "Clicking “Order”",
      meta: "waited for you",
    });
    const lost = call({ ...opened, state: "failed", output: undefined });
    expect(texts([lost])).toEqual(["1 didn't load"]);
    expect(toolRow([lost], false)?.calls[0]).toMatchObject({ text: "Couldn't open hetzner.com" });
  });

  it("draws each call: results and pages as links to the browser, an odd address as text", async () => {
    const row = toolRow(
      [
        search("s1", "x", [
          { title: "Hetzner Cloud prices", url: "https://www.hetzner.com/cloud" },
          { title: "Odd", url: "javascript:alert(1)" },
        ]),
        page("c", "https://www.hetzner.com/cloud"),
      ],
      false,
    );
    const html = await render(row && <ToolCalls calls={row.calls} />);
    expect(html).toContain('href="https://www.hetzner.com/cloud"');
    expect(html).toContain('target="_blank"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Odd");
  });
});
