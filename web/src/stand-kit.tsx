// The whole app against the stand-in hub that the pictures are drawn with (visual/world.ts), for the tests of
// what a person does on a page: the same people, chats and questions, and a write changes them.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, onTestFinished, vi } from "vitest";
import { at } from "../visual/events.ts";
import { answer, JUNO, mainChat, type World, withMain, world } from "../visual/world.ts";
import { type Session, SessionProvider } from "./auth.tsx";
import { forgetChats } from "./data/chats.ts";
import { forgetLast } from "./last.ts";
import { router } from "./router.tsx";
import { asMacApp } from "./test-kit.tsx";
import { forgetUnsent } from "./unsent.ts";

/** Juno on October, as Home has it. */
export const PACKS = {
  ...{ agent: JUNO, conversationId: "receipts", title: "October for the accountant" },
  progress: { done: 31, of: 37 },
};
/** The sample morning, with nothing said in the main chat, so that no stream has to be answered. */
export const morning = (over: Partial<World> = {}): World =>
  world({ chats: withMain(mainChat([])), working: [PACKS], ...over });

export type Stand = {
  hub: World;
  /** Every write, with what it brought, and with the headers that are ours. */
  sent: [route: string, body: unknown][];
  headers: Record<string, string>[];
  /** Routes that cannot be reached now, by how they begin: "GET hub/today". */
  down: string[];
  /** Answers of a test's own, before those of the hub. */
  says?: (route: string, body: unknown) => Response | undefined;
};
const now: Stand = { hub: morning(), sent: [], headers: [], down: [] };

/** For a whole file: a hub of its own for each test. */
export function forStand(): Stand {
  beforeEach(() => {
    Object.assign(now, { hub: morning(), sent: [], headers: [], down: [], says: undefined });
    vi.useFakeTimers({ now: Date.parse(at("10:50")), toFake: ["Date"] });
    vi.stubGlobal(
      "EventSource",
      class {
        close() {}
      },
    );
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const path = url.replace("/eve/v1/", "");
      const route = `${init.method ?? "GET"} ${path}`;
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      const { "content-type": _, ...headers } = (init.headers ?? {}) as Record<string, string>;
      if (init.method && init.method !== "GET") {
        now.sent.push([route, body]);
        now.headers.push(headers);
      }
      if (now.down.some((one) => route.startsWith(one))) throw new TypeError("Failed to fetch");
      const own = now.says?.(route, body);
      if (own) return own;
      const { status, body: said } = answer(now.hub, init.method ?? "GET", `/${path}`, body);
      return Response.json(said, { status });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    forgetChats();
    forgetLast();
    forgetUnsent();
    localStorage.clear();
  });
  return now;
}

/** What was asked for has come, and is drawn. */
export const settled = () => act(async () => new Promise((done) => setTimeout(done, 5)));
/** A question that has just come can be pressed only once it can have been seen. */
export const seen = () => act(async () => new Promise((done) => setTimeout(done, 750)));

/** The app at this address, in the Mac app, for Riya or whom it is said. */
export async function open(path: string, as: Partial<NonNullable<Session["person"]>> = {}) {
  asMacApp();
  document.body.replaceChildren();
  const app = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  }) as unknown as typeof router;
  const person = {
    ...{ id: "p1", email: "riya@example.com", organizationName: "Sample Studio", role: "owner" },
    ...as,
  };
  const page = document.body.appendChild(document.createElement("div"));
  const root = createRoot(page);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    page.remove();
  });
  const session = { status: "signed-in", person } as unknown as Session;
  await act(async () =>
    root.render(
      <SessionProvider value={session}>
        <RouterProvider router={app} />
      </SessionProvider>,
    ),
  );
  await settled();
  return { ...app, where: () => app.history.location.href };
}

/** What the page says of itself, without what only keeps a stamp with its name. */
export const sentence = () =>
  document.querySelector("h1.sentence")?.textContent?.replaceAll("\u2060", "");
