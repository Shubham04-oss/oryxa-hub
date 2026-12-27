// What the app's own Browser may open and load. Free of Electron, so every rule is tested without it;
// browser.ts wires them in. Its pages are strangers': they never reach the hub, this Mac or the
// network it is on, unless the person types an address there.
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { refusedAddress } from "../../agent/lib/read-page.ts";

function parse(url: unknown): URL | undefined {
  try {
    return new URL(String(url));
  } catch {
    return undefined;
  }
}

const isWeb = (url: URL) => url.protocol === "https:" || url.protocol === "http:";
/** Its name alone, without the dot that may end it: the same host either way. */
const nameOf = (url: URL) => url.hostname.replace(/\.$/, "");

/** An IPv4 address as a network with only IPv6, such as a phone's, writes it. */
const NAT64 = /^64:ff9b::(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|(\d+(?:\.\d+){3}))$/i;

/** Whether an IP address is out on the internet: not this Mac, nor anything on a network it is on. */
export function isAway(address: string): boolean {
  const ip = address.replace(/^\[(.*)\]$/, "$1");
  const [, high, low, whole] = NAT64.exec(ip) ?? [];
  if (whole) return !refusedAddress(whole);
  if (!high || !low) return !refusedAddress(ip);
  const [a, b] = [Number.parseInt(high, 16), Number.parseInt(low, 16)];
  return !refusedAddress([a >> 8, a & 255, b >> 8, b & 255].join("."));
}

/** A name that is always this Mac's or its own network's, whatever answers to it. */
const isNear = (name: string) =>
  isIP(name.replace(/^\[(.*)\]$/, "$1"))
    ? !isAway(name)
    : !name.includes(".") || /\.(localhost|local)$/.test(name);

/**
 * The address to open for what the person typed: theirs, or a search for it. Nothing for no words, and
 * for an address that is no web page.
 * ponytail: "node.js" reads as an address, since this has no list of the web's endings.
 */
export function typedAddress(typed: string): string | undefined {
  const text = typed.trim();
  if (!text || text.length > 2000) return undefined;
  if (/^https?:\/\//i.test(text)) {
    const url = parse(text);
    return url && !url.username && !url.password ? url.href : undefined;
  }
  // Not searched for either: it may name a file of theirs.
  if (/^([a-z][a-z0-9+.-]*:\/\/|(javascript|data|about|blob|file|view-source|chrome):)/i.test(text))
    return undefined;
  const [, host = "", port] =
    /^(\[[0-9a-f:.]+\]|[^\s/?#:@]+)(:\d{1,5})?(?:[/?#]\S*)?$/i.exec(text) ?? [];
  const named = host === "localhost" || port || /\.[^\d.][^.]*$/.test(host);
  if (named || isIP(host.replace(/^\[(.*)\]$/, "$1"))) {
    const url = parse(`https://${text}`);
    if (url && isNear(nameOf(url))) url.protocol = "http:";
    if (url) return url.href;
  }
  return `https://www.google.com/search?${new URLSearchParams({ q: text })}`;
}

/** Whether an address is the hub's own, by any port or spelling. */
const isHub = (url: URL, hub: string) => {
  const own = parse(hub);
  return !!own && nameOf(url) === nameOf(own);
};

/**
 * An address as the Browser opens it, or nothing. Never the hub's: signed in to it there, a page or
 * the agent could give the person's yes for them.
 */
export function webPage(address: unknown, hub: string): string | undefined {
  const url = typeof address === "string" ? parse(address) : undefined;
  const ok = url && isWeb(url) && !url.username && !url.password && !isHub(url, hub);
  return ok ? url.href : undefined;
}

export type Rules = {
  hub: string;
  /** The hosts on this Mac or its network, with their ports, that the person typed. */
  typed: ReadonlySet<string>;
  /** Every IP address of a host, as the pages' own network finds it. Rejects for one that has none. */
  resolve: (host: string) => Promise<readonly string[]>;
};

/**
 * Whether an address leads out to the internet, by its name and by where the name leads.
 * ponytail: a VPN that gives every name a made-up address of its own (198.18.0.0/15) blocks it all.
 */
export async function isPublic(url: URL, resolve: Rules["resolve"]): Promise<boolean> {
  const name = nameOf(url);
  if (isNear(name)) return false;
  if (isIP(name.replace(/^\[(.*)\]$/, "$1"))) return true;
  // One that leads nowhere fails by itself.
  const found = await resolve(name).catch(() => []);
  return found.every(isAway);
}

/** The page to open for what the person typed, if any. A host of theirs is kept in `typed`. */
export async function typedPage(
  text: string,
  { hub, typed, resolve }: Rules & { typed: Set<string> },
): Promise<string | undefined> {
  const page = webPage(typedAddress(text), hub);
  if (!page) return undefined;
  const url = new URL(page);
  // Only these: a site out there could lead its own name to the person's network once let in.
  if (!(await isPublic(url, resolve))) typed.add(url.host);
  return page;
}

/**
 * Whether a page may load this. `main` when it is the page itself, not a part of one, and `on` is the
 * page that asks.
 */
export async function mayLoad(
  { url, main, on }: { url: string; main: boolean; on: string },
  { hub, typed, resolve }: Rules,
): Promise<boolean> {
  const to = parse(url);
  if (!to || isHub(to, hub)) return false;
  // What the person typed, and all that a page of theirs asks for there.
  if (typed.has(parse(on)?.host ?? "") || (main && typed.has(to.host))) return true;
  return isPublic(to, resolve);
}

/** What a page is told of the app it is in: a plain Chrome, or many sites would send it away. */
export const plainAgent = (agent: string): string =>
  agent.replace(/(?<=\(KHTML, like Gecko\) ).*?(?=Chrome\/)/, "").replace(/Electron\/\S+ /, "");

/** Where one person's cookies and sign-ins are kept: someone else on this Mac gets none of them. */
export const partitionOf = (person: string): string =>
  `persist:browser-${createHash("sha256").update(person).digest("hex").slice(0, 32)}`;
