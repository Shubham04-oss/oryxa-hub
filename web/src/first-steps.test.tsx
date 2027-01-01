// @vitest-environment happy-dom
// Every way in, in the real app against the stand's hub: who is asked the first steps, that they come once,
// and that nothing in them keeps anybody out.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { answer, usual, type World, world } from "../visual/world.ts";
import { Auth } from "./auth.tsx";
import { type Check, keptSeat, type ThisMac } from "./data/this-mac.ts";
import { router } from "./router.tsx";
import { asMacApp, named, press, type } from "./test-kit.tsx";

const RIYA = usual.me?.person ?? "";
const unnamed = { ...usual.profile, name: "", title: "" };
const newTeam = { next: { next: "name_team" as const } };
const notConnected = usual.apps.map((app) => ({ ...app, state: "not_connected" as const }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  asMacApp();
  return () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete window.thisMac;
  };
});

type Asked = { method: string; path: string; body?: Record<string, unknown> };
/** The stand's hub; `refuse` answers in its place where it says something. */
function hub(
  over: Partial<World>,
  refuse: (path: string) => Promise<Response> | undefined = () => undefined,
) {
  const w = world({ me: null, profile: unnamed, apps: notConnected, ...over });
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace("/eve/v1/", "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    asked.push({ method: init.method ?? "GET", path, body });
    const refused = refuse(path);
    if (refused) return refused;
    const { status, body: said } = answer(w, init.method ?? "GET", path, body);
    return Response.json(said, { status });
  });
  return { w, asked };
}
/** The Mac app with its bridge, where these two stand like that. */
function mac(claude: Check["status"] = "signed_out", codex: Check["status"] = "not_installed") {
  const stands = { claude, codex };
  const signIn = vi.fn(async (app: "claude" | "codex"): Promise<Check> => {
    stands[app] = "ready";
    return { status: "ready" };
  });
  window.thisMac = {
    check: async (app: "claude" | "codex") => ({ status: stands[app] }),
    signIn,
  } as unknown as ThisMac;
  return { stands, signIn };
}

async function open(path: string) {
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
  const title = () => page.querySelector("h1")?.textContent;
  return {
    page,
    title,
    /** A link that opens a page of the app's (main.tsx). */
    goes: (to: string) => act(async () => app.history.push(to)),
    /** What is asked now, once it is. */
    asks: (words: string) => vi.waitFor(() => expect(title()).toBe(words)),
    /** The app itself, and no question before it. */
    isIn: () =>
      vi.waitFor(() => {
        expect(app.state.location.pathname).toMatch(/^\/(chat|inbox|settings)/);
        expect(page.querySelector(".stairs")).toBeNull();
      }),
  };
}

