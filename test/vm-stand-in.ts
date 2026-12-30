// In-process stand-in for the Cloudflare per-person VM Worker (vm/src/index.ts + user-vm.ts + daemon).
// Enforces the exact HMAC-SHA256 control-plane verification, single-use HKDF("live-view") JWS tickets
// via Sec-WebSocket-Protocol, per-(orgId:personId) isolated workspaces and browser state, control
// handover, and DELETE /v1/vm hard wipe.
//
//   node test/vm-stand-in.ts            # listens on 127.0.0.1:4300, or PORT
//
// Never use outside local development and tests.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import {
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
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import {
  checkOutboundUrl,
  extractLiveTicketProtocol,
  MemoryJtiStore,
  verifyControlRequest,
  verifyLiveTicket,
  vmIdFor,
} from "../vm/src/auth.ts";

export const STAND_IN_SECRET = "oryxa_vm_stand_in_secret_at_least_32_characters_long";

type Control = "agent" | "person";
type BrowserPage = { url: string; title: string; text: string; truncated: boolean };

type UserVmRecord = {
  readonly orgId: string;
  readonly personId: string;
  readonly vmId: string;
  readonly rootDir: string;
  readonly workspaceDir: string;
  readonly tmpDir: string;
  control: Control;
  page: BrowserPage | null;
  readonly liveSockets: Set<Socket>;
};

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function writeWsCloseFrame(socket: Socket, code: number, reason: string): void {
  const reasonBytes = Buffer.from(reason, "utf8");
  const payload = Buffer.alloc(2 + reasonBytes.length);
  payload.writeUInt16BE(code, 0);
  reasonBytes.copy(payload, 2);
  const frame = Buffer.alloc(2 + payload.length);
  frame[0] = 0x88; // FIN + Close opcode
  frame[1] = payload.length;
  payload.copy(frame, 2);
  try {
    socket.write(frame, () => {
      socket.end();
      setTimeout(() => socket.destroy(), 25).unref();
    });
  } catch {
    socket.destroy();
  }
}

function writeWsFrame(socket: Socket, opcode: number, payload: Buffer): void {
  if (socket.destroyed) return;
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  try {
    socket.write(Buffer.concat([header, payload]));
  } catch {
    socket.destroy();
  }
}

function writeWsText(socket: Socket, text: string): void {
  writeWsFrame(socket, 0x1, Buffer.from(text, "utf8"));
}

/** Minimal RFC 6455 masked client-frame decoder for stand-in WebSocket tests. */
function attachWsFrameReader(
  socket: Socket,
  handlers: {
    onText: (text: string) => void;
    onClose: () => void;
  },
): void {
  let buf: Buffer = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) break;
      const opcode = (buf[0] as number) & 0x0f;
      const masked = ((buf[1] as number) & 0x80) !== 0;
      let payloadLen = (buf[1] as number) & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (buf.length < 4) break;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) break;
        payloadLen = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + payloadLen) break;
      const mask = masked ? buf.subarray(offset, offset + 4) : null;
      const rawPayload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + payloadLen));
      buf = buf.subarray(offset + maskLen + payloadLen);
      if (mask) {
        for (let i = 0; i < rawPayload.length; i++) {
          rawPayload[i] = (rawPayload[i] as number) ^ (mask[i % 4] as number);
        }
      }
      if (opcode === 0x8) {
        handlers.onClose();
        socket.end();
        break;
      }
      if (opcode === 0x9) {
        writeWsFrame(socket, 0xa, rawPayload);
        continue;
      }
      if (opcode === 0x1) {
        handlers.onText(rawPayload.toString("utf8"));
      }
    }
  });
}

