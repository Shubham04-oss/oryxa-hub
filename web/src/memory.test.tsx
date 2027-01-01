// @vitest-environment happy-dom
// Settings → Memory (ORY-399): nothing yet, the cards, finding one, changing one where it stands, forgetting
// one with Undo and all of them with a question, where the keyboard goes then, and a hub without memory.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import type { MemoryItem } from "./data/memory.ts";
import { MemoryTab, useMemories } from "./pages/memory.tsx";
import { SettingsView } from "./pages/settings.tsx";
import { Toasts } from "./parts/toast.tsx";
import { router } from "./router.tsx";
import {
  asMacApp,
  draw,
  key,
  loading,
  named,
  noop,
  notAvailable,
  press,
  ready,
  render,
  type,
  unreachable,
} from "./test-kit.tsx";

const person = {
  id: "u1",
  email: "a@example.com",
  organizationName: "Acme",
  role: "member",
  standIn: false,
};

const settings = {
  profile: {
    name: "Asha",
    timeZone: "Asia/Kolkata",
    workStart: "09:00",
    workEnd: "18:00",
    quietStart: "22:00",
    quietEnd: "08:00",
  },
};

const sampleMemories: readonly [MemoryItem, MemoryItem] = [
  {
    id: "mem-1",
    content: "Prefers concise morning briefs at 08:30 IST.",
    createdAt: "2026-12-24T09:15:00.000Z",
  },
  {
    id: "mem-2",
    content: "Uses pnpm and TypeScript across all repositories.",
    createdAt: "2026-12-23T14:30:00.000Z",
  },
];

function StatefulMemoryTab({ initial = sampleMemories }: { initial?: readonly MemoryItem[] }) {
  const [items, setItems] = useState<readonly MemoryItem[]>(initial);
  return (
    <>
      <MemoryTab
        load={ready({ memories: items })}
        retry={noop}
        onUpdate={(change) => setItems((prev) => change(prev))}
        timeZone="Asia/Kolkata"
      />
      <Toasts />
    </>
  );
}
/** The page with the list that the hub gives. */
function MemoryPage() {
  const [load, retry, update] = useMemories();
  return <MemoryTab load={load} retry={retry} onUpdate={update} />;
}

/** Those that are shown. */
const cards = (at: ParentNode) => [
  ...at.querySelectorAll<HTMLElement>("[aria-label='Saved memories'] li:not([hidden])"),
];
/** "Edit" or "Forget" of one, whose name says which it is of. */
const buttonOf = (card: Element | undefined, does: "Edit" | "Forget") =>
  [...(card?.querySelectorAll("button") ?? [])].find((one) =>
    one.getAttribute("aria-label")?.startsWith(`${does}: `),
  );
const click = (el: HTMLElement | undefined) => act(async () => el?.click());
const says = () =>
  [...document.querySelectorAll("[data-sonner-toast]")].map((el) => el.textContent);
const undo = (n = 0) =>
  act(async () => document.querySelectorAll<HTMLElement>(".toast-undo")[n]?.click());

