// @vitest-environment happy-dom
import type { EveMessage } from "eve/react";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import type { GivenFile } from "./data/files.ts";
import { FileCard, filesIn } from "./file-card.tsx";
import { draw, named, press } from "./test-kit.tsx";

const sha256 = "a".repeat(64);
const file = (more: Partial<GivenFile> = {}): GivenFile => ({
  path: "/workspace/out/report.xlsx",
  name: "report.xlsx",
  size: 12_400,
  sha256,
  ...more,
});
const part = (output: unknown, more: object = {}) =>
  ({
    type: "tool",
    kind: "tool",
    name: "share_file",
    label: "Gave you report.xlsx",
    callId: "c1",
    stepIndex: 0,
    state: "completed",
    output,
    ...more,
  }) as unknown as EveMessage["parts"][number];

/** A hub that answers in this order, and what the browser saved. */
function hubSays(...answers: (Response | Promise<Response>)[]) {
  const asked: [string, string, unknown][] = [];
  const saved: { name: string; href: string }[] = [];
  const blobs: Blob[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push([init.method ?? "GET", url, JSON.parse(String(init.body))]);
    return answers.shift() ?? Response.error();
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    blobs.push(blob as Blob);
    return "blob:it";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, href: this.href });
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return { asked, saved, blobs };
}
const no = (status: number, code: string) =>
  Response.json({ ok: false, code, error: "No." }, { status });
const DOWNLOAD = [
  "POST",
  "/eve/v1/hub/files",
  { path: "/workspace/out/report.xlsx", sha256 },
] as const;

it("only a file that was handed over has a card, once, as it was last", () => {
  const again = file({ size: 9, sha256: "b".repeat(64) });
  const other = file({ path: "/workspace/b.pdf", name: "b.pdf" });
  expect(filesIn([part(file()), part(other), part(again)])).toEqual([again, other]);
  for (const nothing of [
    part(undefined, { state: "failed" }),
    part(file(), { state: "running" }),
    part(file(), { name: "write_file" }),
    part({ ...file(), size: "12" }),
    part("report.xlsx"),
  ])
    expect(filesIn([nothing])).toEqual([]);
});

it.each([
  [1, "1 byte"],
  [900, "900 bytes"],
  [12_400, "12 KB"],
  [1024 * 1024 - 1, "1.0 MB"],
  [2_600_000, "2.5 MB"],
  [8 * 1024 * 1024, "8.0 MB"],
])("says the size of %i bytes as %s", async (size, words) => {
  const at = await draw(<FileCard file={file({ size })} />);
  expect(at.querySelector("h2")?.textContent).toBe("report.xlsx");
  expect(at.querySelector("p")?.textContent).toBe(words);
});

it("says how many pages or sheets it has, where the hub does", async () => {
  const says = async (more: object) => {
    const [given] = filesIn([part({ ...file(), ...more })]);
    const at = await draw(<FileCard file={given} />);
    return at.querySelector("p")?.textContent;
  };
  expect(await says({ pages: 1 })).toBe("1 page, 12 KB");
  expect(await says({ pages: 14 })).toBe("14 pages, 12 KB");
  expect(await says({ sheets: 2 })).toBe("2 sheets, 12 KB");
  expect(await says({ pages: "3" })).toBe("12 KB");
});

it("downloads the file under its name, and is pressed once while it is on its way", async () => {
  let answer = (_: Response) => {};
  const hub = hubSays(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const at = await draw(<FileCard file={file()} />);
  await press("button", "Download", at);
  expect(at.querySelector("button")?.textContent).toContain("Getting it…");
  await act(async () => at.querySelector("button")?.click());
  expect(hub.asked).toEqual([DOWNLOAD]);
  await act(async () => answer(new Response("the file")));
  await vi.waitFor(() => expect(hub.saved).toEqual([{ name: "report.xlsx", href: "blob:it" }]));
  expect(await hub.blobs[0]?.text()).toBe("the file");
  expect(named("button", "Download", at)).toBeDefined();
  expect(at.querySelector("[role=alert]")).toBeNull();
});

it.each([
  ["file_changed", 409, "This file has changed since. Ask your agent for it again."],
  ["file_refused", 403, "This file has changed since. Ask your agent for it again."],
  ["file_gone", 404, "This file is no longer on the cloud computer. Ask your agent for it again."],
  ["file_too_large", 413, "This file is over 8 MB now, too large to download."],
  ["computer_unreachable", 503, "Cannot reach the cloud computer. Try again."],
  ["toString", 500, "Could not download it. Try again."],
])("says why there is no download: %s", async (code, status, words) => {
  const hub = hubSays(no(status, code));
  const at = await draw(<FileCard file={file()} />);
  await press("button", "Download", at);
  await vi.waitFor(() => expect(at.querySelector("[role=alert]")?.textContent).toBe(words));
  expect(hub.saved).toEqual([]);
  expect(named("button", "Download", at)).toBeDefined();
});

it("wakes a sleeping computer only when told to, and then downloads", async () => {
  const hub = hubSays(no(409, "computer_asleep"), Response.json({ ok: true }), new Response("it"));
  const at = await draw(<FileCard file={file()} />);
  await press("button", "Download", at);
  await vi.waitFor(() => expect(at.textContent).toContain("The cloud computer is asleep."));
  expect(hub.asked).toEqual([DOWNLOAD]);
  await press("button", "Wake it and download", at);
  await vi.waitFor(() => expect(hub.saved).toHaveLength(1));
  expect(hub.asked).toEqual([DOWNLOAD, ["PUT", "/eve/v1/hub/computer", { on: true }], DOWNLOAD]);
  expect(at.textContent).not.toContain("asleep");
});

it("says that it could not be woken", async () => {
  const hub = hubSays(no(409, "computer_asleep"), no(503, "browser_unavailable"));
  const at = await draw(<FileCard file={file()} />);
  await press("button", "Download", at);
  await vi.waitFor(() => expect(named("button", "Wake it and download", at)).toBeDefined());
  await press("button", "Wake it and download", at);
  await vi.waitFor(() =>
    expect(at.querySelector("[role=alert]")?.textContent).toBe(
      "Cannot reach the cloud computer. Try again.",
    ),
  );
  expect(hub.saved).toEqual([]);
});
