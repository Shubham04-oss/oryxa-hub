// What the Mac app's window may do, and which folder its agent may work in. Free of Electron, so every
// rule is tested without it; main.ts wires them in. The window shows the hub's web app from its own
// origin and nothing of its own.
import { type EventEmitter, once } from "node:events";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** Where a link the page follows or opens in a new window goes. */
export type Route = "window" | "browser" | "refuse";

/** The web app under `pnpm --filter @oryxa-hub/web dev`. */
export const devOrigin = "http://localhost:5173";

/** The only permissions the web app gets: notifications, copy buttons and full screen. */
const allowed = new Set(["notifications", "clipboard-sanitized-write", "fullscreen"]);

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/**
 * The web app's origin, from its setting, or Vite's when there is none. https, or plain http only
 * on this computer, so the session cookie never crosses the network in the clear.
 */
export function webOrigin(setting: string | undefined, isBuilt = false): string {
  if (!setting && isBuilt) throw new Error("This app was built without HUB_WEB_ORIGIN.");
  if (!setting) return devOrigin;
  const url = parse(setting);
  const local = url?.hostname === "localhost" || url?.hostname === "127.0.0.1";
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && local)))
    throw new Error(`HUB_WEB_ORIGIN must be an https address, or http on localhost: ${setting}`);
  return url.origin;
}

/**
 * The web app's own pages stay in the window. Any other http or https page opens in the default
 * browser. Everything else (file:, javascript:, data:, mail and other apps' links) is refused.
 */
export function route(url: string, origin: string): Route {
  const target = parse(url);
  if (target?.origin === origin) return "window";
  if (target?.protocol === "https:" || target?.protocol === "http:") return "browser";
  return "refuse";
}

/** What an oryxa:// link asks the Mac app to do: focus the window, or open one of its pages. */
export type DeepLink = { kind: "focus" } | { kind: "navigate"; path: string };

/** The pages an oryxa:// link may open, and the one value each takes. */
const links: Record<string, readonly string[]> = {
  connected: ["session_uri"],
  invite: ["token", "invitation_token"],
};

/**
 * What an oryxa:// link may do, or nothing. Any page or app can send one, so `open` only raises
 * the window, and every other host names a page above with one value and nothing else. The path is
 * built afresh, never cut from the link.
 */
export function deepLink(url: string): DeepLink | undefined {
  const link = parse(url);
  if (link?.protocol !== "oryxa:") return undefined;
  if (!["", "/"].includes(link.pathname)) return undefined;
  if (link.username || link.password || link.port || link.hash) return undefined;
  if (link.hostname === "open") {
    // Reject trailing `?`, `#`, empty userinfo (`@`), or empty port (`:`) that URL normalizes away.
    return /^oryxa:\/\/open\/?$/i.test(url) ? { kind: "focus" } : undefined;
  }
  if (!Object.hasOwn(links, link.hostname)) return undefined;
  const [param, ...more] = link.searchParams;
  if (!param || more.length > 0) return undefined;
  const [name, value] = param;
  if (!links[link.hostname]?.includes(name)) return undefined;
  // the hub's own limits for a session_uri (agent/lib/hub-routes.ts)
  if (!value || value.length > 2000 || /\p{Cc}/u.test(value)) return undefined;
  return { kind: "navigate", path: `/${link.hostname}?${new URLSearchParams({ [name]: value })}` };
}

/** Picks which cold-launch link wins before the first window opens: a plain focus never drops a token link. */
export function pendingDeepLink(waiting: DeepLink | undefined, action: DeepLink): DeepLink {
  return action.kind === "navigate" || !waiting ? action : waiting;
}

/** A permission is granted only to the web app's own pages, and only from the list above. */
export function permits(permission: string, requestingUrl: string, origin: string): boolean {
  return allowed.has(permission) && parse(requestingUrl)?.origin === origin;
}

/** Proves to the hub that a message came from this Mac's app, so only this process ever writes it. */
export const macHeader = "x-oryxa-mac";

/**
 * A request's headers, with this Mac's key on a message to the agent from the web app's own page, and on what
 * sets work that later runs on this Mac, and on nothing else a page sends: never an iframe, another address, or a key the page made up.
 */
