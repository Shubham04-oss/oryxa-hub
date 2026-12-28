// @vitest-environment happy-dom
// The frame around every page, the Dock badge, and where the Mac app's menu may send people.
import { useRouter } from "@tanstack/react-router";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { dockBadge } from "./data/frame.ts";
import { FrameView, Removed } from "./frame.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { isAppPath, router } from "./router.tsx";
import { draw, loading, named, noop, press, ready, render } from "./test-kit.tsx";

describe("the Mac app's Dock badge", () => {
  it("takes a whole number from 0 to 999", () => {
    for (const n of [0, 1, 4, 999]) expect(dockBadge(n)).toBe(n);
  });

  it("refuses anything else", () => {
    for (const v of [-1, 1000, 2.5, Number.NaN, Number.POSITIVE_INFINITY, "4", null, undefined, {}])
      expect(dockBadge(v)).toBeUndefined();
  });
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
        <FrameView
          person={person}
          frame={ready(data)}
          reachable
          onRetry={noop}
          onSignOut={noop}
          {...props}
        >
          {props.children ?? <p>page</p>}
        </FrameView>
      </PanelProvider>
    </AgentsProvider>
  );
  const html = (props?: Partial<Props>) => render(frame(props));

  it("shows the title, a new chat, and who is signed in", async () => {
    const page = await html({ chats: [] });
    expect(page).toContain("New chat</span>");
    // Not said of a conversation the hub has not named yet.
    expect(await html()).not.toContain("New chat</span>");
    expect(page).toContain('href="/chat/');
    expect(page).toContain("a@example.com");
  });

  it("marks the hub's stand-in person, and says when sign-out did not reach the hub", async () => {
    expect(await html()).not.toContain("Stand-in person");
    const standIn = await html({ person: { ...person, standIn: true }, signOutFailed: true });
    expect(standIn).toContain("Stand-in person");
    expect(standIn).toContain("Could not sign out. Try again.");
    expect(await html({ person: { ...person, email: null, standIn: true } })).toContain(
      "Stand-in person",
    );
    const removed = renderToStaticMarkup(<Removed onSignOut={noop} />);
    expect(removed).toContain("You are no longer in this team.");
    expect(removed).toContain("Sign out");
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

  it("marks the open chat in the list, and none on Today and in the Inbox", async () => {
    const chats = [{ id: "c1", title: "Acme renewal", lastActive: new Date().toISOString() }];
    const page = await draw(frame({ chats, children: <Seen /> }), "/chat/c1");
    const marked = () => page.querySelector(".session[aria-current]")?.textContent;
    expect(marked()).toContain("Acme renewal");
    for (const to of ["/today", "/inbox"]) {
      await act(async () => go(to));
      expect(page.textContent).toContain("Acme renewal");
      expect(marked()).toBeUndefined();
    }
  });

  it("shows the person's computer on the pages without a conversation too", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "browser_not_found", error: "No." }, { status: 404 }),
    );
    const page = await draw(frame({ chats: [] }), "/today");
    await press("button", "Showing Chats. Switch");
    await press("tab", "Computer");
    expect(page.querySelector("aside")?.textContent).toContain("Asleep");
    expect(named("button", "Wake it")).toBeDefined();
  });

  it("following a link takes the expanded computer off the next page, and keeps the small window", async () => {
    await draw(frame({ chats: [], children: <Seen /> }), "/today");
    const follow = (to: string) => act(async () => go(to));
    await act(async () => panel.setWide(true));
    await follow("/inbox");
    expect(panel).toMatchObject({ view: "computer", wide: false });
    await act(async () => panel.setWide(true));
    await follow("/chat/c1");
    expect(panel.wide).toBe(false);
    await act(async () => panel.setPip(true));
    await follow("/today");
    expect(panel.pip).toBe(true);
    await follow("/chat/c1");
    await follow("/settings");
    expect(panel.pip).toBe(true);
    // Another conversation is another agent's work.
    await follow("/chat/c2");
    expect(panel.pip).toBe(false);
  });

  it("renders while loading", async () => {
    expect(await html({ frame: loading })).toContain("page");
  });

  it("lists the person's conversations by day, newest first, or says there are none", async () => {
    // Nothing until the hub answers, rather than "none" for someone who has some.
    expect(await html()).not.toContain("No chats yet.");
    expect(await html({ chats: [] })).toContain("No chats yet.");
    const chats = [
      { id: "c2", title: "Acme renewal", lastActive: new Date().toISOString() },
      { id: "c1", title: "Board update", lastActive: new Date(0).toISOString() },
    ];
    const page = await html({ chats });
    const order = ["Today", "Acme renewal", "Now", "Earlier", "Board update", "1 Jan 1970"].map(
      (words) => page.indexOf(words),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(page).not.toContain("Yesterday");
    expect(page).not.toContain("No chats yet.");
  });

  it("a day folds away and comes back", async () => {
    const chats = [{ id: "c2", title: "Acme renewal", lastActive: new Date().toISOString() }];
    const page = await draw(frame({ chats }));
    await press("button", "Today");
    expect(page.textContent).not.toContain("Acme renewal");
    await press("button", "Today");
    expect(page.textContent).toContain("Acme renewal");
  });

  it("its button, and the Mac app's menu, hide and show the panel", async () => {
    const page = await draw(frame());
    expect(named("button", "Your agent")?.getAttribute("aria-expanded")).toBe("true");
    await press("button", "Your agent");
    expect(page.querySelector("aside")).toBeNull();
    expect(named("button", "Your agent")?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => void dispatchEvent(new Event("oryxa-hub:toggle-sidebar")));
    expect(page.querySelector("aside")).not.toBeNull();
  });

  it("hidden with the keyboard in it, the panel leaves it on the button that shows it again", async () => {
    await draw(frame());
    const hide = () => act(async () => void dispatchEvent(new Event("oryxa-hub:toggle-sidebar")));
    await hide();
    expect(document.activeElement).toBe(document.body);
    await hide();
    await act(async () => named("button", "Showing Chats. Switch")?.focus());
    await hide();
    expect(document.activeElement).toBe(named("button", "Your agent"));
  });
});

it("the agents' old addresses open a chat: an older Mac app's menu still sends people there", () => {
  const chat = router.routesByPath["/"].options.component;
  for (const path of ["/agents", "/agents/$id"] as const)
    expect(router.routesByPath[path].options.component, path).toBe(chat);
});

it("the Mac app's menu may open only a page of this site", () => {
  for (const to of ["/", "/today", "/settings", "/chat/abc"]) expect(isAppPath(to), to).toBe(true);
  for (const to of ["//evil.test", "/\\evil.test", "https://evil.test", "today", "", 7, null]) {
    expect(isAppPath(to), String(to)).toBe(false);
  }
});
