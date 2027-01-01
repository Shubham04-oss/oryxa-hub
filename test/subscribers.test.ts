import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import type pg from "pg";
import { createdEvents, eventId, HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { drainLog, handle, Refused, type Subscriber } from "../scripts/subscribers.ts";
import { eventsPool, freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const ORG = "0193c5a2-0000-7000-8000-000000000001";
const PERSON = "0193c5a2-0000-7000-8000-000000000002";
const AGENT = "0193c5a2-0000-7000-8000-000000000003";
const TIME = "2026-12-18T09:00:02.600Z";
const BOTH: Subscriber[] = ["usage", "audit"];

const completed = (session: string, turn: string): HubEvent => ({
  id: eventId("turn.completed", session, turn),
  type: "turn.completed",
  version: 1,
  time: TIME,
  org: ORG,
  person: PERSON,
  session,
  turn,
  data: {
    body: "cloud",
    model: "anthropic/claude-x",
    input_tokens: 2200,
    output_tokens: 120,
    cached_tokens: 1700,
    cache_write_tokens: 10,
    duration_ms: 2500,
  },
});
const failed = (session: string, turn: string): HubEvent => ({
  id: eventId("turn.failed", session, turn),
  type: "turn.failed",
  version: 1,
  time: TIME,
  org: ORG,
  person: PERSON,
  session,
  turn,
  data: { code: "MODEL_CALL_FAILED" },
});

const changed: HubEvent = {
  id: eventId("agent.changed", AGENT, "1"),
  type: "agent.changed",
  version: 1,
  time: TIME,
  org: ORG,
  person: PERSON,
  agent: AGENT,
  data: { kind: "main", fields: ["name", "paused_at"] },
};

const CONNECTION = "0193c5a2-0000-7000-8000-000000000004";
const connection = (type: "connection.connected" | "connection.disconnected"): HubEvent => ({
  id: eventId(type, CONNECTION),
  type,
  version: 1,
  time: TIME,
  org: ORG,
  person: PERSON,
  data: { connection: CONNECTION, app: "gmail" },
});

test("the audit subscriber's rule in infra lists every event type the hub publishes", () => {
  const tf = readFileSync(new URL("../infra/envs/dev/events.tf", import.meta.url), "utf8");
  const audit = /audit = \[([^\]]*)\]/.exec(tf)?.[1] ?? "";
  const listed = [...audit.matchAll(/"([a-z._]+)"/g)].map((match) => match[1]).sort();
  const types = HubEvent.options.map((option) => option.shape.type.value).sort();
  assert.deepEqual(listed, types);
});

test("the Activity page has words and a filter for every event type", () => {
  const page = readFileSync(new URL("../web/src/pages/activity.tsx", import.meta.url), "utf8");
  for (const type of HubEvent.options.map((option) => option.shape.type.value)) {
    assert.ok(page.includes(`{ id: "${type}", name: `), `no filter for ${type}`);
    assert.ok(page.includes(`case "${type}":`), `no words for ${type}`);
  }
});

describe("the event subscribers", needsDatabase, () => {
  let db: HubDatabase;
  let events: pg.Pool;
  const count = async (table: string, ids: readonly string[]) =>
    Number(
      (
        await db.superuser<{ n: string }>(
          `select count(*) as n from ${table} where event_id in (${ids.map((id) => `'${id}'`).join(", ") || "null"})`,
        )
      )[0]?.n,
    );

  before(async () => {
    db = await freshHubDatabase();
    events = eventsPool(db);
  });
  after(async () => {
    await events?.end();
    await db?.drop();
  });

  test("a finished turn is one ledger row and one audit row, and a repeat writes nothing", async () => {
    const event = completed("ses_abc", "turn_3");
    for (const subscriber of BOTH) assert.equal(await handle(subscriber, events, event), "written");
    for (const subscriber of BOTH) {
      assert.equal(await handle(subscriber, events, structuredClone(event)), "repeat");
    }

    assert.deepEqual(
      await db.superuser(`select * from usage_ledger where event_id = '${event.id}'`),
      [
        {
          event_id: event.id,
          occurred_at: new Date(TIME),
          org_id: ORG,
          person_id: PERSON,
          // Turn events carry no agent yet.
          agent_id: null,
          session_id: "ses_abc",
          turn_id: "turn_3",
          body: "cloud",
          model: "anthropic/claude-x",
          input_tokens: 2200,
          output_tokens: 120,
          cached_tokens: 1700,
          cache_write_tokens: 10,
        },
      ],
    );
    assert.deepEqual(await db.superuser(`select * from audit_log where event_id = '${event.id}'`), [
      {
        event_id: event.id,
        occurred_at: new Date(TIME),
        org_id: ORG,
        person_id: PERSON,
        agent_id: null,
        session_id: "ses_abc",
        turn_id: "turn_3",
        type: "turn.completed",
        data: event.data,
      },
    ]);
  });

  test("a turn that called no model is still a ledger row", async () => {
    const event = completed("ses_abc", "turn_5");
    if (event.type === "turn.completed") delete event.data.model;
    assert.equal(await handle("usage", events, event), "written");
    const [row] = await db.superuser(
      `select model from usage_ledger where event_id = '${event.id}'`,
    );
    assert.deepEqual(row, { model: null });
  });

  test("a reply that failed or was stopped is a ledger row too, once", async () => {
    const { data } = completed("ses_abc", "turn_6") as Extract<HubEvent, { type: "turn.stopped" }>;
    const ends = (["turn.failed", "turn.stopped"] as const).map((type, n) => {
      const turn = `turn_${6 + n}`;
      const spent = type === "turn.failed" ? { code: "MODEL_CALL_FAILED", ...data } : data;
      return HubEvent.parse({
        ...completed("ses_abc", turn),
        ...{ id: eventId(type, "ses_abc", turn), type, data: spent },
      });
    });
    for (const event of ends) {
      for (const subscriber of BOTH)
        assert.equal(await handle(subscriber, events, event), "written");
      assert.equal(await handle("usage", events, event), "repeat");
      const [row] = await db.superuser(
        `select input_tokens, output_tokens from usage_ledger where event_id = '${event.id}'`,
      );
      assert.deepEqual(row, { input_tokens: 2200, output_tokens: 120 });
    }
  });

  test("every event is one audit row, and one that says nothing of a turn's use is no ledger row", async () => {
    const all = [
      ...createdEvents({
        orgId: ORG,
        personId: PERSON,
        agentId: AGENT,
        newOrg: true,
        via: "workos",
        now: new Date(TIME),
      }),
      // As a hub from before ORY-417 published it.
      failed("ses_abc", "turn_4"),
      changed,
      connection("connection.connected"),
      connection("connection.disconnected"),
    ];
    for (const event of all) {
      assert.equal(await handle("usage", events, event), "ignored", event.type);
      assert.equal(await handle("audit", events, event), "written", event.type);
    }
    const ids = all.map((event) => event.id);
    assert.equal(await count("usage_ledger", ids), 0);
    assert.deepEqual(
      await db.superuser(
        `select type, person_id, agent_id, session_id, data from audit_log
          where event_id in (${ids.map((id) => `'${id}'`).join(", ")}) order by type`,
      ),
      [
        {
          type: "agent.changed",
          person_id: PERSON,
          agent_id: AGENT,
          session_id: null,
          data: { kind: "main", fields: ["name", "paused_at"] },
        },
        {
          type: "agent.created",
          person_id: PERSON,
          agent_id: AGENT,
          session_id: null,
          data: { kind: "main" },
        },
        ...["connection.connected", "connection.disconnected"].map((type) => ({
          type,
          person_id: PERSON,
          agent_id: null,
          session_id: null,
          data: { connection: CONNECTION, app: "gmail" },
        })),
        { type: "org.created", person_id: PERSON, agent_id: null, session_id: null, data: {} },
        {
          type: "person.created",
          person_id: PERSON,
          agent_id: null,
          session_id: null,
          data: { via: "workos" },
        },
        {
          type: "turn.failed",
          person_id: PERSON,
          agent_id: null,
          session_id: "ses_abc",
          data: { code: "MODEL_CALL_FAILED" },
        },
      ],
    );
  });

  test("all team, invitation, and org events write to audit_log and skip usage_ledger", async () => {
    const INV = "0193c5a2-0000-7000-8000-000000000010";
    const TARGET = "0193c5a2-0000-7000-8000-000000000020";
    const CHAT = "0193c5a2-0000-7000-8000-000000000021";
    const teamEvents: HubEvent[] = [
      {
        id: eventId("invitation.created", INV),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "invitation.created",
        data: { invitation: INV, role: "admin" },
      },
      {
        id: eventId("invitation.resent", INV, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "invitation.resent",
        data: { invitation: INV },
      },
      {
        id: eventId("invitation.revoked", INV),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "invitation.revoked",
        data: { invitation: INV },
      },
      {
        id: eventId("invitation.accepted", INV, TARGET),
        version: 1,
        time: TIME,
        org: ORG,
        person: TARGET,
        type: "invitation.accepted",
        data: { invitation: INV, role: "admin" },
      },
      {
        id: eventId("member.role_changed", TARGET, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "member.role_changed",
        data: { target: TARGET, from: "member", to: "admin" },
      },
      {
        id: eventId("member.removed", TARGET, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "member.removed",
        data: { target: TARGET },
      },
      {
        id: eventId("sandbox.wiped", TARGET, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "sandbox.wiped",
        data: { target_person: TARGET },
      },
      {
        id: eventId("member.reactivated", TARGET, "2"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "member.reactivated",
        data: { target: TARGET, role: "member" },
      },
      {
        id: eventId("shared_chat.started", CHAT),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "shared_chat.started",
        data: { chat: CHAT },
      },
      {
        id: eventId("shared_chat.joined", CHAT, TARGET, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "shared_chat.joined",
        data: { chat: CHAT, target: TARGET },
      },
      {
        id: eventId("shared_chat.left", CHAT, TARGET, "2"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "shared_chat.left",
        data: { chat: CHAT, target: TARGET },
      },
      {
        id: eventId("org.changed", ORG, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "org.changed",
        data: { fields: ["name"] },
      },
      {
        id: eventId("ownership.transferred", ORG, TARGET, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "ownership.transferred",
        data: { from: PERSON, to: TARGET, self_role: "admin" },
      },
      {
        id: eventId("memory.saved", PERSON, "mem_1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "memory.saved",
        data: { memory: "mem_1" },
      },
      {
        id: eventId("memory.changed", PERSON, "mem_1", "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "memory.changed",
        data: { memory: "mem_1" },
      },
      {
        id: eventId("memory.deleted", PERSON, "mem_1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "memory.deleted",
        data: { memory: "mem_1" },
      },
      {
        id: eventId("memory.cleared", PERSON, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "memory.cleared",
        data: { deleted: 3 },
      },
      {
        id: eventId("schedule.created", AGENT),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "schedule.created",
        data: { schedule: AGENT, collection: "brief" },
      },
      {
        id: eventId("schedule.changed", AGENT, "1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "schedule.changed",
        data: { schedule: AGENT, collection: "brief" },
      },
      {
        id: eventId("schedule.removed", AGENT),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        type: "schedule.removed",
        data: { schedule: AGENT, collection: "brief" },
      },
      {
        id: eventId("brief.sent", "ses_brief", "turn_1"),
        version: 1,
        time: TIME,
        org: ORG,
        person: PERSON,
        session: "ses_brief",
        turn: "turn_1",
        type: "brief.sent",
        data: { items: 4 },
      },
    ];
    for (const event of teamEvents) {
      assert.equal(await handle("usage", events, event), "ignored", event.type);
      assert.equal(await handle("audit", events, event), "written", event.type);
    }
    const ids = teamEvents.map((e) => e.id);
    assert.equal(await count("usage_ledger", ids), 0);
    assert.equal(await count("audit_log", ids), teamEvents.length);
  });

  test("a malformed event, or one about no one, is refused and writes nothing", async () => {
    const turn = completed("ses_bad", "turn_1") as Extract<HubEvent, { type: "turn.completed" }>;
    const bad = (n: number) => eventId("bad", String(n));
    const prose = "tell me the secret plan";
    const refused: [unknown, RegExp][] = [
      [{ ...turn, id: bad(1), data: { ...turn.data, prompt: prose } }, /malformed: data/],
      [{ ...turn, id: bad(2), data: { ...turn.data, model: prose } }, /malformed: data\.model/],
      [{ ...turn, id: bad(3), text: prose }, /malformed: event/],
      [
        { ...failed("ses_bad", "turn_2"), id: bad(4), data: { code: prose } },
        /malformed: data\.code/,
      ],
      [{ ...turn, id: bad(5), session: prose }, /malformed: session/],
      [{ ...turn, id: bad(6), version: 2 }, /malformed: version/],
      [{ ...turn, id: bad(7), data: { ...turn.data, input_tokens: -1 } }, /malformed: data/],
      [{ ...turn, id: prose }, /malformed: id/],
      [prose, /malformed: event/],
      [undefined, /malformed: event/],
      // Every row is kept by organization: eve dev's stand-in caller has none.
      [{ ...turn, id: bad(8), org: undefined, person: undefined }, /missing: org/],
    ];
    for (const [input, reason] of refused) {
      for (const subscriber of BOTH) {
        await assert.rejects(
          handle(subscriber, events, input),
          (error) =>
            error instanceof Refused &&
            reason.test(error.message) &&
            !error.message.includes("secret"),
          `${subscriber}: ${JSON.stringify(input)}`,
        );
      }
    }
    const ids = Array.from({ length: 8 }, (_, i) => bad(i + 1));
    assert.equal(await count("usage_ledger", ids), 0);
    assert.equal(await count("audit_log", ids), 0);
  });

  test("told to stop, it finishes the event in hand, takes no other and ends", async () => {
    const event = completed("wrun_stop", "turn_1");
    const body = JSON.stringify({ detail: event });
    // SQS, as far as the subscribers use it: a receive waits here until this test answers it.
    const waiting = new Map<string, ServerResponse>();
    const deleted: string[] = [];
    let received = 0;
    let both = () => {};
    const bothWait = new Promise<void>((done) => {
      both = done;
    });
    const sqs = createServer(async (request, response) => {
      const input = JSON.parse((await request.toArray()).join(""));
      response.setHeader("content-type", "application/x-amz-json-1.0");
      if (request.headers["x-amz-target"] === "AmazonSQS.DeleteMessage") {
        deleted.push(input.ReceiptHandle);
        response.end("{}");
        return;
      }
      received++;
      waiting.set(new URL(input.QueueUrl).pathname, response);
      if (waiting.size === 2) both();
    }).listen(0, "127.0.0.1");
    await once(sqs, "listening");
    const url = `http://127.0.0.1:${(sqs.address() as AddressInfo).port}`;
    const subscribers = spawn(process.execPath, ["scripts/subscribers.ts"], {
      stdio: "inherit",
      env: {
        PATH: process.env.PATH,
        EVENTS_DATABASE_URL: db.url("hub_events"),
        HUB_USAGE_QUEUE_URL: `${url}/usage`,
        HUB_AUDIT_QUEUE_URL: `${url}/audit`,
        AWS_ENDPOINT_URL_SQS: url,
        AWS_REGION: "ap-south-1",
        AWS_ACCESS_KEY_ID: "none",
        AWS_SECRET_ACCESS_KEY: "none",
      },
    });
    const ended = once(subscribers, "exit");
    try {
      await bothWait;
      subscribers.kill("SIGTERM");
      await new Promise((done) => setTimeout(done, 200)); // The signal comes before the event does.
      waiting.get("/usage")?.end(
        JSON.stringify({
          Messages: [
            {
              MessageId: "1",
              ReceiptHandle: "in hand",
              Body: body,
              MD5OfBody: createHash("md5").update(body).digest("hex"),
            },
          ],
        }),
      );
      waiting.get("/audit")?.end("{}");
      assert.deepEqual(await ended, [0, null]);
      assert.deepEqual(deleted, ["in hand"]);
      assert.equal(received, 2);
      assert.equal(await count("usage_ledger", [event.id]), 1);
    } finally {
      subscribers.kill("SIGKILL");
      sqs.closeAllConnections();
      sqs.close();
    }
  });

  test("locally, both read .eve/events.jsonl a whole line at a time, and pass over repeats and refusals", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-subscribers-"));
    const home = process.cwd();
    process.chdir(dir);
    const log = mock.method(console, "log", () => {});
    try {
      // No log yet: nothing to do.
      assert.equal(await drainLog(events, 0), 0);

      const first = completed("ses_local", "turn_1");
      const second = failed("ses_local", "turn_2");
      const whole = `${JSON.stringify(first)}\nnot an event\n`;
      const half = JSON.stringify(second);
      mkdirSync(".eve");
      writeFileSync(LOCAL_LOG, whole + half.slice(0, 20));
      // The half-written line waits.
      assert.equal(await drainLog(events, 0), whole.length);
      assert.equal(await count("usage_ledger", [first.id]), 1);
      assert.equal(await count("audit_log", [first.id, second.id]), 1);
      assert.match(
        String(log.mock.calls[1]?.arguments.join(" ")),
        /usage refused \(malformed: event\)/,
      );

      appendFileSync(LOCAL_LOG, `${half.slice(20)}\n`);
      const end = await drainLog(events, whole.length);
      assert.equal(end, whole.length + half.length + 1);
      assert.equal(await count("audit_log", [first.id, second.id]), 2);

      // From the top again, everything is a repeat.
      assert.equal(await drainLog(events, 0), end);
      assert.equal(await count("usage_ledger", [first.id]), 1);
      assert.equal(await count("audit_log", [first.id, second.id]), 2);
      // A log cleared since the last read is read from its top.
      writeFileSync(LOCAL_LOG, `${JSON.stringify(first)}\n`);
      assert.equal(await drainLog(events, end), JSON.stringify(first).length + 1);
    } finally {
      process.chdir(home);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("nothing but ids, numbers and fixed names reaches either table", async () => {
    const rows = await db.superuser<{ row: string }>(
      "select row_to_json(t)::text as row from usage_ledger t union all select row_to_json(t)::text from audit_log t",
    );
    assert.ok(rows.length > 5);
    // An id, a name, a timestamp or a number: never anything with a space, so never prose.
    const values = (value: unknown): unknown[] =>
      value !== null && typeof value === "object" ? Object.values(value).flatMap(values) : [value];
    for (const { row } of rows) {
      for (const value of values(JSON.parse(row))) {
        assert.ok(
          value === null ||
            typeof value === "number" ||
            (typeof value === "string" && /^[\w.:/@+-]{1,128}$/.test(value)),
          `${value} in ${row}`,
        );
      }
    }
  });
});
