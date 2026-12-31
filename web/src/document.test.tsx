// @vitest-environment happy-dom
// Document cards under replies, the documents list and reader in the wide panel, versions,
// Markdown safety, safe downloads, live updates, and keyboard/screen-reader behaviour.
import type { EveMessage } from "eve/react";
import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import {
  type DocumentDetail,
  type DocumentSummary,
  documentsChanged,
  safeFilename,
} from "./data/documents.ts";
import { DocumentCard, DocumentsPanel, documentsIn } from "./document.tsx";
import { FrameView } from "./frame.tsx";
import { ChatView } from "./pages/chat.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, key, named, noop, press, ready } from "./test-kit.tsx";

const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

const docPart = (output: unknown, more: object = {}) =>
  ({
    type: "tool",
    kind: "tool",
    name: "document",
    label: "Wrote document",
    callId: "c1",
    stepIndex: 0,
    state: "completed",
    output,
    ...more,
  }) as unknown as EveMessage["parts"][number];

const sampleDoc = (more: Partial<DocumentDetail> = {}): DocumentDetail => ({
  id: "doc-1",
  title: "Q1 Hiring Plan",
  version: 3,
  updated: "2026-12-31T10:30:00.000Z",
  body: "# Overview\n\nHire **two** engineers.\n\n- Backend\n- Frontend",
  versions: [
    { n: 3, at: "2026-12-31T10:30:00.000Z" },
    { n: 2, at: "2026-12-31T09:15:00.000Z" },
    { n: 1, at: "2026-12-30T16:00:00.000Z" },
  ],
  ...more,
});

const summaryOf = (doc: DocumentDetail): DocumentSummary => ({
  id: doc.id,
  title: doc.title,
  version: doc.version,
  updated: doc.updated,
});

/** Stubs fetch with a handler and records every requested URL. */
function mockHub(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(url);
    return handler(url, init);
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return { calls };
}

/** Captures downloads triggered via temporary anchor elements. */
function mockDownloads() {
  const saved: { name: string; href: string }[] = [];
  const blobs: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    blobs.push(blob as Blob);
    return "blob:doc";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, href: this.href });
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  return { saved, blobs };
}

/** Stubs navigator.clipboard.writeText. */
function mockClipboard(impl?: (text: string) => Promise<void>) {
  const written: string[] = [];
  const writeText = vi.fn(
    impl ??
      (async (text: string) => {
        written.push(text);
      }),
  );
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  return { written, writeText };
}

let panel!: Panel;
function PanelProbe() {
  panel = usePanel();
  return null;
}

const framePerson = {
  id: "u1",
  email: "a@example.com",
  organizationName: "Acme",
  role: "member",
  standIn: false,
};

