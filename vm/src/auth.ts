// Control-plane HMAC-SHA256 auth, HKDF-SHA256 live-view JWS tickets, and outbound egress checks.
// Uses only Web Standard APIs so the exact same code runs in Cloudflare Workers and Node 24.

export const MIN_SECRET_LENGTH = 32;
export const MAX_CLOCK_SKEW_SECONDS = 30;
export const MAX_LIVE_TICKET_TTL_SECONDS = 60;
export const LIVE_PROTOCOL_PREFIX = "oryxa-live.";

export const HEADER_TIMESTAMP = "x-oryxa-timestamp";
export const HEADER_JTI = "x-oryxa-jti";
export const HEADER_ORG_ID = "x-oryxa-org-id";
export const HEADER_PERSON_ID = "x-oryxa-person-id";
export const HEADER_SIGNATURE = "x-oryxa-signature";

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const JTI_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const TIMESTAMP_PATTERN = /^\d{10,12}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Single-use JTI store for replay protection. Returns true when burned, false on replay. */
export interface JtiStore {
  consume(jti: string, expiresAtSec: number, nowSec: number): boolean | Promise<boolean>;
}

/** In-memory JTI replay store used by unit tests and the local stand-in. */
export class MemoryJtiStore implements JtiStore {
  readonly #seen = new Map<string, number>();

  consume(jti: string, expiresAtSec: number, nowSec: number): boolean {
    for (const [key, exp] of this.#seen) {
      if (exp <= nowSec) this.#seen.delete(key);
    }
    if (this.#seen.has(jti)) return false;
    this.#seen.set(jti, expiresAtSec);
    return true;
  }

  get size(): number {
    return this.#seen.size;
  }
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] as number);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(text: string): Uint8Array | null {
  if (!text || !BASE64URL_PATTERN.test(text)) return null;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", toBuffer(bytes)));
  let hex = "";
  for (let i = 0; i < digest.length; i++) hex += (digest[i] as number).toString(16).padStart(2, "0");
  return hex;
}

/** Deterministic, non-reversible VM identifier for one person in one organization. */
export async function vmIdFor(orgId: string, personId: string): Promise<string> {
  if (!ID_PATTERN.test(orgId) || !ID_PATTERN.test(personId)) {
    throw new Error("Invalid orgId or personId for vmId");
  }
  const digest = await sha256Hex(`oryxa-vm-v1:${orgId}:${personId}`);
  return `vm_${digest.slice(0, 32)}`;
}

export type ControlPayloadInput = {
  method: string;
  path: string;
  timestamp: string;
  jti: string;
  orgId: string;
  personId: string;
  bodySha256: string;
};

/** Exact canonical string signed by Hub control-plane requests. */
export function canonicalControlPayload(input: ControlPayloadInput): string {
  return [
    input.method.toUpperCase(),
    input.path,
    input.timestamp,
    input.jti,
    input.orgId,
    input.personId,
    input.bodySha256,
  ].join("\n");
}

async function importHmacKey(
  rawKey: Uint8Array,
  usages: ("sign" | "verify")[],
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    toBuffer(rawKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages,
  );
}

/** Derives the 32-byte HKDF-SHA256 signing key dedicated to live-view tickets. */
async function deriveLiveViewKey(
  secret: string,
  usages: ("sign" | "verify")[],
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    toBuffer(encoder.encode(secret)),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new ArrayBuffer(0),
      info: toBuffer(encoder.encode("live-view")),
    },
    baseKey,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, usages);
}

export type HeaderBag =
  | Headers
  | Readonly<Record<string, string | readonly string[] | undefined>>;

function readHeader(headers: HeaderBag, name: string): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const bag = headers as Readonly<Record<string, string | readonly string[] | undefined>>;
  const direct = bag[name] ?? bag[name.toLowerCase()];
  if (typeof direct === "string") return direct;
  if (Array.isArray(direct) && typeof direct[0] === "string") return direct[0];
  return undefined;
}

