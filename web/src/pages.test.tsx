// Every page renders each of its states. Pages are rendered as views with the state given, inside
// a router so links work, and checked for the line that state must show.
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endSession, safeReturnTo } from "./auth.tsx";
import { BrowserView, lastBrowser } from "./browser-pane.tsx";
import type { Agent } from "./data/agents.ts";
import { type AuthApi, authApi, HubError, whoIsSignedIn } from "./data/auth.ts";
import { importOldChats, listChats, loadChat, saveChat, touchChat } from "./data/chats.ts";
import { dockBadge } from "./data/frame.ts";
import type { OpenItem } from "./data/inbox.ts";
import type { Settings } from "./data/settings.ts";
import { FrameView, Removed } from "./frame.tsx";
import { AgentText } from "./markdown.tsx";
import { AgentView } from "./pages/agent.tsx";
import { AgentsView } from "./pages/agents.tsx";
import { ChatView, classify, retryOnExpired, WaitingLine } from "./pages/chat.tsx";
import { InboxView } from "./pages/inbox.tsx";
import { SettingsView } from "./pages/settings.tsx";
import {
  advance,
  CodeFlowView,
  type Flow,
  type Mode,
  normalizeCode,
  oneAtATime,
  start,
} from "./pages/sign-in.tsx";
import { TodayView } from "./pages/today.tsx";
import { isAppPath, router } from "./router.tsx";
import { ToolCalls, ToolRow, toolRow } from "./tool-row.tsx";
import type { Load } from "./ui.tsx";
import { ConfirmDialog, waited } from "./ui.tsx";

