import { createHash } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import type { EventBridgeV2Client } from "@aws-sdk/client-eventbridgev2";
import type { ErrorInfo, InteractionOutcome, RunObservation, TurnObservation } from "eve/events";
import type { ToolContext } from "eve/tools";
import * as z from "zod";
import { APP_NAMES, APP_TOOLS } from "#lib/apps.ts";
import { BrowserUnavailable } from "#lib/browser.ts";
import { SandboxUnavailable } from "#lib/cf-sandbox.ts";
import { PageRefused } from "#lib/read-page.ts";
import { VmPathError } from "#lib/vm.ts";
import { SearchUnavailable } from "#lib/web-search.ts";

/** The `source` of every event the hub puts on the bus. */
export const SOURCE = "oryxa.hub";

// eve's ids (`ses_…`, `turn_0`): word characters and dashes only, so never prose.
const eveId = z.string().regex(/^[\w-]{1,128}$/);
// AgentCore Memory record ids: word characters and dashes only, never memory content.
const memoryRecordId = z.string().regex(/^[\w-]{1,128}$/);
// Dynamic schedule collection names (`brief`, `billing/requests`): never prose.
const scheduleCollection = z.string().regex(/^[\w/-]{1,64}$/);
const count = z.number().int().nonnegative();
// Who an event is about comes from verified auth, never from what the model said.
const envelope = {
  id: z.uuid(),
  version: z.literal(1),
  time: z.iso.datetime(),
  org: z.uuid().optional(),
  person: z.uuid().optional(),
  agent: z.uuid().optional(),
  session: eveId.optional(),
  turn: eveId.optional(),
};

/** The columns of an agent row a person may change, as `agent.changed` names them. */
export const AGENT_FIELDS = [
  "name",
  "job",
  "instructions",
  "permission",
  "run_mode",
  "paused_at",
  "look",
] as const;
/** What a person may change on their profile, as `profile.changed` names it. */
export const PROFILE_FIELDS = [
  "name",
  "title",
  "time_zone",
  "work_start",
  "work_end",
  "quiet_start",
  "quiet_end",
  "away_until",
  "waiting_mail",
  "tips_mail",
] as const;
/** How an approval ended: the person's yes or no, or eve's word for why it ended without one. */
const DECISIONS = [
  "approved",
  "denied",
  "withdrawn",
  "interrupted",
  "expired",
  "abandoned",
  "invalid",
  "failed",
] as const;
// A tool's name (`change_profile`, a connection's `linear__create_issue`): never prose.
const toolName = z.string().regex(/^[\w.-]{1,128}$/);
/** The tools that read the outside world, as `tool.used` names them. */
export const WEB_TOOLS = [
  "web_search",
  "read_page",
  "browser_open",
  "browser_look",
  "browser_act",
  "computer",
] as const;
/** The tools that run inside the person's isolated cloud VM, as `tool.used` names them. */
export const SANDBOX_TOOLS = [
  "bash",
  "read_file",
  "write_file",
  "edit_file",
  "share_file",
] as const;
/** How a call ended: done, refused (an address it may not reach), failed, or not set up here. */
const OUTCOMES = ["ok", "refused", "failed", "unavailable"] as const;
/** What a turn used, however it ended. */
const spend = {
  body: z.enum(["cloud", "local"]),
  // A model name from configuration or the gateway: no spaces, so it cannot carry prose.
  model: z
    .string()
    .regex(/^[\w.:/@-]{1,128}$/)
    .optional(),
  input_tokens: count,
  output_tokens: count,
  cached_tokens: count,
  cache_write_tokens: count,
  duration_ms: count,
};
const failureCode = z.string().regex(/^[\w.-]{1,64}$/);

/**
 * Every event type, with the fixed list of fields its `data` may hold. Anything else is refused,
 * by `publish` on the way out and by the subscribers (scripts/subscribers.ts) on the way in.
 */
