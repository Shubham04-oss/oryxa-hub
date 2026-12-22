import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { errors, exceptionOf, forwardErrors, HUB_LINES, traces } from "#lib/telemetry.ts";

// Planted in everything a turn can carry; none of it may reach PostHog.
const SAID =
  "I am Quillon Canaryfield, privacy-canary@example.test, code 731942, Bearer sk_live_canary";
const leaks = (sent: string) =>
  ["canary", "quillon", "731942", "sk_live"].filter((word) => sent.toLowerCase().includes(word));

// PostHog's place, on this machine: what it was sent, as text. Protobuf holds strings as they are.
const received: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
const server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("latin1");
    received.push({ path: request.url ?? "", headers: request.headers, body });
    response.end();
  });
});
let host = "";
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

/** A finished span with the fields eve 1.18.0 puts on one, as a real turn showed them. */
const span = (name: string, attributes: Record<string, unknown>) => ({
  name,
  kind: 0,
  spanContext: () => ({
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: Math.random().toString(16).slice(2, 18).padEnd(16, "0"),
    traceFlags: 1,
  }),
  startTime: [1_766_000_000, 0],
  endTime: [1_766_000_001, 0],
  duration: [1, 0],
  ended: true,
  status: { code: 2, message: SAID },
  attributes,
  events: [
    { name: "exception", time: [1_766_000_000, 0], attributes: { "exception.message": SAID } },
  ],
  links: [],
  resource: { attributes: { "service.name": "oryxa-hub" } },
  instrumentationScope: { name: "eve.agent" },
  droppedAttributesCount: 0,
  droppedEventsCount: 0,
  droppedLinksCount: 0,
});

/** Runs spans through the destination as eve does, and returns what PostHog was sent. */
async function exported(...spans: ReturnType<typeof span>[]): Promise<string> {
  received.length = 0;
  const { spanProcessors } = traces("phc_test", host) as unknown as {
    spanProcessors: {
      onStart(span: unknown, context: unknown): void;
      onEnd(span: unknown): void;
      forceFlush(): Promise<void>;
    }[];
  };
  // OpenTelemetry's context, as far as eve reads it.
  const context = {
    getValue: () => undefined,
    setValue: () => context,
    deleteValue: () => context,
  };
  for (const processor of spanProcessors) {
    for (const one of spans) processor.onStart(one, context);
    for (const one of spans) processor.onEnd(one);
    await processor.forceFlush();
  }
  return received.map(({ body }) => body).join("\n");
}

test("a span carries ids, names and numbers to PostHog, and nothing the person said", async () => {
  const sent = await exported(
    span("invoke_agent oryxa-hub", {
      "gen_ai.conversation.id": "session_01MAF25JP6K1C124EZA0TS9304",
      "agent.turn.id": "turn_0",
      "agent.turn.outcome": "failed",
      "error.type": "MODEL_CALL_FAILED",
      "gen_ai.usage.input_tokens": 42,
      "agent.session.title": SAID,
      "agent.channel.delivery.input": SAID,
    }),
    span("chat vendor/model-1", {
      "gen_ai.request.model": "vendor/model-1",
      "gen_ai.input.messages": SAID,
      "gen_ai.output.messages": SAID,
      "gen_ai.system_instructions": SAID,
      "ai.response.text": SAID,
    }),
    span("execute_tool read_page", {
      "gen_ai.tool.name": "read_page",
      "gen_ai.tool.call.arguments": SAID,
      "gen_ai.tool.call.result": SAID,
      // A field a later eve could add: not on the list, so it stays here.
      "agent.something.new": SAID,
    }),
  );
  assert.deepEqual(leaks(sent), []);
  for (const kept of [
    "invoke_agent oryxa-hub",
    "session_01MAF25JP6K1C124EZA0TS9304",
    "MODEL_CALL_FAILED",
    "vendor/model-1",
    "execute_tool read_page",
  ]) {
    assert.ok(sent.includes(kept), `${kept} was not sent`);
  }
  assert.equal(received[0]?.path, "/i/v1/traces");
  assert.equal(received[0]?.headers.authorization, "Bearer phc_test");
});

