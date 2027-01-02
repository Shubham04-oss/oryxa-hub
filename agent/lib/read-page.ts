import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { pipeline, type Readable } from "node:stream";
import { createBrotliDecompress, createUnzip } from "node:zlib";
import type { ToolContext } from "eve/tools";
import { FROM_CHAT, FROM_JOB, FROM_THEM, isFromAgent } from "#lib/session-view.ts";

/** A page read_page will not read: an address it may not reach, or something that is not text. */
export class PageRefused extends Error {
  name = "PageRefused";
}

export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_CHARS = 50_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

// IPv4 that is not publicly routable (IANA's special-purpose registry). The VPC (10.50.0.0/16) is
// inside 10/8, and 169.254/16 holds the ECS task's metadata and credentials (169.254.170.2).
const REFUSED_V4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  REFUSED_V4.addSubnet(net, bits, "ipv4");
}
// IPv6 the other way round: only global unicast (2000::/3) is public, less its special blocks. That
// leaves out loopback, link-local, unique-local (fd00:ec2::254 is the task's metadata), multicast,
// and NAT64 and IPv4-mapped addresses, which could reach any IPv4 address refused above.
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
const REFUSED_V6 = new BlockList();
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  REFUSED_V6.addSubnet(net, bits, "ipv6");
}

/** Whether read_page must never connect to this address. Anything that is not an IP is refused. */
export function refusedAddress(address: string): boolean {
  const ip = address.replace(/^\[(.*)\]$/, "$1");
  switch (isIP(ip)) {
    case 4:
      return REFUSED_V4.check(ip, "ipv4");
    case 6:
      return !PUBLIC_V6.check(ip, "ipv6") || REFUSED_V6.check(ip, "ipv6");
    default:
      return true;
  }
}

/** eve's own tag around what it recalls. */
const RECALLED = "<recalled_memory";
const RECALLED_TAG = /<recalled_memory\b/i;

/** Remembered text for the model to read, marked so that `seenAddress` never takes it as theirs. */
export const recalledMemory = (text: string) =>
  `${RECALLED}>\n${text.replace(/<\/(?=recalled_memory)/gi, "<\\/")}\n</recalled_memory>`;

/**
 * Whether a user-role message actually came from the person. eve gives framework messages (recalled
 * memory, compaction summaries, task results, instructions, continuations) the person's own role,
 * told apart by `kind`, `summary` and `origin`, not all of them in its public message types. Any
 * `<recalled_memory>` tag also marks the whole message as not theirs, so no text inside can close
 * it early.
 */
function isPersonMessage(message: ToolContext["messages"][number], texts: string[]): boolean {
  const meta = message as {
    kind?: string;
    summary?: boolean;
    origin?: string;
    metadata?: Record<string, unknown>;
  };
  // What they wrote as they asked for a job, which the hub puts beside that by its own record.
  const isBeside =
    meta.kind === "context.instruction" && texts.every((text) => text.startsWith(FROM_THEM));
  if (meta.kind !== undefined && meta.kind !== "user" && !isBeside) return false;
  if (meta.summary === true) return false;
  // eve marks only what the person did not write, such as `injected` and `delegated`.
  if (meta.origin ?? meta.metadata?.["eve.origin"]) return false;
  // Nor is what an agent wrote to this one, what came of a job, or what teammates said: any can quote a page.
  return !texts.some(
    (text) =>
      RECALLED_TAG.test(text) ||
      isFromAgent(text) ||
      text.startsWith(FROM_JOB) ||
      text.startsWith(FROM_CHAT),
  );
}

/**
 * Whether the person gave this address, or a web search returned it, in what the model sees. A
 * page's own text never counts: a page can tell the model to read an address that carries what the
 * person said to someone else's server, and only the person's words and the search's answers
 * cannot have been written by that someone. Memory and framework messages never count either: they
 * may hold a page's text.
 */
export function seenAddress(address: string, messages: ToolContext["messages"]): boolean {
  const wanted = addressKey(address);
  if (!wanted) return false;
  for (const message of messages) {
    if (message.role === "user") {
      const texts =
        typeof message.content === "string"
          ? [message.content]
          : message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
      if (!isPersonMessage(message, texts)) continue;
      if (texts.some((text) => keysIn(text).has(wanted))) return true;
    } else if (message.role === "tool") {
      for (const part of message.content) {
        if (part.type !== "tool-result" || part.toolName !== "web_search") continue;
        if (part.output.type !== "json") continue;
        const { results } = (part.output.value ?? {}) as { results?: unknown };
        if (!Array.isArray(results)) continue;
        if (results.some((result) => addressKey(String(result?.url ?? "")) === wanted)) return true;
      }
    }
  }
  return false;
}

