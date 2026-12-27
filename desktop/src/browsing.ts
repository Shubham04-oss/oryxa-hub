// What the app's own Browser may open and load. Free of Electron, so every rule is tested without it;
// browser.ts wires them in. Its pages are strangers': they never reach the hub, this Mac or the
// network it is on, unless the person types an address there. These rules judge an address as it is
// written; where a name in it leads is judged as it is connected to (gate.ts).
import { createHash } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { type Resolve, refusedAddress, resolveHost } from "../../agent/lib/read-page.ts";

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

type Network = { cidr: string | null };
/** The networks this Mac is on now. With IPv6 each device has an address the whole internet can name. */
const networks = (): Network[] => Object.values(networkInterfaces()).flatMap((all) => all ?? []);

/** Whether an IP address is out on the internet: not this Mac, nor anything on a network it is on. */
export function isAway(address: string, here: readonly Network[] = networks()): boolean {
  const ip = address.replace(/^\[(.*)\]$/, "$1");
  const [, high, low, whole] = NAT64.exec(ip) ?? [];
  if (whole) return !refusedAddress(whole);
  if (high && low) {
    const [a, b] = [Number.parseInt(high, 16), Number.parseInt(low, 16)];
    return !refusedAddress([a >> 8, a & 255, b >> 8, b & 255].join("."));
  }
  if (refusedAddress(ip)) return false;
  const near = new BlockList();
  for (const { cidr } of here) {
    const [net, bits] = cidr?.split("/") ?? [];
    if (net) near.addSubnet(net, Number(bits), isIP(net) === 6 ? "ipv6" : "ipv4");
  }
  return !near.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

/**
 * A name that is always this Mac's or its own network's, whatever answers to it: nobody out there can
 * own one of these.
 */
export const isNear = (name: string, away: (ip: string) => boolean) =>
  isIP(name.replace(/^\[(.*)\]$/, "$1"))
    ? !away(name)
    : !name.includes(".") || /\.(localhost|local|internal|home\.arpa)$/i.test(name);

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
    if (url && isNear(nameOf(url), isAway)) url.protocol = "http:";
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

/** Where names lead, and which addresses are away from here. Tests, all on one machine, bring their own. */
export type Net = { resolve: Resolve; isAway: (ip: string) => boolean };
export const theNet: Net = { resolve: resolveHost, isAway: (ip) => isAway(ip) };

/**
 * Whether an address leads out to the internet, by its name and by where the name leads now. That may
 * change by the time it is opened, so it only says where a link belongs, never what is safe.
 */
export async function isPublic(url: URL, { resolve, isAway }: Net): Promise<boolean> {
  const name = nameOf(url);
  if (isNear(name, isAway)) return false;
  if (isIP(name.replace(/^\[(.*)\]$/, "$1"))) return true;
  // One that leads nowhere fails by itself.
  const found = await resolve(name).catch(() => []);
  return found.every(({ address }) => isAway(address));
}

/**
 * The page to open for what the person typed, if any, and its host when its name alone says that it is on
 * this Mac or its network. Where a name leads doesn't count: who owns it says that, and could lead it to
 * the person's network once let in.
 * ponytail: so a name of the network's own that anyone could own, router.example.com, opens nowhere here.
 */
export function typedPage(
  text: string,
  hub: string,
  { isAway }: Net,
): { page: string; near?: string } | undefined {
  const page = webPage(typedAddress(text), hub);
  if (!page) return undefined;
  const url = new URL(page);
  return isNear(nameOf(url), isAway) ? { page, near: url.host } : { page };
}

export type Rules = {
  hub: string;
  /** The hosts on this Mac or its network, with their ports, that the person typed. */
  typed: Set<string>;
  net: Net;
};

/**
 * Whether something may be loaded. `by` is the address of what asks for it: the page it is a part of,
 * the one that leads there, or the address that sent it on; undefined for the person themselves. What a
 * page they typed asks for on this Mac or its network counts as typed too.
 */
export function mayLoad(
  { url, by }: { url: string; by: string | undefined },
  { hub, typed, net }: Rules,
): boolean {
  const to = parse(url);
  if (!to || isHub(to, hub)) return false;
  const byTheirs = by !== undefined && typed.has(parse(by)?.host ?? "");
  if (typed.has(to.host)) return byTheirs || by === undefined;
  if (!isNear(nameOf(to), net.isAway)) return true;
  if (byTheirs) typed.add(to.host);
  return byTheirs;
}

/** Whether the person typed the host that a connection goes to. */
export function isTheirs(host: string, port: number, typed: ReadonlySet<string>): boolean {
  const name = isIP(host) === 6 ? `[${host}]` : host;
  // An address leaves out the port that its kind always has.
  return typed.has(`${name}:${port}`) || ((port === 80 || port === 443) && typed.has(name));
}

/** What a page is told of the app it is in: a plain Chrome, or many sites would send it away. */
export const plainAgent = (agent: string): string =>
  agent.replace(/(?<=\(KHTML, like Gecko\) ).*?(?=Chrome\/)/, "").replace(/Electron\/\S+ /, "");

/** Where one person's cookies and sign-ins are kept: someone else on this Mac gets none of them. */
export const partitionOf = (person: string): string =>
  `persist:browser-${createHash("sha256").update(person).digest("hex").slice(0, 32)}`;
