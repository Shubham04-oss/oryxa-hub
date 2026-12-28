// Hub client for per-person Cloudflare Sandbox VMs: HMAC-SHA256 control-plane RPCs and
// 60-second single-use HKDF-SHA256 live-view tickets. Zero new npm dependencies.
import { createHash, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { posix } from "node:path";
import * as z from "zod";
import { urlSetting } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { PageRefused } from "#lib/read-page.ts";

export const MIN_SANDBOX_SECRET_LENGTH = 32;
export const MAX_LIVE_TICKET_TTL_SECONDS = 60;
export const LIVE_PROTOCOL_PREFIX = "oryxa-live.";
const EXEC_MAX_TIMEOUT_MS = 30 * 60 * 1000;
export const EXEC_FETCH_TIMEOUT_MARGIN_MS = 10_000;
export const VM_MAX_STREAM_BYTES = 512 * 1024;
/** The most the computer stores in one write, and so the largest file a person can send. */
export const VM_MAX_WRITE_BYTES = 8 * 1024 * 1024;
export const VM_MAX_READ_FILE_BYTES = VM_MAX_WRITE_BYTES;
// Such a file in base64, and the JSON around it.
const RPC_MAX_RESPONSE_BYTES = 12 * 1024 * 1024;
const ERROR_MAX_RESPONSE_BYTES = 64 * 1024;
const STREAM_MAX_WIRE_BYTES = 2 * 1024 * 1024;
const STREAM_MAX_LINE_BYTES = 1 * 1024 * 1024;

export type VmControl = "agent" | "person";

export type VmSettings = {
  /** Base origin of the Cloudflare VM Worker (or local stand-in). */
  readonly url: string;
  /** Shared >=32-char secret for control-plane HMAC-SHA256 and HKDF("live-view") JWS tickets. */
  readonly secret: string;
  /** Origin serving `/live/:vmId` (e.g. `https://hub.oryxa.in`); defaults to `url`. */
  readonly liveOrigin?: string;
};

/** The VM backend is not configured, unreachable, or answered unexpectedly. Never leaks secrets. */
export class VmUnavailable extends Error {
  override name = "VmUnavailable";
  readonly status?: number;
  readonly code?: string;
  constructor(
    message = "The sandbox VM is unavailable.",
    options?: { status?: number; code?: string },
  ) {
    super(message);
    this.status = options?.status;
    this.code = options?.code;
  }
}

/** The person currently holds control of the browser page; the agent must pause and wait. */
export class VmPageHeld extends PageRefused {
  override name = "VmPageHeld";
  constructor(
    message = "The person has the page now. Say what you are waiting for and stop: they will give it back.",
  ) {
    super(message);
  }
}

/** A sandbox filesystem path operation was refused (directory read, path escape, etc.). */
export class VmPathError extends Error {
  override name = "VmPathError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Reads optional `HUB_SANDBOX_URL` and `HUB_SANDBOX_SECRET`; returns null when both are unset. */
export function vmFromEnv(env: NodeJS.ProcessEnv = process.env): VmSettings | null {
  const rawUrl = env.HUB_SANDBOX_URL?.trim() ?? "";
  const secret = env.HUB_SANDBOX_SECRET ?? "";
  if (!rawUrl && !secret) return null;
  if (!rawUrl) throw new Error("HUB_SANDBOX_URL is not set");
  if (!secret) throw new Error("HUB_SANDBOX_SECRET is not set");
  if (secret.length < MIN_SANDBOX_SECRET_LENGTH) {
    throw new Error(`HUB_SANDBOX_SECRET is shorter than ${MIN_SANDBOX_SECRET_LENGTH} characters`);
  }
  const url = urlSetting("HUB_SANDBOX_URL", rawUrl).origin;
  const rawLive = env.HUB_WEB_ORIGIN?.trim();
  const liveOrigin = rawLive ? urlSetting("HUB_WEB_ORIGIN", rawLive).origin : undefined;
  return { url, secret, liveOrigin };
}

/** Deterministic, non-reversible VM identifier for one verified person in an organization. */
export function vmIdFor(person: Pick<Person, "orgId" | "personId">): string {
  if (!ID_PATTERN.test(person.orgId) || !ID_PATTERN.test(person.personId)) {
    throw new VmUnavailable("Invalid principal identifier.");
  }
  const digest = createHash("sha256")
    .update(`oryxa-vm-v1:${person.orgId}:${person.personId}`)
    .digest("hex");
  return `vm_${digest.slice(0, 32)}`;
}

/** Signs one Hub -> VM control-plane request using the exact canonical HMAC-SHA256 contract. */
export function signControlHeaders(params: {
  secret: string;
  person: Pick<Person, "orgId" | "personId">;
  method: string;
  path: string;
  body: Uint8Array | string;
  timestampSec?: number;
  jti?: string;
}): Record<string, string> {
  if (params.secret.length < MIN_SANDBOX_SECRET_LENGTH) {
    throw new VmUnavailable("Sandbox secret is misconfigured.");
  }
  if (!ID_PATTERN.test(params.person.orgId) || !ID_PATTERN.test(params.person.personId)) {
    throw new VmUnavailable("Invalid principal identifier.");
  }
  const timestamp = String(params.timestampSec ?? Math.floor(Date.now() / 1000));
  const jti = params.jti ?? randomBytes(18).toString("base64url");
  const bodySha256 = createHash("sha256").update(params.body).digest("hex");
  const canonical = [
    params.method.toUpperCase(),
    params.path,
    timestamp,
    jti,
    params.person.orgId,
    params.person.personId,
    bodySha256,
  ].join("\n");
  const signature = createHmac("sha256", params.secret).update(canonical).digest("base64url");
  return {
    "x-oryxa-timestamp": timestamp,
    "x-oryxa-jti": jti,
    "x-oryxa-org-id": params.person.orgId,
    "x-oryxa-person-id": params.person.personId,
    "x-oryxa-signature": signature,
  };
}

export type VmLiveTicket = {
  readonly ticket: string;
  readonly protocol: string;
  readonly vmId: string;
  readonly expiresAt: number;
};

export type VmLiveUrl = VmLiveTicket & {
  /** WebSocket address (`wss://.../live/:vmId`). Never carries the ticket in the query string. */
  readonly url: string;
};

/** Mints a single-use <=60s JWS ticket for `/live/:vmId` signed with HKDF-SHA256 ("live-view"). */
export function liveTicket(
  settings: Pick<VmSettings, "secret">,
  person: Pick<Person, "orgId" | "personId">,
  vmId?: string,
  options: { ttlSeconds?: number; nowSec?: number; jti?: string } = {},
): VmLiveTicket {
  if (settings.secret.length < MIN_SANDBOX_SECRET_LENGTH) {
    throw new VmUnavailable("Sandbox secret is misconfigured.");
  }
  const expectedVmId = vmIdFor(person);
  const resolvedVmId = vmId ?? expectedVmId;
  if (resolvedVmId !== expectedVmId) {
    throw new VmUnavailable("Requested VM does not belong to this person.");
  }
  const ttl = options.ttlSeconds ?? MAX_LIVE_TICKET_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_LIVE_TICKET_TTL_SECONDS) {
    throw new RangeError(
      `Live-view ticket TTL must be between 1 and ${MAX_LIVE_TICKET_TTL_SECONDS}s.`,
    );
  }
  const iat = options.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = iat + ttl;
  const jti = options.jti ?? randomBytes(18).toString("base64url");

  const headerPart = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payloadPart = Buffer.from(
    JSON.stringify({
      purpose: "live-view",
      vmId: resolvedVmId,
      orgId: person.orgId,
      personId: person.personId,
      jti,
      iat,
      exp,
    }),
  ).toString("base64url");
  const signingInput = `${headerPart}.${payloadPart}`;
  const key = Buffer.from(hkdfSync("sha256", settings.secret, "", "live-view", 32));
  const sig = createHmac("sha256", key).update(signingInput).digest("base64url");
  const ticket = `${signingInput}.${sig}`;
  return {
    ticket,
    protocol: `${LIVE_PROTOCOL_PREFIX}${ticket}`,
    vmId: resolvedVmId,
    expiresAt: exp,
  };
}

export type VmExecOptions = {
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: Uint8Array | string;
  readonly network?: "offline" | "online";
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
};

export type VmExecResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated?: boolean;
  readonly timedOut?: boolean;
};

