import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { personFor } from "#lib/auth-person.ts";
import { eventId, type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const BUS = "arn:aws:events:ap-south-1:000000000000:event-busv2/oryxa-hub-dev/EXAMPLE123";

describe("the rows a first sign-in creates publish their events", needsDatabase, () => {
  let db: HubDatabase;
  let dir: string;
  before(async () => {
    db = await freshHubDatabase();
    // The local log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "hub-row-events-"));
    process.chdir(dir);
  });
  after(async () => {
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 }));

  const read = (): HubEvent[] => {
    try {
      return readFileSync(LOCAL_LOG, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  // Sign-in does not wait for its events: read once `n` have arrived and nothing more follows.
  async function published(n: number): Promise<HubEvent[]> {
    for (let i = 0; i < 100 && read().length < n; i++) await sleep(20);
    await sleep(200);
    return read();
  }
  const agentOf = async (personId: string) =>
    (await db.superuser<{ id: string }>(`select id from agent where person_id = '${personId}'`))[0]
      ?.id as string;

  test("a first sign-up publishes org.created, person.created and agent.created, in order", async () => {
    const person = await personFor("org_01FIRST", "user_01FIRST", "Acme Corporation");
    const agent = await agentOf(person.personId);
    const events = await published(3);
    const who = { version: 1, org: person.orgId, person: person.personId };
    assert.deepEqual(
      events.map(({ time, ...rest }) => rest),
      [
        { ...who, id: eventId("org.created", person.orgId), type: "org.created", data: {} },
        {
          ...who,
          id: eventId("person.created", person.personId),
          type: "person.created",
          data: { via: "workos" },
        },
        {
          ...who,
          agent,
          id: eventId("agent.created", agent),
          type: "agent.created",
          data: { kind: "main" },
        },
      ],
    );
    assert.ok(!JSON.stringify(events).includes("Acme"), "never the organization's name");

    // Signing in again changes no rows, so it publishes nothing.
    await personFor("org_01FIRST", "user_01FIRST");
    assert.equal((await published(4)).length, 3);
  });

  test("the next person in an organization publishes their own person and agent, not the org", async () => {
    await personFor("org_01TEAM", "user_01OWNER");
    await published(3);
    const member = await personFor("org_01TEAM", "user_01MEMBER");
    const events = (await published(5)).slice(3);
    assert.deepEqual(
      events.map((e) => [e.type, e.person]),
      [
        ["person.created", member.personId],
        ["agent.created", member.personId],
      ],
    );
  });

  test("only the request that wins a race publishes: each row's event once", async () => {
    const users = ["user_01X", "user_01Y", "user_01X", "user_01Y", "user_01X", "user_01Y"];
    const results = await Promise.all(users.map((user) => personFor("org_01RACE", user)));
    const people = [...new Set(results.map((r) => r.personId))].sort();
    assert.equal(people.length, 2);
    const events = await published(5);
    assert.deepEqual(events.map((e) => e.type).sort(), [
      "agent.created",
      "agent.created",
      "org.created",
      "person.created",
      "person.created",
    ]);
    assert.equal(new Set(events.map((e) => e.id)).size, 5, "no event twice");
    const created = events.filter((e) => e.type === "person.created").map((e) => e.person);
    assert.deepEqual(created.sort(), people);
  });

  test("a slow or failing bus never delays or fails sign-in", async (t) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = 0;
    const bus = createServer(async (req, res) => {
      reached++;
      req.resume();
      await held;
      res.writeHead(500).end();
    });
    await new Promise<void>((resolve) => bus.listen(0, "127.0.0.1", resolve));
    t.after(() => {
      bus.closeAllConnections();
      bus.close();
      for (const key of ["HUB_EVENT_BUS_ARN", "AWS_ENDPOINT_URL_EVENTBRIDGEV2"]) {
        delete process.env[key];
      }
    });
    Object.assign(process.env, {
      HUB_EVENT_BUS_ARN: BUS,
      AWS_ENDPOINT_URL_EVENTBRIDGEV2: `http://127.0.0.1:${(bus.address() as { port: number }).port}`,
      AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
    });
    const log = mock.method(console, "error", () => {});

    // The bus holds every request: sign-in returns while the first event is still in flight.
    const person = await personFor("org_01SLOW", "user_01SLOW");
    assert.equal(person.role, "owner");
    for (let i = 0; i < 100 && reached === 0; i++) await sleep(20);
    assert.equal(reached, 1, "the first event reached the bus after sign-in had returned");

    // Then the bus fails: each event is logged as not published, and nothing throws.
    release();
    for (let i = 0; i < 250 && log.mock.callCount() < 3; i++) await sleep(20);
    assert.deepEqual(
      log.mock.calls.map((call) => (call.arguments[1] as { type: string }).type),
      ["org.created", "person.created", "agent.created"],
    );
    assert.equal(read().length, 0, "the bus, not the local log");
  });
});
