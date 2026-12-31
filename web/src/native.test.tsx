// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { actNative } from "./native.ts";

beforeEach(() => {
  document.body.innerHTML = `
    <h1>Inbox</h1>
    <article class="selectable"><p id="one">First words</p></article>
    <article class="selectable"><p id="two">Other words</p></article>
    <textarea></textarea>
    <a id="in" href="/inbox">Inbox</a>
    <a id="out" href="https://example.com/">Out</a>`;
  onTestFinished(actNative());
  getSelection()?.removeAllRanges();
});
const el = (selector: string) => document.querySelector<HTMLElement>(selector) as HTMLElement;
/** Whether the browser would still do its own part. */
const goesOn = (on: EventTarget, event: Event) => on.dispatchEvent(event);
const drag = (kind: string, types: string[]) =>
  Object.assign(new Event(kind, { bubbles: true, cancelable: true }), {
    dataTransfer: { types, dropEffect: "copy" },
  });

describe("a window of a Mac app", () => {
  it("does not zoom by a pinch, and still scrolls", () => {
    const wheel = (ctrlKey: boolean) =>
      Object.assign(new Event("wheel", { bubbles: true, cancelable: true }), { ctrlKey });
    expect(goesOn(el("h1"), wheel(true))).toBe(false);
    expect(goesOn(el("h1"), wheel(false))).toBe(true);
  });

  it("does not open what is dropped on it, but words can land in a field", () => {
    expect(goesOn(el("h1"), drag("drop", ["Files"]))).toBe(false);
    expect(goesOn(el("textarea"), drag("drop", ["Files"]))).toBe(false);
    expect(goesOn(el("h1"), drag("dragover", ["text/uri-list"]))).toBe(false);
    expect(goesOn(el("textarea"), drag("drop", ["text/plain"]))).toBe(true);
  });

  it("leaves a file to the part that takes it", () => {
    const over = drag("dragover", ["Files"]);
    el("h1").addEventListener("dragover", (event) => event.preventDefault(), { once: true });
    goesOn(el("h1"), over);
    expect((over as unknown as DragEvent).dataTransfer?.dropEffect).toBe("copy");
  });

  it("takes one message with ⌘A, or nothing, and leaves a field its own", () => {
    const all = () =>
      new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true, cancelable: true });
    expect(goesOn(document.body, all())).toBe(false);
    expect(getSelection()?.rangeCount).toBe(0);
    getSelection()?.collapse(el("#one").firstChild, 2);
    goesOn(document.body, all());
    expect(getSelection()?.toString().trim()).toBe("First words");
    expect(goesOn(el("textarea"), all())).toBe(true);
  });

  it("lets a selection go with a press elsewhere", () => {
    getSelection()?.selectAllChildren(el("#one"));
    el("#two").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(getSelection()?.toString()).toBe("First words");
    el("h1").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(getSelection()?.toString()).toBe("");
  });

  it("goes to a page of its own with a key held as without, never to a new window", () => {
    const plain = vi.fn((event: MouseEvent) => {
      event.preventDefault();
      return event.metaKey;
    });
    el("#in").addEventListener("click", plain);
    const held = () =>
      new MouseEvent("click", { metaKey: true, bubbles: true, cancelable: true, button: 0 });
    expect(goesOn(el("#in"), held())).toBe(false);
    expect(plain).toHaveBeenCalledTimes(1);
    expect(plain).toHaveReturnedWith(false);
    const middle = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
    expect(goesOn(el("#in"), middle)).toBe(false);
    // Another site opens in the person's own browser, as the Mac app has it.
    expect(goesOn(el("#out"), held())).toBe(true);
  });

  it("knows when another window is in front", () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    onTestFinished(() => focus.mockRestore());
    dispatchEvent(new Event("blur"));
    expect(document.documentElement.hasAttribute("data-behind")).toBe(true);
    focus.mockReturnValue(true);
    dispatchEvent(new Event("focus"));
    expect(document.documentElement.hasAttribute("data-behind")).toBe(false);
  });
});

it("its words are not caught in a selection, but for those one would copy", () => {
  const css = readFileSync("src/styles/tokens.css", "utf8");
  const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0];
  expect(css).toMatch(
    /\nbody \{\s+cursor: default;\s+-webkit-user-select: none;\s+user-select: none;/,
  );
  expect(css).toMatch(
    /\.selectable\n\) \{\s+cursor: text;\s+-webkit-user-select: text;\s+user-select: text;/,
  );
  expect(rule(":is(a, img)")).toContain("-webkit-user-drag: none");
  expect(rule("html")).toContain("overscroll-behavior: none");
});
