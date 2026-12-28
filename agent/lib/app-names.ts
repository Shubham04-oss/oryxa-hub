// The names a connected app gave for its own things, so the card that asks for a yes can show one
// beside its id (docs/auth.md, section 3.8). Only ever from an app's answer, never from the model.
import { defineState } from "eve/context";
import { askWords } from "#lib/apps.ts";

type Named = readonly [app: string, id: string, name: string];

const MAX_NAMES = 200;
/** Newest last. Kept with the chat: eve's own view of one drops any answer over 16 KB. */
const known = defineState<readonly Named[]>("hub.app-names", () => []);

const ID_KEYS = ["id", "identifier", "messageId", "threadId"];
const NAME_KEYS = ["subject", "summary", "title", "real_name", "name", "display_name"];
/** What whoever made a thing fills in as they like, so an `id` in there may not be the app's. */
const FREE_FORM = new Set([
  ...["metadata", "extendedProperties", "attachments", "blocks"],
  "properties",
]);

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** A value as one short line that cannot end the quotes around it. Notion gives text in pieces. */
function line(value: unknown): string {
  const pieces = Array.isArray(value) ? value.map((piece) => field(piece, "plain_text")) : [value];
  const text = pieces
    .filter((piece) => typeof piece === "string")
    .join("")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{C}\s]+/gu, " ")
    .replace(/[“”]/g, '"')
    .trim();
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function nameOf(thing: object): string {
  for (const key of NAME_KEYS) {
    const name = line(field(thing, key));
    if (name) return name;
  }
  // A Notion page has its title among its properties, under a name of the person's own.
  const title = Object.values(field(thing, "properties") ?? {}).find(
    (property) => field(property, "type") === "title",
  );
  return line(field(title, "title"));
}

/** Each id in an app's answer with the name beside it, the outermost and first ones first. */
export function namesIn(answer: unknown): [id: string, name: string][] {
  let all = answer;
  if (typeof answer === "string") {
    try {
      all = JSON.parse(answer);
    } catch {
      return [];
    }
  }
  const found = new Map<string, string>();
  const queue = [all];
  // A queue, not recursion: how deep an answer goes is the app's to say.
  for (const value of queue) {
    if (typeof value !== "object" || value === null) continue;
    const name = nameOf(value);
    for (const key of name ? ID_KEYS : []) {
      const id = field(value, key);
      if (typeof id === "string" && /^\S{1,200}$/.test(id) && !found.has(id)) found.set(id, name);
      if (found.size === MAX_NAMES) return [...found];
    }
    for (const [key, inner] of Object.entries(value)) if (!FREE_FORM.has(key)) queue.push(inner);
  }
  return [...found];
}

const appOf = (toolName: string) => toolName.slice(0, toolName.indexOf("__"));

/** Keeps the names in what one of an app's tools answered. */
export function keepNames(toolName: string, answer: unknown): void {
  const app = appOf(toolName);
  const found = new Map(namesIn(answer));
  if (found.size === 0) return;
  known.update((all) =>
    [
      ...all.filter((one) => one[0] !== app || !found.has(one[1])),
      ...[...found].map(([id, name]): Named => [app, id, name]),
    ].slice(-MAX_NAMES),
  );
}

/** What an app's approval card asks, with the names that app gave in this chat. */
export function askByName(call: { readonly toolName: string; readonly input?: unknown }): string {
  const app = appOf(call.toolName);
  const all = known.get();
  return askWords(call, (id) => all.find((one) => one[0] === app && one[1] === id)?.[2]);
}
