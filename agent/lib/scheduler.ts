import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { SchedulerClient } from "@aws-sdk/client-scheduler";
import type { SQSClient } from "@aws-sdk/client-sqs";
import type { RouteHandlerArgs } from "eve/channels";
import { getCurrentAuth } from "eve/context";
import type {
  ScheduleCreate,
  ScheduleDelivery,
  ScheduleExpression,
  ScheduleList,
  SchedulePage,
  SchedulePatch,
  ScheduleProvider,
  ScheduleProviderContext,
  ScheduleRecord,
  ScheduleState,
} from "eve/schedules";
import type { Session } from "eve/sessions";
import * as z from "zod";
import { type Person, parseRole, personOf } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { eventId, publish } from "#lib/events.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";

/** EventBridge Scheduler + SQS FIFO settings (docs/deploy.md, Schedules). */
export type SchedulerSettings = {
  groupName: string;
  queueArn: string;
  queueUrl: string;
  roleArn: string;
  region: string;
};

/** Minimal AWS SDK client surfaces so tests can inject an in-memory stand-in directly. */
export type SchedulerSdkClient = Pick<SchedulerClient, "send">;
export type SqsSdkClient = Pick<SQSClient, "send">;

type DeliverFn = (delivery: ScheduleDelivery<unknown>) => Promise<void>;

/** Wire payload placed in AWS EventBridge Scheduler Target.Input — IDs only, never user prose. */
export const ScheduleTick = z.strictObject({
  orgId: z.uuid(),
  personId: z.uuid(),
  scheduleId: z.uuid(),
  name: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[0-9A-Za-z][0-9A-Za-z._-]*$/),
  collection: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\w/-]{1,64}$/),
  scheduledAt: z.iso.datetime({ offset: true }),
});
export type ScheduleTick = z.infer<typeof ScheduleTick>;

export type OccurrenceStatus =
  | "claimed"
  /** For the person's Mac, which is not on the line. */
  | "waiting"
  | "dispatched"
  | "failed"
  | "skipped_paused"
  | "skipped_quiet"
  /** Its time has passed: another one is due, or it was for a day that is over. */
  | "skipped_missed"
  | "skipped_disabled";

export type TickOutcome = Exclude<OccurrenceStatus, "claimed" | "failed"> | "duplicate";

const REGION = /^[a-z]{2}-[a-z0-9-]+-\d$/;
const GROUP_NAME = /^[0-9A-Za-z_.-]{1,64}$/;
const SQS_ARN = /^arn:aws:sqs:([a-z]{2}-[a-z0-9-]+-\d):\d{12}:[\w.-]+\.fifo$/;
const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;
const SQS_URL_REGION = /^https:\/\/sqs\.([a-z]{2}-[a-z0-9-]+-\d)\.amazonaws\.com\//;
const ZONE = /^[A-Za-z][\w+-]*(\/[\w+-]+)*$/;
const SINGLE_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const DISPLAY_NAME_SUFFIX =
  /--[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/**
 * What the poller and the rest of the hub share. eve loads `agent/instrumentation/` apart from the
 * agent, so each has its own copy of this module, and a plain module variable would be two.
 */
type Shared = {
  warmNonce: string;
  deliver: Map<string, DeliverFn>;
  /** Verified UI action scope (for Settings routes that call schedule tools on an explicit click). */
  uiAction: AsyncLocalStorage<Person>;
  /** Lets schedule.disable()/delete() inside auth()/run() act under RLS while a tick is delivered. */
  delivery: AsyncLocalStorage<{ orgId: string; personId: string }>;
  /** The hub's own channel, once a request has handed it over (`keepChannel`). */
  channel?: Channel;
};
type Channel = Pick<RouteHandlerArgs, "from" | "attachSession" | "resolveSession">;
const SHARED = Symbol.for("oryxa.hub.scheduler");
const onProcess = globalThis as { [SHARED]?: Shared };
onProcess[SHARED] ??= {
  warmNonce: randomBytes(32).toString("hex"),
  deliver: new Map(),
  uiAction: new AsyncLocalStorage(),
  delivery: new AsyncLocalStorage(),
};
const shared = onProcess[SHARED];
const { warmNonce, uiAction: uiActionScope, delivery: deliveryScope } = shared;

/** Kept from a request: eve gives a channel's own functions to a request alone. */
export function keepChannel({ from, attachSession, resolveSession }: Channel): void {
  shared.channel = { from, attachSession, resolveSession };
}

/** Ephemeral per-process RAM nonce authenticating loopback cold-start warm requests. */
export const WARM_HEADER = "x-oryxa-schedule-warm";

/** Header set for internal loopback warm requests (never persisted or sent off-host). */
export function warmHeaders(): Record<string, string> {
  return { [WARM_HEADER]: warmNonce };
}

/** Verifies a cold-start warm request arrived over loopback with this process's RAM nonce. */
export function isValidWarmRequest(request: Request, requestIp: string | null): boolean {
  if (
    request.headers.has("cf-connecting-ip") ||
    request.headers.has("x-forwarded-for") ||
    request.headers.has("forwarded")
  ) {
    return false;
  }
  if (requestIp !== null && !LOOPBACK_IPS.has(requestIp)) return false;
  try {
    const url = new URL(request.url);
    if (!LOOPBACK_HOSTS.has(url.hostname)) return false;
  } catch {
    return false;
  }
  const supplied = request.headers.get(WARM_HEADER);
  if (!supplied) return false;
  const expectedBuf = Buffer.from(warmNonce, "utf8");
  const suppliedBuf = Buffer.from(supplied, "utf8");
  return expectedBuf.length === suppliedBuf.length && timingSafeEqual(expectedBuf, suppliedBuf);
}

/**
 * Runs a verified UI action (e.g. `PUT /eve/v1/hub/brief`) so schedule mutations authorized by the
 * person's explicit click in Settings can run under RLS without pausing for a chat approval card.
 */
export function withVerifiedUiAction<T>(person: Person, fn: () => Promise<T>): Promise<T> {
  return uiActionScope.run(person, fn);
}

/** Whether this runs on this person's own click on a page (`withVerifiedUiAction`), which is their yes. */
export function isOwnClick({ orgId, personId }: Person): boolean {
  const who = uiActionScope.getStore();
  return who?.orgId === orgId && who.personId === personId;
}

/** Returns the verified `{ orgId, personId }` scope of an active occurrence delivery, if any. */
export function activeDeliveryScope(): { orgId: string; personId: string } | undefined {
  return deliveryScope.getStore();
}

/**
 * Who a schedule's run acts as, looked up anew each time: only the person who set it, and nobody once
 * they are removed, which ends it.
 */
export async function scheduleOwner(context: {
  principal: { type: string; authenticator: string; principalId: string };
  payload: { orgId: string; personId: string };
  schedule: { disable(): Promise<unknown> };
}) {
  const { principal, payload, schedule } = context;
  const { orgId, personId } = payload;
  if (
    principal.type !== "user" ||
    principal.authenticator !== "workos" ||
    principal.principalId !== personId
  ) {
    return null;
  }
  const delivery = activeDeliveryScope();
  if (delivery && (delivery.orgId !== orgId || delivery.personId !== personId)) return null;
  const [row] = await transaction({ orgId, personId }, (query) =>
    query<{ id: string; role: string; removed_at: Date | null }>(
      "select id, role, removed_at from person where id = $1",
      [personId],
    ),
  );
  if (!row || row.removed_at !== null) {
    await schedule.disable();
    return null;
  }
  return { org_id: orgId, person_id: row.id, role: parseRole(row.role) };
}

/** EventBridge Scheduler settings from the environment, or null when scheduler is off. */
export function schedulerFromEnv(env: NodeJS.ProcessEnv = process.env): SchedulerSettings | null {
  const groupName = env.HUB_SCHEDULER_GROUP?.trim() || "";
  const queueArn = env.HUB_SCHEDULER_QUEUE_ARN?.trim() || "";
  const roleArn = env.HUB_SCHEDULER_ROLE_ARN?.trim() || "";
  const queueUrl = env.HUB_SCHEDULER_QUEUE_URL?.trim() || "";
  if (!groupName && !queueArn && !roleArn) return null;
  if (!groupName || !queueArn || !roleArn) {
    throw new Error(
      "HUB_SCHEDULER_GROUP, HUB_SCHEDULER_QUEUE_ARN, and HUB_SCHEDULER_ROLE_ARN must all be set together",
    );
  }
  if (!GROUP_NAME.test(groupName)) {
    throw new Error("HUB_SCHEDULER_GROUP is not a valid EventBridge Scheduler group name");
  }
  const arnMatch = SQS_ARN.exec(queueArn);
  if (!arnMatch) {
    throw new Error("HUB_SCHEDULER_QUEUE_ARN must be an AWS SQS FIFO queue ARN");
  }
  if (!ROLE_ARN.test(roleArn)) {
    throw new Error("HUB_SCHEDULER_ROLE_ARN must be an AWS IAM role ARN");
  }
  const region = arnMatch[1] as string;
  return { groupName, queueArn, queueUrl, roleArn, region };
}

/** The AWS region of a queue: by its ARN, its URL or the hub's own. */
export function queueRegion(url: string, env: NodeJS.ProcessEnv, arn = ""): string {
  const region =
    SQS_ARN.exec(arn.trim())?.[1] ??
    SQS_URL_REGION.exec(url)?.[1] ??
    env.AWS_REGION?.trim() ??
    "ap-south-1";
  if (!REGION.test(region)) {
    throw new Error("Unable to determine a valid AWS region for a queue of the hub's");
  }
  return region;
}

/** Queue URL and AWS region for the SQS FIFO schedule poller, or null when unset. */
export function schedulerQueueFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { queueUrl: string; region: string } | null {
  const queueUrl = env.HUB_SCHEDULER_QUEUE_URL?.trim();
  if (!queueUrl) return null;
  return { queueUrl, region: queueRegion(queueUrl, env, env.HUB_SCHEDULER_QUEUE_ARN) };
}

/** Validates an IANA time zone name such as `Asia/Kolkata` or `UTC`. */
export function isValidTimeZone(zone: string): boolean {
  if (!zone || zone.length > 64 || !ZONE.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Parses one numeric cron field (allowing `*`, `,`, `-`, `/` with numeric bounds only). */
function validateCronField(field: string, min: number, max: number, label: string): void {
  if (!field) throw new Error(`Invalid cron ${label}: empty field.`);
  const parts = field.split(",");
  for (const part of parts) {
    if (!part) throw new Error(`Invalid cron ${label}: empty list item.`);
    const slash = part.split("/");
    if (slash.length > 2) throw new Error(`Invalid cron ${label}: "${part}".`);
    const [base, stepRaw] = slash;
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw)) throw new Error(`Invalid cron ${label} step: "${stepRaw}".`);
      const step = Number(stepRaw);
      if (!Number.isSafeInteger(step) || step < 1 || step > max - min + 1) {
        throw new Error(`Invalid cron ${label} step: ${stepRaw}.`);
      }
    }
    if (base === "*") continue;
    const dash = (base ?? "").split("-");
    if (dash.length > 2) throw new Error(`Invalid cron ${label}: "${part}".`);
    const nums = dash.map((token) => {
      if (!/^\d+$/.test(token)) throw new Error(`Invalid cron ${label} token: "${token}".`);
      const value = Number(token);
      if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new Error(`Invalid cron ${label} value ${token} (expected ${min}-${max}).`);
      }
      return value;
    });
    if (nums.length === 2 && (nums[0] as number) > (nums[1] as number)) {
      throw new Error(`Invalid cron ${label} range: "${base}".`);
    }
  }
}

