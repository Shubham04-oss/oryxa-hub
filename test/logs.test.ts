import assert from "node:assert/strict";
import { Console } from "node:console";
import { Writable } from "node:stream";
import { test } from "node:test";
import { cleanLogs, logs, printable } from "#lib/logs.ts";

// Planted in every shape a line takes; none of it may be printed by the deployed hub.
const SAID =
  "I am Quillon Canaryfield, privacy-canary@example.test, code 731942, https://canary-host.test/a";
const leaks = (printed: string) =>
  ["canary", "quillon", "731942"].filter((word) => printed.toLowerCase().includes(word));

const ERROR_ID = "3b39743c-9179-4ea6-91a8-1e584de2f74a";
const FRAME = "searchWeb (file:///app/.output/server/_chunks/tools.mjs:744:21)";
/** An error as eve 1.18.0 renders one in a line's fields, copied from a real failed model call. */
const rendered = (name: string, message: string, more = "") => ({
  errorId: ERROR_ID,
  name,
  message: `${name}: ${message}`,
  detail: `${name}: ${message}\n    at ${FRAME}\n    at async node:internal/x:1:2 {\n${more}}`,
});

test("a failed model call prints what went wrong and where, never what was asked", () => {
  const line = printable([
    "[eve:harness.tool-loop] tool-loop stream error",
    {
      error: rendered(
        "AI_APICallError",
        // Said over two lines, the second made to look like a line of code.
        `${SAID}\n    at Quillon (/canary:1:2)`,
        `  statusCode: 400,\n  requestBodyValues: {\n    messages: [{ code: "731942", content: "${SAID}" }]\n  }\n`,
      ),
    },
  ]);
  assert.deepEqual(leaks(line), []);
  assert.equal(
    line,
    `[eve:harness.tool-loop] ${JSON.stringify({
      errorId: ERROR_ID,
      name: "AI_APICallError",
      statusCode: 400,
      at: [FRAME],
    })}`,
  );
});

test("eve's line that is itself the provider's message keeps its ids and status", () => {
  const line = printable([
    `[eve:harness.tool-loop] ${SAID}`,
    {
      errorId: ERROR_ID,
      sessionId: "wrun_01",
      turnId: "turn_0",
      details: { statusCode: 400, upstreamMessage: SAID, responseBodySnippet: SAID },
    },
  ]);
  assert.equal(
    line,
    `[eve:harness.tool-loop] ${JSON.stringify({
      errorId: ERROR_ID,
      sessionId: "wrun_01",
      turnId: "turn_0",
      statusCode: 400,
    })}`,
  );
});

test("a failed tool keeps its name and the system's code, not the address it was given", () => {
  const line = printable([
    "[eve:harness.tool-loop] tool execution failed",
    {
      toolName: "read_page",
      toolCallId: "call_0",
      error: rendered(
        "Error",
        "getaddrinfo ENOTFOUND canary-host.test",
        '  code: "ENOTFOUND",\n  hostname: "canary-host.test"\n',
      ),
    },
  ]);
  assert.deepEqual(leaks(line), []);
  for (const kept of ["read_page", "call_0", "ENOTFOUND", ERROR_ID]) assert.ok(line.includes(kept));
});