async function render(node: ReactNode): Promise<string> {
  const root = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

const noop = () => {};
const loading = { state: "loading" } as const;
const unreachable = { state: "unreachable" } as const;
const notAvailable = { state: "not-available" } as const;
const ready = <T,>(data: T): Load<T> => ({ state: "ready", data });

/** The loading, unreachable and not-available states every data-backed page shares. */
async function sharedStates(view: (load: Load<never>) => ReactNode) {
  expect(await render(view(loading))).toContain("Loading");
  expect(await render(view(unreachable))).toContain("Cannot reach the hub.");
  expect(await render(view(unreachable))).toContain("Try again");
  expect(await render(view(notAvailable))).toContain("Not available.");
}

const item: OpenItem = {
  id: "i1",
  who: "Your agent",
  what: "Delete the old draft.",
  why: "It is a duplicate.",
  action: "Delete one file.",
  touches: "drafts/old.md",
  since: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  options: [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ],
  freeform: false,
};

describe("returning after sign-in", () => {
  it("returns only to a place on this origin", () => {
    const here = "https://app.example";
    const back = (value: unknown) => safeReturnTo(value, here);
    expect(back("/today")).toBe("/today");
    expect(back("/chat/abc?x=1#m2")).toBe("/chat/abc?x=1#m2");
    for (const evil of [
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      " //evil.example",
      "\t//evil.example",
      "https://evil.example",
      "javascript:alert(1)",
    ])
      expect(back(evil), JSON.stringify(evil)).toBe("/");
    expect(back(undefined)).toBe("/");
  });
});

/** A hub that answers each route as told, and records what it was asked. */
function fakeHub(answers: Partial<Record<keyof AuthApi, () => unknown>> = {}) {
  const calls: string[] = [];
  const answer = (name: keyof AuthApi, args: unknown[], fallback: unknown) => {
    calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(", ")})`);
    const given = answers[name];
    return Promise.resolve().then(() => (given ? given() : fallback));
  };
  const api = {
    startCode: (...a: unknown[]) => answer("startCode", a, { ok: true }),
    verifyCode: (...a: unknown[]) => answer("verifyCode", a, { ok: true, next: "done" }),
    nameTeam: (...a: unknown[]) => answer("nameTeam", a, { ok: true, next: "done" }),
    chooseOrganization: (...a: unknown[]) =>
      answer("chooseOrganization", a, { ok: true, next: "done" }),
    me: (...a: unknown[]) => answer("me", a, null),
    refresh: (...a: unknown[]) => answer("refresh", a, true),
    signOut: (...a: unknown[]) => answer("signOut", a, { ok: true }),
  } as unknown as AuthApi;
  return { api, calls };
}

const refuse = (status: number, code: string) => () => {
  throw new HubError(status, code);
};

describe("sign-in steps against the hub", () => {
  const onCode: Flow = { ...start, step: "code", email: "a@example.com" };

  it("email: a sent code moves to the code step; the hub's refusals stay on the email step", async () => {
    const { api, calls } = fakeHub();
    expect(await advance(start, { type: "send", email: " a@example.com " }, api)).toEqual(onCode);
    expect(calls).toEqual(['startCode("a@example.com")']);
    const refused = async (status: number, code: string) =>
      advance(
        start,
        { type: "send", email: "x" },
        fakeHub({ startCode: refuse(status, code) }).api,
      );
    expect((await refused(400, "invalid_email")).error).toBe("invalid_email");
    expect((await refused(429, "slow_down")).error).toBe("slow_down");
    expect((await refused(503, "auth_unavailable")).error).toBe("unreachable");
    const down = await advance(
      start,
      { type: "send", email: "x" },
      fakeHub({
        startCode: () => {
          throw new TypeError("Failed to fetch");
        },
      }).api,
    );
    expect(down).toEqual({ ...start, error: "unreachable", resent: false });
  });

  it("code: each answer of code/verify", async () => {
    const verify = (answer: () => unknown) =>
      advance(onCode, { type: "verify", code: "123456" }, fakeHub({ verifyCode: answer }).api);
    expect((await verify(() => ({ ok: true, next: "done" }))).step).toBe("done");
    expect((await verify(() => ({ ok: true, next: "name_team" }))).step).toBe("team");
    const orgs = [
      { id: "o1", name: "Acme" },
      { id: "o2", name: "Globex" },
    ];
    const choose = await verify(() => ({
      ok: true,
      next: "choose_organization",
      organizations: orgs,
    }));
    expect(choose.step).toBe("organization");
    expect(choose.organizations).toEqual(orgs);
    const wrong = await verify(refuse(400, "invalid_code"));
    expect(wrong).toMatchObject({ step: "code", email: "a@example.com", error: "invalid_code" });
    expect(await verify(refuse(403, "person_removed"))).toEqual({ ...start, step: "removed" });
    expect((await verify(refuse(429, "slow_down"))).error).toBe("slow_down");
    expect((await verify(refuse(503, "auth_unavailable"))).error).toBe("unreachable");
    const unsupported = await verify(refuse(403, "sign_in_method_unsupported"));
    expect(unsupported).toMatchObject({ step: "code", error: "unsupported" });
    expect(await verify(refuse(403, "sign_up_closed"))).toEqual({
      ...start,
      error: "sign_up_closed",
    });
  });

  it("answers that should never reach a real browser read as the hub being unreachable", async () => {
    for (const [status, code] of [
      [403, "cross_site_request"],
      [404, "not_configured"],
      [418, "something_new"],
    ] as const) {
      const flow = await advance(
        start,
        { type: "send", email: "x" },
        fakeHub({ startCode: refuse(status, code) }).api,
      );
      expect(flow.error, code).toBe("unreachable");
    }
  });

  it("code: a pasted code with spaces works, and the done step forgets the email", async () => {
    const { api, calls } = fakeHub();
    const done = await advance(onCode, { type: "verify", code: " 123 456\n" }, api);
    expect(calls).toEqual(['verifyCode("a@example.com", "123456")']);
    expect(done.email).toBe("");
    expect(normalizeCode("12 34\t56")).toBe("123456");
  });

  it("code: send a new code, and use a different email", async () => {
    const { api, calls } = fakeHub();
    const again = await advance({ ...onCode, error: "invalid_code" }, { type: "resend" }, api);
    expect(again).toMatchObject({ step: "code", resent: true, error: undefined });
    expect(calls).toEqual(['startCode("a@example.com")']);
    expect(await advance(onCode, { type: "different-email" }, api)).toEqual(start);
  });

  it("team: each answer of team, and a missing name never reaches the hub", async () => {
    const onTeam: Flow = { ...onCode, step: "team" };
    const { api, calls } = fakeHub();
    expect((await advance(onTeam, { type: "team", name: "  " }, api)).error).toBe("missing_name");
    expect(calls).toEqual([]);
    expect((await advance(onTeam, { type: "team", name: " Acme " }, api)).step).toBe("done");
    expect(calls).toEqual(['nameTeam("Acme")']);
    const team = (answer: () => unknown) =>
      advance(onTeam, { type: "team", name: "x" }, fakeHub({ nameTeam: answer }).api);
    expect((await team(refuse(400, "invalid_name"))).error).toBe("invalid_name");
    expect((await team(refuse(503, "auth_unavailable"))).error).toBe("unreachable");
    const long = fakeHub();
    expect((await advance(onTeam, { type: "team", name: "x".repeat(101) }, long.api)).error).toBe(
      "invalid_name",
    );
    expect(long.calls).toEqual([]);
    expect(
      (await advance(onTeam, { type: "team", name: ` ${"x".repeat(100)} ` }, long.api)).step,
    ).toBe("done");
    expect(await team(refuse(401, "sign_in_required"))).toEqual({ ...start, error: "restart" });
    expect(await team(refuse(403, "sign_up_closed"))).toEqual({
      ...start,
      error: "sign_up_closed",
    });
  });

  it("organization: each answer of organization", async () => {
    const onOrg: Flow = {
      ...onCode,
      step: "organization",
      organizations: [{ id: "o1", name: "A" }],
    };
    const pick = (answer: () => unknown) =>
      advance(
        onOrg,
        { type: "organization", id: "o1" },
        fakeHub({ chooseOrganization: answer }).api,
      );
    expect((await pick(() => ({ ok: true, next: "done" }))).step).toBe("done");
    expect((await pick(refuse(400, "invalid_organization"))).error).toBe("invalid_organization");
    expect(await pick(refuse(403, "person_removed"))).toEqual({ ...start, step: "removed" });
    expect((await pick(refuse(503, "auth_unavailable"))).error).toBe("unreachable");
    expect(await pick(refuse(401, "sign_in_required"))).toEqual({ ...start, error: "restart" });
  });
});

describe("one request at a time", () => {
  it("drops a second Create while the first is on its way, then allows the next", async () => {
    const gate = oneAtATime();
    const sent: string[] = [];
    let finish = noop;
    const first = gate(
      () =>
        new Promise<void>((resolve) => {
          sent.push("team");
          finish = resolve;
        }),
    );
    // A double click, or Enter held down, before the first answer arrives.
    await gate(async () => {
      sent.push("team again");
    });
    await gate(async () => {
      sent.push("team again");
    });
    finish();
    await first;
    await gate(async () => {
      sent.push("next step");
    });
    expect(sent).toEqual(["team", "next step"]);
  });

  it("opens again after a request fails", async () => {
    const gate = oneAtATime();
    await expect(
      gate(async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow();
    let ran = false;
    await gate(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});

describe("sign-in and sign-up screens", () => {
  const typed = { email: "", code: "", name: "" };
  const screen = (
    mode: Mode,
    flow: Partial<Flow>,
    extra: { busy?: boolean; typed?: typeof typed } = {},
  ) =>
    render(
      <CodeFlowView
        mode={mode}
        flow={{ ...start, ...flow }}
        busy={extra.busy ?? false}
        typed={extra.typed ?? typed}
        onType={noop}
        onAction={noop}
        onRetry={noop}
      />,
    );

  it("email step: one field, Send code, and the way to the other screen", async () => {
    const signIn = await screen("sign-in", {});
    expect(signIn).toContain("Oryxa");
    expect(signIn).toContain("Send code");
    expect(signIn).toContain("New here? Sign up.");
    expect(signIn).toContain('href="/sign-up"');
    const signUp = await screen("sign-up", {});
    expect(signUp).toContain("Already have an account? Sign in.");
    expect(signUp).toContain('href="/sign-in"');
  });

  it("code step: says where the code went; Sign in or Continue; new code; different email", async () => {
    const code = { step: "code" as const, email: "a@example.com" };
    const signIn = await screen("sign-in", code);
    expect(signIn).toContain("We sent a 6-digit code to a@example.com.");
    expect(signIn).toContain(">Sign in</button>");
    expect(signIn).toContain("Send a new code");
    expect(signIn).toContain("Use a different email");
    expect(signIn).toContain('autoComplete="one-time-code"');
    expect(await screen("sign-up", code)).toContain(">Continue</button>");
    expect(await screen("sign-in", { ...code, resent: true })).toContain("We sent a new code.");
  });

  it("team step: Name your team, Create, and who owns it", async () => {
    const html = await screen("sign-up", { step: "team" });
    expect(html).toContain("Name your team");
    expect(html).toContain(">Create</button>");
    expect(html).toContain("You will be its owner. You can invite people later.");
    // A new email on Sign in continues the same way.
    expect(await screen("sign-in", { step: "team" })).toContain("Name your team");
  });

  it("organization step: the names, one to pick", async () => {
    const html = await screen("sign-in", {
      step: "organization",
      organizations: [
        { id: "o1", name: "Acme" },
        { id: "o2", name: "Globex" },
      ],
    });
    expect(html).toContain("Choose an organization");
    expect(html).toContain(">Acme</button>");
    expect(html).toContain(">Globex</button>");
  });

  it("removed: Not available, and nothing else", async () => {
    const html = await screen("sign-in", { step: "removed" });
    expect(html).toContain("Not available.");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Oryxa");
  });

  it("busy: the button is off while sending, checking or creating", async () => {
    expect(await screen("sign-in", {}, { busy: true })).toMatch(
      /disabled="" aria-busy="true">Send code/,
    );
    expect(await screen("sign-in", { step: "code" }, { busy: true })).toContain("Checking");
    expect(await screen("sign-up", { step: "team" }, { busy: true })).toContain("Creating");
  });

  it("each error is one line, and what was typed is kept", async () => {
    const kept = { email: "a@example.com", code: "999999", name: "Acme" };
    const wrong = await screen(
      "sign-in",
      { step: "code", email: "a@example.com", error: "invalid_code" },
      { typed: kept },
    );
    expect(wrong).toContain("That code is not right, or it has expired.");
    expect(wrong).toContain('value="999999"');
    expect(wrong).toContain("Send a new code");
    expect(await screen("sign-in", { error: "slow_down" })).toContain(
      "Too many tries. Wait a minute, then try again.",
    );
    const down = await screen("sign-up", { error: "unreachable" }, { typed: kept });
    expect(down).toContain("Cannot reach the hub.");
    expect(down).toContain("Try again");
    expect(down).toContain('value="a@example.com"');
    expect(await screen("sign-up", { step: "team", error: "missing_name" })).toContain(
      "Enter your team",
    );
    expect(await screen("sign-up", { step: "team", error: "invalid_name" })).toContain("too long");
    expect(await screen("sign-in", { error: "restart" })).toContain("Start again");
  });

  it("an unsupported sign-in step: one line and Use a different email", async () => {
    const html = await screen("sign-in", {
      step: "code",
      email: "a@example.com",
      error: "unsupported",
    });
    expect(html).toContain("This account needs a sign-in step we do not support yet.");
    expect(html).toContain("Use a different email");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Send a new code");
  });

  it("never shows a password field", async () => {
    for (const step of ["email", "code", "team", "organization"] as const)
      for (const mode of ["sign-in", "sign-up"] as const)
        expect(await screen(mode, { step }), `${mode} ${step}`).not.toContain('type="password"');
  });
});

describe("the hub's sign-in routes", () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const answer = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    });
  beforeEach(() => {
    requests.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks the right route, same-origin with the cookie, and sends no token", async () => {
    answer(200, { ok: true, next: "name_team" });
    expect(await authApi.verifyCode("a@example.com", "123456")).toEqual({
      ok: true,
      next: "name_team",
    });
    const [{ url, init }] = requests;
    expect(url).toBe("/eve/v1/auth/code/verify");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(JSON.parse(String(init.body))).toEqual({ email: "a@example.com", code: "123456" });
    expect(JSON.stringify(init.headers ?? {})).not.toMatch(/authorization/i);
  });

  it("turns an error answer into its code", async () => {
    answer(429, { ok: false, code: "slow_down", error: "Too many tries." });
    await expect(authApi.startCode("a@example.com")).rejects.toMatchObject({
      status: 429,
      code: "slow_down",
    });
  });

  it("me: who is signed in, nobody on 401, and the hub being down is not 'signed out'", async () => {
    answer(200, {
      person: "p1",
      email: "a@example.com",
      organization: { name: "Acme" },
      role: "owner",
      standIn: true,
    });
    expect(await authApi.me()).toEqual({
      id: "p1",
      email: "a@example.com",
      organizationName: "Acme",
      role: "owner",
      standIn: true,
    });
    expect(requests[0].url).toBe("/eve/v1/auth/me");
    answer(401, { ok: false, code: "sign_in_required", error: "Sign in." });
    expect(await authApi.me()).toBeNull();
    answer(503, { ok: false, code: "auth_unavailable", error: "Down." });
    await expect(authApi.me()).rejects.toBeInstanceOf(HubError);
    // A session that needs renewing is not "signed out": whoIsSignedIn renews it.
    answer(401, { ok: false, code: "invalid_token", error: "Renew." });
    await expect(authApi.me()).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("me: the hub's stand-in person under eve dev has no email", async () => {
    answer(200, {
      person: "local-dev",
      email: null,
      organization: { name: "Local" },
      role: "owner",
      standIn: true,
    });
    expect(await authApi.me()).toEqual({
      id: "local-dev",
      email: null,
      organizationName: "Local",
      role: "owner",
      standIn: true,
    });
  });

  it("refresh: true when renewed, false when the person must sign in again", async () => {
    answer(200, { ok: true });
    expect(await authApi.refresh()).toBe(true);
    answer(401, { ok: false, code: "sign_in_required", error: "Sign in." });
    expect(await authApi.refresh()).toBe(false);
    // Never signs the person out for a 503.
    answer(503, { ok: false, code: "auth_unavailable", error: "Down." });
    await expect(authApi.refresh()).rejects.toMatchObject({ status: 503 });
  });

  it("who is signed in: renews once on invalid_token, and only a refusal means signed out", async () => {
    const person = {
      id: "p1",
      email: "a@example.com",
      organizationName: "A",
      role: "owner",
      standIn: false,
    };
    const who = (me: (() => unknown)[], refreshed = true) => {
      const calls: string[] = [];
      let n = 0;
      const api = {
        me: async () => {
          calls.push("me");
          return me[n++]();
        },
        refresh: async () => {
          calls.push("refresh");
          return refreshed;
        },
      } as unknown as AuthApi;
      return whoIsSignedIn(api).then((w) => ({ w, calls }));
    };
    expect((await who([() => person])).w).toEqual({ status: "signed-in", person });
    expect((await who([() => null])).w).toEqual({ status: "signed-out" });
    const renewed = await who([refuse(401, "invalid_token"), () => person]);
    expect(renewed).toEqual({ w: { status: "signed-in", person }, calls: ["me", "refresh", "me"] });
    expect((await who([refuse(401, "invalid_token")], false)).w).toEqual({ status: "signed-out" });
    const twice = await who([refuse(401, "invalid_token"), refuse(401, "invalid_token")]);
    expect(twice).toEqual({ w: { status: "signed-out" }, calls: ["me", "refresh", "me"] });
    expect((await who([refuse(403, "person_removed")])).w).toEqual({ status: "removed" });
    await expect(who([refuse(503, "auth_unavailable")])).rejects.toMatchObject({ status: 503 });
  });

  it("sign-out posts to the hub", async () => {
    answer(200, { ok: true });
    await authApi.signOut();
    expect(requests[0]).toMatchObject({ url: "/eve/v1/auth/sign-out", init: { method: "POST" } });
  });
});

describe("nothing secret in browser storage", () => {
  const written: string[] = [];
  const storage = () => {
    const store = new Map<string, string>();
    return {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        written.push(`${k}=${v}`);
        store.set(k, v);
      },
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    };
  };
  beforeEach(() => {
    written.length = 0;
    vi.stubGlobal("localStorage", storage());
    vi.stubGlobal("sessionStorage", storage());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a whole sign-up writes no email, code or token to localStorage or sessionStorage", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const next = url.endsWith("code/verify") ? "name_team" : "done";
      return new Response(JSON.stringify({ ok: true, next, token: "secret-token" }), {
        status: 200,
      });
    });
    let flow = await advance(start, { type: "send", email: "a@example.com" });
    flow = await advance(flow, { type: "verify", code: "123456" });
    flow = await advance(flow, { type: "team", name: "Acme" });
    expect(flow.step).toBe("done");
    expect(written).toEqual([]);
  });

  // The protective rule changed on purpose with ORY-377: conversations used to be kept in this
  // browser, per person. Now the hub keeps the list and eve the conversations, so the browser keeps
  // none, and sign-out clears any copy an earlier version of the app left.
  it("keeps nothing about a conversation in this browser", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const answers: Record<string, unknown> = {
        "GET /eve/v1/hub/conversations": {
          conversations: [{ id: "c1", title: "Plans", lastActive: new Date(0).toISOString() }],
        },
        "GET /eve/v1/hub/conversations/c1": {
          conversation: { id: "c1", title: "Plans", lastActive: "", session: "ses_1" },
        },
      };
      return new Response(JSON.stringify(answers[`${init.method} ${url}`] ?? { ok: true }));
    });
    await touchChat("c1", "Plans");
    await saveChat("c1", { session: { sessionId: "ses_1", streamIndex: 3 } });
    expect(await listChats()).toHaveLength(1);
    expect(await loadChat("c1")).toEqual({ session: { sessionId: "ses_1", streamIndex: 0 } });
    expect(written).toEqual([]);
  });

  it("imports a person's own conversations an earlier version kept, once, then clears that copy", async () => {
    const [older, newer, bobs] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const keep = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
    keep("oryxa.chats:alice:index", [
      { id: newer, title: "Newer", lastActive: "2026-12-20T10:00:00.000Z" },
      { id: older, title: "Plan\tthe offsite\nin March", lastActive: "2026-12-19T10:00:00.000Z" },
      { id: "c1", title: "Not one of ours", lastActive: "2026-12-18T10:00:00.000Z" },
    ]);
    keep(`oryxa.chats:alice:chat:${older}`, {
      session: { sessionId: "ses_old", streamIndex: 9 },
      events: [],
    });
    keep(`oryxa.chats:alice:chat:${newer}`, { events: [] });
    // Someone else who used this browser, including one whose id starts with Alice's.
    keep("oryxa.chats:bob:index", [
      { id: bobs, title: "Bob's secret", lastActive: "2026-12-20T10:00:00.000Z" },
    ]);
    keep(`oryxa.chats:bob:chat:${bobs}`, { session: { sessionId: "ses_bob", streamIndex: 1 } });
    keep("oryxa.chats:alice%3Ax:index", [
      { id: bobs, title: "Not Alice's", lastActive: "2026-12-20T10:00:00.000Z" },
    ]);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url} ${init.body}`);
      return new Response(JSON.stringify({ ok: true }));
    });

    await importOldChats("alice");
    // Oldest first, through the routes a new message uses; never another person's.
    expect(calls).toEqual([
      `PUT /eve/v1/hub/conversations/${older} {"title":"Plan the offsite"}`,
      `PATCH /eve/v1/hub/conversations/${older} {"session":"ses_old"}`,
      `PUT /eve/v1/hub/conversations/${newer} {"title":"Newer"}`,
    ]);
    expect([...Array(localStorage.length).keys()].map((i) => localStorage.key(i)).sort()).toEqual([
      "oryxa.chats:alice%3Ax:index",
      "oryxa.chats:bob:chat:" + bobs,
      "oryxa.chats:bob:index",
    ]);
    await importOldChats("alice");
    expect(calls).toHaveLength(3);
  });

  it("an import that fails keeps the copy for the next load, and one that outlives a sign-out stops", async () => {
    const id = crypto.randomUUID();
    const index = JSON.stringify([{ id, title: "Plans", lastActive: "2026-12-19T10:00:00.000Z" }]);
    localStorage.setItem("oryxa.chats:alice:index", index);
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(importOldChats("alice")).rejects.toThrow();
    expect(localStorage.getItem("oryxa.chats:alice:index")).toBe(index);

    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ ok: true }));
    });
    localStorage.setItem(
      "oryxa.chats:alice:index",
      JSON.stringify([
        { id, title: "Plans", lastActive: "2026-12-19T10:00:00.000Z" },
        { id: crypto.randomUUID(), title: "More", lastActive: "2026-12-20T10:00:00.000Z" },
      ]),
    );
    const running = importOldChats("alice");
    await endSession(fakeHub().api);
    await running;
    expect(calls).toEqual([`/eve/v1/hub/conversations/${id}`]);
  });

  it("sign-out clears conversations an earlier version kept, even when the hub cannot be reached", async () => {
    localStorage.setItem("oryxa.chats:p1:index", "[]");
    localStorage.setItem("oryxa.chats:p1:chat:c1", "{}");
    localStorage.setItem("oryxa.chats:p2:index", "[]");
    localStorage.setItem("someone-else's", "kept");
    const { api, calls } = fakeHub();
    await endSession(api);
    expect(calls).toEqual(["signOut()"]);
    expect([...Array(localStorage.length).keys()].map((i) => localStorage.key(i))).toEqual([
      "someone-else's",
    ]);
    localStorage.setItem("oryxa.chats:p1:index", "[]");
    const down = fakeHub({
      signOut: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(endSession(down.api)).rejects.toThrow();
    expect(localStorage.getItem("oryxa.chats:p1:index")).toBeNull();
  });
});

