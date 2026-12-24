// Per-user container daemon listening on :8080 inside Cloudflare Containers.
// Provides /health, /exec, /exec/ws, /fs/*, /browser/*, /backup/*, and /display (RFB WebSocket bridge).
import { type ChildProcess, spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, connect as netConnect, type Socket } from "node:net";
import { dirname, posix, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Browser, ElementHandle, Page } from "playwright-core";
import type { RawData, WebSocket as WsSocket } from "ws";
import { checkOutboundUrl } from "../src/auth.ts";
import { RfbClientFilter, RfbProtocolError } from "./rfb.ts";

// Capture and immediately scrub DAEMON_TOKEN from process.env so child processes (Chromium, Xvnc,
// shells) can never inherit it.
const BOOT_DAEMON_TOKEN = process.env.DAEMON_TOKEN ?? "";
delete process.env.DAEMON_TOKEN;

const DEFAULT_PORT = Number(process.env.PORT ?? 8080);
const DEFAULT_WORKSPACE_ROOT = "/workspace";
const DEFAULT_TEMP_ROOT = "/tmp/.eve";
const DEFAULT_BROWSER_PROFILE_DIR =
  process.env.ORYXA_BROWSER_PROFILE ?? "/home/vm/.oryxa/browser-profile";
const DEFAULT_EXEC_USER = process.env.ORYXA_EXEC_USER?.trim() || undefined;
const DEFAULT_HUB_DOMAIN = process.env.HUB_DOMAIN;
const MAX_CHARS = 50_000;
const STEP_MS = 10_000;
export const EXEC_MAX_TIMEOUT_MS = 30 * 60 * 1000;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_SYMLINK_HOPS = 16;

const SECRET_FIELD_SELECTOR = [
  "input[type=password]",
  ...["password", "one-time-code", "cc-"].map((hint) => `input[autocomplete*="${hint}" i]`),
].join(", ");

const PROFILE_EXCLUDES = [
  "--exclude=Cache",
  "--exclude=Code Cache",
  "--exclude=GPUCache",
  "--exclude=GrShaderCache",
  "--exclude=ShaderCache",
  "--exclude=Service Worker/CacheStorage",
  "--exclude=Service Worker/ScriptCache",
  "--exclude=Crashpad",
  "--exclude=SingletonLock",
  "--exclude=SingletonSocket",
  "--exclude=SingletonCookie",
];

type Control = "agent" | "person";

export class PathRefused extends Error {
  override name = "PathRefused";
}

class PageRefused extends Error {
  override name = "PageRefused";
}

class PageHeld extends PageRefused {
  override name = "PageHeld";
}

export class OfflineIsolationError extends Error {
  override name = "OfflineIsolationError";
}

export class UnsafeArchiveError extends Error {
  override name = "UnsafeArchiveError";
}

/** Constant-time check for the per-boot daemon secret passed in `x-daemon-token`. */
export function isValidDaemonToken(
  provided: string | string[] | undefined,
  expected: string,
): boolean {
  if (!expected || typeof provided !== "string") return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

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

function unescapeTarField(raw: string): string {
  // Unescapes GNU tar --quoting-style=escape sequences (e.g. `\ `, `\\`, `\n`).
  return raw.replace(/\\(.)/g, (_, ch: string) => ch);
}

function normalizeArchiveMember(rawPath: string): string {
  const path = unescapeTarField(rawPath);
  if (!path || path.includes("\0") || rawPath.includes("\\0") || rawPath.includes("\\n")) {
    throw new UnsafeArchiveError("Archive contains an invalid member path.");
  }
  if (path.startsWith("/")) {
    throw new UnsafeArchiveError("Archive contains an absolute path.");
  }
  const segments = path.split("/");
  if (segments.includes("..")) {
    throw new UnsafeArchiveError("Archive contains parent directory traversal.");
  }
  const cleaned = path.replace(/^\.\/+/, "").replace(/\/+$/, "");
  return cleaned === "." ? "" : cleaned;
}

/**
 * Validates GNU tar `--quoting-style=escape -tv` output before extraction.
 * Refuses `..`, absolute paths, absolute or escaping symlinks/hardlinks, device/FIFO nodes,
 * and entries traversing through symlink directories.
 */
export function validateTarListing(listing: string): void {
  const symlinkDirs = new Set<string>();
  const lines = listing.split("\n");
  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, "");
    if (!line) continue;
    const typeChar = line[0];
    if (typeChar !== "-" && typeChar !== "d" && typeChar !== "l" && typeChar !== "h") {
      throw new UnsafeArchiveError(`Unsupported archive entry type: ${String(typeChar)}.`);
    }
    const match = /^[dlh-]\S+\s+\S+\s+\d+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/.exec(line);
    if (!match) {
      throw new UnsafeArchiveError("Malformed tar listing line.");
    }
    const rest = match[1] as string;

    const assertNoSymlinkAncestor = (cleanPath: string) => {
      const parts = cleanPath.split("/").filter(Boolean);
      let prefix = "";
      for (let i = 0; i < parts.length - 1; i++) {
        prefix = prefix ? `${prefix}/${parts[i]}` : (parts[i] as string);
        if (symlinkDirs.has(prefix)) {
          throw new UnsafeArchiveError("Archive traverses through a symlink directory.");
        }
      }
    };

    if (typeChar === "l") {
      const arrow = rest.indexOf(" -> ");
      if (arrow <= 0) {
        throw new UnsafeArchiveError("Malformed symlink entry in archive.");
      }
      const memberClean = normalizeArchiveMember(rest.slice(0, arrow));
      const targetRaw = unescapeTarField(rest.slice(arrow + 4));
      if (!targetRaw || targetRaw.includes("\0") || targetRaw.startsWith("/")) {
        throw new UnsafeArchiveError("Archive contains an absolute or empty symlink target.");
      }
      assertNoSymlinkAncestor(memberClean);
      const memberDir = memberClean.includes("/") ? posix.dirname(memberClean) : "";
      const resolvedTarget = posix.normalize(
        memberDir ? posix.join(memberDir, targetRaw) : targetRaw,
      );
      if (
        resolvedTarget === ".." ||
        resolvedTarget.startsWith("../") ||
        resolvedTarget.startsWith("/")
      ) {
        throw new UnsafeArchiveError("Archive symlink escapes target directory.");
      }
      if (memberClean) symlinkDirs.add(memberClean);
      continue;
    }

    if (typeChar === "h") {
      const sep = rest.indexOf(" link to ");
      if (sep <= 0) {
        throw new UnsafeArchiveError("Malformed hardlink entry in archive.");
      }
      const memberClean = normalizeArchiveMember(rest.slice(0, sep));
      const targetClean = normalizeArchiveMember(rest.slice(sep + 9));
      assertNoSymlinkAncestor(memberClean);
      assertNoSymlinkAncestor(targetClean);
      continue;
    }

    const memberClean = normalizeArchiveMember(rest);
    if (memberClean) assertNoSymlinkAncestor(memberClean);
  }
}