test("nothing anybody else prints gets through, however it is passed", () => {
  const error = Object.assign(new TypeError(SAID), { code: "ERR_INVALID_URL", input: SAID });
  for (const args of [
    ["[unhandledRejection]", error],
    [error],
    [SAID],
    [SAID, SAID, { note: SAID }, error],
    [`[Graphile Worker] Failed task 7 with error '${SAID}'`, { error, name: SAID, toolName: SAID }],
    [{ message: SAID, statusCode: SAID, sessionId: [SAID] }],
    // One word, or a bare number, reads like a name or a code: only an error's own are kept.
    [{ name: "Quillon", code: 731942, type: "Canaryfield", id: "731942" }],
    [Symbol(SAID)],
    [undefined, null, 731942],
    [],
  ]) {
    assert.deepEqual(leaks(printable(args)), []);
  }
  assert.match(
    printable(["[unhandledRejection]", error]),
    /^\[unhandledRejection\] \{"name":"TypeError","code":"ERR_INVALID_URL","at":\[".*logs\.test\.ts/,
  );
  assert.equal(printable([SAID]), "(words left out)");
  assert.equal(printable([`[Graphile Worker] ${SAID}`]), "[Graphile Worker] (words left out)");
});

test("the hub's own lines, and eve's database layer, are printed as they are", () => {
  assert.equal(
    printable(["workos: unavailable:", "OauthException 503"]),
    "workos: unavailable: OauthException 503",
  );
  assert.equal(
    printable(["event refused", { fields: ["data.name", SAID] }]),
    'event refused {"fields":["data.name"]}',
  );
  assert.equal(
    printable(["event not published", { session: "wrun_01", error: "TimeoutError" }]),
    'event not published {"session":"wrun_01","error":"TimeoutError"}',
  );
  assert.equal(
    printable(["sandbox: wipe failed:", { personId: ERROR_ID, error: "VmUnavailable" }]),
    `sandbox: wipe failed: {"personId":"${ERROR_ID}","error":"VmUnavailable"}`,
  );
  // Emails or prose in personId are stripped while UUIDs are preserved.
  assert.deepEqual(
    leaks(
      printable([
        "sandbox: wipe failed:",
        { personId: "privacy-canary@example.test", error: "Error" },
      ]),
    ),
    [],
  );
  const lost = "[world-postgres] LISTEN steps connection lost; reconnecting (57P01)";
  assert.equal(printable([lost]), lost);
});

test("every level is cleaned, and a line that cannot be read still prints", () => {
  const printed: unknown[][] = [];
  const print = (...args: unknown[]) => void printed.push(args);
  const log = { debug: print, log: print, info: print, warn: print, error: print };
  cleanLogs(log, []);
  for (const level of ["debug", "log", "info", "warn", "error"] as const) log[level](SAID);
  const broken = Object.defineProperty({}, "error", {
    get() {
      throw new Error(SAID);
    },
  });
  log.error("[eve:x] y", broken);
  assert.deepEqual(printed, Array(6).fill(["(words left out)"]));
});

/** A terminal that remembers what reached it. */
function terminal() {
  const seen: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      seen.push(String(chunk));
      done();
    },
  });
  return { seen, stream };
}

test("what is written past the console is cleaned too, and the console's own line only once", () => {
  const { seen, stream } = terminal();
  const log = new Console(stream);
  cleanLogs(log, [stream]);
  // eve's job runner writes like this: the failed job's error, then every field of its connection.
  const error = {
    name: "error",
    code: "57P01",
    message: SAID,
    stack: `error: ${SAID}\n    at ${FRAME}`,
  };
  const dump = JSON.stringify({ error: { ...error, client: { user: "Quillon" } } }, null, 2);
  stream.write(`[Graphile Worker] Failed task 7 with error '${SAID}' ${dump}\n`);
  stream.write(Buffer.from(`${SAID}\n`));
  log.error("workos: unavailable:", "OauthException 503");
  assert.deepEqual(seen, [
    `[Graphile Worker] ${JSON.stringify({ name: "error", code: "57P01", at: [FRAME] })}\n`,
    "(words left out)\n",
    "workos: unavailable: OauthException 503\n",
  ]);
});

test("`eve start` still reads what it waits for: its server's address, or why it has none", () => {
  // eve 1.18.0's start-production-server.js and built-server-start-failure.js look for these; with
  // the first missing it stops the hub after a minute.
  const address = "http://127.0.0.1:3000/";
  assert.equal(
    /Listening on:?\s+(https?:\/\/\S+)/.exec(printable([`➜ Listening on: ${address}`]))?.[1],
    address,
  );
  const taken = Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
  assert.match(
    printable(["[srvx] Failed to start server:", taken]),
    /^\[srvx\] Failed to start server: .*EADDRINUSE/,
  );
});

test("only a developer's machine keeps whole lines", () => {
  assert.deepEqual(Object.keys(logs({ EVE_DEV: "1" })), []);
  for (const env of [{ NODE_ENV: "development" }, {}, { EVE_DEV: "1", HUB_POSTHOG_KEY: "phc_x" }])
    assert.deepEqual(Object.keys(logs(env)), ["setup"]);
});
