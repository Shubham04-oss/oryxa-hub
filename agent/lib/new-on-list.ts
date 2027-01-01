// What is new in any connected app, all read in one way: one of the app's lists is read once an hour,
// and what was not on it before, or has changed since, is new. No app has code of its own here.
import { createHash } from "node:crypto";
import { type AppInput, type AppTool, ToolRefused } from "#lib/composio.ts";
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

/** Asks the app with one of its tools, as `runTool` of composio.ts does for one connection. */
type Run = (tool: string, input: object) => Promise<unknown>;
/** Without parts of a second, which not every app takes. */
const askedWith = ({ input, since }: Watch, from: Date) => ({
  ...input,
  ...(since && { [since]: from.toISOString().replace(/\.\d+/, "") }),
});

const MOST_TRIED = 3;
/**
 * The list to look at an app with, or null when it has none that tells what newly arrives. What the tools say
 * of themselves was written by the app's maker: the worst that it can do is to have a dull list picked. So the
 * picked one is tried out, and when the app refuses it, another is picked.
 *
 * ponytail: picked once for each connection. One that the app refuses only at this moment is passed over.
 */
export async function pickList(
  settings: GeminiSettings,
  run: Run,
  app: string,
  tools: readonly AppTool[],
  at: Date,
): Promise<Watch | null> {
  let lists = listsOf(app, tools).slice(0, MOST_OPTIONS);
  for (let tried = 0; tried < MOST_TRIED && lists.length; tried++) {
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
    const picked = decided !== "refused" && decided.answers.list;
    const list = lists.find(({ slug }) => slug === picked);
    if (!list) return null;
    const watch = await triedOut(run, watchOf(list), at);
    if (watch) return watch;
    lists = lists.filter((other) => other !== list);
  }
  return null;
}

