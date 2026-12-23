// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endSession } from "../auth.tsx";
import { NotAvailable } from "../ui.tsx";
import { loadRoster, saveAgent } from "./agents.ts";
import { HubError } from "./auth.ts";
import { keepHeld, listChats, loadChat, onChatsChange, saveChat, touchChat } from "./chats.ts";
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
import { deleteData, loadSettings, saveProfile } from "./settings.ts";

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

  it("settings: the profile is the hub's, quiet hours too; what is not set stays so", async () => {
    const quiet = { quietStart: "22:00", quietEnd: "08:00" };
    const profile = { name: "", timeZone: "", workStart: "", workEnd: "", ...quiet };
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
    await saveProfile({ ...profile, name: "Ada" });
    expect(calls[1]).toMatchObject({ method: "PUT", body: { ...profile, name: "Ada" } });
    expect(changed).toBe(1);
    frameChanges.removeEventListener("change", count);
  });

  it("a hub from before quiet hours has none set, rather than something odd", async () => {
    const profile = { name: "Ada", timeZone: "", workStart: "", workEnd: "" };
    fakeHub({ "/eve/v1/hub/profile": [[200, { profile }]] });
    expect(await loadSettings()).toEqual({ profile: { ...profile, quietStart: "", quietEnd: "" } });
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
    expect(await listChats("p1")).toEqual([listed, own]);
    wait("c1", 12, "Draft the update\nfor the board");
    expect(await listChats("p1")).toEqual([{ ...own, lastActive: at(12) }, listed]);
    expect(await listChats("p")).toEqual([listed]);
    keepHeld("p1", "c1", []);
    keepHeld("p1", "c2", []);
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
    expect(await listChats("p1")).toEqual(list);
    // Not in this person's list, or not started yet: it opens empty.
    expect(await loadChat("c1")).toEqual({});
    expect(await loadChat("c2")).toEqual({});
    expect(await loadChat("c2")).toEqual({ session: { sessionId: "ses_2", streamIndex: 0 } });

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

  it("deleting data is refused until the hub can do it, so nobody is told it is gone", async () => {
    const calls = fakeHub({});
    await expect(deleteData()).rejects.toBeInstanceOf(NotAvailable);
    expect(calls).toEqual([]);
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
});