describe("agent replies", () => {
  const md = (text: string) => renderToStaticMarkup(<AgentText text={text} />);

  it("renders lists, links, tables and code", () => {
    const html = md(
      "- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n`x`\n\n[site](https://example.com)",
    );
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<table>");
    expect(html).toContain("<code>x</code>");
    expect(html).toContain(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>',
    );
  });

  it("never renders raw HTML", () => {
    const html = md('Hi <script>alert(1)</script> <img src=x onerror="alert(1)"> <b>bold</b>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("onerror");
  });

  it("keeps only http and https links", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "/relative",
      "mailto:a@b.c",
    ]) {
      const html = md(`[go](${bad})`);
      expect(html, bad).not.toContain("href");
      expect(html).toContain("go");
    }
    expect(md("[go](http://example.com)")).toContain('href="http://example.com"');
    expect(md("![tracker](https://example.com/p.png)")).not.toContain("<img");
  });

  it("copes with a reply that is still streaming", () => {
    expect(md("Steps:\n\n- one\n- tw")).toContain("<li>tw</li>");
    expect(md("```js\nconst a = 1;\nconst")).toContain("const a = 1;");
    expect(md("| a | b |\n| - |")).toBeTruthy();
    expect(md("[half a link](https://exa")).toContain("half a link");
  });
});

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

  it("shows navigation, who is signed in and sign out", async () => {
    const html = await frame(ready(data));
    for (const label of ["Chat", "Agents", "Settings", "Sign out", "Acme"])
      expect(html).toContain(label);
    // Hidden: an approval already shows in its conversation.
    for (const label of ["Today", "Inbox"]) expect(html).not.toContain(label);
    expect(html).toContain("a@example.com");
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

describe("chat", () => {
  const chat = (props: Partial<Parameters<typeof ChatView>[0]>) =>
    render(
      <ChatView
        messages={[]}
        working={false}
        canStop={false}
        resuming={false}
        prompts={[]}
        answers={{}}
        draft=""
        onDraft={noop}
        files={[]}
        onFiles={noop}
        onSend={noop}
        onRetry={noop}
        onStop={noop}
        onSignOut={noop}
        onNew={noop}
        onAnswer={noop}
        {...props}
      />,
    );
  const reply = {
    id: "m2",
    role: "assistant",
    parts: [
      {
        type: "tool",
        callId: "c1",
        stepIndex: 0,
        kind: "tool",
        name: "fetch",
        label: "Reading a page",
        state: "completed",
      },
      { type: "text", id: "t1", text: "Here it is." },
    ],
  } as const;
  const sent = { id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] } as const;

  it("starts empty with the typing box ready", async () => {
    const html = await chat({});
    expect(html).toContain("No messages yet.");
    expect(html).toContain("<textarea");
  });

  it("an approval's first line is its question, and the rest is what a yes means", async () => {
    const html = await chat({
      prompts: [
        {
          interactionId: "i",
          request: {
            kind: "approval",
            prompt: "Use hetzner.com for you?\nFirst: click “Compare plans”.",
            options: [{ id: "approve", label: "Approve" }],
          },
        },
      ] as unknown as Parameters<typeof ChatView>[0]["prompts"],
    });
    expect(html).toContain('<p class="approval-what">Use hetzner.com for you?</p>');
    expect(html).toContain("First: click “Compare plans”.");
  });

  it("streams with the tool row showing and Stop available while working", async () => {
    const html = await chat({ messages: [sent, reply], working: true, canStop: true });
    expect(html).toContain("Hello");
    expect(html).toContain("Here it is.");
    expect(html).toContain('class="tool-row"');
    expect(html).toContain("Reading a page");
    expect(html).not.toContain("<details>");
    expect(html).toContain("Stop");
  });

  it("keeps the tool row once the reply is done", async () => {
    const html = await chat({ messages: [sent, reply] });
    expect(html).toContain('class="tool-row"');
    expect(html).not.toContain("Stop");
  });

  it("says Working only until a call's own words take over", async () => {
    expect(await chat({ messages: [sent], working: true })).toContain('data-text="Working"');
    const reading = {
      id: "m3",
      role: "assistant",
      parts: [{ ...reply.parts[0], label: "Reading ovhcloud.com", state: "running" }],
    } as const;
    const html = await chat({ messages: [sent, reading], working: true });
    expect(html).toContain('data-text="Reading ovhcloud.com"');
    expect(html).not.toContain('data-text="Working"');
  });

  it("keeps a reply's running call live while its turn runs, even after the person writes again", async () => {
    const reading = {
      id: "m5",
      role: "assistant",
      metadata: { turnId: "t5" },
      parts: [{ ...reply.parts[0], label: "Reading ovhcloud.com", state: "running" }],
    } as const;
    const steer = {
      id: "m6",
      role: "user",
      parts: [{ type: "text", text: "Only EU, please." }],
    } as const;
    const html = await chat({ messages: [sent, reading, steer], working: true, liveTurn: "t5" });
    expect(html).toContain('data-text="Reading ovhcloud.com"');
    expect(html).not.toContain("Stopped");
    // The same call after its turn ended for good was stopped.
    expect(await chat({ messages: [sent, reading, steer] })).toContain("Stopped");
  });

  it("places an approval card in the conversation, under the row of the call it is about", async () => {
    const asking = {
      id: "m4",
      role: "assistant",
      parts: [
        {
          type: "tool",
          callId: "c4",
          stepIndex: 0,
          kind: "tool",
          name: "change_profile",
          label: "Changing your profile",
          state: "approval",
        },
      ],
    } as const;
    const prompt = {
      interactionId: "q4",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      request: { kind: "approval", prompt: "Change your profile? Name: Shubham." },
      call: { callId: "c4", name: "change_profile", input: {} },
    } as const;
    const html = await chat({ messages: [sent, asking], prompts: [prompt], working: true });
    const card = html.indexOf("Change your profile? Name: Shubham.");
    expect(card).toBeGreaterThan(html.indexOf("Waiting for your yes"));
    expect(card).toBeLessThan(html.indexOf('class="chat-foot"'));
    expect(html).not.toContain('data-text="Working"');
    // Marked, so the thread can tell when it scrolls out of view.
    expect(html).toContain('data-interaction="q4"');
  });

  it("says a card waits out of view in one quiet line, with Show", async () => {
    const html = await render(<WaitingLine what="Change your profile?" onShow={noop} />);
    expect(html).toContain("Waiting for your yes: Change your profile?");
    expect(html).toContain(">Show</button>");
    expect(html).toContain('class="dot"');
    // Quiet: no gold card around it.
    expect(html).not.toContain("approval");
  });

  it("shows an approval as a card with its buttons, and keeps the box usable", async () => {
    const prompt = {
      interactionId: "q1",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      request: {
        kind: "approval",
        prompt: "Post the update to #team",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    } as const;
    const html = await chat({ prompts: [prompt] });
    expect(html).toContain("Post the update to #team");
    // About no call in the conversation, so it waits above the typing box, as before.
    expect(html.indexOf("Post the update to #team")).toBeGreaterThan(
      html.indexOf('class="chat-foot"'),
    );
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(await chat({ prompts: [prompt], answers: { q1: "sending" } })).toContain(
      "Sending your answer",
    );
  });

  it("shows the agent's change in full before Approve, and says when an answer did not go through", async () => {
    const prompt = {
      interactionId: "q2",
      turnId: "t1",
      stepIndex: 0,
      status: "open",
      // As eve opens it for agent/tools/change_profile.ts on an agent set to ask.
      request: {
        kind: "approval",
        prompt: "Change your profile? Time zone: Asia/Kolkata; Work ends: cleared.",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
      call: { callId: "c2", name: "change_profile", input: { timeZone: "Asia/Kolkata" } },
    } as const;
    const html = await chat({ prompts: [prompt] });
    expect(html.indexOf("Time zone: Asia/Kolkata; Work ends: cleared.")).toBeLessThan(
      html.indexOf("Approve"),
    );
    expect(html).toContain("Action: change_profile");
    expect(html).toContain("Needs you");
    const failed = await chat({ prompts: [prompt], answers: { q2: "failed" } });
    expect(failed).toContain("Your answer did not go through. Try again.");
    // The buttons stay, so the person can answer again.
    expect(failed).toContain("Approve");
  });

  it("renders each failure", async () => {
    expect(await chat({ failure: "failed" })).toContain("Try again");
    expect(await chat({ failure: "stranded" })).toContain(
      "This conversation can&#x27;t continue after an update.",
    );
    const down = await chat({ failure: "unreachable", draft: "kept" });
    expect(down).toContain("Cannot reach your agent.");
    expect(down).toContain("kept");
  });

  it("403 organization_required: says so, and the box is off", async () => {
    const html = await chat({ failure: "no-organization" });
    expect(html).toContain("not part of an organization yet");
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });

  it("403 person_removed: Not available, and only Sign out", async () => {
    const html = await chat({ failure: "removed", messages: [sent] });
    expect(html).toContain("Not available.");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("Hello");
  });

  it("503 auth_unavailable: the one line with Try again, what was typed kept", async () => {
    const html = await chat({ failure: "unreachable", draft: "kept" });
    expect(html).toContain("Cannot reach your agent.");
    expect(html).toContain("Try again");
    expect(html).toContain("kept");
    expect(html).not.toContain("Sign out");
  });

  it("disables sending while it catches up after a reload", async () => {
    expect(await chat({ resuming: true })).toMatch(/<textarea[^>]*disabled/);
  });

  it("classifies failures", async () => {
    const { ClientError } = await import("eve/client");
    const stranded = new ClientError(409, JSON.stringify({ code: "session_stranded" }));
    expect(classify(stranded)).toBe("stranded");
    expect(classify(new ClientError(500, "{}"))).toBe("failed");
    expect(classify(new TypeError("Failed to fetch"))).toBe("unreachable");
  });
});

describe("tool row", () => {
  type Part = Parameters<typeof toolRow>[0][number];
  const call = (part: Record<string, unknown>) =>
    ({ type: "tool", stepIndex: 0, kind: "tool", ...part }) as unknown as Part;
  const search = (id: string, query: string, results: { title: string; url: string }[] = []) =>
    call({
      callId: id,
      name: "web_search",
      label: `Searched the web for “${query}”`,
      state: "completed",
      input: { query },
      output: { results: results.map((r) => ({ ...r, snippet: "" })) },
    });
  const page = (
    id: string,
    url: string,
    state = "completed",
    label = "Read Hetzner Cloud prices",
  ) =>
    call({
      callId: id,
      name: "read_page",
      label,
      state,
      input: { url },
      output: state === "completed" ? { url, title: "Hetzner Cloud prices", text: "" } : undefined,
    });
  const profile = (state: string, label: string, outcome?: string) =>
    call({
      callId: "p",
      name: "change_profile",
      label,
      state,
      input: { name: "Shubham" },
      interaction: outcome && { status: "settled", outcome },
    });
  const texts = (parts: readonly Part[], live = false) =>
    toolRow(parts, live)?.parts.map((p) => p.text);

  it("folds finished calls into counts", () => {
    const hetzner = "https://www.hetzner.com/cloud";
    expect(texts([search("a", "x"), search("b", "y"), page("c", hetzner)])).toEqual([
      "Searched the web twice",
      "Read 1 page",
    ]);
    const many = [search("a", "x"), search("b", "y"), search("c", "z"), page("d", hetzner)];
    expect(texts([...many, page("e", hetzner)])).toEqual([
      "Searched the web 3 times",
      "Read 2 pages",
    ]);
    expect(texts([search("a", "x")])).toEqual(["Searched the web"]);
    expect(toolRow([search("a", "x")], false)?.glyph).toBe("done");
  });

  it("ends with the running call's own words while live", () => {
    const row = toolRow(
      [search("a", "x"), page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com")],
      true,
    );
    expect(row?.parts.at(-1)).toEqual({ text: "Reading ovhcloud.com", tone: "live" });
    expect(row?.glyph).toBe("running");
  });

  it("says what didn't load, in grey", () => {
    const row = toolRow(
      [page("c", "https://scaleway.com/en", "failed", "Reading scaleway.com")],
      false,
    );
    expect(row?.parts).toEqual([{ text: "1 didn't load", tone: "plain" }]);
    expect(row?.calls[0]).toMatchObject({
      text: "Couldn't read scaleway.com",
      meta: "didn't load",
    });
  });

  it("names a page it couldn't read, or says a page when its address isn't one", () => {
    const failed = (url: string) =>
      toolRow([page("c", url, "failed", "Reading a page")], false)?.calls[0]?.text;
    expect(failed("https://www.scaleway.com/en")).toBe("Couldn't read scaleway.com");
    expect(failed("hetzner.com/cloud")).toBe("Couldn't read a page");
  });

  it("ends with Stopped when a call never finished", () => {
    const running = page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com");
    expect(texts([search("a", "x"), running])).toEqual(["Searched the web", "Stopped"]);
    expect(toolRow([running], false)?.glyph).toBe("stopped");
    const cancelled = page("c", "https://ovhcloud.com", "cancelled", "Reading ovhcloud.com");
    expect(toolRow([cancelled], true)?.glyph).toBe("stopped");
  });

  it("waits for a yes in gold", () => {
    const row = toolRow([profile("approval", "Changing your profile")], true);
    expect(row?.parts).toEqual([
      { text: "Changing your profile", tone: "plain" },
      { text: "Waiting for your yes", tone: "gold" },
    ]);
    expect(row?.glyph).toBe("waiting");
  });

  it("says the person's answer once given", () => {
    expect(texts([profile("completed", "Changed your profile", "accepted")])).toEqual([
      "Changed your profile",
      "you said yes",
    ]);
    const no = toolRow([profile("rejected", "Changing your profile", "declined")], false);
    expect(no?.parts.map((p) => p.text)).toEqual(["Changing your profile", "you said no"]);
    expect(no?.glyph).toBe("refused");
    expect(no?.calls[0]?.meta).toBe("you said no");
  });

  it("names other tools by their label, once each", () => {
    const sync = (id: string) =>
      call({ callId: id, name: "sync_accounts", label: "Synced accounts", state: "completed" });
    expect(texts([sync("a"), sync("b")])).toEqual(["Synced accounts"]);
  });

  it("lists a search's results by site, and links only http and https", () => {
    const row = toolRow(
      [
        search("a", "x", [
          { title: "Hetzner Cloud prices", url: "https://www.hetzner.com/cloud" },
          { title: "Odd", url: "javascript:alert(1)" },
        ]),
      ],
      false,
    );
    expect(row?.calls[0]).toMatchObject({ text: "Searched the web for “x”", meta: "2 results" });
    expect(row?.calls[0]?.results).toEqual([
      { title: "Hetzner Cloud prices", site: "hetzner.com", href: "https://www.hetzner.com/cloud" },
      { title: "Odd", site: "", href: undefined },
    ]);
    expect(row?.openable).toBe(true);
  });

  it("links a page read to its address", () => {
    const row = toolRow([page("c", "https://www.hetzner.com/cloud")], false);
    expect(row?.calls[0]).toMatchObject({
      text: "Read Hetzner Cloud prices",
      meta: "hetzner.com",
      href: "https://www.hetzner.com/cloud",
    });
  });

  it("shows no row for a reply without shown calls", () => {
    expect(toolRow([{ type: "text", text: "Hi" }], false)).toBeUndefined();
    const hidden = call({
      callId: "h",
      name: "react",
      label: "React",
      state: "completed",
      hidden: true,
    });
    const control = call({ callId: "w", name: "eve__task_wait", kind: "control", label: "Wait" });
    expect(toolRow([hidden, control], false)).toBeUndefined();
  });

  it("copes with output of another shape", () => {
    const odd = call({
      callId: "a",
      name: "web_search",
      label: "Searched the web",
      state: "completed",
      output: "odd",
    });
    expect(toolRow([odd], false)?.calls[0]).toEqual({ id: "a", text: "Searched the web" });
    expect(toolRow([profile("approval", "Changing your profile")], true)?.openable).toBe(false);
  });

  it("draws the row folded, the live words shimmering", async () => {
    const row = toolRow(
      [search("a", "x"), page("c", "https://ovhcloud.com", "running", "Reading ovhcloud.com")],
      true,
    );
    const html = await render(row && <ToolRow row={row} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Searched the web");
    expect(html).toContain('data-text="Reading ovhcloud.com"');
    expect(html).not.toContain("<ul");
  });

  it("folds steps in the browser, and names each when opened", () => {
    const opened = call({
      callId: "o",
      name: "browser_open",
      label: "Opened hetzner.com",
      state: "completed",
      input: { url: "https://www.hetzner.com/cloud" },
      output: { url: "https://www.hetzner.com/cloud", title: "Hetzner Cloud", browser: "01A" },
    });
    const act = (id: string, label: string, state = "completed") =>
      call({ callId: id, name: "browser_act", label, state, input: {}, output: {} });
    expect(texts([opened, act("a", "Clicked “Compare plans”")])).toEqual([
      "Opened hetzner.com",
      "Clicked “Compare plans”",
    ]);
    const several = [
      opened,
      act("a", "Clicked “A”"),
      act("b", "Typed in “B”"),
      act("c", "Clicked “C”"),
    ];
    expect(texts(several)).toEqual(["Opened hetzner.com", "3 steps"]);
    expect(texts([...several, act("d", "Clicking “D”", "running")], true)).toEqual([
      "Opened hetzner.com",
      "3 steps",
      "Clicking “D”",
    ]);
    expect(toolRow(several, false)?.calls.map((c) => [c.text, c.meta, c.href])).toEqual([
      ["Opened Hetzner Cloud", "hetzner.com", "https://www.hetzner.com/cloud"],
      ["Clicked “A”", undefined, undefined],
      ["Typed in “B”", undefined, undefined],
      ["Clicked “C”", undefined, undefined],
    ]);
    // The person had the page: nothing broke, the agent waited.
    const held = call({
      callId: "h",
      name: "browser_act",
      label: "Clicking “Order”",
      state: "failed",
      input: {},
      error: { name: "PageHeld", message: "The person has the page now." },
    });
    expect(texts([opened, held])).toEqual(["Opened hetzner.com", "waited for you"]);
    expect(texts([held])).toEqual(["Waited for you"]);
    expect(toolRow([held], false)?.calls[0]).toMatchObject({
      text: "Clicking “Order”",
      meta: "waited for you",
    });
    const lost = call({ ...opened, state: "failed", output: undefined });
    expect(texts([lost])).toEqual(["1 didn't load"]);
    expect(toolRow([lost], false)?.calls[0]).toMatchObject({ text: "Couldn't open hetzner.com" });
  });

  it("draws each call: results and pages as links to the browser, an odd address as text", async () => {
    const row = toolRow(
      [
        search("s1", "x", [
          { title: "Hetzner Cloud prices", url: "https://www.hetzner.com/cloud" },
          { title: "Odd", url: "javascript:alert(1)" },
        ]),
        page("c", "https://www.hetzner.com/cloud"),
      ],
      false,
    );
    const html = await render(row && <ToolCalls calls={row.calls} />);
    expect(html).toContain('href="https://www.hetzner.com/cloud"');
    expect(html).toContain('target="_blank"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Odd");
  });
});

describe("the agent's browser", () => {
  type Messages = Parameters<typeof lastBrowser>[0];
  const call = (name: string, output?: unknown, hidden = false) => ({
    type: "tool",
    callId: name,
    name,
    label: name,
    state: output ? "completed" : "running",
    hidden,
    output,
  });
  const said = (...parts: unknown[]) =>
    [{ id: "m", role: "assistant", parts }] as unknown as Messages;

  it("is the one its last finished step was in, housekeeping included", () => {
    expect(lastBrowser([])).toBeUndefined();
    expect(lastBrowser(said(call("read_page", { url: "https://a.com", browser: "x" })))).toBe(
      undefined,
    );
    const messages = [
      ...said(call("browser_open", { browser: "01A", url: "https://a.com/x" })),
      ...said(
        call("browser_open", { browser: "01B", url: "https://b.com/" }),
        call("browser_look", { browser: "01B", url: "https://b.com/in" }, true),
        call("browser_act"),
      ),
    ] as Messages;
    expect(lastBrowser(messages)).toEqual({ id: "01B", url: "https://b.com/in" });
    // What came back is the web's and the hub's: anything odd is no browser, not a crash.
    for (const odd of [null, "x", {}, { browser: 1, url: "https://a.com" }])
      expect(lastBrowser(said(call("browser_open", odd)))).toBeUndefined();
  });

  const pane = (props: Partial<Parameters<typeof BrowserView>[0]>) =>
    renderToStaticMarkup(
      <BrowserView
        url="https://www.hetzner.com/cloud?x=1"
        state="live"
        control="agent"
        using={false}
        asking={false}
        handing={false}
        onHide={noop}
        onHand={noop}
        onRetry={noop}
        {...props}
      >
        <p>picture</p>
      </BrowserView>,
    );

  it("names the site and path, and says who has the page", () => {
    const using = pane({ using: true });
    expect(using).toContain("hetzner.com</span>");
    expect(using).toContain("/cloud</span>");
    expect(using).toContain("Your agent is using this page");
    expect(using).toContain("Take over");
    expect(pane({ using: true, asking: true })).toContain("Your agent is waiting for your yes");
    const mine = pane({ control: "person", using: true });
    expect(mine).toContain("You have the page. Your agent waits.");
    expect(mine).toContain("Give back");
    expect(mine).not.toContain("Take over");
  });

  it("claims no address for a page the person may have moved on from", () => {
    const mine = pane({ control: "person" });
    expect(mine).toContain("Last on hetzner.com</span>");
    expect(mine).not.toContain("/cloud");
  });

  it("keeps the keyboard on its button while the page changes hands", () => {
    const button = pane({ handing: true }).match(/<button[^>]*>Take over/)?.[0];
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toContain('disabled=""');
    expect(pane({})).not.toContain("aria-disabled");
  });

  it("takes no click or key from the person until the page is theirs", () => {
    expect(pane({})).toMatch(/class="browser-page"[^>]*inert/);
    expect(pane({ control: "person" })).not.toContain("inert");
  });

  it("says when it closed or cannot be shown, and offers nothing that would not work", () => {
    const closed = pane({ state: "closed" });
    expect(closed).toContain("This browser has closed.");
    expect(closed).not.toContain("Take over");
    expect(closed).not.toContain("picture");
    const failed = pane({ state: "failed" });
    expect(failed).toContain("Cannot show the browser.");
    expect(failed).toContain("Try again");
    expect(failed).not.toContain("picture");
    expect(pane({ handFailed: true })).toContain("That did not work. Try again.");
  });
});

describe("the hub's sign-in answers", () => {
  const hub = async (status: number, code: string) => {
    const { ClientError } = await import("eve/client");
    // The body exactly as the hub sends it (seen from agent/lib/auth.ts under eve dev).
    const body = JSON.stringify({ code, error: "message", ok: false });
    return new ClientError(status, body, { "content-type": "application/json" });
  };

  it("classifies each answer", async () => {
    expect(classify(await hub(401, "invalid_token"))).toBe("expired");
    expect(classify(await hub(403, "organization_required"))).toBe("no-organization");
    expect(classify(await hub(403, "person_removed"))).toBe("removed");
    expect(classify(await hub(503, "auth_unavailable"))).toBe("unreachable");
    expect(classify(await hub(401, "unauthorized"))).toBe("signed-out");
    expect(classify(await hub(403, "cross_site_request"))).toBe("unreachable");
  });

  it("401 invalid_token: refreshes once and retries", async () => {
    const expired = await hub(401, "invalid_token");
    const calls: string[] = [];
    let first = true;
    const result = await retryOnExpired(
      async () => {
        calls.push("run");
        if (first) {
          first = false;
          throw expired;
        }
        return "ok";
      },
      async () => {
        calls.push("refresh");
        return true;
      },
      () => calls.push("sign-in"),
    );
    expect(result).toBe("ok");
    expect(calls).toEqual(["run", "refresh", "run"]);
  });

  it("401 unauthorized (no session at all): straight to sign in, no refresh", async () => {
    const none = await hub(401, "unauthorized");
    const calls: string[] = [];
    await expect(
      retryOnExpired(
        async () => {
          calls.push("run");
          throw none;
        },
        async () => {
          calls.push("refresh");
          return true;
        },
        () => calls.push("sign-in"),
      ),
    ).rejects.toBe(none);
    expect(calls).toEqual(["run", "sign-in"]);
  });

  it("401 invalid_token and a refused refresh: sends the person to sign in, no retry", async () => {
    const expired = await hub(401, "invalid_token");
    const calls: string[] = [];
    await expect(
      retryOnExpired(
        async () => {
          calls.push("run");
          throw expired;
        },
        async () => {
          calls.push("refresh");
          return false;
        },
        () => calls.push("sign-in"),
      ),
    ).rejects.toBe(expired);
    expect(calls).toEqual(["run", "refresh", "sign-in"]);
  });

  it("401 invalid_token twice: sends the person to sign in", async () => {
    const expired = await hub(401, "invalid_token");
    const calls: string[] = [];
    await expect(
      retryOnExpired(
        async () => {
          calls.push("run");
          throw expired;
        },
        async () => {
          calls.push("refresh");
          return true;
        },
        () => calls.push("sign-in"),
      ),
    ).rejects.toBe(expired);
    expect(calls).toEqual(["run", "refresh", "run", "sign-in"]);
  });

  it("403 and 503 are never retried and never sign the person out", async () => {
    for (const [status, code] of [
      [403, "organization_required"],
      [403, "person_removed"],
      [503, "auth_unavailable"],
    ] as const) {
      const error = await hub(status, code);
      const calls: string[] = [];
      await expect(
        retryOnExpired(
          async () => {
            calls.push("run");
            throw error;
          },
          async () => {
            calls.push("refresh");
            return true;
          },
          () => calls.push("sign-in"),
        ),
      ).rejects.toBe(error);
      expect(calls, code).toEqual(["run"]);
    }
  });
});

describe("today", () => {
  const today = (load: Parameters<typeof TodayView>[0]["load"]) =>
    render(<TodayView load={load} retry={noop} states={{}} onAnswer={noop} />);
  const data = {
    waiting: [],
    brief: null,
    briefTime: "09:00",
    finished: [],
    firstDay: false,
  };

  it("renders the shared states", () =>
    sharedStates((load) => <TodayView load={load} retry={noop} states={{}} onAnswer={noop} />));

  it("renders nothing needing you, no brief yet and nothing new", async () => {
    const html = await today(ready(data));
    expect(html).toContain("Nothing needs you.");
    expect(html).toContain("No brief yet. It arrives at 09:00.");
    expect(html).toContain("Change the time");
  });

  it("says so on the first day", async () => {
    expect(await today(ready({ ...data, firstDay: true }))).toContain("nothing has happened yet");
  });

  it("leads with what is waiting, then the brief, then what finished", async () => {
    const html = await today(
      ready({
        ...data,
        waiting: [item],
        brief: { date: "18 Dec", items: [{ text: "Two PRs merged", href: "/inbox" }] },
        finished: [{ id: "f", agent: "Your agent", what: "Filed notes.", at: item.since }],
      }),
    );
    const order = ["Delete the old draft.", "Two PRs merged", "Filed notes."].map((t) =>
      html.indexOf(t),
    );
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("See all");
  });

  it("shows the newest waiting item in front and how many wait", async () => {
    const older = { ...item, id: "i0", what: "Rename the folder." };
    const html = await today(ready({ ...data, waiting: [item, older] }));
    expect(html).toContain("Delete the old draft.");
    expect(html).not.toContain("Rename the folder.");
    expect(html).toContain("1 of 2");
    expect(html).toContain("Next");
  });
});

describe("inbox", () => {
  const inbox = (
    load: Parameters<typeof InboxView>[0]["load"],
    states: Parameters<typeof InboxView>[0]["states"] = {},
  ) => render(<InboxView load={load} retry={noop} states={states} onAnswer={noop} />);

  it("renders the shared states", () =>
    sharedStates((load) => <InboxView load={load} retry={noop} states={{}} onAnswer={noop} />));

  it("renders nothing open and nothing decided", async () => {
    const html = await inbox(ready({ open: [], decided: [] }));
    expect(html).toContain("Nothing is waiting.");
    expect(html).toContain("Nothing decided yet.");
  });

  it("describes the action in full before Approve, with how long it waited", async () => {
    const html = await inbox(ready({ open: [item], decided: [] }));
    expect(html.indexOf("drafts/old.md")).toBeLessThan(html.indexOf("Approve"));
    expect(html).toContain("Waiting 2 h");
  });

  it("renders sending, already answered and did not go through", async () => {
    const one = ready({ open: [item], decided: [] });
    expect(await inbox(one, { i1: "sending" })).toContain("Sending your answer");
    expect(await inbox(one, { i1: "already" })).toContain("Already answered.");
    expect(await inbox(one, { i1: "failed" })).toContain("Your answer did not go through.");
  });

  it("renders a decided item", async () => {
    const html = await inbox(
      ready({
        open: [],
        decided: [{ id: "d", what: "Send it.", choice: "Approve", at: item.since }],
      }),
    );
    expect(html).toContain("You chose: Approve.");
  });
});

const main: Agent = {
  id: "main",
  name: "Your agent",
  kind: "main",
  job: "Handles everything.",
  instructions: "",
  permission: "ask",
  runMode: "cloud",
  state: "idle",
  uses: [],
  timers: [],
  lately: [],
};

describe("agents", () => {
  it("renders the shared states", () =>
    sharedStates((load) => <AgentsView load={load} retry={noop} />));

  it("renders only the main agent, with adding switched off", async () => {
    const html = await render(
      <AgentsView load={ready({ agents: [main], laptopPaired: false })} retry={noop} />,
    );
    expect(html).toContain("Your agent");
    expect(html).toContain("Idle");
    expect(html).not.toContain("Specialists</h2>");
    expect(html).toContain("Specialists arrive later.");
  });

  it("renders specialists after the main agent", async () => {
    const html = await render(
      <AgentsView
        load={ready({
          agents: [main, { ...main, id: "s", name: "Researcher", kind: "specialist" }],
          laptopPaired: false,
        })}
        retry={noop}
      />,
    );
    expect(html.indexOf("Your agent")).toBeLessThan(html.indexOf("Researcher"));
  });
});

describe("agent", () => {
  const agent = (load: Parameters<typeof AgentView>[0]["load"], saveState = "idle" as const) =>
    render(
      <AgentView load={load} retry={noop} saveState={saveState} onChange={noop} onRemove={noop} />,
    );

  it("renders the shared states", () =>
    sharedStates((load) => (
      <AgentView load={load} retry={noop} saveState="idle" onChange={noop} onRemove={noop} />
    )));

  it("renders not found", async () => {
    expect(await agent(ready({ agent: null, laptopPaired: false }))).toContain("Agent not found.");
  });

  it("renders the main agent: no Remove, only cloud, sections in order", async () => {
    const html = await agent(ready({ agent: main, laptopPaired: false }));
    expect(html).not.toContain("Remove this agent");
    expect(html).toContain("Pair a laptop first.");
    expect(html).toContain("Asks you before anything that changes something.");
    const order = ["Main agent", "Permission", "Run mode", "Job and instructions", "Lately"].map(
      (t) => html.indexOf(t),
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("offers Remove for a specialist", async () => {
    const specialist = { ...main, kind: "specialist" as const };
    expect(await agent(ready({ agent: specialist, laptopPaired: true }))).toContain(
      "Remove this agent",
    );
  });

  it("renders saving, saved and did not save", async () => {
    const one = ready({ agent: main, laptopPaired: false });
    expect(
      await render(
        <AgentView load={one} retry={noop} saveState="saving" onChange={noop} onRemove={noop} />,
      ),
    ).toContain("Saving");
    expect(
      await render(
        <AgentView load={one} retry={noop} saveState="saved" onChange={noop} onRemove={noop} />,
      ),
    ).toContain("Saved");
    expect(
      await render(
        <AgentView load={one} retry={noop} saveState="failed" onChange={noop} onRemove={noop} />,
      ),
    ).toContain("Did not save.");
  });

  it("renders paused with Resume", async () => {
    expect(
      await agent(ready({ agent: { ...main, state: "paused" }, laptopPaired: false })),
    ).toContain("Resume");
  });
});

describe("settings", () => {
  const person = {
    id: "u1",
    email: "a@example.com",
    organizationName: "Acme",
    role: "member",
    standIn: false,
  };
  const settings: Settings = {
    profile: { name: "", timeZone: "Asia/Kolkata", workStart: "09:00", workEnd: "18:00" },
    quietHours: { start: "21:00", end: "08:00" },
  };
  const view = (
    load: Parameters<typeof SettingsView>[0]["load"],
    deleting: Parameters<typeof SettingsView>[0]["deleting"] = "idle",
    tab: Parameters<typeof SettingsView>[0]["tab"] = "account",
  ) =>
    render(
      <SettingsView
        tab={tab}
        load={load}
        retry={noop}
        person={person}
        deleting={deleting}
        onSignOut={noop}
        onExport={noop}
        onDelete={noop}
      />,
    );

  it("renders loading and unreachable, keeping the account and Sign out", async () => {
    for (const load of [loading, unreachable]) {
      const html = await view(load);
      expect(html).toContain("a@example.com");
      expect(html).toContain("Sign out");
    }
    expect(await view(unreachable)).toContain("Cannot reach the hub.");
  });

  it("renders the profile and quiet hours, and no place it can't reach you yet", async () => {
    const html = await view(ready(settings), "idle", "you");
    expect(html).toContain("What to call you");
    expect(html).toContain("Quiet hours");
    expect(html).not.toContain("Slack");
    expect(html).not.toContain("later");
  });

  it("renders who you are to your team, and your data", async () => {
    const html = await view(ready({ ...settings, profile: { ...settings.profile, name: "Asha" } }));
    for (const what of ["Asha", "a@example.com", "Acme", "member", "Your data"])
      expect(html).toContain(what);
  });

  it("renders deleting and a failed delete", async () => {
    expect(await view(ready(settings), "deleting")).toContain("Deleting your data");
    expect(await view(ready(settings), "failed")).toContain("Your data was not deleted.");
  });
});

describe("waited", () => {
  it("uses the largest whole unit", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    expect(waited("2026-12-18T11:55:00Z", now)).toBe("5 min");
    expect(waited("2026-12-18T09:00:00Z", now)).toBe("3 h");
    expect(waited("2026-12-17T11:00:00Z", now)).toBe("1 day");
    expect(waited("2026-12-15T12:00:00Z", now)).toBe("3 days");
  });
});

describe("confirm dialog", () => {
  it("keeps the confirm button off until the word is typed", async () => {
    const html = await render(
      <ConfirmDialog
        title="Delete?"
        confirmLabel="Delete"
        word="delete"
        onConfirm={noop}
        onCancel={noop}
      >
        <p>Gone for good.</p>
      </ConfirmDialog>,
    );
    expect(html).toContain("Type &quot;delete&quot; to confirm");
    expect(html).toMatch(/<button type="button" disabled="">Delete<\/button>/);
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
