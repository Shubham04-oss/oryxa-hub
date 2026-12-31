// Documents the agent writes and edits (ORY-432): listed in the panel, read by version, copied or
// downloaded as Markdown. Identity comes from the session cookie alone, through `hub`.
import { NotAvailable } from "../ui.tsx";
import { HubError } from "./auth.ts";
import { hub } from "./hub.ts";

export type DocumentSummary = {
  id: string;
  title: string;
  version: number;
  updated: string;
};

export type DocumentVersion = {
  n: number;
  at: string;
};

export type DocumentDetail = DocumentSummary & {
  body: string;
  versions: readonly DocumentVersion[];
};

/** What the `document` tool returns (`{ id, title, version }`), drawn on its card in chat. */
export type DocumentCardItem = {
  id: string;
  title: string;
  version: number;
};

/** Fired when a reply in this browser reveals a newly written or updated document. */
export type DocumentChange = { id: string; version: number; title?: string };

const listeners = new Set<(change: DocumentChange) => void>();

/** Calls back whenever a reply in this tab notes a document change; returns the way to unsubscribe. */
export function onDocumentsChange(listener: (change: DocumentChange) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function documentsChanged(change: DocumentChange): void {
  for (const listener of listeners) listener(change);
}

/** The person's newest 100 documents. Throws NotAvailable on a hub too old to offer documents. */
export async function listDocuments(): Promise<readonly DocumentSummary[]> {
  try {
    const data = await hub<{ documents?: readonly DocumentSummary[] }>("GET", "documents");
    return Array.isArray(data?.documents) ? data.documents : [];
  } catch (error) {
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  }
}

/**
 * One document, at its latest version or at `version`. Returns null when the document (or that
 * version) is gone (404).
 */
export async function readDocument(id: string, version?: number): Promise<DocumentDetail | null> {
  const query = version !== undefined ? `?version=${encodeURIComponent(String(version))}` : "";
  try {
    const data = await hub<{ document?: DocumentDetail }>(
      "GET",
      `documents/${encodeURIComponent(id)}${query}`,
    );
    const doc = data?.document;
    if (!doc) return null;
    return {
      id: doc.id ?? id,
      title: doc.title || "Untitled",
      version: typeof doc.version === "number" ? doc.version : (version ?? 1),
      updated: doc.updated ?? "",
      body: typeof doc.body === "string" ? doc.body : "",
      versions: Array.isArray(doc.versions) ? doc.versions : [],
    };
  } catch (error) {
    if (error instanceof HubError && error.status === 404) return null;
    throw error;
  }
}

/** Highest version number present in a document response (handles both latest and `?version=` shapes). */
export function latestVersionOf(doc: Pick<DocumentDetail, "version" | "versions">): number {
  return doc.versions.reduce((max, v) => Math.max(max, v.n), doc.version);
}

/** Versions sorted newest first, falling back to the current version if the list was omitted. */
export function sortedVersions(
  doc: Pick<DocumentDetail, "version" | "updated" | "versions">,
): readonly DocumentVersion[] {
  if (!doc.versions.length) return [{ n: doc.version, at: doc.updated }];
  return [...doc.versions].sort((a, b) => b.n - a.n);
}

// Unicode directional override/isolate controls that can disguise a file extension.
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// ASCII and C1 control characters, plus characters forbidden in macOS/Windows/Linux filenames.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it strips.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*]+/g;
// Windows reserved device names, which are refused even with an extension.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const MAX_CHARS = 80;
const MAX_BYTES = 180;
const encoder = new TextEncoder();

/** Truncates by Unicode code points so multi-byte characters and surrogate pairs are never split. */
function clampName(value: string): string {
  let out = "";
  let chars = 0;
  let bytes = 0;
  for (const ch of value) {
    const chBytes = encoder.encode(ch).byteLength;
    if (chars + 1 > MAX_CHARS || bytes + chBytes > MAX_BYTES) break;
    out += ch;
    chars += 1;
    bytes += chBytes;
  }
  return out;
}

/** Turns an untrusted document title into a safe `.md` filename across macOS, Linux and Windows. */
export function safeFilename(title: string): string {
  let name = title
    .replace(BIDI, "")
    .replace(UNSAFE, " ")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[. ]+|[. ]+$/g, "")
    .replace(/\.md$/i, "")
    .replace(/[. ]+$/g, "");
  name = clampName(name).replace(/^[. ]+|[. ]+$/g, "");
  if (RESERVED.test(name)) name = `document-${name}`;
  return `${name || "document"}.md`;
}

/** Saves a document's Markdown text as a local `.md` download with a safe filename. */
export function downloadDocument(title: string, body: string): void {
  const blob = new Blob([body], { type: "text/markdown;charset=utf-8" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = safeFilename(title);
  link.click();
  // The browser may begin to read it only after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
