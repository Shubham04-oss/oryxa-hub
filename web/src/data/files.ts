// The files the agent gave the person. Each stays on their cloud computer until they download or see it.
import { hub } from "./hub.ts";

/** A file as the agent's tool handed it over (agent/lib/shared-file.ts). */
export type GivenFile = {
  path: string;
  name: string;
  size: number;
  sha256: string;
  /** Of a PDF or a workbook, where the computer could count them. An older hub says none. */
  pages?: number;
  sheets?: number;
};

/** Has the browser save it. */
export function save(file: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  // The browser may begin to read it only after the click.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** Has the hub read the file from the computer now, and the browser save it. */
export async function downloadFile({ path, name, sha256 }: GivenFile): Promise<void> {
  // Not a plain link: a link could not say why there is no file.
  save(await hub("POST", "files", { path, sha256 }, (response) => response.blob()), name);
}

/** The picture on a choice, as the hub reads it from the computer now and has made sure that it is one. */
export const loadPicture = (path: string): Promise<Blob> =>
  hub("POST", "pictures", { path }, (response) => response.blob());
