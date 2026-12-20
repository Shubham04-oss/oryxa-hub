import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotAvailable } from "../ui.tsx";
import { loadAgent, loadRoster, removeAgent, saveAgent } from "./agents.ts";
import { HubError } from "./auth.ts";
import { frameChanges, loadFrame } from "./frame.ts";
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
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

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

  it("agents: an unknown one is not found; a change and a removal go to that agent", async () => {
    const calls = fakeHub({
      "/eve/v1/hub/agents/nope": [[404, { ok: false, code: "agent_not_found", error: "No." }]],
      "/eve/v1/hub/agents/a1": [
        [200, { ok: true, agent: { ...row, state: "paused" } }],
        [200, { ok: true }],
      ],
    });
    let changed = 0;
    const count = () => changed++;
    frameChanges.addEventListener("change", count);
    expect(await loadAgent("nope")).toEqual({ agent: null, laptopPaired: false });
    expect(changed).toBe(0);
    expect(await saveAgent("a1", { state: "paused" })).toEqual({
      ...row,
      state: "paused",
      uses: [],
      timers: [],
      lately: [],
    });
    await removeAgent("a1");
    expect(changed).toBe(2);
    frameChanges.removeEventListener("change", count);
    expect(calls.slice(1).map(({ method, body }) => [method, body])).toEqual([
      ["PATCH", { state: "paused" }],
      ["DELETE", undefined],
    ]);
  });

  it("settings: the profile is the hub's; the time zone is suggested until one is saved", async () => {
    const profile = { name: "", timeZone: "", workStart: "", workEnd: "" };
    const calls = fakeHub({
      "/eve/v1/hub/profile": [
        [200, { profile }],
        [200, { ok: true }],
      ],
    });
    const settings = await loadSettings();
    expect(settings.profile).toEqual({
      ...profile,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    let changed = 0;
    const count = () => changed++;
    frameChanges.addEventListener("change", count);
    await saveProfile({ ...profile, name: "Ada" });
    expect(calls[1]).toMatchObject({ method: "PUT", body: { ...profile, name: "Ada" } });
    expect(changed).toBe(1);
    frameChanges.removeEventListener("change", count);
  });

  it("deleting data is refused until the hub can do it, so nobody is told it is gone", async () => {
    const calls = fakeHub({});
    await expect(deleteData()).rejects.toBeInstanceOf(NotAvailable);
    expect(calls).toEqual([]);
  });
});
