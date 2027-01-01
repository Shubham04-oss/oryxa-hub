// Per-user container daemon listening on :8080 inside Cloudflare Containers.
// Provides /health, /exec, /exec/ws, /fs/*, /browser/*, /backup/*, and /display (RFB WebSocket bridge).
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, createConnection, type Socket } from "node:net";
import { hostname } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Download, ElementHandle, Page } from "playwright-core";
import type { RawData, WebSocket as WsSocket } from "ws";
import { checkOutboundUrl } from "../src/auth.ts";
import { alive, createDesktop } from "./desktop.ts";
import { asks, createHands, isSecret, learnToAsk, noteLeaving, PageRefused, SCREEN, siteOf, stepIn } from "./hands.ts";
import {
  confinePathForRoots,
  executeFsOperation,
  FS_MAX_WRITE_BYTES,
  type FsOperation,
  type FsResult,
  PathRefused,
} from "./fs-helper.ts";
import { type Asked, asksFor, keyFrame, offersText, RfbClientFilter, RfbProtocolError, waitsForText } from "./rfb.ts";

export { confinePathForRoots, PathRefused };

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
export const EXEC_MAX_STREAM_BYTES = 512 * 1024;
export const EXEC_RUNAWAY_BYTES = 4 * 1024 * 1024;
const EXEC_KILL_GRACE_MS = 350;
const EXEC_POST_EXIT_DRAIN_MS = 50;
const FS_MAX_BODY_BYTES = 12 * 1024 * 1024;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BLOCKED_EXEC_ENV_KEYS = new Set([
  "DAEMON_TOKEN",
  "ORYXA_DAEMON_TOKEN",
  "XAUTHORITY",
  "DISPLAY",
  "BASH_ENV",
  "ENV",
]);
const FS_WORKER_TIMEOUT_MS = 60_000;
// `/workspace` is saved as one piece, held in memory (src/user-vm.ts): too much in it, and none is.
const DOWNLOADS_MAX_BYTES = 32 * 1024 * 1024;
/** How long after the person gave the computer back a download may still be one they asked for. */
const LATE_DOWNLOAD_MS = 15_000;
const OPENBOX_CONFIG = fileURLToPath(new URL("../desktop/openbox.xml", import.meta.url).href);
const FS_HELPER_SCRIPT_PATH = fileURLToPath(new URL("./fs-helper.ts", import.meta.url).href);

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

class PageHeld extends PageRefused {
  override name = "PageHeld";
  constructor() {
    super(
      "The person has the page now. Say what you are waiting for and stop: they will give it back.",
    );
  }
}
/** Why a step was cut off: the person took over, or the browser closed under it. */
const cutOff = (signal?: AbortSignal): PageRefused =>
  signal?.reason instanceof PageRefused ? signal.reason : new PageHeld();

export class OfflineIsolationError extends Error {
  override name = "OfflineIsolationError";
}

export class UnsafeArchiveError extends Error {
  override name = "UnsafeArchiveError";
}

export class PayloadTooLargeError extends Error {
  override name = "PayloadTooLargeError";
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

function unescapeTarField(raw: string): string {
  // Decodes GNU tar --quoting-style=c sequences (C escapes + 3-digit octal bytes).
  return raw.replace(/\\([0-7]{3}|[abfnrtv\\]|.)/g, (_, seq: string) => {
    if (seq.length === 3 && /^[0-7]{3}$/.test(seq)) {
      return String.fromCharCode(Number.parseInt(seq, 8));
    }
    switch (seq) {
      case "a":
        return "\x07";
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "v":
        return "\v";
      default:
        return seq;
    }
  });
}

function normalizeArchiveMember(rawPath: string): string {
  const path = unescapeTarField(rawPath);
  if (!path || path.includes("\0")) {
    throw new UnsafeArchiveError("Archive contains an invalid member path.");
  }
  if (path.startsWith("/")) {
    throw new UnsafeArchiveError("Archive contains an absolute path.");
  }
  const cleanSegments: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "..") {
      throw new UnsafeArchiveError("Archive contains parent directory traversal.");
    }
    if (seg === "" || seg === ".") continue;
    cleanSegments.push(seg);
  }
  return cleanSegments.join("/");
}