test("words in a listed field or a span's name stay here too, and so do the engine's spans", async () => {
  // The model names the tool it calls, so even a tool's name can be anything.
  const sent = await exported(
    span(`execute_tool ${SAID}`, { "gen_ai.tool.name": "read_page" }),
    span("workflow.stream.flush", { "agent.turn.id": "turn_0" }),
    span("execute_tool read_page", {
      "gen_ai.tool.name": SAID,
      "error.type": "privacy-canary@example.test",
      "agent.turn.id": [SAID],
    }),
  );
  assert.deepEqual(leaks(sent), []);
  assert.ok(sent.includes("execute_tool read_page"));
  assert.ok(!sent.includes("workflow.stream.flush"));
});

const ERROR_ID = "3b39743c-9179-4ea6-91a8-1e584de2f74a";
const SESSION = "session_01MAF25JT47YB24HTD396TWEYF";
// eve's own two shapes, the server's unhandled errors, the hub's lines, and a library's.
const LINES: [args: unknown[], where: string, type: string][] = [
  [
    [
      "[eve:harness.tool-loop] tool-loop stream error",
      { error: { errorId: ERROR_ID, name: "AI_APICallError", message: SAID, detail: SAID } },
    ],
    "eve:harness.tool-loop",
    "AI_APICallError",
  ],
  [
    [
      `[eve:harness.tool-loop] ${SAID}`,
      { errorId: ERROR_ID, sessionId: SESSION, details: { upstreamMessage: SAID } },
    ],
    "eve:harness.tool-loop",
    "Error",
  ],
  [["[unhandledRejection]", new TypeError(SAID)], "unhandledRejection", "TypeError"],
  [["workos: unavailable:", "OauthException 503"], "workos: unavailable:", "OauthException 503"],
  [
    ["event not published", { session: SESSION, error: "TimeoutError" }],
    "event not published",
    "TimeoutError",
  ],
  [["turn event not built", { session: SESSION, error: SAID }], "turn event not built", "Error"],
  [["hub database: idle connection lost:", SAID], "hub database: idle connection lost:", "Error"],
  [[SAID, "Quillon"], "console", "Error"],
  [[new Error(SAID)], "console", "Error"],
  [[], "console", "Error"],
];

test("an error is sent as where it was logged, its name and its ids, never its words", () => {
  for (const [args, where, type] of LINES) {
    const properties = exceptionOf(args);
    assert.deepEqual(leaks(JSON.stringify(properties)), []);
    assert.deepEqual(properties.$exception_list, [
      {
        type,
        value: where,
        mechanism: { handled: where !== "unhandledRejection", synthetic: false },
      },
    ]);
  }
  assert.equal(exceptionOf(LINES[0]?.[0] ?? []).eve_error_id, ERROR_ID);
  assert.equal(exceptionOf(LINES[1]?.[0] ?? []).session, SESSION);
  assert.equal(exceptionOf(["x", { errorId: SAID, session: SAID }]).eve_error_id, undefined);
});

test("every error line of the hub's own is on the list, so PostHog can say which it was", () => {
  const agent = fileURLToPath(new URL("../agent/", import.meta.url));
  const lines = readdirSync(agent, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => [
      ...readFileSync(agent + file, "utf8").matchAll(/console\.error\(\s*("([^"]+)")?/g),
    ])
    .map(([, , line]) => line);
  assert.ok(lines.length > 0);
  assert.deepEqual([...new Set(lines)].sort(), [...HUB_LINES].sort());
});

test("an error line still prints, and one PostHog cannot take changes nothing", async () => {
  received.length = 0;
  const printed: unknown[][] = [];
  const log = { error: (...args: unknown[]) => void printed.push(args) };
  forwardErrors("phc_test", host, log);
  log.error("[eve:runtime] failed", new RangeError(SAID));
  while (received.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  const { path, body } = received[0] as (typeof received)[number];
  assert.equal(path, "/i/v0/e/");
  assert.deepEqual(leaks(body), []);
  const { token, event } = JSON.parse(body);
  assert.deepEqual({ token, event }, { token: "phc_test", event: "$exception" });

  const unreachable = { error: (...args: unknown[]) => void printed.push(args) };
  forwardErrors("phc_test", "http://127.0.0.1:1", unreachable);
  unreachable.error("hello");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(printed.length, 2);
});

test("with no key, as under `eve dev`, nothing is set up", () => {
  for (const off of [traces(""), traces(undefined), errors(""), errors(undefined)]) {
    assert.deepEqual(Object.keys(off), []);
  }
  assert.deepEqual(Object.keys(errors("phc_test")), ["setup"]);
});
