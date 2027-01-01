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
    "CREATE ADD INSERT UPDATE EDIT RENAME REPLACE SET PUT PATCH MERGE DELETE REMOVE EMPTY CLEAR RESET REVOKE " +
    "SEND POST PUBLISH MARK READ ACK ACKNOWLEDGE ARCHIVE CLOSE RESOLVE COMPLETE CANCEL APPROVE REJECT ASSIGN " +
    "SUBSCRIBE UNSUBSCRIBE ENABLE DISABLE LOCK CONSUME ROTATE START STOP RUN EXECUTE TRIGGER GENERATE SYNC " +
    "REFRESH UPLOAD IMPORT MOVE COPY"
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

const MCP_PARTS = new Set(["text", "image", "audio", "resource", "resource_link"]);
/** What an MCP server says: its `structuredContent`, or else the JSON in the texts of its `content`. */
function unwrapped(value: Thing): unknown {
  const { content, structuredContent } = value;
  if (!Array.isArray(content) || !content.length) return value;
  if (!content.every((part) => isThing(part) && MCP_PARTS.has(String(part.type)))) return value;
  if (isThing(structuredContent)) return structuredContent;
  const said = content.map(({ text }) => parsed(text)).filter((part) => part !== undefined);
  // Some servers give each thing of a list a text of its own.
  return said.length > 1 ? said.flat() : said[0];
}

function parsed(text: unknown): unknown {
  if (typeof text !== "string" || !/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** `createdAt`, `created_at` and `CreatedAt` are one name. */
const plain = (name: string) => name.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
/** Lists of these come and go, and hold nothing that arrived for anybody. */
const NO_NEWS = new Set(["errors", "warnings", "links"]);

const MOST_LISTS = 20;
type List = { where: string; name: string; things: Thing[] };
/** Every list of things in an answer that is not inside of a thing on such a list, by where it stands. */
function listsIn(answer: unknown): List[] {
  const lists: List[] = [];
  // The answer is a stranger's. No app nests its list deeper, or puts so much beside it.
  let left = 10_000;
  const walk = (value: unknown, where: string, name: string, depth: number): void => {
    if (depth > 8 || left-- < 1 || lists.length === MOST_LISTS) return;
    if (typeof value === "string") {
      walk(parsed(value), where, name, depth + 1);
    } else if (Array.isArray(value)) {
      // GraphQL has holes in its lists, and each thing one step further in.
      const things = value
        .filter((part) => part !== null)
        .map((part) => (isThing(part) && isThing(part.node) ? part.node : part));
      if (!things.every(isThing)) {
        for (const part of value) if (Array.isArray(part)) walk(part, `${where}/`, name, depth + 1);
      } else if (!NO_NEWS.has(plain(name))) lists.push({ where, name, things });
    } else if (isThing(value)) {
      const inside = unwrapped(value);
      if (inside !== value) walk(inside, where, name, depth + 1);
      else
        for (const [key, part] of Object.entries(value))
          if (typeof part === "object" || typeof part === "string")
            walk(part, `${where}/${key}`, key, depth + 1);
    }
  };
  walk(answer, "", "", 0);
  return lists;
}

const IDS = ["id", "uuid", "guid", "uid", "gid", "sid", "key", "uri"];
const TITLES = ["title", "name", "subject", "summary"];
const MADE = (
  "createdat created createdtime createddate createdon createddatetime datecreated timecreated " +
  "creationdate creationtime"
).split(" ");
/** What the first of these fields that says something says. A longer one than 200 characters is no id. */
function firstOf(thing: Thing, names: readonly string[], most = 200): string | undefined {
  const fields = new Map(Object.entries(thing).map(([name, value]) => [plain(name), value]));
  for (const name of names) {
    const value = fields.get(name);
    if (typeof value === "number") return String(value);
    if (typeof value === "string" && value && value.length <= most) return value;
  }
  return undefined;
}

const DAY_MS = 24 * 60 * 60_000;
/** Whether it says itself that it was made before then. A day to spare, for a time without its zone. */
function isOlder(thing: Thing, than: Date): boolean {
  const made = firstOf(thing, MADE);
  if (!made) return false;
  const number = /^\d{9,}$/.test(made) ? Number(made) : undefined;
  // Seconds or milliseconds: as milliseconds, the smaller ones would all be of the seventies.
  const time = number === undefined ? Date.parse(made) : number < 1e11 ? number * 1000 : number;
  return time < than.getTime() - DAY_MS;
}

const print = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
/** Without the half of a character that the cut may leave at the end. */
const cut = (text: string, most: number) => text.slice(0, most).replace(/[\uD800-\uDBFF]$/, "");

/** So many things are known of an app, and no more are read, or the others would be new each time. */
const MOST_SEEN = 500;
const MOST_ITEMS = 50;

/** A connection as it was at the last look. `seen` is null before the first one that found a list. */
type Row = { app: string; seen: readonly string[] | null; lookedAt: Date };

/**
 * What is on an app's lists and was not before. `seen` has a fingerprint of each list and each thing, from
 * which nothing can be read. Of a list that is not in it, the look only learns what is there.
 *
 * ponytail: the first page is all there is. So a list that has its oldest first stays quiet once it is longer
 * than that, and an old thing without a date that slides up from the next page looks new. Give such an app
 * a reader of its own.
 */
export function newOn(
  answer: unknown,
  { app, seen, lookedAt }: Row,
  at: Date,
): { items: Item[]; seen: string[] | null; more: boolean } {
  const known = new Set(seen);
  const places: string[] = [];
  const now = new Set<string>();
  const fresh: Item[] = [];
  for (const { where, name, things } of listsIn(answer)) {
    const place = print(where);
    places.push(place);
    // `tasks` have a `task_id`. Any other `…_id` may be that of something else, which many share.
    const ids = [...IDS, `${plain(name).replace(/s$/, "")}id`];
    const some = things.slice(0, Math.max(0, MOST_SEEN - MOST_LISTS - now.size)).map((thing) => {
      const id = firstOf(thing, ids);
      const text = JSON.stringify(thing);
      // With where it stands, as a task and a person may both be number 7.
      return { thing, id, text, mark: print(place, id ?? text) };
    });
    for (const { mark } of some) now.add(mark);
    if (!known.has(place)) continue;
    const last = some.findLastIndex(({ mark }) => known.has(mark));
    for (const [n, { thing, id, text, mark }] of some.entries()) {
      if (known.has(mark)) continue;
      // Below all that was there, and old: it slid up as something above it was done.
      if (n > last && isOlder(thing, lookedAt)) continue;
      known.add(mark);
      fresh.push({
        ...{
          app,
          id: id ?? mark,
          from: "",
          title: cut(firstOf(thing, TITLES, Infinity) ?? "", 300),
        },
        ...{ text: cut(text, 4000), at: at.toISOString() },
      });
    }
  }
  return {
    items: fresh.slice(0, MOST_ITEMS),
    // What has left the list stays while there is room, as it may come back.
    seen: places.length
      ? [...new Set([...places, ...now, ...(seen ?? [])])].slice(0, MOST_SEEN)
      : seen && [...seen],
    more: fresh.length > MOST_ITEMS,
  };
}
