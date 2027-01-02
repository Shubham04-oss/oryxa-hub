// What an agent wrote for its person to come back to: Markdown, with the versions before it
// (docs/schema.md, `document`). No refusal here quotes a document: eve logs what a tool throws.
import * as z from "zod";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { cleanText } from "#lib/brief.ts";
import { type Query, transaction } from "#lib/db.ts";

const MOST_CHARACTERS = 200_000;
const MOST_VERSIONS = 50;
/**
 * The old texts of one call together. A crafted one costs its length times the document's, and the hub does
 * nothing else meanwhile: about half a second for this many, and three for 50,000.
 */
export const MOST_SOUGHT = 2_000;
/** As much as is read at once: Codex keeps only some 10,000 tokens of a tool's answer. */
export const PART = 20_000;
/** So much of a text from there on, and where the next part begins if there is one. */
export function partOf(text: string, from = 0): { text: string; next?: number } {
  const end = from + PART;
  // Not between the two halves of a letter such as an emoji: the next part has it whole.
  const next = /[\ud800-\udbff]/.test(text.charAt(end - 1)) ? end - 1 : end;
  return {
    // It may be told to begin inside one: half a letter would break every later call to the model.
    text: text.slice(from, next).replace(/\p{Cs}/gu, "\ufffd"),
    ...(next < text.length && { next }),
  };
}
/** How many the list has. */
const LISTED = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = "(select max(n) from document_version where document_id = document.id) as version";

/** A document as its card has it. `version` is the newest one's number. */
export type Kept = { id: string; title: string; version: number };
export type Edit = { oldText: string; newText: string };

const invalid = (message: string) => refuse(400, "invalid_document", message);
/** For another person's too: that it is there is nobody else's to know. */
const documentNotFound = () => refuse(404, "document_not_found", "You have no such document.");
export const inWords = (n: number) => n.toLocaleString("en");
/** With one kind of line ending, so that an edit across one is found. */
const oneEnding = (text: string) => text.replaceAll("\r\n", "\n");

const only = (keys: string) => ({
  error: ({ code }: { code?: string }) =>
    code === "unrecognized_keys" ? `only ${keys} are taken` : undefined,
});
/** Something to read is left of it once the app has cleaned it. */
const isText = (it: unknown) =>
  typeof it === "string" && cleanText(it, Number.POSITIVE_INFINITY) !== "";
/** Also a plain one in quotes. No other way to write it, so that none is kept that the app cannot read. */
const isNumber = (it: unknown) =>
  Number.isFinite(typeof it === "string" && /^-?\d+(\.\d+)?$/.test(it) ? Number(it) : it);
/** The numbers of a ```chart block, which the web app draws (web/src/chart.tsx). */
const Chart = z
  .strictObject(
    {
      type: z.enum(["bar", "stacked", "line"]),
      title: z.string().max(120).refine(isText, "needs a text"),
      unit: z.string().max(12).optional(),
      x: z
        .array(z.custom((it) => isText(it) || Number.isFinite(it), "needs a text or a number"))
        .min(2)
        .max(60),
      series: z
        .array(
          z.strictObject(
            {
              name: z.string().refine(isText, "needs a text"),
              values: z.array(
                z.custom((it) => it === null || isNumber(it), "needs a number, or null"),
              ),
            },
            only("name and values"),
          ),
        )
        .min(1)
        .max(4),
    },
    only("type, title, unit, x and series"),
  )
  .superRefine(({ x, series }, ctx) => {
    if (series.every(({ values }) => values.every((value) => value === null))) {
      ctx.addIssue({ code: "custom", path: ["series"], message: "has no number" });
    }
    for (const [n, { values }] of series.entries()) {
      if (values.length === x.length) continue;
      const message = `${values.length} for ${x.length} labels. Give one for each, null where there is none`;
      ctx.addIssue({ code: "custom", path: ["series", n, "values"], message });
    }
  });

/** Which rule a chart breaks, so that the agent can put it right. */
function wrongIn(chart: string): string | undefined {
  let read: unknown;
  try {
    read = JSON.parse(chart);
  } catch {
    // Without the parser's own words, which quote the text.
    return " is not valid JSON.";
  }
  const { error } = Chart.safeParse(read);
  const rules = error?.issues
    .slice(0, 5)
    .map(({ path, message }) => (path.length ? `${path.join(".")}: ${message}` : message));
  return rules && `: ${rules.join("; ")}.`;
}

// A fence, also in a quote or as the first thing of a list's item. In words, `a` is no fence.
const FENCE = /^(?:[\s>]|[-*+]\s|\d{1,9}[.)]\s)*(`{3,}(?=[^`]*$)|~{3,})\s*(\S*)/;

/**
 * The first chart that does not fit, and why. A block inside a longer fence is only shown, so it is left.
 * ponytail: goes by lines. One shown by an indent of four is checked too, and one after a quoted block that
 * nobody closed is not; the app then shows its text. Use a Markdown parser if that ever matters.
 */
function wrongChart(body: string): string | undefined {
  let open: { fence: string; chart?: string[] } | undefined;
  let count = 0;
  for (const line of body.split(/\r\n?|\n/)) {
    const inside = line.replace(/^[\s>]+/, "");
    if (!open) {
      const [, fence, language] = FENCE.exec(line) ?? [];
      if (fence) open = { fence, ...(language?.toLowerCase() === "chart" && { chart: [] }) };
      if (open?.chart) count++;
    } else if (
      inside.startsWith(open.fence) &&
      !inside.trimEnd().replaceAll(open.fence[0] as string, "")
    ) {
      const wrong = open.chart && wrongIn(open.chart.join("\n"));
      if (wrong) return `Chart ${count}${wrong}`;
      open = undefined;
    } else open.chart?.push(inside);
  }
  return open?.chart && `Chart ${count} is not closed by a fence like the one it begins with.`;
}

