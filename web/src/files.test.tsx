// @vitest-environment happy-dom
// The files of a chat: which there are, by its messages, and what can be done with the one that is picked.
import type { EveMessage } from "eve/react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { type ChatFile, Files, filesOf } from "./files.tsx";
import { type Panel, PanelProvider, usePanel } from "./panel.tsx";
import { draw, named, press } from "./test-kit.tsx";

const tool = (name: string, output: object, state = "completed") => ({
  ...{ type: "tool", callId: JSON.stringify(output), name, label: name, state, output },
});
const gives = (name: string, size = 63_488, sha256 = "0") =>
  tool("share_file", { path: `/workspace/${name}`, name, size, sha256 });
const writes = (id: string, version: number) =>
  tool("document", { id, title: `Title ${id}`, version });
const file = (filename: string, mediaType: string, size?: number) => ({
  ...{ type: "file", filename, mediaType, size },
});
const said = (...all: [role: "user" | "assistant", ...parts: object[]][]) =>
  all.map(([role, ...parts], n) => ({ id: `m${n}`, role, parts })) as unknown as EveMessage[];
const names = (files: readonly ChatFile[]) => files.map(({ name }) => name);

it("are the agent's and the person's own, the newest first, each as it was last", () => {
  const { made, sent } = filesOf(
    said(
      ["user", file("a.pdf", "application/pdf", 10), file("b.jpg", "image/jpeg")],
      ["assistant", gives("one.pdf"), writes("d1", 1)],
      ["user", { type: "text", text: "Again" }, file("c.txt", "text/plain")],
      ["assistant", gives("two.pdf"), tool("share_file", {}, "failed"), gives("one.pdf", 9, "1")],
    ),
    [
      { id: "d1", title: "Title d1", version: 1 },
      { id: "d9", title: "Of a job", version: 2 },
    ],
  );
  // One that a job of the chat wrote has no message here to say when.
  expect(names(made)).toEqual(["Of a job", "one.pdf", "two.pdf", "Title d1"]);
  expect(made[1].given).toMatchObject({ size: 9, sha256: "1" });
  // Those of one message stay as they were given.
  expect(names(sent)).toEqual(["c.txt", "a.pdf", "b.jpg"]);
  expect(new Set(sent.map(({ id }) => id)).size).toBe(3);
});

let panel!: Panel;
function Seen() {
  panel = usePanel();
  return null;
}
const show = (messages: EveMessage[]) =>
  draw(
    <AgentsProvider>
      <PanelProvider>
        <Files {...filesOf(messages)} />
        <Seen />
      </PanelProvider>
    </AgentsProvider>,
  );
const sheets = () => [...document.querySelectorAll<HTMLElement>("[aria-pressed]")];
const picked = () => document.querySelector("[aria-pressed=true]")?.textContent;
const foot = () => document.querySelector(".tool-foot")?.textContent;

let answer: (path: string) => Response;
const saved: string[] = [];
beforeEach(() => {
  answer = () => new Response("x");
  saved.length = 0;
  vi.stubGlobal("fetch", async (url: string) =>
    /agents/.test(url)
      ? Response.json({
          agents: [{ id: "a1", name: "Atlas", kind: "main", job: "", state: "idle" }],
        })
      : answer(url),
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("the newest that the agent made is picked, and another one by a press", async () => {
  const page = await show(
    said(
      ["user", file("Whiteboard.jpg", "image/jpeg", 2.1 * 1024 * 1024), file("raw", "x/y")],
      ["assistant", gives("Notes.pdf")],
    ),
  );
  expect([...page.querySelectorAll("h3")].map((el) => el.textContent)).toEqual([
    ...["Atlas made", "You sent"],
  ]);
  expect(page.textContent).toContain("3 in this chat");
  expect(picked()).toBe("Notes.pdf62 KB");
  expect(foot()).toBe("Notes.pdf62 KBDownload");
  await act(async () => sheets()[1].click());
  // The hub gives back none that they sent.
  expect(foot()).toBe("Whiteboard.jpg2.1 MB");
  await act(async () => sheets()[2].click());
  // Nobody says how large it is, nor what.
  expect(foot()).toBe("raw");
});

it("the agent's is downloaded, or it says why not, for that one alone", async () => {
  await show(said(["assistant", gives("Notes.pdf"), gives("List.xlsx")]));
  expect(picked()).toContain("List.xlsx");
  answer = () => Response.json({ ok: false, code: "file_gone", error: "No" }, { status: 404 });
  await press("button", "Download");
  expect(document.querySelector("[role=alert]")?.textContent).toContain("no longer on the cloud");
  await act(async () => sheets()[1].click());
  expect(document.querySelector("[role=alert]")).toBeNull();
  answer = () => new Response("x");
  await press("button", "Download");
  expect(saved).toEqual(["Notes.pdf"]);
});

it("a document is opened to be read, and downloaded as it is now", async () => {
  await show(said(["assistant", writes("d1", 2)]));
  expect(foot()).toBe("Title d1Document, version 2OpenDownload");
  answer = () => new Response("", { status: 503 });
  await press("button", "Download");
  expect(document.querySelector("[role=alert]")?.textContent).toContain("Could not download it");
  const kept = { id: "d1", title: "Title d1", version: 3, updated: "", body: "# Hi", versions: [] };
  answer = () => Response.json({ document: kept });
  await press("button", "Download");
  expect(saved).toEqual(["Title d1.md"]);
  await press("button", "Open");
  expect(panel.document).toMatchObject({ id: "d1" });
});

it("one can be asked for by who shows Files, and is picked anew each time", async () => {
  await show(said(["assistant", gives("a.pdf"), gives("b.pdf")]));
  await act(async () => panel.show("files", "/workspace/a.pdf"));
  expect(picked()).toContain("a.pdf");
  await act(async () => sheets()[0].click());
  expect(picked()).toContain("b.pdf");
  await act(async () => panel.show("files", "/workspace/a.pdf"));
  expect(picked()).toContain("a.pdf");
  // One that is not here leaves the first.
  await act(async () => panel.show("files", "/workspace/gone.pdf"));
  expect(picked()).toContain("b.pdf");
});

it("says that there are none", async () => {
  const page = await show([]);
  expect(page.textContent).toContain("No files here yet");
  expect(page.textContent).toContain("What you send, and what Atlas makes in this chat");
  expect(named("button", "Download")).toBeUndefined();
});
