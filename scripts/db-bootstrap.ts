// Run as the master user (hub_migrate) by the migrate task, before db-migrate.ts (docs/deploy.md):
// creates the login roles and eve's database, so no running service holds the master password.
// Safe to rerun; a rerun resets each role's password to what its secret holds.
import { readFileSync } from "node:fs";
import pg from "pg";

/** Each login role, and the setting holding the URL its password comes from. */
export const ROLES = {
  hub_eve: "EVE_DATABASE_URL",
  hub_app: "HUB_DATABASE_URL",
  hub_events: "EVENTS_DATABASE_URL",
} as const;
type Role = keyof typeof ROLES;

const DATABASE = "eve_world";

/** The password from `postgres://<role>:<hex>@...`. Hex only, so it needs no decoding or escaping. */
export function passwordFrom(role: Role, url: string | undefined): string {
  const password = url?.match(new RegExp(`^postgres(?:ql)?://${role}:([0-9a-f]{32,})@`))?.[1];
  if (!password) throw new Error(`${ROLES[role]} is not postgres://${role}:<hex password>@...`);
  return password;
}

export async function connect(database: string | undefined): Promise<pg.Client> {
  // PGHOST, PGUSER and PGPASSWORD come from the task; the RDS root CAs ship in the image.
  // PGSSLMODE=disable is for a local database only; anything else verifies the server against them.
  const ca = new URL("../certs/rds-ap-south-1-bundle.pem", import.meta.url);
  const client = new pg.Client({
    database,
    ssl: process.env.PGSSLMODE === "disable" ? false : { ca: readFileSync(ca, "utf8") },
  });
  await client.connect();
  return client;
}

export async function bootstrap(): Promise<void> {
  // Every URL is checked before anything changes.
  const passwords = (Object.keys(ROLES) as Role[]).map(
    (role) => [role, passwordFrom(role, process.env[ROLES[role]])] as const,
  );

  const master = await connect(process.env.PGDATABASE);
  for (const [role, password] of passwords) {
    const exists = await master.query("select 1 from pg_roles where rolname = $1", [role]);
    // The role name is a constant and the password is hex, so neither can carry SQL.
    await master.query(
      exists.rowCount
        ? `alter role ${role} login password '${password}'`
        : `create role ${role} login nosuperuser nobypassrls password '${password}'`,
    );
  }
  const database = await master.query("select 1 from pg_database where datname = $1", [DATABASE]);
  if (!database.rowCount) await master.query(`create database ${DATABASE}`);
  await master.query(`revoke all on database ${DATABASE} from public`);
  await master.query(`grant connect, temporary, create on database ${DATABASE} to hub_eve`);
  // Our own database: by default any role may connect to any database, eve's included.
  // db/migrations grants hub_app and hub_events what they need in it.
  await master.query(
    "do $$ begin execute format('revoke all on database %I from public', current_database()); end $$",
  );
  await master.query("revoke all on schema public from public");
  await master.end();

  // eve creates its own schemas (workflow, graphile_worker) and tables in public.
  const world = await connect(DATABASE);
  await world.query("revoke all on schema public from public");
  await world.query("grant usage, create on schema public to hub_eve");
  await world.end();

  console.log(`${Object.keys(ROLES).join(", ")} and ${DATABASE} are ready`);
}

if (import.meta.main) await bootstrap();