const inFrame = (children: React.ReactNode) => (
  <AgentsProvider>
    <PanelProvider>
      <FrameView
        person={framePerson}
        frame={ready({ displayName: "Ada", inboxCount: 0 })}
        reachable
        chats={[]}
        onRetry={noop}
        onSignOut={noop}
      >
        {children}
      </FrameView>
    </PanelProvider>
  </AgentsProvider>
);

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("document cards in chat", () => {
  it("extracts completed document writes and edits once per document id, keeping the latest version and ignoring reads or malformed outputs", () => {
    const first = { id: "d1", title: "Plan", version: 1 };
    const edited = { id: "d1", title: "Q1 Plan", version: 3 };
    const other = { id: "d2", title: "Comparison", version: 1 };
    expect(
      documentsIn([
        docPart(first, { input: { action: "write" } }),
        docPart(other, { input: { action: "write" } }),
        docPart(edited, { input: { action: "edit" } }),
        docPart({ id: "d3", title: "Read Only", version: 2 }, { input: { action: "read" } }),
        docPart({
          document: { id: "d4", title: "Read Shape", version: 2, body: "text" },
        }),
      ]),
    ).toEqual([edited, other]);

    for (const ignored of [
      docPart(first, { state: "running" }),
      docPart(first, { state: "failed" }),
      docPart(first, { name: "share_file" }),
      docPart({ id: "d1", title: "Plan", version: "3" }),
      docPart({ id: "d1", title: "Plan", version: 0 }),
      docPart({ id: "d1", title: "Plan", version: 1.5 }),
      docPart({ id: "", title: "Plan", version: 1 }),
      docPart({ id: "d1", title: "", version: 1 }),
      docPart("Plan"),
    ]) {
      expect(documentsIn([ignored])).toEqual([]);
    }
  });

  it("renders a document card with its title, version, and Open button, and opens the document in the panel", async () => {
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentCard doc={{ id: "doc-1", title: "Q1 Hiring Plan", version: 3 }} />
      </PanelProvider>,
    );
    expect(at.querySelector("h2")?.textContent).toBe("Q1 Hiring Plan");
    expect(at.querySelector("p")?.textContent).toBe("Version 3");
    await press("button", "Open", at);
    expect(panel).toMatchObject({
      open: true,
      view: "documents",
      documentId: "doc-1",
      watching: true,
    });
  });

  it("renders a document card under a reply in ChatView, and none for a read-only document call", async () => {
    const message: EveMessage = {
      id: "m1",
      role: "assistant",
      parts: [
        docPart(
          { id: "doc-1", title: "Hotel Comparison", version: 2 },
          { input: { action: "edit" } },
        ),
        docPart(
          { id: "doc-2", title: "Old Notes", version: 1 },
          { callId: "c2", input: { action: "read" } },
        ),
        { type: "text", id: "t1", text: "Updated the comparison." } as EveMessage["parts"][number],
      ],
    };
    const at = await draw(
      <ChatView
        name="Pluto"
        held={[]}
        off={false}
        onTurnOn={noop}
        onOurCloud={noop}
        mascot={false}
        messages={[message]}
        working={false}
        canStop={false}
        resuming={false}
        prompts={[]}
        answers={{}}
        draft=""
        onDraft={noop}
        files={[]}
        onAttach={noop}
        onRemove={noop}
        onSend={noop}
        onRetry={noop}
        onStop={noop}
        onSignOut={noop}
        onNew={noop}
        onAnswer={noop}
      />,
    );
    expect(at.textContent).toContain("Hotel Comparison");
    expect(at.textContent).toContain("Version 2");
    expect(named("button", "Open", at)).toBeDefined();
    expect(at.textContent).not.toContain("Old Notes");
  });
});

describe("safe download filenames", () => {
  it("sanitizes titles into safe Markdown filenames", () => {
    expect(safeFilename("Q1 Hiring Plan")).toBe("Q1 Hiring Plan.md");
    expect(safeFilename("report.md")).toBe("report.md");
    expect(safeFilename("report.MD")).toBe("report.md");
    expect(safeFilename("../../etc/passwd")).toBe("etc passwd.md");
    expect(safeFilename("../../../.ssh/authorized_keys")).toBe("ssh authorized_keys.md");
    expect(safeFilename('A<B>C:D"E/F\\G|H?I*J')).toBe("A B C D E F G H I J.md");
    expect(safeFilename("Hello\u0000World\nLine2")).toBe("Hello World Line2.md");
    expect(safeFilename("plan\u202eexe")).toBe("planexe.md");
    expect(safeFilename("CON")).toBe("document-CON.md");
    expect(safeFilename("nul.txt")).toBe("document-nul.txt.md");
    expect(safeFilename("   ")).toBe("document.md");
    expect(safeFilename("...")).toBe("document.md");
    expect(safeFilename("///:::***")).toBe("document.md");
    expect(safeFilename("東京ホテル比較")).toBe("東京ホテル比較.md");

    const longAscii = safeFilename("a".repeat(300));
    expect(longAscii.endsWith(".md")).toBe(true);
    expect(longAscii.length).toBeLessThanOrEqual(83);

    const longEmoji = safeFilename("😀".repeat(80));
    expect(longEmoji.endsWith(".md")).toBe(true);
    expect(new TextEncoder().encode(longEmoji).byteLength).toBeLessThanOrEqual(183);
    // Never cuts a surrogate pair in half.
    expect(longEmoji.includes("\uFFFD")).toBe(false);
    expect(encodeURIComponent(longEmoji)).toBeTruthy();
  });
});