export type VmExecStream = {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  wait(): Promise<{ readonly exitCode: number }>;
  kill(): Promise<void>;
};

export type VmExecInteractiveStream = VmExecStream & {
  readonly stdin: WritableStream<Uint8Array>;
};

export type VmStat = {
  readonly exists: boolean;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly size: number;
  readonly mtimeMs: number;
};

export type VmDirEntry = {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly size: number;
};

export type VmBrowserPage = {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly truncated: boolean;
};

/** What the mouse or the keys do; which of these an action needs, the machine says (vm/daemon/hands.ts). */
export type VmStep = {
  readonly action: string;
  readonly site?: string;
  readonly x?: number;
  readonly y?: number;
  readonly toX?: number;
  readonly toY?: number;
  readonly amount?: number;
  readonly text?: string;
  readonly keys?: string;
};

export type VmBrowserAct = {
  readonly site: string;
  readonly action: "click" | "type" | "select";
  readonly role: string;
  readonly name: string;
  readonly nth?: number;
  readonly text?: string;
  readonly enter?: boolean;
};

const execResultSchema = z.object({
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean().optional(),
  timedOut: z.boolean().optional(),
});

const readFileSchema = z.object({
  contentBase64: z.string(),
  size: z.number().int().nonnegative(),
});

const statSchema = z.object({
  exists: z.boolean(),
  isFile: z.boolean(),
  isDirectory: z.boolean(),
  size: z.number().int().nonnegative(),
  mtimeMs: z.number(),
});

const listDirSchema = z.object({
  entries: z.array(
    z.object({
      name: z.string(),
      isFile: z.boolean(),
      isDirectory: z.boolean(),
      size: z.number().int().nonnegative(),
    }),
  ),
});

const browserPageSchema = z.object({
  url: z.string(),
  title: z.string(),
  text: z.string(),
  truncated: z.boolean(),
});

const screenSchema = z.object({
  picture: z.base64().optional(),
  held: z.string().max(300).optional(),
  url: z.string().optional(),
});

const handOverSchema = z.object({
  changed: z.boolean(),
  control: z.enum(["agent", "person"]),
});