export function withMacKey(
  request: {
    url: string;
    method: string;
    /** From a page, not from this process, or from a shared or service worker, which has none. */
    page: boolean;
    /** From the web app's own page in the hub's window, itself and not a frame in it. */
    mainFrame: boolean;
    headers: Record<string, string>;
  },
  origin: string,
  key: string,
): Record<string, string> {
  const to = parse(request.url);
  // This process's own, such as the line's. Electron tells a worker's apart in nothing but this: a
  // worker can't know the key.
  if (!request.page && to?.origin === origin && request.headers[macHeader] === key)
    return request.headers;
  const headers = Object.fromEntries(
    Object.entries(request.headers).filter(([name]) => name.toLowerCase() !== macHeader),
  );
  // Its chats, and what of the Inbox may be the answer to what the agent here asks (`mac_prompt`).
  const toAgent =
    to?.origin === origin && /^\/eve\/v1\/(session(\/|$)|hub\/inbox\/)/.test(to.pathname);
  const sends = toAgent && request.method === "POST";
  // A routine or the brief, which the person's own Claude does here once its time comes.
  const sets =
    to?.origin === origin &&
    /^\/eve\/v1\/hub\/(schedules|brief)(\/|$)/.test(to.pathname) &&
    ["POST", "PATCH", "PUT"].includes(request.method);
  if (request.mainFrame && (sends || sets)) headers[macHeader] = key;
  return headers;
}

/** The hub's session cookie, which the app's own session may hold for other hosts' pages too. */
export const isSession = (cookie: { name: string; domain?: string }, origin: string): boolean =>
  // agent/lib/auth.ts names it. It is a host's own, so its domain has no dot in front.
  cookie.name === "__Host-hub_session" && cookie.domain === parse(origin)?.hostname;

/** `show`, one question at a time. One that is over before its turn is a no, and never shown. */
export function oneByOne<Question>(
  show: (question: Question, over: AbortSignal) => Promise<boolean>,
) {
  let last: Promise<unknown> = Promise.resolve();
  return (question: Question, over: AbortSignal): Promise<boolean> => {
    const mine = last.then(() => !over.aborted && show(question, over));
    last = mine.catch(() => undefined);
    return mine;
  };
}

/** The parts of Electron's window that say whether it is on screen, which tests stand in for. */
type Shown = EventEmitter & Record<"isDestroyed" | "isVisible" | "isMinimized", () => boolean>;

/**
 * The app's window once it is on screen, to draw a sheet on: on one that is closed, hidden or in the
 * Dock nobody would see it. Rejects when `over`, and leaves nothing listening either way.
 */
export async function onScreen<Window extends Shown>(
  app: EventEmitter,
  window: () => Window | undefined,
  over: AbortSignal,
): Promise<Window> {
  for (;;) {
    const now = window();
    const there = now && !now.isDestroyed();
    if (there && now.isVisible() && !now.isMinimized()) return now;
    const woken = new AbortController();
    const signal = AbortSignal.any([over, woken.signal]);
    const signs = [once(app, "browser-window-focus", { signal })];
    if (there) signs.push(once(now, "show", { signal }), once(now, "restore", { signal }));
    await Promise.race(signs).finally(() => woken.abort());
  }
}

/**
 * The token the web app looks for to leave room for the window buttons and let its strip drag
 * the window (ORY-382).
 */
export function userAgent(base: string, version: string): string {
  return `${base} OryxaHubMac/${version}`;
}

/** Folders of macOS and its apps. A workspace is never one of them, in one, or around one. */
const systemFolders = [
  ...["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin"],
  ...["/etc", "/var", "/private", "/tmp", "/dev", "/cores"],
];
/** The same in the person's home: their logins, keys and other apps' data. */
const privateFolders = [
  ...[".ssh", ".aws", ".gnupg", ".config", ".claude", ".codex", "Library"],
  ...[".azure", ".docker", ".kube", ".terraform.d", ".password-store"],
  // OpenCode's logins. The rest of `.local` is no one's secret, and people keep work there.
  ".local/share/opencode",
];

