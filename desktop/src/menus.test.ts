import assert from "node:assert/strict";
import { describe, type Mock, mock, test } from "node:test";
import type { MenuItemConstructorOptions } from "electron";
import {
  allowsMenu,
  appMenu,
  hasTextMenu,
  type MenuActs,
  menuPoint,
  nameOfAllows,
  pageMenu,
} from "./menus.ts";

const press = ({ click }: MenuItemConstructorOptions) => (click as (() => void) | undefined)?.();

test("the choice for a person's own tools is three lines, with the one they have marked", () => {
  const pick = mock.fn();
  const lines = allowsMenu("read", pick);
  assert.deepEqual(
    lines.map(({ type, label, checked }) => [type, label, checked]),
    [
      ["radio", "Ask every time", false],
      ["radio", "Allow read-only", true],
      ["radio", "Allow all", false],
    ],
  );
  lines.forEach(press);
  assert.deepEqual(
    pick.mock.calls.map(({ arguments: [allows] }) => allows),
    ["ask", "read", "all"],
  );
  assert.equal(nameOfAllows("read"), "Allow read-only");
});

describe("the menu bar", () => {
  const act = Object.fromEntries(
    [
      ...["newChat", "home", "inbox", "settings", "search", "address", "sidebar", "tab"],
      ...["closeTab", "closeWindow", "reload"],
    ].map((name) => [name, mock.fn()]),
  ) as unknown as { [name in keyof MenuActs]: Mock<MenuActs[name]> };
  const menu = appMenu("Oryxa Hub", act);
  const lines = menu.flatMap(({ submenu }) => (submenu ?? []) as MenuItemConstructorOptions[]);

  test("has the menus of a Mac app, in their order", () => {
    assert.deepEqual(
      menu.map(({ label, role }) => label ?? role),
      ["Oryxa Hub", "File", "editMenu", "View", "Go", "window", "help"],
    );
    const roles = lines.flatMap(({ role }) => role ?? []);
    for (const role of ["about", "services", "hide", "hideOthers", "unhide", "quit", "minimize"])
      assert.ok(roles.includes(role as never), role);
  });

  test("does what each line says, by the keys a Mac user knows", () => {
    for (const [label, keys, name, ...args] of [
      ["Main Chat", "Cmd+N", "newChat"],
      ["Search…", "Cmd+K", "search"],
      ["Home", "Shift+Cmd+H", "home"],
      ["Inbox", "Shift+Cmd+I", "inbox"],
      ["Settings…", "Cmd+,", "settings"],
      ["Close Tab", "Cmd+W", "closeTab"],
      ["Close Window", "Shift+Cmd+W", "closeWindow"],
      ["Show or Hide Sidebar", "Ctrl+Cmd+S", "sidebar"],
      ["Open Location…", "Cmd+L", "address"],
      ["Reload", "Cmd+R", "reload"],
      ["Tab 1", "Cmd+1", "tab", 1],
      ["Tab 9", "Cmd+9", "tab", 9],
      ["Show Next Tab", "Shift+Cmd+]", "tab", "next"],
      ["Show Previous Tab", "Shift+Cmd+[", "tab", "previous"],
      // No lines of their own: the web app says ⌘T, and hears neither from the Browser's page.
      ["New Tab", "Cmd+T", "tab", "new"],
      ["Next Tab", "Ctrl+Tab", "tab", "next"],
      ["Previous Tab", "Ctrl+Shift+Tab", "tab", "previous"],
    ] as const) {
      const line = lines.find((one) => one.label === label);
      assert.equal(line?.accelerator, keys, label);
      act[name].mock.resetCalls();
      press(line ?? {});
      assert.deepEqual(
        act[name].mock.calls.map(({ arguments: given }) => given),
        [args],
        label,
      );
    }
  });

  test("shows none of the lines that are there for their keys alone", () => {
    const hidden = lines.flatMap(({ label, visible }) => (visible === false && label) || []);
    const nine = Array.from({ length: 9 }, (_, i) => `Tab ${i + 1}`);
    assert.deepEqual(hidden, ["New Tab", "Previous Tab", "Next Tab", ...nine]);
  });

  test("gives no key to two lines", () => {
    const keys = lines.flatMap(({ accelerator }) => accelerator ?? []);
    assert.equal(new Set(keys).size, keys.length);
  });

  test("has a way into the page's code only while the app is built", () => {
    const has = (inside: boolean) =>
      JSON.stringify(appMenu("x", act, inside)).includes("toggleDevTools");
    assert.deepEqual([has(false), has(true)], [false, true]);
  });
});

