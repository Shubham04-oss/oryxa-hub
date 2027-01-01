// @vitest-environment happy-dom
// The strip of tools beside a chat, and the drawer that has them in the smallest window.
import { useLocation, useRouter } from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type Session, SessionProvider } from "./auth.tsx";
import type { ChatSummary } from "./data/chats.ts";
import type { Frame } from "./data/frame.ts";
import type { Timed } from "./data/schedules.ts";
import type { ThisMac } from "./data/this-mac.ts";
import { FilesTool, filesOf } from "./files.tsx";
import { FrameView } from "./frame.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { nextAt } from "./rail.tsx";
import { draw, key, named, noop, press, ready } from "./test-kit.tsx";

const person = { id: "u1", email: null, organizationName: "Acme", role: "owner", standIn: false };
const timed = (time: string, next: string | null, on = true, more: Partial<Timed> = {}) =>
  ({ kind: "reminder", id: time, text: "", days: "Today", time, next, on, ...more }) as Timed;
const soon = () => new Date(Date.now() + 3_600_000).toISOString();

const agent = (id: string, name: string, kind = "specialist") => ({
  ...{ id, name, kind, job: "", instructions: "", permission: "ask", state: "idle" },
});

/** One with a Browser. */
const mac = {
  browser: { watch: () => noop, place: noop },
  check: async () => ({ status: "ready" }),
} as unknown as ThisMac;

let times: object | undefined;
/** How often that was asked for. */
let reads = 0;
let agents: object[] | undefined;
let where = "";
let panel!: Panel;
let go!: (to: string) => void;
beforeEach(() => {
  times = { clock: true, timeZone: "", schedules: [] };
  reads = 0;
  agents = undefined;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/hub/schedules")) reads += 1;
    if (url.endsWith("/hub/schedules") && times) return Response.json(times);
    if (url.endsWith("/hub/agents") && agents) return Response.json({ agents });
    return Response.json({ code: "not_found" }, { status: 404 });
  });
});
afterEach(() => {
  delete window.thisMac;
  vi.unstubAllGlobals();
});

function Seen() {
  where = useLocation().href;
  panel = usePanel();
  const { history } = useRouter();
  go = (to) => history.push(to);
  return null;
}
const chats: ChatSummary[] = [
  { ...{ id: "m1", title: "Main chat", lastActive: "2026-12-31T10:00:00Z" }, main: true },
];
const open = (at = "/chat/m1", as = person, working: Frame["working"] = []) =>
  draw(
    <SessionProvider value={{ status: "signed-in", person: as } as unknown as Session}>
      <AgentsProvider chats={chats}>
        <PanelProvider>
          <FrameView
            person={as}
            frame={ready({ displayName: "Ada", inboxCount: 2, working })}
            reachable
            chats={chats}
            team={[]}
            onRetry={noop}
          >
            <Seen />
            <FilesTool read={() => filesOf([])} />
          </FrameView>
        </PanelProvider>
      </AgentsProvider>
    </SessionProvider>,
    at,
  );
const strip = () => document.querySelector("[role=toolbar]") as HTMLElement;
const tools = (at: ParentNode = strip()) =>
  [...at.querySelectorAll("button[aria-pressed]")].map(
    (el) => el.getAttribute("aria-label") ?? el.textContent,
  );
const pressed = () =>
  strip().querySelector("[aria-pressed=true]")?.getAttribute("aria-label") ?? null;

