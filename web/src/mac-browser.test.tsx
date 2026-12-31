// @vitest-environment happy-dom
// The Mac app's own Browser, as the panel shows it: the page itself is drawn by the app, over this one.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MacPage, ThisMac } from "./data/this-mac.ts";
import { MacBrowser, useMacBrowser } from "./mac-browser.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, key, named, press, type } from "./test-kit.tsx";

const page: MacPage = {
  whose: "person",
  other: false,
  url: "https://pipeline.example/pricing?plan=team",
  loading: false,
  back: true,
  forward: false,
  failed: false,
};
const slot = { x: 700, y: 90, width: 540, height: 600 };

let tell!: (now: MacPage | null) => void;
let panel!: Panel;
const mac = {
  watch: vi.fn((to: typeof tell) => {
    tell = to;
    to(null);
    return () => {};
  }),
  open: vi.fn(async (_link: string) => true),
  go: vi.fn(async (_typed: string) => true),
  act: vi.fn(async () => {}),
  place: vi.fn(async () => {}),
  show: vi.fn(async (_whose: string) => {}),
};

beforeEach(() => {
  vi.clearAllMocks();
  window.thisMac = { browser: mac } as unknown as ThisMac;
  // happy-dom lays nothing out: every box that isn't said otherwise is nowhere.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const at = this.className === "mac-page" ? slot : JSON.parse(this.getAttribute("at") ?? "{}");
    const { x = 0, y = 0, width = 0, height = 0 } = at;
    return new DOMRect(x, y, width, height);
  });
});
afterEach(() => {
  delete window.thisMac;
  vi.restoreAllMocks();
});

function Seen() {
  panel = usePanel();
  return null;
}
const open = async (now: MacPage | null = page) => {
  const at = await draw(
    <PanelProvider>
      <MacBrowser />
      <Seen />
    </PanelProvider>,
  );
  await act(async () => panel.show("browser"));
  await act(async () => tell(now));
  return at;
};
const field = () => document.querySelector("input") as HTMLInputElement;
const frames = () => act(async () => new Promise((done) => setTimeout(done, 60)));

describe("its bar", () => {
  it("says where the page is, and goes back, forward, over again and out", async () => {
    const at = await open();
    expect(at.querySelector("strong")?.textContent).toBe("pipeline.example");
    expect(at.querySelector(".address")?.textContent).toBe("pipeline.example/pricing");
    expect((named("button", "Forward") as HTMLButtonElement).disabled).toBe(true);
    for (const [name, what] of [
      ["Back", "back"],
      ["Reload", "reload"],
      ["Open in your browser", "outside"],
    ] as const) {
      await press("button", name);
      expect(mac.act).toHaveBeenLastCalledWith(what);
    }
    await act(async () => tell({ ...page, loading: true }));
    await press("button", "Stop");
    expect(mac.act).toHaveBeenLastCalledWith("stop");
  });

  it("opens what is typed, and then says where that is", async () => {
    await open();
    await act(async () => field().focus());
    expect(field().value).toBe(page.url);
    await type(field(), "example.com");
    await act(async () => field().form?.requestSubmit());
    expect(mac.go).toHaveBeenCalledWith("example.com");
    await act(async () => tell({ ...page, url: "https://example.com/" }));
    expect(field().value).toBe("https://example.com/");
    expect(document.activeElement).not.toBe(field());
  });

  it("keeps what is typed while the page moves on, until Escape", async () => {
    await open();
    await act(async () => field().focus());
    await type(field(), "half an addr");
    await act(async () => tell({ ...page, url: "https://pipeline.example/next" }));
    expect(field().value).toBe("half an addr");
    await key(field(), "Escape");
    expect(field().value).toBe("https://pipeline.example/next");
    expect(mac.go).not.toHaveBeenCalled();
  });

  it("says so when there is nothing to open, and leaves it to be put right", async () => {
    mac.go.mockResolvedValueOnce(false);
    await open();
    await act(async () => field().focus());
    await type(field(), "file:///etc/passwd");
    await act(async () => field().form?.requestSubmit());
    expect(document.querySelector("[role=alert]")?.textContent).toBe("Could not open that.");
    expect(field().value).toBe("file:///etc/passwd");
    await type(field(), "example.com");
    expect(document.querySelector("[role=alert]")).toBeNull();
  });
});

