// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endSession } from "../auth.tsx";
import { NotAvailable } from "../ui.tsx";
import { loadRoster, saveAgent } from "./agents.ts";
import { authApi, HubError } from "./auth.ts";
import {
  type ChatSummary,
  keepHeld,
  listChats,
  loadChat,
  onChatsChange,
  saveChat,
  touchChat,
  withPage,
} from "./chats.ts";
import {
  appName,
  completeConnection,
  consumeConnectReturn,
  disconnectApp,
  forgetConnectReturn,
  isAppId,
  listConnections,
  rememberConnectReturn,
  startConnection,
} from "./connections.ts";
import { frameChanges, loadFrame, loadTimeZone } from "./frame.ts";
import { hub } from "./hub.ts";
import { getAudit, getOrg, getUsage, renameOrg, transferOwnership } from "./org.ts";
import { loadSettings, saveProfile } from "./settings.ts";
import {
  changeMemberRole,
  eraseMember,
  errorId,
  listInvitations,
  listMembers,
  reactivateMember,
  removeMember,
  resendInvitation,
  revokeInvitation,
  sendInvitation,
} from "./team.ts";

type Call = { url: string; method: string; body: unknown; credentials?: RequestCredentials };

/** A hub that answers each URL from `routes`, in order, and records what the browser sent. */
function fakeHub(routes: Record<string, [status: number, body: unknown][]>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      credentials: init.credentials,
    });
    const [status, body] = routes[url]?.shift() ?? [500, { ok: false, code: "unexpected" }];
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
}

const expired = [401, { ok: false, code: "invalid_token", error: "Renew." }] as [number, unknown];
const renewed = [200, { ok: true }] as [number, unknown];
const row = {
  id: "a1",
  kind: "main",
  name: "Main",
  job: "",
  instructions: "",
  permission: "ask",
  runMode: "cloud",
  state: "idle",
};