/** Where a path really leads. One that leads nowhere is only itself. */
function real(path: string): string {
  try {
    // The native one also gives the name as the disk has it: a Mac's disk takes ~/.SSH for ~/.ssh.
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** Whether a path is a folder or in it, whatever the case of its letters. */
function within(path: string, folder: string): boolean {
  const whole = (at: string) => `${at.replace(/\/$/, "")}/`.normalize("NFC").toLowerCase();
  return whole(path).startsWith(whole(folder));
}

/**
 * The folder the agent may work in without asking, by its real place, or why not in words for the
 * person. The agent reads and changes all of it, so it is never their whole home, a folder that holds
 * their logins or the system, or a link to one.
 * ponytail: judged when it is picked and as the app starts, not before each message.
 */
export function validateWorkspacePath(
  candidate: unknown,
  home: string,
): { path: string } | { error: string } {
  if (typeof candidate !== "string" || !isAbsolute(candidate) || candidate.includes("\0"))
    return { error: "That isn’t a folder on this Mac." };
  const path = real(candidate);
  const own = real(home);
  const touches = (folder: string) => within(path, real(folder)) || within(real(folder), path);
  if (
    within(own, path) ||
    // Every drive at once. A folder on one of them is fine.
    within(real("/Volumes"), path) ||
    privateFolders.some((name) => touches(join(own, name))) ||
    // A home can itself be in one of these, as root's is.
    (!within(path, own) && systemFolders.some(touches))
  )
    return {
      error:
        "Your agent can’t work there: it holds private or system files. Pick a project folder.",
    };
  try {
    // Not a link either: one still here is one that could not be followed above.
    if (lstatSync(path).isDirectory()) return { path };
  } catch {
    // Gone, or not to be read: in a file, on a drive they may not open, a name too long.
  }
  return { error: "That folder isn’t there any more." };
}

/**
 * Whether a path is in a folder or leads through it, followed link by link: where it ends says too little,
 * as whoever can write in the folder can make a link of a file there, or take it away for a moment.
 */
function passes(path: string, folder: string): boolean {
  let at = "/";
  const rest = path.split("/");
  // As many links as macOS follows. With more it leads nowhere.
  for (let links = 0; rest.length && links <= 32; ) {
    const next = join(at, rest.shift() ?? "");
    if (within(next, folder)) return true;
    try {
      const to = readlinkSync(next);
      links++;
      rest.unshift(...to.split("/"));
      if (isAbsolute(to)) at = "/";
    } catch {
      // No link, or not there.
      at = next;
    }
  }
  return false;
}

/** The same of a folder by any of its names. */
export const leadsInto = (path: string, folder: string): boolean => passes(path, real(folder));

/**
 * Whether a program is started with something in `folder`, by any of its `words`: its command, what that is
 * given, its variables. The agent can write there, and so would say what runs, outside the sandbox.
 * ponytail: a path that only a file or the program itself names is not seen.
 */
export function runsFrom(
  folder: string,
  home: string,
  words: readonly string[],
  /** Where it is started, which a path may go on from. */
  at = home,
): boolean {
  const own = real(folder);
  /** A word may hold several paths, and a path may have a space in it. */
  const parts = (word: string) => [
    ...[word, word.slice(word.indexOf("=") + 1)],
    ...word.split(":"),
    ...word.split(/[\s=:,;"']+/),
  ];
  return words
    .flatMap(parts)
    .map((word) => word.replace(/^~(?=\/|$)/, home))
    .some((word) => passes(isAbsolute(word) ? word : `${at}/${word}`, own));
}

/** A folder as the person knows it, without the name of their account: "~" is their home. */
export const shownPath = (path: string, home: string): string =>
  [home, real(home)].reduce(
    (shown, own) => (shown.startsWith(`${own}/`) ? `~${shown.slice(own.length)}` : shown),
    path,
  );

/** The pages the menu opens: only ones the web app has (web/src/router.tsx). */
export const pages = {
  home: "/today",
  inbox: "/inbox",
  settings: "/settings",
} as const;

/** The web app's page for the small window under the menu bar's icon (bar.ts). */
export const barPage = "/menu-bar";

/** Whether an address is that page: the only one that window ever shows. */
export const isBarPage = (url: string, origin: string): boolean => {
  const at = parse(url);
  return at?.origin === origin && at.pathname === barPage;
};

/** One of the web app's own pages, by the path that a page gave: the whole address, or nothing. */
export function pageAt(path: unknown, origin: string): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 2000) return undefined;
  // "//elsewhere" is another site's.
  const url = URL.canParse(path, origin) ? new URL(path, origin).href : "";
  return route(url, origin) === "window" ? url : undefined;
}

export type Rect = { x: number; y: number; width: number; height: number };

/** The smallest window: there the web app is the chat alone, with everything else in a drawer. */
export const minSize = { width: 380, height: 480 } as const;

/**
 * Where the window buttons are, as the design places them in the web app's 48px strip: 18px in, and
 * centred on it (14px circles, 17px down). A page that draws them elsewhere says so (`lightsAt`).
 */
export const lights = { x: 18, y: 17 } as const;

/**
 * The place a page asked for, or nothing. It is from the network, so it may only move them about in the
 * window's top corner, where someone looks for them, and never out of sight. The page counts in its own
 * pixels, which View → Zoom In makes larger, and the buttons stay as large as they are: their middle is
 * where the page has it.
 */
export function lightsAt(at: unknown, zoom = 1): { x: number; y: number } | undefined {
  const { x, y } = Object(at) as Record<string, unknown>;
  const isIn = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 80;
  if (!isIn(x) || !isIn(y)) return undefined;
  return { x: Math.round(x * zoom), y: Math.max(0, Math.round((y + 7) * zoom) - 7) };
}

/** Sign in and sign up are the design's standalone pop-up window, this size; the app opens after. */
export const popup = { width: 920, height: 680 } as const;

/** The pages for someone who isn't in yet. */
const outside = new Set(["/sign-in", "/sign-up", "/invite"]);

/** Which window a page of the web app shows in: the sign-in pop-up, or the app's own window. */
export function windowMode(url: string, origin: string): "popup" | "app" {
  try {
    const { origin: at, pathname } = new URL(url);
    return at === origin && outside.has(pathname) ? "popup" : "app";
  } catch {
    return "app";
  }
}

/** The small window under the menu bar's icon, as drawn, and what is left between it and the screen's edge. */
const BAR = { width: 372, gap: 8, least: 80 } as const;
/** How much of that window is left of the icon's middle. */
const LEFT_OF_ICON = 304.5;

/**
 * Where that window opens: under the icon, as high as its page says, on the screen the icon is on. In
 * the corner when the icon is not to be seen, as behind the notch or another app's folder of them. Its page
 * is the web app's, so View → Zoom In makes it larger too.
 */
export function barPlace(icon: Rect | undefined, height: number, screen: Rect, zoom = 1): Rect {
  const { gap, least } = BAR;
  const width = Math.round(BAR.width * zoom);
  const seen = icon && icon.width > 0 ? icon : undefined;
  const middle = seen ? seen.x + seen.width / 2 : Number.POSITIVE_INFINITY;
  const top = Math.max(screen.y, seen ? seen.y + seen.height : 0);
  return {
    x: Math.round(
      clamp(middle - LEFT_OF_ICON * zoom, screen.x + gap, screen.x + screen.width - width - gap),
    ),
    y: Math.round(top + gap),
    width,
    height: Math.round(clamp(height * zoom, least, screen.y + screen.height - top - 2 * gap)),
  };
}

const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function isRect(value: unknown): value is Rect {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    ["x", "y", "width", "height"].every((k) => Number.isFinite(r[k])) &&
    (r.width as number) > 0 &&
    (r.height as number) > 0
  );
}

/**
 * Where the window opens, from the place it was saved at: on the screen it overlaps most, or on
 * the first screen (the main one) when none is left under it, and shrunk to fit that screen.
 * Anything that isn't a saved place gives none, and the window opens at its default size.
 */
export function restoreBounds(saved: unknown, screens: readonly Rect[]): Rect | undefined {
  if (!isRect(saved) || screens.length === 0) return undefined;
  const screen = screens.reduce((best, s) => (overlap(s, saved) > overlap(best, saved) ? s : best));
  const width = Math.round(clamp(saved.width, Math.min(minSize.width, screen.width), screen.width));
  const height = Math.round(
    clamp(saved.height, Math.min(minSize.height, screen.height), screen.height),
  );
  return {
    x: Math.round(clamp(saved.x, screen.x, screen.x + screen.width - width)),
    y: Math.round(clamp(saved.y, screen.y, screen.y + screen.height - height)),
    width,
    height,
  };
}
