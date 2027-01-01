// What is new in any connected app, without a reader of our own for it: one of the app's lists is
// read once an hour, and what was not on it before is new.
import { createHash } from "node:crypto";
import type { AppTool } from "#lib/composio.ts";
import { decide, type GeminiSettings } from "#lib/gemini.ts";
import type { Item } from "#lib/matters.ts";

const LISTS = new Set(["LIST", "GET", "SEARCH", "FETCH", "FIND"]);
/** In a name, whole words that say that it changes something, `GET_OR_CREATE_TAG` among them. */
const CHANGES = new Set(
  (
    "CREATE ADD UPDATE DELETE REMOVE SEND MARK SET POST PUT PATCH ARCHIVE CANCEL START STOP RUN EXECUTE " +
    "UPLOAD MOVE COPY IMPORT SYNC REFRESH RESET TRIGGER GENERATE CLEAR READ"
  ).split(" "),
);

/**
 * The tools of an app that can only be a list, and that need nothing to be asked with. Composio calls its
 * tags best effort, and this one runs each hour with nobody there: so its tag and its name both have to say so.
 */
export function listsOf(app: string, tools: readonly AppTool[]): AppTool[] {
  const prefix = `${app.toUpperCase()}_`;
  return tools.filter(({ slug, tags, needsInput }) => {
    const words = (slug.startsWith(prefix) ? slug.slice(prefix.length) : slug).split("_");
    return (
      !needsInput &&
      tags.includes("readOnlyHint") &&
      !tags.includes("destructiveHint") &&
      words.some((word) => LISTS.has(word)) &&
      !words.some((word) => CHANGES.has(word))
    );
  });
}

/** Gemini takes 255 options, and one of them is that none fits. */
const MOST_OPTIONS = 254;
const NONE = "other";

/**
 * The list to look at an app with, or null when it has none that tells what newly arrives. What the tools say
 * of themselves was written by the app's maker: the worst that it can do is to have a dull list picked.
 */
export async function pickList(
  settings: GeminiSettings,
  app: string,
  tools: readonly AppTool[],
): Promise<string | null> {
  const lists = listsOf(app, tools).slice(0, MOST_OPTIONS);
  if (!lists.length) return null;
  const decided = await decide(
    settings,
    { app },
    {
      list: {
        type: "choice",
        instructions:
          "A person uses `app`. Once an hour we read one of its lists, to see what newly arrived for them: messages, tasks, tickets, orders, bookings, files or the like. Which list shows that best?",
        criteria: {
          ...Object.fromEntries(
            lists.map(({ slug, name, description }) => [
              slug,
              `${name}: ${description}`.slice(0, 300).toWellFormed(),
            ]),
          ),
          [NONE]:
            "None of them: they only list settings, categories, templates, members, or the account itself.",
        },
      },
    },
  );
  const list = decided === "refused" ? NONE : String(decided.answers.list);
  return list === NONE ? null : list;
}

type Thing = Record<string, unknown>;
const isThing = (value: unknown): value is Thing =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What an MCP server answers with: its `structuredContent`, or else the texts of its `content`. */
function unwrapped(value: Thing): unknown {
  const { content, structuredContent } = value;
  if (!Array.isArray(content) || !content.length) return value;
  if (!content.every((part) => isThing(part) && typeof part.type === "string")) return value;
  if (isThing(structuredContent)) return structuredContent;
  const texts = content.flatMap(({ text }) => (typeof text === "string" ? [text] : []));
  return texts.length === content.length ? texts.map(parsed) : value;
}

function parsed(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Every list of things in an answer that is not inside of a thing on such a list, by where it stands. */
function listsIn(value: unknown, where = "", depth = 0): { where: string; things: Thing[] }[] {
  // No app nests its list so deep, and the answer is a stranger's.
  if (depth > 8) return [];
  const inside = (part: unknown, name: string) => listsIn(part, `${where}/${name}`, depth + 1);
  if (typeof value === "string") return listsIn(parsed(value), where, depth + 1);
  if (Array.isArray(value)) {
    if (value.every(isThing)) return [{ where, things: value }];
    return value.flatMap((part) => (typeof part === "object" ? inside(part, "") : []));
  }
  if (!isThing(value)) return [];
  const answer = unwrapped(value);
  if (answer !== value) {
    return (Array.isArray(answer) ? answer : [answer]).flatMap((part) => inside(part, ""));
  }
  return Object.entries(value).flatMap(([name, part]) => inside(part, name));
}

const IDS = ["id", "uuid", "uid", "gid", "key", "number"];
const TITLES = ["title", "name", "subject", "summary"];
const firstOf = (thing: Thing, names: readonly string[]) =>
  names
    .map((name) => thing[name])
    .find((value) => typeof value === "number" || (typeof value === "string" && value !== ""));

/** As many as come back to a list's first page after having left it. */
const MOST_SEEN = 500;
const MOST_ITEMS = 50;
const MOST_TEXT = 4000;

/**
 * What is on an app's list and was not before. `seen` has a fingerprint of each thing that was, from which
 * nothing can be read, and is null until the first look, which only learns what is there.
 *
 * ponytail: the first page of the list is all there is, so one that has its oldest first stays quiet once it is
 * longer than that; give such an app a reader of its own.
 */
export function newOn(
  answer: unknown,
  app: string,
  seen: readonly string[] | null,
  at: Date,
): { items: Item[]; seen: string[] | null; more: boolean } {
  const lists = listsIn(answer);
  // Not a list this time, as when the app says to try again: nothing was learned.
  if (!lists.length) return { items: [], seen: seen && [...seen], more: false };
  const known = new Set(seen);
  const now = new Map<string, Item>();
  for (const { where, things } of lists) {
    for (const thing of things) {
      const text = JSON.stringify(thing);
      const id = firstOf(thing, IDS);
      // With where it stands, as a task and a person may both be number 7.
      const print = createHash("sha256")
        .update(JSON.stringify([where, id === undefined ? text : String(id)]))
        .digest("hex")
        .slice(0, 16);
      now.set(print, {
        app,
        id: id === undefined ? print : String(id),
        from: "",
        title: String(firstOf(thing, TITLES) ?? ""),
        // Without the half of a character that the cut may leave at the end.
        text: text.slice(0, MOST_TEXT).replace(/[\uD800-\uDBFF]$/, ""),
        at: at.toISOString(),
      });
    }
  }
  const fresh = seen ? [...now].filter(([print]) => !known.has(print)) : [];
  return {
    items: fresh.slice(0, MOST_ITEMS).map(([, item]) => item),
    // What has left the list stays while there is room, as it may come back.
    seen: [...new Set([...now.keys(), ...known])].slice(0, MOST_SEEN),
    more: fresh.length > MOST_ITEMS,
  };
}