describe("panel width and views", () => {
  it("uses the wide browser panel width when viewing documents", async () => {
    await draw(
      <PanelProvider>
        <PanelProbe />
      </PanelProvider>,
    );
    expect(panel.watching).toBe(false);
    await act(async () => panel.show("documents"));
    expect(panel).toMatchObject({ open: true, view: "documents", watching: true });
    await act(async () => panel.openDocument("doc-1", { title: "Plan" }));
    expect(panel).toMatchObject({
      open: true,
      view: "documents",
      documentId: "doc-1",
      watching: true,
    });
  });
});

describe("documents list in the panel", () => {
  it("shows Loading while the documents list is fetched", async () => {
    mockHub(() => new Promise(() => {}));
    const at = await draw(
      <PanelProvider>
        <DocumentsPanel />
      </PanelProvider>,
    );
    expect(at.textContent).toContain("Loading");
  });

  it("lists all documents with title, version, and updated time, and opens one when clicked", async () => {
    const doc = sampleDoc();
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents") return Response.json({ documents: [summaryOf(doc)] });
      if (url === "/eve/v1/hub/documents/doc-1") return Response.json({ document: doc });
      return new Response(null, { status: 404 });
    });
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel timeZone="UTC" />
      </PanelProvider>,
    );
    await vi.waitFor(() => expect(at.textContent).toContain("Q1 Hiring Plan"));
    expect(at.textContent).toContain("Version 3");
    await act(async () => at.querySelector<HTMLButtonElement>(".doc-row")?.click());
    await vi.waitFor(() => expect(at.textContent).toContain("Hire two engineers."));
    expect(panel.documentId).toBe("doc-1");
  });

  it("shows an empty state when there are no documents", async () => {
    mockHub(() => Response.json({ documents: [] }));
    const at = await draw(
      <PanelProvider>
        <DocumentsPanel />
      </PanelProvider>,
    );
    await vi.waitFor(() => expect(at.textContent).toContain("No documents yet"));
  });

  it("shows an error with Try again when loading the documents list fails, and recovers on retry", async () => {
    let fail = true;
    const doc = sampleDoc();
    mockHub(() =>
      fail
        ? Response.json({ ok: false, code: "http_error", error: "Down" }, { status: 503 })
        : Response.json({ documents: [summaryOf(doc)] }),
    );
    const at = await draw(
      <PanelProvider>
        <DocumentsPanel />
      </PanelProvider>,
    );
    await vi.waitFor(() =>
      expect(at.querySelector("[role=alert]")?.textContent).toContain("Cannot reach the hub."),
    );
    fail = false;
    await press("button", "Try again", at);
    await vi.waitFor(() => expect(at.textContent).toContain("Q1 Hiring Plan"));
  });

  it("shows Not available when an older hub has no documents route", async () => {
    mockHub(() => Response.json({ ok: false, code: "http_error", error: "No" }, { status: 404 }));
    const at = await draw(
      <PanelProvider>
        <DocumentsPanel />
      </PanelProvider>,
    );
    await vi.waitFor(() => expect(at.textContent).toContain("Not available."));
  });
});

