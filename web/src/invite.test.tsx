// @vitest-environment happy-dom
// /invite acceptance page: URL token stripping (both ?token= and ?invitation_token=), Mac-only
// browser handoff after public lookup, and inside the Mac app all invite states, read-only email +
// OTP code verification with invitationToken, signed-in same-email acceptance, and signed-in
// mismatch account switching preserving the in-memory token.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Person, type Session, SessionProvider } from "./auth.tsx";
import { MAC_DOWNLOAD_URL } from "./data/this-mac.ts";
import { type InviteScreen, InviteView } from "./pages/invite.tsx";
import { router } from "./router.tsx";
import { asMacApp, draw, named, noop, press, render, type } from "./test-kit.tsx";

const alice: Person = {
  id: "u1",
  email: "alice@example.com",
  organizationId: "o1",
  organizationName: "OldCo",
  role: "member",
  standIn: false,
};

const baseHub: Record<string, object> = {
  health: { ok: true },
  "hub/frame": { displayName: "Alice", inboxCount: 0 },
  "hub/agents": {
    agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
  },
  "hub/profile": {
    profile: {
      name: "Alice",
      title: "",
      timeZone: "",
      workStart: "",
      workEnd: "",
      quietStart: "",
      quietEnd: "",
    },
  },
  "hub/conversations": { conversations: [] },
};

beforeEach(() => {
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

function InviteHarness(props: {
  app: typeof router;
  initialStatus: Session["status"];
  initialPerson?: Person;
  onReload: () => void;
  onSignOut?: () => void;
}) {
  const [status, setStatus] = useState<Session["status"]>(props.initialStatus);
  const [person, setPerson] = useState<Person | undefined>(props.initialPerson);
  const session: Session = {
    status,
    person,
    reload: props.onReload,
    expire: () => {
      setPerson(undefined);
      setStatus("signed-out");
    },
    refresh: vi.fn(async () => false),
    signOut: () => {
      props.onSignOut?.();
      setPerson(undefined);
      setStatus("signed-out");
    },
    signOutFailed: false,
  };
  return (
    <SessionProvider value={session}>
      <RouterProvider router={props.app} />
    </SessionProvider>
  );
}

async function openInvite(
  url: string,
  options: { status?: Session["status"]; person?: Person; onSignOut?: () => void } = {},
) {
  window.history.replaceState(null, "", url);
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
  }) as unknown as typeof router;
  const reloadSpy = vi.fn();
  const page = document.body.appendChild(document.createElement("div"));
  const root = createRoot(page);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    page.remove();
  });
  await act(async () =>
    root.render(
      <InviteHarness
        app={app}
        initialStatus={options.status ?? "signed-out"}
        initialPerson={options.person}
        onReload={reloadSpy}
        onSignOut={options.onSignOut}
      />,
    ),
  );
  return { app, page, reloadSpy };
}

const words = (html: string) => html.replace(/<[^>]+>/g, "");