/** Shifts Unix weekday numbers (0=Sun..6=Sat) to AWS EventBridge Scheduler (1=Sun..7=Sat), preserving `/step`. */
function shiftUnixDowToAws(field: string): string {
  return field
    .split(",")
    .map((part) => {
      const [base, step] = part.split("/");
      const shiftedBase =
        base === "*"
          ? "*"
          : (base as string)
              .split("-")
              .map((token) => String(Number(token) + 1))
              .join("-");
      return step === undefined ? shiftedBase : `${shiftedBase}/${step}`;
    })
    .join(",");
}

/** Validates and normalizes an eve `ScheduleExpression` for AWS EventBridge Scheduler. */
export function validateScheduleExpression(expression: ScheduleExpression): ScheduleExpression {
  if (expression.timezone !== undefined && !isValidTimeZone(expression.timezone)) {
    throw new Error(`Invalid IANA timezone: "${expression.timezone}".`);
  }
  if (expression.type === "single") {
    const match = SINGLE_AT.exec(expression.at);
    if (!match) {
      throw new Error(
        `Invalid single schedule datetime "${expression.at}"; expected YYYY-MM-DDTHH:mm.`,
      );
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (
      month < 1 ||
      month > 12 ||
      hour > 23 ||
      minute > 59 ||
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw new Error(`Invalid calendar date or time in single schedule: "${expression.at}".`);
    }
    return {
      type: "single",
      at: expression.at,
      ...(expression.timezone !== undefined ? { timezone: expression.timezone } : {}),
    };
  }

  const normalizedCron = expression.cron.trim().replace(/\s+/gu, " ");
  const fields = normalizedCron.split(" ");
  if (fields.length !== 5) {
    throw new Error(`Cron expression must have 5 fields; got ${fields.length}.`);
  }
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  validateCronField(minute, 0, 59, "minute");
  validateCronField(hour, 0, 23, "hour");
  validateCronField(dom, 1, 31, "day-of-month");
  validateCronField(month, 1, 12, "month");
  validateCronField(dow, 0, 6, "day-of-week");
  if (dom !== "*" && dow !== "*") {
    throw new Error("Cron expression cannot constrain both day-of-month and day-of-week.");
  }
  if (
    expression.jitter !== undefined &&
    (!Number.isSafeInteger(expression.jitter) || expression.jitter < 1 || expression.jitter > 15)
  ) {
    throw new Error("Cron jitter must be a whole number of minutes from 1 through 15.");
  }
  return {
    type: "cron",
    cron: normalizedCron,
    ...(expression.timezone !== undefined ? { timezone: expression.timezone } : {}),
    ...(expression.jitter !== undefined ? { jitter: expression.jitter } : {}),
  };
}

/**
 * Converts a validated 5-field Unix cron or `single` ScheduleExpression to AWS EventBridge
 * Scheduler's 6-field `cron(min hour dom month dow *)` (with `?` on unused dom/dow and 1=Sun..7=Sat)
 * or `at(YYYY-MM-DDTHH:mm:00)`.
 */
export function toAwsScheduleExpression(expression: ScheduleExpression): string {
  const valid = validateScheduleExpression(expression);
  if (valid.type === "single") {
    return `at(${valid.at}:00)`;
  }
  const [minute, hour, dom, month, dow] = valid.cron.split(" ") as [
    string,
    string,
    string,
    string,
    string,
  ];
  // AWS EventBridge Scheduler forbids `*` in both dom and dow: exactly one must be `?`.
  if (dow === "*") {
    return `cron(${minute} ${hour} ${dom} ${month} ? *)`;
  }
  return `cron(${minute} ${hour} ? ${month} ${shiftUnixDowToAws(dow)} *)`;
}

function parseMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const match = HHMM.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Whether `now` falls inside the person's quiet hours `[quietStart, quietEnd)` in their IANA time
 * zone. Handles both same-day windows (e.g. `13:00`–`15:00`) and midnight-crossing windows (e.g.
 * `22:00`–`07:00`).
 */
export function isInQuietHours(
  now: Date,
  timeZone: string | null | undefined,
  quietStart: string | null | undefined,
  quietEnd: string | null | undefined,
): boolean {
  const start = parseMinutes(quietStart);
  const end = parseMinutes(quietEnd);
  if (start === null || end === null || start === end) return false;
  const current = parseMinutes(localTimeInTimeZone(now, timeZone)) ?? 0;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

/** Whether a time of day, `HH:MM`, is in quiet hours: every tick there is skipped. */
export const isQuietAt = (
  time: string,
  quietStart: string | null | undefined,
  quietEnd: string | null | undefined,
) => isInQuietHours(new Date(`2026-01-01T${time}:00Z`), "UTC", quietStart, quietEnd);

/** Time of day (`HH:MM`) of `now` in the given IANA time zone (default UTC). */
export const localTimeInTimeZone = (now: Date, timeZone: string | null | undefined) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);

/** Past this, what a clock began says that it is late. */
const LATE_MS = 10 * 60_000;

/** The time of day it was due, where the person is, when it comes so late that it has to say so. */
export const lateSince = (due: Date, now: Date, timeZone: string | null | undefined) =>
  now.getTime() - due.getTime() > LATE_MS ? localTimeInTimeZone(due, timeZone) : undefined;

/** How many minutes until the clock next shows `HH:MM` there. */
export const minutesUntil = (time: string, now: Date, timeZone: string | null | undefined) =>
  ((parseMinutes(time) ?? 0) - (parseMinutes(localTimeInTimeZone(now, timeZone)) ?? 0) + 1440) %
  1440;

/** Calendar date (`YYYY-MM-DD`) of `now` in the given IANA time zone (default UTC). */
export function localDateInTimeZone(now: Date, timeZone: string | null | undefined): string {
  const zone = timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/** The day that somebody is away until, for as long as it has not begun where they are; "" from then on. */
export const stillAway = (until: string, timeZone: string | null, now = new Date()): string =>
  until > localDateInTimeZone(now, timeZone) ? until : "";

/** Parses and strictly validates an SQS schedule tick body (IDs only). */
export function parseScheduleTick(body: string | undefined): ScheduleTick | null {
  if (!body) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const checked = ScheduleTick.safeParse(parsed);
  return checked.success ? checked.data : null;
}

/** Updates one `schedule_occurrence` row's status (and optional session id) under forced RLS. */
export async function markOccurrenceStatus(
  scope: { orgId: string; personId: string },
  scheduleId: string,
  executionId: string,
  status: OccurrenceStatus,
  sessionId?: string,
  onlyIf?: OccurrenceStatus,
): Promise<void> {
  await transaction(scope, (query) =>
    query(
      `update schedule_occurrence
          set status = $3,
              session_id = coalesce($4, session_id),
              updated_at = now()
        where schedule_id = $1 and execution_id = $2 and status = coalesce($5, status)`,
      [scheduleId, executionId, status, sessionId ?? null, onlyIf ?? null],
    ),
  );
}

type ScheduleDbRow = {
  id: string;
  org_id: string;
  person_id: string;
  collection: string;
  namespace: string;
  name: string;
  display_name: string;
  expression: string;
  expression_json: ScheduleExpression;
  time_zone: string;
  enabled: boolean;
  state: ScheduleState;
  payload: unknown;
  creator: unknown;
  clock_name: string;
  removed_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

function displayNameOf(name: string): string {
  return name.replace(DISPLAY_NAME_SUFFIX, "");
}

function creatorOf(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return {};
  const envelope = (payload as { envelope?: { principal?: unknown } }).envelope;
  return envelope?.principal ?? {};
}

function toScheduleRecord(row: ScheduleDbRow): ScheduleRecord {
  const expression =
    row.expression_json && typeof row.expression_json === "object" && "type" in row.expression_json
      ? row.expression_json
      : ({
          type: "cron",
          cron: row.expression,
          ...(row.time_zone ? { timezone: row.time_zone } : {}),
        } as ScheduleExpression);
  return {
    scheduleId: row.id,
    name: row.name,
    displayName: row.display_name || displayNameOf(row.name),
    expression,
    state: row.state,
    createdAt: row.created_at.getTime(),
    updatedAt: row.updated_at.getTime(),
  };
}

function isAwsNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    ((error as { name?: string }).name === "ResourceNotFoundException" ||
      (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404)
  );
}

function isPermanentDeliveryDenial(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "PermanentScheduleMessageError" ||
    error.message.includes('Scheduled execution is no longer authorized: "auth" returned null') ||
    error.message.includes("Scheduled execution auth must resolve the schedule creator")
  );
}

export const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

let cachedSchedulerClient: { region: string; client: SchedulerSdkClient } | undefined;

async function defaultSchedulerClient(region: string): Promise<SchedulerSdkClient> {
  if (cachedSchedulerClient?.region === region) return cachedSchedulerClient.client;
  const { SchedulerClient } = await import("@aws-sdk/client-scheduler");
  const client = new SchedulerClient({ region });
  cachedSchedulerClient = { region, client };
  return client;
}

function awsScheduleCommandInput(
  settings: SchedulerSettings,
  row: {
    id: string;
    org_id: string;
    person_id: string;
    collection: string;
    name: string;
    clock_name: string;
    state: ScheduleState;
    expression_json: ScheduleExpression;
  },
) {
  const expr = validateScheduleExpression(row.expression_json);
  return {
    Name: row.clock_name,
    GroupName: settings.groupName,
    ScheduleExpression: toAwsScheduleExpression(expr),
    ScheduleExpressionTimezone: expr.timezone ?? "UTC",
    State: row.state === "active" ? ("ENABLED" as const) : ("DISABLED" as const),
    FlexibleTimeWindow:
      expr.type === "cron" && expr.jitter !== undefined
        ? { Mode: "FLEXIBLE" as const, MaximumWindowInMinutes: expr.jitter }
        : { Mode: "OFF" as const },
    ...(expr.type === "single" ? { ActionAfterCompletion: "DELETE" as const } : {}),
    Target: {
      Arn: settings.queueArn,
      RoleArn: settings.roleArn,
      SqsParameters: { MessageGroupId: row.person_id },
      // Omit <aws.scheduler.execution-id> so SQS FIFO content_based_deduplication drops retries.
      // IDs only — never user prompts, emails, or prose.
      Input: JSON.stringify({
        orgId: row.org_id,
        personId: row.person_id,
        scheduleId: row.id,
        name: row.name,
        collection: row.collection,
        scheduledAt: "<aws.scheduler.scheduled-time>",
      }),
    },
  };
}

/** Asks this same hub, over loopback, for what only one of its requests has. */
async function warmUp(port = Number(process.env.PORT) || 3000, signal?: AbortSignal) {
  const url = `http://127.0.0.1:${port}/eve/v1/internal/schedules/warm`;
  let lastError: unknown;
  // Brief retry while the HTTP server finishes binding on cold container start.
  for (const delay of [0, 250, 750]) {
    if (delay > 0) await sleep(delay, undefined, { signal });
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: warmHeaders(),
        signal: signal ?? AbortSignal.timeout(5_000),
      });
      if (response.ok) return;
      lastError = new Error(`Warm endpoint answered ${response.status}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Schedule warm-up failed.");
}

async function channel(): Promise<Channel> {
  if (!shared.channel) await warmUp();
  if (!shared.channel) throw new Error("The hub did not hand over its channel.");
  return shared.channel;
}

/**
 * The hub's own channel, for a schedule that goes on in a chat it began before: what eve hands a schedule's
 * `run` (`to`) begins a new session every time, whatever the address.
 */
export const hubChannel = async (): Promise<Channel["from"]> => (await channel()).from;

/** The session that is at an address of that channel's now. */
export const sessionThere = async (address: string): Promise<Session | undefined> =>
  (await channel()).resolveSession(address);

/** One of eve's sessions by its id, where no request is at hand to attach it. */
export const hubSession = async (id: string): Promise<Session> =>
  (await channel()).attachSession(id);

/** Whoever claimed it is at it now, or died a moment ago. */
class TickHeld extends Error {
  override name = "TickHeld";
}
/** How often what waited for a Mac is tried while one is there, as the queue does with a tick. */
const TRIES = 5;

export type EventBridgeProviderOptions = {
  /** Explicit settings override (`null` forces Postgres-only; `undefined` reads process.env). */
  settings?: SchedulerSettings | null;
  /** Optional stand-in EventBridge Scheduler SDK client for tests. */
  schedulerClient?: SchedulerSdkClient;
  /** Optional loopback HTTP port for cold-start warm-up (defaults to PORT or 3000). */
  port?: number;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
  /** Where eve's delivery callbacks are kept; its own map unless given one. */
  deliver?: Map<string, DeliverFn>;
  /** How long until what waited for a Mac, and failed, is tried again; a minute unless given. */
  againMs?: number;
  /** Optional warm hook override for unit tests without an HTTP server. */
  warm?: (collection: string, signal?: AbortSignal) => Promise<void>;
};

/** When a schedule last changed, to the microsecond, which a `Date` does not hold. */
const CHANGED_AT = "(extract(epoch from updated_at) * 1000000)::bigint::text";

/**
 * Dynamic schedule provider backed by Postgres `schedule` (under forced RLS) and AWS EventBridge
 * Scheduler clocks delivering IDs-only ticks to SQS FIFO.
 *
 * When `HUB_SCHEDULER_GROUP` is unset (`eve dev` or `var.scheduler = false`), persists schedules in
 * Postgres and supports manual `invoke()` without calling AWS.
 */
export class EventBridgeScheduleProvider implements ScheduleProvider {
  readonly kind = "aws-eventbridge-scheduler";
  // `#`, not `private`: eve refuses a provider with an own key it does not know.
  readonly #deliverByCollection: Map<string, DeliverFn>;
  readonly #warmInFlight = new Map<string, Promise<void>>();
  readonly #opCache = new Map<string, unknown>();
  readonly #options: EventBridgeProviderOptions;

  constructor(options: EventBridgeProviderOptions = {}) {
    this.#options = options;
    this.#deliverByCollection = options.deliver ?? new Map();
  }

  validateExpression(expression: ScheduleExpression): void {
    validateScheduleExpression(expression);
  }

  /** Registers an eve `target.deliver` callback for `collection` (used by tests and caching). */
  bindDeliver(collection: string, deliver: DeliverFn): void {
    this.#deliverByCollection.set(collection, deliver);
  }

  /** Returns the currently cached `target.deliver` callback for `collection`, if bound. */
  getDeliver(collection: string): DeliverFn | undefined {
    return this.#deliverByCollection.get(collection);
  }

  /** Clears cached `target.deliver` bindings (for cold-start tests). */
  clearDeliver(): void {
    this.#deliverByCollection.clear();
  }

  private captureTarget(context: ScheduleProviderContext): void {
    if (context.target.deliver) {
      this.#deliverByCollection.set(context.collection, context.target.deliver);
    }
  }

  private currentScope(): { orgId: string; personId: string } | null {
    const ui = uiActionScope.getStore();
    if (ui) return { orgId: ui.orgId, personId: ui.personId };
    const delivery = deliveryScope.getStore();
    if (delivery) return delivery;
    const person = personOf(getCurrentAuth());
    return person ? { orgId: person.orgId, personId: person.personId } : null;
  }

  private requireScope(): { orgId: string; personId: string } {
    const scope = this.currentScope();
    if (!scope) throw new Error("Only a signed-in person can manage schedules.");
    return scope;
  }

  private resolveSettings(): SchedulerSettings | null {
    if (this.#options.settings !== undefined) return this.#options.settings;
    return schedulerFromEnv();
  }

  private async awsClient(settings: SchedulerSettings): Promise<SchedulerSdkClient> {
    return this.#options.schedulerClient ?? defaultSchedulerClient(settings.region);
  }

  private rememberOp<T>(operationId: string, value: T): T {
    if (this.#opCache.size >= 512) {
      const oldest = this.#opCache.keys().next().value;
      if (oldest !== undefined) this.#opCache.delete(oldest);
    }
    this.#opCache.set(operationId, value);
    return value;
  }

  async create<TPayload>(
    context: ScheduleProviderContext,
    schedule: ScheduleCreate<TPayload>,
  ): Promise<ScheduleRecord> {
    this.captureTarget(context);
    if (this.#opCache.has(context.operationId)) {
      return this.#opCache.get(context.operationId) as ScheduleRecord;
    }
    const scope = this.requireScope();
    const expr = validateScheduleExpression(schedule.expression);
    const exprText = expr.type === "cron" ? expr.cron : expr.at;
    const timeZone = expr.timezone ?? "UTC";
    const displayName = displayNameOf(schedule.name);
    const creator = creatorOf(schedule.payload);

    const [row] = await transaction(scope, (query) =>
      query<ScheduleDbRow>(
        `with new_id as (select uuidv7() as id)
         insert into schedule (
           id, org_id, person_id, collection, namespace, name, display_name,
           expression, expression_json, time_zone, enabled, state,
           payload, creator, clock_name
         )
         select
           id, $1, $2, $3, $4, $5, $6,
           $7, $8::jsonb, $9, true, 'active',
           $10::jsonb, $11::jsonb, 's-' || id::text
         from new_id
         returning *`,
        [
          scope.orgId,
          scope.personId,
          context.collection,
          context.namespace,
          schedule.name,
          displayName,
          exprText,
          JSON.stringify(expr),
          timeZone,
          JSON.stringify(schedule.payload),
          JSON.stringify(creator),
        ],
      ),
    );
    if (!row) throw new Error("Failed to insert schedule row.");

    const settings = this.resolveSettings();
    if (settings) {
      try {
        const client = await this.awsClient(settings);
        const { CreateScheduleCommand } = await import("@aws-sdk/client-scheduler");
        await client.send(new CreateScheduleCommand(awsScheduleCommandInput(settings, row)), {
          abortSignal: context.abortSignal,
        });
      } catch (error) {
        // Keep Postgres and EventBridge consistent: a create that timed out may still have made the
        // clock, and the row goes with it.
        await this.#deleteClock(settings, row.clock_name).catch(() => {});
        await transaction(scope, (query) =>
          query(
            `update schedule
                set enabled = false, state = 'inactive', removed_at = now(), updated_at = now()
              where id = $1`,
            [row.id],
          ),
        ).catch(() => {});
        throw error;
      }
    }

    await publish({
      id: eventId("schedule.created", row.id),
      version: 1,
      time: (this.#options.now?.() ?? new Date()).toISOString(),
      org: scope.orgId,
      person: scope.personId,
      type: "schedule.created",
      data: { schedule: row.id, collection: context.collection },
    });

    return this.rememberOp(context.operationId, toScheduleRecord(row));
  }

  async list(context: ScheduleProviderContext, queryInput: ScheduleList): Promise<SchedulePage> {
    this.captureTarget(context);
    const scope = this.currentScope();
    // Loopback warm-up calls `list` with a service principal to bind `target.deliver` cleanly.
    if (!scope) return { cursor: null, data: [] };

    const limit = queryInput.limit ?? 20;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Schedule list limit must be an integer from 1 through 100.");
    }
    const offset = queryInput.cursor === undefined ? 0 : Number(queryInput.cursor);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error("Invalid schedule cursor.");
    }

    const rows = await transaction(scope, (query) =>
      query<ScheduleDbRow>(
        `select * from schedule
          where collection = $1 and namespace = $2 and removed_at is null
          order by name asc
          limit $3 offset $4`,
        [context.collection, context.namespace, limit + 1, offset],
      ),
    );
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    return {
      cursor: hasMore ? String(offset + pageRows.length) : null,
      data: pageRows.map(toScheduleRecord),
    };
  }

  async get(context: ScheduleProviderContext, name: string): Promise<ScheduleRecord | null> {
    this.captureTarget(context);
    const scope = this.currentScope();
    if (!scope) return null;
    const [row] = await transaction(scope, (query) =>
      query<ScheduleDbRow>(
        `select * from schedule
          where collection = $1 and namespace = $2 and name = $3 and removed_at is null`,
        [context.collection, context.namespace, name],
      ),
    );
    return row ? toScheduleRecord(row) : null;
  }

  async getPayload(context: ScheduleProviderContext, name: string): Promise<unknown> {
    this.captureTarget(context);
    const scope = this.currentScope();
    if (!scope) return null;
    const [row] = await transaction(scope, (query) =>
      query<{ payload: unknown }>(
        `select payload from schedule
          where collection = $1 and namespace = $2 and name = $3 and removed_at is null`,
        [context.collection, context.namespace, name],
      ),
    );
    return row?.payload ?? null;
  }

  /**
   * What is done to one schedule goes one after another, whoever asks: a change that ran beside a removal
   * would make the clock anew that the removal had just deleted, and nothing would ever stop it.
   */
  #alone<T>(
    { collection, namespace }: ScheduleProviderContext,
    name: string,
    next: () => Promise<T>,
  ) {
    return oneAtATime(`schedule ${collection} ${namespace} ${name}`, next);
  }

  update<TPayload>(
    context: ScheduleProviderContext,
    name: string,
    patch: SchedulePatch<TPayload>,
  ): Promise<ScheduleRecord> {
    return this.#alone(context, name, () => this.#update(context, name, patch));
  }

  enable(context: ScheduleProviderContext, name: string): Promise<ScheduleRecord> {
    return this.#alone(context, name, () => this.#setState(context, name, "active"));
  }

  disable(context: ScheduleProviderContext, name: string): Promise<ScheduleRecord> {
    return this.#alone(context, name, () => this.#setState(context, name, "inactive"));
  }

  delete(context: ScheduleProviderContext, name: string): Promise<boolean> {
    return this.#alone(context, name, () => this.#delete(context, name));
  }

  async #update<TPayload>(
    context: ScheduleProviderContext,
    name: string,
    patch: SchedulePatch<TPayload>,
  ): Promise<ScheduleRecord> {
    this.captureTarget(context);
    if (this.#opCache.has(context.operationId)) {
      return this.#opCache.get(context.operationId) as ScheduleRecord;
    }
    const scope = this.requireScope();
    const nextExpr =
      patch.expression !== undefined ? validateScheduleExpression(patch.expression) : undefined;

    const [current] = await transaction(scope, (query) =>
      query<ScheduleDbRow>(
        `select * from schedule
          where collection = $1 and namespace = $2 and name = $3 and removed_at is null`,
        [context.collection, context.namespace, name],
      ),
    );
    if (!current) throw new Error(`Schedule ${JSON.stringify(name)} was not found.`);

    const mergedExpr = nextExpr ?? current.expression_json;
    const mergedPayload = patch.payload !== undefined ? patch.payload : current.payload;
    const mergedCreator = patch.payload !== undefined ? creatorOf(patch.payload) : current.creator;
    const exprText = mergedExpr.type === "cron" ? mergedExpr.cron : mergedExpr.at;
    const timeZone = mergedExpr.timezone ?? "UTC";

    const settings = this.resolveSettings();
    if (settings && current.state !== "completed") {
      await this.syncAwsClock(
        settings,
        { ...current, expression_json: mergedExpr },
        context.abortSignal,
        true,
      );
    }

    const [updated] = await transaction(scope, (query) =>
      query<ScheduleDbRow & { changed_at: string }>(
        `update schedule
            set expression = $2,
                expression_json = $3::jsonb,
                time_zone = $4,
                payload = $5::jsonb,
                creator = $6::jsonb,
                updated_at = now()
          where id = $1 and removed_at is null and state = $7
         returning *, ${CHANGED_AT} as changed_at`,
        [
          current.id,
          exprText,
          JSON.stringify(mergedExpr),
          timeZone,
          JSON.stringify(mergedPayload),
          JSON.stringify(mergedCreator),
          // One that comes once can have come while AWS was asked, and then it does not come again.
          current.state,
        ],
      ),
    );
    if (!updated) {
      if (settings) await this.#stopClockOfRemoved(scope, settings, current);
      throw new Error(`Schedule ${JSON.stringify(name)} was not found.`);
    }

    await publish({
      id: eventId("schedule.changed", updated.id, updated.changed_at),
      version: 1,
      time: (this.#options.now?.() ?? new Date()).toISOString(),
      org: scope.orgId,
      person: scope.personId,
      type: "schedule.changed",
      data: { schedule: updated.id, collection: context.collection },
    });

    return this.rememberOp(context.operationId, toScheduleRecord(updated));
  }

  async #setState(
    context: ScheduleProviderContext,
    name: string,
    state: "active" | "inactive",
  ): Promise<ScheduleRecord> {
    this.captureTarget(context);
    if (this.#opCache.has(context.operationId)) {
      return this.#opCache.get(context.operationId) as ScheduleRecord;
    }
    const scope = this.requireScope();

    const [current] = await transaction(scope, (query) =>
      query<ScheduleDbRow>(
        `select * from schedule
          where collection = $1 and namespace = $2 and name = $3 and removed_at is null`,
        [context.collection, context.namespace, name],
      ),
    );
    if (!current) throw new Error(`Schedule ${JSON.stringify(name)} was not found.`);

    const settings = this.resolveSettings();
    if (settings) {
      await this.syncAwsClock(
        settings,
        { ...current, state },
        context.abortSignal,
        state === "active",
      );
    }

    const enabled = state === "active";
    const [updated] = await transaction(scope, (query) =>
      query<ScheduleDbRow & { changed_at: string }>(
        `update schedule
            set state = $2,
                enabled = $3,
                updated_at = now()
          where id = $1 and removed_at is null
         returning *, ${CHANGED_AT} as changed_at`,
        [current.id, state, enabled],
      ),
    );
    if (!updated) {
      if (settings) await this.#stopClockOfRemoved(scope, settings, current);
      throw new Error(`Schedule ${JSON.stringify(name)} was not found.`);
    }

    await publish({
      id: eventId("schedule.changed", updated.id, updated.changed_at),
      version: 1,
      time: (this.#options.now?.() ?? new Date()).toISOString(),
      org: scope.orgId,
      person: scope.personId,
      type: "schedule.changed",
      data: { schedule: updated.id, collection: context.collection },
    });

    return this.rememberOp(context.operationId, toScheduleRecord(updated));
  }

  async #delete(context: ScheduleProviderContext, name: string): Promise<boolean> {
    this.captureTarget(context);
    if (this.#opCache.has(context.operationId)) {
      return this.#opCache.get(context.operationId) as boolean;
    }
    const scope = this.requireScope();

    const [current] = await transaction(scope, (query) =>
      query<ScheduleDbRow & { changed_at: string }>(
        `select *, ${CHANGED_AT} as changed_at from schedule
          where collection = $1 and namespace = $2 and name = $3 and removed_at is null`,
        [context.collection, context.namespace, name],
      ),
    );
    if (!current) return this.rememberOp(context.operationId, false);

    // Delete the EventBridge clock before marking Postgres removed so a failed AWS call never
    // leaves an orphaned clock firing after the row looks deleted.
    const settings = this.resolveSettings();
    if (settings) {
      await this.#deleteClock(settings, current.clock_name, context.abortSignal);
    }

    const [removed] = await transaction(scope, (query) =>
      query<{ id: string }>(
        `update schedule
            set enabled = false,
                state = 'inactive',
                removed_at = now(),
                updated_at = now()
          where id = $1 and removed_at is null and ${CHANGED_AT} = $2
         returning id`,
        [current.id, current.changed_at],
      ),
    );
    // Changed since it was read, and so perhaps with a clock again.
    if (!removed) return this.#delete(context, name);
    await publish({
      id: eventId("schedule.removed", current.id),
      version: 1,
      time: (this.#options.now?.() ?? new Date()).toISOString(),
      org: scope.orgId,
      person: scope.personId,
      type: "schedule.removed",
      data: { schedule: current.id, collection: context.collection },
    });
    return this.rememberOp(context.operationId, true);
  }

  async invoke(context: ScheduleProviderContext, name: string): Promise<void> {
    this.captureTarget(context);
    const scope = this.requireScope();
    const [row] = await transaction(scope, (query) =>
      query<ScheduleDbRow>(
        `select * from schedule
          where collection = $1 and namespace = $2 and name = $3 and removed_at is null`,
        [context.collection, context.namespace, name],
      ),
    );
    if (!row) throw new Error(`Schedule ${JSON.stringify(name)} was not found.`);
    if (row.state === "completed") {
      throw new Error(`Completed schedule ${JSON.stringify(name)} cannot be invoked.`);
    }

    const executionId = `manual:${context.operationId}`;
    const scheduledAt = (this.#options.now?.() ?? new Date()).toISOString();
    const claimed = await transaction(scope, (query) =>
      query<{ schedule_id: string }>(
        `insert into schedule_occurrence (
           schedule_id, execution_id, org_id, person_id, scheduled_at, status
         )
         values ($1, $2, $3, $4, $5::timestamptz, 'claimed')
         on conflict (schedule_id, execution_id) do nothing
         returning schedule_id`,
        [row.id, executionId, scope.orgId, scope.personId, scheduledAt],
      ),
    );
    if (claimed.length === 0) return;

    const deliver = context.target.deliver ?? this.#deliverByCollection.get(context.collection);
    if (!deliver) return;

    try {
      await deliveryScope.run(scope, () =>
        deliver({
          payload: row.payload,
          occurrence: { executionId, name: row.name, scheduleId: row.id, scheduledAt },
        }),
      );
      await markOccurrenceStatus(scope, row.id, executionId, "dispatched", undefined, "claimed");
    } catch (error) {
      await markOccurrenceStatus(scope, row.id, executionId, "failed", undefined, "claimed").catch(
        () => {},
      );
      throw error;
    }
  }

  /** Two hubs may do both at once after all (`oneAtATime`), and then the change has made the clock anew. */
  async #stopClockOfRemoved(
    scope: { orgId: string; personId: string },
    settings: SchedulerSettings,
    { id, clock_name }: ScheduleDbRow,
  ) {
    const [kept] = await transaction(scope, (query) =>
      query("select id from schedule where id = $1 and removed_at is null", [id]),
    );
    if (!kept) await this.#deleteClock(settings, clock_name);
  }

  async #deleteClock(settings: SchedulerSettings, name: string, abortSignal?: AbortSignal) {
    const client = await this.awsClient(settings);
    const { DeleteScheduleCommand } = await import("@aws-sdk/client-scheduler");
    try {
      await client.send(new DeleteScheduleCommand({ GroupName: settings.groupName, Name: name }), {
        abortSignal,
      });
    } catch (error) {
      if (!isAwsNotFound(error)) throw error;
    }
  }

  private async syncAwsClock(
    settings: SchedulerSettings,
    row: ScheduleDbRow,
    abortSignal: AbortSignal | undefined,
    recreateIfMissing: boolean,
  ): Promise<void> {
    const client = await this.awsClient(settings);
    const { CreateScheduleCommand, UpdateScheduleCommand } = await import(
      "@aws-sdk/client-scheduler"
    );
    const input = awsScheduleCommandInput(settings, row);
    try {
      await client.send(new UpdateScheduleCommand(input), { abortSignal });
    } catch (error) {
      if (!isAwsNotFound(error)) throw error;
      if (recreateIfMissing) {
        await client.send(new CreateScheduleCommand(input), { abortSignal });
      }
    }
  }

  /**
   * Ensures `target.deliver` is bound for `collection`, warming via the loopback-only internal
   * endpoint after a cold boot when no tool call has bound it yet.
   */
  async ensureDeliver(collection: string, signal?: AbortSignal): Promise<DeliverFn> {
    const existing = this.#deliverByCollection.get(collection);
    if (existing) return existing;

    let warming = this.#warmInFlight.get(collection);
    if (!warming) {
      warming = (async () => {
        if (this.#options.warm) {
          await this.#options.warm(collection, signal);
          return;
        }
        await warmUp(this.#options.port, signal);
      })().finally(() => {
        this.#warmInFlight.delete(collection);
      });
      this.#warmInFlight.set(collection, warming);
    }

    await warming;
    const bound = this.#deliverByCollection.get(collection);
    if (!bound) throw new Error(`Schedule target.deliver was not bound for "${collection}".`);
    return bound;
  }

  /**
   * Processes one SQS FIFO schedule tick with Postgres exactly-once claiming.
   * Returns a settled outcome when the SQS message should be deleted, or throws on transient error
   * so SQS FIFO redelivers up to `maxReceiveCount = 5` -> DLQ. One that is `waiting` for the person's
   * Mac is off the queue too, and `deliverWaiting` processes it again. One that fails is left as `onFail`.
   */
  async processTick(
    tick: ScheduleTick,
    signal?: AbortSignal,
    onFail: "failed" | "waiting" = "failed",
  ): Promise<TickOutcome> {
    const scope = { orgId: tick.orgId, personId: tick.personId };
    const executionId = `tick:${tick.scheduledAt}`;

    const claimed = await transaction(scope, async (query) => {
      const [row] = await query<ScheduleDbRow>(
        `select * from schedule where id = $1 and collection = $2 and name = $3`,
        [tick.scheduleId, tick.collection, tick.name],
      );
      if (!row) return { kind: "missing" as const };

      // A hub that died after its claim leaves it `claimed`; SQS redelivers after 2 minutes, and that
      // redelivery takes it over. eve's idempotency key keeps a send that did go out to one session.
      const [won] = await query<{ claim: string }>(
        `insert into schedule_occurrence (
           schedule_id, execution_id, org_id, person_id, scheduled_at, status
         )
         values ($1, $2, $3, $4, $5::timestamptz, 'claimed')
         on conflict (schedule_id, execution_id) do update
           set status = 'claimed', updated_at = now()
           where schedule_occurrence.status in ('failed', 'waiting')
              or (schedule_occurrence.status = 'claimed'
                  and schedule_occurrence.updated_at < now() - interval '1 minute')
         returning updated_at::text as claim`,
        [row.id, executionId, tick.orgId, tick.personId, tick.scheduledAt],
      );
      if (!won) {
        const [held] = await query<{ status: OccurrenceStatus }>(
          "select status from schedule_occurrence where schedule_id = $1 and execution_id = $2",
          [row.id, executionId],
        );
        if (held?.status === "claimed") return { kind: "held" as const };
        return { kind: "duplicate" as const };
      }

      // Moved to later since this was sent: one that failed comes again, and one can wait for a Mac.
      const { expression_json: when } = row;
      const due = new Date(tick.scheduledAt);
      const isMoved =
        when?.type === "single" &&
        `${localDateInTimeZone(due, when.timezone)}T${localTimeInTimeZone(due, when.timezone)}` <
          when.at;
      if (row.removed_at !== null || row.state !== "active" || !row.enabled || isMoved) {
        await query(
          `update schedule_occurrence
              set status = 'skipped_disabled', updated_at = now()
            where schedule_id = $1 and execution_id = $2`,
          [row.id, executionId],
        );
        return { kind: "skipped_disabled" as const };
      }
      return { kind: "claimed" as const, row, claim: won.claim };
    });

    if (claimed.kind === "missing" || claimed.kind === "skipped_disabled") {
      return "skipped_disabled";
    }
    if (claimed.kind === "duplicate") return "duplicate";
    // Whoever holds it may yet die, so it stays on the queue until they are done.
    if (claimed.kind === "held") throw new TickHeld("Another hub is delivering this tick.");

    const { row, claim } = claimed;
    try {
      const deliver = await this.ensureDeliver(tick.collection, signal);
      await deliveryScope.run(scope, () =>
        deliver({
          payload: row.payload,
          occurrence: {
            executionId,
            name: row.name,
            scheduleId: row.id,
            scheduledAt: tick.scheduledAt,
          },
        }),
      );
      const [occ] = await transaction(scope, (query) =>
        query<{ status: OccurrenceStatus; claim: string }>(
          `select status, updated_at::text as claim from schedule_occurrence
            where schedule_id = $1 and execution_id = $2`,
          [row.id, executionId],
        ),
      );
      // It waits, or a Mac came and `deliverWaiting` has it now. Not the end of a one-off, then.
      if (occ?.status === "waiting" || (occ?.status === "claimed" && occ.claim !== claim))
        return "waiting";

      const completedSingle =
        row.expression_json?.type === "single"
          ? await transaction(scope, (query) =>
              query<{ changed_at: string }>(
                `update schedule
                    set state = 'completed', enabled = false, updated_at = now()
                  where id = $1 and state = 'active' and expression_json = $2::jsonb
                 returning ${CHANGED_AT} as changed_at`,
                // Moved as it came, it comes again.
                [row.id, JSON.stringify(row.expression_json)],
              ),
            )
          : [];
      if (completedSingle[0]) {
        await publish({
          id: eventId("schedule.changed", row.id, completedSingle[0].changed_at),
          version: 1,
          time: (this.#options.now?.() ?? new Date()).toISOString(),
          org: scope.orgId,
          person: scope.personId,
          type: "schedule.changed",
          data: { schedule: row.id, collection: tick.collection },
        });
      }
      await markOccurrenceStatus(scope, row.id, executionId, "dispatched", undefined, "claimed");
      const status = occ?.status;
      return !status || status === "claimed" || status === "failed" ? "dispatched" : status;
    } catch (error) {
      if (isPermanentDeliveryDenial(error)) {
        await markOccurrenceStatus(scope, row.id, executionId, "skipped_disabled").catch(() => {});
        return "skipped_disabled";
      }
      // Only if claimed: one whose turn ran and failed has said so by now, and must not run again.
      await markOccurrenceStatus(scope, row.id, executionId, onFail, undefined, "claimed").catch(
        () => {},
      );
      throw error;
    }
  }

  /**
   * Runs what came due while the person's Mac was away, now that one is on the line: of each schedule the
   * newest, as the older ones are no news any more. No queue has it any longer, so what fails is tried
   * again from here, and so is one still `claimed`, which a hub that died may have left. Never throws.
   */
  async deliverWaiting(person: Person, tries = TRIES): Promise<void> {
    const scope = { orgId: person.orgId, personId: person.personId };
    let [again, left] = [false, tries - 1];
    const failed = (error: unknown, id?: string) => {
      again = true;
      if (error instanceof TickHeld) return;
      const { personId } = person;
      console.error("scheduler: waiting not run", { id, personId, error: errorName(error) });
    };
    const due = await transaction(scope, async (query) => {
      // Before the newest runs, so that a second Mac that comes meanwhile takes none of them for it. One
      // that a dead hub left goes too, by the same minute as in `processTick`.
      await query(
        `update schedule_occurrence o set status = 'skipped_missed', updated_at = now()
          where o.execution_id like 'tick:%'
            and (o.status = 'waiting'
                 or (o.status = 'claimed' and o.updated_at < now() - interval '1 minute'))
            and exists (
              select 1 from schedule_occurrence n
               where n.schedule_id = o.schedule_id and n.execution_id like 'tick:%'
                 and n.status in ('waiting', 'claimed', 'dispatched')
                 and n.scheduled_at > o.scheduled_at)`,
      );
      return query<{ id: string; name: string; collection: string; execution_id: string }>(
        `select distinct on (s.id) s.id, s.name, s.collection, o.execution_id
           from schedule_occurrence o join schedule s on s.id = o.schedule_id
          where o.execution_id like 'tick:%' and o.status in ('waiting', 'claimed')
          order by s.id, o.scheduled_at desc`,
      );
    }).catch((error) => {
      failed(error);
      // No try of anything: whoever waits still waits once the database is back.
      left = tries;
      return [];
    });
    for (const { id, name, collection, execution_id } of due) {
      const scheduledAt = execution_id.slice("tick:".length);
      const tick = { ...scope, scheduleId: id, name, collection, scheduledAt };
      // After the last try it stays `failed`, and Today says that it did not work.
      await this.processTick(tick, undefined, tries > 1 ? "waiting" : "failed").catch((error) =>
        failed(error, id),
      );
    }
    if (again && left > 0)
      setTimeout(
        () => void this.deliverWaiting(person, left),
        this.#options.againMs ?? 60_000,
      ).unref();
  }
}

/** Shared hub schedule provider used by `agent/schedules/` and the SQS FIFO poller. */
export const hubScheduleProvider = new EventBridgeScheduleProvider({
  deliver: onProcess[SHARED].deliver,
});

/** For one call to the provider outside eve, which gives one only to a tool and to a run. */
export const contextFor = (
  where: Pick<ScheduleProviderContext, "collection" | "namespace">,
): ScheduleProviderContext => ({
  ...{ ...where, operationId: randomUUID(), target: { key: "oryxa-hub" } },
  abortSignal: AbortSignal.timeout(10_000),
});

/**
 * Moves the person's brief, reminders and tasks to their time zone, at the hour they had, but for one that
 * comes once: that is for a moment. After every save of a profile, not only a new zone, so a move that
 * failed is made up by saving again.
 */
export async function moveToTimeZone(person: Person): Promise<void> {
  const rows = await transaction(person, (query) =>
    query<ScheduleDbRow & { zone: string }>(
      `select s.*, p.time_zone as zone from schedule s join person p on p.id = s.person_id
        where s.collection in ('brief', 'reminder', 'task') and s.expression_json->>'type' = 'cron'
          and s.removed_at is null and p.time_zone is not null`,
    ),
  );
  // One place can have two names: eve writes Asia/Calcutta for the profile's Asia/Kolkata.
  const place = (timeZone: string) =>
    new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
  for (const { zone, collection, namespace, name, expression_json, time_zone } of rows) {
    if (place(zone) === place(time_zone)) continue;
    const expression = { ...expression_json, timezone: zone };
    await withVerifiedUiAction(person, () =>
      hubScheduleProvider.update(contextFor({ collection, namespace }), name, { expression }),
    );
  }
}

/**
 * Best-effort disables a removed member's AWS EventBridge Scheduler clocks post-commit.
 * Logs `{ personId, error }` only on failure (never user prose).
 */
export async function disablePersonClocks(
  clockNames: readonly string[],
  options?: {
    personId?: string;
    settings?: SchedulerSettings | null;
    schedulerClient?: SchedulerSdkClient;
  },
): Promise<void> {
  if (clockNames.length === 0) return;
  let settings: SchedulerSettings | null;
  try {
    settings = options?.settings !== undefined ? options.settings : schedulerFromEnv();
  } catch (error) {
    console.error("scheduler: clock disable failed:", {
      personId: options?.personId,
      error: errorName(error),
    });
    return;
  }
  if (!settings) return;

  const client = options?.schedulerClient ?? (await defaultSchedulerClient(settings.region));
  const { GetScheduleCommand, UpdateScheduleCommand } = await import("@aws-sdk/client-scheduler");

  for (const clockName of clockNames) {
    try {
      const current = await client.send(
        new GetScheduleCommand({ GroupName: settings.groupName, Name: clockName }),
      );
      if (
        !current.ScheduleExpression ||
        !current.FlexibleTimeWindow ||
        !current.Target ||
        current.State === "DISABLED"
      ) {
        continue;
      }
      await client.send(
        new UpdateScheduleCommand({
          Name: clockName,
          GroupName: settings.groupName,
          ScheduleExpression: current.ScheduleExpression,
          ScheduleExpressionTimezone: current.ScheduleExpressionTimezone,
          StartDate: current.StartDate,
          EndDate: current.EndDate,
          Description: current.Description,
          KmsKeyArn: current.KmsKeyArn,
          ActionAfterCompletion: current.ActionAfterCompletion,
          FlexibleTimeWindow: current.FlexibleTimeWindow,
          Target: current.Target,
          State: "DISABLED",
        }),
      );
    } catch (error) {
      if (isAwsNotFound(error)) continue;
      console.error("scheduler: clock disable failed:", {
        personId: options?.personId,
        error: errorName(error),
      });
    }
  }
}

export type PollerOptions = {
  queueUrl: string;
  region: string;
  provider?: EventBridgeScheduleProvider;
  sqsClient?: SqsSdkClient;
  waitTimeSeconds?: number;
  errorBackoffMs?: number;
};

/** Receives and processes at most one SQS FIFO schedule tick. Returns count handled. */
export async function pollScheduleQueueOnce(
  options: PollerOptions,
  signal?: AbortSignal,
): Promise<number> {
  const { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } = await import(
    "@aws-sdk/client-sqs"
  );
  const sqs = options.sqsClient ?? new SQSClient({ region: options.region });
  const provider = options.provider ?? hubScheduleProvider;
  // Throws while the database is away. Each tick taken then would lose one of its five tries, and after
  // them the queue gives it up.
  await transaction({ orgId: null, personId: null }, (query) => query("select 1"));
  const { Messages = [] } = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: options.queueUrl,
      MaxNumberOfMessages: 1,
      WaitTimeSeconds: options.waitTimeSeconds ?? 20,
    }),
    { abortSignal: signal },
  );

  let handled = 0;
  for (const message of Messages) {
    const tick = parseScheduleTick(message.Body);
    if (!tick) {
      // Leave malformed message on the queue so SQS redelivers to DLQ and alarms the owner.
      console.error("scheduler: malformed tick", { id: message.MessageId });
      continue;
    }
    try {
      await provider.processTick(tick, signal);
      if (message.ReceiptHandle) {
        // Delete with a short bounded timeout even if shutdown was requested mid-tick.
        await sqs.send(
          new DeleteMessageCommand({
            QueueUrl: options.queueUrl,
            ReceiptHandle: message.ReceiptHandle,
          }),
          { abortSignal: AbortSignal.timeout(5_000) },
        );
      }
      handled++;
    } catch (error) {
      // Transient error: leave on queue for SQS FIFO redelivery (up to maxReceiveCount = 5 -> DLQ).
      console.error("scheduler: tick failed", {
        id: tick.scheduleId,
        personId: tick.personId,
        error: errorName(error),
      });
    }
  }
  return handled;
}

