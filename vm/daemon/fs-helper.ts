// Sandbox-confined filesystem operations for `/fs/*`, runnable either in-process (non-root tests)
// or as a persistent stdio JSON-line worker owned by the `agent` OS user so `0600`/`0700` files
// and directories created by `/exec` are always accessible to `/fs/*`.
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, readlink, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, posix, resolve } from "node:path";
import { createInterface } from "node:readline";

const MAX_SYMLINK_HOPS = 16;
export const FS_MAX_WRITE_BYTES = 8 * 1024 * 1024;
/** Whatever it stores it hands back: the files a person sends are read again on each model call. */
export const FS_MAX_READ_BYTES = FS_MAX_WRITE_BYTES;
const READ_CHUNK_BYTES = 64 * 1024;

export class PathRefused extends Error {
  override name = "PathRefused";
}

export type FsOperation =
  | "read"
  | "write"
  | "stat"
  | "list"
  | "mkdir"
  | "remove"
  | "prepare_cwd"
  | "ensure_workspace_perms";

export type FsRoots = {
  readonly workspaceRoot: string;
  readonly tempRoot: string;
};

export type FsResult = {
  readonly status: number;
  readonly body: Record<string, unknown>;
};

function isInsideRoot(candidate: string, roots: readonly string[]): boolean {
  return roots.some((root) => candidate === root || candidate.startsWith(`${root}/`));
}

function matchingRoot(candidate: string, roots: readonly string[]): string | undefined {
  return roots.find((root) => candidate === root || candidate.startsWith(`${root}/`));
}

/**
 * Confines any path strictly inside `allowedRoots`, walking every component with `lstat` so
 * neither `..`, intermediate directory symlinks, nor dangling final symlinks can escape.
 */
export async function confinePathForRoots(
  rawPath: string,
  allowedRoots: readonly string[],
  defaultRoot: string,
  depth = 0,
): Promise<string> {
  if (depth > MAX_SYMLINK_HOPS) {
    throw new PathRefused("Too many symlink levels while resolving path.");
  }
  if (!rawPath || rawPath.includes("\0")) {
    throw new PathRefused("Invalid file path.");
  }
  const normalized = posix.normalize(
    rawPath.startsWith("/") ? rawPath : posix.join(defaultRoot, rawPath),
  );
  const absolute = resolve(normalized);

  const realRoots = await Promise.all(
    allowedRoots.map((root) => realpath(root).catch(() => resolve(root))),
  );
  const allValidRoots = Array.from(new Set([...allowedRoots.map((r) => resolve(r)), ...realRoots]));

  const root = matchingRoot(absolute, allValidRoots);
  if (!root) {
    throw new PathRefused("Path is outside allowed sandbox directories.");
  }

  const rel = absolute.slice(root.length).replace(/^\/+/, "");
  const segments = rel ? rel.split("/") : [];
  let current = root;

  for (let i = 0; i < segments.length; i++) {
    current = resolve(current, segments[i] as string);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // Ancestor directory exists and was verified inside allowed roots; remaining segments are new.
        break;
      }
      throw error;
    }

    if (info.isSymbolicLink()) {
      const remaining = segments.slice(i + 1);
      try {
        const real = await realpath(current);
        if (!isInsideRoot(real, allValidRoots)) {
          throw new PathRefused("Symlink target escapes sandbox directories.");
        }
        if (remaining.length > 0) {
          await confinePathForRoots(
            resolve(real, ...remaining),
            allowedRoots,
            defaultRoot,
            depth + 1,
          );
        }
      } catch (error) {
        if (error instanceof PathRefused) throw error;
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          // Dangling symlink: resolve its link target and verify it cannot point outside allowed roots.
          const linkTarget = await readlink(current);
          const resolvedLink = resolve(dirname(current), linkTarget);
          const nextCandidate =
            remaining.length > 0 ? resolve(resolvedLink, ...remaining) : resolvedLink;
          await confinePathForRoots(nextCandidate, allowedRoots, defaultRoot, depth + 1);
        } else {
          throw new PathRefused("Unreadable symlink target.");
        }
      }
      break;
    }
  }

  // Final ancestor realpath verification as defense-in-depth (check root itself when targeting root).
  let probe = absolute === root ? absolute : dirname(absolute);
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe)) {
    const realAncestor = await realpath(probe);
    if (!isInsideRoot(realAncestor, allValidRoots)) {
      throw new PathRefused("Ancestor directory escapes sandbox directories.");
    }
  }

  return absolute;
}