export const HubEvent = z.discriminatedUnion("type", [
  z.strictObject({
    ...envelope,
    type: z.literal("turn.completed"),
    data: z.strictObject(spend),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("turn.failed"),
    data: z.union([
      z.strictObject({ code: failureCode, ...spend }),
      // As hubs before ORY-417 published it, and the bus may still hold.
      z.strictObject({ code: failureCode }),
    ]),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("turn.stopped"),
    data: z.strictObject(spend),
  }),
  // A row's event always names whose row it is. Never its name: the org's name is the customer's.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("org.created"),
    data: z.strictObject({}),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("person.created"),
    data: z.strictObject({ via: z.enum(["slack", "workos"]) }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    agent: z.uuid(),
    type: z.literal("agent.created"),
    data: z.strictObject({ kind: z.enum(["main", "specialist"]) }),
  }),
  // A change names the columns it changed, never their values: a name or instructions are content.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    agent: z.uuid(),
    type: z.literal("agent.changed"),
    data: z.strictObject({
      kind: z.enum(["main", "specialist"]),
      fields: z.array(z.enum(AGENT_FIELDS)).min(1),
    }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    agent: z.uuid(),
    type: z.literal("agent.removed"),
    data: z.strictObject({ kind: z.enum(["main", "specialist"]) }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("profile.changed"),
    data: z.strictObject({ fields: z.array(z.enum(PROFILE_FIELDS)).min(1) }),
  }),
  // An action waiting for the person's yes: which tool, never its input, which can be content.
  z.strictObject({
    ...envelope,
    type: z.literal("approval.requested"),
    data: z.strictObject({ tool: toolName }),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("approval.decided"),
    data: z.strictObject({ tool: toolName, decision: z.enum(DECISIONS) }),
  }),
  // A question that waits for the person's answer, without a word of it.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("question.asked"),
    data: z.strictObject({}),
  }),
  // A search, a page read, a sandbox call, or a connected app's tool: which tool, how it ended and
  // its size. Never the query, the address, commands, file paths, or text, which are content.
  z.strictObject({
    ...envelope,
    type: z.literal("tool.used"),
    data: z.strictObject({
      tool: z.enum([...WEB_TOOLS, ...SANDBOX_TOOLS, ...APP_TOOLS]),
      outcome: z.enum(OUTCOMES),
      results: count.optional(),
      bytes: count.optional(),
      duration_ms: count,
    }),
  }),
  // A removed member's per-person Cloudflare VM and encrypted R2 snapshots were hard-wiped.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("sandbox.wiped"),
    data: z.strictObject({ target_person: z.uuid() }),
  }),
  // The browser's page handed to the person or back to their agent: never which site it was on.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("browser.handed"),
    data: z.strictObject({ to: z.enum(["agent", "person"]) }),
  }),
  // The person stopped their cloud computer or woke it. Its going to sleep by itself is no event.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("computer.turned"),
    data: z.strictObject({ on: z.boolean() }),
  }),
  // An app connected or disconnected, by our row's id: never Composio's ids or the account's name.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("connection.connected"),
    data: z.strictObject({ connection: z.uuid(), app: z.enum(APP_NAMES) }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("connection.disconnected"),
    data: z.strictObject({ connection: z.uuid(), app: z.enum(APP_NAMES) }),
  }),
  // A conversation in the person's list, by its id: never its title, which is their own words.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("conversation.started"),
    data: z.strictObject({ conversation: z.uuid() }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    session: eveId,
    type: z.literal("conversation.changed"),
    data: z.strictObject({
      conversation: z.uuid(),
      fields: z.array(z.enum(["session_id"])).min(1),
    }),
  }),
  // Team invitations and membership lifecycle: ids and role enums only, never emails or names.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("invitation.created"),
    data: z.strictObject({
      invitation: z.uuid(),
      role: z.enum(["admin", "member"]),
    }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("invitation.resent"),
    data: z.strictObject({ invitation: z.uuid() }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("invitation.revoked"),
    data: z.strictObject({ invitation: z.uuid() }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("invitation.accepted"),
    data: z.strictObject({
      invitation: z.uuid().optional(),
      role: z.enum(["admin", "member"]),
    }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("member.role_changed"),
    data: z.strictObject({
      target: z.uuid(),
      from: z.enum(["owner", "admin", "member"]),
      to: z.enum(["owner", "admin", "member"]),
    }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("member.removed"),
    data: z.strictObject({ target: z.uuid() }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("member.reactivated"),
    data: z.strictObject({
      target: z.uuid(),
      role: z.enum(["admin", "member"]),
    }),
  }),
  // A chat that people share: `person` did it, so a `target` who is that person left by themselves.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("shared_chat.started"),
    data: z.strictObject({ chat: z.uuid() }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("shared_chat.joined"),
    data: z.strictObject({ chat: z.uuid(), target: z.uuid() }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("shared_chat.left"),
    data: z.strictObject({ chat: z.uuid(), target: z.uuid() }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("org.changed"),
    data: z.strictObject({ fields: z.array(z.enum(["name"])).min(1) }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("ownership.transferred"),
    data: z.strictObject({
      from: z.uuid(),
      to: z.uuid(),
      self_role: z.enum(["admin", "owner"]),
    }),
  }),
  // Scoped per-person AgentCore Memory lifecycle: record ids and counts only, never memory content.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("memory.saved"),
    data: z.strictObject({ memory: memoryRecordId }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("memory.changed"),
    data: z.strictObject({ memory: memoryRecordId }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("memory.deleted"),
    data: z.strictObject({ memory: memoryRecordId }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("memory.cleared"),
    // Whose memory, when an admin's removal of them cleared it.
    data: z.strictObject({ deleted: count, target_person: z.uuid().optional() }),
  }),
  // Dynamic schedules and daily briefs: ids and counts only, never prompts or brief prose.
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("schedule.created"),
    data: z.strictObject({ schedule: z.uuid(), collection: scheduleCollection }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("schedule.changed"),
    data: z.strictObject({ schedule: z.uuid(), collection: scheduleCollection }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("schedule.removed"),
    data: z.strictObject({ schedule: z.uuid(), collection: scheduleCollection }),
  }),
  z.strictObject({
    ...envelope,
    org: z.uuid(),
    person: z.uuid(),
    type: z.literal("brief.sent"),
    data: z.strictObject({ items: count }),
  }),
]);
export type HubEvent = z.infer<typeof HubEvent>;

// Fixed, so the same fact always gets the same id: a name-based UUID (version 5, RFC 9562).
const NAMESPACE = Buffer.from("1e3e3229e1854284a72f36c773cedec4", "hex");

/** The id of the fact these parts name, such as a turn's type, session and turn. */
export function eventId(...parts: string[]): string {
  const b = createHash("sha1").update(NAMESPACE).update(parts.join("\n")).digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** What a settled turn publishes: how it ended, and what it used. */
export function turnEvent(input: {
  session: string;
  turn: TurnObservation;
  runs: readonly RunObservation[];
  /** The turn's failure, or the session's when that ended the turn. */
  failure: ErrorInfo | undefined;
  attributes: Readonly<Record<string, string | readonly string[]>> | undefined;
  now: Date;
}): HubEvent | undefined {
  const { turn, now } = input;
  const one = (name: string) => {
    const value = input.attributes?.[name];
    return typeof value === "string" ? value : undefined;
  };
  const about = {
    version: 1 as const,
    time: now.toISOString(),
    // Absent for the local stand-in caller, which has no organization or person.
    org: one("org_id"),
    person: one("person_id"),
    agent: one("agent_id"),
    session: input.session,
    turn: turn.turnId,
  };

  const used = (key: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") =>
    input.runs.reduce((sum, run) => sum + (run.usage?.[key] ?? 0), 0);
  const last = input.runs.filter((run) => run.responseModelId ?? run.modelId).at(-1);
  const spent = {
    // The seat its verified caller sat at (agent/channels/eve.ts): their own Mac, or the cloud.
    body: one("mac_seat") ? ("local" as const) : ("cloud" as const),
    model: last?.responseModelId ?? last?.modelId,
    input_tokens: used("inputTokens"),
    output_tokens: used("outputTokens"),
    cached_tokens: used("cacheReadTokens"),
    cache_write_tokens: used("cacheWriteTokens"),
    // Wall time, including any wait for the person to approve something.
    duration_ms: Math.max(
      0,
      Date.parse(turn.endedAt ?? about.time) - Date.parse(turn.startedAt ?? about.time),
    ),
  };
  const idFor = (type: HubEvent["type"]) => eventId(type, input.session, turn.turnId);

  if (turn.outcome === "completed") {
    const type = "turn.completed";
    return { ...about, id: idFor(type), type, data: spent };
  }
  // A session that fails ends its turn `cancelled`, with the error on the session.
  if (input.failure) {
    const type = "turn.failed";
    return { ...about, id: idFor(type), type, data: { code: input.failure.code, ...spent } };
  }
  // Stopped before any model was asked, as a late answer is: it used nothing.
  if (input.runs.length === 0) return undefined;
  const type = "turn.stopped";
  return { ...about, id: idFor(type), type, data: spent };
}

/**
 * What an approval publishes: `approval.requested` when it opens, `approval.decided` when it
 * settles. Its id comes from the session and the interaction, so a repeat is one fact.
 */
export function approvalEvent(input: {
  session: string;
  turn: string | undefined;
  interactionId: string;
  tool: string;
  /** eve's outcome once it settled; absent while it opens. */
  outcome?: InteractionOutcome;
  attributes: Readonly<Record<string, string | readonly string[]>> | undefined;
  now: Date;
}): HubEvent {
  const one = (name: string) => {
    const value = input.attributes?.[name];
    return typeof value === "string" ? value : undefined;
  };
  const about = {
    version: 1 as const,
    time: input.now.toISOString(),
    org: one("org_id"),
    person: one("person_id"),
    agent: one("agent_id"),
    session: input.session,
    turn: input.turn,
  };
  const { outcome, tool } = input;
  if (outcome === undefined) {
    const type = "approval.requested";
    return {
      ...about,
      id: eventId(type, input.session, input.interactionId),
      type,
      data: { tool },
    };
  }
  const type = "approval.decided";
  const decision =
    outcome === "accepted" ? "approved" : outcome === "declined" ? "denied" : outcome;
  return {
    ...about,
    id: eventId(type, input.session, input.interactionId),
    type,
    data: { tool, decision },
  };
}

type Sizes = { results?: number; bytes?: number };

/** What one search, page read or app call publishes: `tool.used`, its id from the session and call. */
export function toolEvent(input: {
  session: string;
  turn: string;
  callId: string;
  /** One of `tool.used`'s closed list; `publish` refuses any other. */
  tool: string;
  outcome: (typeof OUTCOMES)[number];
  sizes: Sizes;
  durationMs: number;
  attributes: Readonly<Record<string, string | readonly string[]>> | undefined;
  now: Date;
}): HubEvent {
  const one = (name: string) => {
    const value = input.attributes?.[name];
    return typeof value === "string" ? value : undefined;
  };
  const type = "tool.used";
  return {
    id: eventId(type, input.session, input.callId),
    version: 1,
    time: input.now.toISOString(),
    org: one("org_id"),
    person: one("person_id"),
    agent: one("agent_id"),
    session: input.session,
    turn: input.turn,
    type,
    data: {
      tool: input.tool,
      outcome: input.outcome,
      ...input.sizes,
      duration_ms: Math.max(0, Math.round(input.durationMs)),
    },
  };
}

/** Runs one web or sandbox tool call, and publishes its `tool.used` however it ends. */
export async function counted<T>(
  ctx: Pick<ToolContext, "session" | "callId">,
  tool: (typeof WEB_TOOLS)[number] | (typeof SANDBOX_TOOLS)[number],
  run: () => Promise<T>,
  size: (result: T) => Sizes,
): Promise<T> {
  const started = performance.now();
  const used = (outcome: (typeof OUTCOMES)[number], sizes: Sizes = {}) =>
    publish(
      toolEvent({
        session: ctx.session.id,
        turn: ctx.session.turn.id,
        callId: ctx.callId,
        tool,
        outcome,
        sizes,
        durationMs: performance.now() - started,
        attributes: ctx.session.auth.current?.attributes,
        now: new Date(),
      }),
    );
  try {
    const result = await run();
    await used("ok", size(result));
    return result;
  } catch (error) {
    await used(
      error instanceof PageRefused || error instanceof VmPathError
        ? "refused"
        : error instanceof SearchUnavailable ||
            error instanceof BrowserUnavailable ||
            error instanceof SandboxUnavailable
          ? "unavailable"
          : "failed",
    );
    throw error;
  }
}

/**
 * What a first sign-in publishes, in this order: the organization if it created one, then the
 * person and their main agent. Each event's id comes from its row's id, so a repeat is one fact.
 */
export function createdEvents(input: {
  orgId: string;
  personId: string;
  agentId: string;
  newOrg: boolean;
  via: "slack" | "workos";
  now: Date;
}): HubEvent[] {
  // `person` is on all three, so they share the person's event group and arrive in order.
  const about = {
    version: 1 as const,
    time: input.now.toISOString(),
    org: input.orgId,
    person: input.personId,
  };
  const person: HubEvent = {
    ...about,
    id: eventId("person.created", input.personId),
    type: "person.created",
    data: { via: input.via },
  };
  const agent: HubEvent = {
    ...about,
    agent: input.agentId,
    id: eventId("agent.created", input.agentId),
    type: "agent.created",
    data: { kind: "main" },
  };
  if (!input.newOrg) return [person, agent];
  const org: HubEvent = {
    ...about,
    id: eventId("org.created", input.orgId),
    type: "org.created",
    data: {},
  };
  return [org, person, agent];
}

/**
 * Publishes events one after another, so the bus receives them in order. Like `publish`, it
 * never throws, so a caller may start it and not wait.
 */
export async function publishInOrder(events: readonly HubEvent[]): Promise<void> {
  for (const event of events) await publish(event);
}

/**
 * Publishes one event: to the EventBridge bus that HUB_EVENT_BUS_ARN names, or else to a local
 * log. Never throws: a failure is logged with ids only, so it can never fail the person's turn.
 *
 * ponytail: published after the change it describes is saved, so a crash between the two loses
 * the event. An outbox written in the change's own transaction, and for turns a sweep of eve's
 * session streams, closes that gap (docs/schema.md, section 5).
 */
export async function publish(event: HubEvent): Promise<boolean> {
  const checked = HubEvent.safeParse(event);
  if (!checked.success) {
    // Field names only: a refused value may be the very content that must stay out.
    const fields = checked.error.issues.map((issue) => issue.path.join("."));
    console.error("event refused", { fields });
    return false;
  }
  const { id, type, session, turn } = checked.data;
  try {
    const bus = process.env.HUB_EVENT_BUS_ARN;
    await (bus ? putEvent(bus, checked.data) : appendLocal(checked.data));
    return true;
  } catch (error) {
    console.error("event not published", { id, type, session, turn, error: errorName(error) });
    return false;
  }
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

let client: EventBridgeV2Client | undefined;

async function putEvent(bus: string, event: HubEvent): Promise<void> {
  const { EventBridgeV2Client, PutEventsCommand } = await import("@aws-sdk/client-eventbridgev2");
  // The bus's own region, from its ARN: arn:aws:events:<region>:<account>:event-busv2/<name>/<id>.
  client ??= new EventBridgeV2Client({ region: bus.split(":")[3] });
  const result = await client.send(
    new PutEventsCommand({
      EventBusArn: bus,
      Entries: [
        {
          Source: SOURCE,
          DetailType: event.type,
          Detail: JSON.stringify(event),
          Time: new Date(event.time),
          SystemMetadata: {
            // The bus drops a repeat of the same fact within five minutes.
            DeduplicationId: event.id,
            // One person's events stay in order; an event about no one still needs a group.
            EventGroupId: event.person ?? event.org ?? SOURCE,
          },
        },
      ],
    }),
    // The session waits for its hooks, so a slow bus must not hold it for long.
    { abortSignal: AbortSignal.timeout(5000) },
  );
  if (result.FailedEntryCount) {
    const code = result.Entries?.find((entry) => entry.ErrorCode)?.ErrorCode;
    throw Object.assign(new Error("the bus refused the event"), {
      name: code ?? "PutEventsFailed",
    });
  }
}

// `eve dev` keeps its own state under .eve/, which git and the image already ignore.
export const LOCAL_LOG = ".eve/events.jsonl";

async function appendLocal(event: HubEvent): Promise<void> {
  await mkdir(".eve", { recursive: true });
  await appendFile(LOCAL_LOG, `${JSON.stringify(event)}\n`);
}
