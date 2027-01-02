// @vitest-environment happy-dom
// Where the cursor is, in the whole app: in the message box whenever a person would expect to type, and never
// taken from where they are. What only a real browser shows is in visual/box.check.ts.
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { oldNewChat } from "../visual/old-mac.ts";
import { MAIN } from "../visual/world.ts";
import { openAppPath } from "./router.tsx";
import { forStand, open, settled } from "./stand-kit.tsx";
import { named, press, type } from "./test-kit.tsx";

const stand = forStand();

const box = () => document.querySelector<HTMLTextAreaElement>(".box textarea");
const has = () => document.activeElement;
/** Something else that can have the keyboard. */
const other = () => named("button", "Hide the sidebar") ?? named("button", "Show the sidebar");
const NEW = /^\/chat\/[0-9a-f-]{36}\?/;
const tell = (kind: string, detail?: unknown) =>
  act(async () => void dispatchEvent(new CustomEvent(`oryxa-hub:${kind}`, { detail })));
const keys = (key: string, on: Partial<KeyboardEventInit> = { metaKey: true }) =>
  act(async () => {
    const press = new KeyboardEvent("keydown", { key, ...on, bubbles: true, cancelable: true });
    (has() ?? document.body).dispatchEvent(press);
  });
/** Somebody who goes about with the keys is on this. */
const on = (el?: HTMLElement | null) => act(async () => el?.focus());

describe("the cursor is in the message box", () => {
  it.each(["/", `/chat/${MAIN}`, "/chat/notes", "/shared/launch"])("as %s opens", async (path) => {
    await open(path);
    expect(has()).toBe(box());
  });

  it("after what was typed there before, when another tab was open meanwhile", async () => {
    localStorage.setItem("oryxa.tabs:p1", JSON.stringify([{ id: "notes" }]));
    const app = await open(`/chat/${MAIN}`);
    await type(box() as HTMLTextAreaElement, "Move lunch");
    await keys("2");
    await settled();
    expect([app.where(), has()]).toEqual(["/chat/notes", box()]);
    await keys("1");
    await settled();
    expect([app.where(), has()]).toEqual([`/chat/${MAIN}`, box()]);
    expect([box()?.value, box()?.selectionStart]).toEqual(["Move lunch", 10]);
  });

  it.each([
    ["⌘T", () => keys("t")],
    ["the Mac app’s New Tab", () => tell("tab", "new")],
  ])("of a new chat, which opens without a word from the hub: %s", async (_, begins) => {
    const app = await open(`/chat/${MAIN}`);
    // Whatever has the keyboard, they asked for it.
    await on(other());
    // Nobody waits for the hub to say that it knows nothing of a chat that was made here.
    stand.down = ["GET hub/conversations/"];
    await begins();
    await settled();
    expect(app.where()).toMatch(NEW);
    expect(has()).toBe(box());
    // Asked for once more, it is the same one, as nothing was said in it.
    const where = app.where();
    await on(other());
    await begins();
    await settled();
    expect([app.where(), has()]).toEqual([where, box()]);
  });

  it.each(["/chat/notes", `/chat/${MAIN}`, "/inbox", "/shared/launch", "/settings?tab=you"])(
    "of the main chat by the Mac app’s New Chat, from %s",
    async (path) => {
      const app = await open(path);
      await on(other() ?? document.querySelector<HTMLElement>(".settings button"));
      await tell("new-chat");
      await settled();
      expect([app.where(), has()]).toEqual([`/chat/${MAIN}`, box()]);
    },
  );

  it("once a message is sent by its button", async () => {
    await open(`/chat/${MAIN}`);
    await type(box() as HTMLTextAreaElement, "Move lunch.");
    await on(named("button", "Send"));
    await press("button", "Send");
    expect(has()).toBe(box());
  });

  it("but not taken from the field of a tool, or from what the keys brought somebody to", async () => {
    await open(`/chat/${MAIN}`);
    const row = [...document.querySelectorAll<HTMLElement>(".side-row")].find((one) =>
      one.textContent?.includes("Juno"),
    );
    await on(row);
    await act(async () => row?.click());
    await settled();
    expect(document.querySelector("[role=tab][aria-selected=true]")?.textContent).toBeTruthy();
    expect(has()).toBe(row);
  });
});

describe("the Mac app", () => {
  it("is told that this page hears New Chat, for as long as it does", async () => {
    await open("/");
    expect(document.documentElement.dataset.newChat).toBe("yes");
  });

  /** As the app runs it, in the page that is drawn. */
  const runs = async (app: Awaited<ReturnType<typeof open>>, script: string) => {
    const goes = (event: Event) => openAppPath((event as CustomEvent).detail, app.history);
    addEventListener("oryxa-hub:navigate", goes);
    const location = {
      origin: "https://hub.example.com",
      get pathname() {
        return app.history.location.pathname;
      },
    };
    // happy-dom knows no `:enabled`, which every browser does.
    const find = document.querySelector.bind(document);
    const known = (what: string) => find(what.replace(":enabled", ":not(:disabled)"));
    const knows = vi.spyOn(document, "querySelector").mockImplementation(known);
    await act(async () => {
      new Function("location", script)(location);
      await new Promise((done) => setTimeout(done, 150));
    });
    removeEventListener("oryxa-hub:navigate", goes);
    knows.mockRestore();
  };

  it.each(["/inbox", "/shared/launch", "/settings?tab=you"])(
    "before 0.7.0 opens a new chat from %s, with the cursor in its box",
    async (path) => {
      const app = await open(path);
      await on(document.querySelector<HTMLElement>(".side-page, .settings button"));
      await runs(app, oldNewChat("https://hub.example.com"));
      expect(app.where()).toBe(`/chat/${MAIN}?start=true`);
      expect(has()).toBe(box());
    },
  );

  it("before 0.7.0 keeps an empty new chat, and finds the box of one that it opened a window for", async () => {
    const app = await open(`/chat/${MAIN}`);
    await keys("t");
    await settled();
    const where = app.where();
    await on(other());
    await runs(app, oldNewChat("https://hub.example.com"));
    expect([app.where(), has()]).toEqual([where, box()]);
    await on(other());
    await runs(app, oldNewChat("https://hub.example.com", true));
    expect([app.where(), has()]).toEqual([where, box()]);
  });
});
