// The files the agent hands its person: a card in the chat, whose Download reads the file from their
// own cloud computer at that moment (hub-routes.ts). The hub keeps no copy.
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { Person } from "#lib/auth-person.ts";
import { resolveWorkspacePath, WORKSPACE_ROOT } from "#lib/cf-sandbox.ts";
import { VM_MAX_READ_FILE_BYTES, type VmClient, VmPathError } from "#lib/vm.ts";

/** What the card holds. By the hash, Download knows that the file is still the one handed over. */
export type SharedFile = { path: string; name: string; size: number; sha256: string };

// No file's name in any of these: eve logs what a tool throws.
const gone = () => new VmPathError("not_found", "There is no such file in /workspace.");
const isFolder = () =>
  new VmPathError("is_directory", "That is a folder. Hand over one file, such as a zip of it.");
const isLink = () =>
  new VmPathError("not_a_file", "That is a link, or not a file. Give the file's own path.");
const tooLarge = () =>
  new VmPathError("file_too_large", "That is over 8 MB, the most a file to download can be.");

/** The name a download gets: nothing that ends a header's line, turns the letters round or is half a letter. */
const nameOf = (path: string) =>
  posix.basename(path).replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, "_");

/**
 * One file in the person's own `/workspace`, read whole now. Throws a `VmPathError` or a
 * `SandboxPathRefused` for anything else.
 */
export async function readShared(
  vm: VmClient,
  person: Pick<Person, "orgId" | "personId">,
  rawPath: string,
  signal?: AbortSignal,
): Promise<{ file: SharedFile; bytes: Uint8Array<ArrayBuffer> }> {
  const path = resolveWorkspacePath(rawPath);
  if (path === WORKSPACE_ROOT) throw isFolder();
  // The computer follows links into its other folder, /tmp/.eve, so no part of the path may be one.
  const parts = path.slice(WORKSPACE_ROOT.length + 1).split("/");
  for (const [index, part] of parts.entries()) {
    const at = posix.join(WORKSPACE_ROOT, ...parts.slice(0, index), part);
    const found = await vm.stat(person, at, { signal });
    if (!found.exists) throw gone();
    if (index < parts.length - 1) {
      if (!found.isDirectory) throw isLink();
    } else if (found.isDirectory) throw isFolder();
    else if (!found.isFile) throw isLink();
    else if (found.size > VM_MAX_READ_FILE_BYTES) throw tooLarge();
  }
  // ponytail: held whole in memory, which 8 MB allows. Stream it once a file may be larger.
  const bytes = await vm.readFile(person, path, { signal });
  if (!bytes) throw gone();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = { path, name: nameOf(path), size: bytes.byteLength, sha256 };
  return { file, bytes: new Uint8Array(bytes) };
}

/** The file as a download and never a page of ours, whatever is in it. */
export function asDownload(file: SharedFile, bytes: Uint8Array<ArrayBuffer>): Response {
  // For what does not read `filename*`: letters, digits and signs that need no escaping.
  const plain = file.name.replace(/[^\w.() -]/g, "_");
  const whole = encodeURIComponent(file.name).replace(
    /['()*]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return new Response(bytes, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${plain}"; filename*=UTF-8''${whole}`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
