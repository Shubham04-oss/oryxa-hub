// @vitest-environment happy-dom
// Settings → Apps: loading, focus refresh, hiding when unconfigured, connecting, disconnecting
// with confirmation, reconnecting, error recovery and the Mac privacy disclosure.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import type { ConnectedApp } from "./data/connections.ts";
import { APP_PRIVACY_NOTE, AppsTab, AppsView, useConnections } from "./pages/apps.tsx";
import { SettingsView } from "./pages/settings.tsx";
import { router } from "./router.tsx";
import {
  asMacApp,
  draw,
  loading,
  named,
  noop,
  notAvailable,
  press,
  ready,
  render,
  unreachable,
} from "./test-kit.tsx";

const person = {
  id: "u1",
  email: "a@example.com",
  organizationName: "Acme",
  role: "member",
  standIn: false,
};

const sampleApps: ConnectedApp[] = [
  {
    app: "gmail",
    name: "Gmail",
    description: "Read, search and send emails",
    state: "not_connected",
  },
  {
    app: "googlecalendar",
    name: "Google Calendar",
    description: "Check and manage events",
    state: "connected",
  },
  {
    app: "slack",
    name: "Slack",
    description: "Read and post Slack messages",
    state: "needs_reconnect",
  },
  {
    app: "notion",
    name: "Notion",
    description: "Search and edit Notion pages",
    state: "not_connected",
  },
  {
    app: "linear",
    name: "Linear",
    description: "Track and create Linear issues",
    state: "connected",
  },
];

