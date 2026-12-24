// @vitest-environment happy-dom
// /connected OAuth return page: URL stripping, single completion call, return-path navigation, the
// hand-over to the Mac app, signed-out / 401 redirect through sign-in, and every error state.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import { rememberConnectReturn } from "./data/connections.ts";
import { ConnectedView } from "./pages/connected.tsx";
import { router } from "./router.tsx";
import { draw, noop, press, render } from "./test-kit.tsx";

const person = {
  id: "u1",
  email: "a@example.com",
  organizationName: "Acme",
  role: "member",
  standIn: false,
};

const baseHub: Record<string, object> = {
  health: { ok: true },
  "hub/frame": { displayName: "Asha", inboxCount: 0 },
  "hub/agents": {
    agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
  },
  "hub/profile": {
    profile: { name: "", timeZone: "", workStart: "", workEnd: "", quietStart: "", quietEnd: "" },
  },
  "hub/conversations": { conversations: [] },
  "hub/connections": { apps: [] },
};

const assign = vi.fn();

beforeEach(() => {
  // happy-dom would try to load the oryxa:// address
  assign.mockReset();
  vi.spyOn(window.location, "assign").mockImplementation(assign);
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.classList.remove("mac-app");
  delete window.thisMac;
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

function ConnectedHarness(props: {
  app: typeof router;
  sessionOverrides: Partial<Session>;
  onExpire: () => void;
}) {
  const [status, setStatus] = useState<Session["status"]>(
    props.sessionOverrides.status ?? "signed-in",
  );
  const [who, setWho] = useState(
    "person" in props.sessionOverrides ? props.sessionOverrides.person : person,
  );
  const session: Session = {
    reload: vi.fn(),
    expire: () => {
      props.onExpire();
      setWho(undefined);
      setStatus("signed-out");
    },
    refresh: vi.fn(async () => false),
    signOut: vi.fn(),
    signOutFailed: false,
    ...props.sessionOverrides,
    status,
    person: who,
  };
  return (
    <SessionProvider value={session}>
      <RouterProvider router={props.app} />
    </SessionProvider>
  );
}

async function openConnected(url: string, sessionOverrides: Partial<Session> = {}) {
  window.history.replaceState(null, "", url);
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
  }) as unknown as typeof router;
  const expireSpy = vi.fn();
  const page = document.body.appendChild(document.createElement("div"));
  const root = createRoot(page);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    page.remove();
  });
  await act(async () =>
    root.render(
      <ConnectedHarness app={app} sessionOverrides={sessionOverrides} onExpire={expireSpy} />,
    ),
  );
  return { app, page, expireSpy };
}