export type BrowserStepRequest = {
  readonly action: "open" | "look" | "act";
  readonly body: Record<string, unknown>;
  readonly signal: AbortSignal;
  readonly assertAgentControl: () => void;
};

export type DaemonOptions = {
  readonly port?: number;
  readonly host?: string;
  readonly daemonToken?: string;
  readonly workspaceRoot?: string;
  readonly tempRoot?: string;
  readonly browserProfileDir?: string;
  readonly execUser?: string;
  readonly hubDomain?: string;
  readonly unshareBin?: string;
  readonly tarBin?: string;
  /** Optional test hook replacing Playwright execution for deterministic takeover tests. */
  readonly browserStepRunner?: (
    req: BrowserStepRequest,
  ) => Promise<{ url: string; title: string; text: string; truncated: boolean }>;
};

export type DaemonInstance = {
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
};

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBodyBytes(req: IncomingMessage, maxBytes = 64 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("Request body too large.");
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJson<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const raw = await readBodyBytes(req, 16 * 1024 * 1024);
  if (raw.length === 0) return {} as T;
  return JSON.parse(raw.toString("utf8")) as T;
}

function siteOf(address: string): string {
  try {
    const url = new URL(address.includes("://") ? address : `https://${address}`);
    return /^https?:$/.test(url.protocol) ? url.host.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

function scrubBrowserError(error: unknown): { status: number; code: string; error: string } {
  if (error instanceof PageHeld) {
    return { status: 409, code: "page_held", error: error.message };
  }
  if (error instanceof PageRefused) {
    return { status: 400, code: "page_refused", error: error.message };
  }
  const { name, message } = error instanceof Error ? error : new Error();
  const netCode = /net::ERR_\w+/.exec(message)?.[0];
  if (netCode) {
    return { status: 502, code: "navigation_failed", error: `The page did not open (${netCode}).` };
  }
  if (name === "TimeoutError") {
    return { status: 504, code: "timeout", error: "The page took too long. Look at it again." };
  }
  return {
    status: 500,
    code: "browser_error",
    error: `That did not work in the browser (${name}). Look at the page again.`,
  };
}

function buildSafeExecEnv(
  callerEnv: Record<string, string>,
  network: "offline" | "online",
  execUser: string | undefined,
): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: execUser ? `/home/${execUser}` : (process.env.HOME ?? "/home/agent"),
    LANG: "C.UTF-8",
    AI_AGENT: "eve",
  };
  for (const [key, value] of Object.entries(callerEnv)) {
    if (!ENV_KEY_PATTERN.test(key)) continue;
    if (key === "DAEMON_TOKEN" || key === "ORYXA_DAEMON_TOKEN") continue;
    if (typeof value !== "string" || value.includes("\0")) continue;
    env[key] = value;
  }
  // Never leak DAEMON_TOKEN into child processes.
  delete env.DAEMON_TOKEN;
  delete env.ORYXA_DAEMON_TOKEN;
  if (network === "offline") {
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.ALL_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;
    delete env.all_proxy;
    env.ORYXA_SANDBOX_NETWORK = "offline";
  } else {
    env.ORYXA_SANDBOX_NETWORK = "online";
  }
  return env;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

/** Creates and starts the container daemon HTTP + WebSocket server. */
export async function createDaemonServer(options: DaemonOptions = {}): Promise<DaemonInstance> {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? "0.0.0.0";
  const daemonToken = options.daemonToken ?? BOOT_DAEMON_TOKEN;
  const workspaceRoot = resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const tempRoot = resolve(options.tempRoot ?? DEFAULT_TEMP_ROOT);
  const browserProfileDir = resolve(options.browserProfileDir ?? DEFAULT_BROWSER_PROFILE_DIR);
  const execUser = options.execUser !== undefined ? options.execUser || undefined : DEFAULT_EXEC_USER;
  const hubDomain = options.hubDomain ?? DEFAULT_HUB_DOMAIN;
  const unshareBin = options.unshareBin ?? "/usr/bin/unshare";
  const tarBin = options.tarBin ?? "/usr/bin/tar";
  const allowedRoots = [workspaceRoot, tempRoot] as const;

  let control: Control = "agent";
  const currentControl = (): Control => control;
  let xvncProc: ChildProcess | null = null;
  let openboxProc: ChildProcess | null = null;
  let chromiumProc: ChildProcess | null = null;
  let browserQueue: Promise<unknown> = Promise.resolve();
  let activeBrowserAbort: AbortController | null = null;
  let activeBrowserPromise: Promise<unknown> | null = null;
  let activeTabId: string | undefined;
  const activeExecChildren = new Set<ChildProcess>();

  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(tempRoot, { recursive: true });

  const confinePath = (rawPath: string) =>
    confinePathForRoots(rawPath, allowedRoots, workspaceRoot);

  async function ensureSharedDir(dirPath: string): Promise<void> {
    const missing: string[] = [];
    let cursor = dirPath;
    while (!existsSync(cursor)) {
      missing.push(cursor);
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    await mkdir(dirPath, { recursive: true });
    if (execUser) {
      for (let i = missing.length - 1; i >= 0; i--) {
        await chmod(missing[i] as string, 0o2775).catch(() => {});
      }
    }
  }

  function killProcessGroup(child: ChildProcess): void {
    if (!child.pid) return;
    if (execUser) {
      // When daemon runs as `vm` and child runs as `agent`, signal via sudo as `agent`.
      const killer = spawn(
        "sudo",
        ["-n", "-u", execUser, "-g", execUser, "--", "/usr/bin/kill", "-KILL", "--", `-${child.pid}`],
        { stdio: "ignore" },
      );
      killer.on("error", () => {});
    }
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }

  /** Verifies that `unshare -rn` network isolation works; throws `OfflineIsolationError` if not. */
  async function verifyOfflineIsolation(): Promise<void> {
    const ok = await new Promise<boolean>((resolveCheck) => {
      const cmd = execUser ? "sudo" : unshareBin;
      const args = execUser
        ? [
            "-n",
            "-u",
            execUser,
            "-g",
            execUser,
            "--",
            "/usr/bin/env",
            "-i",
            "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            unshareBin,
            "-rn",
            "--",
            "/usr/bin/true",
          ]
        : ["-rn", "--", "/usr/bin/true"];
      const probe = spawn(cmd, args, { stdio: "ignore" });
      probe.on("error", () => resolveCheck(false));
      probe.on("close", (code) => resolveCheck(code === 0));
    });
    if (!ok) {
      throw new OfflineIsolationError(
        "Offline network isolation (unshare -rn) is unavailable; refusing to run command with network access.",
      );
    }
  }

  function spawnShell(params: {
    command: string;
    cwd: string;
    env: Record<string, string>;
    network: "offline" | "online";
  }): ChildProcess {
    const safeEnv = buildSafeExecEnv(params.env, params.network, execUser);
    const bashBin = existsSync("/usr/bin/bash") ? "/usr/bin/bash" : "/bin/bash";

    let child: ChildProcess;
    if (execUser) {
      const envArgs = Object.entries(safeEnv).map(([k, v]) => `${k}=${v}`);
      const targetArgs =
        params.network === "offline"
          ? [unshareBin, "-rn", "--", bashBin, "-lc", params.command]
          : [bashBin, "-lc", params.command];
      child = spawn(
        "sudo",
        ["-n", "-u", execUser, "-g", execUser, "--", "/usr/bin/env", "-i", ...envArgs, ...targetArgs],
        { cwd: params.cwd, detached: true, stdio: ["pipe", "pipe", "pipe"] },
      );
    } else if (params.network === "offline") {
      // Fail closed: invoke unshare -rn directly with ZERO fallback to plain bash.
      child = spawn(unshareBin, ["-rn", "--", bashBin, "-lc", params.command], {
        cwd: params.cwd,
        env: safeEnv,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } else {
      child = spawn(bashBin, ["-lc", params.command], {
        cwd: params.cwd,
        env: safeEnv,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }

    // Never let an early-exiting child crash the daemon with EPIPE on stdin writes.
    child.stdin?.on("error", () => {});
    activeExecChildren.add(child);
    const untrack = () => activeExecChildren.delete(child);
    child.once("close", untrack);
    child.once("error", untrack);
    return child;
  }

  function resolveExecTimeout(raw?: number): number {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return EXEC_MAX_TIMEOUT_MS;
    return Math.min(Math.max(Math.trunc(raw), 1_000), EXEC_MAX_TIMEOUT_MS);
  }

  async function handleExec(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJson<{
      command?: string;
      cwd?: string;
      env?: Record<string, string>;
      stdinBase64?: string;
      stdin?: string;
      timeoutMs?: number;
      network?: "offline" | "online";
    }>(req);

    if (typeof body.command !== "string" || body.command.length === 0) {
      return sendJson(res, 400, {
        ok: false,
        code: "invalid_command",
        error: "Command is required.",
      });
    }
    const cwd = body.cwd ? await confinePath(body.cwd) : workspaceRoot;
    await mkdir(cwd, { recursive: true });
    const network = body.network === "online" ? "online" : "offline";
    if (network === "offline") {
      await verifyOfflineIsolation();
    }
    const timeoutMs = resolveExecTimeout(body.timeoutMs);
    const streaming = (req.headers.accept ?? "").includes("application/x-ndjson");

    const child = spawnShell({
      command: body.command,
      cwd,
      env: body.env ?? {},
      network,
    });

    if (child.stdin) {
      if (typeof body.stdinBase64 === "string" && body.stdinBase64.length > 0) {
        child.stdin.end(Buffer.from(body.stdinBase64, "base64"));
      } else if (typeof body.stdin === "string" && body.stdin.length > 0) {
        child.stdin.end(body.stdin);
      } else {
        child.stdin.end();
      }
    }

    let finished = false;
    const onDisconnect = () => {
      if (!finished) killProcessGroup(child);
    };
    const timer = setTimeout(onDisconnect, timeoutMs);
    timer.unref();
    res.on("close", onDisconnect);
    req.socket?.on("close", onDisconnect);

    if (streaming) {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.flushHeaders();
      child.stdout?.on("data", (chunk: Buffer) => {
        if (!res.writableEnded) {
          res.write(`${JSON.stringify({ stream: "stdout", data: chunk.toString("base64") })}\n`);
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (!res.writableEnded) {
          res.write(`${JSON.stringify({ stream: "stderr", data: chunk.toString("base64") })}\n`);
        }
      });
      const finishStream = (exitCode: number) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (!res.writableEnded) {
          res.write(`${JSON.stringify({ exitCode })}\n`);
          res.end();
        }
      };
      child.once("close", (code) => finishStream(code ?? 137));
      child.once("error", () => finishStream(127));
      return;
    }

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => outChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));
    const exitCode = await new Promise<number>((resolveExit) => {
      child.once("close", (code) => resolveExit(code ?? 137));
      child.once("error", () => resolveExit(127));
    });
    finished = true;
    clearTimeout(timer);

    sendJson(res, 200, {
      ok: true,
      exitCode,
      stdout: Buffer.concat(outChunks).toString("utf8"),
      stderr: Buffer.concat(errChunks).toString("utf8"),
    });
  }

  /** Interactive bidirectional streaming shell over WebSocket `/exec/ws`. */
  function attachExecWebSocket(ws: WsSocket): void {
    let child: ChildProcess | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const sendWs = (payload: Record<string, unknown>) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const cleanup = () => {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (child) {
        killProcessGroup(child);
        child = null;
      }
    };

    ws.on("close", cleanup);
    ws.on("error", cleanup);

    ws.on("message", async (raw: RawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawDataToBuffer(raw).toString("utf8")) as Record<string, unknown>;
      } catch {
        sendWs({ type: "error", code: "invalid_message", error: "Malformed JSON message." });
        ws.close(1002, "Malformed JSON");
        return;
      }

      if (msg.type === "start") {
        if (child) {
          sendWs({ type: "error", code: "already_started", error: "Process already started." });
          return;
        }
        const command = typeof msg.command === "string" ? msg.command : "";
        if (!command) {
          sendWs({ type: "error", code: "invalid_command", error: "Command is required." });
          ws.close(1008, "Command required");
          return;
        }
        try {
          const cwd =
            typeof msg.cwd === "string" && msg.cwd ? await confinePath(msg.cwd) : workspaceRoot;
          await mkdir(cwd, { recursive: true });
          const network = msg.network === "online" ? "online" : "offline";
          if (network === "offline") {
            await verifyOfflineIsolation();
          }
          if (closed) return;
          const timeoutMs = resolveExecTimeout(
            typeof msg.timeoutMs === "number" ? msg.timeoutMs : undefined,
          );
          const spawned = spawnShell({
            command,
            cwd,
            env: (msg.env as Record<string, string> | undefined) ?? {},
            network,
          });
          child = spawned;
          timer = setTimeout(() => {
            if (child === spawned) killProcessGroup(spawned);
          }, timeoutMs);
          timer.unref();

          sendWs({ type: "started" });

          spawned.stdout?.on("data", (chunk: Buffer) => {
            sendWs({ type: "stdout", data: chunk.toString("base64") });
          });
          spawned.stderr?.on("data", (chunk: Buffer) => {
            sendWs({ type: "stderr", data: chunk.toString("base64") });
          });
          const onExit = (exitCode: number) => {
            if (timer) {
              clearTimeout(timer);
              timer = null;
            }
            if (child === spawned) child = null;
            sendWs({ type: "exit", exitCode });
            if (ws.readyState === ws.OPEN) ws.close(1000, "Done");
          };
          spawned.once("close", (code) => onExit(code ?? 137));
          spawned.once("error", () => onExit(127));
        } catch (error) {
          if (error instanceof PathRefused) {
            sendWs({ type: "error", code: "path_outside_sandbox", error: error.message });
          } else if (error instanceof OfflineIsolationError) {
            sendWs({ type: "error", code: "offline_isolation_unavailable", error: error.message });
          } else {
            sendWs({ type: "error", code: "daemon_error", error: "Failed to start command." });
          }
          if (ws.readyState === ws.OPEN) ws.close(1008, "Start failed");
        }
        return;
      }

      if (msg.type === "stdin" && typeof msg.data === "string") {
        if (child?.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
          child.stdin.write(Buffer.from(msg.data, "base64"));
        }
        return;
      }

      if (msg.type === "stdin_eof") {
        if (child?.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
          child.stdin.end();
        }
        return;
      }

      if (msg.type === "kill") {
        if (child) killProcessGroup(child);
      }
    });
  }

  // --- /fs/* endpoints ---

  async function handleFs(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJson<Record<string, unknown>>(req);
    if (pathname === "/fs/read") {
      const target = await confinePath(String(body.path ?? ""));
      let info: Awaited<ReturnType<typeof stat>>;
      try {
        info = await stat(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return sendJson(res, 404, { ok: false, code: "not_found", error: "Path not found." });
        }
        throw error;
      }
      if (info.isDirectory()) {
        return sendJson(res, 400, { ok: false, code: "is_directory", error: "Path is a directory." });
      }
      const bytes = await readFile(target);
      return sendJson(res, 200, {
        ok: true,
        contentBase64: bytes.toString("base64"),
        size: bytes.byteLength,
      });
    }

    if (pathname === "/fs/write") {
      const batch = Array.isArray(body.files)
        ? (body.files as { path?: string; contentBase64?: string }[])
        : [
            {
              path: body.path as string | undefined,
              contentBase64: body.contentBase64 as string | undefined,
            },
          ];
      for (const file of batch) {
        const target = await confinePath(String(file.path ?? ""));
        await ensureSharedDir(dirname(target));
        // Re-check final component with lstat right before write to prevent symlink TOCTOU.
        const existing = await lstat(target).catch(() => null);
        if (existing?.isSymbolicLink()) {
          await confinePath(target);
        }
        const data = Buffer.from(String(file.contentBase64 ?? ""), "base64");
        await writeFile(target, data);
        if (execUser) {
          // Ensure group-writable so `agent` can edit files written by `vm` in setgid /workspace.
          await chmod(target, 0o664).catch(() => {});
        }
      }
      return sendJson(res, 200, { ok: true, written: batch.length });
    }

    if (pathname === "/fs/stat") {
      const target = await confinePath(String(body.path ?? ""));
      try {
        const info = await lstat(target);
        return sendJson(res, 200, {
          ok: true,
          exists: true,
          isFile: info.isFile(),
          isDirectory: info.isDirectory(),
          size: info.size,
          mtimeMs: info.mtimeMs,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return sendJson(res, 200, {
            ok: true,
            exists: false,
            isFile: false,
            isDirectory: false,
            size: 0,
            mtimeMs: 0,
          });
        }
        throw error;
      }
    }

    if (pathname === "/fs/list") {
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
      return sendJson(res, 200, { ok: true, entries: items });
    }

    if (pathname === "/fs/mkdir") {
      const target = await confinePath(String(body.path ?? ""));
      await ensureSharedDir(target);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/fs/remove") {
      const target = await confinePath(String(body.path ?? ""));
      if (target === workspaceRoot || target === tempRoot) {
        throw new PathRefused("Cannot remove sandbox root directory.");
      }
      await rm(target, {
        force: Boolean(body.force),
        recursive: Boolean(body.recursive),
      });
      return sendJson(res, 200, { ok: true });
    }

    sendJson(res, 404, { ok: false, code: "not_found", error: "Unknown fs endpoint." });
  }

  // --- /browser/*: lazy Xvnc + openbox + headful Chromium over 127.0.0.1:9222 ---

  function assertAgentControl(signal?: AbortSignal): void {
    if (currentControl() === "person" || signal?.aborted) {
      throw new PageHeld(
        "The person has the page now. Say what you are waiting for and stop: they will give it back.",
      );
    }
  }

  function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
      return Promise.reject(
        new PageHeld(
          "The person has the page now. Say what you are waiting for and stop: they will give it back.",
        ),
      );
    }
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const onAbort = () => {
        rejectPromise(
          new PageHeld(
            "The person has the page now. Say what you are waiting for and stop: they will give it back.",
          ),
        );
      };
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolvePromise(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          rejectPromise(error);
        },
      );
    });
  }

  async function ensureBrowserRunning(): Promise<void> {
    if (!xvncProc || xvncProc.exitCode !== null) {
      xvncProc = spawn(
        "Xvnc",
        [
          ":99",
          "-geometry",
          "1280x800",
          "-depth",
          "24",
          "-localhost",
          "-SecurityTypes",
          "None",
          "-rfbport",
          "5900",
        ],
        { stdio: "ignore" },
      );
      xvncProc.on("error", () => {});
      await delay(400);
    }
    if (!openboxProc || openboxProc.exitCode !== null) {
      openboxProc = spawn("openbox", [], {
        env: { ...process.env, DISPLAY: ":99" },
        stdio: "ignore",
      });
      openboxProc.on("error", () => {});
      await delay(200);
    }
    if (!chromiumProc || chromiumProc.exitCode !== null) {
      await mkdir(browserProfileDir, { recursive: true, mode: 0o700 });
      await chmod(browserProfileDir, 0o700).catch(() => {});
      const { chromium } = await import("playwright-core");
      chromiumProc = spawn(
        chromium.executablePath(),
        [
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-dev-shm-usage",
          "--window-size=1280,800",
          "--remote-debugging-address=127.0.0.1",
          "--remote-debugging-port=9222",
          `--user-data-dir=${browserProfileDir}`,
          "about:blank",
        ],
        { env: { ...process.env, DISPLAY: ":99" }, stdio: "ignore" },
      );
      chromiumProc.on("error", () => {});
      for (let i = 0; i < 60; i++) {
        const ok = await fetch("http://127.0.0.1:9222/json/version")
          .then((r) => r.ok)
          .catch(() => false);
        if (ok) break;
        await delay(150);
      }
    }
  }

  async function stopProcessGracefully(proc: ChildProcess | null, waitMs: number): Promise<void> {
    if (!proc || proc.exitCode !== null) return;
    const exited = new Promise<void>((resolveExit) => {
      proc.once("close", () => resolveExit());
      proc.once("exit", () => resolveExit());
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      return;
    }
    await Promise.race([exited, delay(waitMs)]);
    if (proc.exitCode === null) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Ignore already-exited process.
      }
    }
  }

  async function closeBrowser(): Promise<void> {
    activeBrowserAbort?.abort();
    // Wait up to 3s for Chromium to flush its profile cleanly on SIGTERM before killing.
    await stopProcessGracefully(chromiumProc, 3_000);
    await stopProcessGracefully(openboxProc, 1_000);
    await stopProcessGracefully(xvncProc, 1_000);
    chromiumProc = null;
    openboxProc = null;
    xvncProc = null;
    activeTabId = undefined;
  }

  async function tabIdOf(page: Page): Promise<string> {
    const cdp = await page.context().newCDPSession(page);
    const { targetInfo } = await cdp.send("Target.getTargetInfo");
    await cdp.detach();
    return targetInfo.targetId;
  }

  async function frontPageOf(pages: Page[]): Promise<Page | undefined> {
    if (pages.length < 2) return pages[0];
    const visible: Page[] = [];
    for (const page of pages) {
      if (
        await page
          .evaluate(
            () =>
              (globalThis as unknown as { document: { visibilityState: string } }).document
                .visibilityState === "visible",
          )
          .catch(() => false)
      ) {
        visible.push(page);
      }
    }
    for (const page of visible) {
      if ((await tabIdOf(page)) === activeTabId) return page;
    }
    return visible[0] ?? pages[0];
  }

  async function snapshotPage(page: Page) {
    await page.waitForLoadState("domcontentloaded", { timeout: STEP_MS }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
    const url = page.url();
    const title = await page.title();
    const filledSecret = await page
      .locator(SECRET_FIELD_SELECTOR)
      .evaluateAll((fields) =>
        fields.some((field) => (field as unknown as { value?: string }).value !== ""),
      );
    if (filledSecret) {
      return {
        url,
        title,
        text: "(not read: a password, code or card is filled in. Ask the person to take over and finish it.)",
        truncated: false,
      };
    }
    const text = await page.ariaSnapshot({ timeout: STEP_MS });
    return { url, title, text: text.slice(0, MAX_CHARS), truncated: text.length > MAX_CHARS };
  }

  type BrowserActInput = {
    site: string;
    action: "click" | "type" | "select";
    role: Parameters<Page["getByRole"]>[0];
    name: string;
    nth?: number;
    text?: string;
    enter?: boolean;
  };

  async function resolveTarget(page: Page, act: BrowserActInput): Promise<ElementHandle<Element>> {
    const found = page.getByRole(act.role, { name: act.name, exact: true });
    await found.first().waitFor({ timeout: 2_000 }).catch(() => {});
    const count = await found.count();
    if (!count) {
      throw new PageRefused("The page has nothing with that role and name. Look at it again.");
    }
    if (count > 1 && !act.nth) {
      throw new PageRefused(`There are ${count} of them. Say which with nth: 1 is the first.`);
    }
    if ((act.nth ?? 1) > count) {
      throw new PageRefused(`There are only ${count} of them.`);
    }
    return (await found
      .nth((act.nth ?? 1) - 1)
      .elementHandle({ timeout: STEP_MS })) as ElementHandle<Element>;
  }

  function enqueueBrowser<T>(step: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const run = browserQueue
      .catch(() => {})
      .then(async () => {
        assertAgentControl();
        const abortController = new AbortController();
        activeBrowserAbort = abortController;
        const stepPromise = step(abortController.signal);
        activeBrowserPromise = stepPromise;
        try {
          return await stepPromise;
        } finally {
          if (activeBrowserAbort === abortController) activeBrowserAbort = null;
          if (activeBrowserPromise === stepPromise) activeBrowserPromise = null;
        }
      });
    browserQueue = run;
    return run;
  }

  async function withPage(
    signal: AbortSignal,
    step: (page: Page, signal: AbortSignal) => Promise<void>,
  ) {
    assertAgentControl(signal);
    await raceWithAbort(ensureBrowserRunning(), signal);
    assertAgentControl(signal);
    const { chromium } = await import("playwright-core");
    let browser: Browser | undefined;
    const onAbort = () => {
      void browser?.close().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      browser = await raceWithAbort(
        chromium.connectOverCDP("http://127.0.0.1:9222", { timeout: 15_000 }),
        signal,
      );
      assertAgentControl(signal);
      const [context] = browser.contexts();
      if (!context) throw new Error("Browser has no context.");
      const before = context.pages();
      const page = (await frontPageOf(before)) ?? (await context.newPage());
      await raceWithAbort(step(page, signal), signal);
      assertAgentControl(signal);
      const opened = context.pages().filter((other) => other !== page && !before.includes(other));
      const current = opened.at(-1) ?? (page.isClosed() ? await frontPageOf(context.pages()) : page);
      if (!current) throw new PageRefused("The page closed itself. Open another.");
      activeTabId = await tabIdOf(current);
      return await raceWithAbort(snapshotPage(current), signal);
    } catch (error) {
      if (signal.aborted || currentControl() === "person") {
        throw new PageHeld(
          "The person has the page now. Say what you are waiting for and stop: they will give it back.",
        );
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
      await browser?.close().catch(() => {});
    }
  }

  async function handleBrowser(
    pathname: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = await readJson<Record<string, unknown>>(req);
    if (pathname === "/browser/control") {
      if (body.control !== "agent" && body.control !== "person") {
        return sendJson(res, 400, {
          ok: false,
          code: "invalid_control",
          error: "Invalid control value.",
        });
      }
      control = body.control;
      if (control === "person") {
        activeBrowserAbort?.abort();
        // Wait briefly for any aborted in-flight browser step to settle before handing control over.
        if (activeBrowserPromise) {
          await Promise.race([activeBrowserPromise.catch(() => {}), delay(2_000)]);
        }
      }
      return sendJson(res, 200, { ok: true, control });
    }
    if (pathname === "/browser/close") {
      await closeBrowser();
      return sendJson(res, 200, { ok: true });
    }

    const action =
      pathname === "/browser/open"
        ? "open"
        : pathname === "/browser/look"
          ? "look"
          : pathname === "/browser/act"
            ? "act"
            : null;
    if (!action) {
      return sendJson(res, 404, { ok: false, code: "not_found", error: "Unknown browser action." });
    }

    try {
      const seen = await enqueueBrowser(async (signal) => {
        if (action === "open") {
          const rawUrl = String(body.url ?? "");
          checkOutboundUrl(rawUrl, { hubDomain });
        }
        if (options.browserStepRunner) {
          return await raceWithAbort(
            options.browserStepRunner({
              action,
              body,
              signal,
              assertAgentControl: () => assertAgentControl(signal),
            }),
            signal,
          );
        }
        if (action === "open") {
          const rawUrl = String(body.url ?? "");
          return withPage(signal, async (page, stepSignal) => {
            assertAgentControl(stepSignal);
            await page.goto(rawUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
          });
        }
        if (action === "look") {
          return withPage(signal, async () => {});
        }
        const act = body as unknown as BrowserActInput;
        return withPage(signal, async (page, stepSignal) => {
          const checkSameSite = (address: string) => {
            const here = siteOf(address);
            if (!here) throw new PageRefused("The browser is not on a web page. Open one first.");
            if (here !== siteOf(act.site)) {
              throw new PageRefused(
                "The page is on another site than the one you named. Look at it, and name the site it is on.",
              );
            }
          };
          // Verify same-site BOTH before and after element resolution to block mid-step navigation attacks.
          assertAgentControl(stepSignal);
          checkSameSite(page.url());
          const target = await resolveTarget(page, act);
          checkSameSite(
            await target.evaluate(() => (globalThis as unknown as { location: { href: string } }).location.href),
          );
          if (act.action === "click") {
            assertAgentControl(stepSignal);
            await target.click({ timeout: STEP_MS });
          } else if (act.action === "select") {
            assertAgentControl(stepSignal);
            await target.selectOption({ label: act.text ?? "" }, { timeout: STEP_MS });
          } else {
            if (
              await target.evaluate(
                (el, selector) =>
                  (el as unknown as { matches(sel: string): boolean }).matches(selector),
                SECRET_FIELD_SELECTOR,
              )
            ) {
              throw new PageRefused(
                "Never type a password, a code or a card. Ask the person to take over for it.",
              );
            }
            assertAgentControl(stepSignal);
            await target.fill(act.text ?? "", { timeout: STEP_MS });
            if (act.enter) {
              assertAgentControl(stepSignal);
              await target.press("Enter", { timeout: STEP_MS });
            }
          }
          await delay(500, undefined, { signal: stepSignal }).catch(() => {});
        });
      });
      sendJson(res, 200, { ok: true, ...seen });
    } catch (error) {
      const scrubbed = scrubBrowserError(error);
      sendJson(res, scrubbed.status, { ok: false, code: scrubbed.code, error: scrubbed.error });
    }
  }

  // --- /backup/{export,restore}: crash-safe zstd tar archives with preflight path checks ---

  function spawnTar(target: "workspace" | "browser-profile", args: string[]): ChildProcess {
    if (target === "workspace" && execUser) {
      return spawn("sudo", ["-n", "-u", execUser, "-g", execUser, "--", tarBin, ...args], {
        stdio: ["pipe", "pipe", "pipe"],
      });
    }
    return spawn(tarBin, args, { stdio: ["pipe", "pipe", "pipe"] });
  }

  async function handleBackup(
    pathname: string,
    url: URL,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (pathname === "/backup/export") {
      const body = await readJson<{ target?: string }>(req);
      const target = body.target;
      if (target !== "workspace" && target !== "browser-profile") {
        return sendJson(res, 400, {
          ok: false,
          code: "invalid_target",
          error: "Invalid backup target.",
        });
      }
      const dir = target === "workspace" ? workspaceRoot : browserProfileDir;
      if (!existsSync(dir)) {
        res.writeHead(204);
        res.end();
        return;
      }
      const args = [
        "--zstd",
        "-cf",
        "-",
        "-C",
        dir,
        ...(target === "browser-profile" ? PROFILE_EXCLUDES : []),
        ".",
      ];
      const tar = spawnTar(target, args);
      tar.stdin?.on("error", () => {});
      tar.stdin?.end();
      const chunks: Buffer[] = [];
      tar.stdout?.on("data", (c: Buffer) => chunks.push(c));
      const exitCode = await new Promise<number>((resolveExit) => {
        tar.once("close", (code) => resolveExit(code ?? 1));
        tar.once("error", () => resolveExit(1));
      });
      // Never return 200 with a partial or corrupt archive when tar exits non-zero.
      if (exitCode !== 0) {
        return sendJson(res, 500, {
          ok: false,
          code: "backup_failed",
          error: "Backup archive failed.",
        });
      }
      const archive = Buffer.concat(chunks);
      res.writeHead(200, {
        "content-type": "application/zstd",
        "content-length": String(archive.length),
      });
      res.end(archive);
      return;
    }

    if (pathname === "/backup/restore") {
      const target = url.searchParams.get("target");
      if (target !== "workspace" && target !== "browser-profile") {
        return sendJson(res, 400, {
          ok: false,
          code: "invalid_target",
          error: "Invalid restore target.",
        });
      }
      const dir = target === "workspace" ? workspaceRoot : browserProfileDir;
      await mkdir(dir, {
        recursive: true,
        mode: target === "browser-profile" ? 0o700 : 0o2775,
      });
      const archive = await readBodyBytes(req, 512 * 1024 * 1024);
      if (archive.length === 0) return sendJson(res, 200, { ok: true });

      // Preflight inspection: refuse archives with `..`, absolute paths, or escaping links BEFORE extraction.
      const listProc = spawnTar(target, ["--quoting-style=escape", "-tv", "--zstd", "-f", "-"]);
      listProc.stdin?.on("error", () => {});
      const listChunks: Buffer[] = [];
      listProc.stdout?.on("data", (c: Buffer) => listChunks.push(c));
      listProc.stdin?.end(archive);
      const listCode = await new Promise<number>((resolveExit) => {
        listProc.once("close", (code) => resolveExit(code ?? 1));
        listProc.once("error", () => resolveExit(1));
      });
      if (listCode !== 0) {
        return sendJson(res, 500, {
          ok: false,
          code: "restore_failed",
          error: "Restore archive inspection failed.",
        });
      }
      try {
        validateTarListing(Buffer.concat(listChunks).toString("utf8"));
      } catch (error) {
        return sendJson(res, 400, {
          ok: false,
          code: "unsafe_archive",
          error: error instanceof Error ? error.message : "Unsafe archive rejected.",
        });
      }

      const tar = spawnTar(target, [
        "-x",
        "--zstd",
        "-f",
        "-",
        "-C",
        dir,
        "--no-same-owner",
        "--no-same-permissions",
      ]);
      tar.stdin?.on("error", () => {});
      tar.stdin?.end(archive);
      const exitCode = await new Promise<number>((resolveExit) => {
        tar.once("close", (code) => resolveExit(code ?? 1));
        tar.once("error", () => resolveExit(1));
      });
      if (exitCode !== 0) {
        return sendJson(res, 500, {
          ok: false,
          code: "restore_failed",
          error: "Restore archive failed.",
        });
      }
      if (target === "browser-profile") {
        await chmod(dir, 0o700).catch(() => {});
      }
      return sendJson(res, 200, { ok: true });
    }

    sendJson(res, 404, { ok: false, code: "not_found", error: "Unknown backup endpoint." });
  }

  // --- HTTP & WebSocket server ---

  const { WebSocketServer } = await import("ws");
  const wss = new WebSocketServer({ noServer: true });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    try {
      if (req.method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, { ok: true });
      }
      // Every endpoint except /health requires matching per-boot DAEMON_TOKEN in x-daemon-token.
      if (!isValidDaemonToken(req.headers["x-daemon-token"], daemonToken)) {
        return sendJson(res, 401, { ok: false, code: "unauthorized", error: "Unauthorized." });
      }
      if (req.method === "POST" && url.pathname === "/exec") {
        return await handleExec(req, res);
      }
      if (url.pathname.startsWith("/fs/")) {
        return await handleFs(url.pathname, req, res);
      }
      if (url.pathname.startsWith("/browser/")) {
        return await handleBrowser(url.pathname, req, res);
      }
      if (url.pathname.startsWith("/backup/")) {
        return await handleBackup(url.pathname, url, req, res);
      }
      sendJson(res, 404, { ok: false, code: "not_found", error: "Not found." });
    } catch (error) {
      if (error instanceof PathRefused) {
        return sendJson(res, 403, { ok: false, code: "path_outside_sandbox", error: error.message });
      }
      if (error instanceof OfflineIsolationError) {
        return sendJson(res, 503, {
          ok: false,
          code: "offline_isolation_unavailable",
          error: error.message,
        });
      }
      sendJson(res, 500, { ok: false, code: "daemon_error", error: "Internal container error." });
    }
  });

  server.on("upgrade", async (req, socket, head) => {
    const reject = (status: number, reason: string) => {
      socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (!isValidDaemonToken(req.headers["x-daemon-token"], daemonToken)) {
      return reject(401, "Unauthorized");
    }

    if (url.pathname === "/exec/ws") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        attachExecWebSocket(ws);
      });
      return;
    }

    if (url.pathname !== "/display") {
      return reject(404, "Not Found");
    }
    try {
      await ensureBrowserRunning();
    } catch {
      return reject(502, "Bad Gateway");
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const rfb: Socket = netConnect(5900, "127.0.0.1");
      const filter = new RfbClientFilter();
      ws.on("message", (data: RawData) => {
        const buf = rawDataToBuffer(data);
        try {
          for (const frame of filter.push(buf, currentControl() === "agent")) {
            rfb.write(frame);
          }
        } catch (error) {
          rfb.destroy();
          if (ws.readyState === ws.OPEN) {
            const code = error instanceof RfbProtocolError ? error.closeCode : 1002;
            ws.close(code, "RFB protocol error");
          }
        }
      });
      rfb.on("data", (chunk: Buffer | string) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
      });
      const closeBoth = () => {
        rfb.destroy();
        if (ws.readyState === ws.OPEN) ws.close();
      };
      ws.on("close", closeBoth);
      ws.on("error", closeBoth);
      rfb.on("close", closeBoth);
      rfb.on("error", closeBoth);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });

  const boundPort = (server.address() as AddressInfo).port;
  let closed = false;

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    for (const child of activeExecChildren) {
      killProcessGroup(child);
    }
    activeExecChildren.clear();
    for (const client of wss.clients) {
      try {
        client.close(1001, "Server shutting down");
      } catch {
        // Ignore already-closed clients.
      }
    }
    wss.close();
    await closeBrowser();
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
      server.closeAllConnections();
    });
  }

  return {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}`,
    close,
  };
}

if (import.meta.main) {
  if (!BOOT_DAEMON_TOKEN || BOOT_DAEMON_TOKEN.length < 32) {
    console.error("DAEMON_TOKEN must be set (at least 32 characters) before starting daemon.");
    process.exit(1);
  }
  const instance = await createDaemonServer();
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => process.exit(0), 5_000);
    forceTimer.unref();
    void instance.close().finally(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
