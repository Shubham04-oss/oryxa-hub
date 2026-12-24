// Per-user container daemon listening on :8080 inside Cloudflare Containers.
// Provides /health, /exec, /fs/*, /browser/*, /backup/*, and /display (RFB WebSocket bridge).
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { dirname, posix, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Browser, ElementHandle, Page } from "playwright-core";
import { checkOutboundUrl } from "../src/auth.ts";

const PORT = Number(process.env.PORT ?? 8080);
const WORKSPACE_ROOT = "/workspace";
const TEMP_ROOT = "/tmp/.eve";
const BROWSER_PROFILE_DIR = process.env.ORYXA_BROWSER_PROFILE ?? "/home/agent/.oryxa/browser-profile";
const HUB_DOMAIN = process.env.HUB_DOMAIN;
const MAX_CHARS = 50_000;
const STEP_MS = 10_000;
const EXEC_DEFAULT_TIMEOUT_MS = 120_000;
const ALLOWED_ROOTS = [WORKSPACE_ROOT, TEMP_ROOT] as const;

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

class PathRefused extends Error {
  override name = "PathRefused";
}

class PageRefused extends Error {
  override name = "PageRefused";
}

class PageHeld extends PageRefused {
  override name = "PageHeld";
}

let control: Control = "agent";
const currentControl = (): Control => control;
let xvncProc: ChildProcess | null = null;
let openboxProc: ChildProcess | null = null;
let chromiumProc: ChildProcess | null = null;
let browserQueue: Promise<unknown> = Promise.resolve();
let activeTabId: string | undefined;

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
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

function isInsideAllowedRoot(candidate: string): boolean {
  return ALLOWED_ROOTS.some(
    (root) => candidate === root || candidate.startsWith(`${root}/`),
  );
}

/** Confines any path strictly inside `/workspace` or `/tmp/.eve`, defeating `..` and symlinks. */
async function confinePath(rawPath: string): Promise<string> {
  if (!rawPath || rawPath.includes("\0")) {
    throw new PathRefused("Invalid file path.");
  }
  const normalized = posix.normalize(
    rawPath.startsWith("/") ? rawPath : posix.join(WORKSPACE_ROOT, rawPath),
  );
  const absolute = resolve(normalized);
  if (!isInsideAllowedRoot(absolute)) {
    throw new PathRefused("Path is outside allowed sandbox directories.");
  }

  // Walk up to the nearest existing ancestor and verify its realpath stays inside allowed roots.
  let probe = absolute;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe)) {
    const real = await realpath(probe);
    if (!isInsideAllowedRoot(real)) {
      throw new PathRefused("Symlink target escapes sandbox directories.");
    }
  }
  return absolute;
}

// --- /exec: bash -lc with AI_AGENT=eve, process-group kill, stdin, offline-by-default ---