describe("ConnectedView", () => {
  it("renders working, done, expired, wrong-person and failed states", async () => {
    expect(await render(<ConnectedView state={{ status: "working" }} onRetry={noop} />)).toContain(
      "Connecting your app…",
    );

    const done = await render(
      <ConnectedView state={{ status: "done", app: "Gmail" }} onRetry={noop} />,
    );
    expect(done).toContain("Gmail is connected. Go back to Oryxa Hub.");

    const expired = await render(<ConnectedView state={{ status: "expired" }} onRetry={noop} />);
    expect(expired).toContain("That link has expired.");
    expect(expired).toContain("Connect again");
    expect(expired).toContain('href="/settings?tab=apps"');

    const wrong = await render(<ConnectedView state={{ status: "wrong-person" }} onRetry={noop} />);
    expect(wrong).toContain("This link was started by someone else. Nothing was connected.");
    expect(wrong).toContain("Settings");
    expect(wrong).toContain('href="/settings?tab=apps"');

    const retry = vi.fn();
    const failed = await draw(<ConnectedView state={{ status: "failed" }} onRetry={retry} />);
    expect(failed.textContent).toContain("That did not work.");
    await press("button", "Try again", failed);
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("ConnectedPage", () => {
  it("strips session_uri and completes once in the browser the person chose", async () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url === "/eve/v1/hub/connections/complete") {
        return Response.json({ app: "googlecalendar" });
      }
      return Response.json({ ok: true });
    });

    const { page } = await openConnected("/connected?session_uri=secret_tok_1&finish=here");
    expect(replaceSpy).toHaveBeenCalled();
    expect(window.location.pathname).toBe("/connected");
    expect(window.location.search).not.toContain("session_uri");

    await vi.waitFor(() =>
      expect(page.textContent).toContain("Google Calendar is connected. Go back to Oryxa Hub."),
    );
    expect(calls).toEqual([
      {
        url: "/eve/v1/hub/connections/complete",
        method: "POST",
        body: { sessionUri: "secret_tok_1" },
      },
    ]);
  });

  it("navigates straight back to a saved chat return path in the same browser", async () => {
    rememberConnectReturn("u1", "/chat/c42");
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/eve/v1/hub/connections/complete") return Response.json({ app: "gmail" });
      const answer = baseHub[url.replace("/eve/v1/", "")];
      return answer
        ? Response.json(answer)
        : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
    });

    const { app } = await openConnected("/connected?session_uri=tok_chat");
    await vi.waitFor(() => expect(app.state.location.pathname).toBe("/chat/c42"));
    expect(sessionStorage.getItem("oryxa.connectReturn:u1")).toBeNull();
  });

  it("navigates straight back to Settings when started from Settings → Apps", async () => {
    rememberConnectReturn("u1", "/settings?tab=apps");
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/eve/v1/hub/connections/complete") return Response.json({ app: "linear" });
      const answer = baseHub[url.replace("/eve/v1/", "")];
      return answer
        ? Response.json(answer)
        : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
    });

    const { app } = await openConnected("/connected?session_uri=tok_settings");
    await vi.waitFor(() => expect(app.state.location.pathname).toBe("/settings"));
    expect(app.state.location.search).toEqual({ tab: "apps" });
  });

  it("redirects signed-out visitors to /sign-in preserving the return flow", async () => {
    rememberConnectReturn("u1", "/chat/c42");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { app } = await openConnected("/connected?session_uri=tok_out", {
      status: "signed-out",
      person: undefined,
    });
    await vi.waitFor(() => expect(app.state.location.pathname).toBe("/sign-in"));
    expect(app.state.location.search).toEqual({
      returnTo: "/connected?session_uri=tok_out&finish=here",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("redirects cleanly to /sign-in when completeConnection answers 401", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "sign_in_required", error: "Sign in." }, { status: 401 }),
    );
    const { app, expireSpy } = await openConnected("/connected?session_uri=tok_401&finish=here");
    await vi.waitFor(() => expect(app.state.location.pathname).toBe("/sign-in"));
    expect(expireSpy).toHaveBeenCalledOnce();
    expect(app.state.location.search).toEqual({
      returnTo: "/connected?session_uri=tok_401&finish=here",
    });
  });

  it("renders link_expired (404), wrong_person (409), and recovers on Try again after 502", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "link_expired", error: "Expired." }, { status: 404 }),
    );
    const expired = await openConnected("/connected?session_uri=tok_exp&finish=here");
    await vi.waitFor(() => expect(expired.page.textContent).toContain("That link has expired."));
    expect(expired.page.textContent).toContain("Connect again");

    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "wrong_person", error: "Wrong." }, { status: 409 }),
    );
    const wrong = await openConnected("/connected?session_uri=tok_wrong&finish=here");
    await vi.waitFor(() =>
      expect(wrong.page.textContent).toContain(
        "This link was started by someone else. Nothing was connected.",
      ),
    );

    let tries = 0;
    const seenUris: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      tries += 1;
      seenUris.push(JSON.parse(String(init?.body)).sessionUri);
      if (tries === 1) {
        return Response.json(
          { ok: false, code: "apps_unavailable", error: "Down." },
          { status: 502 },
        );
      }
      return Response.json({ app: "notion" });
    });
    const failed = await openConnected("/connected?session_uri=tok_retry&finish=here");
    await vi.waitFor(() => expect(failed.page.textContent).toContain("That did not work."));
    expect(window.location.search).not.toContain("session_uri");

    // Retrying still has the stripped session_uri in memory and succeeds.
    await press("button", "Try again", failed.page);
    await vi.waitFor(() =>
      expect(failed.page.textContent).toContain("Notion is connected. Go back to Oryxa Hub."),
    );
    expect(seenUris).toEqual(["tok_retry", "tok_retry"]);
  });

  it("shows expired without calling the hub when session_uri is absent", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { page } = await openConnected("/connected");
    await vi.waitFor(() => expect(page.textContent).toContain("That link has expired."));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/** The hub, noting every session_uri it is asked to complete. */
function completing(app = "gmail") {
  const uris: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/eve/v1/hub/connections/complete") {
      uris.push(JSON.parse(String(init?.body)).sessionUri);
      return Response.json({ app });
    }
    const answer = baseHub[url.replace("/eve/v1/", "")];
    return answer
      ? Response.json(answer)
      : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
  });
  return uris;
}