const settings = {
  profile: {
    name: "Asha",
    timeZone: "Asia/Kolkata",
    workStart: "09:00",
    workEnd: "18:00",
    quietStart: "22:00",
    quietEnd: "08:00",
  },
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

describe("AppsView", () => {
  it("renders loading, error with Try again, not available, and empty states", async () => {
    expect(
      await render(<AppsView load={loading} retry={noop} onConnect={noop} onDisconnect={noop} />),
    ).toContain("Loading");

    const retry = vi.fn();
    const down = await draw(
      <AppsView load={unreachable} retry={retry} onConnect={noop} onDisconnect={noop} />,
    );
    expect(down.textContent).toContain("Cannot reach your apps.");
    await press("button", "Try again", down);
    expect(retry).toHaveBeenCalledOnce();

    expect(
      await render(
        <AppsView load={notAvailable} retry={noop} onConnect={noop} onDisconnect={noop} />,
      ),
    ).toContain("Not available.");

    expect(
      await render(<AppsView load={ready([])} retry={noop} onConnect={noop} onDisconnect={noop} />),
    ).toContain("No apps available.");
  });

  it("renders each app state cleanly with scope description and Mac privacy disclosure", async () => {
    const onConnect = vi.fn();
    const onDisconnect = vi.fn();
    const at = await draw(
      <AppsView
        load={ready(sampleApps)}
        retry={noop}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
      />,
    );
    expect(at.textContent).toContain(APP_PRIVACY_NOTE);

    const gmail = named("group", "Gmail", at) as HTMLElement;
    expect(gmail.textContent).toContain("Read, search and send emails");
    expect(named("button", "Connect", gmail)).toBeDefined();
    await press("button", "Connect", gmail);
    expect(onConnect).toHaveBeenCalledWith("gmail");

    const calendar = named("group", "Google Calendar", at) as HTMLElement;
    expect(calendar.textContent).toContain("Check and manage events");
    expect(calendar.textContent).toContain("Connected");
    expect(named("button", "Disconnect", calendar)).toBeDefined();

    const slack = named("group", "Slack", at) as HTMLElement;
    expect(slack.textContent).toContain("Sign in again to keep using Slack.");
    await press("button", "Reconnect", slack);
    expect(onConnect).toHaveBeenCalledWith("slack");
    // An app whose sign-in ran out can also be let go.
    await press("button", "Disconnect", slack);
    const dialog = document.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(dialog.textContent).toContain("Disconnect Slack?");
    expect(dialog.textContent).not.toContain("Keep connected");
    await press("button", "Disconnect", dialog);
    expect(onDisconnect).toHaveBeenCalledExactlyOnceWith("slack");
  });

  it("shows Opening… on a waiting button while starting OAuth", async () => {
    const at = await draw(
      <AppsView
        load={ready(sampleApps)}
        retry={noop}
        connecting="gmail"
        onConnect={noop}
        onDisconnect={noop}
      />,
    );
    const gmail = named("group", "Gmail", at) as HTMLElement;
    expect(gmail.textContent).toContain("Opening Gmail…");
    expect(named("button", "Connect", gmail)).toBeUndefined();
    const waiting = named("button", "Opening…", gmail);
    expect(waiting).toBeDefined();
    expect(waiting?.getAttribute("aria-disabled")).toBe("true");
  });

  it("asks before disconnecting an app, not in red, as it can be connected again", async () => {
    const onDisconnect = vi.fn();
    const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
    const at = await draw(
      <AppsView
        load={ready(sampleApps)}
        retry={noop}
        onConnect={noop}
        onDisconnect={onDisconnect}
      />,
    );
    const calendar = named("group", "Google Calendar", at) as HTMLElement;
    await press("button", "Disconnect", calendar);
    await settle();
    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(dialog.textContent).toContain("Disconnect Google Calendar?");
    expect(named("button", "Disconnect", dialog)?.className).not.toContain("danger");

    // Cancelling disconnects nothing.
    await press("button", "Keep connected", dialog);
    await settle();
    expect(onDisconnect).not.toHaveBeenCalled();

    // Confirming calls onDisconnect with the app id.
    await press("button", "Disconnect", calendar);
    await settle();
    const again = document.querySelector("[role=alertdialog]") as HTMLElement;
    await press("button", "Disconnect", again);
    await settle();
    expect(onDisconnect).toHaveBeenCalledExactlyOnceWith("googlecalendar");
  });

  it("shows action error notice with Try again", async () => {
    const retryAction = vi.fn();
    const at = await draw(
      <AppsView
        load={ready(sampleApps)}
        retry={noop}
        actionFailed
        onConnect={noop}
        onDisconnect={noop}
        onRetryAction={retryAction}
      />,
    );
    expect(at.querySelector("[role=alert]")?.textContent).toContain("Cannot reach your apps.");
    await press("button", "Try again", at);
    expect(retryAction).toHaveBeenCalledOnce();
  });
});

describe("AppsTab interactions", () => {
  it("starts OAuth, remembers return path, opens the URL, and clears Opening on focus", async () => {
    const opened: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT" && url === "/eve/v1/hub/connections/gmail") {
        return Response.json({ url: "https://oauth.example/gmail" });
      }
      return Response.json({ ok: true });
    });
    const at = await draw(
      <AppsTab
        person="u1"
        load={ready(sampleApps)}
        retry={noop}
        onUpdate={noop}
        openUrl={(url) => opened.push(url)}
      />,
    );
    const gmail = named("group", "Gmail", at) as HTMLElement;
    const button = named("button", "Connect", gmail) as HTMLButtonElement;
    button.focus();
    expect(document.activeElement).toBe(button);
    await press("button", "Connect", gmail);
    expect(opened).toEqual(["https://oauth.example/gmail"]);
    expect(sessionStorage.getItem("oryxa.connectReturn:u1")).toBe("/settings?tab=apps");
    expect(gmail.textContent).toContain("Opening Gmail…");
    // The same button stays mounted as a waiting button so keyboard focus never drops to <body>.
    expect(named("button", "Opening…", gmail)).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);

    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(gmail.textContent).not.toContain("Opening Gmail…");
    expect(named("button", "Connect", gmail)).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it("shows error with Try again when startConnection returns 502 and recovers on retry", async () => {
    let calls = 0;
    const opened: string[] = [];
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json({ ok: false, code: "apps_unavailable" }, { status: 502 });
      }
      return Response.json({ url: "https://oauth.example/gmail" });
    });
    const at = await draw(
      <AppsTab
        person="u1"
        load={ready(sampleApps)}
        retry={noop}
        onUpdate={noop}
        openUrl={(url) => opened.push(url)}
      />,
    );
    await press("button", "Connect", named("group", "Gmail", at) as HTMLElement);
    expect(at.textContent).toContain("Cannot reach your apps.");
    expect(opened).toEqual([]);

    await press("button", "Try again", at);
    expect(opened).toEqual(["https://oauth.example/gmail"]);
    expect(at.textContent).not.toContain("Cannot reach your apps.");
  });

  it("disconnects an app via DELETE and updates the list state", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      methods.push(`${init?.method} ${url}`);
      return Response.json({ ok: true });
    });
    let current = sampleApps;
    const onUpdate = vi.fn((change: (apps: readonly ConnectedApp[]) => readonly ConnectedApp[]) => {
      current = [...change(current)];
    });
    const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
    const at = await draw(
      <AppsTab person="u1" load={ready(sampleApps)} retry={noop} onUpdate={onUpdate} />,
    );
    await press("button", "Disconnect", named("group", "Google Calendar", at) as HTMLElement);
    await settle();
    await press(
      "button",
      "Disconnect",
      document.querySelector("[role=alertdialog]") as HTMLElement,
    );
    await settle();
    expect(methods).toEqual(["DELETE /eve/v1/hub/connections/googlecalendar"]);
    expect(current.find((a) => a.app === "googlecalendar")?.state).toBe("not_connected");
  });

  it("treats 404 connection_not_found on Disconnect as already disconnected with no error", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { ok: false, code: "connection_not_found", error: "That app is not connected." },
        { status: 404 },
      ),
    );
    let current = sampleApps;
    const onUpdate = vi.fn((change: (apps: readonly ConnectedApp[]) => readonly ConnectedApp[]) => {
      current = [...change(current)];
    });
    const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
    const at = await draw(
      <AppsTab person="u1" load={ready(sampleApps)} retry={noop} onUpdate={onUpdate} />,
    );
    await press("button", "Disconnect", named("group", "Google Calendar", at) as HTMLElement);
    await settle();
    await press(
      "button",
      "Disconnect",
      document.querySelector("[role=alertdialog]") as HTMLElement,
    );
    await settle();
    expect(current.find((a) => a.app === "googlecalendar")?.state).toBe("not_connected");
    expect(at.querySelector("[role=alert]")).toBeNull();
  });
});