function randomJti(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function signControlRequest(params: {
  method: string;
  path: string;
  orgId: string;
  personId: string;
  body: Uint8Array | string;
  secret: string;
  timestampSec?: number;
  jti?: string;
}): Promise<Record<string, string>> {
  if (params.secret.length < MIN_SECRET_LENGTH) {
    throw new Error("HUB_SANDBOX_SECRET must be at least 32 characters.");
  }
  if (!ID_PATTERN.test(params.orgId) || !ID_PATTERN.test(params.personId)) {
    throw new Error("Invalid orgId or personId.");
  }
  const timestamp = String(params.timestampSec ?? Math.floor(Date.now() / 1000));
  const jti = params.jti ?? randomJti();
  if (!JTI_PATTERN.test(jti)) throw new Error("Invalid jti.");
  const bodySha256 = await sha256Hex(params.body);
  const canonical = canonicalControlPayload({
    method: params.method,
    path: params.path,
    timestamp,
    jti,
    orgId: params.orgId,
    personId: params.personId,
    bodySha256,
  });
  const key = await importHmacKey(encoder.encode(params.secret), ["sign"]);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, toBuffer(encoder.encode(canonical))),
  );
  return {
    [HEADER_TIMESTAMP]: timestamp,
    [HEADER_JTI]: jti,
    [HEADER_ORG_ID]: params.orgId,
    [HEADER_PERSON_ID]: params.personId,
    [HEADER_SIGNATURE]: base64UrlEncode(sig),
  };
}

export type ControlVerifyResult =
  | { ok: true; orgId: string; personId: string; jti: string; timestamp: number }
  | { ok: false; code: string; error: string };

/**
 * Verifies a Hub -> VM control-plane request using constant-time HMAC-SHA256 verification,
 * 30-second clock skew enforcement, and optional single-use JTI replay protection.
 */
export async function verifyControlRequest(params: {
  method: string;
  path: string;
  headers: HeaderBag;
  body: Uint8Array | string;
  secret: string;
  nowSec?: number;
  jtiStore?: JtiStore;
}): Promise<ControlVerifyResult> {
  const head = readControlHead(params);
  if (!head.ok) return head;
  const { timestamp, timestampSec, jti, orgId, personId, sigBytes, nowSec } = head;

  const bodySha256 = await sha256Hex(params.body);
  const canonical = canonicalControlPayload({
    method: params.method,
    path: params.path,
    timestamp,
    jti,
    orgId,
    personId,
    bodySha256,
  });
  const key = await importHmacKey(encoder.encode(params.secret), ["verify"]);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    toBuffer(sigBytes),
    toBuffer(encoder.encode(canonical)),
  );
  if (!valid) {
    return { ok: false, code: "invalid_signature", error: "Invalid request signature." };
  }

  if (params.jtiStore) {
    const fresh = await params.jtiStore.consume(
      `rpc:${jti}`,
      timestampSec + MAX_CLOCK_SKEW_SECONDS + 5,
      nowSec,
    );
    if (!fresh) {
      return { ok: false, code: "replayed_jti", error: "Request replay detected." };
    }
  }

  return { ok: true, orgId, personId, jti, timestamp: timestampSec };
}

/** What can be refused before the body is read: a request with no signature, a malformed one, or an old one. */
export function readControlHead(params: { headers: HeaderBag; secret: string; nowSec?: number }) {
  const no = (code: string, error: string) => ({ ok: false as const, code, error });
  if (!params.secret || params.secret.length < MIN_SECRET_LENGTH) {
    return no("misconfigured", "Sandbox authentication is not configured.");
  }
  const timestamp = readHeader(params.headers, HEADER_TIMESTAMP);
  const jti = readHeader(params.headers, HEADER_JTI);
  const orgId = readHeader(params.headers, HEADER_ORG_ID);
  const personId = readHeader(params.headers, HEADER_PERSON_ID);
  const signature = readHeader(params.headers, HEADER_SIGNATURE);

  if (!timestamp || !jti || !orgId || !personId || !signature) {
    return no("missing_auth", "Missing authentication headers.");
  }
  if (!TIMESTAMP_PATTERN.test(timestamp)) {
    return no("invalid_timestamp", "Invalid timestamp.");
  }
  if (!JTI_PATTERN.test(jti)) {
    return no("invalid_jti", "Invalid request nonce.");
  }
  if (!ID_PATTERN.test(orgId) || !ID_PATTERN.test(personId)) {
    return no("invalid_principal", "Invalid principal identifier.");
  }
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const timestampSec = Number(timestamp);
  if (!Number.isSafeInteger(timestampSec) || Math.abs(nowSec - timestampSec) > MAX_CLOCK_SKEW_SECONDS) {
    return no("clock_skew", "Request timestamp outside allowed window.");
  }
  const sigBytes = base64UrlDecode(signature);
  if (!sigBytes || sigBytes.byteLength !== 32) {
    return no("invalid_signature", "Invalid signature encoding.");
  }
  return { ok: true as const, timestamp, timestampSec, jti, orgId, personId, sigBytes, nowSec };
}

