// The person's connected apps (Gmail, Google Calendar, Slack, Notion, Linear), as the hub keeps
// them. Return paths for in-tab OAuth live only in sessionStorage for this person, and clear on sign-out.
import { safeUrl } from "../markdown.tsx";
import { isCode } from "./auth.ts";
import { hub } from "./hub.ts";

export type AppId = "gmail" | "googlecalendar" | "slack" | "notion" | "linear";
export type AppState = "not_connected" | "connected" | "needs_reconnect";

export type ConnectedApp = {
  app: AppId;
  name: string;
  description: string;
  state: AppState;
};

const APP_NAMES: Record<AppId, string> = {
  gmail: "Gmail",
  googlecalendar: "Google Calendar",
  slack: "Slack",
  notion: "Notion",
  linear: "Linear",
};

export const isAppId = (value: unknown): value is AppId =>
  typeof value === "string" && Object.hasOwn(APP_NAMES, value);

/** A plain display name for an app id, or the id itself if unknown. */
export const appName = (app: string): string => (isAppId(app) ? APP_NAMES[app] : app);

/** The person's apps and their connection state. Throws NotAvailable when apps are unconfigured. */
export async function listConnections(): Promise<ConnectedApp[]> {
  const { apps } = await hub<{ apps: ConnectedApp[] }>("GET", "connections");
  return apps;
}

/** Starts connecting an app and returns the OAuth address to open. */
export async function startConnection(app: AppId): Promise<{ url: string }> {
  const result = await hub<{ url: string }>("PUT", `connections/${encodeURIComponent(app)}`, {});
  const url = safeUrl(result.url);
  if (!url) throw new Error("invalid_connect_url");
  return { url };
}

// One in-flight completion per session_uri, so React StrictMode's dev remount never redeems a
// one-time link twice; settled entries clear so an explicit Try again makes a fresh request.
const completing = new Map<string, Promise<{ app: string }>>();

/** Finishes connecting an app from the one-time session_uri on /connected. */
export function completeConnection(sessionUri: string): Promise<{ app: string }> {
  const existing = completing.get(sessionUri);
  if (existing) return existing;
  const run = hub<{ app: string }>("POST", "connections/complete", { sessionUri }).finally(() => {
    completing.delete(sessionUri);
  });
  completing.set(sessionUri, run);
  return run;
}

/** Disconnects an app for this person; 404 connection_not_found means it is already gone. */
export async function disconnectApp(app: AppId): Promise<void> {
  try {
    await hub<{ ok: true }>("DELETE", `connections/${encodeURIComponent(app)}`);
  } catch (error) {
    if (isCode(error, "connection_not_found")) return;
    throw error;
  }
}

const RETURN_PREFIX = "oryxa.connectReturn:";
const returnKey = (person: string) => `${RETURN_PREFIX}${encodeURIComponent(person)}`;

function safeReturnPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/")) return undefined;
  const origin =
    typeof window !== "undefined" && window.location.origin !== "null"
      ? window.location.origin
      : "http://localhost";
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.pathname.startsWith("//") || url.pathname === "/connected")
      return undefined;
    return url.pathname + url.search + url.hash;
  } catch {
    return undefined;
  }
}

/** Remembers where in this tab to return once OAuth finishes on /connected. */
export function rememberConnectReturn(person: string, path: string): void {
  const safe = safeReturnPath(path);
  if (!person || !safe) return;
  try {
    sessionStorage.setItem(returnKey(person), safe);
  } catch {}
}

/** Whether connecting an app started in this tab, by whoever was signed in then. */
export function hasConnectReturn(): boolean {
  try {
    return Object.keys(sessionStorage).some((key) => key.startsWith(RETURN_PREFIX));
  } catch {
    return false;
  }
}

/** Reads and clears the saved OAuth return path for this person in this tab, if any. */
export function consumeConnectReturn(person: string): string | undefined {
  if (!person) return undefined;
  try {
    const key = returnKey(person);
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return safeReturnPath(saved);
  } catch {
    return undefined;
  }
}

/** Called on sign-out: clears any saved OAuth return paths in this tab. */
export function forgetConnectReturn(): void {
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i));
    for (const key of keys) if (key?.startsWith(RETURN_PREFIX)) sessionStorage.removeItem(key);
  } catch {}
}
