// The event subscribers (docs/schema.md, section 5): `usage` writes each turn, however it ended, to
// usage_ledger, and `audit` writes every event to audit_log. Both connect as hub_events, which may
// only insert into those two tables, and an event id a table already holds writes nothing.
//
//   node scripts/subscribers.ts         each reads its own queue (the events task, in AWS)
//   node scripts/subscribers.ts local   both read .eve/events.jsonl as `eve dev` writes it
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import * as z from "zod";
import { HubEvent, LOCAL_LOG } from "#lib/events.ts";

/** Each subscriber, and the setting that names its queue. */
export const SUBSCRIBERS = { usage: "HUB_USAGE_QUEUE_URL", audit: "HUB_AUDIT_QUEUE_URL" } as const;
export type Subscriber = keyof typeof SUBSCRIBERS;

/** An event no retry can write: malformed, or about no one. Its message names fields, never values. */
export class Refused extends Error {
  name = "Refused";
}

// hub_events may not read either table back, so the event id's primary key turns a repeat away.
const USAGE = `insert into usage_ledger (event_id, occurred_at, org_id, person_id, agent_id,
    session_id, turn_id, body, model, input_tokens, output_tokens, cached_tokens, cache_write_tokens)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) on conflict do nothing`;
const AUDIT = `insert into audit_log (event_id, occurred_at, org_id, person_id, agent_id, session_id,
    turn_id, type, data)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing`;

/**
 * Writes one event's row for one subscriber: `written` for a new row, `repeat` for an event id the
 * table already holds, `ignored` for a type the subscriber does not take. Throws Refused for an
 * event no retry can write.
 */
export async function handle(
  subscriber: Subscriber,
  db: pg.Pool,
  input: unknown,
): Promise<"written" | "repeat" | "ignored"> {
  // The same schema `publish` holds events to: ids, numbers and fixed names, nothing else.
  const checked = HubEvent.safeParse(input);
  if (!checked.success) {
    const fields = checked.error.issues.map((issue) => issue.path.join(".") || "event");
    throw new Refused(`malformed: ${[...new Set(fields)].join(", ")}`);
  }
  const event = checked.data;
  const about = [event.id, event.time, event.org, event.person, event.agent ?? null];
  if (subscriber === "audit") {
    need(event, ["org"]);
    const { rowCount } = await db.query(AUDIT, [
      ...about,
      event.session ?? null,
      event.turn ?? null,
      event.type,
      event.data,
    ]);
    return rowCount ? "written" : "repeat";
  }
  if (!isTurn(event)) return "ignored";
  const { data } = event;
  // A failed turn of a hub before ORY-417 does not say what it used.
  if (!("body" in data)) return "ignored";
  need(event, ["org", "person", "session", "turn"]);
  const { rowCount } = await db.query(USAGE, [
    ...about,
    event.session,
    event.turn,
    data.body,
    data.model ?? null,
    data.input_tokens,
    data.output_tokens,
    data.cached_tokens,
    data.cache_write_tokens,
  ]);
  return rowCount ? "written" : "repeat";
}

type Turn = Extract<HubEvent, { type: `turn.${string}` }>;
const isTurn = (event: HubEvent): event is Turn => event.type.startsWith("turn.");

// Both tables are kept by organization; only `eve dev`'s stand-in caller acts for no one.
function need(event: HubEvent, fields: readonly ("org" | "person" | "session" | "turn")[]) {
  const missing = fields.filter((field) => !event[field]);
  if (missing.length) throw new Refused(`missing: ${missing.join(", ")}`);
}

/** The event's id, for a log line, when it is one; never anything else from the event. */
const idOf = (input: unknown) => z.object({ id: z.uuid() }).safeParse(input).data?.id ?? "(no id)";

const errorName = (error: unknown) =>
  error instanceof Error
    ? [error.name, (error as { code?: string }).code].filter(Boolean)
    : typeof error;

/**
 * Hands every whole line of the local log after `from` to both subscribers, and returns where it
 * stopped: a line still being written waits for the next call. A refused event is logged and passed.
 */
