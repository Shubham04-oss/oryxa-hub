// @vitest-environment happy-dom
// The Mac app's own Browser, as the panel shows it: the page itself is drawn by the app, over this one.
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import type { MacPage, ThisMac } from "./data/this-mac.ts";
import { BrowserSmall, MacBrowser, useMacBrowser } from "./mac-browser.tsx";
import { type Panel, PanelProvider, PlanProvider, usePanel } from "./panel.tsx";
import { planOf, roomOf } from "./room.ts";
import { draw, key, named, noop, press, type } from "./test-kit.tsx";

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
  vi.stubGlobal("fetch", async () => Response.json({ agents: ofAgents }));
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Seen() {
  panel = usePanel();
  return null;
}
/** Two agents, of whom the first is this chat's. */
const ofAgents = [
  { id: "a1", name: "Atlas", kind: "main", job: "", instructions: "", state: "idle" },
  { id: "a2", name: "Mila", kind: "specialist", job: "", instructions: "", state: "idle" },
];
const inPanel = (children: ReactNode) => (
  <AgentsProvider>
    <PanelProvider you="Riya">
      {children}
      <Seen />
    </PanelProvider>
  </AgentsProvider>
);
const open = async (now: MacPage | null = page) => {
  const at = await draw(inPanel(<MacBrowser />));
  await act(async () => panel.show("browser"));
  await act(async () => tell(now));
  return at;
};
const field = () => document.querySelector("input") as HTMLInputElement;
/** Four of them, one after another: a busy computer may come to a single one in that time. */
const frames = () =>
  act(async () => {
    for (let n = 0; n < 4; n++) await new Promise((done) => setTimeout(done, 16));
  });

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

  it.each(["popup", "dim", "settings"])(
    "steps aside for what opens over it, and only for that: %s",
    async (what) => {
      await open();
      const over = document.createElement("div");
      over.className = what;
      // As Settings and Search have it (pages/settings.tsx, find.tsx).
      if (what === "settings") over.dataset.over = "";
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

  /** As the window has it: a part of the app, and not of the body alone. */
  const inApp = (className: string, at: object) => {
    const el = document.createElement("nav");
    el.className = className;
    el.setAttribute("at", JSON.stringify(at));
    document.querySelector("#root, body > div")?.append(el);
    return el;
  };
  const lies = { x: 500, y: 0, width: 260, height: 800 };

  it("steps aside for the sidebar as that comes over it, by whatever it was asked for", async () => {
    await open();
    const side = inApp("side", {});
    side.hidden = true;
    await frames();
    expect(mac.place).toHaveBeenLastCalledWith(slot);
    await act(async () => {
      side.setAttribute("at", JSON.stringify(lies));
      side.hidden = false;
    });
    expect(mac.place, "before it is painted").toHaveBeenLastCalledWith(null);
    await act(async () => {
      side.setAttribute("at", "{}");
      side.hidden = true;
    });
    expect(mac.place).toHaveBeenLastCalledWith(slot);
  });

  it.each(["drawer-dim", "toast"])("and for what the app draws in itself: %s", async (what) => {
    await open();
    let over!: HTMLElement;
    await act(async () => {
      over = document.createElement("div");
      if (what === "drawer-dim") over.dataset.over = "";
      over.className = what;
      over.setAttribute("at", JSON.stringify(lies));
      const list = document.createElement("div");
      list.append(over);
      document.querySelector("body > div")?.append(list);
    });
    expect(mac.place).toHaveBeenLastCalledWith(null);
    await act(async () => over.parentElement?.remove());
    expect(mac.place).toHaveBeenLastCalledWith(slot);
  });

  it("is there again as a toast begins to leave, and not only once it is taken out", async () => {
    await open();
    const toast = await act(async () => inApp("toast", lies));
    expect(mac.place).toHaveBeenLastCalledWith(null);
    await act(async () => new Promise((done) => setTimeout(done, 600)));
    await act(async () => toast.setAttribute("data-removed", "true"));
    toast.setAttribute("at", "{}");
    await frames();
    expect(mac.place).toHaveBeenLastCalledWith(slot);
  });

  it("works nothing out once all stands still, whatever is open over it", async () => {
    await open();
    const asked = vi.spyOn(window, "requestAnimationFrame");
    const settings = inApp("settings", { x: 0, y: 0, width: 1280, height: 820 });
    settings.dataset.over = "";
    const over = inApp("dim", { x: 0, y: 0, width: 1280, height: 820 });
    await frames();
    expect(mac.place).toHaveBeenLastCalledWith(null);
    expect(asked, "while it may still move").toHaveBeenCalled();
    await act(async () => new Promise((done) => setTimeout(done, 600)));
    asked.mockClear();
    // An agent goes on writing meanwhile.
    await act(async () => void inApp("words", lies));
    await frames();
    expect(asked).not.toHaveBeenCalled();
    over.remove();
  });

  it("is gone into with the keyboard", async () => {
    await open();
    await press("button", "Go into the page");
    expect(mac.act).toHaveBeenLastCalledWith("focus");
  });

  it("says that a page is on its way where that will be: the app draws it over this", async () => {
    await open({ ...page, loading: true });
    expect(document.querySelector(".mac-page")?.textContent).toBe("Loading");
    await act(async () => tell(page));
    expect(document.querySelector(".mac-page")?.textContent).toBe("");
  });

  it("that did not open says so, and can be tried again", async () => {
    await open({ ...page, failed: true });
    expect(mac.place).not.toHaveBeenCalledWith(slot);
    expect(document.body.textContent).toContain("Could not open this page");
    await press("button", "Try again");
    expect(mac.act).toHaveBeenLastCalledWith("reload");
    await act(async () => tell({ ...page, failed: true, loading: true }));
    expect(document.body.textContent).not.toContain("Could not open this page");
  });

  it("fills the window, and comes back, also by Escape", async () => {
    await open();
    await press("button", "Fill the window");
    expect(panel).toMatchObject({ view: "browser", wide: true });
    await press("button", "Back beside the chat");
    expect(panel).toMatchObject({ view: "browser", wide: false });
    await press("button", "Fill the window");
    // The first Escape is for the address that is being typed.
    await act(async () => field().focus());
    await type(field(), "half");
    await key(field(), "Escape");
    expect([panel.wide, field().value]).toEqual([true, page.url]);
    await key(field(), "Escape");
    expect(panel).toMatchObject({ open: true, view: "browser", wide: false });
    // Beside the chat there is nothing left for it to do.
    await key(field(), "Escape");
    expect(panel.open).toBe(true);
  });
});