beforeEach(() => {
  asMacApp();
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  toast.dismiss();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

describe("MemoryTab states and rendering", () => {
  it("renders loading, error with Try again, not available, and exact empty state copy", async () => {
    expect(await render(<MemoryTab load={loading} retry={noop} onUpdate={noop} />)).toContain(
      "Loading",
    );

    const retry = vi.fn();
    const down = await draw(<MemoryTab load={unreachable} retry={retry} onUpdate={noop} />);
    expect(down.textContent).toContain("Cannot reach your memory.");
    await press("button", "Try again", down);
    expect(retry).toHaveBeenCalledOnce();

    expect(await render(<MemoryTab load={notAvailable} retry={noop} onUpdate={noop} />)).toContain(
      "Not available.",
    );

    const empty = await draw(
      <MemoryTab load={ready({ memories: [] })} retry={noop} onUpdate={noop} />,
    );
    expect(empty.textContent).toContain("Nothing yet. It saves what matters as you talk.");
    expect(named("button", "Forget everything", empty)).toBeUndefined();
  });

  it("has a card for each: its words, its day, and buttons that say what they are of", async () => {
    const at = await draw(<StatefulMemoryTab />);
    const [first, ...rest] = cards(at);
    expect(rest).toHaveLength(1);
    expect(first?.textContent).toContain("Prefers concise morning briefs at 08:30 IST.");
    expect(first?.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-24T09:15:00.000Z");
    expect(first?.querySelector("time")?.textContent).toMatch(/^24 December/);
    for (const does of ["Edit", "Forget"] as const)
      expect(buttonOf(first, does)?.getAttribute("aria-label")).toBe(
        `${does}: Prefers concise morning briefs at 08:30 IST.`,
      );
    expect(named("button", "Forget everything…", at)).toBeDefined();
    expect(at.textContent).toContain("2 things your agents remember about you");
  });

  it.each([
    [1, false, "1 thing your agents remember about you"],
    [2, true, "More than 2 things your agents remember about you"],
  ])("counts %i, with more behind it: %s", async (n, more, line) => {
    const load = ready({ memories: sampleMemories.slice(0, n), more });
    expect(await render(<MemoryTab load={load} retry={noop} onUpdate={noop} />)).toContain(line);
  });
});

describe("finding one", () => {
  const find = (at: ParentNode) =>
    at.querySelector("[aria-label='Find in memory']") as HTMLInputElement;

  it("shows those with the word, says so where there are none, and Escape shows all again", async () => {
    const at = await draw(<StatefulMemoryTab />);
    await type(find(at), " PNPM ");
    expect(cards(at).map((card) => card.querySelector("p")?.textContent)).toEqual([
      "Uses pnpm and TypeScript across all repositories.",
    ]);
    await type(find(at), "yarn");
    expect(cards(at)).toHaveLength(0);
    expect(at.textContent).toContain("Nothing with that word.");
    await key(find(at), "Escape");
    expect(find(at).value).toBe("");
    expect(cards(at)).toHaveLength(2);
  });

  it("loses nothing that is typed in one it hides", async () => {
    const at = await draw(<StatefulMemoryTab />);
    await click(buttonOf(cards(at)[0], "Edit"));
    await type(at.querySelector("textarea") as HTMLTextAreaElement, "Half a sen");
    await type(find(at), "pnpm");
    await type(find(at), "");
    expect(at.querySelector("textarea")?.value).toBe("Half a sen");
  });
});

/** The hub, which answers each request only when it is told to. */
function slowHub() {
  const asked = new Map<string, (response: Response) => void>();
  vi.stubGlobal(
    "fetch",
    (url: string, init?: RequestInit) =>
      new Promise<Response>((answer) =>
        asked.set(`${init?.method ?? "GET"} ${url.replace("/eve/v1/hub/", "")}`, answer),
      ),
  );
  const answer = (request: string, body: unknown, status = 200) =>
    act(async () => asked.get(request)?.(Response.json(body, { status })));
  return { asked, answer };
}
const memory = (id: string, content: string) => ({
  ok: true,
  memory: { id, content, createdAt: "2026-12-24T09:15:00.000Z" },
});

describe("changing one where it stands", () => {
  const open = async (at: ParentNode, n = 0) => {
    await click(buttonOf(cards(at)[n], "Edit"));
    return cards(at)[n]?.querySelector("textarea") as HTMLTextAreaElement;
  };

  it("saves its words, and the keyboard is back on its Edit", async () => {
    const hub = slowHub();
    const at = await draw(<StatefulMemoryTab />);
    const field = await open(at);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Prefers concise morning briefs at 08:30 IST.");
    const fetched = vi.spyOn(globalThis, "fetch");
    await type(field, "  Prefers morning briefs at 08:00 IST. ");
    await press("button", "Save", cards(at)[0]);
    expect(named("button", "Saving…", cards(at)[0])?.getAttribute("aria-disabled")).toBe("true");
    const body = JSON.parse(String(fetched.mock.calls[0]?.[1]?.body));
    expect(body).toEqual({ content: "Prefers morning briefs at 08:00 IST." });
    await hub.answer("PATCH memories/mem-1", memory("mem-1", body.content));
    expect(cards(at)[0]?.querySelector("p")?.textContent).toBe(body.content);
    expect(document.activeElement).toBe(buttonOf(cards(at)[0], "Edit"));
  });

  it("keeps lines, and saves with ⌘Enter", async () => {
    const hub = slowHub();
    const at = await draw(<StatefulMemoryTab />);
    const field = await open(at);
    const words = "Line 1: Morning brief at 08:00 IST\nLine 2: Bullet points only";
    await type(field, words);
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          ...{ key: "Enter", metaKey: true, bubbles: true, cancelable: true },
        }),
      );
    });
    await hub.answer("PATCH memories/mem-1", memory("mem-1", words));
    expect(cards(at)[0]?.querySelector("p")?.textContent).toBe(words);
  });

  it("leaves another that is being changed alone", async () => {
    const hub = slowHub();
    const at = await draw(<StatefulMemoryTab />);
    await type(await open(at), "A updated");
    await press("button", "Save", cards(at)[0]);
    const second = await open(at, 1);
    await type(second, "B draft in progress");
    await hub.answer("PATCH memories/mem-1", memory("mem-1", "A updated"));
    expect(cards(at)[0]?.textContent).toContain("A updated");
    expect(cards(at)[1]?.querySelector("textarea")?.value).toBe("B draft in progress");
    expect(document.activeElement).toBe(second);
  });

  it("keeps what they wrote when it does not save, and says so there", async () => {
    const hub = slowHub();
    const at = await draw(<StatefulMemoryTab />);
    await type(await open(at), "Other words");
    await press("button", "Save", cards(at)[0]);
    await hub.answer("PATCH memories/mem-1", { ok: false, code: "memory_unavailable" }, 502);
    expect(cards(at)[0]?.querySelector("[role=alert]")?.textContent).toBe(
      "Could not save that change. Try again.",
    );
    expect(cards(at)[0]?.querySelector("textarea")?.value).toBe("Other words");
    expect(named("button", "Save", cards(at)[0])?.getAttribute("aria-disabled")).toBeNull();
  });

  it("saves nothing on Escape, on Cancel, or with the same words", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const at = await draw(<StatefulMemoryTab />);
    const isBack = () => {
      expect(at.querySelector("textarea")).toBeNull();
      expect(cards(at)[0]?.textContent).toContain("Prefers concise morning briefs at 08:30 IST.");
      expect(document.activeElement).toBe(buttonOf(cards(at)[0], "Edit"));
    };
    const field = await open(at);
    await type(field, "Unsaved change");
    await key(field, "Escape");
    isBack();
    // The words of last time are gone.
    expect((await open(at)).value).toBe("Prefers concise morning briefs at 08:30 IST.");
    await press("button", "Cancel", cards(at)[0]);
    isBack();
    await open(at);
    await press("button", "Save", cards(at)[0]);
    isBack();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("forgetting one", () => {
  it("offers Undo, which brings it back, and the keyboard goes on at the next", async () => {
    const hub = slowHub();
    const at = await draw(<StatefulMemoryTab />);
    const forget = buttonOf(cards(at)[0], "Forget");
    act(() => forget?.focus());
    await click(forget);
    // Not before the hub has it.
    expect(cards(at)).toHaveLength(2);
    await hub.answer("DELETE memories/mem-1", { ok: true });
    expect(cards(at)).toHaveLength(1);
    expect(says()).toEqual(["Forgotten.Undo"]);
    expect(document.activeElement).toBe(buttonOf(cards(at)[0], "Edit"));

    await undo();
    const back = memory("mem-restored", sampleMemories[0].content);
    await hub.answer("POST memories", back);
    expect(cards(at).map((card) => card.querySelector("p")?.textContent)).toEqual(
      sampleMemories.map(({ content }) => content),
    );
  });

  it("the last one leaves the keyboard on the page's name", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
    const at = await draw(<StatefulMemoryTab initial={[sampleMemories[0]]} />);
    const forget = buttonOf(cards(at)[0], "Forget");
    act(() => forget?.focus());
    await click(forget);
    expect(at.textContent).toContain("Nothing yet. It saves what matters as you talk.");
    expect(document.activeElement).toBe(at.querySelector("h2"));
  });

  it("two at once each have an Undo of their own", async () => {
    const hub = slowHub();
    const at = await draw(<StatefulMemoryTab />);
    await click(buttonOf(cards(at)[0], "Forget"));
    await click(buttonOf(cards(at)[1], "Forget"));
    await hub.answer("DELETE memories/mem-1", { ok: true });
    await hub.answer("DELETE memories/mem-2", { ok: true });
    expect(cards(at)).toHaveLength(0);
    await vi.waitFor(() => expect(says()).toHaveLength(2));
    const posted = vi.spyOn(globalThis, "fetch");
    await undo(0);
    await undo(1);
    const words = posted.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).content);
    expect(words.toSorted()).toEqual(sampleMemories.map(({ content }) => content));
  });

  it("says when it did not work, and when Undo did not, which can be tried again", async () => {
    let isAway = true;
    vi.stubGlobal("fetch", async () =>
      isAway
        ? Response.json({ ok: false, code: "memory_unavailable" }, { status: 502 })
        : Response.json(memory("mem-1", sampleMemories[0].content)),
    );
    const at = await draw(<StatefulMemoryTab />);
    await click(buttonOf(cards(at)[0], "Forget"));
    expect(cards(at)[0]?.querySelector("[role=alert]")?.textContent).toBe(
      "Could not forget that. Try again.",
    );
    isAway = false;
    await click(buttonOf(cards(at)[0], "Forget"));
    expect(cards(at)).toHaveLength(1);
    isAway = true;
    await undo();
    await vi.waitFor(() => expect(says().join()).toContain("Could not bring it back."));
    isAway = false;
    const all = [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")];
    const again = all.find((el) => el.textContent?.startsWith("Could not"));
    await click(again?.querySelector<HTMLElement>(".toast-undo") ?? undefined);
    expect(cards(at)).toHaveLength(2);
  });

  it("all of them only after the question", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      methods.push(`${init?.method ?? "GET"} ${url}`);
      return Response.json({ ok: true, deleted: 2 });
    });
    const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
    const dialog = () => document.querySelector("[role=alertdialog]") as HTMLElement;

    const at = await draw(<StatefulMemoryTab />);
    await press("button", "Forget everything…", at);
    await settle();
    expect(dialog().textContent).toContain("Forget everything?");
    expect(dialog().textContent).toContain("This can’t be undone.");
    expect(named("button", "Forget everything", dialog())?.className).toContain("danger");
    await press("button", "Keep memories", dialog());
    await settle();
    expect(methods).toEqual([]);
    expect(cards(at)).toHaveLength(2);

    await press("button", "Forget everything…", at);
    await settle();
    await press("button", "Forget everything", dialog());
    await settle();
    expect(at.textContent).toContain("Nothing yet. It saves what matters as you talk.");
    expect(methods).toEqual(["DELETE /eve/v1/hub/memories"]);
    expect(document.activeElement).toBe(at.querySelector("h2"));
  });
});