describe("a menu that the page asks for", () => {
  test("is lines of words, whose id comes back", () => {
    const picked: string[] = [];
    const menu = pageMenu(
      [
        { id: "open", label: "Open R&D" },
        { separator: true },
        { id: "stop", label: "Stop", off: true, danger: true },
      ],
      (id) => picked.push(id),
    );
    const [open, line, stop] = menu;
    assert.deepEqual([open?.label, open?.enabled], ["Open R&&D", true]);
    assert.deepEqual(line, { type: "separator" });
    assert.deepEqual([stop?.label, stop?.enabled], ["Stop", false]);
    press(open ?? {});
    assert.deepEqual(picked, ["open"]);
  });

  test("is nothing more, whatever else the page says of a line", () => {
    const [line] = pageMenu(
      [
        {
          ...{ id: "x", label: "Quit", role: "quit", accelerator: "Cmd+Q", type: "checkbox" },
          ...{ icon: "/etc/passwd", submenu: [{ role: "quit" }], click: "x", visible: false },
        },
      ],
      () => {},
    );
    assert.deepEqual(Object.keys(line ?? {}).sort(), ["click", "enabled", "label"]);
  });

  test("is refused when it is no menu", () => {
    const fine = { id: "a", label: "A" };
    for (const items of [
      ...[undefined, null, "x", 7, {}, [], [null], ["x"], [[]], [{}], [{ separator: "yes" }]],
      ...[[{ id: "a" }], [{ label: "A" }], [{ id: 1, label: "A" }], [{ id: "a", label: " " }]],
      ...[[{ id: "", label: "A" }], [{ id: "a", label: "A\nB" }], [{ id: "a", label: "\u0000" }]],
      ...[[{ id: "a", label: "x".repeat(201) }], [fine, { id: "x".repeat(201), label: "B" }]],
      Array.from({ length: 61 }, () => fine),
    ])
      assert.throws(() => pageMenu(items, () => {}), /not a menu/, JSON.stringify(items));
  });

  test("shows where the page says, or at the pointer", () => {
    assert.deepEqual(menuPoint({ x: 10.4, y: 0 }), { x: 10, y: 0 });
    assert.deepEqual(menuPoint({ x: 800, y: 100 }, 1.25), { x: 1000, y: 125 }, "zoomed in");
    for (const at of [undefined, null, {}, { x: 1 }, { x: -1, y: 1 }, { x: "1", y: 1 }, "x"])
      assert.equal(menuPoint(at), undefined, JSON.stringify(at));
    for (const n of [Number.NaN, Number.POSITIVE_INFINITY, 1e9])
      assert.equal(menuPoint({ x: n, y: 1 }), undefined, String(n));
  });
});

test("a right click has the Mac's menu on words, in a field and on a link to elsewhere", () => {
  const hub = "https://hub.example.com";
  const plain = { isEditable: false, selectionText: "", linkURL: "" };
  assert.equal(hasTextMenu(plain, hub), false);
  assert.equal(hasTextMenu({ ...plain, selectionText: " \n" }, hub), false);
  assert.equal(hasTextMenu({ ...plain, linkURL: `${hub}/inbox` }, hub), false);
  assert.equal(hasTextMenu({ ...plain, linkURL: "javascript:void 0" }, hub), false);
  assert.equal(hasTextMenu({ ...plain, isEditable: true }, hub), true);
  assert.equal(hasTextMenu({ ...plain, selectionText: "words" }, hub), true);
  assert.equal(hasTextMenu({ ...plain, linkURL: "https://example.com/" }, hub), true);
});
