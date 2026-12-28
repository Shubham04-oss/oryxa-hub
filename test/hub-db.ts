// A fresh hub database on a real PostgreSQL, made the way production makes it: a non-superuser
// hub_migrate runs scripts/db-bootstrap.ts and scripts/db-migrate.ts against a database it owns.
import pg from "pg";
import { bootstrap, type ROLES } from "../scripts/db-bootstrap.ts";
import { migrate } from "../scripts/db-migrate.ts";

/** A superuser URL to a scratch PostgreSQL 18; CI sets it (.github/workflows/ci.yml). */
const ADMIN_URL = process.env.HUB_TEST_DATABASE_URL;
// CI must run these tests; only a machine without PostgreSQL may skip them, and says why.
if (!ADMIN_URL && process.env.CI) throw new Error("HUB_TEST_DATABASE_URL is not set");
export const needsDatabase = ADMIN_URL
  ? {}
  : { skip: "set HUB_TEST_DATABASE_URL to a PostgreSQL 18 superuser URL" };

// Test-only, the same for every role and every test file: roles belong to the whole cluster, so
// a second file's bootstrap must not change a password the first is using.
const PASSWORD = "7e57".repeat(8);

export type HubDatabase = {
  name: string;
  url: (role: "hub_migrate" | keyof typeof ROLES) => string;
  migrator: pg.Client;
  /** Reads past row-level security, to count what was really written. */
  superuser: <Row extends pg.QueryResultRow>(sql: string) => Promise<Row[]>;
  drop: () => Promise<void>;
};

// Held on the admin database, so every test file's bootstrap waits on the same lock.
const BOOTSTRAP_LOCK = 7357;

/** Runs the bootstrap again under the lock: it resets passwords on roles every test file shares. */
export async function rebootstrap(): Promise<void> {
  const admin = new pg.Client(ADMIN_URL);
  await admin.connect();
  await admin.query("select pg_advisory_lock($1)", [BOOTSTRAP_LOCK]);
  try {
    await bootstrap();
  } finally {
    await admin.query("select pg_advisory_unlock($1)", [BOOTSTRAP_LOCK]);
    await admin.end();
  }
}

export async function freshHubDatabase(): Promise<HubDatabase> {
  const admin = new pg.Client(ADMIN_URL);
  await admin.connect();
  const { hostname, port } = new URL(ADMIN_URL as string);
  const name = `hub_test_${process.pid}_${Date.now()}`;
  const url: HubDatabase["url"] = (role) =>
    `postgres://${role}:${PASSWORD}@${hostname}:${port || 5432}/${name}`;

  // Test files run in parallel, and roles are shared: one bootstrap at a time.
  await admin.query("select pg_advisory_lock($1)", [BOOTSTRAP_LOCK]);
  try {
    const exists = await admin.query("select 1 from pg_roles where rolname = 'hub_migrate'");
    // As on RDS: the master user creates roles and databases, and is not a superuser.
    if (!exists.rowCount) {
      await admin.query(`create role hub_migrate login createrole createdb password '${PASSWORD}'`);
    }
    await admin.query(`create database ${name} owner hub_migrate`);
    Object.assign(process.env, {
      PGHOST: hostname,
      PGPORT: port || "5432",
      PGUSER: "hub_migrate",
      PGPASSWORD: PASSWORD,
      PGDATABASE: name,
      PGSSLMODE: "disable",
      EVE_DATABASE_URL: url("hub_eve"),
      HUB_DATABASE_URL: url("hub_app"),
      EVENTS_DATABASE_URL: url("hub_events"),
    });
    await bootstrap();
  } finally {
    await admin.query("select pg_advisory_unlock($1)", [BOOTSTRAP_LOCK]);
  }

  const migrator = new pg.Client(url("hub_migrate"));
  await migrator.connect();
  await migrate(migrator);
  return {
    name,
    url,
    migrator,
    async superuser(sql) {
      const superuserUrl = new URL(ADMIN_URL as string);
      superuserUrl.pathname = `/${name}`;
      return as(superuserUrl.href, async (client) => (await client.query(sql)).rows);
    },
    async drop() {
      await migrator.end();
      await admin.query(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}

/** A pool as the subscribers connect in AWS: hub_events, which may only insert. */
export function eventsPool(db: HubDatabase): pg.Pool {
  const pool = new pg.Pool({ connectionString: db.url("hub_events"), max: 2 });
  // Its end does not wait for connections to close, so `drop` may cut one off after the last test.
  pool.on("error", () => {});
  return pool;
}

/** A connection as one role, closed after `work`. */
export async function as<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(url);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
