// The agent's browser beside the chat.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrowserView, lastBrowser } from "./browser-pane.tsx";
import { noop } from "./test-kit.tsx";

describe("the agent's browser", () => {
  type Messages = Parameters<typeof lastBrowser>[0];
  const call = (name: string, output?: unknown, hidden = false) => ({
    type: "tool",
    callId: name,
    name,
    label: name,
    state: output ? "completed" : "running",
    hidden,
    output,
  });
  const said = (...parts: unknown[]) =>
    [{ id: "m", role: "assistant", parts }] as unknown as Messages;

  it("is the one its last finished step was in, housekeeping included", () => {
    expect(lastBrowser([])).toBeUndefined();
    expect(lastBrowser(said(call("read_page", { url: "https://a.com", browser: "x" })))).toBe(
      undefined,
    );
    const messages = [
      ...said(call("browser_open", { browser: "01A", url: "https://a.com/x" })),
      ...said(
        call("browser_open", { browser: "01B", url: "https://b.com/" }),
        call("browser_look", { browser: "01B", url: "https://b.com/in" }, true),
        call("browser_act"),
      ),
    ] as Messages;
    expect(lastBrowser(messages)).toEqual({ id: "01B", url: "https://b.com/in" });
    // What came back is the web's and the hub's: anything odd is no browser, not a crash.
    for (const odd of [null, "x", {}, { browser: 1, url: "https://a.com" }])
      expect(lastBrowser(said(call("browser_open", odd)))).toBeUndefined();
  });

  const pane = (props: Partial<Parameters<typeof BrowserView>[0]>) =>
    renderToStaticMarkup(
      <BrowserView
        url="https://www.hetzner.com/cloud?x=1"
        state="live"
        control="agent"
        using={false}
        asking={false}
        handing={false}
        onHide={noop}
        onHand={noop}
        onRetry={noop}
        {...props}
      >
        <p>picture</p>
      </BrowserView>,
    );

  it("names the site and path, and says who has the page", () => {
    const using = pane({ using: true });
    expect(using).toContain("hetzner.com</span>");
    expect(using).toContain("/cloud</span>");
    expect(using).toContain("Your agent is using this page");
    expect(using).toContain("Take over");
    expect(pane({ using: true, asking: true })).toContain("Your agent is waiting for your yes");
    const mine = pane({ control: "person", using: true });
    expect(mine).toContain("You have the page. Your agent waits.");
    expect(mine).toContain("Give back");
    expect(mine).not.toContain("Take over");
  });

  it("claims no address for a page the person may have moved on from", () => {
    const mine = pane({ control: "person" });
    expect(mine).toContain("Last on hetzner.com</span>");
    expect(mine).not.toContain("/cloud");
  });

  it("keeps the keyboard on its button while the page changes hands", () => {
    const button = pane({ handing: true }).match(/<button[^>]*>Take over/)?.[0];
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toContain('disabled=""');
    expect(pane({})).not.toContain("aria-disabled");
  });

  it("takes no click or key from the person until the page is theirs", () => {
    expect(pane({})).toMatch(/class="browser-page"[^>]*inert/);
    expect(pane({ control: "person" })).not.toContain("inert");
  });

  it("says when it closed or cannot be shown, and offers nothing that would not work", () => {
    const closed = pane({ state: "closed" });
    expect(closed).toContain("This browser has closed.");
    expect(closed).not.toContain("Take over");
    expect(closed).not.toContain("picture");
    const failed = pane({ state: "failed" });
    expect(failed).toContain("Cannot show the browser.");
    expect(failed).toContain("Try again");
    expect(failed).not.toContain("picture");
    expect(pane({ handFailed: true })).toContain("That did not work. Try again.");
  });
});
