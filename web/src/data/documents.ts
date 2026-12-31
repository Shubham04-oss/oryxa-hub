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

async function read<T>(name: "documents" | "document", path: string): Promise<T> {
  const answer = await hub<Partial<Record<typeof name, T>>>("GET", path).catch((error) => {
    // An older hub, one that is not theirs, or a version that is no longer kept.
    throw error instanceof HubError && error.status === 404 ? new NotAvailable() : error;
  });
  const found = answer[name];
  // An empty answer, as a proxy can give, is a failure like any other.
  if (!found) throw new Error(`no ${name} in the answer`);
  return found;
}

/** The newest 100. */
export const listDocuments = () => read<readonly Listed[]>("documents", "documents");

/** One at its newest version, or with the text of another. */
export function readDocument(id: string, version?: number): Promise<Opened> {
  const asked = version === undefined ? "" : `?version=${version}`;
  return read("document", `documents/${encodeURIComponent(id)}${asked}`);
}

/**
 * What a title is saved as: not hidden, and with room for 60 emoji in the 255 bytes a Mac takes. The
 * browser takes out what else its system does not allow.
 */
export function fileName(title: string): string {
  const name = title
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s/\\\p{Cc}]+/gu, " ")
    .replace(/^[ .]+/, "");
  return `${[...name].slice(0, 60).join("").trim() || "document"}.md`;
}
