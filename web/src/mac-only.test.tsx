// @vitest-environment happy-dom
// macOS-only web gate: outside the Mac app every app route shows MacOnlyPage without firing
// /eve/v1/auth/me or /eve/v1/hub/* requests; /connected and /invite render Mac-only handoffs;
// inside the Mac app every route and Auth behave end-to-end.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Auth } from "./auth.tsx";
import { isMacApp, MAC_DOWNLOAD_URL, type ThisMac } from "./data/this-mac.ts";
import { MacOnlyPage } from "./pages/mac-only.tsx";
import { router } from "./router.tsx";
import { asMacApp, render } from "./test-kit.tsx";

const hubAnswers: Record<string, object> = {
  "auth/me": {
    person: "u1",
    email: "ada@example.com",
    organization: { id: "o1", name: "Acme" },
    role: "member",
    standIn: false,
  },
  health: { ok: true },
  "hub/frame": { displayName: "Ada", inboxCount: 0 },
  "hub/agents": {
    agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
  },
  "hub/profile": {
    profile: {
      name: "Ada",
      timeZone: "",
      workStart: "",
      workEnd: "",
      quietStart: "",
      quietEnd: "",
    },
  },
  "hub/conversations": { conversations: [] },
  "hub/connections": { apps: [] },
};

const assign = vi.fn();

beforeEach(() => {
  assign.mockReset();
  vi.spyOn(window.location, "assign").mockImplementation(assign);
  document.documentElement.classList.remove("mac-app");
  delete window.thisMac;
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

async function mountApp(path: string) {
  window.history.replaceState(null, "", path);
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  }) as unknown as typeof router;
  const page = document.body.appendChild(document.createElement("div"));
  const root = createRoot(page);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    page.remove();
  });
  await act(async () =>
    root.render(
      <Auth>
        <RouterProvider router={app} />
      </Auth>,
    ),
  );
  return { app, page };
}

describe("isMacApp", () => {
  it("returns false in a regular browser and true when marked by class or window.thisMac", () => {
    expect(isMacApp()).toBe(false);

    document.documentElement.classList.add("mac-app");
    expect(isMacApp()).toBe(true);
    document.documentElement.classList.remove("mac-app");
    expect(isMacApp()).toBe(false);

    window.thisMac = {} as ThisMac;
    expect(isMacApp()).toBe(true);
  });
});

describe("MacOnlyPage", () => {
  it("renders the monochrome macOS landing screen with Download and Open Oryxa Hub links", async () => {
    const html = await render(<MacOnlyPage />);
    expect(html).toContain("Oryxa Hub");
    expect(html).toContain("Oryxa Hub runs on macOS.");
    expect(html).toContain("Download for Mac");
    expect(html).toContain(`href="${MAC_DOWNLOAD_URL}"`);
    expect(html).toContain("Open Oryxa Hub");
    expect(html).toContain('href="oryxa://open"');
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<input");
  });
});

describe("regular browser gate", () => {
  it.each([
    "/",
    "/sign-in",
    "/sign-up",
    "/chat/abc",
    "/settings",
    "/today",
    "/inbox",
    "/agents",
    "/agents/a1",
    "/unknown-page",
  ])(
    "shows MacOnlyPage on %s and makes zero /eve/v1/auth/me or /eve/v1/hub/* calls",
    async (path) => {
      const fetchSpy = vi.fn(async () => Response.json({ ok: true }));
      vi.stubGlobal("fetch", fetchSpy);

      const { app, page } = await mountApp(path);

      expect(page.textContent).toContain("Oryxa Hub runs on macOS.");
      expect(page.querySelector<HTMLAnchorElement>("a.btn.do")?.getAttribute("href")).toBe(
        MAC_DOWNLOAD_URL,
      );
      expect(page.querySelector<HTMLAnchorElement>("a.btn.other")?.getAttribute("href")).toBe(
        "oryxa://open",
      );
      expect(page.querySelector("form")).toBeNull();
      expect(page.querySelector("input")).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
      if (path === "/") expect(app.state.location.pathname).toBe("/");
    },
  );

  it("allows /connected handoff without calling /eve/v1/auth/me", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { page } = await mountApp("/connected?session_uri=tok_browser");

    expect(page.textContent).toContain("Finish connecting in Oryxa Hub");
    expect(page.querySelector<HTMLAnchorElement>("a.btn.do")?.getAttribute("href")).toBe(
      "oryxa://connected?session_uri=tok_browser",
    );
    expect(page.textContent).not.toContain("Finish in this browser");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("allows /invite public lookup without calling /eve/v1/auth/me", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return Response.json({
        ok: true,
        state: "pending",
        organizationName: "Acme",
        email: "new@example.com",
        expiresAt: "2026-12-31T00:00:00.000Z",
      });
    });

    const { page } = await mountApp("/invite?token=tok_inv");

    await vi.waitFor(() => expect(page.textContent).toContain("Join Acme"));
    expect(page.querySelector<HTMLAnchorElement>("a.btn.do")?.getAttribute("href")).toBe(
      "oryxa://invite?token=tok_inv",
    );
    expect(page.querySelector<HTMLAnchorElement>("a.btn.other")?.getAttribute("href")).toBe(
      MAC_DOWNLOAD_URL,
    );
    expect(urls).toEqual(["/eve/v1/auth/invite/lookup"]);
  });
});