describe("the page", () => {
  it("is drawn where the panel has room, and nowhere once the panel shows something else", async () => {
    await open();
    expect(mac.place).toHaveBeenLastCalledWith(slot);
    const calls = mac.place.mock.calls.length;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(mac.place.mock.calls.length, "the same place is not said again").toBe(calls);
    await act(async () => tell(null));
    expect(mac.place).toHaveBeenLastCalledWith(null);
    expect(document.body.textContent).toContain("No page open");
  });

  it.each(["popup", "dim", "settings-backdrop", "small-window"])(
    "steps aside for what opens over it, and only for that: %s",
    async (what) => {
      await open();
      const over = document.createElement("div");
      over.className = what;
      over.setAttribute("at", JSON.stringify({ x: 0, y: 500, width: 260, height: 200 }));
      await act(async () => document.body.append(over));
      await frames();
      expect(mac.place, "a menu beside it").toHaveBeenLastCalledWith(slot);
      // It is drawn where it belongs only a moment after it is there.
      over.setAttribute("at", JSON.stringify({ x: 600, y: 500, width: 260, height: 200 }));
      await frames();
      expect(mac.place).toHaveBeenLastCalledWith(null);
      await act(async () => over.remove());
      await frames();
      expect(mac.place).toHaveBeenLastCalledWith(slot);
    },
  );

  it("steps aside for the sidebar, which lies over it in a narrow window", async () => {
    const side = document.createElement("nav");
    side.id = "side";
    side.setAttribute("at", JSON.stringify({ x: 500, y: 0, width: 260, height: 800 }));
    document.body.append(side);
    await open();
    expect(mac.place).toHaveBeenLastCalledWith(null);
    side.remove();
  });

  it("is gone into with the keyboard", async () => {
    await open();
    await press("button", "Go into the page");
    expect(mac.act).toHaveBeenLastCalledWith("focus");
  });

  it("that did not open says so, and can be tried again", async () => {
    await open({ ...page, failed: true });
    expect(mac.place).not.toHaveBeenCalledWith(slot);
    expect(document.body.textContent).toContain("Could not open this page.");
    await press("button", "Try again");
    expect(mac.act).toHaveBeenLastCalledWith("reload");
    await act(async () => tell({ ...page, failed: true, loading: true }));
    expect(document.body.textContent).not.toContain("Could not open this page.");
  });

  it("fills the window, with the message box under it, and comes back", async () => {
    await open();
    expect(panel.composerSlot).toBeNull();
    await press("button", "Expand");
    expect(panel).toMatchObject({ view: "browser", wide: true });
    expect(panel.composerSlot).not.toBeNull();
    await press("button", "Back beside the chat");
    expect(panel).toMatchObject({ view: "browser", wide: false });
    expect(panel.composerSlot).toBeNull();
  });
});

const Shown = () => (usePanel().view === "browser" ? <MacBrowser /> : null);

function Links() {
  useMacBrowser();
  return (
    <>
      <div className="thread">
        <a href="https://example.com/a" target="_blank" rel="noreferrer">
          <b>one</b>
        </a>
        <a id="own" href="/today" target="_blank" rel="noreferrer">
          three
        </a>
      </div>
      <div className="doc-body">
        <a href="https://example.com/b" target="_blank" rel="noreferrer">
          four
        </a>
      </div>
      <a href="https://example.com/connect" target="_blank" rel="noreferrer">
        two
      </a>
      <Seen />
    </>
  );
}

