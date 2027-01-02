// Not the global ones, which a test may stop.
import { clearTimeout, setTimeout } from "node:timers";
import type pg from "pg";
import { requireEnv } from "#lib/env.ts";

/**
 * Who a transaction acts for. Row-level security shows only this organization's rows, and of a
 * person's own rows (profile, agents, schedules) only this person's. Null means nobody: no row of
 * those tables is visible. Both ids come from verified session auth, never from the model.
 */
export type Scope = { orgId: string | null; personId: string | null };

/** Runs one statement inside the transaction and returns its rows. Values go as parameters. */
export type Query = <Row extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  values?: readonly unknown[],
) => Promise<Row[]>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Statements that would end the transaction or change who it acts for. A guard against mistakes in
// our own SQL; the model never writes SQL.
const SCOPE_BREAKING =
  /^\s*(begin|start|commit|end|rollback|abort|savepoint|release|prepare|set|reset|discard|do|call)\b|set_config/i;
const COMMENTS = /--[^\n]*|\/\*[\s\S]*?\*\//g;

let pool: Promise<pg.Pool> | undefined;

function connection(): Promise<pg.Pool> {
  pool ??= import("pg").then(({ default: pg }) => {
    // allowExitOnIdle: an idle pool never keeps a script or test process alive.
    const created = new pg.Pool({
      connectionString: requireEnv("HUB_DATABASE_URL"),
      max: 10,
      // With every connection at work a request fails in the end, rather than wait for ever.
      connectionTimeoutMillis: 30_000,
      allowExitOnIdle: true,
    });
    // An idle connection the server drops (a restart, a failover) is discarded; unheard, it would
    // crash the process.
    created.on("error", (error) => console.error("hub database: idle connection lost:", error));
    // The same for one at work, which the pool does not listen to: its statements fail by themselves.
    created.on("connect", (client) => client.on("error", () => {}));
    return created;
  });
  return pool;
}

/** Extended protocol, even with no values: the server refuses a second statement in the text. */
function oneStatement(text: string, values: readonly unknown[]): pg.QueryConfig {
  if (SCOPE_BREAKING.test(text.replace(COMMENTS, " "))) {
    throw new Error("a query may not end its transaction or change who it acts for");
  }
  return { text, values: [...values], queryMode: "extended" } as pg.QueryConfig;
}

/** How long one of the hub's own statements, which are all small, may wait for a connection, and then for its answer. */
const ANSWER_MS = 5_000;
/**
 * One statement on what is the hub's own and nobody's (`hub_process`, `hub_lease`), in one round trip where
 * `transaction` takes four. It acts for nobody, so row-level security shows it no row of a person's. Throws when
 * the database says nothing for too long: what waits for a lease would else hang with it.
 */
export const hubQuery: Query = async (text, values = []) => {
  const statement = { ...oneStatement(text, values), query_timeout: ANSWER_MS };
  const asked = (await connection()).connect();
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(reject, ANSWER_MS, new Error("timeout: no connection to the database"));
  });
  const client = await Promise.race([asked, limit])
    .catch((error) => {
      // One that comes after all goes back unused: a lease that nobody waits for would be taken.
      asked.then(
        (late) => late.release(),
        () => {},
      );
      throw error;
    })
    .finally(() => clearTimeout(timer));
  let broken = true;
  try {
    const { rows } = await client.query(statement);
    broken = false;
    return rows;
  } finally {
    client.release(broken);
  }
};

/** Optional per-transaction guards; never carried over onto the pooled connection. */
export type TransactionOptions = {
  /** Transaction-local Postgres `lock_timeout` in milliseconds. */
  lockTimeoutMs?: number;
  /** Of those with the same word one runs at a time. */
  alone?: string;
};

/**
 * The only way to query what is an organization's or a person's: one transaction that first sets who it acts
 * for. The pool is never exported, and `query` refuses to run once the transaction has ended.
 */
export async function transaction<T>(
  scope: Scope,
  work: (query: Query) => Promise<T>,
  { lockTimeoutMs, alone }: TransactionOptions = {},
): Promise<T> {
  for (const id of [scope.orgId, scope.personId]) {
    if (id !== null && !UUID.test(id)) throw new Error("a scope id must be a lowercase uuid");
  }
  if (lockTimeoutMs !== undefined && (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0)) {
    throw new Error("lockTimeoutMs must be a positive integer");
  }
  const client = await (await connection()).connect();
  let open = true;
  let broken = false;
  const query: Query = async (text, values = []) => {
    if (!open) throw new Error("this transaction has ended");
    return (await client.query(oneStatement(text, values))).rows;
  };
  try {
    await client.query("begin");
    // Local to this transaction: the pooled connection forgets it at commit or rollback.
    const first = ["set_config('app.org_id', $1, true)", "set_config('app.person_id', $2, true)"];
    const values = [scope.orgId ?? "", scope.personId ?? ""];
    if (lockTimeoutMs !== undefined)
      first.push(`set_config('lock_timeout', $${values.push(`${lockTimeoutMs}ms`)}, true)`);
    // Here and never in a statement of `work`, which would see what was there before it waited for the lock.
    if (alone !== undefined)
      first.push(`pg_advisory_xact_lock(hashtextextended($${values.push(alone)}, 0))`);
    await client.query(`select ${first.join(", ")}`, values);
    const result = await work(query);
    await client.query("commit");
    return result;
  } catch (error) {
    // A connection that cannot roll back is dropped, never reused.
    broken = await client.query("rollback").then(
      () => false,
      () => true,
    );
    throw error;
  } finally {
    open = false;
    client.release(broken);
  }
}
