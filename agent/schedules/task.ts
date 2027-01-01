import { byPrincipal, defineDynamicSchedules } from "eve/schedules";
import * as z from "zod";
import { agentIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { JOB, taskBegins } from "#lib/job.ts";
import { isOnLine, SEATS } from "#lib/mac-link.ts";
import { mainChat } from "#lib/main-chat.ts";
import { closePrompts } from "#lib/open-prompt.ts";
import { lateWords, scheduleChat } from "#lib/reminder.ts";
import { MOST_WORDS } from "#lib/schedule-rules.ts";
import {
  hubChannel,
  hubScheduleProvider,
  isInQuietHours,
  markOccurrenceStatus,
  minutesUntil,
  type OccurrenceStatus,
  scheduleOwner,
} from "#lib/scheduler.ts";
import { FROM_SCHEDULE } from "#lib/session-view.ts";

/** The hub's, beside the person's own words for it. */
const ORDERS = [
  `${FROM_SCHEDULE} they set what follows as a task for this time. Do it now.`,
  "Nobody is there: ask nothing, and do not try what needs their yes, which is refused, nor a way around it. Say what is left for them to decide or allow.",
  "What was said here before may be out of date: look again. End with what came of it, the most important first and in a few lines, as they read it later.",
].join("\n");

/** Work at a time the person chose, done by their own Claude or Codex, on their Mac. */
export default defineDynamicSchedules({
  id: "task",
  description: "What the signed-in person wants done at a time.",
  provider: hubScheduleProvider,
  // The model reaches it through the hub's own tool (agent/tools/schedules.ts), which has the limits.
  tool: false,
  scope: byPrincipal,
  // The hub's own words but for the text: whose work it is, and on which plan, stay as they were set.
  inputSchema: z.strictObject({
    text: z.string().min(1).max(MOST_WORDS),
    agent: z.uuid().nullable(),
    app: z.enum(SEATS),
    /** What that app answers with, where the person had picked it for the message that set this. */
    model: z.string().optional(),
    effort: z.string().optional(),
  }),
  preparePayload(input, { session }) {
    const person = personOf(session.auth.current);
    if (!person) throw new Error("Only a signed-in person can set a task.");
    return { ...input, orgId: person.orgId, personId: person.personId };
  },
  async auth(context) {
    const { orgId, personId, agent, app, model, effort } = context.payload;
    const attributes = await scheduleOwner(context);
    if (!attributes) return null;
    const [mine] = await transaction({ orgId, personId }, (query) =>
      query("select 1 from agent where id = $1 and removed_at is null", [agent]),
    );
    // A removed agent's chats go to the main one, and so does its work. As for a brief: never our cloud's
    // model, which costs the owner money, and no `mac_browser`, as each step there needs their yes.
    return {
      attributes: {
        ...{ ...attributes, mac_seat: app },
        ...(model && { mac_model: model }),
        ...(effort && { mac_effort: effort }),
        ...(mine && agent && { agent_id: agent }),
      },
    };
  },
  async run({ payload, occurrence, auth }) {
    const person = personOf(auth);
    if (!person) return;
    const agent = agentIn(auth);
    const [state] = await transaction(person, (query) =>
      query<{ off: boolean; zone: string | null; from: string | null; to: string | null }>(
        `select p.time_zone as zone, to_char(pr.quiet_start, 'HH24:MI') as "from",
                to_char(pr.quiet_end, 'HH24:MI') as "to",
                exists (select 1 from agent where paused_at is not null and removed_at is null
                          and case when $2::uuid is null then kind = 'main' else id = $2 end) as off
           from person p left join profile pr on pr.person_id = p.id
          where p.id = $1`,
        [person.personId, agent],
      ),
    );
    const { scheduleId, executionId, scheduledAt } = occurrence;
    const mark = (status: OccurrenceStatus) =>
      markOccurrenceStatus(person, scheduleId, executionId, status);
    if (state?.off) return mark("skipped_paused");
    const [due, now] = [new Date(scheduledAt), new Date()];
    const isQuiet = (time: Date) => isInQuietHours(time, state?.zone, state?.from, state?.to);
    if (isQuiet(due)) return mark("skipped_quiet");
    // One that comes on the line just before this is written looks again (`deliverWaiting`).
    if (!isOnLine(person)) return mark("waiting");
    if (state?.to && isQuiet(now)) {
      // Missed, and the app was opened at night: it is not lost, as a brief is. A hub that restarts
      // meanwhile hears from the Mac again, and comes back here.
      const ms = minutesUntil(state.to, now, state.zone) * 60_000;
      setTimeout(() => void hubScheduleProvider.deliverWaiting(person), ms).unref();
      return mark("waiting");
    }
    const { there, session, id } = await scheduleChat(await hubChannel(), person, auth, {
      ...{ kind: "task", schedule: scheduleId, execution: executionId, words: payload.text, agent },
    });
    // Their main chat is told what comes of it.
    const { id: askedIn } = await mainChat(person);
    const { app: seat, model, effort } = payload;
    await taskBegins(person, { id, askedIn, seat, model, effort });
    await closePrompts(session);
    // To its address and not to the session, which eve would take for the person's own message: whoever
    // reads a schedule in it, as the approvals do, has to find this one.
    await there.send(payload.text + lateWords(due, now, state?.zone), {
      ...{ auth, context: [ORDERS], idempotencyKey: `task:${scheduleId}:${executionId}` },
      metadata: { [JOB]: id },
      // What the person says there, or is asked, comes first: this is no answer to it.
      turnPolicy: "queue",
    });
  },
});
