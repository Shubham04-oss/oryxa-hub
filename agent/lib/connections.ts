// The apps a person connected for their agent (docs/auth.md, section 3.8). Composio holds the
// app's tokens; the hub's `connection` rows say which account is whose, and only for them.
import { setTimeout as sleep } from "node:timers/promises";
import { APP_NAMES, APPS, type AppName, isApp } from "#lib/apps.ts";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import {
  type ComposioSettings,
  ComposioUnavailable,
  composio,
  composioUser,
} from "#lib/composio.ts";
import { transaction } from "#lib/db.ts";
import { eventId, type HubEvent } from "#lib/events.ts";

/** How an app stands for a person, as the Settings page reads it. */
export type AppState = "not_connected" | "connected" | "needs_reconnect";
type LiveApp = { id: string; app: AppName; accountId: string; mcpUrl: string };
type ConnectionEvent = Extract<
  HubEvent,
  { type: "connection.connected" | "connection.disconnected" }
>;

export const LIVE = "connected_at is not null and removed_at is null";

const wrongPerson = () =>
  refuse(409, "wrong_person", "Someone else started this connection. Start it again yourself.");
const linkExpired = () =>
  refuse(404, "link_expired", "This link has expired. Connect the app again.");
/** Composio failing is an answer to the person, not a crash. */
const appsUnavailable = (error: unknown): never => {
  if (!(error instanceof ComposioUnavailable)) throw error;
  throw refuse(502, "apps_unavailable", "Connected apps cannot be reached. Try again.");
};

/** The app a path names, or no such app. */
export function appIn(param: string | undefined): AppName {
  if (!isApp(param)) throw refuse(404, "app_not_found", "The hub has no such app.");
  return param;
}

const eventOf = (
  type: ConnectionEvent["type"],
  person: Person,
  connection: string,
  app: AppName,
): ConnectionEvent => ({
  // A row connects once and disconnects once.
  id: eventId(type, connection),
  version: 1,
  time: new Date().toISOString(),
  org: person.orgId,
  person: person.personId,
  type,
  data: { connection, app },
});

/** The person's live connections: row-level security shows only their own. */
export async function connectedApps(person: Person): Promise<LiveApp[]> {
  const rows = await transaction(person, (query) =>
    query<LiveApp>(
      `select id, app, account_id as "accountId", mcp_url as "mcpUrl" from connection
       where ${LIVE} order by app`,
    ),
  );
  // An app the hub no longer offers stays a row, and its tools stay out.
  return rows.filter(({ app }) => isApp(app));
}

/** Every app the hub offers, and how it stands for this person. */
export async function listApps(person: Person, settings: ComposioSettings) {
  const live = await connectedApps(person);
  // Whether the app still accepts the sign-in is Composio's to know; with none, nothing to ask.
  const accounts =
    live.length > 0
      ? await composio(settings).listAccounts(composioUser(person)).catch(appsUnavailable)
      : [];
  const active = new Set(accounts.filter((a) => a.status === "ACTIVE").map((a) => a.id));
  const stateOf = (app: AppName): AppState => {
    const row = live.find((connection) => connection.app === app);
    if (!row) return "not_connected";
    return active.has(row.accountId) ? "connected" : "needs_reconnect";
  };
  return APP_NAMES.map((app) => ({
    app,
    name: APPS[app].name,
    description: APPS[app].description,
    state: stateOf(app),
  }));
}

/** Starts connecting an app: where the person signs in to it. Connects nothing yet. */
export async function startConnect(
  person: Person,
  app: AppName,
  settings: ComposioSettings,
  webOrigin: string,
): Promise<{ url: string }> {
  const api = composio(settings);
  const { session, link } = await (async () => {
    const session = await api.createSession(composioUser(person), app);
    const link = await api.createLink(session.sessionId, app, `${webOrigin}/connected`);
    return { session, link };
  })().catch(appsUnavailable);
  // ponytail: a link nobody finishes leaves a row with no connected_at, and nothing sweeps them.
  await transaction(person, (query) =>
    query(
      `insert into connection (org_id, person_id, app, account_id, session_id, mcp_url)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        person.orgId,
        person.personId,
        app,
        link.connectedAccountId,
        session.sessionId,
        session.mcpUrl,
      ],
    ),
  );
  return { url: link.url };
}

/**
 * Finishes connecting, once the app sent the person back. Two checks say it is the person who
 * started it: Composio holds the sign-in until our id for them matches, and row-level security
 * finds the started row only for them. So a link sent to someone else connects nothing of theirs.
 */
export async function completeConnect(
  person: Person,
  sessionUri: string,
  settings: ComposioSettings,
): Promise<{ app: AppName; event: ConnectionEvent }> {
  const api = composio(settings);
  const done = await api.completeAuth(composioUser(person), sessionUri).catch(appsUnavailable);
  if (done === "wrong_person") throw wrongPerson();
  if (done === "link_expired") throw linkExpired();
  const [started] = await transaction(person, (query) =>
    query<{ id: string; app: string; session_id: string }>(
      `select id, app, session_id from connection
       where account_id = $1 and connected_at is null and removed_at is null`,
      [done.accountId],
    ),
  );
  if (!started || !isApp(started.app) || started.app !== done.app) throw wrongPerson();
  const { id, app } = started;
  // Before the row goes live, so an agent never runs on a session that could pick another account.
  // ponytail: if this fails the account stays at Composio, connected to nothing here; the person
  // connects again. Sweep them once Composio's bill or their list shows it.
  // Tried twice: the link is used up by now, so the person's own Try again could not get here.
  const bind = () => api.bindAccount(started.session_id, app, done.accountId);
  await bind()
    .catch(() => sleep(500).then(bind))
    .catch(appsUnavailable);

  const replaced = await transaction(person, async (query) => {
    // In one order, so two finished at once wait for each other and leave one live.
    await query("select id from connection where app = $1 order by id for update", [app]);
    const before = await query<{ account_id: string }>(
      `update connection set removed_at = now(), updated_at = now()
       where app = $1 and id <> $2 and ${LIVE} returning account_id`,
      [app, id],
    );
    const [finished] = await query(
      `update connection set connected_at = now(), updated_at = now()
       where id = $1 and connected_at is null and removed_at is null returning id`,
      [id],
    );
    // Finished, or disconnected again, since it was read: thrown here, so `before` stays live too.
    if (!finished) throw linkExpired();
    return before;
  });
  // The older account's tokens have no use now. The new connection stands whether or not this works.
  for (const { account_id } of replaced) await api.deleteAccount(account_id).catch(() => {});
  return { app, event: eventOf("connection.connected", person, id, app) };
}

/** Disconnects an app: its tokens go first, so a row never says gone while they still work. */
export async function disconnectApp(
  person: Person,
  app: string | undefined,
  settings: ComposioSettings,
): Promise<{ event: ConnectionEvent }> {
  const live = (await connectedApps(person)).find((connection) => connection.app === app);
  if (!live) throw refuse(404, "connection_not_found", "That app is not connected.");
  await composio(settings).deleteAccount(live.accountId).catch(appsUnavailable);
  await transaction(person, (query) =>
    query(
      `update connection set removed_at = now(), updated_at = now()
       where id = $1 and removed_at is null`,
      [live.id],
    ),
  );
  return { event: eventOf("connection.disconnected", person, live.id, live.app) };
}