describe("the strip of tools", () => {
  it("has the agent on top, then what is at hand, and one at a time is open", async () => {
    await open();
    expect(tools()).toEqual([
      ...["Your agent", "Chats", "Cloud computer", "Files", "Reminders and routines"],
    ]);
    expect(pressed()).toBeNull();
    for (const [name, title] of [
      ["Files", "Files"],
      ["Reminders and routines", "Reminders and routines"],
      ["Your agent", "Your agent"],
    ]) {
      await press("button", name, strip());
      expect(pressed()).toBe(name);
      const beside = document.querySelector(".tool");
      expect(beside?.getAttribute("aria-label")).toBe(`Beside the chat: ${name}`);
      expect(beside?.querySelector("h2")?.textContent).toBe(title);
    }
    await press("button", "Your agent", strip());
    expect([pressed(), document.querySelector(".tool")]).toEqual([null, null]);
  });

  it("has a Browser only in a Mac app that has one, and no reminders on a hub without them", async () => {
    window.thisMac = mac;
    times = undefined;
    await open();
    expect(tools()).toEqual(["Your agent", "Chats", "Browser", "Cloud computer", "Files"]);
  });

  it("has the Mac's own words for its buttons where the Browser's page would lie over ours", async () => {
    window.thisMac = mac;
    await open();
    const own = () =>
      ["Show the sidebar", "Files", "Close"].map((name) => named("button", name)?.title);
    await press("button", "Browser", strip());
    expect(own()).toEqual(["", "Files", "Close"]);
    await press("button", "Fill the window");
    expect(own()).toEqual(["Show the sidebar", "Files", "Close"]);
    await press("button", "Files", strip());
    expect(own()).toEqual(["", "", ""]);
  });

  it("⌘L leads to the Browser beside the chat that was open last, from any page", async () => {
    window.thisMac = mac;
    await open("/inbox");
    await act(async () => void dispatchEvent(new Event("oryxa-hub:address")));
    expect([where, pressed()]).toEqual(["/chat/m1", "Browser"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Address");
  });

  it("has a dot at the one that the agent is at work in, and says so", async () => {
    window.thisMac = mac;
    await open();
    const live = () =>
      [...strip().querySelectorAll(".rail-dot")].map((dot) =>
        dot.closest("button")?.getAttribute("aria-description"),
      );
    expect(live()).toEqual([]);
    await act(async () => panel.setDoing("working", true));
    expect(live()).toEqual(["Your agent is reading a page"]);
    await act(async () => panel.setPage({ state: "live", mine: false, using: true }));
    expect(live()).toHaveLength(2);
    // Not of the one that is looked at.
    await press("button", "Browser", strip());
    expect(live()).toEqual(["Your agent is using the computer"]);
    await act(async () => panel.setPage({ state: "live", mine: true }));
    expect(live()).toEqual(["You have the computer"]);
  });

  it("has a dot at the computer while an agent uses it in another chat, and says who", async () => {
    agents = [...[agent("a1", "Main", "main"), agent("a2", "Juno")]];
    const uses = () => named("button", "Cloud computer", strip())?.getAttribute("aria-description");
    const works = { agent: "a2", conversationId: "c2" };
    await open("/chat/m1", person, [works]);
    expect(uses()).toBeNull();
    document.body.replaceChildren();
    await open("/chat/m1", person, [works, { ...works, computer: true }]);
    expect(uses()).toBe("Juno is using the computer");
    // Of the open chat its own page says it, and that is not there any more.
    await act(async () => panel.setPage({ state: "live", mine: false, using: false }));
    expect(uses()).toBe("Juno is using the computer");
    document.body.replaceChildren();
    await open("/chat/m1", person, [{ ...works, conversationId: "m1", computer: true }]);
    expect(uses()).toBe("Juno is using the computer");
    await act(async () => panel.setPage({ state: "live", mine: false, using: false }));
    expect(uses()).toBeNull();
  });

  it("says when the next reminder comes, if that is within a day", async () => {
    const sooner = new Date(Date.now() + 60_000).toISOString();
    times = {
      ...times,
      schedules: [
        // One that comes all the time says nothing by it.
        timed("16:00", sooner, true, { cron: "0 * * * *" }),
        timed("17:00", soon()),
      ],
    };
    await open();
    expect(named("button", "Reminders and routines")?.getAttribute("aria-description")).toBe(
      "Reminders and routines, next at 17:00",
    );
    const now = Date.parse("2026-12-31T10:00:00Z");
    expect(nextAt([], now)).toBeUndefined();
    expect(
      nextAt(
        [
          timed("08:00", "2026-12-31T09:59:00Z"),
          timed("11:00", "2026-12-31T11:00:00Z", false),
          timed("12:00", null),
          timed("18:00", "2026-12-31T18:00:00Z"),
          timed("13:00", "2026-12-31T13:00:00Z"),
        ],
        now,
      ),
    ).toBe("13:00");
    expect(nextAt([timed("09:00", "2027-01-02T09:00:00Z")], now)).toBeUndefined();
  });

  it("reads what comes by itself once, for itself and the tool, and only while it is there", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const minute = () => act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    const since = () => {
      const was = reads;
      reads = 0;
      return was;
    };
    await open("/inbox");
    await minute();
    expect(since(), "on a page without tools").toBe(0);
    await act(async () => go("/chat/m1"));
    expect(since()).toBe(1);
    await press("button", "Reminders and routines", strip());
    // What is known is there at once, and nobody asks for it again.
    expect(document.querySelector(".tool")?.textContent).toContain("Which time zone are you in?");
    expect(since()).toBe(0);
    await minute();
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(since(), "by the minute, and back at the window").toBe(2);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await minute();
    hidden.mockRestore();
    expect(since(), "out of sight").toBe(0);
    times = { clock: true, timeZone: "", schedules: [timed("17:00", soon())] };
    await act(async () => go("/agents"));
    await minute();
    expect(since()).toBe(0);
    await act(async () => go("/chat/m1"));
    expect(since()).toBe(1);
    expect(named("button", "Reminders and routines")?.getAttribute("aria-description")).toContain(
      "next at 17:00",
    );
  });

  it("lets those who may invite someone, at its foot", async () => {
    await open();
    await press("button", "Invite a teammate", strip());
    expect(where).toBe("/teammates?new=true");
    document.body.replaceChildren();
    await open("/chat/m1", { ...person, role: "member" });
    expect(named("button", "Invite a teammate", strip())).toBeUndefined();
  });

  it("is a chat's alone", async () => {
    for (const at of ["/inbox", "/agents", "/teammates", "/"]) {
      await open(at);
      expect(strip(), at).toBeNull();
      document.body.replaceChildren();
    }
  });
});

describe("in the smallest window", () => {
  beforeEach(() => vi.stubGlobal("innerWidth", 390));
  const drawer = () => document.querySelector<HTMLElement>("[role=dialog]");
  const more = () => press("button", "Everything else");

  it("one button at the top opens all that is not the chat", async () => {
    await open();
    expect([strip(), document.querySelector("nav"), drawer()]).toEqual([null, null, null]);
    await more();
    expect(tools(drawer() as HTMLElement)).toEqual([
      ...["Your agent", "Chats", "Computer", "Files", "Reminders"],
    ]);
    const text = drawer()?.textContent;
    for (const word of ["Home", "Inbox2", "Search", "Agents", "Teammates", "Settings"])
      expect(text).toContain(word);
    await key(document.activeElement as Element, "Escape");
    await vi.waitFor(() => expect(drawer()).toBeNull());
  });

  it("a tool of it lies over the chat, with the message box at its foot, and closes", async () => {
    await open();
    await more();
    await press("button", "Files", drawer() as HTMLElement);
    expect(document.querySelector(".app")?.getAttribute("data-wide")).toBe("true");
    // There is nothing beside which it could go back.
    expect(named("button", "Back beside the chat")).toBeUndefined();
    await press("button", "Close");
    expect(document.querySelector(".tool")).toBeNull();
    expect(document.activeElement).toBe(named("button", "Everything else"));
  });

  it("from another page a tool is that of the chat that was open", async () => {
    await open("/inbox");
    await more();
    await press("button", "Chats", drawer() as HTMLElement);
    expect(where).toBe("/chat/m1");
    expect(panel).toMatchObject({ open: true, view: "chats" });
  });

  it("closes as a page in it is followed", async () => {
    await open();
    await more();
    await act(async () => drawer()?.querySelector<HTMLElement>('a[href="/agents"]')?.click());
    expect(where).toBe("/agents");
    await vi.waitFor(() => expect(drawer()).toBeNull());
    // The one that is open already, too.
    await more();
    await act(async () => drawer()?.querySelector<HTMLElement>('a[href="/agents"]')?.click());
    await vi.waitFor(() => expect(drawer()).toBeNull());
  });

  it("Search from it has the window alone, and leaves the keyboard on its button", async () => {
    await open();
    await more();
    const search = drawer()?.querySelector<HTMLElement>("button.side-page");
    await act(async () => {
      search?.focus();
      search?.click();
    });
    const field = () => document.querySelector(".find-field");
    await vi.waitFor(() => expect([drawer()?.className, !!field()]).toEqual(["find", true]));
    await key(field() as Element, "Escape");
    await vi.waitFor(() => expect(document.activeElement).toBe(named("button", "Everything else")));
  });

  it("the Mac app's menu opens it, as there is no sidebar to show", async () => {
    await open();
    await act(async () => void dispatchEvent(new Event("oryxa-hub:toggle-sidebar")));
    expect(drawer()).not.toBeNull();
    onTestFinished(() => document.body.replaceChildren());
  });
});