it("⌘L brings the Browser up, with the cursor in its address", async () => {
  await draw(
    <PanelProvider>
      <Links />
      <Shown />
    </PanelProvider>,
  );
  await act(async () => void dispatchEvent(new Event("oryxa-hub:address")));
  expect(panel).toMatchObject({ open: true, view: "browser" });
  expect(document.activeElement).toBe(field());

  // Behind Settings, nobody would see where they type.
  (document.activeElement as HTMLElement).blur();
  const settings = document.createElement("div");
  settings.className = "settings-backdrop";
  document.body.append(settings);
  await act(async () => void dispatchEvent(new Event("oryxa-hub:address")));
  expect(document.activeElement).not.toBe(field());
  settings.remove();
});

describe("the agent's page", () => {
  const foot = () => document.querySelector(".browser-foot")?.textContent;

  it("says whose it is, and what the agent of this chat does there", async () => {
    await open();
    expect(foot()).toBeUndefined();
    await act(async () => tell({ ...page, whose: "agent" }));
    // What the agent of the open chat is doing may be about another page.
    await act(async () => panel.setDoing("working"));
    expect(foot()).toBe("Your agent’s page.");
    await act(async () => panel.setDoing("working", true));
    expect(foot()).toBe("Your agent is using this page, on your Mac.");
    await act(async () => panel.setDoing("waiting", true));
    expect(foot()).toBe("Your agent is waiting for you.");
    await act(async () => panel.setDoing(undefined, true));
    expect(foot()).toBe("Your agent’s page.");
  });

  it("and the person's are a press apart", async () => {
    await open({ ...page, other: true });
    expect(foot()).toContain("Your agent has a page open.");
    await press("button", "See it");
    expect(mac.show).toHaveBeenLastCalledWith("agent");
    await act(async () => tell({ ...page, whose: "agent", other: true }));
    await press("button", "Your page");
    expect(mac.show).toHaveBeenLastCalledWith("person");
    // Both stay there with the window filled, round the message box.
    await press("button", "Expand");
    expect(foot()).toContain("Your agent’s page.");
    expect(document.querySelector(".browser-composer")).not.toBeNull();
  });
});

describe("a link in the chat or in a document", () => {
  /** Whether a click on it was taken, and not left to the browser. */
  let taken = false;
  const last = (event: Event) => {
    taken = event.defaultPrevented;
    // Left to the browser, it would leave this page.
    event.preventDefault();
  };
  beforeEach(() => addEventListener("click", last));
  afterEach(() => removeEventListener("click", last));
  const links = () =>
    draw(
      <PanelProvider>
        <Links />
      </PanelProvider>,
    );
  const click = async (selector: string, how: MouseEventInit = {}) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...how });
    await act(async () => document.querySelector(selector)?.dispatchEvent(event));
    return taken;
  };

  it.each([
    [".thread b", "https://example.com/a"],
    [".doc-body a", "https://example.com/b"],
  ])("opens in the panel: %s", async (link, address) => {
    await links();
    expect(await click(link)).toBe(true);
    expect(mac.open).toHaveBeenCalledWith(address);
    expect(panel).toMatchObject({ open: true, view: "browser" });
  });

  it("to a page of this app is the app's own, as before", async () => {
    await links();
    expect(await click("#own")).toBe(false);
    expect(mac.open).not.toHaveBeenCalled();
  });

  it("leaves the panel as it was when it went to the person's own browser", async () => {
    mac.open.mockResolvedValueOnce(false);
    await links();
    await click(".thread b");
    expect(panel.view).toBe("sessions");
  });

  it("opens outside as before with a key held, elsewhere in the app, or in an older app", async () => {
    await links();
    expect(await click(".thread b", { metaKey: true })).toBe(false);
    expect(await click(".thread b", { button: 1 })).toBe(false);
    expect(await click("a[href$=connect]")).toBe(false);
    window.thisMac = {} as ThisMac;
    expect(await click(".thread b")).toBe(false);
    expect(mac.open).not.toHaveBeenCalled();
  });
});