describe("the hub's data routes", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });

  it("asks the route same-origin, so the session cookie goes along and no token does", async () => {
    const calls = fakeHub({
      "/eve/v1/hub/frame": [[200, { displayName: null, inboxCount: 0, agentState: "idle" }]],
    });
    expect(await loadFrame()).toEqual({ displayName: null, inboxCount: 0, agentState: "idle" });
    expect(calls).toEqual([
      { url: "/eve/v1/hub/frame", method: "GET", body: undefined, credentials: "same-origin" },
    ]);
  });

  it("renews a session WorkOS says needs it, once, then tries again", async () => {
    const calls = fakeHub({
      "/eve/v1/hub/agents": [expired, [200, { agents: [row], laptopPaired: false }]],
      "/eve/v1/auth/refresh": [renewed],
    });
    expect((await loadRoster()).agents).toHaveLength(1);
    expect(calls.map(({ url }) => url)).toEqual([
      "/eve/v1/hub/agents",
      "/eve/v1/auth/refresh",
      "/eve/v1/hub/agents",
    ]);
  });

  it("does not renew twice: a second refusal, or a refused renewal, throws", async () => {
    fakeHub({ "/eve/v1/hub/agents": [expired, expired], "/eve/v1/auth/refresh": [renewed] });
    await expect(loadRoster()).rejects.toMatchObject({ status: 401, code: "invalid_token" });
    const calls = fakeHub({
      "/eve/v1/hub/agents": [expired],
      "/eve/v1/auth/refresh": [[401, { ok: false, code: "sign_in_required", error: "No." }]],
    });
    await expect(loadRoster()).rejects.toBeInstanceOf(HubError);
    expect(calls).toHaveLength(2);
  });

  it("calls that fail together share one renewal", async () => {
    const calls = fakeHub({
      "/eve/v1/hub/frame": [
        expired,
        [200, { displayName: "Ada", inboxCount: 0, agentState: "idle" }],
      ],
      "/eve/v1/hub/agents": [expired, [200, { agents: [row], laptopPaired: false }]],
      "/eve/v1/auth/refresh": [renewed],
    });
    await Promise.all([loadFrame(), loadRoster()]);
    expect(calls.filter(({ url }) => url === "/eve/v1/auth/refresh")).toHaveLength(1);
  });

  it("without WorkOS the page is not available; other refusals throw their code", async () => {
    fakeHub({
      "/eve/v1/hub/frame": [[404, { ok: false, code: "not_configured", error: "No." }]],
      "/eve/v1/hub/profile": [[403, { ok: false, code: "person_removed", error: "No." }]],
    });
    await expect(hub("GET", "frame")).rejects.toBeInstanceOf(NotAvailable);
    await expect(hub("GET", "profile")).rejects.toMatchObject({ code: "person_removed" });
  });

  it("agents: a change goes to that agent, and the frame hears of it once it is saved", async () => {
    const calls = fakeHub({
      "/eve/v1/hub/agents/a1": [
        [200, { ok: true, agent: { ...row, state: "paused" } }],
        [404, { ok: false, code: "agent_not_found", error: "No." }],
      ],
    });
    let changed = 0;
    const count = () => changed++;
    frameChanges.addEventListener("change", count);
    expect(await saveAgent("a1", { state: "paused" })).toEqual({ ...row, state: "paused" });
    expect(changed).toBe(1);
    await expect(saveAgent("a1", { state: "idle" })).rejects.toMatchObject({
      code: "agent_not_found",
    });
    expect(changed).toBe(1);
    frameChanges.removeEventListener("change", count);
    expect(calls.map(({ method, body }) => [method, body])).toEqual([
      ["PATCH", { state: "paused" }],
      ["PATCH", { state: "idle" }],
    ]);
  });

  it("the person's time zone is theirs, or unset when they gave none this browser knows", async () => {
    const zones = ["Asia/Kolkata", "", "Mars/Olympus_Mons"];
    fakeHub({ "/eve/v1/hub/profile": zones.map((timeZone) => [200, { profile: { timeZone } }]) });
    expect([await loadTimeZone(), await loadTimeZone(), await loadTimeZone()]).toEqual([
      expect.stringMatching(/^Asia\/(Kolkata|Calcutta)$/),
      undefined,
      undefined,
    ]);
  });

  it("settings: the profile is the hub's, title and quiet hours too; what is not set stays so", async () => {
    const quiet = { quietStart: "22:00", quietEnd: "08:00" };
    const profile = {
      name: "",
      title: "Product Design",
      timeZone: "",
      workStart: "",
      workEnd: "",
      ...quiet,
    };
    const calls = fakeHub({
      "/eve/v1/hub/profile": [
        [200, { profile }],
        [200, { ok: true }],
      ],
    });
    expect((await loadSettings()).profile).toEqual(profile);
    let changed = 0;
    const count = () => changed++;
    frameChanges.addEventListener("change", count);
    await saveProfile({ ...profile, name: "Ada", title: "Engineering" });
    expect(calls[1]).toMatchObject({
      method: "PUT",
      body: { ...profile, name: "Ada", title: "Engineering" },
    });
    expect(changed).toBe(1);
    frameChanges.removeEventListener("change", count);
  });

  it("a hub from before title or quiet hours omits title on load and save until edited", async () => {
    const profile = { name: "Ada", timeZone: "", workStart: "", workEnd: "" };
    const calls = fakeHub({
      "/eve/v1/hub/profile": [
        [200, { profile }],
        [200, { ok: true }],
        [200, { ok: true }],
      ],
    });
    const loaded = await loadSettings();
    expect(loaded).toEqual({
      profile: { ...profile, quietStart: "", quietEnd: "" },
    });
    expect("title" in loaded.profile).toBe(false);

    // Saving another field without editing title must omit title so an older hub never 400s.
    await saveProfile({ ...loaded.profile, name: "Noor" });
    expect(calls[1]?.body).toEqual({
      name: "Noor",
      timeZone: "",
      workStart: "",
      workEnd: "",
      quietStart: "",
      quietEnd: "",
    });
    expect(Object.hasOwn(calls[1].body as object, "title")).toBe(false);

    // Once title is explicitly set/edited, it is included in the PUT payload.
    await saveProfile({ ...loaded.profile, title: "Design" });
    expect(calls[2]?.body).toMatchObject({ title: "Design" });
  });

  it("conversations: one whose first message still waits in this tab is listed, to its own person", async () => {
    const at = (hour: number) => new Date(Date.UTC(2026, 11, 22, hour)).toISOString();
    const listed = { id: "c2", title: "Hire", lastActive: at(10) };
    const answer = [200, { conversations: [listed] }] as [number, unknown];
    fakeHub({ "/eve/v1/hub/conversations": [answer, answer, answer] });
    const wait = (id: string, hour: number, text: string) =>
      keepHeld("p1", id, [{ id: `${id} ${hour}`, at: at(hour), text, files: [] }]);
    wait("c1", 9, "Draft the update\nfor the board");
    wait("c2", 11, "More of the same");
    const own = { id: "c1", title: "Draft the update", lastActive: at(9) };
    expect(withPage("p1", undefined, await listChats()).chats).toEqual([listed, own]);
    wait("c1", 12, "Draft the update\nfor the board");
    expect(withPage("p1", undefined, await listChats()).chats).toEqual([
      { ...own, lastActive: at(12) },
      listed,
    ]);
    expect(withPage("p", undefined, await listChats()).chats).toEqual([listed]);
    keepHeld("p1", "c1", []);
    keepHeld("p1", "c2", []);
  });

  it("conversations: older ones come after, and each stands where it was last used", async () => {
    const chat = (id: string, minute: number, title = id): ChatSummary => ({
      ...{ id, title, lastActive: new Date(Date.UTC(2026, 11, 22, 9, minute)).toISOString() },
    });
    const ids = (list: { chats: readonly ChatSummary[] }) => list.chats.map(({ id }) => id).join();
    const calls = fakeHub({
      "/eve/v1/hub/conversations?before=2%3A00_c": [[200, { conversations: [] }]],
    });
    await listChats("2:00_c");
    expect(calls).toHaveLength(1);
    const first = { conversations: [chat("d", 40), chat("c", 30)], next: "c" };
    const short = withPage("p1", undefined, first);
    expect([ids(short), short.next]).toEqual(["d,c", "c"]);
    // Until older ones are asked for, the list is the hub's newest page alone.
    const pushed = { conversations: [chat("e", 50), chat("d", 40)], next: "d" };
    expect(withPage("p1", short, pushed)).toMatchObject({ next: "d", read: { length: 2 } });

    const older = { conversations: [chat("b", 20), chat("a", 10)], next: "a" };
    const long = withPage("p1", short, older, true);
    expect([ids(long), long.next]).toEqual(["d,c,b,a", "a"]);
    // A new one begins and an old one is written in: none is lost, none is there twice.
    const later = { conversations: [chat("b", 59, "Now"), chat("e", 50)], next: "e" };
    const moved = withPage("p1", long, later);
    expect([ids(moved), moved.next, moved.chats[0]?.title]).toEqual(["b,e,d,c,a", "a", "Now"]);
    // A page that was asked for before that comes after it.
    expect(ids(withPage("p1", moved, older, true))).toBe("b,e,d,c,a");
    expect(withPage("p1", moved, { conversations: [] }, true).next).toBeUndefined();
    expect(ids(withPage("p2", moved, first))).toBe("d,c");
  });

  it("conversations: one that waits is still with the agent it was written to", async () => {
    fakeHub({ "/eve/v1/hub/conversations": [[200, { conversations: [] }]] });
    const at = new Date(0).toISOString();
    keepHeld("p1", "c1", [{ id: "h1", at, text: "Find a train", files: [], agent: "s1" }]);
    expect(withPage("p1", undefined, await listChats()).chats).toEqual([
      { id: "c1", title: "Find a train", lastActive: at, agent: "s1" },
    ]);
    keepHeld("p1", "c1", []);
  });

  it("conversations: a new one says whom it is with", async () => {
    const calls = fakeHub({ "/eve/v1/hub/conversations/c1": [[200, { ok: true }]] });
    await touchChat("c1", "Find a train", "s1");
    expect(calls[0]?.body).toEqual({ title: "Find a train", agent: "s1" });
  });

  it("conversations: listed, opened from eve's session, started and recorded on the hub", async () => {
    const list = [{ id: "c2", title: "Hire", lastActive: new Date(0).toISOString() }];
    const conversation = { id: "c2", title: "Hire", lastActive: list[0]?.lastActive };
    const calls = fakeHub({
      "/eve/v1/hub/conversations": [[200, { conversations: list }]],
      "/eve/v1/hub/conversations/c1": [
        [404, { ok: false, code: "conversation_not_found", error: "No." }],
        [200, { ok: true }],
        [200, { ok: true }],
      ],
      "/eve/v1/hub/conversations/c2": [
        [200, { conversation: { ...conversation, session: null } }],
        [200, { conversation: { ...conversation, session: "ses_2" } }],
      ],
    });
    expect(withPage("p1", undefined, await listChats()).chats).toEqual(list);
    // Not in this person's list, or not started yet: it opens empty.
    expect(await loadChat("c1")).toEqual({});
    expect(await loadChat("c2")).toEqual({ title: "Hire" });
    expect(await loadChat("c2")).toEqual({
      title: "Hire",
      session: { sessionId: "ses_2", streamIndex: 0 },
    });

    let changes = 0;
    const stop = onChatsChange(() => changes++);
    await touchChat("c1", `  A\tlong\u0001 first line ${"x".repeat(90)}\nand a second`);
    await saveChat("c1", { session: { sessionId: "ses_1", streamIndex: 7 } });
    expect(changes).toBe(1);
    stop();
    expect(calls.slice(4).map(({ method, body }) => [method, body])).toEqual([
      ["PUT", { title: `A long first line ${"x".repeat(62)}` }],
      ["PATCH", { session: "ses_1" }],
    ]);
  });

  it("without WorkOS a conversation still opens and sends, unlisted", async () => {
    const notConfigured = [404, { ok: false, code: "not_configured", error: "No." }] as [
      number,
      unknown,
    ];
    fakeHub({ "/eve/v1/hub/conversations/c1": [notConfigured, notConfigured, notConfigured] });
    expect(await loadChat("c1")).toEqual({});
    await touchChat("c1", "Plans");
    await saveChat("c1", { session: { sessionId: "ses_1", streamIndex: 0 } });
  });

  it("a conversation the hub cannot reach throws, so the page says so", async () => {
    fakeHub({});
    await expect(loadChat("c1")).rejects.toBeInstanceOf(HubError);
    await expect(touchChat("c1", "Plans")).rejects.toBeInstanceOf(HubError);
  });

  it("supports POST through hub() and renews expired sessions once", async () => {
    const calls = fakeHub({
      "/eve/v1/hub/connections/complete": [expired, [200, { app: "gmail" }]],
      "/eve/v1/auth/refresh": [renewed],
    });
    expect(
      await hub<{ app: string }>("POST", "connections/complete", { sessionUri: "u1" }),
    ).toEqual({ app: "gmail" });
    expect(calls).toEqual([
      {
        url: "/eve/v1/hub/connections/complete",
        method: "POST",
        body: { sessionUri: "u1" },
        credentials: "same-origin",
      },
      {
        url: "/eve/v1/auth/refresh",
        method: "POST",
        body: undefined,
        credentials: "same-origin",
      },
      {
        url: "/eve/v1/hub/connections/complete",
        method: "POST",
        body: { sessionUri: "u1" },
        credentials: "same-origin",
      },
    ]);
  });

  it("connections: lists, starts, completes and disconnects apps, and maps not_configured to NotAvailable", async () => {
    const appRow = {
      app: "gmail",
      name: "Gmail",
      description: "Read and send email",
      state: "not_connected",
    };
    const calls = fakeHub({
      "/eve/v1/hub/connections": [
        [200, { apps: [appRow] }],
        [404, { ok: false, code: "not_configured", error: "No." }],
        [502, { ok: false, code: "apps_unavailable", error: "Down." }],
      ],
      "/eve/v1/hub/connections/gmail": [
        [200, { url: "https://connect.example/oauth" }],
        [200, { url: "javascript:alert(1)" }],
        [200, { ok: true }],
        [404, { ok: false, code: "connection_not_found", error: "That app is not connected." }],
        [502, { ok: false, code: "apps_unavailable", error: "Down." }],
      ],
      "/eve/v1/hub/connections/complete": [
        [200, { app: "gmail" }],
        [404, { ok: false, code: "link_expired", error: "Expired." }],
      ],
    });
    expect(await listConnections()).toEqual([appRow]);
    await expect(listConnections()).rejects.toBeInstanceOf(NotAvailable);
    await expect(listConnections()).rejects.toMatchObject({
      status: 502,
      code: "apps_unavailable",
    });

    expect(await startConnection("gmail")).toEqual({ url: "https://connect.example/oauth" });
    await expect(startConnection("gmail")).rejects.toThrow("invalid_connect_url");
    await disconnectApp("gmail");
    // 404 connection_not_found means it is already disconnected and resolves cleanly.
    await disconnectApp("gmail");
    await expect(disconnectApp("gmail")).rejects.toMatchObject({
      status: 502,
      code: "apps_unavailable",
    });
    expect(await completeConnection("uri_1")).toEqual({ app: "gmail" });
    await expect(completeConnection("uri_2")).rejects.toMatchObject({
      status: 404,
      code: "link_expired",
    });
    expect(calls.slice(3).map(({ method, url, body }) => [method, url, body])).toEqual([
      ["PUT", "/eve/v1/hub/connections/gmail", {}],
      ["PUT", "/eve/v1/hub/connections/gmail", {}],
      ["DELETE", "/eve/v1/hub/connections/gmail", undefined],
      ["DELETE", "/eve/v1/hub/connections/gmail", undefined],
      ["DELETE", "/eve/v1/hub/connections/gmail", undefined],
      ["POST", "/eve/v1/hub/connections/complete", { sessionUri: "uri_1" }],
      ["POST", "/eve/v1/hub/connections/complete", { sessionUri: "uri_2" }],
    ]);
    expect(isAppId("gmail")).toBe(true);
    expect(isAppId("constructor")).toBe(false);
    expect(isAppId("__proto__")).toBe(false);
    expect(appName("constructor")).toBe("constructor");
  });

  it("connections: deduplicates an in-flight completeConnection and allows a fresh retry after failure", async () => {
    const calls = fakeHub({
      "/eve/v1/hub/connections/complete": [
        [502, { ok: false, code: "apps_unavailable", error: "Down." }],
        [200, { app: "slack" }],
      ],
    });
    const first = completeConnection("same_uri");
    const second = completeConnection("same_uri");
    expect(second).toBe(first);
    await expect(first).rejects.toMatchObject({ status: 502, code: "apps_unavailable" });
    expect(calls).toHaveLength(1);
    expect(await completeConnection("same_uri")).toEqual({ app: "slack" });
    expect(calls).toHaveLength(2);
  });

  it("connections: remembers return paths per person in sessionStorage and clears them on sign-out", async () => {
    rememberConnectReturn("p1", "/chat/c1");
    rememberConnectReturn("p2", "/settings?tab=apps");
    expect(sessionStorage.getItem("oryxa.connectReturn:p1")).toBe("/chat/c1");
    expect(consumeConnectReturn("p1")).toBe("/chat/c1");
    expect(consumeConnectReturn("p1")).toBeUndefined();
    expect(consumeConnectReturn("p2")).toBe("/settings?tab=apps");

    for (const unsafe of [
      "//evil.example",
      "/.//evil.example",
      "/..//evil.example",
      "/./\\evil.example",
      "/\t/evil.example",
      "https://evil.example/chat/c1",
      "/connected?session_uri=x",
    ]) {
      rememberConnectReturn("p1", unsafe);
      expect(consumeConnectReturn("p1"), unsafe).toBeUndefined();
    }

    rememberConnectReturn("p1", "/chat/c1");
    rememberConnectReturn("p2", "/settings");
    forgetConnectReturn();
    expect(sessionStorage.length).toBe(0);

    rememberConnectReturn("p1", "/chat/c9");
    await endSession({ signOut: async () => ({ ok: true }) });
    expect(sessionStorage.getItem("oryxa.connectReturn:p1")).toBeNull();
  });

  it("auth: me carries organizationId, code routes forward invitationToken, and invite routes work", async () => {
    const calls = fakeHub({
      "/eve/v1/auth/me": [
        [
          200,
          {
            person: "p1",
            email: "a@example.com",
            organization: { id: "org_1", name: "Acme" },
            role: "admin",
            standIn: false,
          },
        ],
      ],
      "/eve/v1/auth/code/start": [[200, { ok: true }]],
      "/eve/v1/auth/code/verify": [[200, { ok: true, next: "done" }]],
      "/eve/v1/auth/invite/lookup": [
        [
          200,
          {
            ok: true,
            state: "pending",
            organizationName: "Acme",
            email: "new@example.com",
            expiresAt: "2026-12-31T00:00:00.000Z",
          },
        ],
      ],
      "/eve/v1/auth/invite/accept": [expired, [200, { ok: true, next: "done" }]],
      "/eve/v1/auth/refresh": [renewed],
    });
    expect(await authApi.me()).toEqual({
      id: "p1",
      email: "a@example.com",
      organizationId: "org_1",
      organizationName: "Acme",
      role: "admin",
      standIn: false,
    });
    await authApi.startCode("new@example.com", "tok_1");
    await authApi.verifyCode("new@example.com", "123456", "tok_1");
    expect(await authApi.lookupInvite("tok_1")).toMatchObject({
      state: "pending",
      organizationName: "Acme",
      email: "new@example.com",
    });
    expect(await authApi.acceptInvite("tok_1")).toEqual({ ok: true, next: "done" });
    expect(calls.slice(1).map(({ url, method, body }) => [method, url, body])).toEqual([
      ["POST", "/eve/v1/auth/code/start", { email: "new@example.com", invitationToken: "tok_1" }],
      [
        "POST",
        "/eve/v1/auth/code/verify",
        { email: "new@example.com", code: "123456", invitationToken: "tok_1" },
      ],
      ["POST", "/eve/v1/auth/invite/lookup", { token: "tok_1" }],
      ["POST", "/eve/v1/auth/invite/accept", { token: "tok_1" }],
      ["POST", "/eve/v1/auth/refresh", undefined],
      ["POST", "/eve/v1/auth/invite/accept", { token: "tok_1" }],
    ]);
  });

  it("team: lists, updates roles, removes, reactivates, manages invitations, and preserves conflict ids", async () => {
    const member = {
      id: "m1",
      displayName: "Asha",
      title: "Design",
      email: "asha@example.com",
      role: "member",
      timeZone: "Asia/Kolkata",
      status: "active",
      joinedAt: "2026-12-01T00:00:00.000Z",
      removedAt: null,
    };
    const invitation = {
      id: "inv1",
      email: "noor@example.com",
      role: "admin",
      invitedBy: "m1",
      createdAt: "2026-12-20T00:00:00.000Z",
      expiresAt: "2026-12-27T00:00:00.000Z",
    };
    const calls = fakeHub({
      "/eve/v1/hub/team/members": [[200, { members: [member], emailsUnavailable: false }]],
      "/eve/v1/hub/team/members?emails=false": [
        [200, { members: [{ ...member, email: null }], emailsUnavailable: false }],
      ],
      "/eve/v1/hub/team/members?status=removed": [
        [403, { ok: false, code: "forbidden", error: "No." }],
      ],
      "/eve/v1/hub/team/members/m1": [
        [200, { ok: true, member: { id: "m1", role: "admin" } }],
        [409, { ok: false, code: "last_owner", error: "Keep one owner." }],
        [200, { ok: true, failed: ["memory"] }],
      ],
      "/eve/v1/hub/team/members/m1/erase": [[200, { ok: true, failed: [] }]],
      "/eve/v1/hub/team/members/m1/reactivate": [
        [200, { ok: true, member: { id: "m1", role: "member", status: "active" } }],
      ],
      "/eve/v1/hub/team/invitations": [
        [200, { invitations: [invitation] }],
        [403, { ok: false, code: "forbidden", error: "No." }],
        [201, { ok: true, emailed: false, invitation }],
        [409, { ok: false, code: "member_removed", error: "Removed.", personId: "m9" }],
        [409, { ok: false, code: "invitation_exists", error: "Pending.", invitationId: "inv9" }],
      ],
      "/eve/v1/hub/team/invitations/inv1/resend": [[200, { ok: true, emailed: true, invitation }]],
      "/eve/v1/hub/team/invitations/inv1": [[200, { ok: true }]],
    });

    expect(await listMembers()).toEqual({ members: [member], emailsUnavailable: false });
    expect(await listMembers("active", { emails: false })).toEqual({
      members: [{ ...member, email: null }],
      emailsUnavailable: false,
    });
    await expect(listMembers("removed")).rejects.toBeInstanceOf(NotAvailable);
    expect(await changeMemberRole("m1", "admin")).toEqual({ id: "m1", role: "admin" });
    await expect(changeMemberRole("m1", "member")).rejects.toMatchObject({
      status: 409,
      code: "last_owner",
    });
    expect(await removeMember("m1")).toEqual(["memory"]);
    expect(await eraseMember("m1")).toEqual([]);
    expect(await reactivateMember("m1")).toEqual({ id: "m1", role: "member", status: "active" });

    expect(await listInvitations()).toEqual([invitation]);
    await expect(listInvitations()).rejects.toBeInstanceOf(NotAvailable);
    expect(await sendInvitation("noor@example.com", "admin")).toEqual({
      invitation,
      emailed: false,
    });

    const removedErr = await sendInvitation("old@example.com").catch((e) => e);
    expect(removedErr).toMatchObject({ status: 409, code: "member_removed" });
    expect(errorId(removedErr, "personId")).toBe("m9");

    const existsErr = await sendInvitation("pending@example.com").catch((e) => e);
    expect(existsErr).toMatchObject({ status: 409, code: "invitation_exists" });
    expect(errorId(existsErr, "invitationId")).toBe("inv9");

    expect(await resendInvitation("inv1")).toEqual({ invitation, emailed: true });
    await revokeInvitation("inv1");

    expect(calls.map(({ method, url, body }) => [method, url, body])).toEqual([
      ["GET", "/eve/v1/hub/team/members", undefined],
      ["GET", "/eve/v1/hub/team/members?emails=false", undefined],
      ["GET", "/eve/v1/hub/team/members?status=removed", undefined],
      ["PATCH", "/eve/v1/hub/team/members/m1", { role: "admin" }],
      ["PATCH", "/eve/v1/hub/team/members/m1", { role: "member" }],
      ["DELETE", "/eve/v1/hub/team/members/m1", undefined],
      ["POST", "/eve/v1/hub/team/members/m1/erase", undefined],
      ["POST", "/eve/v1/hub/team/members/m1/reactivate", {}],
      ["GET", "/eve/v1/hub/team/invitations", undefined],
      ["GET", "/eve/v1/hub/team/invitations", undefined],
      ["POST", "/eve/v1/hub/team/invitations", { email: "noor@example.com", role: "admin" }],
      ["POST", "/eve/v1/hub/team/invitations", { email: "old@example.com" }],
      ["POST", "/eve/v1/hub/team/invitations", { email: "pending@example.com" }],
      ["POST", "/eve/v1/hub/team/invitations/inv1/resend", undefined],
      ["DELETE", "/eve/v1/hub/team/invitations/inv1", undefined],
    ]);
  });

  it("org: reads, renames, transfers ownership, reads usage and audit, and maps 403 to NotAvailable", async () => {
    const org = {
      id: "o1",
      name: "Acme",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      activeMembers: 3,
      removedMembers: 1,
      pendingInvitations: 2,
    };
    const usage = {
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      totals: {
        turns: 5,
        inputTokens: 100,
        outputTokens: 50,
        cachedTokens: 20,
        cacheWriteTokens: 10,
      },
      byPerson: [],
      byModel: [],
      byDay: [],
    };
    const audit = { events: [], nextCursor: "cur_1" };
    const calls = fakeHub({
      "/eve/v1/hub/org": [
        [200, { organization: org }],
        [403, { ok: false, code: "forbidden", error: "No." }],
        [200, { ok: true, organization: { id: "o1", name: "Acme AI" } }],
      ],
      "/eve/v1/hub/org/transfer-ownership": [[200, { ok: true, owner: "m2", selfRole: "admin" }]],
      "/eve/v1/hub/org/usage?from=2026-12-01&to=2026-12-24": [
        [200, usage],
        [403, { ok: false, code: "forbidden", error: "No." }],
      ],
      "/eve/v1/hub/org/audit?type=member.removed&personId=m1&before=cur_0&limit=25": [
        [200, audit],
        [403, { ok: false, code: "forbidden", error: "No." }],
      ],
    });

    expect(await getOrg()).toEqual(org);
    await expect(getOrg()).rejects.toBeInstanceOf(NotAvailable);
    expect(await renameOrg("Acme AI")).toEqual({ id: "o1", name: "Acme AI" });
    expect(await transferOwnership("m2", "admin")).toEqual({ owner: "m2", selfRole: "admin" });
    expect(await getUsage("2026-12-01", "2026-12-24")).toEqual(usage);
    await expect(getUsage("2026-12-01", "2026-12-24")).rejects.toBeInstanceOf(NotAvailable);
    expect(
      await getAudit({ type: "member.removed", personId: "m1", before: "cur_0", limit: 25 }),
    ).toEqual(audit);
    await expect(
      getAudit({ type: "member.removed", personId: "m1", before: "cur_0", limit: 25 }),
    ).rejects.toBeInstanceOf(NotAvailable);

    expect(calls[2]).toMatchObject({ method: "PATCH", body: { name: "Acme AI" } });
    expect(calls[3]).toMatchObject({
      method: "POST",
      body: { targetPersonId: "m2", demoteSelfTo: "admin" },
    });
  });
});