describe("InviteView", () => {
  const view = (
    screen: InviteScreen,
    extra: { code?: string; busy?: boolean; inMacApp?: boolean } = {},
  ) =>
    render(
      <InviteView
        screen={screen}
        code={extra.code ?? ""}
        busy={extra.busy ?? false}
        inMacApp={extra.inMacApp ?? true}
        onCodeChange={noop}
        onRetryLookup={noop}
        onSendCode={noop}
        onResendCode={noop}
        onVerifyCode={noop}
        onChooseOrganization={noop}
        onAccept={noop}
        onSwitchAccount={noop}
      />,
    );

  it("renders all Mac app invitation states", async () => {
    const loading = await view({ kind: "loading" });
    expect(loading).toContain("Checking your invitation.");

    const invalid = await view({ kind: "invalid" });
    expect(invalid).toContain(
      "This invitation is no longer valid. Ask your team admin for a new one.",
    );
    expect(invalid).toContain('href="/sign-in"');

    const accepted = await view({ kind: "accepted", organizationName: "Acme" });
    expect(accepted).toContain("This invitation to Acme has already been accepted.");
    expect(accepted).toContain('href="/sign-in"');

    const signedOutSend = await view({
      kind: "signed-out-send",
      organizationName: "Acme",
      email: "new@example.com",
    });
    expect(words(signedOutSend)).toContain("Join Acme");
    // Theirs to read, and nothing to type over.
    expect(signedOutSend).toContain("new@example.com");
    expect(signedOutSend).not.toContain("<input");
    expect(signedOutSend).toContain("Send code");
    expect(words(signedOutSend)).toContain("Not you? Use another account");
    expect(signedOutSend).toContain('href="/sign-in"');
    expect(signedOutSend).not.toContain("oryxa://");

    const signedOutCode = await view(
      { kind: "signed-out-code", organizationName: "Acme", email: "new@example.com" },
      { code: "123456" },
    );
    expect(words(signedOutCode)).toContain("We sent a 6-digit code to new@example.com.");
    expect(signedOutCode).toContain("Go on");
    expect(signedOutCode).toContain("Send a new code");

    const signedInMatch = await view({
      kind: "signed-in-match",
      organizationName: "Acme",
      email: "alice@example.com",
    });
    expect(words(signedInMatch)).toContain("Join Acme");
    expect(signedInMatch).toContain("You are signed in as alice@example.com.");
    expect(signedInMatch).toContain("Join team");

    const mismatch = await view({
      kind: "signed-in-mismatch",
      organizationName: "Acme",
      inviteEmail: "new@example.com",
      currentEmail: "alice@example.com",
    });
    expect(mismatch).toContain(
      "This invitation is for new@example.com. You are signed in as alice@example.com.",
    );
    expect(mismatch).toContain("Sign out and switch account");
  });

  it("renders regular browser handoff states without sign-in forms or /sign-in links", async () => {
    const openMac = await view(
      { kind: "open-mac", organizationName: "Acme", macLink: "oryxa://invite?token=tok_1" },
      { inMacApp: false },
    );
    expect(words(openMac)).toContain("Join Acme");
    expect(openMac).toContain("Open in Oryxa Hub");
    expect(openMac).toContain('href="oryxa://invite?token=tok_1"');
    expect(openMac).toContain("Download for Mac");
    expect(openMac).toContain(`href="${MAC_DOWNLOAD_URL}"`);
    expect(openMac).not.toContain("<form");
    expect(openMac).not.toContain("Send code");
    expect(openMac).not.toContain("Join team");

    const invalid = await view({ kind: "invalid" }, { inMacApp: false });
    expect(invalid).toContain('href="oryxa://open"');
    expect(invalid).toContain(`href="${MAC_DOWNLOAD_URL}"`);
    expect(invalid).not.toContain('href="/sign-in"');

    const accepted = await view(
      { kind: "accepted", organizationName: "Acme" },
      { inMacApp: false },
    );
    expect(accepted).toContain('href="oryxa://open"');
    expect(accepted).toContain(`href="${MAC_DOWNLOAD_URL}"`);
    expect(accepted).not.toContain('href="/sign-in"');
  });

  it("retries lookup on error", async () => {
    const retry = vi.fn();
    const page = await draw(
      <InviteView
        screen={{ kind: "lookup-error", error: "unreachable" }}
        code=""
        busy={false}
        inMacApp
        onCodeChange={noop}
        onRetryLookup={retry}
        onSendCode={noop}
        onResendCode={noop}
        onVerifyCode={noop}
        onChooseOrganization={noop}
        onAccept={noop}
        onSwitchAccount={noop}
      />,
    );
    expect(page.textContent).toContain("Cannot reach the hub.");
    await press("button", "Try again", page);
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("InvitePage outside the Mac app (regular browser)", () => {
  it("strips ?token= and ?invitation_token=, calls public lookupInvite, and shows only Mac handoff actions", async () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({
        ok: true,
        state: "pending",
        organizationName: "Acme",
        email: "new@example.com",
        expiresAt: "2026-12-31T00:00:00.000Z",
      });
    });

    const first = await openInvite("/invite?token=secret_abc");
    expect(replaceSpy).toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe("/invite");
    await vi.waitFor(() => expect(first.page.textContent).toContain("Join Acme"));
    expect(calls[0]).toEqual({ url: "/eve/v1/auth/invite/lookup", body: { token: "secret_abc" } });
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    const open = first.page.querySelector<HTMLAnchorElement>("a.cap");
    expect(open?.textContent).toBe("Open in Oryxa Hub");
    expect(open?.getAttribute("href")).toBe("oryxa://invite?token=secret_abc");
    const download = first.page.querySelector<HTMLAnchorElement>(`a[href="${MAC_DOWNLOAD_URL}"]`);
    expect(download?.textContent).toBe("Download for Mac");
    expect(download?.getAttribute("href")).toBe(MAC_DOWNLOAD_URL);
    expect(first.page.querySelector("form")).toBeNull();
    expect(first.page.querySelector("input")).toBeNull();
    expect(first.page.textContent).not.toContain("Send code");
    expect(first.page.textContent).not.toContain("Join team");

    // Also works with ?invitation_token= and never offers browser join even if a session is present.
    const second = await openInvite("/invite?invitation_token=secret_xyz", {
      status: "signed-in",
      person: alice,
    });
    expect(window.location.pathname + window.location.search).toBe("/invite");
    await vi.waitFor(() => expect(second.page.textContent).toContain("Join Acme"));
    expect(calls[1]).toEqual({ url: "/eve/v1/auth/invite/lookup", body: { token: "secret_xyz" } });
    expect(second.page.querySelector<HTMLAnchorElement>("a.cap")?.getAttribute("href")).toBe(
      "oryxa://invite?token=secret_xyz",
    );
    expect(second.page.textContent).not.toContain("Join team");
    expect(second.page.textContent).not.toContain("Sign out and switch account");
    expect(calls).toHaveLength(2);
  });

  it("shows invalid and accepted states with Mac handoff links instead of /sign-in", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const missing = await openInvite("/invite");
    expect(missing.page.textContent).toContain("This invitation is no longer valid.");
    expect(missing.page.querySelector('a[href="oryxa://open"]')?.textContent).toBe(
      "Open Oryxa Hub",
    );
    expect(missing.page.querySelector(`a[href="${MAC_DOWNLOAD_URL}"]`)?.textContent).toBe(
      "Download for Mac",
    );
    expect(missing.page.querySelector('a[href="/sign-in"]')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "invitation_invalid", error: "Invalid." }, { status: 404 }),
    );
    const invalid = await openInvite("/invite?token=bad_tok");
    await vi.waitFor(() =>
      expect(invalid.page.textContent).toContain("This invitation is no longer valid."),
    );
    expect(invalid.page.querySelector('a[href="oryxa://open"]')).not.toBeNull();
    expect(invalid.page.querySelector('a[href="/sign-in"]')).toBeNull();

    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: true, state: "accepted", organizationName: "Acme" }),
    );
    const accepted = await openInvite("/invite?token=used_tok");
    await vi.waitFor(() =>
      expect(accepted.page.textContent).toContain(
        "This invitation to Acme has already been accepted.",
      ),
    );
    expect(accepted.page.querySelector('a[href="oryxa://open"]')).not.toBeNull();
    expect(accepted.page.querySelector('a[href="/sign-in"]')).toBeNull();
  });
});

