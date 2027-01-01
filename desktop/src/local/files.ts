// The files that the person sends with a message, in a folder of that chat's in the workspace. Nothing
// here ever deletes one: they are the person's (README.md).
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { SentFile } from "../../../agent/lib/mac-link.ts";

/** In the workspace. In it each chat has one of its own, by its id. */
export const CHAT_FILES = "Chat files";
/** As large as the hub takes one (`VM_MAX_WRITE_BYTES`). */
const MOST_BYTES = 8 * 1024 * 1024;

/** Whether this is the file that the hub means: whole, and not changed on the way or since. */
export const isIt = (data: Uint8Array, { id }: SentFile) =>
  data.byteLength <= MOST_BYTES && createHash("sha256").update(data).digest("hex").startsWith(id);

/** Throws where a link is in the way: the agent can make one here, which would lead out of its sandbox. */
function folderOf(workspace: string, chat: string): string {
  mkdirSync(workspace, { recursive: true });
  let at = workspace;
  for (const part of [CHAT_FILES, chat.replace(/[^\w-]/g, "_")]) {
    at = join(at, part);
    mkdirSync(at, { recursive: true });
    if (!lstatSync(at).isDirectory()) throw new Error("a link is in the way");
  }
  return realpathSync(at);
}

/**
 * Puts a file in the chat's folder under its own name, or the next free one: never over another. One that
 * is there already stays the only one. Gives it with its place in the workspace, or nothing when it is not
 * there and there is no `data` to put.
 */
export function keep(workspace: string, chat: string, file: SentFile, data?: Uint8Array) {
  const folder = folderOf(workspace, chat);
  // A name only, and never a hidden file, which could be some program's settings.
  const clean =
    basename(file.name.replace(/[\p{Cc}\p{Bidi_Control}\\:]/gu, "")).replace(/^\.+/, "") || "file";
  const end = extname(clean);
  for (let n = 1; ; n++) {
    const name = n === 1 ? clean : `${clean.slice(0, clean.length - end.length)} ${n}${end}`;
    const at = join(folder, name);
    const place = join(CHAT_FILES, basename(folder), name);
    const there = lstatSync(at, { throwIfNoEntry: false });
    if (!there) {
      if (!data) return undefined;
      writeFileSync(at, data, { flag: "wx" });
      return { place, data };
    }
    const same = there.isFile() && there.size <= MOST_BYTES && readFileSync(at);
    if (same && isIt(same, file)) return { place, data: same };
  }
}