type Update = ReturnType<typeof useConnections>[2];
function AppsHere({ seen }: { seen: (update: Update) => void }) {
  const [load, retry, onUpdate] = useConnections();
  seen(onUpdate);
  return <AppsTab person="u1" load={load} retry={retry} onUpdate={onUpdate} />;
}

describe("the list of apps, read again meanwhile", () => {
  /** The page, where each read of the list answers only when it is told to. */
  async function page() {
    const reads: ((apps: readonly ConnectedApp[]) => Promise<void>)[] = [];
    vi.stubGlobal("fetch", (_: string, init?: RequestInit) =>
      init?.method === "DELETE"
        ? Promise.resolve(Response.json({ ok: true }))
        : new Promise((answer) => {
            reads.push((apps) => act(async () => answer(Response.json({ apps }))));
          }),
    );
    let update: Update = noop;
    const at = await draw(
      <AppsHere
        seen={(given) => {
          update = given;
        }}
      />,
    );
    return { at, reads, update: () => act(async () => update((all) => all)) };
  }

  it("does not bring back an app just disconnected from a list asked for before", async () => {
    const { at, reads } = await page();
    await reads[0]?.(sampleApps);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    const slack = () => named("group", "Slack", at) as HTMLElement;
    await press("button", "Disconnect", slack());
    await press(
      "button",
      "Disconnect",
      document.querySelector("[role=alertdialog]") as HTMLElement,
    );
    await vi.waitFor(() => expect(named("button", "Connect", slack())).toBeDefined());
    await reads[1]?.(sampleApps);
    expect(named("button", "Connect", slack())).toBeDefined();
    // One asked for after it is believed again.
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await reads[2]?.(sampleApps);
    expect(named("button", "Reconnect", slack())).toBeDefined();
  });

  it("still takes the list it is waiting for, when it has none to show", async () => {
    const { at, reads, update } = await page();
    await update();
    await reads[0]?.(sampleApps);
    expect(named("group", "Slack", at)).toBeDefined();
  });
});

