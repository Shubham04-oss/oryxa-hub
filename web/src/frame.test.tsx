// @vitest-environment happy-dom
// The frame around every page, the Dock badge, and where the Mac app's menu may send people.
import { useRouter } from "@tanstack/react-router";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import { dockBadge, frameChanged, frameChanges } from "./data/frame.ts";
import { FilesTool, filesOf } from "./files.tsx";
import { FrameView, Removed } from "./frame.tsx";
import { MessageBox, type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { planOf, roomOf } from "./room.ts";
import { isAppPath, router } from "./router.tsx";
import {
  clear,
  draw,
  key,
  loading,
  named,
  noop,
  openTab,
  press,
  ready,
  render,
  type,
} from "./test-kit.tsx";

describe("the Mac app's Dock badge", () => {
  it("takes a whole number from 0 to 999", () => {
    for (const n of [0, 1, 4, 999]) expect(dockBadge(n)).toBe(n);
  });

  it("refuses anything else", () => {
    for (const v of [-1, 1000, 2.5, Number.NaN, Number.POSITIVE_INFINITY, "4", null, undefined, {}])
      expect(dockBadge(v)).toBeUndefined();
  });
});

it("a change that is saved in one window is news in the others, once", async () => {
  const other = new BroadcastChannel("oryxa.frame");
  onTestFinished(() => other.close());
  const [here, there] = [vi.fn(), vi.fn()];
  frameChanges.addEventListener("change", here);
  onTestFinished(() => frameChanges.removeEventListener("change", here));
  other.onmessage = there;
  frameChanged();
  expect(here).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(there).toHaveBeenCalledTimes(1));
  // An answer in the small window under the menu bar, which the Dock's badge counts.
  other.postMessage(null);
  await vi.waitFor(() => expect(here).toHaveBeenCalledTimes(2));
  // Told on, it would go round for ever.
  await new Promise((done) => setTimeout(done, 50));
  expect([here.mock.calls.length, there.mock.calls.length]).toEqual([2, 1]);
});

let panel!: Panel;
let go!: (to: string) => void;
function Seen() {
  panel = usePanel();
  const { history } = useRouter();
  go = (to) => history.push(to);
  return null;
}