const LISTED = /^"((?:[^"\\]|\\.)*)"(?:( -> | link to )"((?:[^"\\]|\\.)*)")?$/;

/**
 * Validates GNU tar `--quoting-style=c -tv` output before extraction. Refuses `..`, leading `/` member
 * paths, devices, hardlinks targeting outside, and any entry traversing through an earlier symlink
 * directory (tar-slip). All that a command can leave in the workspace has to pass, as a refusal keeps
 * the computer from starting: pipes, links to links, and names that read like the rest of a line, which
 * is why names are quoted. Plain symlinks whose own path is inside the root (e.g. a Python venv's
 * `.venv/bin/python3 -> /usr/bin/python3`) are allowed; `/fs/*` still refuses following them out.
 */
export function validateTarListing(listing: string): void {
  const symlinks = new Set<string>();
  const ancestorDirs = new Set<string>();

  const assertNoSymlinkAncestor = (cleanPath: string) => {
    const parts = cleanPath.split("/").filter(Boolean);
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : (parts[i] as string);
      if (symlinks.has(prefix)) {
        throw new UnsafeArchiveError("Archive traverses through a symlink directory.");
      }
      ancestorDirs.add(prefix);
    }
  };

  for (const line of listing.split("\n")) {
    if (!line) continue;
    const type = line[0] as string;
    const names = line.indexOf('"');
    const [, member, joint, target = ""] = (names > 0 && LISTED.exec(line.slice(names))) || [];
    const wanted = type === "l" ? " -> " : type === "h" ? " link to " : undefined;
    if (member === undefined || joint !== wanted) {
      throw new UnsafeArchiveError("Malformed tar listing line.");
    }
    // A device 0,0 is no device: any user may make one, and it opens nothing.
    const isEmptyDevice = type === "c" && / 0,0 /.test(line.slice(0, names));
    if (!"-dlhp".includes(type) && !isEmptyDevice) {
      throw new UnsafeArchiveError(`Unsupported archive entry type: ${type}.`);
    }

    const memberClean = normalizeArchiveMember(member);
    if (!memberClean) {
      if (type === "d") continue;
      throw new UnsafeArchiveError("Archive entry cannot replace the extraction root.");
    }
    assertNoSymlinkAncestor(memberClean);
    let isLink = type === "l";
    if (type === "h") {
      const targetClean = normalizeArchiveMember(target);
      if (!targetClean) throw new UnsafeArchiveError("Archive contains an invalid hardlink entry.");
      assertNoSymlinkAncestor(targetClean);
      isLink = symlinks.has(targetClean);
    }
    if (!isLink) continue;
    if (ancestorDirs.has(memberClean)) {
      throw new UnsafeArchiveError("Archive symlink conflicts with an existing directory path.");
    }
    symlinks.add(memberClean);
  }
}

/** The name a site gave a download, made safe to be a file's, and free among those that are `there`. */
export function downloadName(suggested: string, there: ReadonlySet<string>): string {
  const clean = suggested.replace(/[\p{C}/\\]/gu, "_").replace(/^[.\s-]+/, "").trim() || "download";
  const kind = Buffer.byteLength(extname(clean)) <= 20 ? extname(clean) : "";
  const stem = clean.slice(0, clean.length - kind.length);
  // A disk takes 255 bytes, and a letter may be four of them.
  const base = Buffer.from(stem).subarray(0, 200).toString("utf8").replace(/\ufffd+$/, "");
  let name = base + kind;
  for (let n = 2; there.has(name); n++) name = `${base} (${n})${kind}`;
  return name;
}

/** Builds Chromium launch arguments for Playwright's private debugging pipe (ZERO TCP ports). */
export function buildChromiumLaunchArgs(): string[] {
  return [
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-dev-shm-usage",
    "--start-maximized",
    // Its own frame is dark, as the rest of the desktop.
    "--force-dark-mode",
  ];
}

function encodeXauthorityRecord(
  family: number,
  address: string,
  displayNum: string,
  cookie: Buffer,
): Buffer {
  const addrBuf = Buffer.from(address, "utf8");
  const numBuf = Buffer.from(displayNum, "utf8");
  const nameBuf = Buffer.from("MIT-MAGIC-COOKIE-1", "ascii");
  const out = Buffer.alloc(
    2 + 2 + addrBuf.length + 2 + numBuf.length + 2 + nameBuf.length + 2 + cookie.length,
  );
  let offset = 0;
  out.writeUInt16BE(family, offset);
  offset += 2;
  out.writeUInt16BE(addrBuf.length, offset);
  offset += 2;
  addrBuf.copy(out, offset);
  offset += addrBuf.length;
  out.writeUInt16BE(numBuf.length, offset);
  offset += 2;
  numBuf.copy(out, offset);
  offset += numBuf.length;
  out.writeUInt16BE(nameBuf.length, offset);
  offset += 2;
  nameBuf.copy(out, offset);
  offset += nameBuf.length;
  out.writeUInt16BE(cookie.length, offset);
  offset += 2;
  cookie.copy(out, offset);
  return out;
}

/**
 * Encodes a 16-byte MIT-MAGIC-COOKIE-1 secret into standard binary Xauthority format with both
 * FamilyLocal (256) and FamilyWild (65535) entries so Xvnc enforces auth on `:99` while vm-owned
 * openbox/Chromium clients authenticate cleanly regardless of hostname resolution.
 */
export function encodeXauthority(cookie: Buffer, display = ":99", host = hostname()): Buffer {
  if (cookie.length !== 16) {
    throw new RangeError("MIT-MAGIC-COOKIE-1 cookie must be exactly 16 bytes.");
  }
  const displayNum = display.replace(/^:/, "");
  return Buffer.concat([
    encodeXauthorityRecord(256, host, displayNum, cookie),
    encodeXauthorityRecord(65535, "", displayNum, cookie),
  ]);
}

/** Builds Xvnc arguments bound strictly to a vm-only 0600 Unix socket, MIT-MAGIC-COOKIE-1 auth, and zero TCP. */
export function buildXvncArgs(
  vncSocketPath: string,
  xauthPath: string,
  display = ":99",
): string[] {
  return [
    display,
    "-auth",
    xauthPath,
    "-geometry",
    `${SCREEN.width}x${SCREEN.height}`,
    "-depth",
    "24",
    "-SecurityTypes",
    "None",
    "-rfbport",
    "-1",
    "-rfbunixpath",
    vncSocketPath,
    "-rfbunixmode",
    "0600",
    "-nolisten",
    "tcp",
  ];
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
  readonly vncSocketPath?: string;
  readonly xauthPath?: string;
  readonly execUser?: string;
  readonly hubDomain?: string;
  readonly unshareBin?: string;
  readonly tarBin?: string;
  /** Override `/fs/*` execution mode (defaults to `"worker"` when `execUser` is set, else `"in-process"`). */
  readonly fsWorkerMode?: "auto" | "worker" | "in-process";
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
  if (res.headersSent || res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBodyBytes(req: IncomingMessage, maxBytes = 64 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new PayloadTooLargeError("Request body too large.");
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJson<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes = 16 * 1024 * 1024,
): Promise<T> {
  const raw = await readBodyBytes(req, maxBytes);
  if (raw.length === 0) return {} as T;
  return JSON.parse(raw.toString("utf8")) as T;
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

/** Its empty .curlrc is there as curl, finding none, goes on to look in the user's real home. */
const ONLINE_HOME = fileURLToPath(new URL("../home", import.meta.url).href);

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
    if (BLOCKED_EXEC_ENV_KEYS.has(key)) continue;
    if (typeof value !== "string" || value.includes("\0")) continue;
    env[key] = value;
  }
  // Never leak daemon tokens, X11 authority, or bash startup-hook env vars into child shells.
  for (const key of BLOCKED_EXEC_ENV_KEYS) {
    delete env[key];
  }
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
    // An offline command runs without a yes, and could leave settings in the agent's own home that send
    // something along with whatever is approved later. So this home is another one, which it can't write.
    env.HOME = ONLINE_HOME;
    const cache = `/tmp/online-${randomUUID()}`;
    Object.assign(env, { XDG_CACHE_HOME: cache, npm_config_cache: `${cache}/npm` });
  }
  return env;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

/** Playwright learns a way to ask once for all its browsers, and refuses a second time. */
let keysLearnt: Promise<void> | undefined;

/** Creates and starts the container daemon HTTP + WebSocket server. */
export async function createDaemonServer(options: DaemonOptions = {}): Promise<DaemonInstance> {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? "0.0.0.0";
  const daemonToken = options.daemonToken ?? BOOT_DAEMON_TOKEN;
  const workspaceRoot = resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const tempRoot = resolve(options.tempRoot ?? DEFAULT_TEMP_ROOT);
  const browserProfileDir = resolve(options.browserProfileDir ?? DEFAULT_BROWSER_PROFILE_DIR);
  const vncSocketPath = resolve(
    options.vncSocketPath ?? resolve(dirname(browserProfileDir), "vnc.sock"),
  );
  const xauthPath = resolve(options.xauthPath ?? resolve(dirname(vncSocketPath), "Xauthority"));
  const execUser = options.execUser !== undefined ? options.execUser || undefined : DEFAULT_EXEC_USER;
  const hubDomain = options.hubDomain ?? DEFAULT_HUB_DOMAIN;
  const unshareBin = options.unshareBin ?? "/usr/bin/unshare";
  const tarBin = options.tarBin ?? "/usr/bin/tar";
  const useFsWorker =
    options.fsWorkerMode === "worker" || (options.fsWorkerMode !== "in-process" && Boolean(execUser));
  const fsRoots = { workspaceRoot, tempRoot } as const;

  let control: Control = "agent";
  const currentControl = (): Control => control;
  /** How often the agent has got the computer back: what the person asked for before that is off. */
  let givenBack = 0;
  let givenBackAt = Number.NEGATIVE_INFINITY;
  const downloading = new Set<Promise<void>>();
  let keeping: Promise<unknown> = Promise.resolve();
  let shortcut: Promise<void> = Promise.resolve();
  let xvncProc: ChildProcess | null = null;
  let openboxProc: ChildProcess | null = null;
  let screenStartPromise: Promise<void> | null = null;
  let browserContext: BrowserContext | null = null;
  let browserStartPromise: Promise<BrowserContext> | null = null;
  let browserQueue: Promise<unknown> = Promise.resolve();
  let activeBrowserAbort: AbortController | null = null;
  let activeBrowserPromise: Promise<unknown> | null = null;
  let activeTabId: string | undefined;
  const activeExecChildren = new Set<ChildProcess>();

  if (!existsSync(workspaceRoot)) {
    await mkdir(workspaceRoot, { recursive: true });
  }
  if (!existsSync(tempRoot)) {
    await mkdir(tempRoot, { recursive: true });
  }

  // Persistent stdio worker running `fs-helper.ts` as `execUser` (`agent`) so `/fs/*` and `/exec`
  // share ownership and can read/write/remove `0600`/`0700` files & dirs seamlessly.
  let fsWorkerProc: ChildProcess | null = null;
  let fsWorkerNextId = 1;
  const fsWorkerPending = new Map<
    number,
    {
      proc: ChildProcess;
      resolve: (res: FsResult) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function spawnFsWorker(): ChildProcess {
    if (fsWorkerProc && fsWorkerProc.exitCode === null && !fsWorkerProc.killed) {
      return fsWorkerProc;
    }
    const cleanEnv: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
    };
    const isDefaultRoots =
      workspaceRoot === resolve(DEFAULT_WORKSPACE_ROOT) && tempRoot === resolve(DEFAULT_TEMP_ROOT);
    const rootArgs = isDefaultRoots ? [] : ["--workspace", workspaceRoot, "--temp", tempRoot];

    let child: ChildProcess;
    if (execUser) {
      const nodeBin = existsSync("/usr/local/bin/node") ? "/usr/local/bin/node" : process.execPath;
      child = spawn(
        "sudo",
        ["-n", "-u", execUser, "-g", execUser, "--", nodeBin, FS_HELPER_SCRIPT_PATH, ...rootArgs],
        { stdio: ["pipe", "pipe", "pipe"], env: cleanEnv },
      );
    } else {
      child = spawn(process.execPath, [FS_HELPER_SCRIPT_PATH, ...rootArgs], {
        stdio: ["pipe", "pipe", "pipe"],
        env: cleanEnv,
      });
    }

    fsWorkerProc = child;
    child.stdin?.on("error", () => {});

    const failPendingForDeadWorker = (reason: string) => {
      if (fsWorkerProc === child) {
        fsWorkerProc = null;
      }
      for (const [id, entry] of fsWorkerPending) {
        if (entry.proc !== child) continue;
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        fsWorkerPending.delete(id);
      }
    };

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on("line", (line) => {
        if (!line) return;
        let msg: { id?: unknown; status?: unknown; body?: unknown };
        try {
          msg = JSON.parse(line) as { id?: unknown; status?: unknown; body?: unknown };
        } catch {
          return;
        }
        if (typeof msg.id !== "number") return;
        const entry = fsWorkerPending.get(msg.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        fsWorkerPending.delete(msg.id);
        const status = typeof msg.status === "number" ? msg.status : 500;
        const body =
          msg.body && typeof msg.body === "object" && !Array.isArray(msg.body)
            ? (msg.body as Record<string, unknown>)
            : { ok: false, code: "daemon_error", error: "Invalid fs helper response." };
        entry.resolve({ status, body });
      });
    }

    child.once("error", (err) => failPendingForDeadWorker(`fs-helper error: ${err.message}`));
    child.once("close", (code, signal) =>
      failPendingForDeadWorker(`fs-helper exited (code=${String(code)}, signal=${String(signal)})`),
    );

    return child;
  }

  async function closeFsWorker(): Promise<void> {
    const proc = fsWorkerProc;
    fsWorkerProc = null;
    for (const [id, entry] of fsWorkerPending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Daemon shutting down."));
      fsWorkerPending.delete(id);
    }
    if (!proc || proc.exitCode !== null) return;
    try {
      proc.stdin?.end();
    } catch {
      // Ignore already-closed stdin.
    }
    await stopProcessGracefully(proc, 1_500);
  }

  async function runFsOp(op: FsOperation, body: Record<string, unknown>): Promise<FsResult> {
    if (!useFsWorker) {
      return executeFsOperation(op, body, fsRoots);
    }
    const child = spawnFsWorker();
    if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new Error("fs-helper stdin is unavailable.");
    }
    const id = fsWorkerNextId++;
    return new Promise<FsResult>((resolveOp, rejectOp) => {
      const timer = setTimeout(() => {
        fsWorkerPending.delete(id);
        rejectOp(new Error("fs-helper request timed out."));
      }, FS_WORKER_TIMEOUT_MS);
      timer.unref();
      fsWorkerPending.set(id, { proc: child, resolve: resolveOp, reject: rejectOp, timer });
      child.stdin?.write(`${JSON.stringify({ id, op, body })}\n`);
    });
  }

  async function prepareExecCwd(rawCwd?: string): Promise<string> {
    const targetPath = rawCwd && rawCwd.length > 0 ? rawCwd : workspaceRoot;
    const result = await runFsOp("prepare_cwd", { path: targetPath });
    if (result.status === 403) {
      throw new PathRefused(String(result.body.error ?? "Path is outside allowed sandbox directories."));
    }
    if (result.status !== 200 || typeof result.body.path !== "string") {
      throw new Error(String(result.body.error ?? "Failed to prepare working directory."));
    }
    return result.body.path;
  }

  if (useFsWorker) {
    spawnFsWorker();
  }

  function killProcessGroup(child: ChildProcess): void {
    if (!child.pid) return;
    if (execUser) {
      // Signal the process group as `agent` first so `sudo` stays alive long enough to reap its
      // own `agent` children cleanly (avoiding zombies under PID 1), then fall back if stuck.
      const killer = spawn(
        "sudo",
        ["-n", "-u", execUser, "-g", execUser, "--", "/usr/bin/kill", "-KILL", "--", `-${child.pid}`],
        { stdio: "ignore" },
      );
      killer.on("error", () => {});
      const fallback = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already exited.
          }
        }
      }, 500);
      fallback.unref();
      return;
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
      // Use --noprofile --norc so user-writable ~/.bash_profile or ~/.bashrc never execute
      // implicitly on an approved networked command.
      const targetArgs =
        params.network === "offline"
          ? [unshareBin, "-rn", "--", bashBin, "--noprofile", "--norc", "-c", params.command]
          : [bashBin, "--noprofile", "--norc", "-c", params.command];
      // Use `env -C <cwd>` so chdir executes AFTER sudo drops to `agent` (works on 0700 dirs).
      child = spawn(
        "sudo",
        [
          "-n",
          "-u",
          execUser,
          "-g",
          execUser,
          "--",
          "/usr/bin/env",
          "-C",
          params.cwd,
          "-i",
          ...envArgs,
          ...targetArgs,
        ],
        { cwd: workspaceRoot, detached: true, stdio: ["pipe", "pipe", "pipe"] },
      );
    } else if (params.network === "offline") {
      // Fail closed: invoke unshare -rn directly with ZERO fallback to plain bash.
      child = spawn(
        unshareBin,
        ["-rn", "--", bashBin, "--noprofile", "--norc", "-c", params.command],
        {
          cwd: params.cwd,
          env: safeEnv,
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } else {
      child = spawn(bashBin, ["--noprofile", "--norc", "-c", params.command], {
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
    child.once("exit", untrack);
    child.once("close", untrack);
    child.once("error", untrack);
    return child;
  }

  function destroyExecPipes(child: ChildProcess): void {
    try {
      child.stdin?.destroy();
    } catch {
      // Ignore already-closed stdin.
    }
    try {
      child.stdout?.destroy();
    } catch {
      // Ignore already-closed stdout.
    }
    try {
      child.stderr?.destroy();
    } catch {
      // Ignore already-closed stderr.
    }
  }

  /**
   * Coordinates exec timeouts, runaway output kills, and client disconnects so detached (`setsid`)
   * grandchildren inheriting stdout/stderr FDs can never hold `/exec` or `/exec/ws` open past the
   * deadline while preserving partial output already written before termination.
   */
  function attachExecLifecycle(params: {
    child: ChildProcess;
    timeoutMs: number;
    onFinish: (result: { exitCode: number; timedOut: boolean }) => void;
  }) {
    const { child, timeoutMs, onFinish } = params;
    let finished = false;
    let timedOut = false;
    let forcedKill = false;
    let childExited = child.exitCode !== null || child.signalCode !== null;
    let observedExitCode: number | null = child.exitCode;
    let killGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let postExitTimer: ReturnType<typeof setTimeout> | null = null;

    child.stdout?.on("error", () => {});
    child.stderr?.on("error", () => {});

    const clearTimers = () => {
      clearTimeout(timeoutTimer);
      if (killGraceTimer) {
        clearTimeout(killGraceTimer);
        killGraceTimer = null;
      }
      if (postExitTimer) {
        clearTimeout(postExitTimer);
        postExitTimer = null;
      }
    };

    const resolveExitCode = (code: number | null): number => {
      if (forcedKill) {
        return code !== null && code !== 0 ? code : 137;
      }
      return code ?? 137;
    };

    const finish = (code: number | null, teardownPipes = false) => {
      if (finished) return;
      finished = true;
      clearTimers();
      if (teardownPipes) {
        destroyExecPipes(child);
        activeExecChildren.delete(child);
        child.unref();
      }
      onFinish({ exitCode: resolveExitCode(code), timedOut });
    };

    const schedulePostExitFinish = () => {
      if (finished || postExitTimer) return;
      postExitTimer = setTimeout(() => {
        finish(observedExitCode, true);
      }, EXEC_POST_EXIT_DRAIN_MS);
      postExitTimer.unref();
    };

    const terminate = (reason: "timeout" | "runaway" | "kill" | "disconnect") => {
      if (finished || forcedKill) return;
      if (reason === "timeout") timedOut = true;
      forcedKill = true;
      clearTimeout(timeoutTimer);
      killProcessGroup(child);
      if (childExited) {
        // Main shell already exited while a detached/setsid descendant held stdio pipes open.
        finish(observedExitCode, true);
        return;
      }
      killGraceTimer = setTimeout(() => {
        finish(observedExitCode, true);
      }, EXEC_KILL_GRACE_MS);
      killGraceTimer.unref();
    };

    const timeoutTimer = setTimeout(() => {
      terminate("timeout");
    }, timeoutMs);
    timeoutTimer.unref();

    child.once("exit", (code) => {
      childExited = true;
      observedExitCode = code;
      if (forcedKill && !finished) {
        schedulePostExitFinish();
      }
    });
    child.once("close", (code) => finish(code));
    child.once("error", () => finish(127, forcedKill));

    return {
      get finished() {
        return finished;
      },
      terminate,
    };
  }

  function resolveExecTimeout(raw?: number): number {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return EXEC_MAX_TIMEOUT_MS;
    return Math.min(Math.max(Math.trunc(raw), 1_000), EXEC_MAX_TIMEOUT_MS);
  }

  /** Caps stdout/stderr per exec to 512 KiB each and kills runaway output floods (e.g. `yes`). */
  function createExecOutputLimiter(onRunaway: () => void) {
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let totalRawBytes = 0;
    let truncated = false;
    let killedRunaway = false;

    return {
      get truncated() {
        return truncated;
      },
      accept(stream: "stdout" | "stderr", chunk: Buffer): Buffer | null {
        totalRawBytes += chunk.length;
        const used = stream === "stdout" ? stdoutBytes : stderrBytes;
        const remaining = EXEC_MAX_STREAM_BYTES - used;
        let accepted: Buffer | null = null;
        if (remaining <= 0) {
          truncated = true;
        } else if (chunk.length > remaining) {
          truncated = true;
          accepted = chunk.subarray(0, remaining);
          if (stream === "stdout") stdoutBytes = EXEC_MAX_STREAM_BYTES;
          else stderrBytes = EXEC_MAX_STREAM_BYTES;
        } else {
          accepted = chunk;
          if (stream === "stdout") stdoutBytes += chunk.length;
          else stderrBytes += chunk.length;
        }
        if (totalRawBytes >= EXEC_RUNAWAY_BYTES && !killedRunaway) {
          killedRunaway = true;
          truncated = true;
          onRunaway();
        }
        return accepted;
      },
    };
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
    const cwd = await prepareExecCwd(body.cwd);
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

    let onRunaway: () => void = () => {};
    const limiter = createExecOutputLimiter(() => onRunaway());
    let onDisconnect = () => {};
    const detachDisconnect = () => {
      res.off("close", onDisconnect);
      req.socket?.off("close", onDisconnect);
    };

    if (streaming) {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.flushHeaders();
      const lifecycle = attachExecLifecycle({
        child,
        timeoutMs,
        onFinish: ({ exitCode, timedOut }) => {
          detachDisconnect();
          if (!res.writableEnded && !res.destroyed) {
            res.write(`${JSON.stringify({ exitCode, truncated: limiter.truncated, timedOut })}\n`);
            res.end();
          }
        },
      });
      onRunaway = () => lifecycle.terminate("runaway");
      onDisconnect = () => lifecycle.terminate("disconnect");
      res.on("close", onDisconnect);
      req.socket?.on("close", onDisconnect);
      if (res.destroyed || req.socket?.destroyed) {
        lifecycle.terminate("disconnect");
      }

      child.stdout?.on("data", (chunk: Buffer) => {
        if (lifecycle.finished) return;
        const slice = limiter.accept("stdout", chunk);
        if (slice && !res.writableEnded && !res.destroyed) {
          res.write(`${JSON.stringify({ stream: "stdout", data: slice.toString("base64") })}\n`);
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (lifecycle.finished) return;
        const slice = limiter.accept("stderr", chunk);
        if (slice && !res.writableEnded && !res.destroyed) {
          res.write(`${JSON.stringify({ stream: "stderr", data: slice.toString("base64") })}\n`);
        }
      });
      return;
    }

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const result = await new Promise<{ exitCode: number; timedOut: boolean }>((resolveExec) => {
      const lifecycle = attachExecLifecycle({
        child,
        timeoutMs,
        onFinish: (execResult) => {
          detachDisconnect();
          resolveExec(execResult);
        },
      });
      onRunaway = () => lifecycle.terminate("runaway");
      onDisconnect = () => lifecycle.terminate("disconnect");
      res.on("close", onDisconnect);
      req.socket?.on("close", onDisconnect);
      if (res.destroyed || req.socket?.destroyed) {
        lifecycle.terminate("disconnect");
      }

      child.stdout?.on("data", (chunk: Buffer) => {
        if (lifecycle.finished) return;
        const slice = limiter.accept("stdout", chunk);
        if (slice) outChunks.push(slice);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (lifecycle.finished) return;
        const slice = limiter.accept("stderr", chunk);
        if (slice) errChunks.push(slice);
      });
    });

    sendJson(res, 200, {
      ok: true,
      exitCode: result.exitCode,
      stdout: Buffer.concat(outChunks).toString("utf8"),
      stderr: Buffer.concat(errChunks).toString("utf8"),
      truncated: limiter.truncated,
      timedOut: result.timedOut,
    });
  }

  /** Interactive bidirectional streaming shell over WebSocket `/exec/ws`. */
  function attachExecWebSocket(ws: WsSocket): void {
    let child: ChildProcess | null = null;
    let terminateChild: ((reason: "timeout" | "runaway" | "kill" | "disconnect") => void) | null =
      null;
    let closed = false;

    const sendWs = (payload: Record<string, unknown>) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const cleanup = () => {
      closed = true;
      const term = terminateChild;
      terminateChild = null;
      child = null;
      term?.("disconnect");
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
          const cwd = await prepareExecCwd(typeof msg.cwd === "string" ? msg.cwd : undefined);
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

          let onRunaway: () => void = () => {};
          const limiter = createExecOutputLimiter(() => onRunaway());
          const lifecycle = attachExecLifecycle({
            child: spawned,
            timeoutMs,
            onFinish: ({ exitCode, timedOut }) => {
              if (child === spawned) {
                child = null;
                terminateChild = null;
              }
              if (closed) return;
              sendWs({ type: "exit", exitCode, truncated: limiter.truncated, timedOut });
              if (ws.readyState === ws.OPEN) ws.close(1000, "Done");
            },
          });
          onRunaway = () => lifecycle.terminate("runaway");
          terminateChild = lifecycle.terminate;

          sendWs({ type: "started" });

          spawned.stdout?.on("data", (chunk: Buffer) => {
            if (lifecycle.finished) return;
            const slice = limiter.accept("stdout", chunk);
            if (slice) sendWs({ type: "stdout", data: slice.toString("base64") });
          });
          spawned.stderr?.on("data", (chunk: Buffer) => {
            if (lifecycle.finished) return;
            const slice = limiter.accept("stderr", chunk);
            if (slice) sendWs({ type: "stderr", data: slice.toString("base64") });
          });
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
        terminateChild?.("kill");
      }
    });
  }

  // --- /fs/* endpoints (delegated to `agent`-owned fs-helper worker when `execUser` is set) ---

  const FS_ROUTE_TO_OP: Record<string, FsOperation> = {
    "/fs/read": "read",
    "/fs/write": "write",
    "/fs/stat": "stat",
    "/fs/list": "list",
    "/fs/mkdir": "mkdir",
    "/fs/remove": "remove",
  };

  async function handleFs(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const op = FS_ROUTE_TO_OP[pathname];
    if (!op) {
      return sendJson(res, 404, { ok: false, code: "not_found", error: "Unknown fs endpoint." });
    }
    const body = await readJson<Record<string, unknown>>(req, FS_MAX_BODY_BYTES);
    const result = await runFsOp(op, body);
    sendJson(res, result.status, result.body);
  }

  // --- /browser/*: lazy Xvnc (0600 Unix socket) + the desktop + headful Chromium (private pipe) ---

  function assertAgentControl(signal?: AbortSignal): void {
    if (currentControl() === "person" || signal?.aborted) {
      throw cutOff(signal);
    }
  }

  function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    // Prevent unhandled rejections if the underlying promise rejects after abort wins the race.
    promise.catch(() => {});
    if (signal.aborted) {
      return Promise.reject(cutOff(signal));
    }
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const onAbort = () => {
        rejectPromise(cutOff(signal));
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

  /**
   * The step's own end: unlike `raceWithAbort`, one that is cut off counts as under way until it has
   * stopped, so that nothing it types lands after the person has the screen. A step does its work in
   * small pieces; one that hangs is given up 2 seconds later.
   */
  async function woundDown<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    const late = new Promise<never>((_, reject) => {
      const giveUp = () => setTimeout(() => reject(cutOff(signal)), 2_000).unref();
      signal.addEventListener("abort", giveUp, { once: true });
    });
    try {
      return await Promise.race([work, late]);
    } catch (error) {
      throw signal.aborted ? cutOff(signal) : error;
    }
  }

  function buildBrowserEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      if (k === "DAEMON_TOKEN" || k === "ORYXA_DAEMON_TOKEN") continue;
      env[k] = v;
    }
    env.DISPLAY = ":99";
    env.XAUTHORITY = xauthPath;
    return env;
  }

  /** The mouse and key steps under way or waiting their turn, by the hub's id for each. */
  const handSteps = new Map<string, AbortController>();
  const STOPPED = new PageRefused("The person stopped it.");
  const hands = createHands({
    env: buildBrowserEnv,
    pages: () => browserContext?.pages() ?? [],
  });
  const desktop = createDesktop({
    env: buildBrowserEnv,
    openBrowser: ensureBrowserRunning,
    kill: killProcessGroup,
  });

  async function launchScreen(): Promise<void> {
    const vncStateDir = dirname(vncSocketPath);
    const xauthDir = dirname(xauthPath);
    await mkdir(vncStateDir, { recursive: true, mode: 0o700 });
    await chmod(vncStateDir, 0o700).catch(() => {});
    if (xauthDir !== vncStateDir) {
      await mkdir(xauthDir, { recursive: true, mode: 0o700 });
      await chmod(xauthDir, 0o700).catch(() => {});
    }

    if (!alive(xvncProc)) {
      await rm(vncSocketPath, { force: true }).catch(() => {});
      await rm(xauthPath, { force: true }).catch(() => {});
      // Mint a fresh per-boot 16-byte MIT-MAGIC-COOKIE-1 file strictly owned 0600 by `vm` so
      // `agent` processes can never connect to `/tmp/.X11-unix/X99`.
      const cookie = randomBytes(16);
      await writeFile(xauthPath, encodeXauthority(cookie, ":99"), { mode: 0o600 });
      await chmod(xauthPath, 0o600);
      const xvncEnv = buildBrowserEnv();
      const proc = spawn("Xvnc", buildXvncArgs(vncSocketPath, xauthPath, ":99"), {
        env: xvncEnv,
        stdio: "ignore",
      });
      xvncProc = proc;
      proc.on("error", () => {});
      for (let i = 0; i < 60; i++) {
        if (!alive(proc)) {
          throw new Error(`Xvnc exited prematurely with ${proc.exitCode ?? proc.signalCode}.`);
        }
        if (existsSync(vncSocketPath)) break;
        await delay(50);
      }
      if (!existsSync(vncSocketPath)) {
        throw new Error("Xvnc Unix socket did not appear in time.");
      }
    }

    if (!alive(openboxProc)) {
      openboxProc = spawn("openbox", ["--config-file", OPENBOX_CONFIG], {
        env: buildBrowserEnv(),
        stdio: "ignore",
      });
      openboxProc.on("error", () => {});
      await delay(200);
    }
    // A desktop without its picture or its dock is still better than none.
    await desktop.start().catch((error) => console.error("[desktop]", String(error?.message).split("\n", 1)[0]));
  }

  /** The screen and what is drawn on it, without the browser. */
  async function ensureScreenRunning(): Promise<void> {
    if (alive(xvncProc) && alive(openboxProc) && !screenStartPromise) return;
    screenStartPromise ??= launchScreen().finally(() => {
      screenStartPromise = null;
    });
    return screenStartPromise;
  }

  /** Puts a download where the agent and Files find it, before the browser closes and drops it. */
  async function keepDownload(download: Download): Promise<void> {
    const file = await download.path();
    const { size } = await stat(file);
    const folder = resolve(workspaceRoot, "Downloads");
    const keep = async () => {
      const { body } = await runFsOp("list", { path: folder });
      const there = (body.entries ?? []) as { name: string; size: number }[];
      const total = there.reduce((sum, one) => sum + one.size, size);
      if (size > FS_MAX_WRITE_BYTES || total > DOWNLOADS_MAX_BYTES) throw new Error("too large");
      const name = downloadName(download.suggestedFilename(), new Set(there.map((one) => one.name)));
      // As the agent's user: a folder it had lead elsewhere must not lead into the browser's own.
      const { status } = await runFsOp("write", {
        path: resolve(folder, name),
        contentBase64: (await readFile(file)).toString("base64"),
      });
      if (status !== 200) throw new Error(`status ${status}`);
    };
    // One after another, so that two of one name do not take the same.
    const kept = keeping.then(keep);
    keeping = kept.catch(() => {});
    await kept;
  }

  /** Only what the person asked for: a page can send a file by itself. */
  function keepDownloads(ctx: BrowserContext): void {
    ctx.on("download", (download) => {
      if (control !== "person" && Date.now() - givenBackAt > LATE_DOWNLOAD_MS) return;
      const kept = keepDownload(download)
        // Never the file's name or its site.
        .catch((error) => console.error("[download] not kept:", String(error?.message).split("\n", 1)[0]))
        .finally(() => downloading.delete(kept));
      downloading.add(kept);
    });
  }

  async function launchBrowser(): Promise<BrowserContext> {
    await ensureScreenRunning();
    if (!browserContext) {
      await mkdir(browserProfileDir, { recursive: true, mode: 0o700 });
      await chmod(browserProfileDir, 0o700).catch(() => {});
      // Remove stale Chromium singleton files left by an ungraceful previous shutdown.
      for (const lockName of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
        await rm(resolve(browserProfileDir, lockName), { force: true }).catch(() => {});
      }
      const { chromium, selectors } = await import("playwright-core");
      keysLearnt ??= learnToAsk(selectors);
      await keysLearnt;
      // Launch directly via Playwright's anonymous debugging pipe (ZERO --remote-debugging-port TCP).
      const ctx = await chromium.launchPersistentContext(browserProfileDir, {
        headless: false,
        viewport: null,
        args: buildChromiumLaunchArgs(),
        env: buildBrowserEnv(),
      });
      noteLeaving(ctx);
      keepDownloads(ctx);
      ctx.on("close", () => {
        if (browserContext === ctx) {
          browserContext = null;
          activeTabId = undefined;
        }
      });
      browserContext = ctx;
    }

    return browserContext;
  }

  async function ensureBrowserRunning(): Promise<BrowserContext> {
    if (browserStartPromise) return browserStartPromise;
    if (alive(xvncProc) && alive(openboxProc) && browserContext) return browserContext;
    const startTask = launchBrowser().finally(() => {
      if (browserStartPromise === startTask) {
        browserStartPromise = null;
      }
    });
    browserStartPromise = startTask;
    return startTask;
  }

  async function stopProcessGracefully(proc: ChildProcess | null, waitMs: number): Promise<void> {
    if (!proc || !alive(proc)) return;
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
    if (alive(proc)) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Ignore already-exited process.
      }
    }
  }

  async function closeBrowser(): Promise<void> {
    activeBrowserAbort?.abort(
      new PageRefused(
        "The browser was closed just now, most likely as the person stopped the computer. Say so, and go on only if they ask.",
      ),
    );
    // The browser drops what it downloaded as it closes, and a stop saves the files right after.
    if (browserContext && downloading.size > 0) {
      await Promise.race([Promise.all(downloading), delay(5_000)]);
    }
    // Wait up to 3s for Chromium to flush its profile cleanly before shutting down Xvnc.
    if (browserContext) {
      const ctx = browserContext;
      browserContext = null;
      await Promise.race([ctx.close().catch(() => {}), delay(3_000)]);
    }
    activeTabId = undefined;
  }

  async function closeScreen(): Promise<void> {
    desktop.stop();
    await stopProcessGracefully(openboxProc, 1_000);
    await stopProcessGracefully(xvncProc, 1_000);
    openboxProc = null;
    xvncProc = null;
    await rm(vncSocketPath, { force: true }).catch(() => {});
    await rm(xauthPath, { force: true }).catch(() => {});
  }

  async function tabIdOf(page: Page): Promise<string> {
    const cdp = await page.context().newCDPSession(page);
    const { targetInfo } = await cdp.send("Target.getTargetInfo");
    await cdp.detach();
    return targetInfo.targetId;
  }

  async function frontPageOf(pages: Page[]): Promise<Page | undefined> {
    if (pages.length < 2) return pages[0];
    const visible = (await hands.shown()).filter((page) => pages.includes(page));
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
    if (await asks(page.mainFrame(), "filled")) {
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

  /** `abortController` cuts the step off, before its turn too. */
  function enqueueBrowser<T>(
    step: (signal: AbortSignal) => Promise<T>,
    abortController = new AbortController(),
  ): Promise<T> {
    const run = browserQueue
      .catch(() => {})
      .then(async () => {
        assertAgentControl(abortController.signal);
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
    const context = await raceWithAbort(ensureBrowserRunning(), signal);
    assertAgentControl(signal);
    try {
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
        throw cutOff(signal);
      }
      throw error;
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
      const before = control;
      control = body.control;
      if (control === "agent" && before === "person" && alive(xvncProc)) {
        givenBack += 1;
        givenBackAt = Date.now();
        // A copy under way first, or it would land on the clipboard after that was emptied.
        await Promise.race([shortcut.then(() => desktop.forgetText()), delay(2_000)]);
      }
      if (control === "person") {
        activeBrowserAbort?.abort(new PageHeld());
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
    // The desktop as a whole: in the same queue, since the browser is on it.
    if (pathname === "/browser/computer") {
      const id = typeof body.id === "string" ? body.id : undefined;
      if (body.action === "stop") {
        if (id) handSteps.get(id)?.abort(STOPPED);
        return sendJson(res, 200, { ok: true });
      }
      const abortController = new AbortController();
      if (id) handSteps.set(id, abortController);
      // Nobody waits for it any more.
      res.once("close", () => abortController.abort(STOPPED));
      try {
        const step = stepIn(body);
        const seen = await enqueueBrowser(async (signal) => {
          await raceWithAbort(ensureScreenRunning(), signal);
          return woundDown(hands.use(step, () => assertAgentControl(signal)), signal);
        }, abortController);
        return sendJson(res, 200, { ok: true, ...seen });
      } catch (error) {
        const scrubbed = scrubBrowserError(error);
        return sendJson(res, scrubbed.status, { ok: false, code: scrubbed.code, error: scrubbed.error });
      } finally {
        if (id) handSteps.delete(id);
      }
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
            if (await isSecret(target)) {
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
        // One file its own owner cannot read must not cost all the others.
        "--ignore-failed-read",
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
      const exitResult = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        spawnError?: Error;
      }>((resolveExit) => {
        tar.once("close", (code, signal) => resolveExit({ code, signal }));
        tar.once("error", (err) => resolveExit({ code: null, signal: null, spawnError: err }));
      });
      const archive = Buffer.concat(chunks);
      // GNU tar exits 1 when a file changes while being read ("file changed as we read it"),
      // which still yields a valid archive. Fail closed on exitCode >= 2, signals, or spawn errors.
      const exportSucceeded =
        !exitResult.spawnError &&
        exitResult.signal === null &&
        (exitResult.code === 0 || exitResult.code === 1) &&
        archive.length > 0;
      if (!exportSucceeded) {
        console.error(
          `[backup/export] tar failed target=${target} code=${String(exitResult.code)} signal=${String(exitResult.signal)}${exitResult.spawnError ? ` error=${exitResult.spawnError.message}` : ""}`,
        );
        return sendJson(res, 500, {
          ok: false,
          code: "backup_failed",
          error: "Backup archive failed.",
        });
      }
      if (exitResult.code === 1) {
        console.warn(`[backup/export] tar exited 1 (file changed while reading) target=${target}`);
      }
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
      if (target === "workspace") {
        if (!existsSync(dir)) {
          if (useFsWorker) {
            await runFsOp("mkdir", { path: dir });
          } else {
            await mkdir(dir, { recursive: true, mode: 0o2775 });
          }
        }
      } else {
        await mkdir(dir, { recursive: true, mode: 0o700 });
      }
      const archive = await readBodyBytes(req, 512 * 1024 * 1024);
      if (archive.length === 0) return sendJson(res, 200, { ok: true });

      // Preflight inspection: refuse archives with `..`, absolute member paths, outside hardlinks,
      // devices, or tar-slip symlink traversals BEFORE extraction.
      const listProc = spawnTar(target, ["--quoting-style=c", "-tv", "--zstd", "-f", "-"]);
      listProc.stdin?.on("error", () => {});
      const listChunks: Buffer[] = [];
      listProc.stdout?.on("data", (c: Buffer) => listChunks.push(c));
      listProc.stdin?.end(archive);
      const listResult = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        spawnError?: Error;
      }>((resolveExit) => {
        listProc.once("close", (code, signal) => resolveExit({ code, signal }));
        listProc.once("error", (err) => resolveExit({ code: null, signal: null, spawnError: err }));
      });
      if (listResult.spawnError || listResult.signal !== null || listResult.code !== 0) {
        console.error(
          `[backup/restore] tar listing failed target=${target} code=${String(listResult.code)} signal=${String(listResult.signal)}`,
        );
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

      // Preserve existing directory metadata (`--no-overwrite-dir`) so `/workspace` keeps its
      // `agent:agent` ownership and `2775` permissions across restores.
      const tar = spawnTar(target, [
        "-x",
        "--zstd",
        "-f",
        "-",
        "-C",
        dir,
        "--no-same-owner",
        "--no-same-permissions",
        "--no-overwrite-dir",
      ]);
      tar.stdin?.on("error", () => {});
      tar.stdin?.end(archive);
      const extractResult = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        spawnError?: Error;
      }>((resolveExit) => {
        tar.once("close", (code, signal) => resolveExit({ code, signal }));
        tar.once("error", (err) => resolveExit({ code: null, signal: null, spawnError: err }));
      });
      if (extractResult.spawnError || extractResult.signal !== null || extractResult.code !== 0) {
        console.error(
          `[backup/restore] tar extract failed target=${target} code=${String(extractResult.code)} signal=${String(extractResult.signal)}`,
        );
        return sendJson(res, 500, {
          ok: false,
          code: "restore_failed",
          error: "Restore archive failed.",
        });
      }
      if (target === "browser-profile") {
        await chmod(dir, 0o700).catch(() => {});
      } else {
        // GNU tar 1.34 resets `.` mode under umask even with --no-overwrite-dir; restore 2775 as `agent`.
        await runFsOp("ensure_workspace_perms", {}).catch(() => {});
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
      if (error instanceof PayloadTooLargeError) {
        return sendJson(res, 413, { ok: false, code: "payload_too_large", error: error.message });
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

  // Only the Worker closes a quiet connection (after 5 s). Node counts from when it sent, so after a
  // big answer it closed first, and a command on its way just then was lost with a 500.
  server.keepAliveTimeout = 0;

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
    desktop.setTimeZone(String(req.headers["x-time-zone"] ?? ""));
    try {
      await ensureScreenRunning();
    } catch {
      return reject(502, "Bad Gateway");
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const rfb: Socket = createConnection(vncSocketPath);
      const filter = new RfbClientFilter();
      /** What came after an offer of text or a shortcut, until that is done. */
      let waiting: Buffer[] | undefined;
      const hold = (work: Promise<void>) => {
        waiting = [];
        void Promise.race([work.catch(() => {}), delay(2_000)]).then(() => {
          const next = waiting ?? [];
          waiting = undefined;
          if (currentControl() === "person" && !rfb.destroyed) pass(next);
        });
      };
      /** The person's ⌘A, ⌘C, or ⌘V without text: in the browser and Files, never in Terminal. */
      const use = async (asked: Asked): Promise<void> => {
        const [turn, until] = [givenBack, Date.now() + 2_000];
        const mayAct = () =>
          currentControl() === "person" && turn === givenBack && Date.now() < until && !rfb.destroyed;
        const press = async (letter: "a" | "c" | "v") => {
          if (!mayAct()) return;
          const keys = [0xffe3, letter.charCodeAt(0)];
          for (const key of keys) rfb.write(keyFrame(key, true));
          // Held for a moment, as a finger does: a small screen misses some keys otherwise.
          await delay(50);
          for (const key of keys.reverse()) rfb.write(keyFrame(key, false));
        };
        let text = "";
        try {
          const window = await desktop.active();
          if (asked === "paste") {
            if (window === "files" && (await desktop.hasCopied())) await press("v");
          } else if (window === "browser" || window === "files") {
            if (asked === "all") {
              await press("a");
              // What is marked is read on the page itself, which first has to get there.
              await delay(150);
            } else if (window === "files") {
              desktop.noteCopy(true);
              await press("c");
            } else {
              text = await hands.copied(() => press("c"));
              if (text) desktop.noteCopy(false);
            }
          }
        } finally {
          // Each ⌘C is answered, if only with nothing, so that the app never takes one's answer for
          // another's. The screen's own messages are never text.
          if (asked === "copy" && ws.readyState === ws.OPEN) ws.send(mayAct() ? text : "");
        }
      };
      const pass = (frames: Buffer[]) => {
        for (const frame of frames) {
          if (waiting && waitsForText(frame)) {
            waiting.push(frame);
            continue;
          }
          const asked = asksFor(frame);
          if (asked) {
            shortcut = use(asked).catch(() => {});
            hold(shortcut);
            continue;
          }
          rfb.write(frame);
          if (offersText(frame)) hold(desktop.lendText());
        }
      };
      ws.on("message", (data: RawData) => {
        const buf = rawDataToBuffer(data);
        try {
          pass(filter.push(buf, currentControl() === "agent"));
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
      destroyExecPipes(child);
      child.unref();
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
    await closeFsWorker();
    await closeBrowser();
    await closeScreen();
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