/**
 * An address as the server sees it: host, path and query. The scheme and fragment carry nothing to
 * the host, and a trailing slash is the same page. Text that is no web address has none.
 */
function addressKey(text: string): string | undefined {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    // A user name or password reaches the host too, and is not compared: no such address counts.
    if (url.username || url.password) return undefined;
    if (!url.hostname.includes(".") && !url.hostname.includes(":")) return undefined;
    return `${url.host}${url.pathname.replace(/\/$/, "")}${url.search}`;
  } catch {
    return undefined;
  }
}

// What may sit around an address in prose: an opening bracket or emphasis before it, and a
// sentence's last mark, emphasis or a closing bracket after it.
const BEFORE = new Set(["(", "[", "*", "_"]);
const AFTER = new Set([".", ",", ";", ":", "!", "?", "*", "_", "]", ")"]);

/**
 * Whether a text has any web address in it, as `seenAddress` would find it, or the Mac, which takes one
 * from the middle of a word too (`addresses`, desktop/src/local/claude.ts).
 */
export const hasAddress = (text: string) => text.includes("://") || keysIn(text).size > 0;

/** The addresses in a piece of the person's text, bare (example.com/a) or in a Markdown link. */
function keysIn(text: string): Set<string> {
  const keys = new Set<string>();
  for (const [run] of text.matchAll(/[^\s<>"'`{}|\\^]+/g)) {
    // A Markdown link, [title](address), holds its address after "](".
    for (const part of run.split("](")) {
      if (!part.includes(".")) continue;
      let start = 0;
      let end = part.length;
      while (start < end && BEFORE.has(part.charAt(start))) start++;
      // A ")" stays when it closes a "(" of the address's own: Mumbai_(disambiguation).
      let open = 0;
      for (let i = start; i < end; i++) open += part[i] === "(" ? 1 : part[i] === ")" ? -1 : 0;
      while (end > start && AFTER.has(part.charAt(end - 1))) {
        if (part.charAt(end - 1) === ")" && open >= 0) break;
        if (part.charAt(end - 1) === ")") open++;
        end--;
      }
      const key = addressKey(part.slice(start, end));
      if (key) keys.add(key);
    }
  }
  return keys;
}

/** Every address a host name resolves to. */
export type Resolve = (hostname: string) => Promise<LookupAddress[]>;
export const resolveHost: Resolve = (hostname) => lookup(hostname, { all: true, verbatim: true });

/**
 * The socket's own DNS lookup: it answers only with addresses it checked, so the connection goes to
 * an address that passed, and a second lookup (a DNS rebind) never gets a say.
 */
export function checkedLookup(resolve: Resolve, refused: (ip: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname)
      .then((found) => {
        if (found.length === 0 || found.some(({ address }) => refused(address))) {
          throw new PageRefused(`${hostname} is not a public address.`);
        }
        const family = { IPv4: 4, IPv6: 6 }[String(options.family)] ?? options.family;
        const usable = family ? found.filter((a) => a.family === family) : found;
        const [first] = usable;
        if (!first) throw Object.assign(new Error(`${hostname} not found`), { code: "ENOTFOUND" });
        if (options.all) callback(null, usable);
        else callback(null, first.address, first.family);
      })
      .catch((error) => callback(error, "", 0));
  };
}

/** An address that may be read or opened: http or https, no sign-in in it, and no private IP. */
export const webAddress = (address: string) => parse(address, refusedAddress);

function parse(address: string, refused: (ip: string) => boolean): URL {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new PageRefused("That is not a web address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PageRefused("Only http and https addresses can be read.");
  }
  if (url.username || url.password) {
    throw new PageRefused("An address with a user name or password is not read.");
  }
  // An IP in the address is never looked up, so it is checked here. The URL parser has already
  // turned forms like 2852039166, 0x7f.1 and [::ffff:7f00:1] into ordinary ones.
  if (isIP(url.hostname.replace(/^\[(.*)\]$/, "$1")) && refused(url.hostname)) {
    throw new PageRefused(`${url.hostname} is not a public address.`);
  }
  return url;
}

const HEADERS = {
  accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
  "accept-encoding": "gzip, deflate, br",
  "accept-language": "en",
  "user-agent": "Mozilla/5.0 (compatible; OryxaHub/1.0; +https://hub.oryxa.in)",
};

function get(url: URL, lookup: LookupFunction, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    // No shared agent: every hop opens its own connection, through the checked lookup.
    const request = send(url, { headers: HEADERS, lookup, signal, agent: false }, resolve);
    request.on("error", reject);
    request.end();
  });
}