describe("app frame", () => {
  // Nothing here is about what the hub says.
  beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
  afterEach(() => vi.unstubAllGlobals());

  const person = {
    id: "u1",
    email: "a@example.com",
    organizationName: "Acme",
    role: "member",
    standIn: false,
  };
  const data = { displayName: null, inboxCount: 0 };
  type Props = Parameters<typeof FrameView>[0];
  const frame = (props: Partial<Props> = {}) => (
    <AgentsProvider>
      <PanelProvider>
        <FrameView person={person} frame={ready(data)} reachable onRetry={noop} {...props}>
          {props.children ?? <p>page</p>}
        </FrameView>
      </PanelProvider>
    </AgentsProvider>
  );
  const html = (props?: Partial<Props>) => render(frame(props));
  const tool = () => document.querySelector(".tool");

  it("shows what the open chat is called, a new one, and who is signed in", async () => {
    const page = await draw(frame({ chats: [] }), "/chat/c1?agent=a1");
    expect(openTab()).toBe("New chat");
    // The tab alone: nothing in the row asks for another one.
    expect(document.querySelectorAll(".chat-tabs [aria-label='New chat']")).toHaveLength(1);
    expect(page.textContent).toContain("a@example.com");
    clear();
    // Not said of a conversation the hub has not named yet.
    await draw(frame(), "/chat/c1");
    expect(openTab()).toBe("Chat");
  });

  it("marks the hub's stand-in person, and says when sign-out did not reach the hub", async () => {
    expect(await html()).not.toContain("Stand-in person");
    const standIn = await html({ person: { ...person, standIn: true }, signOutFailed: true });
    expect(standIn).toContain("Stand-in person");
    expect(standIn).toContain("Could not sign out. Try again.");
    expect(await html({ person: { ...person, email: null, standIn: true } })).toContain(
      "Stand-in person",
    );
    const removed = renderToStaticMarkup(<Removed onSignOut={noop} failed />);
    expect(removed).toContain("You are no longer in it.");
    expect(removed).toContain("Use another email");
    expect(removed).toContain("Could not sign out. Try again.");
    expect(removed).not.toContain("<aside");
  });

  it("shows the chosen name instead of the email", async () => {
    expect(await html({ frame: ready({ ...data, displayName: "Sam" }) })).toContain("Sam");
  });

  it("says the agent cannot be reached in words, with the page still there", async () => {
    const page = await html({ reachable: false });
    expect(page).toContain("Cannot reach the hub.");
    expect(page).toContain("Cannot be reached");
    expect(page).toContain("page");
  });

  it("marks the open chat in the list, which the Inbox has none of", async () => {
    const chats = [{ id: "c1", title: "Acme renewal", lastActive: new Date().toISOString() }];
    const page = await draw(frame({ chats, children: <Seen /> }), "/chat/c1");
    await press("button", "Chats");
    const marked = () => page.querySelector(".chat-row[aria-current]")?.textContent;
    expect(marked()).toContain("Acme renewal");
    // The tools are a chat's: the Inbox has none, and they are there again with the chat.
    await act(async () => go("/inbox"));
    expect([tool(), page.querySelector("[role=toolbar]"), openTab()]).toEqual([
      ...[null, null, undefined],
    ]);
    await act(async () => go("/chat/c1"));
    expect(marked()).toContain("Acme renewal");
  });

  it("shows the person's computer where the hub has one, and says that it is asleep", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "browser_not_found", error: "No." }, { status: 404 }),
    );
    await draw(frame({ chats: [] }), "/shared/s1");
    await press("button", "Cloud computer");
    expect(tool()?.textContent).toContain("Asleep");
    expect(named("button", "Wake it")).toBeDefined();
  });

  it("following a link takes the expanded computer off the next page, and keeps the small window", async () => {
    await draw(frame({ chats: [], children: <Seen /> }), "/chat/c1");
    const follow = (to: string) => act(async () => go(to));
    await act(async () => panel.setWide(true));
    await follow("/inbox");
    expect(panel).toMatchObject({ view: "computer", wide: false });
    await act(async () => panel.setWide(true));
    await follow("/chat/c1");
    expect(panel.wide).toBe(false);
    await act(async () => panel.setPip("computer"));
    await follow("/inbox");
    expect(panel.pip).toBe("computer");
    await follow("/chat/c1");
    await follow("/settings");
    expect(panel.pip).toBe("computer");
    // Another conversation is another agent's work.
    await follow("/chat/c2");
    expect(panel.pip).toBe(false);
  });

  it("renders while loading", async () => {
    expect(await html({ frame: loading })).toContain("page");
  });

  it("lists the person's conversations by day, newest first, or says there are none", async () => {
    const list = async (chats?: Props["chats"]) => {
      clear();
      await draw(frame({ chats }), "/chat/c1");
      await press("button", "Chats");
      return tool()?.textContent ?? "";
    };
    // Nothing until the hub answers, rather than "none" for someone who has some.
    expect(await list()).not.toContain("No chats yet.");
    expect(await list([])).toContain("No chats yet.");
    const chats = [
      { id: "c2", title: "Acme renewal", lastActive: new Date().toISOString() },
      { id: "c1", title: "Board update", lastActive: "1970-01-01T10:00:00Z" },
    ];
    const page = await list(chats);
    const order = ["Today", "Acme renewal", "Now", "Earlier", "Board update", "1 Jan 1970"].map(
      (words) => page.indexOf(words),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(page).not.toContain("Yesterday");
    expect(page).not.toContain("No chats yet.");
  });

  const fromMenu = () => act(async () => void dispatchEvent(new Event("oryxa-hub:toggle-sidebar")));
  const side = () => document.getElementById("side");

  it("View in the Mac app's menu hides and shows the sidebar", async () => {
    await draw(frame(), "/chat/c1");
    expect(side()?.hidden).toBe(false);
    await fromMenu();
    expect(side()?.hidden).toBe(true);
    await fromMenu();
    expect(side()?.hidden).toBe(false);
  });

  it("and in an app from before 0.7.0, whose menu says Panel, the tool", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Chrome/142 OryxaHubMac/0.6.0");
    onTestFinished(() => void vi.restoreAllMocks());
    await draw(frame(), "/chat/c1");
    await press("button", "Files");
    await fromMenu();
    expect([side()?.hidden, tool()]).toEqual([false, null]);
    await fromMenu();
    // As drawn, there is room for one of the two in a window this wide.
    expect([side()?.hidden, tool() !== null]).toEqual([true, true]);
  });

  it("places the Mac window's buttons again when the page is zoomed, and leaves them their room", async () => {
    const placeButtons = vi.fn(async () => {});
    vi.stubGlobal("thisMac", { placeButtons, check: async () => ({ status: "ready" }) });
    const page = await draw(frame({ chats: [], children: <Seen /> }), "/chat/c1");
    await press("button", "Hide the sidebar");
    const corner = () => page.querySelector<HTMLElement>(".corner")?.style.left;
    expect([placeButtons.mock.lastCall, corner()]).toEqual([[{ x: 20, y: 21 }], "85px"]);
    placeButtons.mockClear();
    // As the app does, before the page hears of its new size.
    document.documentElement.style.setProperty("--zoom", "0.5");
    onTestFinished(() => void document.documentElement.style.removeProperty("--zoom"));
    await act(async () => void dispatchEvent(new Event("resize")));
    expect([placeButtons.mock.calls, corner()]).toEqual([[[{ x: 20, y: 21 }]], "145px"]);
  });

  it("has them over a sidebar that lies over the page where they are over any other", async () => {
    const placeButtons = vi.fn(async () => {});
    vi.stubGlobal("thisMac", { placeButtons, check: async () => ({ status: "ready" }) });
    vi.stubGlobal("innerWidth", 760);
    await draw(frame({ chats: [] }), "/inbox");
    expect(placeButtons.mock.lastCall).toEqual([{ x: 52, y: 25 }]);
    await press("button", "Show the sidebar");
    expect(placeButtons.mock.lastCall).toEqual([{ x: 18, y: 17 }]);
  });

  it("closed with the keyboard in it, a tool leaves it on its button", async () => {
    const files = <FilesTool key="files" read={() => filesOf([])} />;
    const session = { person } as unknown as Session;
    const app = frame({ children: [<Seen key="seen" />, files] });
    await draw(<SessionProvider value={session}>{app}</SessionProvider>, "/chat/c1");
    await press("button", "Files");
    // happy-dom draws no ring, so it is told that the keyboard is in use.
    const close = named("button", "Close") as HTMLElement;
    vi.spyOn(close, "matches").mockReturnValue(true);
    await act(async () => close.focus());
    await press("button", "Close");
    expect(tool()).toBeNull();
    expect(document.activeElement).toBe(named("button", "Files"));
  });

  it("what is written in a tool outlives a small window, where the chat comes first", async () => {
    onTestFinished(() => localStorage.clear());
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/hub/schedules")
        ? Response.json({ clock: true, timeZone: "Europe/Berlin", schedules: [] })
        : url.endsWith("/hub/agents")
          ? Response.json({ agents: [{ id: "a1", name: "Atlas", kind: "main", state: "idle" }] })
          : Response.json({ code: "not_found" }, { status: 404 }),
    );
    const resize = (width: number) =>
      act(async () => {
        vi.stubGlobal("innerWidth", width);
        window.dispatchEvent(new Event("resize"));
      });
    await resize(1280);
    const session = { status: "signed-in", person } as unknown as Session;
    await draw(<SessionProvider value={session}>{frame()}</SessionProvider>, "/chat/c1");
    await press("button", "Reminders and routines");
    await press("button", "Add a reminder");
    const field = document.querySelector<HTMLInputElement>(".tool .times input");
    if (!field) throw new Error("no form");
    await type(field, "Call Priya");
    field.focus();
    await resize(940);
    expect(tool()?.hasAttribute("hidden")).toBe(true);
    // The keyboard is not left on what nobody sees.
    expect(document.activeElement).toBe(named("button", "Reminders and routines"));
    await resize(390);
    await resize(1280);
    expect(tool()?.hasAttribute("hidden")).toBe(false);
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe("Call Priya");
  });

  it("the message box is the same one all along, with its words, wherever it stands", async () => {
    const box = (
      <MessageBox above={<p>Your agent is off.</p>}>
        <textarea aria-label="Message" />
      </MessageBox>
    );
    await draw(frame({ children: [<Seen key="seen" />, <div key="box">{box}</div>] }), "/chat/c1");
    const field = document.querySelector("textarea") as HTMLTextAreaElement;
    const pill = document.querySelector<HTMLElement>(".box") as HTMLElement;
    expect(pill.contains(field)).toBe(true);
    expect(pill.textContent).toBe("Your agent is off.");
    field.value = "half a thought";
    field.focus();
    const places = [pill.style.left];
    await act(async () => panel.show("files"));
    places.push(pill.style.left);
    await act(async () => panel.setWide(true, "files"));
    places.push(pill.style.width);
    expect(new Set(places).size).toBe(3);
    expect([document.querySelector("textarea"), document.activeElement]).toEqual([field, field]);
    // The chat goes on behind, and takes no key.
    expect(document.querySelector("main")?.inert).toBe(true);
  });

  it("the edge between the chat and a tool is moved by dragging and by keys, and back by two presses", async () => {
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 820);
    await draw(frame({ children: <Seen />, chats: [] }), "/chat/c1");
    await act(async () => panel.show("files"));
    const edge = document.querySelector("[role=separator]") as HTMLElement;
    const now = () => Number(edge.getAttribute("aria-valuenow"));
    const still = () => document.querySelector(".app")?.hasAttribute("data-still");
    const point = (type: string, clientX: number) =>
      act(async () => {
        edge.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX }));
      });
    edge.setPointerCapture = noop;
    // Until each tab has its place.
    await vi.waitFor(() => expect(still()).toBe(false));
    expect(now()).toBe(44);
    await point("pointermove", 900);
    expect(now()).toBe(44);
    await point("pointerdown", 540);
    await point("pointermove", 640);
    // What is under the pointer keeps up with it: nothing glides meanwhile.
    expect([now(), still()]).toEqual([52, true]);
    // Neither of the two is ever squeezed.
    await point("pointermove", 2000);
    const { page, tool: beside } = planOf({
      ...{ room: roomOf(1280, 820), kind: "chat", side: false },
      ...{ tool: { row: 4, wide: false }, split: 0.8 },
    });
    expect(document.querySelector<HTMLElement>("main")?.style.width).toBe(`${page.w}px`);
    expect(beside?.w).toBeGreaterThanOrEqual(380);
    await point("lostpointercapture", 2000);
    expect(still()).toBe(false);
    await act(async () => void edge.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(now()).toBe(44);
    await key(edge, "ArrowLeft");
    expect(now()).toBe(42);
    await key(edge, "ArrowRight");
    expect(now()).toBe(44);
  });

  it("stands still while the window is dragged to another size, and moves again after", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    await draw(frame({ chats: [], children: <Seen /> }), "/chat/c1");
    const app = document.querySelector(".app") as HTMLElement;
    const width = () => document.querySelector<HTMLElement>("main")?.style.width;
    await act(async () => vi.advanceTimersByTime(300));
    expect(app.hasAttribute("data-still")).toBe(false);
    await act(async () => {
      vi.stubGlobal("innerWidth", 700);
      window.dispatchEvent(new Event("resize"));
    });
    expect([app.dataset.size, app.hasAttribute("data-still")]).toEqual(["small", true]);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(app.hasAttribute("data-still")).toBe(false);
    // A browser that has much to do says it late: whatever draws the window before that, nothing glides.
    vi.stubGlobal("innerWidth", 720);
    await act(async () => panel.setSides({ page: true }));
    expect([app.hasAttribute("data-still"), width()]).toEqual([true, "656px"]);
    await act(async () => void window.dispatchEvent(new Event("resize")));
    vi.stubGlobal("innerWidth", 740);
    await act(async () => vi.advanceTimersByTime(1000));
    expect([app.hasAttribute("data-still"), width()]).toEqual([true, "656px"]);
  });
});

it("Today still opens the start page: an older Mac app's menu sends people there", () => {
  const { component } = router.routesByPath["/"].options;
  expect(router.routesByPath["/today"].options.component).toBe(component);
});

it("the Mac app's menu may open only a page of this site", () => {
  for (const to of ["/", "/today", "/settings", "/chat/abc"]) expect(isAppPath(to), to).toBe(true);
  for (const to of ["//evil.test", "/\\evil.test", "https://evil.test", "today", "", 7, null]) {
    expect(isAppPath(to), String(to)).toBe(false);
  }
});