describe("the list, as the hub has it", () => {
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

  it("says when there are more than it shows, and not otherwise", async () => {
    let more = true;
    vi.stubGlobal("fetch", async () => Response.json({ memories: sampleMemories, more }));
    const at = await draw(<MemoryPage />);
    await settle();
    expect(at.textContent).toContain("There are more than these.");
    more = false;
    await act(async () => void dispatchEvent(new Event("focus")));
    await settle();
    expect(at.textContent).not.toContain("There are more than these.");
  });

  it("does not bring back a deleted memory from a list asked for before", async () => {
    const lists: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) =>
      init?.method === "DELETE"
        ? Promise.resolve(Response.json({ ok: true }))
        : new Promise<Response>((done) => lists.push(done)),
    );
    const answer = (n: number) =>
      act(async () => lists[n]?.(Response.json({ memories: sampleMemories })));
    const at = await draw(<MemoryPage />);
    await answer(0);
    await act(async () => void dispatchEvent(new Event("focus")));
    await click(buttonOf(cards(at)[0], "Forget"));
    await settle();
    expect(cards(at)).toHaveLength(1);
    await answer(1);
    expect(cards(at)).toHaveLength(1);
  });

  it("is asked for again when they come back after the hub was away", async () => {
    let isAway = true;
    vi.stubGlobal("fetch", async () =>
      isAway
        ? Response.json({ ok: false }, { status: 502 })
        : Response.json({ memories: sampleMemories }),
    );
    const at = await draw(<MemoryPage />);
    await settle();
    expect(at.textContent).toContain("Cannot reach your memory.");
    isAway = false;
    await act(async () => void dispatchEvent(new Event("focus")));
    await settle();
    expect(cards(at)).toHaveLength(2);
  });

  it("shows what is left when Forget everything fails half way", async () => {
    let left: readonly MemoryItem[] = sampleMemories;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.method !== "DELETE") return Response.json({ memories: left });
      left = [sampleMemories[1]];
      return Response.json({ ok: false, code: "memory_unavailable" }, { status: 502 });
    });
    const at = await draw(<MemoryPage />);
    await settle();
    await press("button", "Forget everything…", at);
    await settle();
    await press(
      "button",
      "Forget everything",
      document.querySelector("[role=alertdialog]") as Element,
    );
    await settle();
    expect(at.textContent).toContain("Could not forget everything. Try again.");
    expect(cards(at)).toHaveLength(1);
  });
});