/** As much of this as the app takes, or null when it refuses the tool altogether. */
async function triedOut(run: Run, watch: Watch, at: Date): Promise<Watch | null> {
  const { since, ...plainly } = watch;
  const bare = { tool: watch.tool, input: {} };
  const ways = [
    ...(since ? [watch] : []),
    ...(Object.keys(watch.input).length ? [plainly] : []),
    bare,
  ];
  for (const way of ways) {
    try {
      const answer = await run(way.tool, askedWith(way, at));
      // Nothing can have come since this very moment. An app that gives old things pays no heed to it.
      const old = listsIn(answer).some(({ things }) =>
        things.some((thing) => isOlder(fieldsOf(thing), at)),
      );
      return way === watch && old ? plainly : way;
    } catch (error) {
      if (!(error instanceof ToolRefused)) throw error;
    }
  }
  return null;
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

/** After `id` and the one that is named after its list. `uid` is often that of somebody. */
const IDS = words("uuid guid gid sid key uri uid");
const TITLES = words("title name subject summary headline displayname fullname dealname filename");
const MADE = words(
  "createdat created createdtime createddate createdon createddatetime datecreated timecreated " +
    "creationdate creationtime publishedat occurredat timestamp date",
);
/** What has one of these is a message, which stays as it came: only whether it was read changes. */
const ARRIVED = words("receivedat receiveddatetime sentat internaldate messagetimestamp");
const CHANGED = words(
  "updatedat updated updatedtime updateddate updatedate updatedon updateddatetime modifiedat modified modifiedtime " +
    "modifieddate modifiedon modifieddatetime lastmodified lastmodifiedat lastmodifiedtime " +
    "lastmodifieddate lastmodifieddatetime lastupdated lastupdatedat lasteditedtime lasteditedat " +
    "dateupdated datemodified updatetime systemmodstamp",
);
const FROM = words("from sender actor author createdby creator organizer requester reporter user");
const LINKS = words("htmlurl permalink weburl weblink webviewlink htmllink displayurl url link");
/** Of things and of their parts, no more fields than this are read. */
const MOST_FIELDS = 2000;
const entriesOf = (thing: object) => Object.entries(thing).slice(0, MOST_FIELDS);
/** Where some apps put a thing's own fields, one step further in. */
const INSIDE = ["fields", "properties", "attributes"];
/** By their plain names. Made once for each thing, as a stranger's may have very many. */
type Fields = Map<string, unknown>;
function fieldsOf(thing: Thing): Fields {
  const fields: Fields = new Map(entriesOf(thing).map(([name, value]) => [plain(name), value]));
  for (const inside of INSIDE.map((name) => fields.get(name)).filter(isThing)) {
    for (const [name, value] of entriesOf(inside)) {
      if (fields.get(plain(name)) == null) fields.set(plain(name), value);
    }
  }
  return fields;
}
/** What the first of these fields that says something says. A longer one than 200 characters is no id. */
function firstOf(fields: Fields, names: readonly string[], most = 200): string | undefined {
  for (const name of names) {
    const value = fields.get(name);
    if (typeof value === "number") return String(value);
    if (typeof value === "string" && value && value.length <= most) return value;
  }
  return undefined;
}

/** `2027-01-01…` or `Fri, 01 Jan 2027 …`. Others leave the year out, or day and month in doubt. */
const DATED = /^\d{4}-\d\d-\d\d|^[A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2} \d{4} /;
/** When it was made or last changed, as it says itself. */
function timeOf(fields: Fields): number | undefined {
  const times = [[...MADE, ...ARRIVED], CHANGED].map((names) => {
    const said = firstOf(fields, names) ?? "";
    if (!/^\d{9,}$/.test(said)) return DATED.test(said) ? Date.parse(said) : Number.NaN;
    // Seconds or milliseconds: as milliseconds, the smaller ones would all be of the seventies.
    return Number(said) < 1e11 ? Number(said) * 1000 : Number(said);
  });
  const known = times.filter((time) => !Number.isNaN(time));
  return known.length ? Math.max(...known) : undefined;
}
const DAY_MS = 24 * 60 * 60_000;
/**
 * Whether it says itself that it is from before then. Two days to spare, as a date may have no hour, and no
 * zone either.
 */
const isOlder = (fields: Fields, than: Date) =>
  (timeOf(fields) ?? Infinity) < than.getTime() - 2 * DAY_MS;

const print = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
/** Without the half of a character that the cut may leave at the end. */
/** The start of a text, never ending in half a letter such as an emoji. */
export const cut = (text: string, most: number) =>
  text.slice(0, most).replace(/[\uD800-\uDBFF]$/, "");

/** Styles, scripts, comments and tags. An address in angle brackets is none of them. */
const MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<(style|script)\b[\s\S]*?(?:<\/\1>|$)|<(?![^\s<>@]*@[^\s<>@]*>)[!/]?[a-z][^<>]*>/gi;
/** As one line, so that no line of a stranger's looks like a field of the app's, and with nothing hidden. */
const tidy = (text: string) =>
  text
    .slice(0, 20_000)
    .toWellFormed()
    .replace(MARKUP, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
/** An address, a picture, a token: nothing that anybody reads. */
const FOR_MACHINES = /^(?:(?:https?|data):\S*|[\w+/=.~-]{60,})$/;

const MOST_TEXT = 4000;
/** What a thing says, a line for each of its fields, and what is nearest to the top first. */
function gist(thing: Thing): string {
  const lines: string[] = [];
  let left = MOST_TEXT;
  let level: [path: string, value: unknown][] = entriesOf(thing);
  for (let depth = 0; depth < 8 && level.length; depth++) {
    const next: typeof level = [];
    for (const [path, value] of level) {
      if (left <= 0) return cut(lines.join("\n"), MOST_TEXT);
      if (typeof value === "object" && value !== null) {
        for (const key in value) {
          if (next.length === MOST_FIELDS) break;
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

/** A text, also one that is in pieces, each with a style of its own. */
function textIn(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (!Array.isArray(value)) return "";
  const pieces = value.slice(0, 100).filter(isThing);
  return pieces.map((piece) => firstOf(fieldsOf(piece), ["plaintext", "text"], 300) ?? "").join("");
}
/** A title may stand one step further in, as that of what a notification is about. */
function titleOf(fields: Fields): string {
  const others = [...fields].filter(
    ([name, value]) => /(title|subject)$/.test(name) || (isThing(value) && textIn(value.title)),
  );
  for (const value of [...TITLES.map((name) => fields.get(name)), ...others.map(([, it]) => it)]) {
    const inside = isThing(value) ? TITLES.map((name) => textIn(value[name])) : [textIn(value)];
    const title = tidy(inside.find(Boolean) ?? "");
    if (title) return cut(title, 300);
  }
  return "";
}

/** A name, an address, or both: each app has one or more of them, and some put them one step further in. */
function whoIs(given: unknown): string {
  const [value] = [given].flat();
  if (typeof value === "string") return cut(tidy(value), 200);
  if (!isThing(value)) return "";
  const who = fieldsOf(isThing(value.emailAddress) ? value.emailAddress : value);
  const parts = [
    firstOf(who, words("displayname name fullname realname login username")),
    firstOf(who, words("email emailaddress address")),
  ];
  return cut(tidy([...new Set(parts)].filter(Boolean).join(" ")), 200);
}
const fromOf = (fields: Fields) => FROM.map((name) => whoIs(fields.get(name))).find(Boolean) ?? "";

/** Who made a thing is not asked: a reply on their own ticket is news. */
const isSentBy = (fields: Fields, email: string) =>
  ["from", "sender", "actor"].some((name) =>
    whoIs(fields.get(name))
      .toLowerCase()
      .split(/[\s<>(),;"]+/)
      .includes(email.toLowerCase()),
  );

/** Where a person can open it. The `url` of many apps is the one that their API has for it. */
function linkOf(fields: Fields): string | undefined {
  for (const name of LINKS) {
    const url = URL.parse(firstOf(fields, [name], 500) ?? "");
    // What stands before an @ looks like the place that it opens, and is not.
    if (url?.protocol !== "https:" || url.username || url.password) continue;
    if (!/[/.]api[/.]/.test(url.href)) return url.href;
  }
  return undefined;
}

/** So many things are known of an app, and no more are read, or the others would be new each time. */
const MOST_SEEN = 500;
const MOST_ITEMS = 50;

/** A connection as it was at the last look. `seen` is null before the first one that found a list. */
type Row = {
  app: string;
  seen: readonly string[] | null;
  lookedAt: Date;
  /** The person's own address, if it is known: what they sent is nothing new to them. */
  email?: string;
};

type New = {
  items: Item[];
  seen: string[] | null;
  /** There was more that is new than `items` has. */
  more: boolean;
  /** Whether the answer had a list at all. If not, nobody knows what came, and it has to be asked for again. */
  listed: boolean;
};

/**
 * What is on an app's lists and was not before, or has changed since. `seen` has a fingerprint of each list
 * and each thing, from which nothing can be read. Of a list that is not in it, the look only learns what is
 * there, unless the app was asked for what came `since`: then all that it gives is new. `page` is how many it
 * was asked for.
 *
 * ponytail: the first page is all there is. So a list that has its oldest first stays quiet once it is longer
 * than that, and an old thing without a date that slides up from the next page looks new. The native
 * connectors that are planned end both.
 */
export function newOn(
  answer: unknown,
  { app, seen, lookedAt, email }: Row,
  at: Date,
  { since = false, page = Infinity }: { since?: boolean; page?: number } = {},
): New {
  const known = new Set(seen);
  const places: string[] = [];
  const now = new Set<string>();
  const fresh: { thing: Thing; fields: Fields; id: string }[] = [];
  let isFull = false;
  for (const { where, name, things } of listsIn(answer)) {
    const place = print(where);
    places.push(place);
    // `tasks` have a `task_id`. Any other `…_id` may be that of something else, which many share.
    const ids = ["id", `${plain(name).replace(/s$/, "")}id`, ...IDS];
    const some = things.slice(0, Math.max(0, MOST_SEEN - MOST_LISTS - now.size)).map((thing) => {
      const fields = fieldsOf(thing);
      const id = firstOf(fields, ids);
      // An app that was asked what changed and does not say when: then by what it says now.
      const changed = () => firstOf(fields, CHANGED) ?? (since ? gist(thing) : "");
      // With where it stands, as a task and a person may both be number 7.
      const mark = id
        ? print(place, id, firstOf(fields, ARRIVED) ? "" : changed())
        : print(place, gist(thing), firstOf(fields, [...LINKS, "href"], 500) ?? "");
      return { thing, fields, id, mark };
    });
    for (const { mark } of some) now.add(mark);
    if (!since && !known.has(place)) continue;
    const last = some.findLastIndex(({ mark }) => known.has(mark));
    if (things.length >= page && (since || last < 0)) isFull = true;
    for (const [n, { thing, fields, id, mark }] of some.entries()) {
      if (known.has(mark)) continue;
      known.add(mark);
      // Below all that was there, and old: it slid up as something above it was done.
      if (!since && n > last && isOlder(fields, lookedAt)) continue;
      if (email && isSentBy(fields, email)) continue;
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
    more: isFull || fresh.length > MOST_ITEMS,
    listed: places.length > 0,
  };
}

/** An app may list a thing some minutes late. What comes twice for it is known by then. */
const LATE_MS = 10 * 60_000;

/** One look at an app. One that fails throws, and is not tried in another way: what came stays to be asked for. */
export async function whatsNew(run: Run, watch: Watch, row: Row, at: Date): Promise<New> {
  const answer = await run(
    watch.tool,
    askedWith(watch, new Date(row.lookedAt.getTime() - LATE_MS)),
  );
  const [page] = Object.values(watch.input);
  return newOn(answer, row, at, { since: Boolean(watch.since), page });
}