/** Executes one confined `/fs/*` operation and returns an HTTP status + JSON body. */
export async function executeFsOperation(
  op: FsOperation,
  body: Record<string, unknown>,
  roots: FsRoots,
): Promise<FsResult> {
  const workspaceRoot = resolve(roots.workspaceRoot);
  const tempRoot = resolve(roots.tempRoot);
  const allowedRoots = [workspaceRoot, tempRoot] as const;
  const confinePath = (rawPath: string) =>
    confinePathForRoots(rawPath, allowedRoots, workspaceRoot);

  try {
    if (op === "read") {
      const target = await confinePath(String(body.path ?? ""));
      let info: Awaited<ReturnType<typeof stat>>;
      try {
        info = await stat(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return { status: 404, body: { ok: false, code: "not_found", error: "Path not found." } };
        }
        throw error;
      }
      if (info.isDirectory()) {
        return {
          status: 400,
          body: { ok: false, code: "is_directory", error: "Path is a directory." },
        };
      }
      if (!info.isFile()) {
        return {
          status: 400,
          body: { ok: false, code: "not_a_file", error: "Path is not a regular file." },
        };
      }
      if (info.size > FS_MAX_READ_BYTES) {
        return {
          status: 413,
          body: {
            ok: false,
            code: "file_too_large",
            error: "File exceeds maximum readable size (8 MiB).",
          },
        };
      }
      // Stream bounded chunks so a file growing after stat() can never OOM the worker.
      const fh = await open(target, "r");
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        for (;;) {
          const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
          const { bytesRead } = await fh.read(buf, 0, buf.length, null);
          if (bytesRead === 0) break;
          total += bytesRead;
          if (total > FS_MAX_READ_BYTES) {
            return {
              status: 413,
              body: {
                ok: false,
                code: "file_too_large",
                error: "File exceeds maximum readable size (8 MiB).",
              },
            };
          }
          chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
        }
      } finally {
        await fh.close();
      }
      const bytes = Buffer.concat(chunks, total);
      return {
        status: 200,
        body: {
          ok: true,
          contentBase64: bytes.toString("base64"),
          size: bytes.byteLength,
        },
      };
    }

    if (op === "write") {
      const batch = Array.isArray(body.files)
        ? (body.files as { path?: string; contentBase64?: string }[])
        : [
            {
              path: body.path as string | undefined,
              contentBase64: body.contentBase64 as string | undefined,
            },
          ];
      const maxEncodedLen = Math.ceil((FS_MAX_WRITE_BYTES + 3) * (4 / 3));
      const decoded: { target: string; data: Buffer }[] = [];
      let totalBytes = 0;
      for (const file of batch) {
        const encoded = String(file.contentBase64 ?? "");
        if (encoded.length > maxEncodedLen) {
          return {
            status: 413,
            body: {
              ok: false,
              code: "file_too_large",
              error: "Write payload exceeds maximum allowed size (8 MiB).",
            },
          };
        }
        const data = Buffer.from(encoded, "base64");
        totalBytes += data.byteLength;
        if (totalBytes > FS_MAX_WRITE_BYTES) {
          return {
            status: 413,
            body: {
              ok: false,
              code: "file_too_large",
              error: "Write payload exceeds maximum allowed size (8 MiB).",
            },
          };
        }
        const target = await confinePath(String(file.path ?? ""));
        decoded.push({ target, data });
      }
      for (const { target, data } of decoded) {
        await mkdir(dirname(target), { recursive: true });
        // Re-check final component with lstat right before write to prevent symlink TOCTOU.
        const existing = await lstat(target).catch(() => null);
        if (existing?.isSymbolicLink()) {
          await confinePath(target);
        }
        await writeFile(target, data);
      }
      return { status: 200, body: { ok: true, written: batch.length } };
    }

    if (op === "stat") {
      const target = await confinePath(String(body.path ?? ""));
      try {
        const info = await lstat(target);
        return {
          status: 200,
          body: {
            ok: true,
            exists: true,
            isFile: info.isFile(),
            isDirectory: info.isDirectory(),
            size: info.size,
            mtimeMs: info.mtimeMs,
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return {
            status: 200,
            body: {
              ok: true,
              exists: false,
              isFile: false,
              isDirectory: false,
              size: 0,
              mtimeMs: 0,
            },
          };
        }
        throw error;
      }
    }

    if (op === "list") {
      const target = await confinePath(String(body.path ?? workspaceRoot));
      const entries = await readdir(target, { withFileTypes: true });
      const items = await Promise.all(
        entries.map(async (entry) => {
          const info = await lstat(resolve(target, entry.name)).catch(() => null);
          return {
            name: entry.name,
            isFile: entry.isFile(),
            isDirectory: entry.isDirectory(),
            size: info?.size ?? 0,
          };
        }),
      );
      return { status: 200, body: { ok: true, entries: items } };
    }

    if (op === "mkdir") {
      const target = await confinePath(String(body.path ?? ""));
      await mkdir(target, { recursive: true });
      return { status: 200, body: { ok: true } };
    }

    if (op === "prepare_cwd") {
      const target = await confinePath(String(body.path ?? workspaceRoot));
      await mkdir(target, { recursive: true });
      return { status: 200, body: { ok: true, path: target } };
    }

    if (op === "ensure_workspace_perms") {
      await mkdir(workspaceRoot, { recursive: true });
      await chmod(workspaceRoot, 0o2775);
      return { status: 200, body: { ok: true } };
    }

    if (op === "remove") {
      const target = await confinePath(String(body.path ?? ""));
      const realWorkspace = await realpath(workspaceRoot).catch(() => workspaceRoot);
      const realTemp = await realpath(tempRoot).catch(() => tempRoot);
      if (
        target === workspaceRoot ||
        target === tempRoot ||
        target === realWorkspace ||
        target === realTemp
      ) {
        throw new PathRefused("Cannot remove sandbox root directory.");
      }
      await rm(target, {
        force: Boolean(body.force),
        recursive: Boolean(body.recursive),
      });
      return { status: 200, body: { ok: true } };
    }

    return { status: 404, body: { ok: false, code: "not_found", error: "Unknown fs endpoint." } };
  } catch (error) {
    if (error instanceof PathRefused) {
      return {
        status: 403,
        body: { ok: false, code: "path_outside_sandbox", error: error.message },
      };
    }
    return {
      status: 500,
      body: { ok: false, code: "daemon_error", error: "Internal container error." },
    };
  }
}