describe("open document view", () => {
  it("shows Loading while an open document is fetched, then renders its Markdown text, Copy, and Download", async () => {
    let resolveDoc!: (r: Response) => void;
    mockHub(
      () =>
        new Promise((resolve) => {
          resolveDoc = resolve;
        }),
    );
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1", { title: "Q1 Hiring Plan" }));
    expect(at.textContent).toContain("Q1 Hiring Plan");
    expect(at.textContent).toContain("Loading");

    await act(async () => resolveDoc(Response.json({ document: sampleDoc() })));
    await vi.waitFor(() => expect(at.textContent).toContain("Hire two engineers."));
    expect(at.querySelector(".doc-body strong")?.textContent).toBe("two");
    expect(at.querySelectorAll(".doc-body li")).toHaveLength(2);
    expect(named("button", "Copy", at)).toBeDefined();
    expect(named("button", "Download", at)).toBeDefined();
  });

  it("renders untrusted document text only through Markdown, never as raw HTML or unsafe links or remote images", async () => {
    const hostile = sampleDoc({
      body: [
        'Hi <script>alert(1)</script> <img src=x onerror="alert(1)"> <iframe src="https://evil.test"></iframe> <b>raw</b>',
        "[bad js](javascript:alert(1)) [bad data](data:text/html,hi) [rel](/internal)",
        "[good](https://example.com) ![tracker](https://evil.test/pixel.png)",
      ].join("\n\n"),
    });
    mockHub(() => Response.json({ document: hostile }));
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(at.querySelector(".doc-body")).not.toBeNull());
    const body = at.querySelector(".doc-body") as HTMLElement;
    expect(body.querySelector("script")).toBeNull();
    expect(body.querySelector("img")).toBeNull();
    expect(body.querySelector("iframe")).toBeNull();
    expect(body.querySelector("b")).toBeNull();
    expect(body.innerHTML).not.toContain("onerror");
    expect(body.innerHTML).not.toContain("javascript:");
    expect(body.innerHTML).not.toContain("data:text/html");
    const links = [...body.querySelectorAll("a")];
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(body.textContent).toContain("tracker");
  });

  it("preserves fenced chart blocks in Markdown so C1 renders them", async () => {
    const chartJson =
      '{"type":"bar","title":"Prices","x":["A","B"],"series":[{"name":"EUR","values":[140,165]}]}';
    const doc = sampleDoc({ body: `Compare:\n\n\`\`\`chart\n${chartJson}\n\`\`\`` });
    mockHub(() => Response.json({ document: doc }));
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() =>
      expect(at.querySelector(".doc-body code.language-chart")).not.toBeNull(),
    );
    expect(at.querySelector(".doc-body code.language-chart")?.textContent).toContain('"Prices"');
  });

  it("copies the document Markdown to the clipboard and announces confirmation, handling clipboard failure", async () => {
    const doc = sampleDoc();
    mockHub(() => Response.json({ document: doc }));
    const clip = mockClipboard();
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(named("button", "Copy", at)).toBeDefined());

    await press("button", "Copy", at);
    expect(clip.written).toEqual([doc.body]);
    await vi.waitFor(() => expect(named("button", "Copied", at)).toBeDefined());
    expect(at.querySelector("[role=status]")?.textContent).toContain("Copied");

    clip.writeText.mockRejectedValueOnce(new Error("denied"));
    await press("button", "Copied", at);
    await vi.waitFor(() =>
      expect(at.querySelector("[role=alert]")?.textContent).toContain("Could not copy."),
    );
  });

  it("downloads the currently shown version as a Markdown file with a safe filename", async () => {
    const v3 = sampleDoc({ title: "Hotels: Lisbon / March", body: "# v3 body" });
    // Hub keeps `version` as the newest number even when returning an older version's body.
    const v1 = sampleDoc({
      title: "Hotels: Lisbon / March",
      version: 3,
      body: "# v1 body",
      versions: v3.versions,
    });
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents/doc-1") return Response.json({ document: v3 });
      if (url === "/eve/v1/hub/documents/doc-1?version=1") return Response.json({ document: v1 });
      return new Response(null, { status: 404 });
    });
    const dl = mockDownloads();
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(at.textContent).toContain("v3 body"));
    await press("button", "Download", at);
    expect(dl.saved).toEqual([{ name: "Hotels Lisbon March.md", href: "blob:doc" }]);
    expect(await dl.blobs[0]?.text()).toBe("# v3 body");

    // Switch to version 1 and download again.
    await press("button", "Version 3. Switch version", at);
    await settle();
    const v1Item = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) =>
      el.textContent?.startsWith("Version 1"),
    );
    await act(async () => v1Item?.click());
    await vi.waitFor(() => expect(at.textContent).toContain("v1 body"));

    await press("button", "Download", at);
    expect(dl.saved).toHaveLength(2);
    expect(await dl.blobs[1]?.text()).toBe("# v1 body");
  });

  it("shows an error with Try again when loading a document fails, and recovers on retry", async () => {
    let fail = true;
    mockHub(() =>
      fail
        ? Response.json({ ok: false, code: "http_error", error: "Down" }, { status: 503 })
        : Response.json({ document: sampleDoc() }),
    );
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() =>
      expect(at.querySelector("[role=alert]")?.textContent).toContain("Cannot reach the hub."),
    );
    fail = false;
    await press("button", "Try again", at);
    await vi.waitFor(() => expect(at.textContent).toContain("Hire two engineers."));
  });

  it("shows a gone state when a document returns 404 document_not_found, with a way back to the list", async () => {
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents") return Response.json({ documents: [] });
      return Response.json(
        { ok: false, code: "document_not_found", error: "Not found" },
        { status: 404 },
      );
    });
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("missing-doc"));
    await vi.waitFor(() => expect(at.textContent).toContain("Document not found"));
    expect(at.textContent).not.toContain("Cannot reach the hub.");
    await press("button", "All documents", at);
    await vi.waitFor(() => expect(at.textContent).toContain("No documents yet"));
    expect(panel.documentId).toBeUndefined();
  });

  it("handles a very long title in the card, list, open document, and download filename", async () => {
    const longTitle = "W".repeat(250);
    const doc = sampleDoc({ title: longTitle });
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents") return Response.json({ documents: [summaryOf(doc)] });
      return Response.json({ document: doc });
    });
    const dl = mockDownloads();
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentCard doc={{ id: doc.id, title: longTitle, version: 3 }} />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await vi.waitFor(() => expect(at.querySelector(".doc-row-title")?.textContent).toBe(longTitle));
    expect(at.querySelector(".doc-row-title")?.classList.contains("trunc")).toBe(true);
    await press("button", "Open", at);
    await vi.waitFor(() => expect(at.querySelector(".doc-heading")?.textContent).toBe(longTitle));
    await press("button", "Download", at);
    expect(dl.saved[0]?.name.length).toBeLessThanOrEqual(83);
    expect(dl.saved[0]?.name.endsWith(".md")).toBe(true);
  });

  it("renders, copies, and downloads a 200,000-character document without truncation", async () => {
    // 200,000 characters of realistic Markdown paragraphs.
    const chunk = `${"Alpha beta gamma delta epsilon zeta eta theta iota kappa. ".repeat(17)}\n\n`;
    const body = chunk.repeat(Math.ceil(200_000 / chunk.length)).slice(0, 200_000);
    expect(body.length).toBe(200_000);
    const doc = sampleDoc({ body });
    mockHub(() => Response.json({ document: doc }));
    const clip = mockClipboard();
    const dl = mockDownloads();
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(at.querySelector(".doc-body")).not.toBeNull());
    expect((at.querySelector(".doc-body")?.textContent ?? "").length).toBeGreaterThan(180_000);

    await press("button", "Copy", at);
    expect(clip.written[0]?.length).toBe(200_000);

    await press("button", "Download", at);
    expect((await dl.blobs[0]?.text())?.length).toBe(200_000);
  });
});

