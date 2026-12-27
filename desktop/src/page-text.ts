// A page as the agent reads it: Chromium's accessibility tree as lines, each a thing by its role and its
// name in quotes, as the cloud computer's browser gives it (vm/daemon/server.ts). The same tree finds the
// thing the agent names. Free of Electron, so it is tested without it.
import { MAX_CHARS } from "../../agent/lib/read-page.ts";

type Value = { value?: unknown };
/** A node of `Accessibility.getFullAXTree`, as far as this reads it. */
export type AxNode = {
  nodeId: string;
  ignored?: boolean;
  role?: Value;
  name?: Value;
  value?: Value;
  properties?: { name: string; value?: Value }[];
  childIds?: string[];
  backendDOMNodeId?: number;
};

/** Only shape or style: what is in them reads as if they were not there. */
const THROUGH = new Set([
  ...["RootWebArea", "none", "generic", "LabelText", "MenuListPopup", "LayoutTable"],
  ...["emphasis", "strong", "mark", "subscript", "superscript", "Abbr", "Ruby", "time"],
]);
const NOTHING = new Set(["InlineTextBox", "ListMarker", "LineBreak"]);
/** Shown even without a name: the page has one there to press or fill in. */
const TO_USE = new Set([
  ...["button", "checkbox", "combobox", "link", "menuitem", "option", "radio", "searchbox"],
  ...["slider", "spinbutton", "switch", "tab", "textbox"],
]);

const plain = (words: unknown) =>
  String(words ?? "")
    .replace(/\s+/g, " ")
    .trim();
/** Chromium's own names for the fields a date, a time or a colour goes in. */
const PICKS = new Set(["Date", "DateTime", "InputTime", "ColorWell"]);
const roleOf = ({ role }: AxNode) => {
  const is = String(role?.value ?? "");
  return PICKS.has(is) ? "textbox" : is;
};

/** What is true of it now, as `[checked] [level=2]`. */
function states({ properties = [] }: AxNode): string {
  const is = new Map(properties.map(({ name, value }) => [name, value?.value]));
  const said = ["checked", "pressed", "selected", "expanded", "disabled"].flatMap((name) => {
    const value = is.get(name);
    return value === true || value === "true" ? [name] : value === "mixed" ? [`${name}=mixed`] : [];
  });
  if (is.get("level")) said.push(`level=${is.get("level")}`);
  return said.map((state) => ` [${state}]`).join("");
}

/** Some words, or the lines of a thing. */
type Piece = { words: string } | { lines: string[] };

export function pageText(nodes: readonly AxNode[]): { text: string; truncated: boolean } {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));

  /** What is in a node, with the words that stand next to each other as one. */
  function inside(node: AxNode): Piece[] {
    const pieces: Piece[] = [];
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      for (const piece of child ? read(child) : []) {
        const last = pieces.at(-1);
        if ("words" in piece && last && "words" in last) last.words += piece.words;
        else pieces.push(piece);
      }
    }
    return pieces.filter((piece) => "lines" in piece || plain(piece.words));
  }

  function read(node: AxNode): Piece[] {
    const role = roleOf(node);
    if (NOTHING.has(role)) return [];
    if (node.ignored || THROUGH.has(role)) return inside(node);
    if (role === "StaticText") return [{ words: String(node.name?.value ?? "") }];
    const name = plain(node.name?.value);
    const value = plain(node.value?.value);
    // Its name or its value says these already, or they are the parts of a date.
    const parts = PICKS.has(String(node.role?.value)) ? [] : inside(node);
    const more = parts.filter(
      (piece) =>
        "lines" in piece || ![name, value].some((said) => said.includes(plain(piece.words))),
    );
    if (!name && !value && more.length === 0 && !TO_USE.has(role)) return [];
    const level =
      role === "heading"
        ? node
        : { ...node, properties: node.properties?.filter(({ name }) => name !== "level") };
    const named = name || TO_USE.has(role) ? ` ${JSON.stringify(name)}` : "";
    const head = `- ${role}${named}${states(level as AxNode)}`;
    const [only] = more;
    if (more.length === 1 && only && "words" in only && !value)
      return [{ lines: [`${head}: ${plain(only.words)}`] }];
    const own = value ? `: ${value}` : more.length > 0 && !named ? ":" : "";
    return [{ lines: [head + own, ...linesOf(more).map((line) => `  ${line}`)] }];
  }

  const linesOf = (pieces: Piece[]) =>
    pieces.flatMap((piece) => ("lines" in piece ? piece.lines : [`- text: ${plain(piece.words)}`]));

  const [root] = nodes;
  const text = root ? linesOf(inside(root)).join("\n") : "";
  return { text: text.slice(0, MAX_CHARS), truncated: text.length > MAX_CHARS };
}

/** Everything on the page with this role and exactly this name, in its order. */
export function things(nodes: readonly AxNode[], role: string, name: string): AxNode[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const found: AxNode[] = [];
  const look = (node: AxNode) => {
    if (!node.ignored && roleOf(node) === role && plain(node.name?.value) === plain(name))
      found.push(node);
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) look(child);
    }
  };
  if (nodes[0]) look(nodes[0]);
  return found;
}

/** Everything on the page that something is filled in to. */
export const filledIn = (nodes: readonly AxNode[]): AxNode[] =>
  nodes.filter(({ value }) => String(value?.value ?? "") !== "");

/** Whether what is filled in is a password: Chromium gives its dots, never its letters. */
export const isDots = ({ value }: AxNode): boolean => /^•+$/.test(String(value?.value ?? ""));
