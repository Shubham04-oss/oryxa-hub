// The files the agent hands its person: a card in the chat, whose Download reads the file from their
// own cloud computer at that moment (hub-routes.ts), and the pictures on its choices (ticket.ts), read the
// same way. The hub keeps no copy.
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { Person } from "#lib/auth-person.ts";
import { resolveWorkspacePath, WORKSPACE_ROOT } from "#lib/cf-sandbox.ts";
import { VM_MAX_READ_FILE_BYTES, type VmClient, VmPathError } from "#lib/vm.ts";

/** What the card holds. By the hash, Download knows that the file is still the one handed over. */
export type SharedFile = {
  path: string;
  name: string;
  size: number;
  sha256: string;
  /** How many a PDF or a workbook has, where the computer could count them. */
  pages?: number;
  sheets?: number;
};

// No file's name in any of these: eve logs what a tool throws.
const gone = () => new VmPathError("not_found", "There is no such file in /workspace.");
const isFolder = () =>
  new VmPathError("is_directory", "That is a folder. Hand over one file, such as a zip of it.");
const isLink = () =>
  new VmPathError("not_a_file", "That is a link, or not a file. Give the file's own path.");
const tooLarge = (most: number) =>
  new VmPathError("file_too_large", `That is over ${most / 1024 / 1024} MB, the most it can be.`);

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
  { signal, most = VM_MAX_READ_FILE_BYTES }: { signal?: AbortSignal; most?: number } = {},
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
    else if (found.size > most) throw tooLarge(most);
  }
  // ponytail: held whole in memory, which 8 MB allows. Stream it once a file may be larger.
  const bytes = await vm.readFile(person, path, { signal });
  if (!bytes) throw gone();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = { path, name: nameOf(path), size: bytes.byteLength, sha256 };
  return { file, bytes: new Uint8Array(bytes) };
}

/** What is counted in which file, with what the computer's image has for it (vm/Dockerfile). */
const COUNTED = [
  [/\.pdf$/i, "pages", `pdfinfo "$FILE" | sed -n 's/^Pages: *//p'`],
  [
    /\.xls[xm]$/i,
    "sheets",
    `unzip -p "$FILE" xl/workbook.xml | grep -oE '<([A-Za-z0-9]+:)?sheet[[:space:]]' | wc -l`,
  ],
] as const;

/** How many pages or sheets are in it. Nothing for any other file, or where the computer can't tell. */
export async function countIn(
  vm: VmClient,
  person: Pick<Person, "orgId" | "personId">,
  path: string,
  signal?: AbortSignal,
): Promise<Pick<SharedFile, "pages" | "sheets">> {
  const [, what, command] = COUNTED.find(([ends]) => ends.test(path)) ?? [];
  if (!what) return {};
  // From the folder on, so that no name is taken for an option.
  const env = { FILE: `.${path.slice(WORKSPACE_ROOT.length)}` };
  const said = await vm
    .exec(person, { command, cwd: WORKSPACE_ROOT, env, timeoutMs: 5000, signal })
    .catch(() => undefined);
  const count = Number(/^\s*(\d{1,5})\s*$/.exec(said?.stdout ?? "")?.[1]);
  return count ? { [what]: count } : {};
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

/** The most a picture on a card may have: a few of them come at once, and each is drawn 118 pixels high. */
export const MOST_PICTURE_BYTES = 2 * 1024 * 1024;

/** How each kind of picture that a browser draws and that runs nothing begins. An SVG can hold anything. */
const PICTURES: readonly (readonly [type: string, begins: RegExp])[] = [
  ["image/png", /^89504e470d0a1a0a/],
  ["image/jpeg", /^ffd8ff/],
  ["image/webp", /^52494646.{8}57454250/],
];

/** The file as a picture, by what is in it and not by its name. Undefined where it is none. */
export function asPicture(bytes: Uint8Array<ArrayBuffer>): Response | undefined {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("hex");
  const type = PICTURES.find(([, begins]) => begins.test(head))?.[0];
  if (!type) return undefined;
  return new Response(bytes, {
    headers: {
      "content-type": type,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
