import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, mock, test } from "node:test";
import type { InteractionOutcome } from "eve/events";
import {
  approvalEvent,
  eventId,
  type HubEvent,
  LOCAL_LOG,
  publish,
  turnEvent,
} from "#lib/events.ts";

const ORG = "0193c5a2-0000-7000-8000-000000000001";
const PERSON = "0193c5a2-0000-7000-8000-000000000002";
const AGENT = "0193c5a2-0000-7000-8000-000000000003";
const BUS = "arn:aws:events:ap-south-1:000000000000:event-busv2/oryxa-hub-dev/EXAMPLE123";

const settled = {
  turnId: "turn_3",
  status: "settled",
  outcome: "completed",
  startedAt: "2026-12-18T09:00:00.000Z",
  endedAt: "2026-12-18T09:00:02.500Z",
} as const;
const usage = (input: number, output: number, read = 0, write = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: read,
  cacheWriteTokens: write,
});
const completed = (attributes?: Record<string, string>) =>
  turnEvent({
    session: "ses_abc",
    turn: settled,
    runs: [
      { runId: "r1", status: "settled", modelId: "dynamic/hub", usage: usage(1000, 50, 800, 10) },
      {
        runId: "r2",
        status: "settled",
        modelId: "dynamic/hub",
        responseModelId: "anthropic/claude-x",
        usage: usage(1200, 70, 900),
      },
    ],
    failure: undefined,
    attributes,
    now: new Date("2026-12-18T09:00:02.600Z"),
  }) as HubEvent;

const UUID_V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const logged = () => readFileSync(LOCAL_LOG, "utf8").trim().split("\n");
const errors = () => mock.method(console, "error", () => {});

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "hub-events-"));
  process.chdir(dir);
});
beforeEach(() => {
  rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 });
  delete process.env.HUB_EVENT_BUS_ARN;
  mock.restoreAll();
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("an event's id comes from the fact it describes, so a repeat has the same id", () => {
  const id = eventId("turn.completed", "ses_abc", "turn_3");
  assert.match(id, UUID_V5);
  assert.equal(eventId("turn.completed", "ses_abc", "turn_3"), id);
  assert.notEqual(eventId("turn.failed", "ses_abc", "turn_3"), id);
  assert.notEqual(eventId("turn.completed", "ses_abc", "turn_4"), id);
});