function siteOf(address: string): string {
  try {
    const url = new URL(address.includes("://") ? address : `https://${address}`);
    return /^https?:$/.test(url.protocol) ? url.host.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

const STAND_IN_MAX_STREAM_BYTES = 512 * 1024;
const STAND_IN_RUNAWAY_BYTES = 4 * 1024 * 1024;
const STAND_IN_MAX_READ_BYTES = 2 * 1024 * 1024;
const STAND_IN_MAX_WRITE_BYTES = 8 * 1024 * 1024;

function createStandInLimiter(onRunaway: () => void) {
  let outBytes = 0;
  let errBytes = 0;
  let rawBytes = 0;
  let truncated = false;
  let killed = false;
  return {
    get truncated() {
      return truncated;
    },
    accept(stream: "stdout" | "stderr", chunk: Buffer): Buffer | null {
      rawBytes += chunk.length;
      const used = stream === "stdout" ? outBytes : errBytes;
      const remaining = STAND_IN_MAX_STREAM_BYTES - used;
      let accepted: Buffer | null = null;
      if (remaining <= 0) {
        truncated = true;
      } else if (chunk.length > remaining) {
        truncated = true;
        accepted = chunk.subarray(0, remaining);
        if (stream === "stdout") outBytes = STAND_IN_MAX_STREAM_BYTES;
        else errBytes = STAND_IN_MAX_STREAM_BYTES;
      } else {
        accepted = chunk;
        if (stream === "stdout") outBytes += chunk.length;
        else errBytes += chunk.length;
      }
      if (rawBytes >= STAND_IN_RUNAWAY_BYTES && !killed) {
        killed = true;
        truncated = true;
        onRunaway();
      }
      return accepted;
    },
  };
}

export async function startVmStandIn(
  options: { port?: number; secret?: string; hubDomain?: string } = {},
) {
  const secret = options.secret ?? STAND_IN_SECRET;
  const rootTmp = mkdtempSync(join(tmpdir(), "oryxa-vm-stand-in-"));
  const jtiStore = new MemoryJtiStore();
  const vms = new Map<string, UserVmRecord>();
  /** The ids of those their person has stopped. */
  const stopped = new Set<string>();
  const activeChildren = new Set<ChildProcess>();
  const activeSockets = new Set<Socket>();
  const calls: { method: string; path: string; orgId?: string; personId?: string }[] = [];
  const state = {
    down: false,
    asleep: false,
    /** The most it hands over at once: 2 MiB in the image live on 28 December 2026, 8 MiB after it. */
    maxReadBytes: STAND_IN_MAX_READ_BYTES,
    /** What its screen shows besides a picture, or why a step on it is refused. */
    screen: {} as { held?: string; url?: string; title?: string; error?: string },
    /** Called as a step on it comes in, which is then never answered. */
    hangs: undefined as (() => void) | undefined,
    /** Every step it was told to end, and each it was asked for, by the hub's ids. */
    stopped: [] as unknown[],
    steps: [] as unknown[],
  };

  async function vmFor(orgId: string, personId: string): Promise<UserVmRecord> {
    const key = `${orgId}:${personId}`;
    let vm = vms.get(key);
    if (!vm) {
      const vmId = await vmIdFor(orgId, personId);
      const rootDir = join(rootTmp, vmId);
      const workspaceDir = join(rootDir, "workspace");
      const tmpDir = join(rootDir, "tmp-eve");
      mkdirSync(workspaceDir, { recursive: true });
      mkdirSync(tmpDir, { recursive: true });
      vm = {
        orgId,
        personId,
        vmId,
        rootDir,
        workspaceDir,
        tmpDir,
        control: "agent",
        page: null,
        liveSockets: new Set(),
      };
      vms.set(key, vm);
    }
    return vm;
  }

  /** Maps `/workspace/...` or `/tmp/.eve/...` strictly into this user's isolated host directories. */
  async function resolveVmPath(vm: UserVmRecord, rawPath: string): Promise<string> {
    if (!rawPath || rawPath.includes("\0")) {
      throw Object.assign(new Error("Invalid path."), { code: "path_outside_sandbox" });
    }
    const normalized = posix.normalize(
      rawPath.startsWith("/") ? rawPath : posix.join("/workspace", rawPath),
    );
    let base: string;
    let rel: string;
    if (normalized === "/workspace" || normalized.startsWith("/workspace/")) {
      base = vm.workspaceDir;
      rel = normalized.slice("/workspace".length).replace(/^\/+/, "");
    } else if (normalized === "/tmp/.eve" || normalized.startsWith("/tmp/.eve/")) {
      base = vm.tmpDir;
      rel = normalized.slice("/tmp/.eve".length).replace(/^\/+/, "");
    } else {
      throw Object.assign(new Error("Path is outside allowed sandbox directories."), {
        code: "path_outside_sandbox",
      });
    }
    const absolute = resolve(base, rel);
    if (absolute !== base && !absolute.startsWith(`${base}/`)) {
      throw Object.assign(new Error("Path escapes sandbox root."), {
        code: "path_outside_sandbox",
      });
    }
    // Walk every path component with lstat to reject both live and dangling symlinks escaping base.
    // As in the machine itself, a link may lead from either of its two folders into the other.
    const realRoots = [await realpath(vm.workspaceDir), await realpath(vm.tmpDir)];
    const isInside = (real: string) =>
      realRoots.some((root) => real === root || real.startsWith(`${root}/`));
    const segments = rel ? rel.split("/") : [];
    let current = base;
    for (const seg of segments) {
      current = resolve(current, seg);
      const info = await lstat(current).catch((e: NodeJS.ErrnoException) =>
        e.code === "ENOENT" ? null : Promise.reject(e),
      );
      if (!info) break;
      if (info.isSymbolicLink()) {
        const real = await realpath(current).catch(() => null);
        const target = real ?? resolve(dirname(current), await readlink(current));
        if (!isInside(target)) {
          throw Object.assign(new Error("Symlink escapes sandbox root."), {
            code: "path_outside_sandbox",
          });
        }
      }
    }
    let probe = absolute === base ? absolute : dirname(absolute);
    while (!existsSync(probe)) {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (existsSync(probe)) {
      const realProbe = await realpath(probe);
      if (!isInside(realProbe)) {
        throw Object.assign(new Error("Symlink escapes sandbox root."), {
          code: "path_outside_sandbox",
        });
      }
    }
    return absolute;
  }

  async function handleExec(
    vm: UserVmRecord,
    body: Record<string, unknown>,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const command = typeof body.command === "string" ? body.command : "";
    if (!command) {
      return sendJson(res, 400, { ok: false, code: "invalid_command", error: "Command required." });
    }
    const cwd =
      typeof body.cwd === "string" && body.cwd
        ? await resolveVmPath(vm, body.cwd)
        : vm.workspaceDir;
    await mkdir(cwd, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: vm.rootDir,
      AI_AGENT: "eve",
      ORYXA_SANDBOX_NETWORK: body.network === "online" ? "online" : "offline",
      ...((body.env as Record<string, string> | undefined) ?? {}),
    };
    delete env.BASH_ENV;
    delete env.ENV;
    const streaming = (req.headers.accept ?? "").includes("application/x-ndjson");
    const child = spawn("bash", ["--noprofile", "--norc", "-c", command], {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    activeChildren.add(child);
    child.on("close", () => activeChildren.delete(child));
    child.stdin?.on("error", () => {});
    if (child.stdin) {
      if (typeof body.stdinBase64 === "string" && body.stdinBase64.length > 0) {
        child.stdin.end(Buffer.from(body.stdinBase64, "base64"));
      } else {
        child.stdin.end();
      }
    }
    let finished = false;
    let timedOut = false;
    const killTree = () => {
      if (finished || !child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timeoutMs =
      typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
        ? Math.max(Math.trunc(body.timeoutMs), 50)
        : undefined;
    const timer =
      timeoutMs !== undefined
        ? setTimeout(() => {
            if (!finished) {
              timedOut = true;
              killTree();
            }
          }, timeoutMs)
        : undefined;
    timer?.unref();
    const limiter = createStandInLimiter(killTree);
    res.on("close", killTree);
    req.socket?.on("close", killTree);

    if (streaming) {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.flushHeaders();
      child.stdout?.on("data", (chunk: Buffer) => {
        const slice = limiter.accept("stdout", chunk);
        if (slice && !res.writableEnded) {
          res.write(`${JSON.stringify({ stream: "stdout", data: slice.toString("base64") })}\n`);
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        const slice = limiter.accept("stderr", chunk);
        if (slice && !res.writableEnded) {
          res.write(`${JSON.stringify({ stream: "stderr", data: slice.toString("base64") })}\n`);
        }
      });
      child.on("close", (code) => {
        finished = true;
        if (timer) clearTimeout(timer);
        if (!res.writableEnded) {
          res.write(
            `${JSON.stringify({ exitCode: code ?? 137, truncated: limiter.truncated, timedOut })}\n`,
          );
          res.end();
        }
      });
      return;
    }

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (c: Buffer) => {
      const slice = limiter.accept("stdout", c);
      if (slice) out.push(slice);
    });
    child.stderr?.on("data", (c: Buffer) => {
      const slice = limiter.accept("stderr", c);
      if (slice) err.push(slice);
    });
    const exitCode = await new Promise<number>((r) => child.on("close", (code) => r(code ?? 137)));
    finished = true;
    if (timer) clearTimeout(timer);
    sendJson(res, 200, {
      ok: true,
      exitCode,
      stdout: Buffer.concat(out).toString("utf8"),
      stderr: Buffer.concat(err).toString("utf8"),
      truncated: limiter.truncated,
      timedOut,
    });
  }

  async function handleFs(
    vm: UserVmRecord,
    pathname: string,
    body: Record<string, unknown>,
    res: ServerResponse,
  ): Promise<void> {
    if (pathname === "/v1/fs/read") {
      const target = await resolveVmPath(vm, String(body.path ?? ""));
      let info: Awaited<ReturnType<typeof stat>>;
      try {
        info = await stat(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return sendJson(res, 404, { ok: false, code: "not_found", error: "Not found." });
        }
        throw error;
      }
      if (info.isDirectory()) {
        return sendJson(res, 400, {
          ok: false,
          code: "is_directory",
          error: "Path is a directory.",
        });
      }
      if (!info.isFile()) {
        return sendJson(res, 400, {
          ok: false,
          code: "not_a_file",
          error: "Path is not a regular file.",
        });
      }
      if (info.size > state.maxReadBytes) {
        return sendJson(res, 413, {
          ok: false,
          code: "file_too_large",
          error: "File exceeds maximum readable size.",
        });
      }
      const bytes = await readFile(target);
      return sendJson(res, 200, {
        ok: true,
        contentBase64: bytes.toString("base64"),
        size: bytes.byteLength,
      });
    }
    if (pathname === "/v1/fs/write") {
      const files = Array.isArray(body.files)
        ? (body.files as { path?: string; contentBase64?: string }[])
        : [
            {
              path: body.path as string | undefined,
              contentBase64: body.contentBase64 as string | undefined,
            },
          ];
      const contents = files.map((file) => Buffer.from(String(file.contentBase64 ?? ""), "base64"));
      if (Buffer.concat(contents).byteLength > STAND_IN_MAX_WRITE_BYTES) {
        return sendJson(res, 413, {
          ok: false,
          code: "file_too_large",
          error: "Write payload exceeds maximum allowed size (8 MiB).",
        });
      }
      for (const [index, file] of files.entries()) {
        const target = await resolveVmPath(vm, String(file.path ?? ""));
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, contents[index] as Buffer);
      }
      return sendJson(res, 200, { ok: true, written: files.length });
    }
    if (pathname === "/v1/fs/stat") {
      const target = await resolveVmPath(vm, String(body.path ?? ""));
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
    if (pathname === "/v1/fs/list") {
      const target = await resolveVmPath(vm, String(body.path ?? "/workspace"));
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
    if (pathname === "/v1/fs/mkdir") {
      const target = await resolveVmPath(vm, String(body.path ?? ""));
      await mkdir(target, { recursive: true });
      return sendJson(res, 200, { ok: true });
    }
    if (pathname === "/v1/fs/remove") {
      const target = await resolveVmPath(vm, String(body.path ?? ""));
      if (target === vm.workspaceDir || target === vm.tmpDir) {
        return sendJson(res, 403, {
          ok: false,
          code: "path_outside_sandbox",
          error: "Cannot remove sandbox root.",
        });
      }
      await rm(target, { force: Boolean(body.force), recursive: Boolean(body.recursive) });
      return sendJson(res, 200, { ok: true });
    }
    sendJson(res, 404, { ok: false, code: "not_found", error: "Not found." });
  }

  function handleBrowser(
    vm: UserVmRecord,
    method: string,
    pathname: string,
    body: Record<string, unknown>,
    res: ServerResponse,
  ): void {
    if (method === "GET" && pathname === "/v1/browser/status") {
      sendJson(res, 200, {
        ok: true,
        vmId: vm.vmId,
        control: vm.control,
        running: !state.asleep && !stopped.has(vm.vmId),
      });
      return;
    }
    if (method === "POST" && (pathname === "/v1/vm/wake" || pathname === "/v1/vm/stop")) {
      const wake = pathname === "/v1/vm/wake";
      const changed = stopped.has(vm.vmId) === wake;
      if (wake) stopped.delete(vm.vmId);
      else stopped.add(vm.vmId);
      sendJson(res, 200, { ok: true, changed });
      return;
    }
    if (method === "PUT" && pathname === "/v1/browser/control") {
      if (body.control !== "agent" && body.control !== "person") {
        sendJson(res, 400, { ok: false, code: "invalid_control", error: "Invalid control." });
        return;
      }
      const changed = vm.control !== body.control;
      vm.control = body.control;
      sendJson(res, 200, { ok: true, changed, control: vm.control });
      return;
    }
    if (pathname === "/v1/browser/close") {
      vm.page = null;
      sendJson(res, 200, { ok: true });
      return;
    }
    if (vm.control === "person") {
      sendJson(res, 409, {
        ok: false,
        code: "page_held",
        error: "The person has the page now.",
      });
      return;
    }
    if (pathname === "/v1/browser/open") {
      const rawUrl = String(body.url ?? "");
      let parsed: URL;
      try {
        parsed = checkOutboundUrl(rawUrl, { hubDomain: options.hubDomain });
      } catch (error) {
        sendJson(res, 400, {
          ok: false,
          code: "egress_refused",
          error: error instanceof Error ? error.message : "URL refused.",
        });
        return;
      }
      vm.page = {
        url: parsed.href,
        title: `Page at ${parsed.hostname}`,
        text: `- heading "${parsed.hostname}"\n- button "Continue"`,
        truncated: false,
      };
      sendJson(res, 200, { ok: true, ...vm.page });
      return;
    }
    if (pathname === "/v1/browser/look") {
      if (!vm.page) {
        sendJson(res, 400, { ok: false, code: "page_refused", error: "No page is open." });
        return;
      }
      sendJson(res, 200, { ok: true, ...vm.page });
      return;
    }
    if (pathname === "/v1/browser/computer") {
      const { id, ...step } = body;
      if (step.action === "stop") {
        state.stopped.push(id);
        sendJson(res, 200, { ok: true });
        return;
      }
      state.steps.push(id);
      if (state.hangs) {
        state.hangs();
        return;
      }
      const { error, ...screen } = state.screen;
      if (error) {
        sendJson(res, 400, { ok: false, code: "page_refused", error });
        return;
      }
      // Its picture is what it was asked, so a test can read it.
      const picture = Buffer.from(JSON.stringify(step)).toString("base64");
      sendJson(res, 200, { ok: true, ...screen, ...(!screen.held && { picture }) });
      return;
    }
    if (pathname === "/v1/browser/act") {
      if (!vm.page) {
        sendJson(res, 400, { ok: false, code: "page_refused", error: "No page is open." });
        return;
      }
      if (siteOf(vm.page.url) !== siteOf(String(body.site ?? ""))) {
        sendJson(res, 400, {
          ok: false,
          code: "page_refused",
          error:
            "The page is on another site than the one you named. Look at it, and name the site it is on.",
        });
        return;
      }
      if (
        body.action === "type" &&
        /^(password|code|card)$/i.test(String(body.name ?? "").trim())
      ) {
        sendJson(res, 400, {
          ok: false,
          code: "page_refused",
          error: "Never type a password, a code or a card. Ask the person to take over for it.",
        });
        return;
      }
      vm.page = {
        ...vm.page,
        text: `${vm.page.text}\n- status "${String(body.action)}:${String(body.name)}"`,
        ...(body.name === "Next" && { url: new URL("/next", vm.page.url).href }),
      };
      sendJson(res, 200, { ok: true, ...vm.page });
      return;
    }
    sendJson(res, 404, { ok: false, code: "not_found", error: "Not found." });
  }

  function hardWipeVm(orgId: string, personId: string): void {
    const key = `${orgId}:${personId}`;
    const vm = vms.get(key);
    if (!vm) return;
    for (const socket of vm.liveSockets) {
      writeWsCloseFrame(socket, 4003, "VM wiped");
    }
    vm.liveSockets.clear();
    rmSync(vm.rootDir, { recursive: true, force: true });
    vms.delete(key);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://stand-in");
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname.startsWith("/live/")) {
      return sendJson(res, 426, {
        ok: false,
        code: "upgrade_required",
        error: "WebSocket upgrade required.",
      });
    }

    const rawBody = await readRawBody(req);
    calls.push({
      method,
      path: `${url.pathname}${url.search}`,
      orgId: req.headers["x-oryxa-org-id"] as string | undefined,
      personId: req.headers["x-oryxa-person-id"] as string | undefined,
    });

    if (state.down) {
      return sendJson(res, 503, { ok: false, code: "unavailable", error: "Stand-in is down." });
    }

    const verified = await verifyControlRequest({
      method,
      path: `${url.pathname}${url.search}`,
      headers: req.headers,
      body: rawBody,
      secret,
      jtiStore,
    });
    if (!verified.ok) {
      return sendJson(res, 401, { ok: false, code: verified.code, error: verified.error });
    }

    if (method === "DELETE" && url.pathname === "/v1/vm") {
      hardWipeVm(verified.orgId, verified.personId);
      return sendJson(res, 200, { ok: true });
    }

    const body =
      rawBody.length > 0 ? (JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>) : {};
    if (
      url.pathname === "/v1/fs/remove" &&
      body.cleanupOnly === true &&
      !vms.has(`${verified.orgId}:${verified.personId}`)
    ) {
      return sendJson(res, 200, { ok: true, skipped: true });
    }

    const vm = await vmFor(verified.orgId, verified.personId);

    try {
      if (method === "POST" && url.pathname === "/v1/exec") {
        return await handleExec(vm, body, req, res);
      }
      if (url.pathname.startsWith("/v1/fs/")) {
        return await handleFs(vm, url.pathname, body, res);
      }
      if (/^\/v1\/(browser|vm)\//.test(url.pathname)) {
        return handleBrowser(vm, method, url.pathname, body, res);
      }
      sendJson(res, 404, { ok: false, code: "not_found", error: "Not found." });
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "path_outside_sandbox") {
        return sendJson(res, 403, { ok: false, code, error: "Path outside sandbox." });
      }
      sendJson(res, 500, { ok: false, code: "stand_in_error", error: "Internal stand-in error." });
    }
  });

  server.on("connection", (socket) => {
    activeSockets.add(socket);
    socket.on("close", () => activeSockets.delete(socket));
  });

  server.on("upgrade", async (req, socket) => {
    const rejectUpgrade = (status: number, reason: string) => {
      socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    const url = new URL(req.url ?? "/", "http://stand-in");

    if (url.pathname === "/v1/exec/ws") {
      const wsKey = req.headers["sec-websocket-key"];
      if (typeof wsKey !== "string" || !wsKey) return rejectUpgrade(400, "Bad Request");
      const verified = await verifyControlRequest({
        method: "GET",
        path: `${url.pathname}${url.search}`,
        headers: req.headers,
        body: "",
        secret,
        jtiStore,
      });
      if (!verified.ok) return rejectUpgrade(401, "Unauthorized");

      const vm = await vmFor(verified.orgId, verified.personId);
      const accept = createHash("sha1").update(`${wsKey}${WS_GUID}`).digest("base64");
      const tcpSocket = socket as Socket;
      tcpSocket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          "",
        ].join("\r\n"),
      );

      let child: ChildProcess | null = null;
      const killChild = () => {
        if (!child?.pid) return;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        child = null;
      };
      tcpSocket.on("close", killChild);
      tcpSocket.on("error", killChild);

      attachWsFrameReader(tcpSocket, {
        onClose: killChild,
        onText: async (raw) => {
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            return;
          }
          if (msg.type === "start" && !child) {
            const command = typeof msg.command === "string" ? msg.command : "";
            if (!command) {
              writeWsText(
                tcpSocket,
                JSON.stringify({
                  type: "error",
                  code: "invalid_command",
                  error: "Command required.",
                }),
              );
              writeWsCloseFrame(tcpSocket, 1008, "Command required");
              return;
            }
            try {
              const cwd =
                typeof msg.cwd === "string" && msg.cwd
                  ? await resolveVmPath(vm, msg.cwd)
                  : vm.workspaceDir;
              await mkdir(cwd, { recursive: true });
              const env: NodeJS.ProcessEnv = {
                PATH: process.env.PATH,
                HOME: vm.rootDir,
                AI_AGENT: "eve",
                ORYXA_SANDBOX_NETWORK: msg.network === "online" ? "online" : "offline",
                ...((msg.env as Record<string, string> | undefined) ?? {}),
              };
              delete env.BASH_ENV;
              delete env.ENV;
              const spawned = spawn("bash", ["--noprofile", "--norc", "-c", command], {
                cwd,
                env,
                detached: true,
                stdio: ["pipe", "pipe", "pipe"],
              });
              child = spawned;
              const limiter = createStandInLimiter(killChild);
              activeChildren.add(spawned);
              spawned.stdin?.on("error", () => {});
              spawned.once("close", () => activeChildren.delete(spawned));
              writeWsText(tcpSocket, JSON.stringify({ type: "started" }));
              spawned.stdout?.on("data", (chunk: Buffer) => {
                const slice = limiter.accept("stdout", chunk);
                if (slice) {
                  writeWsText(
                    tcpSocket,
                    JSON.stringify({ type: "stdout", data: slice.toString("base64") }),
                  );
                }
              });
              spawned.stderr?.on("data", (chunk: Buffer) => {
                const slice = limiter.accept("stderr", chunk);
                if (slice) {
                  writeWsText(
                    tcpSocket,
                    JSON.stringify({ type: "stderr", data: slice.toString("base64") }),
                  );
                }
              });
              spawned.once("close", (code) => {
                if (child === spawned) child = null;
                writeWsText(
                  tcpSocket,
                  JSON.stringify({
                    type: "exit",
                    exitCode: code ?? 137,
                    truncated: limiter.truncated,
                  }),
                );
                writeWsCloseFrame(tcpSocket, 1000, "Done");
              });
            } catch (error) {
              const code = (error as { code?: string })?.code ?? "stand_in_error";
              writeWsText(
                tcpSocket,
                JSON.stringify({ type: "error", code, error: "Failed to start command." }),
              );
              writeWsCloseFrame(tcpSocket, 1008, "Start failed");
            }
          } else if (msg.type === "stdin" && typeof msg.data === "string") {
            if (child?.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
              child.stdin.write(Buffer.from(msg.data, "base64"));
            }
          } else if (msg.type === "stdin_eof") {
            if (child?.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
              child.stdin.end();
            }
          } else if (msg.type === "kill") {
            killChild();
          }
        },
      });
      return;
    }

    if (!url.pathname.startsWith("/live/")) return rejectUpgrade(404, "Not Found");
    if (url.search) return rejectUpgrade(400, "Bad Request");
    const vmId = url.pathname.slice("/live/".length);
    const extracted = extractLiveTicketProtocol(
      req.headers["sec-websocket-protocol"] as string | undefined,
    );
    if (!extracted) return rejectUpgrade(401, "Unauthorized");

    const verified = await verifyLiveTicket({
      ticket: extracted.ticket,
      expectedVmId: vmId,
      secret,
      jtiStore,
    });
    if (!verified.ok) return rejectUpgrade(401, "Unauthorized");

    const wsKey = req.headers["sec-websocket-key"];
    if (typeof wsKey !== "string" || !wsKey) return rejectUpgrade(400, "Bad Request");
    const accept = createHash("sha1").update(`${wsKey}${WS_GUID}`).digest("base64");

    const vm = await vmFor(verified.orgId, verified.personId);
    const tcpSocket = socket as Socket;
    vm.liveSockets.add(tcpSocket);
    tcpSocket.on("close", () => vm.liveSockets.delete(tcpSocket));
    tcpSocket.on("error", () => vm.liveSockets.delete(tcpSocket));

    tcpSocket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        `Sec-WebSocket-Protocol: ${extracted.protocol}`,
        "",
        "",
      ].join("\r\n"),
    );
  });

  await new Promise<void>((resolveListen) =>
    server.listen(options.port ?? 0, "127.0.0.1", resolveListen),
  );
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    secret,
    settings: { url, secret },
    state,
    calls,
    vms,
    close: async () => {
      for (const child of activeChildren) {
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
      }
      activeChildren.clear();
      for (const vm of vms.values()) {
        for (const socket of vm.liveSockets) socket.destroy();
        vm.liveSockets.clear();
      }
      for (const socket of activeSockets) socket.destroy();
      activeSockets.clear();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections();
      });
      rmSync(rootTmp, { recursive: true, force: true });
    },
  };
}

if (import.meta.main) {
  const standIn = await startVmStandIn({ port: Number(process.env.PORT ?? 4300) });
  console.log(`VM stand-in on ${standIn.url}. Run the hub with:
  HUB_SANDBOX_URL=${standIn.url}
  HUB_SANDBOX_SECRET=${standIn.secret}`);
}