function spawnShell(options: {
  command: string;
  cwd: string;
  env: Record<string, string>;
  network: "offline" | "online";
}): ChildProcess {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: process.env.HOME ?? "/home/agent",
    LANG: "C.UTF-8",
    AI_AGENT: "eve",
    ...options.env,
  };
  if (options.network === "offline") {
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.ALL_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;
    delete env.all_proxy;
    env.ORYXA_SANDBOX_NETWORK = "offline";
  }

  // ponytail: `unshare -rn` provides kernel network-namespace isolation when user namespaces are
  // permitted by the container runtime; if the runtime disallows CLONE_NEWUSER, fall back cleanly
  // to bash while keeping proxy variables stripped and ORYXA_SANDBOX_NETWORK=offline set.
  if (options.network === "offline") {
    return spawn(
      "bash",
      [
        "-lc",
        'if command -v unshare >/dev/null 2>&1 && unshare -rn true 2>/dev/null; then exec unshare -rn bash -lc "$1"; else exec bash -lc "$1"; fi',
        "_",
        options.command,
      ],
      { cwd: options.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] },
    );
  }
  return spawn("bash", ["-lc", options.command], {
    cwd: options.cwd,
    env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function killProcessGroup(child: ChildProcess): void {
  if (!child.pid) return;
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
    return sendJson(res, 400, { ok: false, code: "invalid_command", error: "Command is required." });
  }
  const cwd = body.cwd ? await confinePath(body.cwd) : WORKSPACE_ROOT;
  await mkdir(cwd, { recursive: true });
  const network = body.network === "online" ? "online" : "offline";
  const timeoutMs = Math.min(Math.max(body.timeoutMs ?? EXEC_DEFAULT_TIMEOUT_MS, 1_000), 600_000);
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
  res.on("close", onDisconnect);
  req.socket?.on("close", onDisconnect);

  if (streaming) {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.flushHeaders();
    child.stdout?.on("data", (chunk: Buffer) => {
      res.write(`${JSON.stringify({ stream: "stdout", data: chunk.toString("base64") })}\n`);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      res.write(`${JSON.stringify({ stream: "stderr", data: chunk.toString("base64") })}\n`);
    });
    child.on("close", (code) => {
      finished = true;
      clearTimeout(timer);
      res.write(`${JSON.stringify({ exitCode: code ?? 137 })}\n`);
      res.end();
    });
    child.on("error", () => {
      finished = true;
      clearTimeout(timer);
      res.write(`${JSON.stringify({ exitCode: 127 })}\n`);
      res.end();
    });
    return;
  }

  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => outChunks.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));
  const exitCode = await new Promise<number>((resolveExit) => {
    child.on("close", (code) => resolveExit(code ?? 137));
    child.on("error", () => resolveExit(127));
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
      : [{ path: body.path as string | undefined, contentBase64: body.contentBase64 as string | undefined }];
    for (const file of batch) {
      const target = await confinePath(String(file.path ?? ""));
      await mkdir(dirname(target), { recursive: true });
      const data = Buffer.from(String(file.contentBase64 ?? ""), "base64");
      await writeFile(target, data);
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
    const target = await confinePath(String(body.path ?? WORKSPACE_ROOT));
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
    await mkdir(target, { recursive: true });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === "/fs/remove") {
    const target = await confinePath(String(body.path ?? ""));
    if (target === WORKSPACE_ROOT || target === TEMP_ROOT) {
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
    await delay(400);
  }
  if (!openboxProc || openboxProc.exitCode !== null) {
    openboxProc = spawn("openbox", [], {
      env: { ...process.env, DISPLAY: ":99" },
      stdio: "ignore",
    });
    await delay(200);
  }
  if (!chromiumProc || chromiumProc.exitCode !== null) {
    await mkdir(BROWSER_PROFILE_DIR, { recursive: true });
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
        `--user-data-dir=${BROWSER_PROFILE_DIR}`,
        "about:blank",
      ],
      { env: { ...process.env, DISPLAY: ":99" }, stdio: "ignore" },
    );
    for (let i = 0; i < 60; i++) {
      const ok = await fetch("http://127.0.0.1:9222/json/version")
        .then((r) => r.ok)
        .catch(() => false);
      if (ok) break;
      await delay(150);
    }
  }
}

async function closeBrowser(): Promise<void> {
  for (const proc of [chromiumProc, openboxProc, xvncProc]) {
    if (proc && proc.exitCode === null) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // Ignore already-stopped processes.
      }
    }
  }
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
    if (await page.evaluate(() => document.visibilityState === "visible").catch(() => false)) {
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
    .evaluateAll((fields) => fields.some((field) => (field as HTMLInputElement).value !== ""));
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
  return (await found.nth((act.nth ?? 1) - 1).elementHandle({ timeout: STEP_MS })) as ElementHandle<Element>;
}

function enqueueBrowser<T>(step: () => Promise<T>): Promise<T> {
  const run = browserQueue.catch(() => {}).then(step);
  browserQueue = run;
  return run;
}

async function withPage(step: (page: Page) => Promise<void>) {
  if (currentControl() === "person") {
    throw new PageHeld(
      "The person has the page now. Say what you are waiting for and stop: they will give it back.",
    );
  }
  await ensureBrowserRunning();
  const { chromium } = await import("playwright-core");
  let browser: Browser | undefined;
  try {
    browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { timeout: 15_000 });
    const [context] = browser.contexts();
    if (!context) throw new Error("Browser has no context.");
    const before = context.pages();
    const page = (await frontPageOf(before)) ?? (await context.newPage());
    await step(page);
    if (currentControl() === "person") {
      throw new PageHeld(
        "The person has the page now. Say what you are waiting for and stop: they will give it back.",
      );
    }
    const opened = context.pages().filter((other) => other !== page && !before.includes(other));
    const current = opened.at(-1) ?? (page.isClosed() ? await frontPageOf(context.pages()) : page);
    if (!current) throw new PageRefused("The page closed itself. Open another.");
    activeTabId = await tabIdOf(current);
    return await snapshotPage(current);
  } finally {
    await browser?.close().catch(() => {});
  }
}