export interface Page {
  url: string;
  title: string;
  text: string;
  /** Cut: the body went past 2 MB, or its text past 50,000 characters. */
  truncated: boolean;
  /** How much of the body was read, once decompressed. */
  bytes: number;
}

/**
 * Reads one public web page as text. Only http and https; every hop's host is resolved and each of
 * its addresses checked; the first 2 MB of the body, within 15 seconds in all. `resolve`, `refused`
 * and `timeoutMs` are for tests, which serve pages from this machine.
 */
export async function readPage(
  address: string,
  options: {
    signal?: AbortSignal;
    resolve?: Resolve;
    refused?: (ip: string) => boolean;
    timeoutMs?: number;
  } = {},
): Promise<Page> {
  const refused = options.refused ?? refusedAddress;
  const connect = checkedLookup(options.resolve ?? resolveHost, refused);
  const timeout = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    let url = parse(address, refused);
    for (let hop = 0; ; hop++) {
      const response = await get(url, connect, signal);
      const location = response.headers.location;
      if (!REDIRECTS.has(response.statusCode ?? 0) || !location) return await pageOf(url, response);
      response.destroy();
      if (hop === MAX_REDIRECTS) throw new PageRefused(`More than ${MAX_REDIRECTS} redirects.`);
      url = parse(new URL(location, url).href, refused);
    }
  } catch (error) {
    // Stopped by the person's turn: its own reason, however far the read had got.
    if (options.signal?.aborted) throw options.signal.reason;
    if (timeout.aborted) throw new Error(`The page took longer than ${TIMEOUT_MS / 1000} seconds.`);
    throw error;
  }
}

const TEXT = /^(text\/[\w.+-]+|application\/(xhtml\+xml|xml|json|[\w.-]+\+(json|xml)))$/;

async function pageOf(url: URL, response: IncomingMessage): Promise<Page> {
  const status = response.statusCode ?? 0;
  const type = response.headers["content-type"] ?? "";
  const mime = (type.split(";")[0] ?? "").trim().toLowerCase();
  const encoding = (response.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  const decompress =
    encoding === "identity"
      ? undefined
      : ["gzip", "x-gzip", "deflate"].includes(encoding)
        ? createUnzip()
        : encoding === "br"
          ? createBrotliDecompress()
          : null;
  const refusal =
    status < 200 || status > 299
      ? new Error(`The page answered with status ${status}.`)
      : mime && !TEXT.test(mime)
        ? new PageRefused(`That is not a text page (${mime}).`)
        : decompress === null
          ? new PageRefused(`The page is compressed as ${encoding}, which is not read.`)
          : undefined;
  if (refusal) {
    response.destroy();
    throw refusal;
  }

  // Counted after decompression, so a small compressed body cannot unpack into gigabytes. A longer
  // page is cut, not refused: its first 2 MB hold far more text than the model is given.
  const body: Readable = decompress ? pipeline(response, decompress, () => {}) : response;
  const chunks: Buffer[] = [];
  let bytes = 0;
  let cut = false;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    const room = MAX_BYTES - bytes;
    chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
    bytes += Math.min(chunk.length, room);
    // ponytail: a body of exactly 2 MB is marked cut too; telling needs one more read.
    if (chunk.length >= room) {
      cut = true;
      break;
    }
  }
  // Leaving the loop early stops the body; this also closes the socket.
  response.destroy();
  const raw = new TextDecoder(charset(type)).decode(Buffer.concat(chunks));
  const html =
    mime === "text/html" ||
    mime === "application/xhtml+xml" ||
    (!mime && /^\s*<(!doctype html|html)/i.test(raw));
  const { title, text } = html ? pageText(raw) : { title: "", text: raw.trim() };
  return {
    url: url.href,
    title,
    text: text.slice(0, MAX_CHARS),
    truncated: cut || text.length > MAX_CHARS,
    bytes,
  };
}