test("a finished turn is one turn.completed: who, ids and numbers, nothing else", async () => {
  const event = completed({ org_id: ORG, person_id: PERSON, role: "owner", agent_id: AGENT });
  assert.deepEqual(event, {
    id: eventId("turn.completed", "ses_abc", "turn_3"),
    type: "turn.completed",
    version: 1,
    time: "2026-12-18T09:00:02.600Z",
    org: ORG,
    person: PERSON,
    agent: AGENT,
    session: "ses_abc",
    turn: "turn_3",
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
  assert.equal(await publish(event), true);
  assert.deepEqual(
    logged().map((line) => JSON.parse(line)),
    [event],
  );
});

test("a turn that sat at the person's own Mac says so, by its verified caller only", () => {
  const body = (attributes?: Record<string, string>) => {
    const event = completed(attributes);
    return event.type === "turn.completed" && event.data.body;
  };
  assert.equal(body({ org_id: ORG, person_id: PERSON, mac_seat: "claude" }), "local");
  assert.equal(body({ org_id: ORG, person_id: PERSON }), "cloud");
  assert.equal(body(), "cloud");
});

test("the local stand-in caller has no organization or person; its event still publishes", async () => {
  const event = completed(undefined);
  assert.equal(await publish(event), true);
  const line = JSON.parse(logged()[0] ?? "{}");
  assert.equal("org" in line || "person" in line, false);
});

test("a failed and a stopped turn say what they used, and never why in words", async () => {
  const run = { runId: "r1", status: "settled", modelId: "m", usage: usage(50_000, 2000) } as const;
  const ended = (outcome: "failed" | "cancelled", code?: string, runs = [run]) =>
    turnEvent({
      session: "ses_abc",
      turn: { ...settled, outcome },
      runs,
      failure: code ? { code, message: "the provider said: <the person's prompt>" } : undefined,
      attributes: { org_id: ORG, person_id: PERSON },
      now: new Date(settled.endedAt),
    });
  const spent = {
    body: "cloud",
    model: "m",
    input_tokens: 50_000,
    output_tokens: 2000,
    cached_tokens: 0,
    cache_write_tokens: 0,
    duration_ms: 2500,
  };
  const failed = ended("failed", "MODEL_CALL_FAILED");
  assert.equal(failed?.type, "turn.failed");
  assert.deepEqual(failed?.data, { code: "MODEL_CALL_FAILED", ...spent });
  // The session failed, and ended its turn `cancelled`.
  assert.deepEqual(ended("cancelled", "SESSION_FAILED")?.data, {
    code: "SESSION_FAILED",
    ...spent,
  });
  const stopped = ended("cancelled");
  assert.equal(stopped?.type, "turn.stopped");
  assert.deepEqual(stopped?.data, spent);
  for (const event of [failed, stopped]) assert.equal(await publish(event as HubEvent), true);
  // Ended before it asked a model anything: nobody's reply, and nothing to count.
  assert.equal(ended("cancelled", undefined, []), undefined);
});

test("content never gets into an event: any field or value outside the type's list is refused", async () => {
  const good = completed({ org_id: ORG, person_id: PERSON });
  const prose = "please email sam@example.com the Q3 numbers";
  const bad: unknown[] = [
    { ...good, data: { ...good.data, text: prose } },
    { ...good, prompt: prose },
    { ...good, data: { ...good.data, model: prose } },
    { ...good, person: "sam@example.com" },
    { ...good, session: prose },
    { ...good, id: "not-a-uuid" },
    { ...good, type: "message.sent" },
    { ...good, type: "turn.failed", data: { code: prose } },
    { ...good, type: "turn.failed", data: { ...good.data, code: prose } },
    { ...good, type: "turn.failed", data: { code: "A", input_tokens: 1 } },
    { ...good, type: "turn.stopped", data: { ...good.data, code: "A" } },
    { ...good, data: { ...good.data, input_tokens: -1 } },
  ];
  const log = errors();
  for (const event of bad) assert.equal(await publish(event as HubEvent), false);
  assert.throws(() => readFileSync(LOCAL_LOG), /ENOENT/, "nothing was written");
  assert.equal(log.mock.callCount(), bad.length);
  const said = JSON.stringify(log.mock.calls.map((call) => call.arguments));
  for (const leak of ["sam@example.com", "Q3", "not-a-uuid"]) assert.ok(!said.includes(leak), leak);
});

test("a failed publish never fails the turn: it resolves, and logs ids only", async () => {
  writeFileSync(join(dir, ".eve"), "a file where the log's folder should be");
  const event = completed({ org_id: ORG, person_id: PERSON });
  const log = errors();
  assert.equal(await publish(event), false);
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(log.mock.calls[0]?.arguments, [
    "event not published",
    { id: event.id, type: "turn.completed", session: "ses_abc", turn: "turn_3", error: "Error" },
  ]);
});

test("the hook publishes nothing it cannot build, and never throws", async () => {
  const { default: hook } = await import("#hooks/turn-events.ts");
  const log = errors();
  const broken = { session: { id: "ses_abc", auth: {} }, view: undefined, now: new Date() };
  const handler = hook.events?.["turn.settled"] as (event: unknown, ctx: unknown) => Promise<void>;
  await handler({ type: "turn.settled", data: { turnId: "turn_3" } }, broken);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(log.mock.calls[0]?.arguments[0], "turn event not built");
});

test("an approval is approval.requested when it opens and approval.decided when it settles", async () => {
  const about = {
    session: "ses_abc",
    turn: "turn_3",
    interactionId: "int_1",
    tool: "change_profile",
    attributes: { org_id: ORG, person_id: PERSON, agent_id: AGENT },
    now: new Date(settled.endedAt),
  };
  const asked = approvalEvent(about);
  assert.deepEqual(asked, {
    id: eventId("approval.requested", "ses_abc", "int_1"),
    type: "approval.requested",
    version: 1,
    time: settled.endedAt,
    org: ORG,
    person: PERSON,
    agent: AGENT,
    session: "ses_abc",
    turn: "turn_3",
    data: { tool: "change_profile" },
  });
  const decided = (outcome: InteractionOutcome) => approvalEvent({ ...about, outcome });
  assert.deepEqual(decided("accepted").data, { tool: "change_profile", decision: "approved" });
  assert.deepEqual(decided("declined").data, { tool: "change_profile", decision: "denied" });
  assert.deepEqual(decided("withdrawn").data, { tool: "change_profile", decision: "withdrawn" });
  // One fact each: the decision's id does not depend on which decision it was.
  assert.equal(decided("accepted").id, eventId("approval.decided", "ses_abc", "int_1"));
  assert.notEqual(asked.id, decided("accepted").id);
  for (const event of [asked, decided("declined")]) assert.equal(await publish(event), true);
  // Never the action's input: a tool name that is prose is refused.
  const log = errors();
  assert.equal(
    await publish(approvalEvent({ ...about, tool: "change it to Asia/Kolkata" })),
    false,
  );
  assert.equal(log.mock.callCount(), 1);
});

test("the approval hook never throws, whatever it is handed", async () => {
  const { default: hook } = await import("#hooks/approval-events.ts");
  const log = errors();
  const broken = { session: { id: "ses_abc", auth: {} }, view: undefined, now: new Date() };
  for (const type of ["interaction.opened", "interaction.settled"] as const) {
    const handler = hook.events?.[type] as (event: unknown, ctx: unknown) => Promise<void>;
    await handler({ type, data: { interactionId: "int_1", outcome: "accepted" } }, broken);
  }
  assert.equal(log.mock.callCount(), 2);
  assert.equal(log.mock.calls[0]?.arguments[0], "approval event not built");
  assert.throws(() => readFileSync(LOCAL_LOG), /ENOENT/, "nothing was published");
});

// The real SDK builds and signs the request; only its endpoint is a local stand-in for AWS.
test("on AWS, the event goes to the bus by PutEvents, keyed for dedup and per-person order", async (t) => {
  const seen: { req: IncomingMessage; body: Buffer }[] = [];
  let reply = Buffer.from([0xa0]); // CBOR: an empty map, so no failed entries
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({ req, body: Buffer.concat(chunks) });
      res.writeHead(200, { "content-type": "application/cbor", "smithy-protocol": "rpc-v2-cbor" });
      res.end(reply);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address() as { port: number };
  Object.assign(process.env, {
    HUB_EVENT_BUS_ARN: BUS,
    AWS_ENDPOINT_URL_EVENTBRIDGEV2: `http://127.0.0.1:${address.port}`,
    AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
    AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
  });

  const event = completed({ org_id: ORG, person_id: PERSON, agent_id: AGENT });
  assert.equal(await publish(event), true);
  assert.equal(seen.length, 1);
  const { req, body } = seen[0] as { req: IncomingMessage; body: Buffer };
  assert.match(req.url ?? "", /\/PutEvents$/);
  // Signed for the `events` IAM namespace, in the bus's own region.
  assert.match(String(req.headers.authorization), /\/ap-south-1\/events\/aws4_request/);
  // CBOR keeps strings as plain UTF-8, so each value shows up in the body as written.
  const sent = body.toString("utf8");
  for (const value of [BUS, "oryxa.hub", "turn.completed", event.id, PERSON]) {
    assert.ok(sent.includes(value), value);
  }
  const detail = sent.slice(sent.indexOf('{"id"'), sent.lastIndexOf("}}") + 2);
  assert.deepEqual(JSON.parse(detail), event, "Detail is the envelope itself");
  assert.throws(() => readFileSync(LOCAL_LOG), /ENOENT/, "the bus, not the local log");

  // The bus refusing the entry is a failed publish too: logged, never thrown.
  reply = Buffer.concat([
    Buffer.from([0xa1, 0x70]),
    Buffer.from("FailedEntryCount"),
    Buffer.from([1]),
  ]);
  const log = errors();
  assert.equal(await publish(event), false);
  assert.deepEqual(log.mock.calls[0]?.arguments[1], {
    id: event.id,
    type: "turn.completed",
    session: "ses_abc",
    turn: "turn_3",
    error: "PutEventsFailed",
  });
});