describe("versions and live updates", () => {
  it("switches versions via the version menu and announces the change, with retry if a version fails to load", async () => {
    const v3 = sampleDoc({ body: "Latest v3 text" });
    const v2 = sampleDoc({ version: 3, body: "Older v2 text", versions: v3.versions });
    let failV2 = true;
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents/doc-1") return Response.json({ document: v3 });
      if (url === "/eve/v1/hub/documents/doc-1?version=2") {
        return failV2
          ? Response.json({ ok: false, code: "http_error", error: "Oops" }, { status: 503 })
          : Response.json({ document: v2 });
      }
      return new Response(null, { status: 404 });
    });
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(at.textContent).toContain("Latest v3 text"));

    await press("button", "Version 3. Switch version", at);
    await settle();
    const pickV2 = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) =>
      el.textContent?.startsWith("Version 2"),
    );
    await act(async () => pickV2?.click());
    await vi.waitFor(() =>
      expect(at.querySelector("[role=alert]")?.textContent).toContain("Could not load Version 2."),
    );
    // Still shows v3 while v2 failed.
    expect(at.textContent).toContain("Latest v3 text");

    failV2 = false;
    await press("button", "Try again", at);
    await vi.waitFor(() => expect(at.textContent).toContain("Older v2 text"));
    expect(at.textContent).toContain("Viewing Version 2 of 3.");
  });

  it("automatically shows the new version when the agent changes the open document", async () => {
    let current = sampleDoc({ version: 3, body: "Third draft" });
    mockHub(() => Response.json({ document: current }));
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(at.textContent).toContain("Third draft"));

    // Agent edits the open document to version 4.
    current = sampleDoc({
      version: 4,
      title: "Q1 Hiring Plan (Final)",
      body: "Fourth draft with budget",
      versions: [{ n: 4, at: "2026-12-31T11:00:00.000Z" }, ...current.versions],
    });
    await act(async () => documentsChanged({ id: "doc-1", version: 4 }));
    await vi.waitFor(() => expect(at.textContent).toContain("Fourth draft with budget"));
    expect(at.querySelector(".doc-heading")?.textContent).toBe("Q1 Hiring Plan (Final)");
    expect(at.querySelector("[role=status]")?.textContent).toContain("Version 4");
  });

  it("keeps an older version open when a newer version arrives, offers View latest, and switches on press", async () => {
    const v3 = sampleDoc({ version: 3, body: "Version 3 body" });
    const v1 = sampleDoc({ version: 3, body: "Version 1 body", versions: v3.versions });
    const v4 = sampleDoc({
      version: 4,
      body: "Version 4 body",
      versions: [{ n: 4, at: "2026-12-31T12:00:00.000Z" }, ...v3.versions],
    });
    let latest = v3;
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents/doc-1") return Response.json({ document: latest });
      if (url === "/eve/v1/hub/documents/doc-1?version=1") return Response.json({ document: v1 });
      return new Response(null, { status: 404 });
    });
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(at.textContent).toContain("Version 3 body"));

    // User chooses older Version 1.
    await press("button", "Version 3. Switch version", at);
    await settle();
    const pickV1 = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) =>
      el.textContent?.startsWith("Version 1"),
    );
    await act(async () => pickV1?.click());
    await vi.waitFor(() => expect(at.textContent).toContain("Version 1 body"));

    // Version 4 arrives while Version 1 is open.
    latest = v4;
    await act(async () => documentsChanged({ id: "doc-1", version: 4 }));
    await vi.waitFor(() => expect(at.textContent).toContain("Version 4 is available."));
    // Version 1 body stays displayed without yanking the reader away.
    expect(at.textContent).toContain("Version 1 body");
    expect(at.textContent).not.toContain("Version 4 body");

    // Version menu now includes Version 4 too.
    await press("button", "Version 1 of 4. Switch version", at);
    await settle();
    const radioNames = [...document.querySelectorAll("[role=menuitemradio]")].map((el) =>
      el.textContent?.trim(),
    );
    expect(radioNames[0]).toMatch(/^Version 4/);
    await key(document.activeElement ?? document.body, "Escape");
    await settle();

    // Pressing View latest switches to Version 4.
    await press("button", "View latest", at);
    await vi.waitFor(() => expect(at.textContent).toContain("Version 4 body"));
    expect(at.textContent).not.toContain("Version 4 is available.");
  });

  it("catches up if a newer version arrives while the initial document load is still in flight, and refreshes on window focus", async () => {
    let resolveFirst!: (r: Response) => void;
    let callCount = 0;
    const v1 = sampleDoc({
      version: 1,
      body: "First version",
      versions: [{ n: 1, at: "2026-12-31T08:00:00.000Z" }],
    });
    const v2 = sampleDoc({
      version: 2,
      body: "Second version",
      versions: [
        { n: 2, at: "2026-12-31T09:00:00.000Z" },
        { n: 1, at: "2026-12-31T08:00:00.000Z" },
      ],
    });
    const v3 = sampleDoc({
      version: 3,
      body: "Third version from focus",
      versions: [{ n: 3, at: "2026-12-31T10:00:00.000Z" }, ...v2.versions],
    });
    let current = v2;
    mockHub(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Response.json({ document: current });
    });
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    // Version 2 arrives in chat before initial v1 fetch completes.
    await act(async () => documentsChanged({ id: "doc-1", version: 2 }));
    await act(async () => resolveFirst(Response.json({ document: v1 })));
    await vi.waitFor(() => expect(at.textContent).toContain("Second version"));

    // Window focus picks up version 3 (e.g. written by a background job).
    current = v3;
    await act(async () => void dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(at.textContent).toContain("Third version from focus"));
  });

  it("handles a pruned older version (404) and a View latest failure without discarding the shown version", async () => {
    const v3 = sampleDoc({ version: 3, body: "Current v3" });
    const v2 = sampleDoc({ version: 3, body: "Older v2", versions: v3.versions });
    let failLatest = false;
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents/doc-1") {
        return failLatest
          ? Response.json({ ok: false, code: "http_error", error: "Down" }, { status: 503 })
          : Response.json({ document: v3 });
      }
      if (url === "/eve/v1/hub/documents/doc-1?version=2") return Response.json({ document: v2 });
      return Response.json(
        { ok: false, code: "document_not_found", error: "Pruned" },
        { status: 404 },
      );
    });
    const at = await draw(
      <PanelProvider>
        <PanelProbe />
        <DocumentsPanel />
      </PanelProvider>,
    );
    await act(async () => panel.openDocument("doc-1"));
    await vi.waitFor(() => expect(at.textContent).toContain("Current v3"));

    // Pick Version 1 which returns 404 (pruned): current v3 stays readable with an alert.
    await press("button", "Version 3. Switch version", at);
    await settle();
    const pickV1 = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) =>
      el.textContent?.startsWith("Version 1"),
    );
    await act(async () => pickV1?.click());
    await vi.waitFor(() =>
      expect(at.querySelector("[role=alert]")?.textContent).toContain(
        "Version 1 is no longer available.",
      ),
    );
    expect(at.textContent).toContain("Current v3");

    // Switch to Version 2, then fail View latest: v2 stays readable and Try again recovers.
    await press("button", "Version 3. Switch version", at);
    await settle();
    const pickV2 = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) =>
      el.textContent?.startsWith("Version 2"),
    );
    await act(async () => pickV2?.click());
    await vi.waitFor(() => expect(at.textContent).toContain("Older v2"));

    failLatest = true;
    await press("button", "View latest", at);
    await vi.waitFor(() =>
      expect(at.querySelector("[role=alert]")?.textContent).toContain(
        "Could not load the latest version.",
      ),
    );
    expect(at.textContent).toContain("Older v2");

    failLatest = false;
    await press("button", "Try again", at);
    await vi.waitFor(() => expect(at.textContent).toContain("Current v3"));
  });
});

