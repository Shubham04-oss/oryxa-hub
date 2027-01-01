// @vitest-environment happy-dom
// Whose picture stands beside a notification. How it is painted a browser alone can say (web/visual).
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentsProvider } from "./agents.tsx";
import { useNoticePictures } from "./notice-picture.tsx";
import { notify, turn } from "./notify.ts";
import { draw } from "./test-kit.tsx";

const agent = (id: string, name: string, kind = "specialist") => ({
  ...{ id, name, kind, job: "", instructions: "", permission: "ask", state: "idle" },
});
/** What was painted, by the file of its picture; "drawing" for one without. */
let painted: string[];

beforeEach(() => {
  painted = [];
  vi.stubGlobal("fetch", async () =>
    Response.json({ agents: [agent("a1", "Atlas", "main"), agent("a5", "Mila")] }),
  );
  const drawImage = (image: HTMLImageElement) =>
    painted.push(/([\w-]+)\.webp/.exec(image.src)?.[1] ?? "drawing");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AA==");
  vi.spyOn(HTMLImageElement.prototype, "decode").mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Page() {
  useNoticePictures();
  return null;
}
const open = () =>
  draw(
    <AgentsProvider>
      <Page />
    </AgentsProvider>,
  );
/** As the Mac app asks. */
const ask = (kind: string, agent: string | null) =>
  act(
    () =>
      new Promise<string | undefined>((done) => {
        const detail = { kind, agent, done };
        if (!dispatchEvent(new CustomEvent("oryxa-hub:notice-picture", { detail }))) done("taken");
      }),
  );

it("is the agent's stamp in its own pose, or our drawing for a reminder", async () => {
  await open();
  for (const [kind, agent, ...pictures] of [
    ["attention", null, "drawing", "0-waiting"],
    ["question", "a5", "drawing", "1-waiting"],
    ["done", "a5", "drawing", "1-idle"],
    ["reminder", null, "drawing"],
  ] as const) {
    painted = [];
    expect(await ask(kind, agent)).toBe("data:image/png;base64,AA==");
    expect([kind, ...painted]).toEqual([kind, ...pictures]);
  }
  // Nothing of it stays on the page.
  expect(document.querySelector(".stamp")).toBeNull();
});

it("is none for an agent that is not known here, or that can't be painted", async () => {
  await open();
  expect(await ask("done", "gone")).toBeUndefined();
  vi.spyOn(HTMLImageElement.prototype, "decode").mockRejectedValue(new Error("no picture"));
  expect(await ask("done", "a5")).toBeUndefined();
  expect(document.querySelector(".stamp")).toBeNull();
});

it("is on the page's own notifications too, by the name that the hub gives", async () => {
  const shown: unknown[] = [];
  class Shown {
    static permission = "granted";
    static requestPermission = async () => "granted";
    constructor(title: string, { icon }: { icon?: string }) {
      shown.push([title, icon]);
    }
  }
  vi.stubGlobal("Notification", Shown);
  await turn("u1", "needs-yes", true);
  await open();
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url.endsWith("/auth/me")
        ? { person: "u1", email: null, organization: { name: "" }, role: "member" }
        : { profile: { name: "", timeZone: "UTC" } },
    ),
  );
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  painted = [];
  await act(async () => {
    notify({ kind: "needs-yes", title: "Mila needs your yes", path: "/c", id: "1", agent: "Mila" });
    await vi.waitFor(() => expect(shown).toHaveLength(1));
  });
  expect(shown).toEqual([["Mila needs your yes", "data:image/png;base64,AA=="]]);
  expect(painted).toEqual(["drawing", "1-waiting"]);
  localStorage.clear();
});
