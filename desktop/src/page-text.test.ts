import assert from "node:assert/strict";
import { test } from "node:test";
import { type AxNode, filledIn, isDots, pageText, things } from "./page-text.ts";

type Tree = [role: string, name?: string, more?: Partial<Ax> | Tree[], children?: Tree[]];
type Ax = { value: unknown; ignored: boolean } & Record<string, unknown>;

/** Chromium's flat list of nodes, from a tree that reads as the page does. */
function nodes(...top: Tree[]): AxNode[] {
  const all: AxNode[] = [];
  const add = ([role, name = "", more = {}, children = []]: Tree): string => {
    const [is, inside] = Array.isArray(more) ? [{}, more] : [more, children];
    const { value, ignored = false, ...properties } = is as Ax;
    const nodeId = String(all.length + 1);
    const node: AxNode = {
      nodeId,
      ignored,
      backendDOMNodeId: Number(nodeId),
      role: { value: role },
      name: { value: name },
      ...(value !== undefined && { value: { value } }),
      properties: Object.entries(properties).map(([name, value]) => ({ name, value: { value } })),
    };
    all.push(node);
    node.childIds = inside.map(add);
    return nodeId;
  };
  add(["RootWebArea", "Shop", top]);
  return all;
}
const words = (text: string): Tree => ["StaticText", text, [["InlineTextBox", text]]];

test("a page reads as its things, by role and name, and its words", () => {
  const page = nodes(
    ["none", "", { ignored: true }, [["navigation", "", [["link", "Docs", [words("Docs")]]]]]],
    ["heading", "Our prices", { level: 1 }, [words("Our "), ["emphasis", "", [words("prices")]]]],
    ["paragraph", "", [words("One price for "), words("the whole"), words(" team.")]],
    ["button", "Add to basket", { disabled: true }, [words("Add to basket")]],
    ["checkbox", "I agree", { checked: "true" }],
    ["textbox", "Search", { value: "crm" }, [["generic", "", [words("crm")]]]],
    ["image", ""],
    ["list", "", [["listitem", "", { level: 1 }, [["ListMarker", "• "], words("One")]]]],
  );
  assert.equal(
    pageText(page).text,
    [
      "- navigation:",
      '  - link "Docs"',
      '- heading "Our prices" [level=1]',
      "- paragraph: One price for the whole team.",
      '- button "Add to basket" [disabled]',
      '- checkbox "I agree" [checked]',
      '- textbox "Search": crm',
      "- list:",
      "  - listitem: One",
    ].join("\n"),
  );
});

test("a list to choose from says its choices, and which one is taken", () => {
  const page = nodes([
    "combobox",
    "Size",
    { value: "Small", expanded: false },
    [
      [
        "MenuListPopup",
        "",
        [
          ["option", "Small", { selected: true }],
          ["option", "Large"],
        ],
      ],
    ],
  ]);
  assert.equal(
    pageText(page).text,
    '- combobox "Size": Small\n  - option "Small" [selected]\n  - option "Large"',
  );
});

test("words that differ from a thing's name are not lost", () => {
  const page = nodes(["link", "Read about pricing", [words("More")]], ["button", ""]);
  assert.equal(pageText(page).text, '- link "Read about pricing": More\n- button ""');
});

test("a long page is cut, and says so", () => {
  const long = pageText(nodes(words("a".repeat(60_000))));
  assert.equal(long.text.length, 50_000);
  assert.equal(long.truncated, true);
  assert.equal(pageText(nodes(words("short"))).truncated, false);
});

test("a thing is found by its role and its whole name, in the page's order", () => {
  const page = nodes(
    ["group", "", [["button", "Add"]]],
    ["button", "Add to basket"],
    ["button", " Add "],
    ["link", "Add"],
    ["button", "Add", { ignored: true }],
  );
  const found = things(page, "button", "Add");
  assert.deepEqual(
    found.map(({ backendDOMNodeId }) => backendDOMNodeId),
    [3, 5],
  );
  assert.deepEqual(things(page, "button", "add"), []);
});

test("a filled-in password shows, wherever on the page it is", () => {
  const filled = (value: string) => filledIn(nodes(["textbox", "Password", { value }]));
  assert.deepEqual(filled("••••").map(isDots), [true]);
  assert.deepEqual(filled("• milk").map(isDots), [false]);
  assert.deepEqual(filled(""), []);
});

test("a date or a time is a box to type in, without its parts", () => {
  const parts: Tree[] = [["spinbutton", "Month"], words("/"), ["spinbutton", "Day"]];
  const page = nodes(["Date", "Day", { value: "2026-01-31" }, parts], ["DateTime", "Month", parts]);
  assert.equal(pageText(page).text, '- textbox "Day": 2026-01-31\n- textbox "Month"');
  assert.equal(things(page, "textbox", "Day").length, 1);
});