const turnedSchema = z.object({ changed: z.boolean() });

const browserStatusSchema = z.object({
  vmId: z.string(),
  control: z.enum(["agent", "person"]),
  // A Worker from before it said so leaves it out.
  running: z.boolean().optional(),
});

function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Reads a response body as UTF-8 text while enforcing a hard byte ceiling so an untrusted or
 * runaway VM response can never OOM the hub process. Cancels the stream immediately on overflow.
 */
export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const rawLength = response.headers.get("content-length");
  if (rawLength !== null) {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new VmUnavailable("Sandbox VM response exceeded maximum allowed size.", {
        status: response.status,
        code: "response_too_large",
      });
    }
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new VmUnavailable("Sandbox VM response exceeded maximum allowed size.", {
          status: response.status,
          code: "response_too_large",
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function errorCodeFromBody(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { code?: unknown };
    return typeof parsed.code === "string" && /^[\w-]{1,64}$/.test(parsed.code)
      ? parsed.code
      : undefined;
  } catch {
    return undefined;
  }
}

const SAFE_PAGE_REFUSALS: readonly RegExp[] = [
  /^No page is open\.$/,
  /^The page closed itself\. Open another\.$/,
  /^The page has nothing with that role and name\. Look at it again\.$/,
  /^There are \d+ of them\. Say which with nth: 1 is the first\.$/,
  /^There are only \d+ of them\.$/,
  /^The browser is not on a web page\. Open one first\.$/,
  /^The page is on another site than the one you named\. Look at it, and name the site it is on\.$/,
  /^Never type a password, a code or a card\. Ask the person to take over for it\.$/,
  /^Site mismatch\.$/,
  // The mouse's and the keys' (vm/daemon/hands.ts). A host is the only word in them not ours.
  /^That needs a place on the picture, which is \d+ wide and \d+ high\.$/,
  /^Say how far to scroll: 1 to \d+ down, or as many below zero for up\.$/,
  /^Say what to type, up to \d+ characters at a time\.$/,
  /^Only text and new lines\. Press Tab by itself\.$/,
  /^Only a US keyboard's letters and signs reach this window\.$/,
  /^There is no such key here\. Say it like Enter, ArrowDown or Control\+A\.$/,
  /^That is on [\w.:[\]-]{1,260}\. To use the mouse or the keys there, name it as the site\.$/,
  /^That is the browser's own bar\. To go to an address, use browser_open\.$/,
  /^That is a menu or a window of the browser's own\. For a list to choose from, use browser_act\.$/,
  /^The browser has two windows open\. Close one first\.$/,
  /^The browser has the keys\. Name the site its page is on\.$/,
  /^The page changed just then\. Look again\.$/,
  /^A password, a code or a card is filled in there\. Ask the person to take over for it\.$/,
  /^The Terminal window is the person's\. To run a command, use bash\.$/,
  /^Nothing has the keys\. Click where they should go first\.$/,
  /^Another window took the keys halfway\. Look again\.$/,
  /^The page does not answer\. Look at it again\.$/,
  /^Whose that part of the page is cannot be told\. Ask the person to take over for it\.$/,
  /^That went to another site's part of the page, which did not take it\. Look again\.$/,
  /^That field hides what it is for\. Ask the person to take over for it\.$/,
  /^The browser was closed just now, most likely as the person stopped the computer\. Say so, and go on only if they ask\.$/,
];
/** What goes before the reason when typing was cut short. */
const CUT_SHORT = /^Only the first \d{1,3} characters went in\. /;

function errorMessageFromBody(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : undefined;
  } catch {
    return undefined;
  }
}

function safeRefusalMessage(code: string | undefined, bodyText = ""): string {
  if (code === "page_refused") {
    const raw = errorMessageFromBody(bodyText);
    if (raw && SAFE_PAGE_REFUSALS.some((pattern) => pattern.test(raw.replace(CUT_SHORT, ""))))
      return raw;
  }
  switch (code) {
    case "egress_refused":
      return "That address cannot be opened from the sandbox browser.";
    case "path_outside_sandbox":
      return "Path is outside allowed sandbox directories.";
    case "is_directory":
      return "Path is a directory.";
    case "not_a_file":
      return "Path is not a regular file.";
    case "file_too_large":
      return "File is too large (limit is 8 MiB). Use bash with head, tail, or sed to read part of it.";
    default:
      return "The sandbox refused the request.";
  }
}

