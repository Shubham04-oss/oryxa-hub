// What is new in any connected app, all read in one way: one of the app's lists is read once an hour,
// and what was not on it before, or has changed since, is new. No app has code of its own here.
import { createHash } from "node:crypto";
import { type AppInput, type AppTool, ComposioUnavailable } from "#lib/composio.ts";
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

/** How an app is looked at: with which of its tools, asked for how many, and with what for "since when". */
export type Watch = { tool: string; input: Record<string, number>; since?: string };

/** `createdAt`, `created_at` and `CreatedAt` are one name. */
const plain = (name: string) => name.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
const words = (text: string) => text.split(" ");

const HOW_MANY = new Set(
  words(
    "limit perpage pagesize maxresults first top count maxitems resultsperpage itemsperpage pagelimit",
  ),
);
const SINCE = new Set(
  words(
    "since updatedsince updatedafter updatedmin updatedatmin modifiedafter modifiedsince modifiedatmin " +
      "lastmodifiedafter",
  ),
);
/** Others of that name take an id, or a date in words. */
const isTime = ({ type, format, description = "" }: AppInput) =>
  type === "string" &&
  (format === "date-time" || /ISO.?8601|RFC.?3339|YYYY-MM-DDT/i.test(description));

/** With the page size filled in, as some give one thing when nobody says how many. */
function watchOf({ slug, inputs }: AppTool): Watch {
  const all = Object.entries(inputs);
  const many = all.find(
    ([name, { type }]) => HOW_MANY.has(plain(name)) && (type === "integer" || type === "number"),
  );
  const since = all.find(([name, input]) => SINCE.has(plain(name)) && isTime(input))?.[0];
  const input = many && { [many[0]]: Math.min(MOST_ITEMS, many[1].maximum ?? MOST_ITEMS) };
  return { tool: slug, input: { ...input }, ...(since && { since }) };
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
): Promise<Watch | null> {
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
  const list = decided !== "refused" && lists.find(({ slug }) => slug === decided.answers.list);
  return list ? watchOf(list) : null;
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
const MADE = words(
  "createdat created createdtime createddate createdon createddatetime datecreated timecreated " +
    "creationdate creationtime receivedat receiveddatetime sentat internaldate messagetimestamp " +
    "publishedat occurredat timestamp date",
);
const CHANGED = words(
  "updatedat updated updatedtime updateddate updatedon updateddatetime modifiedat modified modifiedtime " +
    "modifieddate modifiedon modifieddatetime lastmodified lastmodifiedat lastmodifiedtime " +
    "lastmodifieddate lastmodifieddatetime lastupdated lastupdatedat lasteditedtime lasteditedat " +
    "dateupdated datemodified updatetime systemmodstamp",
);
const FROM = words("from sender author user createdby creator organizer requester reporter actor");
const LINKS = words("htmlurl permalink weburl weblink webviewlink htmllink displayurl url link");
/** By their plain names. Made once for each thing, as a stranger's may have very many. */
type Fields = Map<string, unknown>;
const fieldsOf = (thing: Thing): Fields =>
  new Map(Object.entries(thing).map(([name, value]) => [plain(name), value]));
/** What the first of these fields that says something says. A longer one than 200 characters is no id. */
function firstOf(fields: Fields, names: readonly string[], most = 200): string | undefined {
  for (const name of names) {
    const value = fields.get(name);
    if (typeof value === "number") return String(value);
    if (typeof value === "string" && value && value.length <= most) return value;
  }
  return undefined;
}

/** When it was made or last changed, as it says itself. */
function timeOf(fields: Fields): number | undefined {
  const times = [MADE, CHANGED].map((names) => {
    const said = firstOf(fields, names) ?? "";
    if (!/^\d{9,}$/.test(said)) return Date.parse(said);
    // Seconds or milliseconds: as milliseconds, the smaller ones would all be of the seventies.
    return Number(said) < 1e11 ? Number(said) * 1000 : Number(said);
  });
  const known = times.filter((time) => !Number.isNaN(time));
  return known.length ? Math.max(...known) : undefined;
}
const DAY_MS = 24 * 60 * 60_000;
/** Whether it says itself that it is from before then. A day to spare, for a time without its zone. */
const isOlder = (fields: Fields, than: Date) =>
  (timeOf(fields) ?? Infinity) < than.getTime() - DAY_MS;

const print = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
/** Without the half of a character that the cut may leave at the end. */
const cut = (text: string, most: number) => text.slice(0, most).replace(/[\uD800-\uDBFF]$/, "");

/** Styles, scripts, comments and tags. An address in angle brackets is none of them. */
const MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<(style|script)\b[\s\S]*?(?:<\/\1>|$)|<(?![^\s<>@]*@[^\s<>@]*>)[!/]?[a-z][^<>]*>/gi;
/** As one line, so that no line of a stranger's looks like a field of the app's. */
const tidy = (text: string) =>
  text
    .slice(0, 20_000)
    .toWellFormed()
    .replace(MARKUP, " ")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
/** An address, a picture, a token: nothing that anybody reads. */
const FOR_MACHINES = /^(?:(?:https?|data):\S*|[\w+/=.~-]{60,})$/;

const MOST_TEXT = 4000;
/** What a thing says, a line for each of its fields, and what is nearest to the top first. */
function gist(thing: Thing): string {
  const lines: string[] = [];
  let left = MOST_TEXT;
  let level: [path: string, value: unknown][] = Object.entries(thing);
  for (let depth = 0; depth < 8 && level.length; depth++) {
    const next: typeof level = [];
    for (const [path, value] of level) {
      if (left <= 0) return cut(lines.join("\n"), MOST_TEXT);
      if (typeof value === "object" && value !== null) {
        for (const key in value) {
          if (next.length === 2000) break;
          next.push([`${path}.${key}`.slice(0, 80), (value as Thing)[key]]);
        }
      } else if (value !== null) {
        const said = tidy(String(value));
        if (!said || FOR_MACHINES.test(said)) continue;
        lines.push(`${tidy(path.slice(0, 80))}: ${cut(said, 1500)}`);
        left -= (lines.at(-1)?.length ?? 0) + 1;
      }
    }
    level = next;
  }
  return cut(lines.join("\n"), MOST_TEXT);
}

/** A title may stand one step further in, as that of what a notification is about. */
function titleOf(fields: Fields): string {
  for (const name of TITLES) {
    const value = fields.get(name);
    const title = isThing(value)
      ? firstOf(fieldsOf(value), TITLES, Infinity)
      : firstOf(fields, [name], Infinity);
    if (title) return cut(tidy(title), 300);
  }
  return "";
}

/** A name, an address, or both: each app has one or more of them, and some put them one step further in. */
function fromOf(fields: Fields): string {
  for (const name of FROM) {
    const value = [fields.get(name)].flat()[0];
    if (typeof value === "string" && value) return cut(tidy(value), 200);
    if (!isThing(value)) continue;
    const who = fieldsOf(isThing(value.emailAddress) ? value.emailAddress : value);
    const parts = [
      firstOf(who, words("displayname name fullname realname login username")),
      firstOf(who, words("email emailaddress address")),
    ];
    const said = [...new Set(parts)].filter(Boolean).join(" ");
    if (said) return cut(tidy(said), 200);
  }
  return "";
}

/** Where a person can open it. The `url` of many apps is the one that their API has for it. */
const linkOf = (fields: Fields) =>
  LINKS.map((name) => firstOf(fields, [name], 500)).find(
    (link) => link && /^https:\/\/(?!api\.)\S+$/.test(link) && URL.canParse(link),
  );

/** So many things are known of an app, and no more are read, or the others would be new each time. */
const MOST_SEEN = 500;
const MOST_ITEMS = 50;

/** A connection as it was at the last look. `seen` is null before the first one that found a list. */
type Row = { app: string; seen: readonly string[] | null; lookedAt: Date };

type New = { items: Item[]; seen: string[] | null; more: boolean };

/**
 * What is on an app's lists and was not before, or has changed since. `seen` has a fingerprint of each list
 * and each thing, from which nothing can be read. Of a list that is not in it, the look only learns what is
 * there, unless the app was `askedSince`: then all that it gives is new.
 *
 * ponytail: the first page is all there is. So a list that has its oldest first stays quiet once it is longer
 * than that, and an old thing without a date that slides up from the next page looks new. The native
 * connectors that are planned end both.
 */
export function newOn(
  answer: unknown,
  { app, seen, lookedAt }: Row,
  at: Date,
  askedSince = false,
): New {
  const known = new Set(seen);
  const places: string[] = [];
  const now = new Set<string>();
  const fresh: { thing: Thing; fields: Fields; id: string }[] = [];
  for (const { where, name, things } of listsIn(answer)) {
    // Asked another way, a list has other things on it, which are not new for that.
    const place = print(where, askedSince ? "since" : "");
    places.push(place);
    // `tasks` have a `task_id`. Any other `…_id` may be that of something else, which many share.
    const ids = [...IDS, `${plain(name).replace(/s$/, "")}id`];
    const some = things.slice(0, Math.max(0, MOST_SEEN - MOST_LISTS - now.size)).map((thing) => {
      const fields = fieldsOf(thing);
      const id = firstOf(fields, ids);
      // With where it stands, as a task and a person may both be number 7.
      const mark = id
        ? print(place, id, firstOf(fields, CHANGED) ?? "")
        : print(place, JSON.stringify(thing));
      return { thing, fields, id, mark };
    });
    for (const { mark } of some) now.add(mark);
    if (!askedSince && !known.has(place)) continue;
    // Below all that was there, and old: it slid up as something above it was done. An app that was asked
    // for what is new and gives old things paid no heed.
    const last = askedSince ? -1 : some.findLastIndex(({ mark }) => known.has(mark));
    for (const [n, { thing, fields, id, mark }] of some.entries()) {
      if (known.has(mark) || (n > last && isOlder(fields, lookedAt))) continue;
      known.add(mark);
      fresh.push({ thing, fields, id: id ?? mark });
    }
  }
  return {
    items: fresh.slice(0, MOST_ITEMS).map(({ thing, fields, id }) => {
      const link = linkOf(fields);
      return {
        ...{ app, id, from: fromOf(fields), title: titleOf(fields), text: gist(thing) },
        // Some are dated by what they are about, such as a booking for next month.
        at: new Date(Math.min(timeOf(fields) ?? Infinity, at.getTime())).toISOString(),
        ...(link && { link }),
      };
    }),
    // What has left the list stays while there is room, as it may come back.
    seen: places.length
      ? [...new Set([...places, ...now, ...(seen ?? [])])].slice(0, MOST_SEEN)
      : seen && [...seen],
    more: fresh.length > MOST_ITEMS,
  };
}

/** An app may list a thing some minutes late. What comes twice for it is known by then. */
const LATE_MS = 10 * 60_000;

/** One look at an app: `run` asks it with one of its tools, as `runTool` of composio.ts does. */
export async function whatsNew(
  run: (tool: string, input: object) => Promise<unknown>,
  { tool, input, since }: Watch,
  row: Row,
  at: Date,
): Promise<New> {
  const from = new Date(row.lookedAt.getTime() - LATE_MS).toISOString().replace(/\.\d+/, "");
  const asked = { ...input, ...(since && { [since]: from }) };
  try {
    return newOn(await run(tool, asked), row, at, Boolean(since));
  } catch (error) {
    // What a tool says of its inputs is not always so. Without any, each of these can be asked.
    if (!(error instanceof ComposioUnavailable) || !Object.keys(asked).length) throw error;
    return newOn(await run(tool, {}), row, at);
  }
}
