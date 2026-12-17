// One-off, run by the owner as the master user (docs/deploy.md): creates eve's own role and
// database, so the running service never holds the master password. Safe to rerun; a rerun resets
// the role's password to what its secret holds.
import { readFileSync } from "node:fs";
import pg from "pg";

const ROLE = "hub_eve";
const DATABASE = "eve_world";

/** The password from `postgres://hub_eve:<hex>@...`. Hex only, so it needs no decoding or escaping. */
export function passwordFrom(url: string | undefined): string {
  const password = url?.match(/^postgres(?:ql)?:\/\/hub_eve:([0-9a-f]{32,})@/)?.[1];
  if (!password) throw new Error("EVE_DATABASE_URL is not postgres://hub_eve:<hex password>@...");
  return password;
}

async function connect(database: string | undefined): Promise<pg.Client> {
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

async function main(): Promise<void> {
  const password = passwordFrom(process.env.EVE_DATABASE_URL);

  const master = await connect(process.env.PGDATABASE);
  const role = await master.query("select 1 from pg_roles where rolname = $1", [ROLE]);
  // The role name is a constant and the password is hex, so neither can carry SQL.
  await master.query(
    role.rowCount
      ? `alter role ${ROLE} login password '${password}'`
      : `create role ${ROLE} login nosuperuser nobypassrls password '${password}'`,
  );
  const database = await master.query("select 1 from pg_database where datname = $1", [DATABASE]);
  if (!database.rowCount) await master.query(`create database ${DATABASE}`);
  await master.query(`revoke all on database ${DATABASE} from public`);
  await master.query(`grant connect, temporary, create on database ${DATABASE} to ${ROLE}`);
  // Our own database: by default any role may connect to any database, eve's included.
  await master.query(
    "do $$ begin execute format('revoke all on database %I from public', current_database()); end $$",
  );
  await master.query("revoke all on schema public from public");
  await master.end();

  // eve creates its own schemas (workflow, graphile_worker) and tables in public.
  const world = await connect(DATABASE);
  await world.query("revoke all on schema public from public");
  await world.query(`grant usage, create on schema public to ${ROLE}`);
  await world.end();

  console.log(`${ROLE} and ${DATABASE} are ready`);
}

if (import.meta.main) await main();