function notTooLong(body: string): string {
  if (body.length <= MOST_CHARACTERS) return body;
  const [is, most] = [body.length, MOST_CHARACTERS].map(inWords);
  throw invalid(`That is ${is} characters. A document has ${most} at most. Nothing was saved.`);
}

/** A text as it is kept, or the reason why it cannot be. */
function checked(text: string): string {
  const body = notTooLong(oneEnding(text));
  if (!body.trim()) throw invalid("A document needs text.");
  // Postgres refuses it.
  if (body.includes("\0")) throw invalid("A document cannot have a NUL character.");
  const wrong = wrongChart(body);
  if (wrong) throw invalid(`${wrong} Nothing was saved.`);
  return body;
}

/** The text with each edit made in turn, or none of them. */
function edited(body: string, edits: readonly Edit[]): string {
  const sought = edits.reduce((sum, { oldText }) => sum + oldText.length, 0);
  if (sought > MOST_SOUGHT) {
    throw invalid(
      `The old texts are ${inWords(sought)} characters together, and one call takes ${inWords(MOST_SOUGHT)} at most. Edit in several calls, or send the whole text. Nothing was saved.`,
    );
  }
  return edits.reduce((text, edit, n) => {
    const [oldText, newText] = [edit.oldText, edit.newText].map(oneEnding) as [string, string];
    const at = text.indexOf(oldText);
    const no = (why: string) => invalid(`Edit ${n + 1}: its oldText is ${why} Nothing was saved.`);
    if (at < 0)
      throw no("not in the document. Read it again, and copy the text letter for letter.");
    if (text.indexOf(oldText, at + 1) >= 0) {
      throw no("there more than once. Add the words around the one you mean.");
    }
    // Here too, so that no edit is looked for in a text that the one before it blew up.
    return notTooLong(text.slice(0, at) + newText + text.slice(at + oldText.length));
  }, body);
}

const addVersion = (
  query: Query,
  { orgId, personId }: Person,
  id: string,
  n: number,
  body: string,
) =>
  query(
    `insert into document_version (org_id, person_id, document_id, n, body)
     values ($1, $2, $3, $4, $5)`,
    [orgId, personId, id, n, body],
  );

/** Keeps a new document. `session` is eve's, of the chat or job that made it. */
export async function writeDocument(
  person: Person,
  given: { title: string; body: string; session: string },
): Promise<Kept> {
  // Never cut: that counts an emoji as two, and could keep half of one. The tool and the table have the limit.
  const title = cleanText(given.title, Number.POSITIVE_INFINITY);
  if (!title) throw invalid("A document needs a title.");
  const body = checked(given.body);
  return transaction(person, async (query) => {
    const [row] = await query<Omit<Kept, "version">>(
      `insert into document (org_id, person_id, title, session_id)
       values ($1, $2, $3, $4) returning id, title`,
      [person.orgId, person.personId, title, given.session],
    );
    const made = row as Omit<Kept, "version">;
    await addVersion(query, person, made.id, 1, body);
    return { ...made, version: 1 };
  });
}

/** Adds a version: the newest with these edits, or a whole new text. The oldest beyond 50 go. */
export async function editDocument(
  person: Person,
  id: string,
  change: { edits: readonly Edit[] } | { body: string },
): Promise<Kept> {
  if (!UUID.test(id)) throw documentNotFound();
  return transaction(person, async (query) => {
    // Held until this is saved, so that another edit goes by the text that this one leaves.
    const [row] = await query<{ title: string }>(
      "select title from document where id = $1 for update",
      [id],
    );
    if (!row) throw documentNotFound();
    const [newest] = await query<{ n: number; body: string }>(
      "select n, body from document_version where document_id = $1 order by n desc limit 1",
      [id],
    );
    const { n, body: before } = newest as { n: number; body: string };
    const body = checked("edits" in change ? edited(before, change.edits) : change.body);
    // The same again would only push an old version out.
    if (body === before) return { id, title: row.title, version: n };
    const version = n + 1;
    await addVersion(query, person, id, version, body);
    await query("delete from document_version where document_id = $1 and n <= $2", [
      id,
      version - MOST_VERSIONS,
    ]);
    await query("update document set updated_at = now() where id = $1", [id]);
    return { id, title: row.title, version };
  });
}

/** One of the person's, with the text of its newest version or of the one asked for. */
export async function readDocument(person: Person, id: string, version?: number) {
  const rows = !UUID.test(id)
    ? []
    : await transaction(person, (query) =>
        query<{ title: string; updated_at: Date; n: number; made_at: Date; body: string | null }>(
          `select title, updated_at, n, made_at,
                  case when n = coalesce($2, max(n) over ()) then body end as body
             from document join document_version v on v.document_id = document.id
            where document.id = $1 order by n desc`,
          [id, version ?? null],
        ),
      );
  const [newest] = rows;
  const body = rows.find((row) => row.body !== null)?.body;
  if (!newest || !body) throw documentNotFound();
  return {
    ...{ id, title: newest.title, version: newest.n, updated: newest.updated_at.toISOString() },
    body,
    /** Those that are kept, the newest first. */
    versions: rows.map(({ n, made_at }) => ({ n, at: made_at.toISOString() })),
  };
}

/** The person's newest 100, by their last change. */
export async function documentsOf(person: Person): Promise<(Kept & { updated: string })[]> {
  const rows = await transaction(person, (query) =>
    query<Kept & { updated_at: Date }>(
      `select id, title, ${VERSION}, updated_at from document
       order by updated_at desc, id desc limit ${LISTED}`,
    ),
  );
  return rows.map(({ updated_at, ...one }) => ({ ...one, updated: updated_at.toISOString() }));
}