const field = (label: string) =>
  document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`) as HTMLInputElement;
const sendsCode = async (button: "Sign in" | "Go on") => {
  if (field("Your work email")) await type(field("Your work email"), "riya@example.com");
  await press("button", "Send code");
  await type(document.querySelector(".stairs-code input") as HTMLInputElement, "417529");
  await press("button", button);
};
const says = (words: string) => type(field("Your name"), words);
const step = () => document.querySelector(".stairs-brand small")?.textContent;

describe("somebody new", () => {
  it("with a team of their own: six steps, what they say is kept, and then the app", async () => {
    const { signIn } = mac();
    const { w, asked } = hub({ auth: newTeam });
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    const at = await open("/sign-up");
    expect(at.title()).toBe("Start here");
    expect(step()).toBe("Step 1 of 6");
    await sendsCode("Go on");
    expect([at.title(), step()]).toEqual(["Name your team", "Step 3 of 6"]);
    await type(field("Team or company name"), "Sample Studio");
    await press("button", "Create");

    await at.asks("Who are you?");
    expect(step()).toBe("Step 4 of 6");
    expect(document.activeElement).toBe(field("Your name"));
    await says(" Riya ");
    await type(field("What you do"), "Founder");
    await press("button", "Go on");
    // All of the profile goes along, so what the hub had stays.
    expect(w.profile).toEqual({ ...unnamed, name: "Riya", title: "Founder" });

    await at.asks("Who answers?");
    expect(step()).toBe("Step 5 of 6");
    expect(at.page.textContent).toContain("You’re signed out");
    expect(at.page.textContent).toContain("Not on this Mac");
    await press("button", "Go on");
    expect(at.page.textContent).toContain("Pick who answers first.");
    await press("button", "Sign in to Claude");
    expect(signIn).toHaveBeenCalledWith("claude");
    // It answers now, so it is the one they pick.
    expect(at.page.textContent).toContain("Ready, on your own plan");
    expect(at.page.textContent).not.toContain("Pick who answers first.");
    await press("button", "Go on");
    expect(keptSeat(RIYA)).toBe("claude");

    await at.asks("What may Atlas see?");
    expect(step()).toBe("Step 6 of 6");
    await press("button", "Connect Google");
    expect(assign).toHaveBeenCalledWith("https://connect.example/gmail");
    expect(asked.at(-1)).toMatchObject({ method: "PUT", path: "hub/connections/gmail" });
    await press("button", "Open Oryxa");
    await at.isIn();
  });

  it("who is invited names no team: five steps", async () => {
    mac("ready");
    hub({
      auth: {
        next: { next: "done" },
        invite: {
          ...{ ok: true, state: "pending", organizationName: "Sample Studio" },
          ...{ email: "dev@example.com", expiresAt: "2027-01-05T00:00:00.000Z" },
        },
      },
    });
    const at = await open("/invite?token=sample");
    await at.asks("Join Sample Studio");
    expect(step()).toBe("Step 1 of 5");
    await sendsCode("Go on");
    await at.asks("Who are you?");
    expect(step()).toBe("Step 3 of 5");
    await says("Dev");
    await press("button", "Go on");
    await at.asks("Who answers?");
    // One that is ready is picked before they say anything.
    expect(named("button", "ClaudeReady, on your own plan")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    await press("button", "Our cloudNeeds nothing on this Mac");
    await press("button", "Go on");
    expect(keptSeat(RIYA)).toBe("cloud");
    await at.asks("What may Atlas see?");
    await press("button", "Later");
    await at.isIn();
  });

  it("another invitation that comes meanwhile is asked about first", async () => {
    mac();
    hub({
      auth: {
        next: { next: "done" },
        invite: {
          ...{ ok: true, state: "pending", organizationName: "Northwind" },
          ...{ email: "dev@example.com", expiresAt: "2027-01-05T00:00:00.000Z" },
        },
      },
    });
    const at = await open("/invite?token=one");
    await at.asks("Join Northwind");
    await sendsCode("Go on");
    await at.asks("Who are you?");
    await at.goes("/invite?token=two");
    await at.asks("Join Northwind");
    expect(at.page.textContent).toContain("This invitation is for dev@example.com.");
  });

  it("who chooses between teams, or comes in by Sign in, is asked too", async () => {
    mac();
    hub({
      auth: {
        next: {
          next: "choose_organization",
          organizations: [
            { id: "o1", name: "Sample Studio" },
            { id: "o2", name: "Northwind" },
          ],
        },
      },
    });
    const at = await open("/sign-in");
    expect(step()).toBeUndefined();
    await sendsCode("Sign in");
    await at.asks("Which team?");
    await press("button", "Northwind");
    await at.asks("Who are you?");
    expect(step()).toBe("Step 3 of 5");
  });

  it("without the bridge nobody is asked who answers", async () => {
    hub({ auth: newTeam });
    const at = await open("/sign-up");
    expect(step()).toBe("Step 1 of 5");
    await sendsCode("Go on");
    await type(field("Team or company name"), "Sample Studio");
    await press("button", "Create");
    await at.asks("Who are you?");
    await says("Riya");
    await press("button", "Go on");
    await at.asks("What may Atlas see?");
    expect(step()).toBe("Step 5 of 5");
  });

  it("is told of their agent by its name, or as theirs while it has none", async () => {
    mac();
    hub({ me: usual.me, agents: [{ ...usual.agents[0], name: "Main" }] });
    const at = await open("/sign-up");
    await at.asks("Who are you?");
    expect(at.page.textContent).toContain("So that Atlas calls you by your name.");
    await says("Riya");
    await press("button", "Go on");
    await at.asks("Who answers?");
    expect(at.page.textContent).toContain("Atlas works on your own plan.");
    await press("button", "Later");
    await at.asks("What may Atlas see?");
  });

  it("an older hub that keeps no title and has no apps is asked for neither", async () => {
    const { name, timeZone, workStart, workEnd, quietStart, quietEnd } = unnamed;
    const old = { name, timeZone, workStart, workEnd, quietStart, quietEnd };
    const { asked } = hub({ me: usual.me, profile: old as World["profile"] }, (path) =>
      path === "hub/connections"
        ? Promise.resolve(Response.json({ ok: false, code: "not_configured" }, { status: 404 }))
        : undefined,
    );
    const at = await open("/sign-up");
    await at.asks("Who are you?");
    expect(field("What you do")).toBeNull();
    await says("Riya");
    // The only one that is left.
    await press("button", "Open Oryxa");
    expect(asked.find(({ method }) => method === "PUT")?.body).toEqual({ ...old, name: "Riya" });
    await at.isIn();
  });
});

describe("nobody is kept out", () => {
  const signsIn = async (at: Awaited<ReturnType<typeof open>>) => {
    expect(at.title()).toBe("Step inside");
    await sendsCode("Sign in");
  };

  it("somebody with a name goes straight in", async () => {
    mac();
    hub({ profile: usual.profile });
    const at = await open("/sign-in");
    await signsIn(at);
    await at.isIn();
  });

  it("they come once: whoever left halfway goes straight in the next time", async () => {
    mac();
    hub({});
    const at = await open("/sign-in");
    await signsIn(at);
    await at.asks("Who are you?");
    // The window is closed here, or loaded again.
    const again = await open("/sign-up");
    await again.isIn();
  });

  it("each can be passed over, a name as well", async () => {
    mac();
    const { w } = hub({});
    const at = await open("/sign-in");
    await signsIn(at);
    await at.asks("Who are you?");
    await press("button", "Go on");
    expect(at.page.textContent).toContain("Tell Atlas your name.");
    await press("button", "Later");
    await at.asks("Who answers?");
    await press("button", "Later");
    await at.asks("What may Atlas see?");
    await press("button", "Later");
    await at.isIn();
    expect(w.profile.name).toBe("");
    expect(keptSeat(RIYA)).toBe("cloud");
  });

  it("who was on their way somewhere gets there", async () => {
    mac();
    hub({});
    const at = await open("/sign-in?returnTo=%2Finbox");
    await signsIn(at);
    await at.isIn();
  });

  it("whoever comes after somebody who signed out gets them too, and then the app", async () => {
    mac();
    vi.stubGlobal(
      "EventSource",
      class extends EventTarget {
        close() {}
      },
    );
    hub({ me: usual.me });
    const at = await open("/settings?tab=account");
    await vi.waitFor(() => named("button", "Sign out"));
    await press("button", "Sign out");
    await at.asks("Step inside");
    await signsIn(at);
    await at.asks("Who are you?");
  });

  it.each([
    ["refuses", () => Promise.resolve(Response.json({ code: "x" }, { status: 503 }))],
    ["says nothing", () => new Promise<Response>(() => {})],
  ])("a hub that %s to tell about them lets them in", async (_, refused) => {
    mac();
    hub({}, (path) => (path === "hub/profile" ? refused() : undefined));
    const at = await open("/sign-in");
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    await signsIn(at);
    // As long as anybody waits for it.
    await act(async () => void vi.advanceTimersByTime(5000));
    vi.useRealTimers();
    await at.isIn();
  });

  it("a name that can't be saved is said again, or left", async () => {
    mac();
    let away = true;
    const { w } = hub({ me: usual.me }, () => undefined);
    const at = await open("/sign-up");
    await at.asks("Who are you?");
    const there = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) =>
      away && init.method === "PUT" ? Promise.reject(new TypeError("away")) : there(url, init),
    );
    await says("Riya");
    await press("button", "Go on");
    expect(at.page.textContent).toContain("Cannot reach the hub.");
    expect(field("Your name").value).toBe("Riya");
    expect(named("button", "Later")).toBeDefined();
    away = false;
    await press("button", "Try again");
    expect(w.profile.name).toBe("Riya");
    await at.asks("Who answers?");
  });
});

describe("somebody who can't come in now", () => {
  it("is told that the hub is away, and tries again", async () => {
    let away = true;
    hub({ me: usual.me, profile: usual.profile }, (path) =>
      away && path === "auth/me"
        ? Promise.resolve(Response.json({ code: "auth_unavailable" }, { status: 503 }))
        : undefined,
    );
    const at = await open("/inbox");
    await at.asks("No answer");
    expect(at.page.textContent).toContain("Cannot reach the hub.");
    away = false;
    await press("button", "Try again");
    await at.isIn();
  });

  it("is told that they were removed, and gets to Sign in with another email", async () => {
    const { asked } = hub({}, (path) =>
      path === "auth/me"
        ? Promise.resolve(Response.json({ code: "person_removed" }, { status: 403 }))
        : undefined,
    );
    const at = await open("/");
    await at.asks("Not in this team");
    await press("button", "Use another email");
    expect(asked.at(-1)?.path).toBe("auth/sign-out");
    await at.asks("Step inside");
  });
});

describe("who answers", () => {
  const toIt = async () => {
    const at = await open("/sign-up");
    await at.asks("Who are you?");
    await says("Riya");
    await press("button", "Go on");
    await at.asks("Who answers?");
    return at;
  };

  it("one that they get is looked at as they come back, and picked once it is there", async () => {
    const { stands } = mac("signed_out", "not_installed");
    hub({ me: usual.me });
    await toIt();
    const get = document.querySelector<HTMLAnchorElement>('a[aria-label="Get it: Codex"]');
    expect(get?.getAttribute("href")).toContain("codex");
    get?.addEventListener("click", (event) => event.preventDefault());
    await act(async () => get?.click());
    stands.codex = "ready";
    await act(async () => void dispatchEvent(new Event("focus")));
    expect(named("button", "CodexReady, on your own plan")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    await press("button", "Go on");
    expect(keptSeat(RIYA)).toBe("codex");
  });

  it("one that can't answer is not picked by a press on it", async () => {
    mac("signed_out", "too_old");
    hub({ me: usual.me });
    await toIt();
    await press("button", "CodexToo old. Update it first");
    expect(document.querySelector("[aria-pressed=true]")).toBeNull();
    expect(named("button", "Check again")).toBeDefined();
  });
});

describe("what their agent may see", () => {
  const link = (path: string) =>
    act(async () => {
      dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: path }));
    });
  const toIt = async (refuse?: Parameters<typeof hub>[1]) => {
    const { w, asked } = hub({ me: usual.me }, refuse);
    const at = await open("/sign-up");
    await at.asks("Who are you?");
    await says("Riya");
    await press("button", "Go on");
    await at.asks("What may Atlas see?");
    return { at, w, asked };
  };

  it("the way back from the browser ends on this page, and mail leads on to the calendar", async () => {
    // The app's own listener, which would open /connected in the large window (main.tsx).
    const opens = vi.fn();
    addEventListener("oryxa-hub:navigate", opens);
    onTestFinished(() => removeEventListener("oryxa-hub:navigate", opens));
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    const { at, w, asked } = await toIt();
    expect(at.page.textContent).toContain("Mail and calendarGoogle");
    await press("button", "Connect Google");
    expect(named("button", "Connect Slack")?.getAttribute("aria-disabled")).toBe("true");

    const done = (id: string) => {
      w.apps = w.apps.map((app) => (app.app === id ? { ...app, state: "connected" } : app));
      return link(`/connected?session_uri=${encodeURIComponent(`https://c.example/?a=1&b=${id}`)}`);
    };
    await act(async () => void dispatchEvent(new Event("focus")));
    await done("gmail");
    expect(opens).not.toHaveBeenCalled();
    expect(asked.find(({ path }) => path === "hub/connections/complete")?.body).toEqual({
      sessionUri: "https://c.example/?a=1&b=gmail",
    });
    expect(at.page.textContent).toContain("Google, mail connected, calendar next");
    // Something is there, so there is nothing left to put off.
    expect(named("button", "Later")).toBeUndefined();
    await press("button", "Connect Google");
    expect(assign).toHaveBeenLastCalledWith("https://connect.example/googlecalendar");
    await done("googlecalendar");
    expect(at.page.textContent).toContain("Google, connected");
    expect(named("button", "Connect Google")).toBeUndefined();

    // Any other page of the app's is not this one's to hold back.
    await link("/inbox");
    expect(opens).toHaveBeenCalledOnce();
  });

  it.each([
    ["wrong_person", "Someone else started that link."],
    ["link_expired", "That link has expired."],
    ["apps_unavailable", "That did not work."],
  ])("a link that ends in %s says so, and the button is there again", async (code, words) => {
    const { at } = await toIt((path) =>
      path === "hub/connections/complete"
        ? Promise.resolve(Response.json({ ok: false, code }, { status: 409 }))
        : undefined,
    );
    await link("/connected?session_uri=tok");
    expect(at.page.textContent).toContain(words);
    expect(named("button", "Connect Google")?.getAttribute("aria-disabled")).toBeNull();
    await press("button", "Open Oryxa");
    await at.isIn();
  });

  it("apps that can't be reached are said to be, and the app opens all the same", async () => {
    const { at } = await toIt((path) =>
      path.startsWith("hub/connections")
        ? Promise.resolve(Response.json({ code: "down" }, { status: 503 }))
        : undefined,
    );
    expect(at.page.textContent).toContain("Cannot reach your apps. Try again");
    await press("button", "Open Oryxa");
    await at.isIn();
  });
});
