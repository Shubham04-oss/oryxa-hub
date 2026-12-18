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
import { authMode, NotConfigured, safeReturnTo } from "./auth.tsx";
import type { Agent } from "./data/agents.ts";
import { forgetChats, listChats, loadChat, saveChat, touchChat } from "./data/chats.ts";
import type { OpenItem } from "./data/inbox.ts";
import type { Settings } from "./data/settings.ts";
import { FrameView } from "./frame.tsx";
import { AgentText } from "./markdown.tsx";
import { AgentView } from "./pages/agent.tsx";
import { AgentsView } from "./pages/agents.tsx";
import { ChatView, classify, retryOnExpired } from "./pages/chat.tsx";
import { InboxView } from "./pages/inbox.tsx";
import { SettingsView } from "./pages/settings.tsx";
import { SignInView } from "./pages/sign-in.tsx";
import { TodayView } from "./pages/today.tsx";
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

describe("sign in", () => {
  const view = (state: Parameters<typeof SignInView>[0]["state"]) =>
    render(<SignInView state={state} onSignIn={noop} onRetry={noop} />);

  it("renders each state", async () => {
    expect(await view("default")).toContain("Use your work account.");
    expect(await view("returning")).toContain("Signing you in");
    expect(await view("failed")).toContain("Sign-in did not finish.");
    expect(await view("failed")).toContain("Sign in");
    expect(await view("no-organization")).toContain("not part of an organization yet");
    expect(await view("unreachable")).toContain("Try again");
  });

  it("has no password or code field of its own", async () => {
    expect(await view("default")).not.toContain("<input");
  });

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

describe("sign-in configuration", () => {
  it("uses WorkOS when configured, the stand-in only in development, otherwise nothing", () => {
    expect(authMode("client_1", false)).toBe("workos");
    expect(authMode("client_1", true)).toBe("workos");
    expect(authMode(undefined, true)).toBe("stand-in");
    expect(authMode(undefined, false)).toBe("not-configured");
    expect(authMode("", false)).toBe("not-configured");
  });

  it("renders only the not-configured line", () => {
    expect(renderToStaticMarkup(<NotConfigured />)).toBe("<p>Sign-in is not configured.</p>");
  });
});

describe("conversations kept in this browser", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps one person's conversations from another", () => {
    touchChat("alice", "c1", "Alice's secret plan");
    saveChat("alice", "c1", { events: [] });
    expect(listChats("alice").map((c) => c.title)).toEqual(["Alice's secret plan"]);
    expect(listChats("bob")).toEqual([]);
    expect(loadChat("bob", "c1")).toEqual({});
    expect(loadChat("alice", "c1")).toEqual({ events: [] });
    // One id can never be the start of another's.
    touchChat("alice:x", "c2", "Other");
    expect(listChats("alice").map((c) => c.id)).toEqual(["c1"]);
  });

  it("forgets a person's conversations on sign-out, and only theirs", () => {
    touchChat("alice", "c1", "Alice");
    saveChat("alice", "c1", { events: [] });
    touchChat("alice:x", "c2", "Someone else");
    forgetChats("alice");
    expect(listChats("alice")).toEqual([]);
    expect(loadChat("alice", "c1")).toEqual({});
    expect(localStorage.length).toBe(1);
    expect(listChats("alice:x").map((c) => c.id)).toEqual(["c2"]);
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

describe("app frame", () => {
  const person = { id: "u1", email: "a@example.com", organizationId: "org", standIn: false };
  const frame = (load: Parameters<typeof FrameView>[0]["frame"], reachable = true) =>
    render(
      <FrameView person={person} frame={load} reachable={reachable} onRetry={noop} onSignOut={noop}>
        <p>page</p>
      </FrameView>,
    );
  const data = {
    displayName: null,
    organizationName: "Acme",
    inboxCount: 0,
    agentState: "idle",
  } as const;

  it("shows navigation, who is signed in and sign out", async () => {
    const html = await frame(ready(data));
    for (const label of ["Chat", "Today", "Inbox", "Agents", "Settings", "Sign out", "Acme"])
      expect(html).toContain(label);
    expect(html).toContain("a@example.com");
  });

  it("hides the inbox count at zero and shows it otherwise", async () => {
    expect(await frame(ready(data))).not.toContain("open)");
    expect(await frame(ready({ ...data, inboxCount: 3 }))).toContain("(3 open)");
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

  it("streams with steps showing and Stop available while working", async () => {
    const html = await chat({ messages: [sent, reply], working: true, canStop: true });
    expect(html).toContain("Hello");
    expect(html).toContain("Here it is.");
    expect(html).toContain("<li>Reading a page</li>");
    expect(html).not.toContain("<details>");
    expect(html).toContain("Stop");
  });

  it("collapses the steps once the reply is done", async () => {
    const html = await chat({ messages: [sent, reply] });
    expect(html).toContain("<details><summary>1 step</summary>");
    expect(html).not.toContain("Stop");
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
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(await chat({ prompts: [prompt], answers: { q1: "sending" } })).toContain(
      "Sending your answer",
    );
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
      },
      () => calls.push("sign-in"),
    );
    expect(result).toBe("ok");
    expect(calls).toEqual(["run", "refresh", "run"]);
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
  const person = { id: "u1", email: "a@example.com", organizationId: "org", standIn: false };
  const settings: Settings = {
    profile: { name: "", timeZone: "Asia/Kolkata", workStart: "09:00", workEnd: "18:00" },
    quietHours: { start: "21:00", end: "08:00" },
    organizationName: "Acme",
  };
  const view = (
    load: Parameters<typeof SettingsView>[0]["load"],
    deleting: Parameters<typeof SettingsView>[0]["deleting"] = "idle",
  ) =>
    render(
      <SettingsView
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

  it("renders profile, reach, data and account in order", async () => {
    const html = await view(ready(settings));
    const order = ["Profile", "Where the agent may reach you", "Your data", "Account"].map((t) =>
      html.indexOf(t),
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Slack: later");
    expect(html).toContain("Acme");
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
