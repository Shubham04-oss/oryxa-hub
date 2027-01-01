// @vitest-environment happy-dom
// Who and what is named with an "@", the list that it opens in the message box, and the stamp in its place.
import { act, useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentView } from "./agents.tsx";
import { asSent, CitedWords, type Named, namedIn } from "./cited.tsx";
import { Composer } from "./composer.tsx";
import { APP_IDS, appName } from "./data/connections.ts";
import { draw } from "./test-kit.tsx";

const agent = (name: string): Named => ({
  ...{ id: name, name, line: "" },
  agent: {
    id: name,
    name,
    job: "",
    character: "juno",
    main: false,
    off: false,
  } as unknown as AgentView,
});
const ALL: readonly Named[] = [
  ...[agent("Juno"), agent("Mila"), agent("Mila Two"), agent("C++ (old)")],
  ...APP_IDS.map((app) => ({ id: app, name: appName(app), line: "", app })),
];

describe("who and what is named", () => {
  it.each([
    ["ask @juno and @Mila’s copy, then @gmail.", ["Juno", "Mila", "Gmail"]],
    ["@Mila Two, not @\u00a0Mila", ["Mila Two", "Mila"]],
    ["(@google calendar) and @C++ (old)", ["Google Calendar", "C++ (old)"]],
    // Nobody without the "@", and none of a word, an address or a path.
    ["Juno, gmail, @junos, @juno_2, a@juno", []],
    ["juno@gmail.com, @gmail.com, https://x.example/@juno, @juno/x, @juno-like", []],
  ])("in “%s”", (text, all) => expect(namedIn(text, ALL).map(({ of }) => of.name)).toEqual(all));

  it("of a very long text only its beginning is read", () => {
    const far = `${"a @ ".repeat(250_000)}@juno`;
    const began = performance.now();
    expect(namedIn(far, ALL)).toEqual([]);
    expect(performance.now() - began).toBeLessThan(300);
  });

  it("has a stamp in place of its sign in what was sent, which is copied as it was", async () => {
    const text = "Ask Juno\nfor  the totals, @Gmail too.";
    const page = await draw(<CitedWords text={text} />);
    expect(page.textContent).toBe(text);
    expect([...page.querySelectorAll(".cited")].map((el) => el.children.length)).toEqual([3]);
    expect(page.querySelector(".cited-name")?.textContent).toBe("Gmail");
  });
});

type Its = { named?: readonly Named[]; onSend(): void; onDraft(draft: string): void };
function Box({ named = ALL, onSend, onDraft }: Its) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  return (
    <Composer
      {...{ box, draft, onSend, named }}
      {...{ hint: "", files: [], canStop: false, blocked: false }}
      onDraft={(now) => {
        setDraft(now);
        onDraft(now);
      }}
    />
  );
}

describe("in the message box", () => {
  /** Writes over what is picked, as a browser does: this page has no way of its own. */
  const put = (words: string) => {
    const field = document.activeElement as HTMLTextAreaElement;
    const { value, selectionStart: from, selectionEnd: end } = field;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    set?.call(field, value.slice(0, from) + words + value.slice(end));
    field.setSelectionRange(from + words.length, from + words.length);
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    return true;
  };
  beforeEach(() => {
    document.execCommand = (_does, _ui, words = "") => put(words);
  });

  async function open(named?: readonly Named[]) {
    const [onSend, onDraft] = [vi.fn(), vi.fn()];
    const page = await draw(<Box {...{ named, onSend, onDraft }} />);
    const field = page.querySelector("textarea") as HTMLTextAreaElement;
    field.focus();
    const key = (key: string) =>
      act(async () => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        if (field.dispatchEvent(event) && key.length === 1) put(key);
      });
    const type = async (text: string) => {
      for (const one of text) await key(one);
    };
    const over = () => [...page.querySelectorAll(".cited-name")].map((el) => el.textContent);
    const list = () =>
      [...document.querySelectorAll("[role=option] .menu-name")].map(
        (el) => el.firstChild?.textContent,
      );
    return { field, type, key, over, list, onSend, onDraft };
  }

  it("Enter takes one of the list and sends nothing, and after Escape it sends", async () => {
    const { type, key, over, list, field, onSend } = await open();
    await type("Could @");
    expect(list()).toHaveLength(ALL.length);
    await type("mi");
    expect(list()).toEqual(["Mila", "Mila Two"]);
    await key("ArrowDown");
    expect(field.getAttribute("aria-activedescendant")).toBe(
      document.querySelector("[aria-selected=true]")?.id,
    );
    await key("Enter");
    expect(field.value).toBe("Could @\u00a0Mila Two ");
    expect(asSent(field.value)).toBe("Could @Mila Two ");
    expect([list(), over(), onSend.mock.calls]).toEqual([[], ["Mila Two"], []]);
    await type("and @ju");
    await key("Escape");
    expect(list()).toEqual([]);
    await key("Enter");
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("a name that is typed to its end is taken by what ends it", async () => {
    const { type, over, field } = await open();
    await type("@juno, @gmail and @google calendar?");
    expect(field.value).toBe("@\u00a0Juno, @\u00a0Gmail and @\u00a0Google Calendar?");
    expect(over()).toEqual(["Juno", "Gmail", "Google Calendar"]);
  });

  it("one Backspace takes a whole name, and the caret never stands under its stamp", async () => {
    const { type, key, over, field } = await open();
    await type("Ask @juno ");
    const at = (caret: number) =>
      act(async () => {
        field.setSelectionRange(caret, caret);
        field.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
      });
    const under = "Ask @".length;
    for (const [from, to] of [
      [under - 1, under + 1],
      [under + 1, under - 1],
    ]) {
      await at(from);
      await at(under);
      expect(field.selectionStart, `from ${from}`).toBe(to);
    }
    await at("Ask @ Juno".length);
    await key("Backspace");
    expect([field.value, over()]).toEqual(["Ask  ", []]);
  });

  it("opens no list in an address, for a name that nobody has, or where nobody can be named", async () => {
    const { type, list } = await open();
    await type("me@gm @nobody");
    expect(list()).toEqual([]);
    const other = await open([]);
    await other.type("@juno ");
    expect([other.list(), other.over(), other.field.value]).toEqual([[], [], "@juno "]);
  });
});