const Shown = () => (usePanel().view === "browser" ? <MacBrowser /> : null);

function Links({ onShow }: { onShow?: () => void }) {
  const { show } = usePanel();
  useMacBrowser(onShow ?? show);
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
    </>
  );
}

it("⌘L brings the Browser up, with the cursor in its address", async () => {
  await draw(
    inPanel(
      <>
        <Links />
        <Shown />
      </>,
    ),
  );
  await act(async () => void dispatchEvent(new Event("oryxa-hub:address")));
  expect(panel).toMatchObject({ open: true, view: "browser" });
  expect(document.activeElement).toBe(field());

  // Behind Settings, nobody would see where they type.
  (document.activeElement as HTMLElement).blur();
  const settings = document.createElement("div");
  settings.className = "settings";
  document.body.append(settings);
  await act(async () => void dispatchEvent(new Event("oryxa-hub:address")));
  expect(document.activeElement).not.toBe(field());
  settings.remove();
});

it("⌘L from a page without tools has the cursor in the address once that is there", async () => {
  await draw(
    inPanel(
      <>
        {/* It goes to the chat first. */}
        <Links onShow={noop} />
        <Shown />
      </>,
    ),
  );
  await act(async () => void dispatchEvent(new Event("oryxa-hub:address")));
  expect(field()).toBeNull();
  await act(async () => panel.show("browser"));
  expect(document.activeElement).toBe(field());
  // Once: the Browser that is opened by itself later takes no keyboard.
  (document.activeElement as HTMLElement).blur();
  await act(async () => panel.show("agent"));
  await act(async () => panel.show("browser"));
  expect(document.activeElement).not.toBe(field());
});