describe("a browser that did not start the connection", () => {
  const uri = "https://c.test/s?a=1&b=2+3";
  const from = `/connected?session_uri=${encodeURIComponent(uri)}`;
  const link = `oryxa://connected?session_uri=${encodeURIComponent(uri)}`;

  it("hands it to the Mac app once, and spends nothing itself", async () => {
    const uris = completing();
    const { app, page } = await openConnected(from);
    expect(page.textContent).toContain("Finish connecting in Oryxa Hub");
    const open = page.querySelector<HTMLAnchorElement>("a.btn.do");
    expect(open?.textContent).toBe("Open Oryxa Hub");
    expect(open?.getAttribute("href")).toBe(link);
    expect(assign.mock.calls).toEqual([[link]]);
    expect(window.location.pathname + window.location.search).toBe("/connected");
    expect(uris).toEqual([]);
    expect(app.state.location.pathname).toBe("/connected");
  });

  it("does not ask someone signed out here to sign in", async () => {
    const uris = completing();
    const { app, page } = await openConnected(from, { status: "signed-out", person: undefined });
    expect(page.textContent).toContain("Finish connecting in Oryxa Hub");
    expect(app.state.location.pathname).toBe("/connected");
    expect(uris).toEqual([]);
  });

  it("finishes here when the person says so", async () => {
    const uris = completing();
    const { page } = await openConnected(from);
    await press("button", "Finish in this browser", page);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("Gmail is connected. Go back to Oryxa Hub."),
    );
    expect(uris).toEqual([uri]);
    expect(assign).toHaveBeenCalledOnce();
  });

  it("signs them in first if it must, and doesn't ask again after", async () => {
    const uris = completing();
    const out = await openConnected(from, { status: "signed-out", person: undefined });
    await press("button", "Finish in this browser", out.page);
    await vi.waitFor(() => expect(out.app.state.location.pathname).toBe("/sign-in"));
    const { returnTo } = out.app.state.location.search as { returnTo: string };

    const back = await openConnected(returnTo);
    await vi.waitFor(() => expect(back.page.textContent).toContain("Gmail is connected."));
    expect(uris).toEqual([uri]);
    expect(assign).toHaveBeenCalledOnce();
  });
});

describe("inside the Mac app", () => {
  it.each([
    ["the mac-app class", () => document.documentElement.classList.add("mac-app")],
    ["the bridge", () => Object.assign(window, { thisMac: {} })],
  ])("finishes at once, told by %s, and goes back to the chat", async (_by, mark) => {
    mark();
    rememberConnectReturn("u1", "/chat/c42");
    const uris = completing();
    const { app } = await openConnected("/connected?session_uri=tok_mac");
    await vi.waitFor(() => expect(app.state.location.pathname).toBe("/chat/c42"));
    expect(uris).toEqual(["tok_mac"]);
    expect(assign).not.toHaveBeenCalled();
  });

  it("goes to Settings → Apps when a link opened the app and no page was open before", async () => {
    document.documentElement.classList.add("mac-app");
    completing();
    const { app } = await openConnected("/connected?session_uri=tok_cold");
    await vi.waitFor(() => expect(app.state.location.pathname).toBe("/settings"));
    expect(app.state.location.search).toEqual({ tab: "apps" });
  });

  it("finishes a second link that arrives while the first one's failure still shows", async () => {
    document.documentElement.classList.add("mac-app");
    const uris: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      uris.push(JSON.parse(String(init?.body)).sessionUri);
      return Response.json({ ok: false, code: "link_expired", error: "Expired." }, { status: 404 });
    });
    const { app, page } = await openConnected("/connected?session_uri=tok_first");
    await vi.waitFor(() => expect(page.textContent).toContain("That link has expired."));
    // as main.tsx does for the Mac app's oryxa-hub:navigate
    await act(async () => app.history.push("/connected?session_uri=tok%2Bsecond"));
    await vi.waitFor(() => expect(uris).toEqual(["tok_first", "tok+second"]));
  });
});