function parseCliRoots(argv: readonly string[]): FsRoots {
  let workspaceRoot = "/workspace";
  let tempRoot = "/tmp/.eve";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--workspace" && typeof argv[i + 1] === "string") {
      workspaceRoot = argv[i + 1] as string;
      i += 1;
    } else if (argv[i] === "--temp" && typeof argv[i + 1] === "string") {
      tempRoot = argv[i + 1] as string;
      i += 1;
    }
  }
  return { workspaceRoot: resolve(workspaceRoot), tempRoot: resolve(tempRoot) };
}

if (import.meta.main) {
  // Scrub any accidental token env vars defensively.
  delete process.env.DAEMON_TOKEN;
  delete process.env.ORYXA_DAEMON_TOKEN;

  const roots = parseCliRoots(process.argv.slice(2));
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  const VALID_OPS = new Set<FsOperation>([
    "read",
    "write",
    "stat",
    "list",
    "mkdir",
    "remove",
    "prepare_cwd",
    "ensure_workspace_perms",
  ]);

  let inFlight = 0;
  let inputClosed = false;
  const maybeExit = () => {
    if (inputClosed && inFlight === 0) process.exit(0);
  };

  rl.on("line", (line) => {
    if (!line.trim()) return;
    let parsed: { id?: unknown; op?: unknown; body?: unknown };
    try {
      parsed = JSON.parse(line) as { id?: unknown; op?: unknown; body?: unknown };
    } catch {
      return;
    }
    if (typeof parsed.id !== "number") return;
    const id = parsed.id;
    const op = parsed.op;
    if (typeof op !== "string" || !VALID_OPS.has(op as FsOperation)) {
      process.stdout.write(
        `${JSON.stringify({ id, status: 404, body: { ok: false, code: "not_found", error: "Unknown fs endpoint." } })}\n`,
      );
      return;
    }
    const body =
      parsed.body && typeof parsed.body === "object" && !Array.isArray(parsed.body)
        ? (parsed.body as Record<string, unknown>)
        : {};

    inFlight += 1;
    void executeFsOperation(op as FsOperation, body, roots)
      .then((result) => {
        process.stdout.write(`${JSON.stringify({ id, status: result.status, body: result.body })}\n`);
      })
      .catch(() => {
        process.stdout.write(
          `${JSON.stringify({ id, status: 500, body: { ok: false, code: "daemon_error", error: "Internal container error." } })}\n`,
        );
      })
      .finally(() => {
        inFlight -= 1;
        maybeExit();
      });
  });

  rl.on("close", () => {
    inputClosed = true;
    maybeExit();
  });
}
