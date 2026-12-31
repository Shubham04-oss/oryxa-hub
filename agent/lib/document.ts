// What an agent wrote for its person to come back to: Markdown, with the versions before it
// (docs/schema.md, `document`). No refusal here quotes a document: eve logs what a tool throws.
import * as z from "zod";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { cleanText } from "#lib/brief.ts";
import { type Query, transaction } from "#lib/db.ts";

const MOST_CHARACTERS = 200_000;
const MOST_VERSIONS = 50;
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

const only = (keys: string) => ({
  error: ({ code }: { code?: string }) =>
    code === "unrecognized_keys" ? `only ${keys} are taken` : undefined,
});
/** The numbers of a ```chart block, which the web app draws (web/src/chart.tsx). */
const Chart = z
  .strictObject(
    {
      type: z.enum(["bar", "stacked", "line"]),
      title: z.string().min(1).max(120),
      unit: z.string().max(12).optional(),
      x: z.array(z.string()).min(2).max(60),
      series: z
        .array(
          z.strictObject(
            { name: z.string(), values: z.array(z.number().nullable()) },
            only("name and values"),
          ),
        )
        .min(1)
        .max(4),
    },
    only("type, title, unit, x and series"),
  )
  .superRefine(({ x, series }, ctx) => {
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
      if (fence) open = { fence, ...(language === "chart" && { chart: [] }) };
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

/** A text that can be kept, or the reason why not. */
function checked(body: string): string {
  if (!body.trim()) throw invalid("A document needs text.");
  if (body.length > MOST_CHARACTERS) {
    const [is, most] = [body.length, MOST_CHARACTERS].map((n) => n.toLocaleString("en"));
    throw invalid(`That is ${is} characters. A document has ${most} at most.`);
  }
  // Postgres refuses it.
  if (body.includes("\0")) throw invalid("A document cannot have a NUL character.");
  const wrong = wrongChart(body);
  if (wrong) throw invalid(`${wrong} Nothing was saved.`);
  return body;
}

/** The text with each edit made in turn, or none of them. */
function edited(body: string, edits: readonly Edit[]): string {
  return edits.reduce((text, { oldText, newText }, n) => {
    const at = text.indexOf(oldText);
    const no = (why: string) => invalid(`Edit ${n + 1}: its oldText is ${why} Nothing was saved.`);
    if (at < 0)
      throw no("not in the document. Read it again, and copy the text letter for letter.");
    if (text.indexOf(oldText, at + 1) >= 0) {
      throw no("there more than once. Add the words around the one you mean.");
    }
    return text.slice(0, at) + newText + text.slice(at + oldText.length);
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
  const title = cleanText(given.title, 120);
  if (!title) throw invalid("A document needs a title.");
  const body = checked(given.body);
  return transaction(person, async (query) => {
    const [row] = await query<{ id: string }>(
      `insert into document (org_id, person_id, title, session_id)
       values ($1, $2, $3, $4) returning id`,
      [person.orgId, person.personId, title, given.session],
    );
    const { id } = row as { id: string };
    await addVersion(query, person, id, 1, body);
    return { id, title, version: 1 };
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

/** What the chats or jobs with these sessions of eve's made, for a job's card. */
export const madeIn = (query: Query, sessions: string[]) =>
  query<Kept & { session: string }>(
    `select session_id as session, id, title, ${VERSION} from document
      where session_id = any($1) order by created_at, id`,
    [sessions],
  );