describe("inside the Mac app", () => {
  const stubHub = (extra: Record<string, () => Response> = {}) => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      const path = url.replace("/eve/v1/", "");
      if (extra[path]) return extra[path]();
      const answer = hubAnswers[path];
      return answer
        ? Response.json(answer)
        : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
    });
    return urls;
  };

  it.each([
    ["the mac-app class", () => asMacApp()],
    [
      "window.thisMac",
      () =>
        Object.assign(window, {
          thisMac: {
            version: async () => "0.1.0",
            check: async () => ({ status: "not_installed" as const }),
            signIn: async () => ({ status: "not_installed" as const }),
            openWorkspace: async () => {},
            opensAtLogin: async () => false,
            openAtLogin: async () => {},
          } satisfies ThisMac,
        }),
    ],
  ])("runs Auth and opens / -> chat end-to-end when detected by %s", async (_by, mark) => {
    mark();
    const urls = stubHub();

    const { app, page } = await mountApp("/");

    await vi.waitFor(() => expect(app.state.location.pathname).toMatch(/^\/chat\//));
    expect(urls).toContain("/eve/v1/auth/me");
    expect(page.textContent).not.toContain("Oryxa Hub runs on macOS.");
    expect(page.querySelector(".composer textarea")).not.toBeNull();
  });

  it("renders /sign-in, /settings, /connected, and /invite end-to-end inside the Mac app", async () => {
    asMacApp();

    // /sign-in when signed out
    stubHub({
      "auth/me": () =>
        Response.json({ ok: false, code: "sign_in_required", error: "Sign in." }, { status: 401 }),
    });
    const signIn = await mountApp("/sign-in");
    await vi.waitFor(() => expect(signIn.page.textContent).toContain("Send code"));
    expect(signIn.page.textContent).not.toContain("Oryxa Hub runs on macOS.");

    // /settings when signed in (Settings renders in a portal on document.body)
    stubHub();
    const settings = await mountApp("/settings");
    await vi.waitFor(() => expect(document.querySelector(".settings")).not.toBeNull());
    expect(settings.page.textContent).not.toContain("Oryxa Hub runs on macOS.");

    // /connected when signed in
    stubHub({
      "hub/connections/complete": () => Response.json({ app: "gmail" }),
    });
    const connected = await mountApp("/connected?session_uri=tok_e2e");
    await vi.waitFor(() => expect(connected.app.state.location.pathname).toBe("/settings"));
    expect(connected.app.state.location.search).toEqual({ tab: "apps" });

    // /invite when signed out
    stubHub({
      "auth/me": () =>
        Response.json({ ok: false, code: "sign_in_required", error: "Sign in." }, { status: 401 }),
      "auth/invite/lookup": () =>
        Response.json({
          ok: true,
          state: "pending",
          organizationName: "Acme",
          email: "new@example.com",
          expiresAt: "2026-12-31T00:00:00.000Z",
        }),
    });
    const invite = await mountApp("/invite?token=tok_e2e");
    await vi.waitFor(() => expect(invite.page.textContent).toContain("Send sign-in code"));
  });
});
