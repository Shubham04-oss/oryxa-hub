// What the deployed hub prints, and so what CloudWatch keeps (docs/design.md, section 10). eve prints
// a failed model call whole, the person's messages included, and its line can be the provider's own
// words. So a line keeps only what is known to be an id, a name, a number or a place in the code.
import { defineInstrumentation, disableInstrumentation } from "eve/instrumentation";
import { ERROR, forwardErrors, HUB_LINES, matching, NAME } from "#lib/telemetry.ts";

type Fields = Record<string, unknown>;
type Log = Pick<Console, "debug" | "log" | "info" | "warn" | "error">;

const LEFT_OUT = "(words left out)";
// Lines printed whole. eve's database layer holds conversations only encrypted, so it has none of
// their words to print. `eve start` waits for the other two: with no address it stops the hub.
const TRUSTED = /^(\[world-postgres\] |\[srvx\] Failed to start server:|➜ Listening on: http)/;
const TAG = /^\[[\w:. -]{1,64}\]/;
// The fields a line keeps: eve's, and the hub's own.
const EVES = [
  "errorId",
  "statusCode",
  "upstreamStatusCode",
  "finishReason",
  "sessionId",
  "turnId",
  "toolName",
  "toolCallId",
];
const OURS = ["id", "personId", "type", "session", "turn", "interactionId", "name", "error"];
const FRAME =
  /^ {4}at ((?:[\w$.<>[\] ]{1,128} \()?(?:node:|file:\/\/\/|\/)[^\s()]{1,300}:\d+:\d+\)?)/;
// Node's own codes (ENOTFOUND, ERR_INVALID_URL), which eve prints among an error's other fields.
const SYSTEM_CODE = /^\s+code: "(E[A-Z]{3,20}|(?:UND_)?ERR_[A-Z0-9_]{1,60})"/m;
const STATUS = /^ {2}statusCode: (\d{3})\b/m;

const object = (value: unknown) =>
  typeof value === "object" && value !== null ? (value as Fields) : undefined;

/** Where in the code an error came from, and its code and status, from its stack as eve renders it. */
function placeOf(error: Fields): Fields {
  const stack = String(error.detail ?? error.stack ?? "");
  const message = String(error.message ?? "");
  // Past the whole message, which can run over lines and look like anything. Not found, not read.
  const start = stack.indexOf(message);
  if (start < 0) return {};
  const lines = stack
    .slice(start + message.length)
    .split("\n")
    .slice(1);
  const end = lines.findIndex((line) => !FRAME.test(line));
  const at = lines.slice(0, end < 0 ? undefined : end).map((line) => FRAME.exec(line)?.[1]);
  const rest = lines.slice(at.length).join("\n");
  const code = SYSTEM_CODE.exec(rest)?.[1];
  const status = STATUS.exec(rest)?.[1];
  return {
    ...(code && { code }),
    ...(status && { statusCode: Number(status) }),
    ...(at.length > 0 && { at: at.slice(0, 8) }),
  };
}

/** One console line as the deployed hub prints it. */
export function printable(args: readonly unknown[]): string {
  const text = typeof args[0] === "string" ? args[0] : "";
  const ours = HUB_LINES.has(text);
  const fields = args.map(object).find(Boolean) ?? {};
  // eve puts an error in `error`, or its id beside the rest, with the provider's answer in `details`.
  const error = object(fields.error) ?? fields;

  const facts: Fields = {};
  const keep = (from: Fields | undefined, keys: readonly string[]) => {
    for (const key of keys) {
      const value = from?.[key];
      if (typeof value === "number" || matching(value, NAME)) facts[key] = value;
    }
  };
  keep(fields, ours ? OURS : EVES);
  keep(object(fields.details), EVES);
  if (error instanceof Error || error.errorId || error.stack) {
    keep(error, ["errorId", "name", "code"]);
    Object.assign(facts, placeOf(error));
  }
  if (ours && Array.isArray(fields.fields)) {
    facts.fields = fields.fields.filter((field) => matching(field, NAME));
  }

  const whole = ours || TRUSTED.test(text);
  const rest = [
    // `OauthException 503`, as the sign-in routes pass it.
    ours && matching(args[1], ERROR),
    Object.keys(facts).length > 0 && JSON.stringify(facts),
  ].filter(Boolean);
  if (!whole && rest.length === 0) rest.push(LEFT_OUT);
  return [whole ? text : TAG.exec(text)?.[0], ...rest].filter(Boolean).join(" ");
}

/**
 * Something written past the console, as eve's job runner does: a line, then its details as JSON, a
 * failed connection's every field among them.
 */
function written(chunk: string | Uint8Array): string {
  const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
  let details: unknown;
  try {
    details = JSON.parse(text.slice(text.indexOf(" {\n")));
  } catch {
    // Only words, then.
  }
  return printable([text, details]);
}

/** Has every line printed as `printable` has it, on one line, so a search finds it whole. */
export function cleanLogs(
  log: Log = console,
  streams: NodeJS.WritableStream[] = [process.stdout, process.stderr],
) {
  const clean = (line: () => string) => {
    try {
      return line();
    } catch {
      // Still a line, so the log shows that something was said.
      return LEFT_OUT;
    }
  };
  // The console writes to the streams too: what it is printing is clean already.
  let printing = false;
  for (const level of ["debug", "log", "info", "warn", "error"] as const) {
    const print = log[level];
    log[level] = (...args: unknown[]) => {
      printing = true;
      try {
        print.call(
          log,
          clean(() => printable(args)),
        );
      } finally {
        printing = false;
      }
    };
  }
  for (const stream of streams) {
    const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    stream.write = (chunk: string | Uint8Array, ...rest: unknown[]) =>
      write(printing ? chunk : `${clean(() => written(chunk))}\n`, ...rest);
  }
}

/** The log cleaned, except under `eve dev`; its errors to PostHog too, once there is a key. */
export function logs({ EVE_DEV, HUB_POSTHOG_KEY: key }: NodeJS.ProcessEnv) {
  const deployed = EVE_DEV !== "1";
  if (!deployed && !key) return disableInstrumentation();
  return defineInstrumentation({
    setup() {
      // In this order, so PostHog's line is read from what was logged, not from what was printed.
      if (deployed) cleanLogs();
      if (key) forwardErrors(key);
    },
  });
}
