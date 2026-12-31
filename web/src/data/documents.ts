// What the person's agents wrote for them (docs/design.md, "Documents"), to read, copy and download.
import { NotAvailable } from "../ui.tsx";
import { HubError } from "./auth.ts";
import { hub } from "./hub.ts";

/** A document as the agent's tool answers with it (agent/lib/document.ts). */
export type Kept = { id: string; title: string; version: number };
/** `version` is always the newest one's number. */
export type Listed = Kept & { updated: string };
/** With the text of the version that was asked for, and those that are kept, the newest first. */
export type Opened = Listed & { body: string; versions: readonly { n: number; at: string }[] };

/** Fires when a card shows a document that a reply wrote or changed, so that the panel reads again. */
export const documentChanges = new EventTarget();
export const documentsChanged = () => documentChanges.dispatchEvent(new Event("change"));

/** A 404 is an older hub, one that is not theirs, or a version that is no longer kept. */
const read = <T>(path: string) =>
  hub<T>("GET", path).catch((error) => {
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  });

/** The newest 100. */
export const listDocuments = async () =>
  (await read<{ documents: readonly Listed[] }>("documents")).documents;

/** One at its newest version, or with the text of another. */
export async function readDocument(id: string, version?: number): Promise<Opened> {
  const asked = version === undefined ? "" : `?version=${version}`;
  return (await read<{ document: Opened }>(`documents/${encodeURIComponent(id)}${asked}`)).document;
}

/** What a title is saved as. The browser takes out what else its system does not allow. */
export function fileName(title: string): string {
  const name = [...title.replace(/[\s/\\\p{Cc}]+/gu, " ").trim()].slice(0, 80).join("");
  return `${name || "document"}.md`;
}