export type SchedulePollerHandle = {
  stop: () => Promise<void>;
};

/** Starts the long-polling SQS FIFO loop for EventBridge Scheduler ticks; stops cleanly on abort/SIGTERM. */
export const startSchedulePoller = (options: PollerOptions): SchedulePollerHandle =>
  startPoller(
    options,
    (sqsClient, signal) => pollScheduleQueueOnce({ ...options, sqsClient }, signal),
    (error) => console.error("scheduler: poll failed:", { error }),
  );

/** Does `once` again and again until it is stopped, or the process is; after a failure it says so and waits a moment. */
export function startPoller(
  options: Pick<PollerOptions, "region" | "sqsClient" | "errorBackoffMs">,
  once: (sqsClient: SqsSdkClient, signal: AbortSignal) => Promise<unknown>,
  failed: (error: string) => void,
): SchedulePollerHandle {
  const controller = new AbortController();
  const { signal } = controller;
  const backoffMs = options.errorBackoffMs ?? 2_000;
  let sharedSqs: SqsSdkClient | undefined = options.sqsClient;

  const onSignal = () => controller.abort();
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  const loop = (async () => {
    if (!sharedSqs) {
      const { SQSClient } = await import("@aws-sdk/client-sqs");
      sharedSqs = new SQSClient({ region: options.region });
    }
    while (!signal.aborted) {
      try {
        await once(sharedSqs, signal);
      } catch (error) {
        if (signal.aborted) break;
        failed(errorName(error));
        await sleep(backoffMs, undefined, { signal }).catch(() => {});
      }
    }
  })();

  return {
    async stop() {
      process.removeListener("SIGTERM", onSignal);
      process.removeListener("SIGINT", onSignal);
      controller.abort();
      await loop;
    },
  };
}