/** Mints a single-use live-view JWS ticket using HKDF-SHA256 ("live-view"). */
export async function mintLiveTicket(params: {
  orgId: string;
  personId: string;
  vmId?: string;
  secret: string;
  ttlSeconds?: number;
  nowSec?: number;
  jti?: string;
}): Promise<{ ticket: string; protocol: string; vmId: string; jti: string; iat: number; exp: number }> {
  if (params.secret.length < MIN_SECRET_LENGTH) {
    throw new Error("HUB_SANDBOX_SECRET must be at least 32 characters.");
  }
  const expectedVmId = await vmIdFor(params.orgId, params.personId);
  const vmId = params.vmId ?? expectedVmId;
  if (vmId !== expectedVmId) {
    throw new Error("vmId does not match the verified person.");
  }
  const ttl = params.ttlSeconds ?? MAX_LIVE_TICKET_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_LIVE_TICKET_TTL_SECONDS) {
    throw new Error(`Live-view ticket TTL must be between 1 and ${MAX_LIVE_TICKET_TTL_SECONDS}s.`);
  }
  const iat = params.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = iat + ttl;
  const jti = params.jti ?? randomJti();
  if (!JTI_PATTERN.test(jti)) throw new Error("Invalid jti.");

  const headerPart = base64UrlEncode(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payloadPart = base64UrlEncode(
    encoder.encode(
      JSON.stringify({
        purpose: "live-view",
        vmId,
        orgId: params.orgId,
        personId: params.personId,
        jti,
        iat,
        exp,
      }),
    ),
  );
  const signingInput = `${headerPart}.${payloadPart}`;
  const key = await deriveLiveViewKey(params.secret, ["sign"]);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, toBuffer(encoder.encode(signingInput))),
  );
  const ticket = `${signingInput}.${base64UrlEncode(sig)}`;
  return { ticket, protocol: `${LIVE_PROTOCOL_PREFIX}${ticket}`, vmId, jti, iat, exp };
}

/** Extracts `oryxa-live.<jwt>` from a `Sec-WebSocket-Protocol` header. */
export function extractLiveTicketProtocol(
  headerValue: string | null | undefined,
): { protocol: string; ticket: string } | null {
  if (!headerValue) return null;
  const matches = headerValue
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith(LIVE_PROTOCOL_PREFIX));
  if (matches.length !== 1) return null;
  const protocol = matches[0] as string;
  const ticket = protocol.slice(LIVE_PROTOCOL_PREFIX.length);
  return ticket ? { protocol, ticket } : null;
}

export type LiveTicketVerifyResult =
  | { ok: true; vmId: string; orgId: string; personId: string; jti: string; iat: number; exp: number }
  | { ok: false; code: string; error: string };

