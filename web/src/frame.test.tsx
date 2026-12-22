// @vitest-environment happy-dom
// The frame around every page, the Dock badge, and where the Mac app's menu may send people.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { dockBadge } from "./data/frame.ts";
import { FrameView, Removed } from "./frame.tsx";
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

describe("app frame", () => {
  const person = {
    id: "u1",
    email: "a@example.com",
    organizationName: "Acme",
    role: "member",
    standIn: false,
  };
  const frame = (load: Parameters<typeof FrameView>[0]["frame"], reachable = true) =>
    render(
      <FrameView person={person} frame={load} reachable={reachable} onRetry={noop} onSignOut={noop}>
        <p>page</p>
      </FrameView>,
    );
  const data = {
    displayName: null,
    inboxCount: 0,
    agentState: "idle",
  } as const;

  it("shows navigation and who is signed in", async () => {
    const html = await frame(ready(data));
    for (const label of ["Chat", "Agents", "Settings"]) expect(html).toContain(label);
    // Hidden: an approval already shows in its conversation.
    for (const label of ["Today", "Inbox"]) expect(html).not.toContain(label);
    expect(html).toContain("a@example.com");
  });

  it("the account menu has Settings, and signs out", async () => {
    const signOut = vi.fn();
    await draw(
      <FrameView person={person} frame={ready(data)} reachable onRetry={noop} onSignOut={signOut}>
        <p>page</p>
      </FrameView>,
    );
    await press("button", "Aa@example.com, account");
    const rows = [...document.querySelectorAll("[role=menuitem]")].map((row) => row.textContent);
    expect(rows).toEqual(["Settings", "Sign out"]);
    expect(named("menu", "Account")).toBeDefined();
    await press("menuitem", "Sign out");
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("marks the hub's stand-in person, and says when sign-out did not reach the hub", async () => {
    expect(await frame(ready(data))).not.toContain("Stand-in person");
    const standIn = await render(
      <FrameView
        person={{ ...person, standIn: true }}
        frame={ready(data)}
        reachable
        onRetry={noop}
        onSignOut={noop}
        signOutFailed
      >
        <p>page</p>
      </FrameView>,
    );
    expect(standIn).toContain("Stand-in person");
    const local = await render(
      <FrameView
        person={{ ...person, email: null, standIn: true }}
        frame={ready(data)}
        reachable
        onRetry={noop}
        onSignOut={noop}
      >
        <p>page</p>
      </FrameView>,
    );
    expect(local).toContain("Stand-in person");
    const removed = renderToStaticMarkup(<Removed onSignOut={noop} />);
    expect(removed).toContain("Not available.");
    expect(removed).toContain("Sign out");
    expect(removed).not.toContain("<nav");
    expect(standIn).toContain("Sign-out did not reach the hub.");
  });

  it("shows the chosen name instead of the email", async () => {
    expect(await frame(ready({ ...data, displayName: "Sam" }))).toContain("Sam");
  });

  it("says the agent cannot be reached in words, with the page still there", async () => {
    const html = await frame(ready(data), false);
    expect(html).toContain("Cannot reach the hub.");
    expect(html).toContain("Cannot be reached");
    expect(html).toContain("page");
  });

  it("renders while loading", async () => {
    expect(await frame(loading)).toContain("page");
  });

  it("lists the person's conversations newest first, or says there are none", async () => {
    // Nothing until the hub answers, rather than "none" for someone who has some.
    expect(await frame(ready(data))).not.toContain("No conversations yet.");
    const none = await render(
      <FrameView
        person={person}
        frame={ready(data)}
        reachable
        chats={[]}
        onRetry={noop}
        onSignOut={noop}
      >
        <p>page</p>
      </FrameView>,
    );
    expect(none).toContain("No conversations yet.");
    const chats = [
      { id: "c2", title: "Acme renewal", lastActive: new Date().toISOString() },
      { id: "c1", title: "Board update", lastActive: new Date(0).toISOString() },
    ];
    const html = await render(
      <FrameView
        person={person}
        frame={ready(data)}
        reachable
        chats={chats}
        onRetry={noop}
        onSignOut={noop}
      >
        <p>page</p>
      </FrameView>,
    );
    expect(html.indexOf("Acme renewal")).toBeLessThan(html.indexOf("Board update"));
    expect(html).not.toContain("Stand-in data");
    expect(html).not.toContain("No conversations yet.");
  });
});

it("the hidden pages' addresses open a chat: the Mac app's 0.1.0 menu still sends people there", () => {
  const chat = router.routesByPath["/"].options.component;
  expect(router.routesByPath["/today"].options.component).toBe(chat);
  expect(router.routesByPath["/inbox"].options.component).toBe(chat);
});

it("the Mac app's menu may open only a page of this site", () => {
  for (const to of ["/", "/today", "/settings", "/chat/abc"]) expect(isAppPath(to), to).toBe(true);
  for (const to of ["//evil.test", "/\\evil.test", "https://evil.test", "today", "", 7, null]) {
    expect(isAppPath(to), String(to)).toBe(false);
  }
});