describe("Settings → Apps tab integration", () => {
  it("hides the Apps tab cleanly when apps are not configured (NotAvailable)", async () => {
    const at = await draw(
      <SettingsView
        load={ready(settings)}
        retry={noop}
        apps={notAvailable}
        person={person}
        tab="apps"
        onSignOut={noop}
        onExport={noop}
      />,
    );
    expect(named("tab", "Apps", at)).toBeUndefined();
    expect(named("tab", "You", at)?.getAttribute("aria-selected")).toBe("true");
  });

  it("loads connections when Settings opens and refreshes when the window regains focus", async () => {
    asMacApp();
    let state: "not_connected" | "connected" = "not_connected";
    let connectionFetches = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "health") return Response.json({ ok: true });
      if (path === "hub/frame") return Response.json({ displayName: "Asha", inboxCount: 0 });
      if (path === "hub/agents")
        return Response.json({
          agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
        });
      if (path === "hub/profile") return Response.json(settings);
      if (path === "hub/conversations") return Response.json({ conversations: [] });
      if (path === "hub/connections") {
        connectionFetches += 1;
        return Response.json({
          apps: [{ app: "gmail", name: "Gmail", description: "Read and send emails", state }],
        });
      }
      return Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
    });

    const app = createRouter({
      routeTree: router.routeTree,
      history: createMemoryHistory({ initialEntries: ["/settings?tab=apps"] }),
    }) as unknown as typeof router;
    const session = { status: "signed-in", person } as unknown as Session;
    const page = document.body.appendChild(document.createElement("div"));
    const root = createRoot(page);
    onTestFinished(async () => {
      await act(async () => root.unmount());
      page.remove();
    });
    await act(async () =>
      root.render(
        <SessionProvider value={session}>
          <RouterProvider router={app} />
        </SessionProvider>,
      ),
    );

    await vi.waitFor(() => expect(named("tab", "Apps")).toBeDefined());
    expect(named("group", "Gmail")?.textContent).toContain("Connect");
    expect(connectionFetches).toBe(1);

    state = "connected";
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(named("group", "Gmail")?.textContent).toContain("Connected"));
    expect(connectionFetches).toBe(2);
  });

  it("hides the Apps tab in SettingsPage when the hub answers 404 not_configured", async () => {
    asMacApp();
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "health") return Response.json({ ok: true });
      if (path === "hub/frame") return Response.json({ displayName: "Asha", inboxCount: 0 });
      if (path === "hub/agents")
        return Response.json({
          agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
        });
      if (path === "hub/profile") return Response.json(settings);
      if (path === "hub/conversations") return Response.json({ conversations: [] });
      if (path === "hub/connections") {
        return Response.json({ ok: false, code: "not_configured", error: "No." }, { status: 404 });
      }
      return Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
    });

    const app = createRouter({
      routeTree: router.routeTree,
      history: createMemoryHistory({ initialEntries: ["/settings"] }),
    }) as unknown as typeof router;
    const session = { status: "signed-in", person } as unknown as Session;
    const page = document.body.appendChild(document.createElement("div"));
    const root = createRoot(page);
    onTestFinished(async () => {
      await act(async () => root.unmount());
      page.remove();
    });
    await act(async () =>
      root.render(
        <SessionProvider value={session}>
          <RouterProvider router={app} />
        </SessionProvider>,
      ),
    );
    await vi.waitFor(() => expect(named("tab", "Account")).toBeDefined());
    expect(named("tab", "Apps")).toBeUndefined();
  });

  it("keeps the Apps tab mounted and selected during a Try again reload from /settings", async () => {
    asMacApp();
    let calls = 0;
    let finishRetry = (_response: Response) => {};
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "health") return Response.json({ ok: true });
      if (path === "hub/frame") return Response.json({ displayName: "Asha", inboxCount: 0 });
      if (path === "hub/agents")
        return Response.json({
          agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
        });
      if (path === "hub/profile") return Response.json(settings);
      if (path === "hub/conversations") return Response.json({ conversations: [] });
      // The page behind Settings: without a day it has no "Try again" of its own.
      if (path === "hub/today")
        return Response.json({ ok: false, code: "not_configured", error: "No." }, { status: 404 });
      if (path === "hub/connections") {
        calls += 1;
        if (calls === 1) {
          return Response.json({ ok: false, code: "apps_unavailable" }, { status: 502 });
        }
        return new Promise<Response>((resolve) => {
          finishRetry = resolve;
        });
      }
      return Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
    });

    const app = createRouter({
      routeTree: router.routeTree,
      history: createMemoryHistory({ initialEntries: ["/settings"] }),
    }) as unknown as typeof router;
    const session = { status: "signed-in", person } as unknown as Session;
    const page = document.body.appendChild(document.createElement("div"));
    const root = createRoot(page);
    onTestFinished(async () => {
      await act(async () => root.unmount());
      page.remove();
    });
    await act(async () =>
      root.render(
        <SessionProvider value={session}>
          <RouterProvider router={app} />
        </SessionProvider>,
      ),
    );

    const dialog = () => document.querySelector(".settings") as HTMLElement;
    await vi.waitFor(() => expect(named("tab", "Apps")).toBeDefined());
    await press("tab", "Apps");
    expect(named("tab", "Apps")?.getAttribute("aria-selected")).toBe("true");
    expect(dialog().textContent).toContain("Cannot reach your apps.");

    // Clicking Try again enters loading, yet keeps the Apps tab mounted and selected (never jumping to You).
    await press("button", "Try again");
    expect(named("tab", "Apps")).toBeDefined();
    expect(named("tab", "Apps")?.getAttribute("aria-selected")).toBe("true");
    expect(dialog().textContent).toContain("Loading");

    await act(async () =>
      finishRetry(
        Response.json({
          apps: [
            {
              app: "gmail",
              name: "Gmail",
              description: "Read and send emails",
              state: "not_connected",
            },
          ],
        }),
      ),
    );
    await vi.waitFor(() => expect(named("group", "Gmail")).toBeDefined());
    expect(named("tab", "Apps")?.getAttribute("aria-selected")).toBe("true");
  });
});