function charset(type: string): string {
  const label = /charset=["']?([\w.:-]+)/i.exec(type)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return "utf-8";
  }
}

// Raw text: what is inside is not HTML, so it ends at the first closing tag of its name.
const RAW = new Set(["script", "style", "noscript", "textarea", "title", "xmp"]);
// Left out with everything inside them: the head, embedded things, and the page's frame.
const DROP = new Set([
  "head",
  "template",
  "svg",
  "math",
  "iframe",
  "object",
  "canvas",
  "nav",
  "footer",
  "aside",
  "form",
  "select",
  "button",
  "dialog",
]);
// Left out too: what the page marks hidden, or as its navigation, menus and other furniture.
const FURNITURE =
  /\s(hidden|aria-hidden\s*=\s*["']?true|role\s*=\s*["']?(navigation|menu|menubar|search|dialog|complementary|banner|contentinfo))\b|\s(class|id)\s*=\s*["'][^"']*\b(dropdown|navbox|navbar|sidebar|breadcrumbs?|cookies?|toc|share|social)\b/i;
// Elements that never close, so they cannot hold anything to leave out.
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
// Each starts a new line.
const BLOCK = new Set([
  "address",
  "article",
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "main",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tr",
  "ul",
]);
// Sticky, `[^<>]*` stops at the next "<", and a name is never tried shorter than it is: the scan stays
// linear on any input, so a hostile page cannot stall the one process every person's agent runs in.
const TAG = /<(\/?)([a-z][a-z0-9-]*)(?![a-z0-9-])([^<>]*)>/iy;
const OTHER = /<[!?/][^<>]*>/y;

/** A page's title and readable text: its main content when it marks it, without tags or code. */
export function pageText(html: string): { title: string; text: string } {
  const title = tidy(decode(/<title\b[^<>]*>([^<]*)/i.exec(html)?.[1] ?? ""));
  const source =
    within(html, "main") ??
    ((html.match(/<article\b/gi)?.length ?? 0) === 1 ? within(html, "article") : undefined) ??
    html;
  let out = "";
  // The element being left out, and how deep inside it the scan is.
  let leaving: { name: string; depth: number } | undefined;
  let at = 0;
  while (at < source.length) {
    const lt = source.indexOf("<", at);
    if (!leaving) out += source.slice(at, lt < 0 ? undefined : lt);
    if (lt < 0) break;
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      at = end < 0 ? source.length : end + 3;
      continue;
    }
    TAG.lastIndex = lt;
    const tag = TAG.exec(source);
    if (!tag) {
      OTHER.lastIndex = lt;
      const other = OTHER.exec(source);
      if (!other && !leaving) out += "<";
      at = other ? OTHER.lastIndex : lt + 1;
      continue;
    }
    at = TAG.lastIndex;
    const [, slash, tagName = "", attributes = ""] = tag;
    const name = tagName.toLowerCase();
    const closing = slash === "/";
    const empty = VOID.has(name) || attributes.endsWith("/");
    if (!closing && RAW.has(name)) {
      const close = new RegExp(`</${name}\\s*>`, "gi");
      close.lastIndex = at;
      at = close.exec(source) ? close.lastIndex : source.length;
    } else if (leaving) {
      if (name === leaving.name && !empty) leaving.depth += closing ? -1 : 1;
      if (leaving.depth === 0) leaving = undefined;
    } else if (!closing && !empty && (DROP.has(name) || FURNITURE.test(attributes))) {
      leaving = { name, depth: 1 };
    } else if (name === "li") {
      if (!closing) out += "\n- ";
    } else if (BLOCK.has(name)) out += "\n";
    else if (name === "td" || name === "th") out += " ";
  }
  return { title, text: tidy(decode(out)) };
}

/** What is inside the first element of this name, or nothing when the page has none. */
function within(html: string, name: string): string | undefined {
  const open = new RegExp(`<${name}\\b[^<>]*>`, "i").exec(html);
  if (!open) return undefined;
  const start = open.index + open[0].length;
  const close = new RegExp(`</${name}\\s*>`, "gi");
  close.lastIndex = start;
  return html.slice(start, close.exec(html)?.index);
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return NAMED[name.toLowerCase()] ?? whole;
    const hex = name[1] === "x" || name[1] === "X";
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** One space between words, no blank line longer than one, a list item's text on its own line. */
function tidy(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/^-\n+/gm, "- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