/** Creates a typed Hub client for one VM backend configuration. */
export function vmClient(settings: VmSettings) {
  const baseOrigin = urlSetting("HUB_SANDBOX_URL", settings.url).origin;
  if (settings.secret.length < MIN_SANDBOX_SECRET_LENGTH) {
    throw new VmUnavailable("Sandbox secret is misconfigured.");
  }

  async function rpc<T>(params: {
    person: Pick<Person, "orgId" | "personId">;
    method: "GET" | "POST" | "PUT" | "DELETE";
    path: string;
    body?: Record<string, unknown>;
    timeoutMs?: number;
    signal?: AbortSignal;
    accept404?: true;
    parse: (data: unknown) => T;
  }): Promise<T | null> {
    const rawBody = params.body === undefined ? "" : JSON.stringify(params.body);
    const authHeaders = signControlHeaders({
      secret: settings.secret,
      person: params.person,
      method: params.method,
      path: params.path,
      body: rawBody,
    });
    const signal = combineSignals(params.timeoutMs ?? 30_000, params.signal);

    let response: Response;
    try {
      response = await fetch(`${baseOrigin}${params.path}`, {
        method: params.method,
        headers: {
          ...authHeaders,
          ...(rawBody ? { "content-type": "application/json" } : {}),
        },
        body: rawBody || undefined,
        // Never follow redirects so HMAC headers can never leak to another origin.
        redirect: "error",
        signal,
      });
    } catch (error) {
      if (params.signal?.aborted) throw params.signal.reason ?? new Error("Aborted");
      const name = error instanceof Error ? error.name : "Error";
      throw new VmUnavailable(`Sandbox VM request failed (${name}).`);
    }

    if (params.accept404 && response.status === 404) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    let text: string;
    try {
      text = await readBoundedText(
        response,
        response.ok ? RPC_MAX_RESPONSE_BYTES : ERROR_MAX_RESPONSE_BYTES,
      );
    } catch (error) {
      if (params.signal?.aborted) throw params.signal.reason ?? new Error("Aborted");
      if (error instanceof VmUnavailable && error.code === "response_too_large") {
        if (response.ok) throw error;
        text = "";
      } else if (response.ok) {
        const name = error instanceof Error ? error.name : "Error";
        throw new VmUnavailable(`Sandbox VM response read failed (${name}).`);
      } else {
        text = "";
      }
    }
    if (!response.ok) {
      const code = errorCodeFromBody(text);
      if (response.status === 409 && code === "page_held") {
        throw new VmPageHeld();
      }
      if (code === "egress_refused" || code === "page_refused") {
        throw new PageRefused(safeRefusalMessage(code, text));
      }
      if (response.status === 413 || code === "file_too_large") {
        throw new VmPathError("file_too_large", safeRefusalMessage("file_too_large", text));
      }
      if (code === "is_directory" || code === "path_outside_sandbox" || code === "not_a_file") {
        throw new VmPathError(code, safeRefusalMessage(code, text));
      }
      if (code === "navigation_failed") {
        const netCode = /net::ERR_[A-Z0-9_]+/.exec(errorMessageFromBody(text) ?? "")?.[0];
        throw new VmUnavailable(
          netCode ? `The page did not open (${netCode}).` : "The page did not open.",
          { status: response.status, code },
        );
      }
      throw new VmUnavailable(`Sandbox VM answered with status ${response.status}.`, {
        status: response.status,
        code,
      });
    }

    try {
      return params.parse(text ? JSON.parse(text) : undefined);
    } catch {
      throw new VmUnavailable("Sandbox VM answered with an unexpected payload.");
    }
  }

  function execPayload(options: VmExecOptions): Record<string, unknown> {
    const stdinBase64 =
      options.stdin === undefined
        ? undefined
        : typeof options.stdin === "string"
          ? Buffer.from(options.stdin, "utf8").toString("base64")
          : Buffer.from(options.stdin).toString("base64");
    return {
      command: options.command,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.env ? { env: options.env } : {}),
      ...(stdinBase64 !== undefined ? { stdinBase64 } : {}),
      network: options.network ?? "offline",
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    };
  }

  return {
    vmIdFor,

    liveTicket(
      person: Pick<Person, "orgId" | "personId">,
      vmId?: string,
      options?: { ttlSeconds?: number; nowSec?: number; jti?: string },
    ): VmLiveTicket {
      return liveTicket(settings, person, vmId, options);
    },

    browserLiveUrl(
      person: Pick<Person, "orgId" | "personId">,
      options?: { origin?: string; ttlSeconds?: number; nowSec?: number; jti?: string },
    ): VmLiveUrl {
      const originUrl = new URL(options?.origin ?? settings.liveOrigin ?? baseOrigin);
      const wsProtocol = originUrl.protocol === "http:" ? "ws:" : "wss:";
      const minted = liveTicket(settings, person, undefined, options);
      // Never embed the ticket in the URL query string — callers send `protocol` via Sec-WebSocket-Protocol.
      return {
        ...minted,
        url: `${wsProtocol}//${originUrl.host}/live/${minted.vmId}`,
      };
    },

    async exec(
      person: Pick<Person, "orgId" | "personId">,
      options: VmExecOptions,
    ): Promise<VmExecResult> {
      // Give the daemon 10s past the command timeout so it returns partial output + timedOut: true.
      const result = await rpc({
        person,
        method: "POST",
        path: "/v1/exec",
        body: execPayload(options),
        timeoutMs: Math.max(
          (options.timeoutMs ?? EXEC_MAX_TIMEOUT_MS) + EXEC_FETCH_TIMEOUT_MARGIN_MS,
          15_000,
        ),
        signal: options.signal,
        parse: (data) => execResultSchema.parse(data),
      });
      return result as VmExecResult;
    },

    /** Starts a streaming command execution supporting NDJSON chunks and abort/kill. */
    async execStream(
      person: Pick<Person, "orgId" | "personId">,
      options: VmExecOptions,
    ): Promise<VmExecStream> {
      const abort = new AbortController();
      const onCallerAbort = () => abort.abort(options.signal?.reason);
      if (options.signal) {
        if (options.signal.aborted) abort.abort(options.signal.reason);
        else options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
      const ceilingMs = Math.max(
        (options.timeoutMs ?? EXEC_MAX_TIMEOUT_MS) + EXEC_FETCH_TIMEOUT_MARGIN_MS,
        15_000,
      );
      const timeout = AbortSignal.timeout(ceilingMs);
      const signal = AbortSignal.any([abort.signal, timeout]);

      const rawBody = JSON.stringify(execPayload(options));
      const authHeaders = signControlHeaders({
        secret: settings.secret,
        person,
        method: "POST",
        path: "/v1/exec",
        body: rawBody,
      });

      let response: Response;
      try {
        response = await fetch(`${baseOrigin}/v1/exec`, {
          method: "POST",
          headers: {
            ...authHeaders,
            "content-type": "application/json",
            accept: "application/x-ndjson, application/json",
          },
          body: rawBody,
          redirect: "error",
          signal,
        });
      } catch (error) {
        options.signal?.removeEventListener("abort", onCallerAbort);
        if (options.signal?.aborted) throw options.signal.reason ?? new Error("Aborted");
        const name = error instanceof Error ? error.name : "Error";
        throw new VmUnavailable(`Sandbox VM exec failed (${name}).`);
      }

      if (!response.ok) {
        options.signal?.removeEventListener("abort", onCallerAbort);
        const text = await readBoundedText(response, ERROR_MAX_RESPONSE_BYTES).catch(() => "");
        const code = errorCodeFromBody(text);
        if (code === "path_outside_sandbox") {
          throw new VmPathError(code, safeRefusalMessage(code));
        }
        throw new VmUnavailable(`Sandbox VM answered with status ${response.status}.`, {
          status: response.status,
          code,
        });
      }

      let outController!: ReadableStreamDefaultController<Uint8Array>;
      let errController!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
          outController = controller;
        },
      });
      const stderr = new ReadableStream<Uint8Array>({
        start(controller) {
          errController = controller;
        },
      });

      let outBytes = 0;
      let errBytes = 0;
      const enqueueBounded = (stream: "stdout" | "stderr", bytes: Uint8Array): void => {
        const used = stream === "stdout" ? outBytes : errBytes;
        const remaining = VM_MAX_STREAM_BYTES - used;
        if (remaining <= 0) return;
        const slice = bytes.byteLength > remaining ? bytes.subarray(0, remaining) : bytes;
        if (stream === "stdout") {
          outBytes += slice.byteLength;
          outController.enqueue(slice);
        } else {
          errBytes += slice.byteLength;
          errController.enqueue(slice);
        }
      };

      const contentType = response.headers.get("content-type") ?? "";
      let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const done = (async (): Promise<{ readonly exitCode: number }> => {
        try {
          if (contentType.includes("application/x-ndjson") && response.body) {
            const reader = response.body.getReader();
            activeReader = reader;
            const decoder = new TextDecoder();
            let buffer = "";
            let wireBytes = 0;
            let exitCode: number | undefined;
            for (;;) {
              const { value, done: streamDone } = await reader.read();
              if (streamDone) break;
              wireBytes += value.byteLength;
              buffer += decoder.decode(value, { stream: true });
              let nl = buffer.indexOf("\n");
              while (nl >= 0) {
                const line = buffer.slice(0, nl).trim();
                buffer = buffer.slice(nl + 1);
                if (line) {
                  const frame = JSON.parse(line) as {
                    stream?: "stdout" | "stderr";
                    data?: string;
                    exitCode?: number;
                  };
                  if (frame.stream === "stdout" && typeof frame.data === "string") {
                    enqueueBounded("stdout", new Uint8Array(Buffer.from(frame.data, "base64")));
                  } else if (frame.stream === "stderr" && typeof frame.data === "string") {
                    enqueueBounded("stderr", new Uint8Array(Buffer.from(frame.data, "base64")));
                  } else if (typeof frame.exitCode === "number") {
                    exitCode = frame.exitCode;
                  }
                }
                nl = buffer.indexOf("\n");
              }
              if (wireBytes > STREAM_MAX_WIRE_BYTES || buffer.length > STREAM_MAX_LINE_BYTES) {
                abort.abort();
                await reader.cancel().catch(() => {});
                return { exitCode: exitCode ?? 137 };
              }
            }
            return { exitCode: exitCode ?? 0 };
          }
          const rawText = await readBoundedText(response, RPC_MAX_RESPONSE_BYTES);
          const parsed = execResultSchema.parse(rawText ? JSON.parse(rawText) : undefined);
          if (parsed.stdout) enqueueBounded("stdout", new TextEncoder().encode(parsed.stdout));
          if (parsed.stderr) enqueueBounded("stderr", new TextEncoder().encode(parsed.stderr));
          return { exitCode: parsed.exitCode };
        } catch (error) {
          if (abort.signal.aborted) return { exitCode: 137 };
          throw error;
        } finally {
          options.signal?.removeEventListener("abort", onCallerAbort);
          try {
            outController.close();
          } catch {
            // Stream already closed.
          }
          try {
            errController.close();
          } catch {
            // Stream already closed.
          }
        }
      })();

      return {
        stdout,
        stderr,
        wait: () => done,
        async kill() {
          abort.abort();
          await activeReader?.cancel().catch(() => {});
          await done.catch(() => {});
        },
      };
    },

    /** Starts a live bidirectional streaming command over WebSocket `/v1/exec/ws` (supports live stdin). */
    async execInteractive(
      person: Pick<Person, "orgId" | "personId">,
      options: VmExecOptions,
    ): Promise<VmExecInteractiveStream> {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new Error("Aborted");
      }
      const path = "/v1/exec/ws";
      const authHeaders = signControlHeaders({
        secret: settings.secret,
        person,
        method: "GET",
        path,
        body: "",
      });
      const base = new URL(baseOrigin);
      const wsProtocol = base.protocol === "http:" ? "ws:" : "wss:";
      const wsUrl = `${wsProtocol}//${base.host}${path}`;

      // Node 24/26 built-in WebSocket (undici) accepts custom handshake headers in the second argument.
      const ws = new WebSocket(wsUrl, {
        headers: authHeaders,
      } as unknown as string[]);

      let outController!: ReadableStreamDefaultController<Uint8Array>;
      let errController!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
          outController = controller;
        },
      });
      const stderr = new ReadableStream<Uint8Array>({
        start(controller) {
          errController = controller;
        },
      });

      let resolveStarted!: () => void;
      let rejectStarted!: (err: Error) => void;
      let startedSettled = false;
      const started = new Promise<void>((res, rej) => {
        resolveStarted = () => {
          if (startedSettled) return;
          startedSettled = true;
          res();
        };
        rejectStarted = (err) => {
          if (startedSettled) return;
          startedSettled = true;
          rej(err);
        };
      });

      let resolveExit!: (result: { readonly exitCode: number }) => void;
      let exitSettled = false;
      const done = new Promise<{ readonly exitCode: number }>((res) => {
        resolveExit = (result) => {
          if (exitSettled) return;
          exitSettled = true;
          res(result);
        };
      });

      const closeStreams = () => {
        try {
          outController.close();
        } catch {
          // Stream already closed.
        }
        try {
          errController.close();
        } catch {
          // Stream already closed.
        }
      };

      const sendKillAndClose = () => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: "kill" }));
          } catch {
            // Socket closing.
          }
        }
        try {
          ws.close();
        } catch {
          // Already closed.
        }
      };

      const ceilingMs = Math.max(
        (options.timeoutMs ?? EXEC_MAX_TIMEOUT_MS) + EXEC_FETCH_TIMEOUT_MARGIN_MS,
        15_000,
      );
      const timer = setTimeout(sendKillAndClose, ceilingMs);
      timer.unref?.();

      const onCallerAbort = () => sendKillAndClose();
      options.signal?.addEventListener("abort", onCallerAbort, { once: true });

      const cleanupListeners = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onCallerAbort);
      };

      let wsOutBytes = 0;
      let wsErrBytes = 0;
      let wsWireBytes = 0;
      const enqueueWsBounded = (stream: "stdout" | "stderr", bytes: Uint8Array): void => {
        const used = stream === "stdout" ? wsOutBytes : wsErrBytes;
        const remaining = VM_MAX_STREAM_BYTES - used;
        if (remaining <= 0) return;
        const slice = bytes.byteLength > remaining ? bytes.subarray(0, remaining) : bytes;
        if (stream === "stdout") {
          wsOutBytes += slice.byteLength;
          outController.enqueue(slice);
        } else {
          wsErrBytes += slice.byteLength;
          errController.enqueue(slice);
        }
      };

      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            type: "start",
            ...execPayload(options),
          }),
        );
      });

      ws.addEventListener("message", (event) => {
        const text = typeof event.data === "string" ? event.data : String(event.data);
        wsWireBytes += text.length;
        if (wsWireBytes > STREAM_MAX_WIRE_BYTES) {
          sendKillAndClose();
          return;
        }
        let frame: {
          type?: string;
          data?: string;
          exitCode?: number;
          code?: string;
          error?: string;
        };
        try {
          frame = JSON.parse(text) as typeof frame;
        } catch {
          return;
        }
        if (frame.type === "started") {
          resolveStarted();
        } else if (frame.type === "stdout" && typeof frame.data === "string") {
          enqueueWsBounded("stdout", new Uint8Array(Buffer.from(frame.data, "base64")));
        } else if (frame.type === "stderr" && typeof frame.data === "string") {
          enqueueWsBounded("stderr", new Uint8Array(Buffer.from(frame.data, "base64")));
        } else if (frame.type === "exit") {
          cleanupListeners();
          closeStreams();
          resolveExit({ exitCode: typeof frame.exitCode === "number" ? frame.exitCode : 137 });
        } else if (frame.type === "error") {
          const code = typeof frame.code === "string" ? frame.code : undefined;
          const err =
            code === "path_outside_sandbox"
              ? new VmPathError(code, safeRefusalMessage(code))
              : new VmUnavailable(frame.error ?? "Sandbox VM exec error.", { code });
          cleanupListeners();
          rejectStarted(err);
          closeStreams();
          resolveExit({ exitCode: 126 });
        }
      });

      ws.addEventListener("error", () => {
        cleanupListeners();
        rejectStarted(new VmUnavailable("Sandbox VM interactive exec connection failed."));
        closeStreams();
        resolveExit({ exitCode: 137 });
      });

      ws.addEventListener("close", () => {
        cleanupListeners();
        rejectStarted(new VmUnavailable("Sandbox VM closed interactive exec stream before start."));
        closeStreams();
        resolveExit({ exitCode: 137 });
      });

      await started;

      const stdin = new WritableStream<Uint8Array>({
        write(chunk) {
          if (ws.readyState !== WebSocket.OPEN) {
            throw new Error("Interactive exec stdin is closed.");
          }
          ws.send(JSON.stringify({ type: "stdin", data: Buffer.from(chunk).toString("base64") }));
        },
        close() {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "stdin_eof" }));
          }
        },
        abort() {
          sendKillAndClose();
        },
      });

      return {
        stdin,
        stdout,
        stderr,
        wait: () => done,
        async kill() {
          sendKillAndClose();
          await done;
        },
      };
    },

    async readFile(
      person: Pick<Person, "orgId" | "personId">,
      path: string,
      options?: { signal?: AbortSignal },
    ): Promise<Uint8Array | null> {
      const result = await rpc({
        person,
        method: "POST",
        path: "/v1/fs/read",
        body: { path },
        signal: options?.signal,
        accept404: true,
        parse: (data) => readFileSchema.parse(data),
      }).catch((error) => {
        // An older image hands over 2 MiB at once, yet stores 8: the rest is read in parts.
        if (!(error instanceof VmPathError) || error.code !== "file_too_large") throw error;
        return this.readInParts(person, path, options);
      });
      if (result instanceof Uint8Array) return result;
      if (result === null) return null;
      if (result.size > VM_MAX_READ_FILE_BYTES) {
        throw new VmPathError("file_too_large", safeRefusalMessage("file_too_large"));
      }
      const bytes = new Uint8Array(Buffer.from(result.contentBase64, "base64"));
      if (bytes.byteLength > VM_MAX_READ_FILE_BYTES) {
        throw new VmPathError("file_too_large", safeRefusalMessage("file_too_large"));
      }
      return bytes;
    },

    /** A file of up to `VM_MAX_READ_FILE_BYTES`, each part by a command, whose output has a limit. */
    async readInParts(
      person: Pick<Person, "orgId" | "personId">,
      path: string,
      options?: { signal?: AbortSignal },
    ): Promise<Uint8Array> {
      const { isFile, size } = await this.stat(person, path, options);
      if (!isFile || size > VM_MAX_READ_FILE_BYTES) {
        throw new VmPathError("file_too_large", safeRefusalMessage("file_too_large"));
      }
      const parts = Array.from(
        { length: Math.ceil(size / VM_MAX_STREAM_BYTES) },
        async (_, part) => {
          const command = await this.execStream(person, {
            command: `tail -c +${part * VM_MAX_STREAM_BYTES + 1} -- "./$FILE" | head -c ${VM_MAX_STREAM_BYTES}`,
            cwd: posix.dirname(path),
            env: { FILE: posix.basename(path) },
            timeoutMs: 30_000,
            signal: options?.signal,
          });
          const [bytes] = await Promise.all([
            new Response(command.stdout).arrayBuffer(),
            command.wait(),
          ]);
          return Buffer.from(bytes);
        },
      );
      const whole = Buffer.concat(await Promise.all(parts));
      if (whole.byteLength !== size) throw new VmUnavailable("The file was not read whole.");
      return new Uint8Array(whole);
    },

    async writeFile(
      person: Pick<Person, "orgId" | "personId">,
      path: string,
      content: Uint8Array | string,
      options?: { signal?: AbortSignal },
    ): Promise<void> {
      const bytes =
        typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
      await rpc({
        person,
        method: "POST",
        path: "/v1/fs/write",
        body: { path, contentBase64: bytes.toString("base64") },
        signal: options?.signal,
        parse: () => undefined,
      });
    },

    async writeFiles(
      person: Pick<Person, "orgId" | "personId">,
      files: readonly { readonly path: string; readonly content: Uint8Array }[],
      options?: { signal?: AbortSignal; timeoutMs?: number },
    ): Promise<void> {
      if (files.length === 0) return;
      await rpc({
        person,
        method: "POST",
        path: "/v1/fs/write",
        body: {
          files: files.map((file) => ({
            path: file.path,
            contentBase64: Buffer.from(file.content).toString("base64"),
          })),
        },
        timeoutMs: options?.timeoutMs,
        signal: options?.signal,
        parse: () => undefined,
      });
    },

    async stat(
      person: Pick<Person, "orgId" | "personId">,
      path: string,
      options?: { signal?: AbortSignal },
    ): Promise<VmStat> {
      const result = await rpc({
        person,
        method: "POST",
        path: "/v1/fs/stat",
        body: { path },
        signal: options?.signal,
        parse: (data) => statSchema.parse(data),
      });
      return result as VmStat;
    },

    async listDir(
      person: Pick<Person, "orgId" | "personId">,
      path: string,
      options?: { signal?: AbortSignal },
    ): Promise<VmDirEntry[]> {
      const result = await rpc({
        person,
        method: "POST",
        path: "/v1/fs/list",
        body: { path },
        signal: options?.signal,
        parse: (data) => listDirSchema.parse(data).entries,
      });
      return result as VmDirEntry[];
    },

    async mkdir(
      person: Pick<Person, "orgId" | "personId">,
      path: string,
      options?: { signal?: AbortSignal },
    ): Promise<void> {
      await rpc({
        person,
        method: "POST",
        path: "/v1/fs/mkdir",
        body: { path },
        signal: options?.signal,
        parse: () => undefined,
      });
    },

    async remove(
      person: Pick<Person, "orgId" | "personId">,
      path: string,
      options?: {
        force?: boolean;
        recursive?: boolean;
        cleanupOnly?: boolean;
        signal?: AbortSignal;
      },
    ): Promise<void> {
      await rpc({
        person,
        method: "POST",
        path: "/v1/fs/remove",
        body: {
          path,
          force: Boolean(options?.force),
          recursive: Boolean(options?.recursive),
          ...(options?.cleanupOnly ? { cleanupOnly: true } : {}),
        },
        signal: options?.signal,
        parse: () => undefined,
      });
    },

    async browserOpen(
      person: Pick<Person, "orgId" | "personId">,
      url: string,
      options?: { signal?: AbortSignal },
    ): Promise<VmBrowserPage> {
      const result = await rpc({
        person,
        method: "POST",
        path: "/v1/browser/open",
        body: { url },
        timeoutMs: 60_000,
        signal: options?.signal,
        parse: (data) => browserPageSchema.parse(data),
      });
      return result as VmBrowserPage;
    },

    async browserLook(
      person: Pick<Person, "orgId" | "personId">,
      options?: { signal?: AbortSignal },
    ): Promise<VmBrowserPage> {
      const result = await rpc({
        person,
        method: "POST",
        path: "/v1/browser/look",
        body: {},
        timeoutMs: 60_000,
        signal: options?.signal,
        parse: (data) => browserPageSchema.parse(data),
      });
      return result as VmBrowserPage;
    },

    async browserAct(
      person: Pick<Person, "orgId" | "personId">,
      act: VmBrowserAct,
      options?: { signal?: AbortSignal },
    ): Promise<VmBrowserPage> {
      const result = await rpc({
        person,
        method: "POST",
        path: "/v1/browser/act",
        body: act,
        timeoutMs: 60_000,
        signal: options?.signal,
        parse: (data) => browserPageSchema.parse(data),
      });
      return result as VmBrowserPage;
    },

    /** One step with the mouse or the keys, or only a look, and the screen after it. */
    async computer(
      person: Pick<Person, "orgId" | "personId">,
      step: VmStep,
      options?: { signal?: AbortSignal },
    ): Promise<z.infer<typeof screenSchema>> {
      const id = randomUUID();
      const at = { person, method: "POST", path: "/v1/browser/computer" } as const;
      try {
        const result = await rpc({
          ...at,
          body: { ...step, id },
          timeoutMs: 60_000,
          signal: options?.signal,
          parse: (data) => screenSchema.parse(data),
        });
        return result as z.infer<typeof screenSchema>;
      } catch (error) {
        // The machine does not hear that nobody waits any more: it would type on.
        if (options?.signal?.aborted || error instanceof VmUnavailable) {
          const body = { action: "stop", id };
          void rpc({ ...at, body, timeoutMs: 5_000, parse: () => null }).catch(() => {});
        }
        throw error;
      }
    },

    async browserHandOver(
      person: Pick<Person, "orgId" | "personId">,
      control: VmControl,
      options?: { signal?: AbortSignal },
    ): Promise<{ readonly changed: boolean; readonly control: VmControl }> {
      const result = await rpc({
        person,
        method: "PUT",
        path: "/v1/browser/control",
        body: { control },
        signal: options?.signal,
        parse: (data) => handOverSchema.parse(data),
      });
      return result as { readonly changed: boolean; readonly control: VmControl };
    },

    /** Wakes the person's computer, or saves it and stops it: whether that changed anything. */
    async turn(person: Pick<Person, "orgId" | "personId">, on: boolean): Promise<boolean> {
      const changed = await rpc({
        person,
        method: "POST",
        path: on ? "/v1/vm/wake" : "/v1/vm/stop",
        body: {},
        // Its files are fetched, or saved, before it answers.
        timeoutMs: 90_000,
        parse: (data) => turnedSchema.parse(data).changed,
      });
      return changed as boolean;
    },

    async browserStatus(
      person: Pick<Person, "orgId" | "personId">,
      options?: { signal?: AbortSignal },
    ): Promise<z.infer<typeof browserStatusSchema>> {
      const result = await rpc({
        person,
        method: "GET",
        path: "/v1/browser/status",
        signal: options?.signal,
        parse: (data) => browserStatusSchema.parse(data),
      });
      return result as z.infer<typeof browserStatusSchema>;
    },

    async browserClose(
      person: Pick<Person, "orgId" | "personId">,
      options?: { signal?: AbortSignal },
    ): Promise<void> {
      await rpc({
        person,
        method: "POST",
        path: "/v1/browser/close",
        body: {},
        signal: options?.signal,
        parse: () => undefined,
      });
    },

    async wipeVm(
      person: Pick<Person, "orgId" | "personId">,
      options?: { signal?: AbortSignal },
    ): Promise<void> {
      await rpc({
        person,
        method: "DELETE",
        path: "/v1/vm",
        signal: options?.signal,
        parse: () => undefined,
      });
    },
  };
}

export type VmClient = ReturnType<typeof vmClient>;
