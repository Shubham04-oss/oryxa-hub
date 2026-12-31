import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, mock, test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  defaultShortcut,
  isShortcut,
  listen,
  newChatScript,
  type Shortcut,
  shortcutNow,
  shortcuts,
  tells,
  trayMenu,
} from "./tray.ts";

describe("the menu bar's item", () => {
  const act = { open: mock.fn(), newChat: mock.fn(), workspace: mock.fn(), settings: mock.fn() };

  test("says how the app is doing, on a line that can't be pressed", () => {
    for (const [state, says] of [
      ["ready", "Oryxa Hub — Ready"],
      ["working", "Oryxa Hub — Working"],
      ["waiting", "Oryxa Hub — Needs your answer"],
      ["connecting", "Oryxa Hub — Reconnecting"],
      ["signed_out", "Oryxa Hub — Signed out"],
    ] as const)
      assert.deepEqual(trayMenu(state, act)[0], { label: says, enabled: false });
  });

  test("does what each line says", () => {
    const lines = trayMenu("ready", act).filter(({ type }) => type !== "separator");
    assert.deepEqual(
      lines.slice(1).map(({ label }) => label),
      ["Open Oryxa Hub", "New chat", "Open workspace", "Settings", "Quit Oryxa Hub"],
    );
    for (const { click } of lines) (click as (() => void) | undefined)?.();
    assert.deepEqual(
      Object.values(act).map(({ mock }) => mock.callCount()),
      [1, 1, 1, 1],
    );
    assert.equal(lines.at(-1)?.role, "quit");
  });
});

test("the app tells them only what the web app's own notifications can't", () => {
  const closed = { open: false, focused: false };
  const behind = { open: true, focused: false };
  const front = { open: true, focused: true };
  for (const kind of ["done", "question", "reminder"] as const)
    assert.deepEqual(
      [closed, behind, front].map((window) => tells(kind, window)),
      [true, false, false],
      kind,
    );
  // The app's own sheet, which the web app knows nothing of.
  assert.deepEqual(
    [closed, behind, front].map((window) => tells("attention", window)),
    [true, true, false],
  );
});

describe("the shortcut from any app", () => {
  /** A Mac where other apps hold `held`. */
  const keysOf = (held: string[] = []) => {
    const on = new Map<string, () => void>();
    return {
      on,
      register: (keys: string, act: () => void) => !held.includes(keys) && !!on.set(keys, act),
      unregisterAll: () => on.clear(),
      isRegistered: (keys: string) => on.has(keys),
    };
  };

  test("is only ever one from the list, and none of those is macOS's or Raycast's own", () => {
    assert.ok(isShortcut(defaultShortcut));
    for (const value of [
      ...["CommandOrControl+Space", "Command+Space", "Alt+Space", "CommandOrControl+Alt+Space"],
      ...["CommandOrControl+Option+Space", "Control+Space", "Control+Alt+Space"],
      ...["CommandOrControl+Q", "off", "", "toString", "__proto__", undefined, null, ["Off"]],
    ])
      assert.equal(isShortcut(value), false, String(value));
  });

  test("takes the place of the last one, and Off is none", () => {
    const keys = keysOf();
    const act = mock.fn();
    for (const value of Object.keys(shortcuts) as Shortcut[]) {
      listen(keys, value, act);
      assert.deepEqual([...keys.on.keys()], value === "Off" ? [] : [value]);
      const now = shortcutNow(keys, value);
      assert.deepEqual([now.value, now.taken], [value, false]);
    }
    listen(keys, defaultShortcut, act);
    keys.on.get(defaultShortcut)?.();
    assert.equal(act.mock.callCount(), 1);
  });

  test("says so when another app holds it, and never throws", () => {
    const keys = keysOf([defaultShortcut]);
    listen(keys, defaultShortcut, () => {});
    const now = shortcutNow(keys, defaultShortcut);
    assert.equal(now.taken, true);
    assert.deepEqual(now.choices[0], { value: "Alt+Shift+Space", name: "⌥⇧Space" });
  });
});

describe("quick ask, in the web app's page", () => {
  const origin = "https://hub.example.com";
  /** A page at `path`, whose new chat has its box once `ready`. Opening one gives it the box. */
  function run(path: string, { ready = false, opened = false, at = origin } = {}) {
    const page = { path, ready, focused: 0, went: [] as unknown[] };
    const later: (() => void)[] = [];
    const go = () =>
      runInNewContext(newChatScript(origin, opened), {
        location: {
          origin: at,
          get pathname() {
            return page.path;
          },
        },
        document: { querySelector: () => (page.ready ? { focus: () => page.focused++ } : null) },
        CustomEvent: class {
          type: string;
          detail: unknown;
          constructor(type: string, { detail }: { detail: unknown }) {
            this.type = type;
            this.detail = detail;
          }
        },
        dispatchEvent: ({ type, detail }: { type: string; detail: unknown }) =>
          page.went.push([type, detail]),
        setTimeout: (act: () => void) => later.push(act),
      });
    const tick = () => later.shift()?.();
    return { page, go, tick, later };
  }

  test("puts the cursor in the box of an empty new chat, keeping what is typed there", () => {
    const { page, go } = run("/chat/new-1", { ready: true });
    go();
    assert.deepEqual([page.went, page.focused], [[], 1]);
  });

  test("opens a new chat from anywhere else, Settings over an empty chat included", () => {
    for (const [path, ready] of [
      ["/chat/old", false],
      ["/settings", true],
    ] as const) {
      const { page, go, tick } = run(path, { ready });
      go();
      assert.deepEqual([page.went, page.focused], [[["oryxa-hub:navigate", "/"]], 0]);
      Object.assign(page, { path: "/chat/new-2", ready: true });
      tick();
      assert.equal(page.focused, 1);
    }
  });

  test("waits for the page of a window it opened, and not forever", () => {
    const { page, go, tick, later } = run("/", { opened: true });
    go();
    assert.deepEqual(page.went, [], "that window opens on a new chat by itself");
    for (let n = 0; n < 500; n++) tick();
    assert.equal(later.length, 0);
    assert.equal(page.focused, 0);
  });

  test("does nothing in a page that isn't the web app", () => {
    const { page, go } = run("/chat/new-1", { ready: true, at: "null" });
    assert.throws(go, /not the web app/);
    assert.equal(page.focused, 0);
  });

  test("looks for what the web app draws", () => {
    const of = (file: string) =>
      readFileSync(new URL(`../../web/src/${file}`, import.meta.url), "utf8");
    assert.match(of("pages/chat.tsx"), /className="chat"\s+data-new=\{isNew/);
    assert.match(of("composer.tsx"), /className="composer"[\s\S]*<textarea/);
    assert.match(of("router.tsx"), /path: "\/chat\/\$id"/);
  });
});