describe("Settings → Memory tab integration", () => {
  it("hides the Memory tab cleanly when memory is not configured (NotAvailable)", async () => {
    const at = await draw(
      <SettingsView
        load={ready(settings)}
        retry={noop}
        memories={notAvailable}
        person={person}
        tab="memory"
        onSignOut={noop}
        onExport={noop}
      />,
    );
    expect(named("tab", "Memory", at)).toBeUndefined();
    expect(named("tab", "You", at)?.getAttribute("aria-selected")).toBe("true");
  });

  const mountSettings = async (memoriesHandler: () => Promise<Response>, initialPath: string) => {
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "health") return Response.json({ ok: true });
      if (path === "hub/frame") return Response.json({ displayName: "Asha", inboxCount: 0 });
      if (path === "hub/agents")
        return Response.json({
          agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
        });
      if (path === "hub/profile") return Response.json(settings);
      if (path === "hub/conversations") return Response.json({ conversations: [] });
      if (path === "hub/connections") {
        return Response.json({ ok: false, code: "not_configured", error: "No." }, { status: 404 });
      }
      if (path === "hub/memories") return memoriesHandler();
      return Response.json({ ok: false, code: "not_found" }, { status: 404 });
    });

    const app = createRouter({
      routeTree: router.routeTree,
      history: createMemoryHistory({ initialEntries: [initialPath] }),
    }) as unknown as typeof router;
    const session = { status: "signed-in", person } as unknown as Session;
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
    return page;
  };

  it("opens /settings?tab=memory directly when configured", async () => {
    await mountSettings(
      async () => Response.json({ memories: sampleMemories }),
      "/settings?tab=memory",
    );
    await vi.waitFor(() => expect(named("tab", "Memory")).toBeDefined());
    expect(named("tab", "Memory")?.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector(".settings")?.textContent).toContain(
      "Prefers concise morning briefs at 08:30 IST.",
    );
  });

  it("hides the Memory tab in SettingsPage when the hub answers 404 not_configured", async () => {
    await mountSettings(
      async () =>
        Response.json(
          { ok: false, code: "not_configured", error: "Memory is not configured." },
          { status: 404 },
        ),
      "/settings",
    );
    await vi.waitFor(() => expect(named("tab", "Account")).toBeDefined());
    expect(named("tab", "Memory")).toBeUndefined();
  });

  it("keeps the Memory tab mounted and selected during a Try again reload", async () => {
    let calls = 0;
    let finishRetry = (_response: Response) => {};
    vi.stubGlobal("fetch", async (url: string) => {
      const path = url.replace("/eve/v1/", "");
      if (path === "health") return Response.json({ ok: true });
      if (path === "hub/frame") return Response.json({ displayName: "Asha", inboxCount: 0 });
      if (path === "hub/agents")
        return Response.json({
          agents: [{ id: "a1", kind: "main", name: "Main", permission: "ask", state: "idle" }],
        });
      if (path === "hub/profile") return Response.json(settings);
      if (path === "hub/conversations") return Response.json({ conversations: [] });
      if (path === "hub/connections") {
        return Response.json({ ok: false, code: "not_configured" }, { status: 404 });
      }
      if (path === "hub/memories") {
        calls += 1;
        if (calls === 1) {
          return Response.json({ ok: false, code: "memory_unavailable" }, { status: 502 });
        }
        return new Promise<Response>((resolve) => {
          finishRetry = resolve;
        });
      }
      return Response.json({ ok: false, code: "not_found" }, { status: 404 });
    });

    const app = createRouter({
      routeTree: router.routeTree,
      history: createMemoryHistory({ initialEntries: ["/settings"] }),
    }) as unknown as typeof router;
    const session = { status: "signed-in", person } as unknown as Session;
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

    const dialog = () => document.querySelector(".settings") as HTMLElement;
    await vi.waitFor(() => expect(named("tab", "Memory")).toBeDefined());
    await press("tab", "Memory");
    expect(named("tab", "Memory")?.getAttribute("aria-selected")).toBe("true");
    expect(dialog().textContent).toContain("Cannot reach your memory.");

    await press("button", "Try again", dialog());
    expect(named("tab", "Memory")).toBeDefined();
    expect(named("tab", "Memory")?.getAttribute("aria-selected")).toBe("true");
    expect(dialog().textContent).toContain("Loading");

    await act(async () => finishRetry(Response.json({ memories: sampleMemories })));
    await vi.waitFor(() =>
      expect(dialog().textContent).toContain("Prefers concise morning briefs at 08:30 IST."),
    );
    expect(named("tab", "Memory")?.getAttribute("aria-selected")).toBe("true");
  });
});