/** Verifies a single-use live-view JWS ticket and optionally burns its JTI. */
export async function verifyLiveTicket(params: {
  ticket: string;
  expectedVmId: string;
  secret: string;
  nowSec?: number;
  jtiStore?: JtiStore;
}): Promise<LiveTicketVerifyResult> {
  if (!params.secret || params.secret.length < MIN_SECRET_LENGTH) {
    return { ok: false, code: "misconfigured", error: "Live-view authentication is not configured." };
  }
  const parts = params.ticket.split(".");
  if (parts.length !== 3) {
    return { ok: false, code: "invalid_ticket", error: "Malformed live-view ticket." };
  }
  const [headerPart, payloadPart, sigPart] = parts as [string, string, string];
  const headerBytes = base64UrlDecode(headerPart);
  const payloadBytes = base64UrlDecode(payloadPart);
  const sigBytes = base64UrlDecode(sigPart);
  if (!headerBytes || !payloadBytes || !sigBytes || sigBytes.byteLength !== 32) {
    return { ok: false, code: "invalid_ticket", error: "Malformed live-view ticket." };
  }

  let header: Record<string, unknown>;
  try {
    header = JSON.parse(decoder.decode(headerBytes)) as Record<string, unknown>;
  } catch {
    return { ok: false, code: "invalid_ticket", error: "Invalid ticket header." };
  }
  if (header.alg !== "HS256" || (header.typ !== undefined && header.typ !== "JWT")) {
    return { ok: false, code: "invalid_alg", error: "Unsupported ticket algorithm." };
  }

  const key = await deriveLiveViewKey(params.secret, ["verify"]);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    toBuffer(sigBytes),
    toBuffer(encoder.encode(`${headerPart}.${payloadPart}`)),
  );
  if (!valid) {
    return { ok: false, code: "invalid_signature", error: "Invalid ticket signature." };
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(decoder.decode(payloadBytes)) as Record<string, unknown>;
  } catch {
    return { ok: false, code: "invalid_ticket", error: "Invalid ticket payload." };
  }

  const { purpose, vmId, orgId, personId, jti, iat, exp } = payload;
  if (purpose !== "live-view") {
    return { ok: false, code: "invalid_purpose", error: "Wrong ticket purpose." };
  }
  if (typeof orgId !== "string" || !ID_PATTERN.test(orgId)) {
    return { ok: false, code: "invalid_principal", error: "Invalid organization id." };
  }
  if (typeof personId !== "string" || !ID_PATTERN.test(personId)) {
    return { ok: false, code: "invalid_principal", error: "Invalid person id." };
  }
  if (typeof vmId !== "string" || vmId !== params.expectedVmId) {
    return { ok: false, code: "vm_mismatch", error: "Ticket does not match requested VM." };
  }
  if (vmId !== (await vmIdFor(orgId, personId))) {
    return { ok: false, code: "vm_mismatch", error: "VM identifier does not match principal." };
  }
  if (typeof jti !== "string" || !JTI_PATTERN.test(jti)) {
    return { ok: false, code: "invalid_jti", error: "Invalid ticket nonce." };
  }
  if (
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    !Number.isInteger(iat) ||
    !Number.isInteger(exp)
  ) {
    return { ok: false, code: "invalid_expiry", error: "Invalid ticket lifetime." };
  }
  if (exp <= iat || exp - iat > MAX_LIVE_TICKET_TTL_SECONDS) {
    return { ok: false, code: "invalid_expiry", error: "Ticket lifetime exceeds 60 seconds." };
  }
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (nowSec > exp) {
    return { ok: false, code: "ticket_expired", error: "Live-view ticket expired." };
  }
  if (iat > nowSec + 5) {
    return { ok: false, code: "invalid_expiry", error: "Ticket issued in the future." };
  }

  if (params.jtiStore) {
    const fresh = await params.jtiStore.consume(`live:${jti}`, exp + 5, nowSec);
    if (!fresh) {
      return { ok: false, code: "replayed_ticket", error: "Live-view ticket already used." };
    }
  }

  return { ok: true, vmId, orgId, personId, jti, iat, exp };
}

// --- Outbound egress URL / IP checks (no private/loopback/metadata/hub hosts, ports 80/443 only) ---

const IPV4_BLOCKED_CIDRS: readonly [net: number, mask: number][] = [
  [0x00000000, 0xff000000], // 0.0.0.0/8
  [0x0a000000, 0xff000000], // 10.0.0.0/8 (RFC1918)
  [0x64400000, 0xffc00000], // 100.64.0.0/10 (CGNAT)
  [0x7f000000, 0xff000000], // 127.0.0.0/8 (loopback)
  [0xa9fe0000, 0xffff0000], // 169.254.0.0/16 (link-local & AWS/cloud metadata 169.254.169.254)
  [0xac100000, 0xfff00000], // 172.16.0.0/12 (RFC1918)
  [0xc0000000, 0xffffff00], // 192.0.0.0/24
  [0xc0000200, 0xffffff00], // 192.0.2.0/24
  [0xc0586300, 0xffffff00], // 192.88.99.0/24
  [0xc0a80000, 0xffff0000], // 192.168.0.0/16 (RFC1918)
  [0xc6120000, 0xfffe0000], // 198.18.0.0/15
  [0xc6336400, 0xffffff00], // 198.51.100.0/24
  [0xcb007100, 0xffffff00], // 203.0.113.0/24
  [0xe0000000, 0xf0000000], // 224.0.0.0/4 (multicast)
  [0xf0000000, 0xf0000000], // 240.0.0.0/4 (reserved & broadcast)
];