describe("keyboard and screen-reader behaviour", () => {
  it("moves focus into the document when opened from a card and restores focus to the card button on Close and Escape", async () => {
    mockHub(() => Response.json({ document: sampleDoc() }));
    const at = await draw(
      inFrame(<DocumentCard doc={{ id: "doc-1", title: "Q1 Hiring Plan", version: 3 }} />),
    );
    const openBtn = named("button", "Open", at) as HTMLButtonElement;
    openBtn.focus();
    await press("button", "Open", at);
    await vi.waitFor(() => expect(at.querySelector(".doc-heading")).not.toBeNull());
    expect(document.activeElement).toBe(at.querySelector(".doc-heading"));

    // Close via Close button restores focus to the card's Open button.
    await press("button", "Close", at);
    expect(at.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(openBtn);

    // Open again and close via Escape restores focus to the card's Open button.
    await press("button", "Open", at);
    await vi.waitFor(() => expect(at.querySelector(".doc-heading")).not.toBeNull());
    expect(document.activeElement).toBe(at.querySelector(".doc-heading"));
    await key(document.activeElement as Element, "Escape");
    expect(at.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(openBtn);
  });

  it("restores focus to the list item when going back to All documents, and to the panel toggle button when closing from the switcher", async () => {
    const doc = sampleDoc();
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents") return Response.json({ documents: [summaryOf(doc)] });
      if (url === "/eve/v1/hub/documents/doc-1") return Response.json({ document: doc });
      return new Response(null, { status: 404 });
    });
    const at = await draw(inFrame(<p>chat</p>));

    // Switch to Documents in the panel.
    await press("button", "Showing Chats. Switch", at);
    await press("tab", "Documents", at);
    await vi.waitFor(() => expect(at.querySelector(".doc-row")).not.toBeNull());

    // Open the document from the list -> focus moves to document heading.
    await act(async () => at.querySelector<HTMLButtonElement>(".doc-row")?.click());
    await vi.waitFor(() => expect(at.querySelector(".doc-heading")).not.toBeNull());
    expect(document.activeElement).toBe(at.querySelector(".doc-heading"));

    // Go back to All documents -> focus returns to that document's row in the list.
    await press("button", "All documents", at);
    await vi.waitFor(() => expect(at.querySelector(".doc-row")).not.toBeNull());
    expect(document.activeElement).toBe(at.querySelector('.doc-row[data-doc-id="doc-1"]'));

    // Close panel -> focus returns to the header panel toggle button.
    const closeBtn = named("button", "Close", at) as HTMLButtonElement;
    closeBtn.focus();
    await press("button", "Close", at);
    expect(at.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(named("button", "Your agent", at));
  });

  it("lets a keyboard user open the version menu on the active version, choose another version, and dismiss with Escape without closing the panel", async () => {
    const v3 = sampleDoc({ version: 3, body: "v3 body" });
    const v2 = sampleDoc({ version: 3, body: "v2 body", versions: v3.versions });
    mockHub((url) => {
      if (url === "/eve/v1/hub/documents/doc-1") return Response.json({ document: v3 });
      if (url === "/eve/v1/hub/documents/doc-1?version=2") return Response.json({ document: v2 });
      return new Response(null, { status: 404 });
    });
    const at = await draw(
      inFrame(<DocumentCard doc={{ id: "doc-1", title: "Q1 Hiring Plan", version: 3 }} />),
    );
    await press("button", "Open", at);
    await vi.waitFor(() => expect(at.textContent).toContain("v3 body"));

    const versionBtn = named("button", "Version 3. Switch version", at) as HTMLButtonElement;
    versionBtn.focus();
    await key(versionBtn, "Enter");
    await press("button", "Version 3. Switch version", at);
    await settle();

    // Active version is checked and focused.
    expect(named("menu", "Document versions")).toBeDefined();
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement?.textContent).toMatch(/^Version 3/);

    // Escape closes ONLY the version menu, leaving the document panel open, and returns focus to the button.
    await key(document.activeElement as Element, "Escape");
    await settle();
    expect(named("menu", "Document versions")).toBeUndefined();
    expect(at.querySelector("aside")).not.toBeNull();
    expect(document.activeElement).toBe(versionBtn);

    // Open again by keyboard, arrow down to Version 2, and choose it.
    await key(versionBtn, "ArrowDown");
    await settle();
    expect(document.activeElement?.textContent).toMatch(/^Version 3/);
    await key(document.activeElement as Element, "ArrowDown");
    expect(document.activeElement?.textContent).toMatch(/^Version 2/);
    await act(async () => (document.activeElement as HTMLElement).click());
    await vi.waitFor(() => expect(at.textContent).toContain("v2 body"));
    expect(named("button", "Version 2 of 3. Switch version", at)).toBeDefined();
  });
});