export async function drainLog(db: pg.Pool, from: number): Promise<number> {
  const text = await readFile(LOCAL_LOG, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  // A log shorter than before was cleared: read it from the top.
  const start = text.length < from ? 0 : from;
  const end = text.lastIndexOf("\n") + 1;
  for (const line of text.slice(start, end).split("\n")) {
    if (!line) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {}
    const outcomes: string[] = [];
    for (const subscriber of Object.keys(SUBSCRIBERS) as Subscriber[]) {
      try {
        outcomes.push(`${subscriber} ${await handle(subscriber, db, event)}`);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        outcomes.push(`${subscriber} refused (${error.message})`);
      }
    }
    console.log(idOf(event), outcomes.join(", "));
  }
  return end;
}

async function runLocal(db: pg.Pool): Promise<never> {
  console.log(`reading ${LOCAL_LOG}; stop with Ctrl-C`);
  // ponytail: rereads the whole log each second, which a developer's log is small enough for.
  for (let from = 0; ; await sleep(1000)) from = await drainLog(db, from);
}

/**
 * The hub's event in a queue message: EventBridge's envelope holds it as `detail`.
 *
 * ponytail: that shape is the one docs/schema.md gives, not yet seen from a real bus (ORY-365). A
 * wrong guess is refused, so it lands in the dead-letter queue and raises the alarm, never a row.
 */
function detail(body: string | undefined): unknown {
  try {
    return JSON.parse(body ?? "").detail;
  } catch {
    return undefined;
  }
}

async function runQueues(db: pg.Pool): Promise<void> {
  const queues = (Object.keys(SUBSCRIBERS) as Subscriber[]).map((subscriber) => {
    const url = process.env[SUBSCRIBERS[subscriber]];
    if (!url) throw new Error(`${SUBSCRIBERS[subscriber]} is not set`);
    return [subscriber, url] as const;
  });
  const { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } = await import(
    "@aws-sdk/client-sqs"
  );
  const sqs = new SQSClient({});
  // ECS's word to stop. The wait for an event is left to end by itself, within 20 of the 30 seconds
  // ECS gives: an event SQS hands to a wait cut short would be held back from everyone.
  let stopping = false;
  process.once("SIGTERM", () => {
    stopping = true;
  });
  // Any failure to reach SQS ends the process, and ECS starts a new one.
  await Promise.all(
    queues.map(async ([subscriber, queue]) => {
      while (!stopping) {
        // One at a time, so a failing event is retried alone and never takes the next events of
        // its group (FIFO: the same person) to the dead-letter queue with it.
        const { Messages = [] } = await sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: queue,
            MaxNumberOfMessages: 1,
            WaitTimeSeconds: 20,
          }),
        );
        for (const message of Messages) {
          const event = detail(message.Body);
          try {
            const outcome = await handle(subscriber, db, event);
            await sqs.send(
              new DeleteMessageCommand({ QueueUrl: queue, ReceiptHandle: message.ReceiptHandle }),
            );
            console.log("event handled", { subscriber, id: idOf(event), outcome });
          } catch (error) {
            // Left on the queue: it comes back after its visibility timeout, and its fifth failure
            // moves it to the dead-letter queue, whose alarm calls the owner. Ids and names only.
            console.error("event not handled", {
              subscriber,
              id: idOf(event),
              message: message.MessageId,
              error: errorName(error),
              reason: error instanceof Refused ? error.message : undefined,
            });
          }
        }
      }
    }),
  );
}

if (import.meta.main) {
  const url = process.env.EVENTS_DATABASE_URL;
  if (!url) throw new Error("EVENTS_DATABASE_URL is not set");
  const db = new pg.Pool({ connectionString: url, max: 2 });
  // An idle connection the server drops is discarded; unheard, it would crash the process.
  db.on("error", (error) => console.error("events database: idle connection lost:", error.name));
  await (process.argv[2] === "local" ? runLocal(db) : runQueues(db));
  await db.end();
}