describe("the agent's page", () => {
  const foot = () => document.querySelector(".tool-foot")?.textContent;
  /** The page of an agent, in one of eve's sessions. */
  const of = (session: string, busy = true, more: Partial<MacPage> = {}): MacPage => ({
    ...page,
    whose: "agent",
    ...more,
    agent: { session, url: "https://loftworks.example/rooms", busy },
  });
  const works = (workers: Parameters<Panel["setDoing"]>[4], doing: Panel["doing"] = "idle") =>
    act(async () => panel.setDoing(doing, true, undefined, "c1", workers));

  it("says whose it is, and what the agent of this chat does there, in an app before 0.7.0", async () => {
    await open();
    expect(foot()).toBe("RYour pageOnly you see it");
    await act(async () => tell({ ...page, whose: "agent" }));
    // What the agent of the open chat is doing may be about another page.
    await act(async () => panel.setDoing("working"));
    expect(foot()).toBe("Atlas’s pageIn the Browser on your Mac");
    await act(async () => panel.setDoing("working", true));
    expect(foot()).toBe("Atlas is reading this pageIn the Browser on your Mac");
    await act(async () => panel.setDoing("waiting", true));
    expect(foot()).toBe("Atlas waits for youIn the Browser on your Mac");
    await act(async () => panel.setDoing(undefined, true));
    expect(foot()).toBe("Atlas’s pageIn the Browser on your Mac");
  });

  it("names the agent whose job of this chat reads it, while that is at work there", async () => {
    await open(of("s-job"));
    // The app says so for another chat too.
    expect(foot()).toContain("Another agent’s page");
    await works([
      { session: "s-own", agent: "a1", works: false },
      { session: "s-job", agent: "a2", works: true },
    ]);
    expect(foot()).toContain("Mila is reading this page");
    // At work on something else by now.
    await act(async () => tell(of("s-job", false)));
    expect(foot()).toContain("Mila’s page");
    await works([{ session: "s-job", agent: "a2", works: false }]);
    await act(async () => tell(of("s-job")));
    expect(foot()).toContain("Mila’s page");
  });

  it("and the person's are a press apart", async () => {
    await open({ ...page, other: true });
    expect(foot()).toContain("Atlas has a page open too");
    await press("button", "See Atlas’s");
    expect(mac.show).toHaveBeenLastCalledWith("agent");
    await act(async () => tell({ ...page, whose: "agent", other: true }));
    await press("button", "Your page");
    expect(mac.show).toHaveBeenLastCalledWith("person");
    // Both stay there with the window filled, beside the message box.
    await press("button", "Fill the window");
    expect(foot()).toContain("Atlas’s page");
  });

  describe("in the small window over the chat", () => {
    const plan = (wide = 1280) =>
      planOf({
        ...{ room: roomOf(wide, 820), kind: "chat", side: false, pop: true },
      });
    const small = () => document.querySelector(".small-window");
    const picture = vi.fn(async () => "data:image/jpeg;base64,AA");
    const watch = async (wide?: number) => {
      window.thisMac = { browser: { ...mac, picture } } as unknown as ThisMac;
      await draw(
        inPanel(
          <PlanProvider value={plan(wide)}>
            <BrowserSmall />
          </PlanProvider>,
        ),
      );
      await works([{ session: "s-job", agent: "a2", works: true }]);
      await act(async () => tell(of("s-job")));
    };

    it("comes by itself while an agent of this chat reads, with its picture, and goes with it", async () => {
      await watch();
      expect(small()?.getAttribute("aria-label")).toBe("Mila is browsing");
      expect(small()?.textContent).toContain("loftworks.example");
      expect(small()?.querySelector("img")?.getAttribute("src")).toMatch(/^data:image/);
      await act(async () => tell(of("s-job", false)));
      expect(small()).toBeNull();
      await act(async () => tell(of("s-job")));
      expect(small()).not.toBeNull();
      // Another chat's agent is nothing to this one.
      await act(async () => tell(of("s-else")));
      expect(small()).toBeNull();
    });

    it("hidden, it comes no more by itself", async () => {
      await watch();
      await press("button", "Hide");
      expect(small()).toBeNull();
      await act(async () => tell(of("s-job", false)));
      await act(async () => tell(of("s-job")));
      expect(small()).toBeNull();
    });

    it("Watch opens it beside the chat, on the agent's page", async () => {
      await watch();
      await press("button", "Watch");
      expect(panel).toMatchObject({ open: true, view: "browser", pip: false });
      expect(mac.show).toHaveBeenLastCalledWith("agent");
    });

    it("does not come over the words of a narrow chat, nor in an app that has no picture", async () => {
      await watch(840);
      expect(small()).toBeNull();
      expect(picture).not.toHaveBeenCalled();
      window.thisMac = { browser: mac } as unknown as ThisMac;
      await draw(
        inPanel(
          <PlanProvider value={plan()}>
            <BrowserSmall />
          </PlanProvider>,
        ),
      );
      await works([{ session: "s-job", agent: "a2", works: true }]);
      await act(async () => tell(of("s-job")));
      expect(small()).toBeNull();
    });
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
  const links = () => draw(inPanel(<Links />));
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

  it("opens no tool when it went to the person's own browser", async () => {
    mac.open.mockResolvedValueOnce(false);
    await links();
    await click(".thread b");
    expect(panel.open).toBe(false);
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
