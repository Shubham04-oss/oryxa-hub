// Run as the master user (hub_migrate) by the migrate task, after db-bootstrap.ts: applies
// db/migrations/*.sql to the hub database in name order, each once. Safe to rerun.
import { readdirSync, readFileSync } from "node:fs";
import type pg from "pg";
import { connect } from "./db-bootstrap.ts";

const MIGRATIONS = new URL("../db/migrations/", import.meta.url);
const LOCK = "hashtext('schema_migrations')";

/** Applies every migration not yet recorded in schema_migrations; returns the names it applied. */
export async function migrate(client: pg.Client): Promise<string[]> {
  // One runner at a time: a second waits here, then finds the work done.
  await client.query(`select pg_advisory_lock(${LOCK})`);
  try {
    await client.query(
      "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const done = new Set(
      (await client.query<{ name: string }>("select name from schema_migrations")).rows.map(
        (row) => row.name,
      ),
    );
    const applied: string[] = [];
    for (const name of readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      if (done.has(name)) continue;
      // A file applies whole, with its record, or not at all.
      await client.query("begin");
      try {
        await client.query(readFileSync(new URL(name, MIGRATIONS), "utf8"));
        await client.query("insert into schema_migrations (name) values ($1)", [name]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw new Error(`${name} failed`, { cause: error });
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await client.query(`select pg_advisory_unlock(${LOCK})`);
  }
}

if (import.meta.main) {
  const client = await connect(process.env.PGDATABASE);
  const applied = await migrate(client);
  await client.end();
  console.log(applied.length ? `applied ${applied.join(", ")}` : "the hub's schema is up to date");
}
