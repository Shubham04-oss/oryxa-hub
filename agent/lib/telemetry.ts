// The hub's traces and errors, to PostHog EU: ids, names and numbers, never what a person or a page
// said (docs/design.md, section 10). Off without HUB_POSTHOG_KEY, as under `eve dev`.
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { disableInstrumentation } from "eve/instrumentation";
import { otelIntegration } from "eve/instrumentation/otel";

const POSTHOG = "https://eu.i.posthog.com";

// What may leave on a span. eve also puts the messages, the tools' inputs and a conversation's title
// there, and a later eve may add more, so a field that is not here stays here.
const FIELDS = new Set([
  "error.type",
  "agent.framework.version",
  "agent.run.id",
  "agent.turn.id",
  "agent.turn.outcome",
  "agent.step.index",
  "agent.step.attempt",
  "agent.action.outcome",
  "agent.channel.delivery.outcome",
  "gen_ai.conversation.id",
  "gen_ai.operation.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.tool.name",
  "gen_ai.tool.call.id",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "gen_ai.usage.cache_read.input_tokens",
]);
// An id or a name: no spaces, so never prose, and no address (a model's may start with an @).
export const NAME = /^@?[\w.:/-]{1,128}$/;
// The agent's own spans: a turn, its steps, and their model and tool calls. Under them eve's workflow
// engine makes about seven more for each, which say nothing about the agent. The model names the tool
// it calls, so that is held to a name too.
const SPAN =
  /^(agent\.(step|approval|channel\.deliver)|(invoke_agent|chat|decision|execute_tool) @?[\w.:/-]{1,128})$/;

/** Every turn's spans, as eve makes them, to PostHog. */
export function traces(key: string | undefined, host = POSTHOG) {
  if (!key) return disableInstrumentation();
  return otelIntegration({
    exportPolicy: {
      // Redacting also drops a failed span's error text and stack, which quote what failed.
      span: ({ name }) =>
        SPAN.test(name) ? { redact: true, inputs: true, outputs: true } : { emit: false },
      attribute: ({ key: field, value }) => ({
        emit:
          FIELDS.has(field) &&
          (typeof value === "number" || (typeof value === "string" && NAME.test(value))),
      }),
    },
    traceExporter: new OTLPTraceExporter({
      url: `${host}/i/v1/traces`,
      headers: { Authorization: `Bearer ${key}` },
    }),
  });
}

/** The hub's own error lines, by their first words; test/telemetry.test.ts fails on one left out. */
export const HUB_LINES = new Set([
  "answer not sent",
  "app event not built",
  "app names not kept",
  "approval event not built",
  "apps not looked at",
  "brief not saved",
  "brief turn failed",
  "browser site not remembered",
  "calendar not read",
  "chat not gone on with",
  "composio: accounts not deleted:",
  "composio: unavailable:",
  "connections not loaded",
  "earlier session not read",
  "event not published",
  "event refused",
  "file not stored",
  "gemini: unavailable:",
  "hub database: idle connection lost:",
  "inbox not kept",
  "job not kept",
  "job not settled or told",
  "jobs not told",
  "lease not renewed",
  "mail: malformed event",
  "mail: not sent",
  "mail: poll failed:",
  "memory: unavailable:",
  "memory: wipe failed:",
  "message not sent",
  "nobody waits for this answer",
  "not known whether they are in the team",
  "old chat not read",
  "old chats not read",
  "other hubs not heard",
  "other hubs not told",
  "reply not kept in memory",
  "rest of a reply not posted",
  "sandbox: wipe failed:",
  "session not kept",
  "shared chat not marked as heard",
  "shared chats not told",
  "skills not loaded",
  "schedule not changed",
  "scheduler: clock disable failed:",
  "scheduler: malformed tick",
  "scheduler: poll failed:",
  "scheduler: tick failed",
  "scheduler: waiting not run",
  "turn event not built",
  "what was said not kept",
  "word not heard",
  "work not noted",
  "workos: a one-time code was not sent:",
  "workos: a session was not revoked:",
  "workos: an invitation email was not sent:",
  "workos: cannot check tokens:",
  "workos: membership was not deactivated:",
  "workos: sessions were not listed:",
  "workos: team directory emails unavailable:",
  "workos: unavailable:",
]);
const UNHANDLED = new Set(["unhandledRejection", "uncaughtException"]);
const LOGGED_BY = /^\[(eve:[a-z0-9._-]{1,64}|unhandledRejection|uncaughtException)\]/;
// `TypeError`, or WorkOS's kind and status, `OauthException 503`.
export const ERROR = /^[A-Za-z_$][\w$.]{0,63}( \d{3})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION = /^[\w-]{1,128}$/;

export const matching = (value: unknown, pattern: RegExp) =>
  typeof value === "string" && pattern.test(value) ? value : undefined;

/**
 * One `console.error` line as PostHog's `$exception`: where it was logged, the error's name, and the
 * ids that find it in CloudWatch. Never its message: eve's quote what the model said.
 */
export function exceptionOf([line, detail]: readonly unknown[]) {
  const text = typeof line === "string" ? line : "";
  const ours = HUB_LINES.has(text);
  const where = LOGGED_BY.exec(text)?.[1] ?? (ours ? text : "console");
  const fields = (typeof detail === "object" && detail !== null ? detail : {}) as Record<
    string,
    unknown
  >;
  // eve puts the error in `error`, or its id beside the rest; the hub puts its name in either.
  const error = (
    typeof fields.error === "object" && fields.error ? fields.error : fields
  ) as Record<string, unknown>;
  const type =
    matching(error.name, ERROR) ??
    (ours ? (matching(fields.error, ERROR) ?? matching(detail, ERROR)) : undefined) ??
    "Error";
  return {
    $exception_list: [
      { type, value: where, mechanism: { handled: !UNHANDLED.has(where), synthetic: false } },
    ],
    // Without a stack PostHog would put every line in one group.
    $exception_fingerprint: `${where} ${type}`,
    $process_person_profile: false,
    $geoip_disable: true,
    eve_error_id: matching(error.errorId, UUID),
    session: matching(fields.sessionId ?? fields.session, SESSION),
  };
}

/** Sends every `console.error` line to PostHog as well, once it has printed. Never throws. */
export function forwardErrors(key: string, host = POSTHOG, log: Pick<Console, "error"> = console) {
  const print = log.error;
  let sending = 0;
  log.error = (...args: unknown[]) => {
    print.apply(log, args);
    // ponytail: past ten at once an error is only in CloudWatch, so a storm of them, or PostHog
    // being down, never piles up here.
    if (sending >= 10) return;
    sending++;
    fetch(`${host}/i/v0/e/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: key,
        event: "$exception",
        distinct_id: "hub",
        timestamp: new Date().toISOString(),
        properties: exceptionOf(args),
      }),
      signal: AbortSignal.timeout(5_000),
    })
      .then((response) => response.body?.cancel())
      // Logging it would report itself.
      .catch(() => {})
      .finally(() => sending--);
  };
}
