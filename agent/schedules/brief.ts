import { byPrincipal, defineDynamicSchedules } from "eve/schedules";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { parseRole, personOf } from "#lib/auth-person.ts";
import {
  briefConversationId,
  briefMessage,
  briefTitle,
  buildBriefPrompt,
  waitingText,
} from "#lib/brief.ts";
import { transaction } from "#lib/db.ts";
import { openItems } from "#lib/inbox.ts";
import { isOnLine } from "#lib/mac-link.ts";
import { askFirst } from "#lib/permission.ts";
import {
  activeDeliveryScope,
  hubScheduleProvider,
  isInQuietHours,
  lateSince,
  localDateInTimeZone,
  markOccurrenceStatus,
  type OccurrenceStatus,
  verifiedUiPerson,
} from "#lib/scheduler.ts";
import hub from "../channels/hub.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: disallow control characters in brief focus
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Model- and UI-facing payload for a Morning Brief schedule (identity is bound in preparePayload). */
export const BriefInput = z
  .object({
    focus: z
      .string()
      .trim()
      .max(1000)
      .refine((value) => !CONTROL_IN_TEXT.test(value), "Focus cannot contain control characters.")
      .optional(),
  })
  .strict();

export type BriefInput = z.infer<typeof BriefInput>;
export type PreparedBriefPayload = {
  orgId: string;
  personId: string;
  focus?: string;
};

/**
 * Schedule mutations follow the person's agent permission (`askFirst`, denied inside scheduled
 * runs), except explicit Settings UI calls wrapped in `withVerifiedUiAction(person, ...)`.
 */
export const briefMutationApproval: ApprovalPolicy = async (ctx) => {
  const person = personOf(ctx.session.auth.current);
  if (!person) {
    return { type: "denied", reason: "Only a signed-in person's agent can change schedules." };
  }
  const uiPerson = verifiedUiPerson();
  if (uiPerson && uiPerson.orgId === person.orgId && uiPerson.personId === person.personId) {
    return "approved";
  }
  return askFirst(ctx);
};

export default defineDynamicSchedules({
  id: "brief",
  description: "Schedule recurring or one-time Morning Brief summaries for the signed-in person.",
  provider: hubScheduleProvider,
  // The model reaches it through the hub's own tool (agent/tools/morning_brief.ts).
  tool: false,
  scope: byPrincipal,
  inputSchema: BriefInput,
  preparePayload(input, ctx): PreparedBriefPayload {
    const person = personOf(ctx.session.auth.current);
    if (!person) {
      throw new Error("Only a signed-in person can schedule a morning brief.");
    }
    return {
      orgId: person.orgId,
      personId: person.personId,
      ...(input.focus ? { focus: input.focus } : {}),
    };
  },
  async auth({ principal, payload, schedule }) {
    if (
      principal.type !== "user" ||
      principal.authenticator !== "workos" ||
      principal.principalId !== payload.personId
    ) {
      return null;
    }
    const delivery = activeDeliveryScope();
    if (delivery && (delivery.orgId !== payload.orgId || delivery.personId !== payload.personId)) {
      return null;
    }
    const [row] = await transaction({ orgId: payload.orgId, personId: payload.personId }, (query) =>
      query<{ id: string; role: string; removed_at: Date | null }>(
        "select id, role, removed_at from person where id = $1",
        [payload.personId],
      ),
    );
    if (!row || row.removed_at !== null) {
      await schedule.disable();
      return null;
    }
    return {
      attributes: {
        org_id: payload.orgId,
        person_id: row.id,
        role: parseRole(row.role),
        // Their own Claude, on their Mac: our cloud's model costs the owner money, and nothing goes to it
        // without the person's own click. No `mac_browser`, as each step there needs their yes.
        mac_seat: "claude",
      },
    };
  },
  async run({ payload, occurrence, to, auth }) {
    const person = personOf(auth);
    if (!person) return;

    const [state] = await transaction(person, (query) =>
      query<{
        paused_at: Date | null;
        time_zone: string | null;
        quiet_start: string | null;
        quiet_end: string | null;
      }>(
        `select
           (select paused_at from agent where kind = 'main' and removed_at is null) as paused_at,
           p.time_zone,
           to_char(pr.quiet_start, 'HH24:MI') as quiet_start,
           to_char(pr.quiet_end, 'HH24:MI') as quiet_end
         from person p
         left join profile pr on pr.person_id = p.id
         where p.id = $1`,
        [person.personId],
      ),
    );

    const mark = (status: OccurrenceStatus) =>
      markOccurrenceStatus(person, occurrence.scheduleId, occurrence.executionId, status);
    if (state?.paused_at) return mark("skipped_paused");

    const now = new Date();
    const parsedTime = Date.parse(occurrence.scheduledAt);
    const tickTime = Number.isNaN(parsedTime) ? now : new Date(parsedTime);
    const late = lateSince(tickTime, now, state?.time_zone);
    const briefDate = localDateInTimeZone(tickTime, state?.time_zone);
    // Yesterday's is no use today.
    if (late && briefDate !== localDateInTimeZone(now, state?.time_zone))
      return mark("skipped_missed");
    const isQuiet = (at: Date) =>
      isInQuietHours(at, state?.time_zone, state?.quiet_start, state?.quiet_end);
    if (isQuiet(tickTime) || isQuiet(now)) return mark("skipped_quiet");

    if (!isOnLine(person)) {
      await mark("waiting");
      // One that came on the line just before that was written found nothing waiting.
      if (isOnLine(person)) await hubScheduleProvider.deliverWaiting(person);
      return;
    }

    const conversationId = briefConversationId(occurrence.scheduleId, occurrence.executionId);
    const title = briefTitle(briefDate, occurrence.displayName);
    const orders = buildBriefPrompt({
      briefDate,
      displayName: occurrence.displayName,
      focus: payload.focus,
    });
    const waiting = waitingText(await transaction(person, openItems));
    const idempotencyKey = `brief:${occurrence.scheduleId}:${occurrence.executionId}`;

    const delivery = await to(hub, {
      orgId: person.orgId,
      personId: person.personId,
      conversationId,
      title,
      briefDate,
    }).send(briefMessage(briefDate, late), { context: [orders, waiting], idempotencyKey });

    // Only if claimed: a turn that failed at once has said so by now.
    await markOccurrenceStatus(
      person,
      occurrence.scheduleId,
      occurrence.executionId,
      "dispatched",
      delivery.sessionId,
      true,
    );
  },
});