function parseIpv4(input: string): number | null {
  const parts = input.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function parseIpv6(input: string): number[] | null {
  if (!input.includes(":")) return null;
  let addr = input.toLowerCase();
  // Strip optional zone id.
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) to two 16-bit hex groups.
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (v4 === null) return null;
    addr = `${addr.slice(0, lastColon + 1)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }

  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const full = [...left, ...Array<string>(Math.max(0, missing)).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(Number.parseInt(g, 16));
  }
  return groups;
}

/** Returns true only when `ip` is a valid, publicly routable IPv4 or IPv6 literal. */
export function isPublicIp(ip: string): boolean {
  const bare = ip.replace(/^\[(.*)\]$/, "$1").trim();
  const v4 = parseIpv4(bare);
  if (v4 !== null) {
    return !IPV4_BLOCKED_CIDRS.some(([net, mask]) => ((v4 & mask) >>> 0) === net);
  }
  const v6 = parseIpv6(bare);
  if (v6 !== null) {
    const g0 = v6[0] as number;
    const g1 = v6[1] as number;
    // Only global unicast (2000::/3), excluding special-purpose IANA blocks (matches read-page.ts).
    if ((g0 & 0xe000) !== 0x2000) return false;
    if (g0 === 0x2001 && (g1 & 0xfe00) === 0x0000) return false; // 2001::/23
    if (g0 === 0x2001 && g1 === 0x0db8) return false; // 2001:db8::/32
    if (g0 === 0x2002) return false; // 2002::/16 (6to4)
    if (g0 === 0x3fff && (g1 & 0xf000) === 0x0000) return false; // 3fff::/20
    return true;
  }
  return false;
}

const DEFAULT_BLOCKED_HUB_HOSTS = ["hub.oryxa.in"] as const;
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".localdomain"] as const;

export type EgressOptions = {
  /** Extra hub hostnames (e.g. `hub.example.com`) that VMs must never reach. */
  blockedHosts?: readonly string[];
  /** Optional base hub domain; automatically blocks `hub.<hubDomain>`. */
  hubDomain?: string;
};

/**
 * Returns true only when `host` is a public domain or public IP — refusing RFC1918, loopback,
 * link-local, AWS metadata, non-global IPv6, bare local hostnames, and `hub.<domain>`.
 */
export function isPublicHost(host: string, options: EgressOptions = {}): boolean {
  const cleaned = host.trim().toLowerCase().replace(/\.$/, "");
  if (!cleaned || /\s/.test(cleaned)) return false;

  // Bracketed or bare IPv6 literal.
  const bare = cleaned.replace(/^\[(.*)\]$/, "$1");
  if (bare.includes(":")) return isPublicIp(bare);

  // Dotted IPv4 literal or alternative integer/hex/octal IPv4 forms.
  if (parseIpv4(bare) !== null) return isPublicIp(bare);
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/.test(bare)) return false;
  if (/^[\da-fx.]+$/.test(bare) && bare.split(".").every((part) => /^(0x[0-9a-f]+|\d+)$/.test(part))) {
    return false;
  }

  // Must look like a multi-label public domain name.
  if (!bare.includes(".") || bare.startsWith(".") || bare.includes("..")) return false;
  if (bare === "localhost" || BLOCKED_SUFFIXES.some((suffix) => bare.endsWith(suffix))) {
    return false;
  }

  const blocked = new Set<string>(DEFAULT_BLOCKED_HUB_HOSTS);
  if (options.hubDomain) {
    const domain = options.hubDomain.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
    if (domain) blocked.add(`hub.${domain}`);
  }
  for (const extra of options.blockedHosts ?? []) {
    const normalized = extra.trim().toLowerCase().replace(/\.$/, "");
    if (normalized) blocked.add(normalized);
  }
  for (const entry of blocked) {
    if (bare === entry || bare.endsWith(`.${entry}`)) return false;
  }

  return true;
}

/** Validates an outbound VM URL: http/https only, ports 80/443 only, no credentials, public host only. */
export function checkOutboundUrl(rawUrl: string, options: EgressOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }
  if (url.port !== "" && url.port !== "80" && url.port !== "443") {
    throw new Error("Only ports 80 and 443 are allowed.");
  }
  if (!isPublicHost(url.hostname, options)) {
    throw new Error("Target host is not publicly routable.");
  }
  return url;
}