async function handleBrowser(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson<Record<string, unknown>>(req);
  if (pathname === "/browser/control") {
    if (body.control !== "agent" && body.control !== "person") {
      return sendJson(res, 400, { ok: false, code: "invalid_control", error: "Invalid control value." });
    }
    control = body.control;
    return sendJson(res, 200, { ok: true, control });
  }
  if (pathname === "/browser/close") {
    await closeBrowser();
    return sendJson(res, 200, { ok: true });
  }

  try {
    const seen = await enqueueBrowser(async () => {
      if (pathname === "/browser/open") {
        const rawUrl = String(body.url ?? "");
        checkOutboundUrl(rawUrl, { hubDomain: HUB_DOMAIN });
        return withPage(async (page) => {
          await page.goto(rawUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
        });
      }
      if (pathname === "/browser/look") {
        return withPage(async () => {});
      }
      if (pathname === "/browser/act") {
        const act = body as unknown as BrowserActInput;
        return withPage(async (page) => {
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
          checkSameSite(page.url());
          const target = await resolveTarget(page, act);
          checkSameSite(await target.evaluate(() => location.href));
          if (act.action === "click") {
            await target.click({ timeout: STEP_MS });
          } else if (act.action === "select") {
            await target.selectOption({ label: act.text ?? "" }, { timeout: STEP_MS });
          } else {
            if (await target.evaluate((el, selector) => el.matches(selector), SECRET_FIELD_SELECTOR)) {
              throw new PageRefused(
                "Never type a password, a code or a card. Ask the person to take over for it.",
              );
            }
            await target.fill(act.text ?? "", { timeout: STEP_MS });
            if (act.enter) await target.press("Enter", { timeout: STEP_MS });
          }
          await delay(500);
        });
      }
      throw new PageRefused("Unknown browser action.");
    });
    sendJson(res, 200, { ok: true, ...seen });
  } catch (error) {
    const scrubbed = scrubBrowserError(error);
    sendJson(res, scrubbed.status, { ok: false, code: scrubbed.code, error: scrubbed.error });
  }
}

// --- /backup/{export,restore}: zstd tar archives with selective cache exclusion ---

async function handleBackup(pathname: string, url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (pathname === "/backup/export") {
    const body = await readJson<{ target?: string }>(req);
    const target = body.target;
    if (target !== "workspace" && target !== "browser-profile") {
      return sendJson(res, 400, { ok: false, code: "invalid_target", error: "Invalid backup target." });
    }
    const dir = target === "workspace" ? WORKSPACE_ROOT : BROWSER_PROFILE_DIR;
    if (!existsSync(dir)) {
      res.writeHead(204);
      res.end();
      return;
    }
    const args = ["--zstd", "-cf", "-", "-C", dir, ...(target === "browser-profile" ? PROFILE_EXCLUDES : []), "."];
    const tar = spawn("tar", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    tar.stdout.on("data", (c: Buffer) => chunks.push(c));
    const exitCode = await new Promise<number>((r) => tar.on("close", (code) => r(code ?? 1)));
    if (exitCode !== 0 && chunks.length === 0) {
      return sendJson(res, 500, { ok: false, code: "backup_failed", error: "Backup archive failed." });
    }
    const archive = Buffer.concat(chunks);
    res.writeHead(200, { "content-type": "application/zstd", "content-length": String(archive.length) });
    res.end(archive);
    return;
  }

  if (pathname === "/backup/restore") {
    const target = url.searchParams.get("target");
    if (target !== "workspace" && target !== "browser-profile") {
      return sendJson(res, 400, { ok: false, code: "invalid_target", error: "Invalid restore target." });
    }
    const dir = target === "workspace" ? WORKSPACE_ROOT : BROWSER_PROFILE_DIR;
    await mkdir(dir, { recursive: true });
    const archive = await readBodyBytes(req, 512 * 1024 * 1024);
    if (archive.length === 0) return sendJson(res, 200, { ok: true });
    const tar = spawn(
      "tar",
      ["--zstd", "-xf", "-", "--no-same-owner", "--no-absolute-names", "-C", dir],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    tar.stdin.end(archive);
    const exitCode = await new Promise<number>((r) => tar.on("close", (code) => r(code ?? 1)));
    if (exitCode !== 0) {
      return sendJson(res, 500, { ok: false, code: "restore_failed", error: "Restore archive failed." });
    }
    return sendJson(res, 200, { ok: true });
  }

  sendJson(res, 404, { ok: false, code: "not_found", error: "Unknown backup endpoint." });
}

// --- /display: RFB WebSocket <-> 127.0.0.1:5900 bridge with read-only input filter ---

/**
 * Parses RFB client->server frames and drops KeyEvent (4), PointerEvent (5), and ClientCutText (6)
 * whenever `control === "agent"` while keeping RFB framing synchronized.
 */
class RfbClientFilter {
  #phase: "version" | "security" | "clientInit" | "messages" = "version";
  #buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer, isAgentControlled: boolean): Buffer[] {
    this.#buf = Buffer.concat([this.#buf, chunk]);
    const forward: Buffer[] = [];

    for (;;) {
      if (this.#phase === "version") {
        if (this.#buf.length < 12) break;
        forward.push(this.#buf.subarray(0, 12));
        this.#buf = this.#buf.subarray(12);
        this.#phase = "security";
        continue;
      }
      if (this.#phase === "security") {
        // RFB 3.8 SecurityType selection (1 byte for SecurityTypes=None).
        if (this.#buf.length < 1) break;
        forward.push(this.#buf.subarray(0, 1));
        this.#buf = this.#buf.subarray(1);
        this.#phase = "clientInit";
        continue;
      }
      if (this.#phase === "clientInit") {
        if (this.#buf.length < 1) break;
        forward.push(this.#buf.subarray(0, 1));
        this.#buf = this.#buf.subarray(1);
        this.#phase = "messages";
        continue;
      }

      if (this.#buf.length < 1) break;
      const msgType = this.#buf[0];
      let msgLen: number | null = null;
      if (msgType === 0) msgLen = 20; // SetPixelFormat
      else if (msgType === 2) {
        // SetEncodings: 4 + 4 * number-of-encodings
        if (this.#buf.length < 4) break;
        msgLen = 4 + this.#buf.readUInt16BE(2) * 4;
      } else if (msgType === 3) msgLen = 10; // FramebufferUpdateRequest
      else if (msgType === 4) msgLen = 8; // KeyEvent
      else if (msgType === 5) msgLen = 6; // PointerEvent
      else if (msgType === 6) {
        // ClientCutText: 8 + length (cap at 16 MiB to prevent unbounded buffering).
        if (this.#buf.length < 8) break;
        const cutLen = this.#buf.readUInt32BE(4);
        if (cutLen > 16 * 1024 * 1024) {
          this.#buf = Buffer.alloc(0);
          break;
        }
        msgLen = 8 + cutLen;
      } else {
        // Unknown extension message: pass through only when person holds control, else drop buffer.
        if (!isAgentControlled) forward.push(this.#buf);
        this.#buf = Buffer.alloc(0);
        break;
      }

      if (this.#buf.length < msgLen) break;
      const frame = this.#buf.subarray(0, msgLen);
      this.#buf = this.#buf.subarray(msgLen);
      const isInputEvent = msgType === 4 || msgType === 5 || msgType === 6;
      if (!isAgentControlled || !isInputEvent) {
        forward.push(frame);
      }
    }

    return forward;
  }
}

async function startServer(): Promise<void> {
  await mkdir(WORKSPACE_ROOT, { recursive: true });
  await mkdir(TEMP_ROOT, { recursive: true });

  const { WebSocketServer } = await import("ws");
  const wss = new WebSocketServer({ noServer: true });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    try {
      if (req.method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, { ok: true });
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
      sendJson(res, 500, { ok: false, code: "daemon_error", error: "Internal container error." });
    }
  });

  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    if (url.pathname !== "/display") {
      socket.destroy();
      return;
    }
    try {
      await ensureBrowserRunning();
    } catch {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws: {
      readyState: number;
      OPEN: number;
      send(data: Buffer): void;
      close(): void;
      on(event: "message", listener: (data: Buffer | Buffer[] | ArrayBuffer) => void): void;
      on(event: "close" | "error", listener: () => void): void;
    }) => {
      const rfb: Socket = netConnect(5900, "127.0.0.1");
      const filter = new RfbClientFilter();
      ws.on("message", (data: Buffer | Buffer[] | ArrayBuffer) => {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        for (const frame of filter.push(buf, currentControl() === "agent")) {
          rfb.write(frame);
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

  server.listen(PORT, "0.0.0.0");
}

await startServer();
