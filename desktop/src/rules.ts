// What the Mac app's window may do. Pure, so every rule is tested without Electron; main.ts wires
// them in. The window shows the hub's web app from its own origin and nothing of its own.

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
export function webOrigin(setting: string | undefined): string {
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

/** A permission is granted only to the web app's own pages, and only from the list above. */
export function permits(permission: string, requestingUrl: string, origin: string): boolean {
  return allowed.has(permission) && parse(requestingUrl)?.origin === origin;
}

/**
 * The token the web app looks for to leave room for the window buttons and let its header drag
 * the window (ORY-382).
 */
export function userAgent(base: string, version: string): string {
  return `${base} OryxaHubMac/${version}`;
}