describe("InvitePage inside the Mac app", () => {
  it("strips ?token= and ?invitation_token= immediately and stores nothing in browser storage", async () => {
    asMacApp();
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({
        ok: true,
        state: "pending",
        organizationName: "Acme",
        email: "new@example.com",
        expiresAt: "2026-12-31T00:00:00.000Z",
      });
    });

    const first = await openInvite("/invite?token=secret_abc");
    expect(replaceSpy).toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe("/invite");
    await vi.waitFor(() => expect(first.page.textContent).toContain("Join Acme"));
    expect(calls[0]).toEqual({ url: "/eve/v1/auth/invite/lookup", body: { token: "secret_abc" } });
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    const second = await openInvite("/invite?invitation_token=secret_xyz");
    expect(window.location.pathname + window.location.search).toBe("/invite");
    await vi.waitFor(() => expect(second.page.textContent).toContain("Join Acme"));
    expect(calls[1]).toEqual({ url: "/eve/v1/auth/invite/lookup", body: { token: "secret_xyz" } });
  });

  it("handles missing token, 404 invitation_invalid, and already accepted states", async () => {
    asMacApp();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const missing = await openInvite("/invite");
    expect(missing.page.textContent).toContain("This invitation is no longer valid.");
    expect(missing.page.querySelector('a[href="/sign-in"]')).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: false, code: "invitation_invalid", error: "Invalid." }, { status: 404 }),
    );
    const invalid = await openInvite("/invite?token=bad_tok");
    await vi.waitFor(() =>
      expect(invalid.page.textContent).toContain("This invitation is no longer valid."),
    );

    vi.stubGlobal("fetch", async () =>
      Response.json({ ok: true, state: "accepted", organizationName: "Acme" }),
    );
    const accepted = await openInvite("/invite?token=used_tok");
    await vi.waitFor(() =>
      expect(accepted.page.textContent).toContain(
        "This invitation to Acme has already been accepted.",
      ),
    );
  });

  it("signed-out flow: sends code with invitationToken, verifies 6-digit OTP, reloads and navigates to /", async () => {
    asMacApp();
    const sent: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/eve/v1/auth/invite/lookup") {
        return Response.json({
          ok: true,
          state: "pending",
          organizationName: "Acme",
          email: "new@example.com",
          expiresAt: "2026-12-31T00:00:00.000Z",
        });
      }
      if (url === "/eve/v1/auth/code/start") return Response.json({ ok: true });
      if (url === "/eve/v1/auth/code/verify") return Response.json({ ok: true, next: "done" });
      if (url === "/eve/v1/hub/schedules") return Response.json({ schedules: [] });
      const answer = baseHub[url.replace("/eve/v1/", "")];
      return answer ? Response.json(answer) : Response.json({ ok: true });
    });

    const { app, page, reloadSpy } = await openInvite("/invite?token=tok_out");
    await vi.waitFor(() => expect(page.textContent).toContain("Join Acme"));
    expect(page.querySelector('a[href^="oryxa://"]')).toBeNull();

    await press("button", "Send code", page);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("We sent a 6-digit code to new@example.com."),
    );

    const boxes = [...page.querySelectorAll<HTMLInputElement>("input:not([aria-hidden])")];
    expect(boxes).toHaveLength(6);
    for (const [index, digit] of [..."418207"].entries()) {
      await type(boxes[index], digit);
    }
    await press("button", "Go on", page);

    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledOnce());
    expect(app.state.location.pathname).not.toBe("/invite");
    expect(sent.slice(0, 3)).toEqual([
      { url: "/eve/v1/auth/invite/lookup", body: { token: "tok_out" } },
      {
        url: "/eve/v1/auth/code/start",
        body: { email: "new@example.com", invitationToken: "tok_out" },
      },
      {
        url: "/eve/v1/auth/code/verify",
        body: { email: "new@example.com", code: "418207", invitationToken: "tok_out" },
      },
    ]);
  });

  it("each new code has the next one wait", async () => {
    asMacApp();
    let codes = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/eve/v1/auth/code/start") codes += 1;
      return Response.json({
        ...{ ok: true, state: "pending", organizationName: "Acme", email: "new@example.com" },
        expiresAt: "2026-12-31T00:00:00.000Z",
      });
    });
    const { page } = await openInvite("/invite?token=tok_again");
    await vi.waitFor(() => expect(page.textContent).toContain("Join Acme"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    await press("button", "Send code", page);
    for (const sent of [2, 3]) {
      await press("button", "Send a new code", page);
      expect(codes).toBe(sent);
      await press("button", "Again in 30 s", page);
      expect(codes).toBe(sent);
      for (let second = 0; second < 30; second++)
        await act(async () => vi.advanceTimersByTime(1000));
    }
  });

  it("tells someone removed from the team that they are, and offers another email", async () => {
    asMacApp();
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/eve/v1/auth/invite/lookup") {
        return Response.json({
          ok: true,
          state: "pending",
          organizationName: "Acme",
          email: "new@example.com",
          expiresAt: "2026-12-31T00:00:00.000Z",
        });
      }
      if (url === "/eve/v1/auth/code/verify") {
        return Response.json(
          { ok: false, code: "person_removed", error: "Removed." },
          { status: 403 },
        );
      }
      return Response.json({ ok: true });
    });

    const { page } = await openInvite("/invite?token=tok_removed");
    await vi.waitFor(() => expect(page.textContent).toContain("Join Acme"));
    await press("button", "Send code", page);
    await vi.waitFor(() => expect(page.textContent).toContain("We sent a 6-digit code"));
    const boxes = [...page.querySelectorAll<HTMLInputElement>("input:not([aria-hidden])")];
    for (const [index, digit] of [..."418207"].entries()) await type(boxes[index], digit);
    await press("button", "Go on", page);

    await vi.waitFor(() => expect(page.querySelector("h1")?.textContent).toBe("Not in this team"));
    expect(page.querySelector('a[href="/sign-in"]')?.textContent).toBe("Use another email");
  });

  it("signed-in matching email: accepts invite directly, reloads session and navigates to /", async () => {
    asMacApp();
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/eve/v1/auth/invite/lookup") {
        return Response.json({
          ok: true,
          state: "pending",
          organizationName: "Acme",
          email: "ALICE@example.com",
          expiresAt: "2026-12-31T00:00:00.000Z",
        });
      }
      if (url === "/eve/v1/auth/invite/accept") return Response.json({ ok: true, next: "done" });
      if (url === "/eve/v1/hub/schedules") return Response.json({ schedules: [] });
      const answer = baseHub[url.replace("/eve/v1/", "")];
      return answer ? Response.json(answer) : Response.json({ ok: true });
    });

    const { app, page, reloadSpy } = await openInvite("/invite?token=tok_same", {
      status: "signed-in",
      person: alice,
    });
    await vi.waitFor(() =>
      expect(page.textContent).toContain("You are signed in as alice@example.com."),
    );
    await press("button", "Join team", page);
    await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledOnce());
    expect(app.state.location.pathname).not.toBe("/invite");
    expect(calls.slice(0, 2)).toEqual([
      { url: "/eve/v1/auth/invite/lookup", body: { token: "tok_same" } },
      { url: "/eve/v1/auth/invite/accept", body: { token: "tok_same" } },
    ]);
  });

  it("signed-in different email: signs out and transitions straight into signed-out flow keeping the token", async () => {
    asMacApp();
    const sent: { url: string; body: unknown }[] = [];
    const signOutSpy = vi.fn();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/eve/v1/auth/invite/lookup") {
        return Response.json({
          ok: true,
          state: "pending",
          organizationName: "Acme",
          email: "bob@example.com",
          expiresAt: "2026-12-31T00:00:00.000Z",
        });
      }
      if (url === "/eve/v1/auth/code/start") return Response.json({ ok: true });
      return Response.json({ ok: true });
    });

    const { page } = await openInvite("/invite?token=tok_switch", {
      status: "signed-in",
      person: alice,
      onSignOut: signOutSpy,
    });
    await vi.waitFor(() =>
      expect(page.textContent).toContain(
        "This invitation is for bob@example.com. You are signed in as alice@example.com.",
      ),
    );
    expect(window.location.search).toBe("");

    const switchBtn = named("button", "Sign out and switch account", page) as HTMLButtonElement;
    await act(async () => switchBtn.focus());
    await press("button", "Sign out and switch account", page);
    expect(signOutSpy).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(named("button", "Send code", page)).toBeDefined());
    // The button is gone, and the keyboard's place goes to what is asked now.
    expect(document.activeElement?.textContent).toBe("Join Acme");

    // The stripped token is still held in memory and sent on Send code.
    await press("button", "Send code", page);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("We sent a 6-digit code to bob@example.com."),
    );
    expect(sent).toContainEqual({
      url: "/eve/v1/auth/code/start",
      body: { email: "bob@example.com", invitationToken: "tok_switch" },
    });
  });

  it("ignores stale in-flight invite responses when a second /invite?token= arrives mid-flight", async () => {
    asMacApp();
    let finishFirstStartCode: (res: Response) => void = noop;
    let finishOldLookup: (res: Response) => void = noop;
    const sent: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ url, body });
      if (url === "/eve/v1/auth/invite/lookup" && body.token === "tok_old") {
        return Promise.resolve(
          Response.json({
            ok: true,
            state: "pending",
            organizationName: "OldCo",
            email: "old@example.com",
            expiresAt: "2026-12-31T00:00:00.000Z",
          }),
        );
      }
      if (url === "/eve/v1/auth/invite/lookup" && body.token === "tok_slow") {
        return new Promise<Response>((resolve) => {
          finishOldLookup = resolve;
        });
      }
      if (url === "/eve/v1/auth/invite/lookup" && body.token === "tok_new") {
        return Promise.resolve(
          Response.json({
            ok: true,
            state: "pending",
            organizationName: "NewCo",
            email: "new@example.com",
            expiresAt: "2026-12-31T00:00:00.000Z",
          }),
        );
      }
      if (url === "/eve/v1/auth/code/start" && body.invitationToken === "tok_old") {
        return new Promise<Response>((resolve) => {
          finishFirstStartCode = resolve;
        });
      }
      if (url === "/eve/v1/auth/code/start" && body.invitationToken === "tok_new") {
        return Promise.resolve(Response.json({ ok: true }));
      }
      return Promise.resolve(Response.json({ ok: true }));
    });

    const { app, page, reloadSpy } = await openInvite("/invite?token=tok_old");
    await vi.waitFor(() => expect(page.textContent).toContain("Join OldCo"));

    // Start an in-flight startCode request for tok_old that hangs.
    await press("button", "Send code", page);
    expect(named("button", "Send code", page)?.getAttribute("aria-busy")).toBe("true");

    // A slow lookup arrives, then is immediately superseded by tok_new.
    await act(async () => {
      await app.navigate({ to: "/invite", search: { token: "tok_slow" } });
    });
    await act(async () => {
      await app.navigate({ to: "/invite", search: { token: "tok_new" } });
    });
    await vi.waitFor(() => expect(page.textContent).toContain("Join NewCo"));
    expect(page.textContent).toContain("new@example.com");

    // Late tok_old startCode and late tok_slow lookup resolve — neither may corrupt tok_new.
    await act(async () => {
      finishFirstStartCode(Response.json({ ok: true }));
      finishOldLookup(
        Response.json(
          { ok: false, code: "invitation_invalid", error: "Invalid." },
          { status: 404 },
        ),
      );
      await Promise.resolve();
    });
    expect(page.textContent).toContain("Join NewCo");
    expect(named("button", "Send code", page)).toBeDefined();
    expect(page.textContent).not.toContain("We sent a 6-digit code");
    expect(reloadSpy).not.toHaveBeenCalled();

    // tok_new is not blocked by tok_old's gate and can send its own code cleanly.
    await press("button", "Send code", page);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("We sent a 6-digit code to new@example.com."),
    );
    expect(sent).toContainEqual({
      url: "/eve/v1/auth/code/start",
      body: { email: "new@example.com", invitationToken: "tok_new" },
    });
  });
});
