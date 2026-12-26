// @vitest-environment happy-dom
// The app's own routes, one after another, against a fake hub: what stays on the page between them.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import { router } from "./router.tsx";
import { asMacApp, named, press, type } from "./test-kit.tsx";

const agent = { id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" };
const profile = {
  name: "",
  timeZone: "",
  workStart: "",
  workEnd: "",
  quietStart: "",
  quietEnd: "",
};
const list = [{ id: "c1", title: "Acme renewal", lastActive: "2026-12-22T10:00:00Z" }];
const hub: Record<string, object> = {
  health: { ok: true },
  "hub/frame": { displayName: "Ada", inboxCount: 0 },
  "hub/agents": { agents: [agent] },
  "hub/profile": { profile },
  "hub/conversations": { conversations: list },
  "hub/inbox": { open: [], decided: [] },
  "hub/today": { waiting: [], brief: null, schedule: null, finished: [] },
};
beforeEach(() =>
  vi.stubGlobal("fetch", async (url: string) => {
    const answer = hub[url.replace("/eve/v1/", "")];
    // A conversation nobody has written in yet.
    return answer
      ? Response.json(answer)
      : Response.json({ ok: false, code: "conversation_not_found" }, { status: 404 });
  }),
);
afterEach(() => vi.unstubAllGlobals());

/** The app at `path`, for someone who is signed in inside the Mac app. */
async function open(path: string) {
  asMacApp();
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  }) as unknown as typeof router;
  const session = {
    status: "signed-in",
    person: { id: "u1", email: "ada@example.com", organizationName: "Acme", role: "member" },
  } as unknown as Session;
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
  return app;
}
const box = () => document.querySelector<HTMLTextAreaElement>(".composer textarea");
const settings = () => document.querySelector(".settings");
const title = () => document.querySelector(".app-title")?.textContent;

it("Settings opens over the conversation, which goes on behind it as it was", async () => {
  const app = await open("/chat/c1");
  const before = box();
  if (!before) throw new Error("no message box");
  await type(before, "half a thought");
  await act(async () => app.navigate({ to: "/settings" }));
  expect(settings()).not.toBeNull();
  // The same box, not another like it.
  expect(box()).toBe(before);
  expect(title()).toBe("Acme renewal");
  await act(async () => app.history.back());
  expect(settings()).toBeNull();
  expect(box()).toBe(before);
  expect(before.value).toBe("half a thought");
});

it("another conversation starts with an empty box", async () => {
  const app = await open("/chat/c1");
  await type(box() as HTMLTextAreaElement, "half a thought");
  await act(async () => app.navigate({ to: "/chat/$id", params: { id: "c2" } }));
  expect(box()?.value).toBe("");
  expect(title()).toBe("New chat");
});

it("Inbox and Today open from the account menu, and under no conversation's name", async () => {
  await open("/chat/c1");
  expect(title()).toBe("Acme renewal");
  for (const [row, words] of [
    ["Inbox", "Nothing is waiting."],
    ["Today", "Nothing needs you."],
  ] as const) {
    await press("button", "AAda, account");
    await press("menuitem", row);
    expect(document.querySelector("h1")?.textContent).toBe(row);
    expect(document.querySelector("main")?.textContent).toContain(words);
    expect(title()).toBe("");
  }
});

it("Settings at its own address opens over a new conversation", async () => {
  await open("/settings");
  expect(settings()).not.toBeNull();
  expect(box()).not.toBeNull();
  expect(title()).toBe("New chat");
});

it("says so when what was set in Settings did not save after it closed, and sends it again", async () => {
  const sent: string[] = [];
  let up = false;
  const usual = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return usual(url);
    sent.push(JSON.parse(String(init.body)).name);
    return up
      ? Response.json({ ok: true })
      : Response.json({ ok: false, code: "unexpected" }, { status: 503 });
  });
  const lost = () => document.body.textContent?.includes("Your settings did not save.");
  const app = await open("/settings");
  await type(document.querySelector(".day-name") as HTMLInputElement, "Ada L");
  expect(lost()).toBe(false);
  await act(async () => app.navigate({ to: "/" }));
  expect(settings()).toBeNull();
  expect(lost()).toBe(true);
  up = true;
  await press("button", "Try again");
  expect(sent).toEqual(["Ada L", "Ada L"]);
  expect(lost()).toBe(false);
  expect(named("button", "Try again")).toBeUndefined();
});
