// @vitest-environment happy-dom
// Settings → Memory (ORY-399): empty state, list render, inline edit, delete + Undo, Forget
// everything confirmation, keyboard focus retention, and NotAvailable tab hiding.
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Session, SessionProvider } from "./auth.tsx";
import type { MemoryItem } from "./data/memory.ts";
import { MemoryPage, MemoryTab } from "./pages/memory.tsx";
import { SettingsView } from "./pages/settings.tsx";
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
    <MemoryTab
      load={ready({ memories: items })}
      retry={noop}
      onUpdate={(change) => setItems((prev) => change(prev))}
      timeZone="Asia/Kolkata"
    />
  );
}

beforeEach(() => {
  asMacApp();
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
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
    expect(down.textContent).toContain("Can’t reach your memory right now.");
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

  it("renders memory rows with text, formatted timestamp, pencil edit, and cross delete buttons", async () => {
    const at = await draw(<StatefulMemoryTab />);
    const rows = [...at.querySelectorAll("li.memory-row")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Prefers concise morning briefs at 08:30 IST.");
    expect(rows[0]?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-12-24T09:15:00.000Z",
    );
    expect(rows[0]?.querySelector("time")?.textContent?.trim()).not.toBe("");
    expect(named("button", "Edit memory", rows[0])).toBeDefined();
    expect(named("button", "Delete memory", rows[0])).toBeDefined();
    expect(named("button", "Forget everything", at)).toBeDefined();
  });
});

describe("MemoryTab interactions and focus retention", () => {
  it("edits a memory inline, saves via PATCH, and returns keyboard focus to its Edit button", async () => {
    const requests: { method: string; url: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method: init?.method ?? "GET", url, body: parsed });
      return Response.json({
        ok: true,
        memory: {
          id: "mem-1",
          content: parsed.content,
          createdAt: "2026-12-24T09:15:00.000Z",
        },
      });
    });

    const at = await draw(<StatefulMemoryTab />);
    const firstRow = () => at.querySelectorAll("li.memory-row")[0] as HTMLElement;
    await press("button", "Edit memory", firstRow());

    const input = firstRow().querySelector("textarea") as HTMLTextAreaElement;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Prefers concise morning briefs at 08:30 IST.");

    await type(input, "Prefers morning briefs at 08:00 IST.");
    await press("button", "Save", firstRow());

    await vi.waitFor(() =>
      expect(firstRow().textContent).toContain("Prefers morning briefs at 08:00 IST."),
    );
    expect(requests).toEqual([
      {
        method: "PATCH",
        url: "/eve/v1/hub/memories/mem-1",
        body: { content: "Prefers morning briefs at 08:00 IST." },
      },
    ]);
    // Focus stays on the row's Edit button rather than dropping to document.body.
    expect(document.activeElement).toBe(named("button", "Edit memory", firstRow()));
  });

  it("preserves line breaks in multi-line textarea edits and saves on Cmd/Ctrl+Enter", async () => {
    const requests: { method: string; url: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method: init?.method ?? "GET", url, body: parsed });
      return Response.json({
        ok: true,
        memory: {
          id: "mem-1",
          content: parsed.content,
          createdAt: "2026-12-24T09:15:00.000Z",
        },
      });
    });

    const at = await draw(<StatefulMemoryTab />);
    const firstRow = () => at.querySelectorAll("li.memory-row")[0] as HTMLElement;
    await press("button", "Edit memory", firstRow());

    const textarea = firstRow().querySelector("textarea") as HTMLTextAreaElement;
    const multiLine = "Line 1: Morning brief at 08:00 IST\nLine 2: Bullet points only";
    await type(textarea, multiLine);
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await vi.waitFor(() =>
      expect(firstRow().querySelector(".memory-text")?.textContent).toBe(multiLine),
    );
    expect(requests).toEqual([
      {
        method: "PATCH",
        url: "/eve/v1/hub/memories/mem-1",
        body: { content: multiLine },
      },
    ]);
  });

  it("does not clobber editing row B when an in-flight save for row A finishes", async () => {
    let finishSaveA!: (res: Response) => void;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url === "/eve/v1/hub/memories/mem-1" && init?.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          finishSaveA = resolve;
        });
      }
      return Response.json({
        ok: true,
        memory: { id: "mem-2", content: parsed.content, createdAt: "2026-12-23T14:30:00.000Z" },
      });
    });

    const at = await draw(<StatefulMemoryTab />);
    const rowAt = (index: number) => at.querySelectorAll("li.memory-row")[index] as HTMLElement;

    // Start saving A (PATCH stays in flight).
    await press("button", "Edit memory", rowAt(0));
    await type(rowAt(0).querySelector("textarea") as HTMLTextAreaElement, "A updated");
    await press("button", "Save", rowAt(0));

    // While A is saving, start editing B and type a draft.
    await press("button", "Edit memory", rowAt(1));
    const textareaB = rowAt(1).querySelector("textarea") as HTMLTextAreaElement;
    expect(textareaB).not.toBeNull();
    await type(textareaB, "B draft in progress");

    // Now A's save resolves: row A updates, while row B keeps its edit form, draft and focus!
    await act(async () => {
      finishSaveA(
        Response.json({
          ok: true,
          memory: {
            id: "mem-1",
            content: "A updated",
            createdAt: "2026-12-24T09:15:00.000Z",
          },
        }),
      );
    });

    await vi.waitFor(() => expect(rowAt(0).textContent).toContain("A updated"));
    const stillEditingB = rowAt(1).querySelector("textarea") as HTMLTextAreaElement;
    expect(stillEditingB).not.toBeNull();
    expect(stillEditingB.value).toBe("B draft in progress");
    expect(document.activeElement).toBe(stillEditingB);
  });

  it("keeps row B's Undo banner intact when B is deleted while row A's Undo is in flight", async () => {
    let finishUndoA!: (res: Response) => void;
    let restoreCalls = 0;
    const postBodies: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === "DELETE") return Response.json({ ok: true });
      if (init?.method === "POST" && url === "/eve/v1/hub/memories") {
        restoreCalls += 1;
        postBodies.push(parsed.content);
        if (restoreCalls === 1) {
          return new Promise<Response>((resolve) => {
            finishUndoA = resolve;
          });
        }
        return Response.json({
          ok: true,
          memory: {
            id: "mem-2-restored",
            content: parsed.content,
            createdAt: "2026-12-25T10:02:00.000Z",
          },
        });
      }
      if (url === "/eve/v1/hub/memories") {
        // Stale background refresh from Undo A (should be ignored because B was deleted meanwhile).
        return Response.json({
          memories: [
            {
              id: "mem-1-restored",
              content: sampleMemories[0].content,
              createdAt: "2026-12-25T10:01:00.000Z",
            },
            sampleMemories[1],
          ],
        });
      }
      return Response.json({ ok: true });
    });

    const at = await draw(<StatefulMemoryTab />);

    // 1. Delete A, then click Undo (POST stays in flight).
    await press("button", "Delete memory", at.querySelectorAll("li.memory-row")[0]);
    await vi.waitFor(() => expect(at.querySelectorAll("li.memory-row")).toHaveLength(1));
    await press("button", "Undo", at);

    // 2. While A's Undo POST is still in flight, delete B.
    await press("button", "Delete memory", at.querySelectorAll("li.memory-row")[0]);
    await vi.waitFor(() => expect(at.querySelectorAll("li.memory-row")).toHaveLength(0));
    expect(named("button", "Undo", at)).toBeDefined();

    // 3. A's Undo finishes: A returns to the list, AND B's Undo banner MUST still be visible!
    await act(async () => {
      finishUndoA(
        Response.json({
          ok: true,
          memory: {
            id: "mem-1-restored",
            content: sampleMemories[0].content,
            createdAt: "2026-12-25T10:01:00.000Z",
          },
        }),
      );
    });

    await vi.waitFor(() => expect(at.querySelectorAll("li.memory-row")).toHaveLength(1));
    expect(at.textContent).toContain(sampleMemories[0].content);
    expect(at.textContent).not.toContain(sampleMemories[1].content);
    expect(named("button", "Undo", at)).toBeDefined();

    // 4. Clicking Undo now restores B cleanly as well.
    await press("button", "Undo", at);
    await vi.waitFor(() => expect(at.querySelectorAll("li.memory-row")).toHaveLength(2));
    expect(at.textContent).toContain(sampleMemories[1].content);
    expect(named("button", "Undo", at)).toBeUndefined();
    expect(postBodies).toEqual([sampleMemories[0].content, sampleMemories[1].content]);
  });

  it("allows deleting row B while row A's delete request is still in flight", async () => {
    const pendingDeletes = new Map<string, (res: Response) => void>();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return new Promise<Response>((resolve) => {
          pendingDeletes.set(url, resolve);
        });
      }
      return Response.json({ ok: true });
    });

    const at = await draw(<StatefulMemoryTab />);
    const rows = () => at.querySelectorAll("li.memory-row");

    // Click Delete on A (in flight), then immediately click Delete on B (must NOT be ignored!).
    await press("button", "Delete memory", rows()[0]);
    await press("button", "Delete memory", rows()[1]);
    expect([...pendingDeletes.keys()]).toEqual([
      "/eve/v1/hub/memories/mem-1",
      "/eve/v1/hub/memories/mem-2",
    ]);

    await act(async () => {
      pendingDeletes.get("/eve/v1/hub/memories/mem-1")?.(Response.json({ ok: true }));
      pendingDeletes.get("/eve/v1/hub/memories/mem-2")?.(Response.json({ ok: true }));
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    expect(named("button", "Undo", at)).toBeDefined();
  });

  it("cancels inline edit via Cancel or Escape without saving and restores focus", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const at = await draw(<StatefulMemoryTab />);
    const firstRow = () => at.querySelectorAll("li.memory-row")[0] as HTMLElement;
    await press("button", "Edit memory", firstRow());
    const input = firstRow().querySelector("textarea") as HTMLTextAreaElement;
    await type(input, "Unsaved change");
    await key(input, "Escape");

    expect(firstRow().querySelector("textarea")).toBeNull();
    expect(firstRow().textContent).toContain("Prefers concise morning briefs at 08:30 IST.");
    expect(document.activeElement).toBe(named("button", "Edit memory", firstRow()));
    expect(fetchSpy).not.toHaveBeenCalled();

    // Cancel button also exits cleanly and restores focus.
    await press("button", "Edit memory", firstRow());
    await press("button", "Cancel", firstRow());
    expect(firstRow().querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(named("button", "Edit memory", firstRow()));
  });

  it("deletes a memory, moves focus to Undo, and restores via POST + refresh when Undo is clicked", async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init?.method ?? "GET", url, body: parsed });
      if (init?.method === "DELETE" && url === "/eve/v1/hub/memories/mem-1") {
        return Response.json({ ok: true });
      }
      if (init?.method === "POST" && url === "/eve/v1/hub/memories") {
        return Response.json({
          ok: true,
          memory: {
            id: "mem-restored",
            content: parsed.content,
            createdAt: "2026-12-25T10:00:00.000Z",
          },
        });
      }
      if (url === "/eve/v1/hub/memories") {
        return Response.json({
          memories: [
            {
              id: "mem-restored",
              content: "Prefers concise morning briefs at 08:30 IST.",
              createdAt: "2026-12-25T10:00:00.000Z",
            },
            sampleMemories[1],
          ],
        });
      }
      return Response.json({ ok: true });
    });

    const at = await draw(<StatefulMemoryTab />);
    const firstRow = at.querySelectorAll("li.memory-row")[0] as HTMLElement;
    await press("button", "Delete memory", firstRow);

    await vi.waitFor(() => expect(at.querySelectorAll("li.memory-row")).toHaveLength(1));
    expect(at.textContent).toContain("Memory deleted.");
    const undoBtn = named("button", "Undo", at);
    expect(undoBtn).toBeDefined();
    expect(document.activeElement).toBe(undoBtn);

    await press("button", "Undo", at);
    await vi.waitFor(() => expect(at.querySelectorAll("li.memory-row")).toHaveLength(2));
    expect(at.textContent).toContain("Prefers concise morning briefs at 08:30 IST.");
    expect(named("button", "Undo", at)).toBeUndefined();
    expect(calls[0]).toEqual({
      method: "DELETE",
      url: "/eve/v1/hub/memories/mem-1",
      body: undefined,
    });
    expect(calls[1]).toEqual({
      method: "POST",
      url: "/eve/v1/hub/memories",
      body: { content: "Prefers concise morning briefs at 08:30 IST." },
    });
    // Focus stays inside the Memory tab on the restored row's Edit button (never dropped to body).
    expect(document.activeElement).not.toBe(document.body);
  });

  it("opens danger Question confirmation for Forget everything, clears on confirm, and retains focus", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      methods.push(`${init?.method ?? "GET"} ${url}`);
      return Response.json({ ok: true, deleted: 2 });
    });
    const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

    const at = await draw(<StatefulMemoryTab />);
    await press("button", "Forget everything", at);
    await settle();

    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(dialog.textContent).toContain("Forget everything?");
    expect(dialog.textContent).toContain("This can’t be undone.");
    expect(named("button", "Forget everything", dialog)?.className).toContain("danger");

    // Cancelling keeps everything intact.
    await press("button", "Keep memories", dialog);
    await settle();
    expect(methods).toEqual([]);
    expect(at.querySelectorAll("li.memory-row")).toHaveLength(2);

    // Confirming calls DELETE /eve/v1/hub/memories and shows empty state.
    await press("button", "Forget everything", at);
    await settle();
    const again = document.querySelector("[role=alertdialog]") as HTMLElement;
    await press("button", "Forget everything", again);
    await settle();

    await vi.waitFor(() =>
      expect(at.textContent).toContain("Nothing yet. It saves what matters as you talk."),
    );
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
    await press("button", "Delete memory", at);
    await settle();
    expect(at.querySelectorAll("li.memory-row")).toHaveLength(1);
    await answer(1);
    expect(at.querySelectorAll("li.memory-row")).toHaveLength(1);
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
    await press("button", "Forget everything", at);
    await settle();
    await press(
      "button",
      "Forget everything",
      document.querySelector("[role=alertdialog]") as Element,
    );
    await settle();
    expect(at.textContent).toContain("Could not forget everything right now. Try again.");
    expect(at.querySelectorAll("li.memory-row")).toHaveLength(1);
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
        deleting="idle"
        tab="memory"
        onSignOut={noop}
        onExport={noop}
        onDelete={noop}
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
    expect(dialog().textContent).toContain("Can’t reach your memory right now.");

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
