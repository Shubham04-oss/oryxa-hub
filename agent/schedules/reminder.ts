import { byPrincipal, defineDynamicSchedules } from "eve/schedules";
import * as z from "zod";
import { agentIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { MOST_WORDS, postReminder, reminderText } from "#lib/reminder.ts";
import {
  hubChannel,
  hubScheduleProvider,
  markOccurrenceStatus,
  scheduleOwner,
} from "#lib/scheduler.ts";

/** Words at a time the person chose: the hub posts them as they are, and no model runs. */
export default defineDynamicSchedules({
  id: "reminder",
  description: "The signed-in person's reminders.",
  provider: hubScheduleProvider,
  // The model reaches it through the hub's own tool (agent/tools/schedules.ts), which has the limits.
  tool: false,
  scope: byPrincipal,
  inputSchema: z.strictObject({ text: z.string().min(1).max(MOST_WORDS) }),
  preparePayload({ text }, { session }) {
    const person = personOf(session.auth.current);
    if (!person) throw new Error("Only a signed-in person can set a reminder.");
    // Whose chats it goes among: those of the agent that set it.
    return {
      ...{ orgId: person.orgId, personId: person.personId, text },
      agent: agentIn(session.auth.current),
    };
  },
  async auth(context) {
    const attributes = await scheduleOwner(context);
    // By that the hooks tell its turn from the rest of a paused reply, which the hub posts too.
    return attributes && { attributes: { ...attributes, reminder: "yes" } };
  },
  async run({ payload, occurrence, auth }) {
    const person = personOf(auth);
    if (!person) return;
    // One that is off, or removed, does not keep a reminder from them: no agent works for it.
    const [row] = await transaction(person, (query) =>
      query<{ zone: string | null; agent: string | null }>(
        `select time_zone as zone,
                (select id from agent where id = $2 and removed_at is null) as agent
           from person where id = $1`,
        [person.personId, payload.agent],
      ),
    );
    const { scheduleId, executionId, scheduledAt } = occurrence;
    const sessionId = await postReminder(await hubChannel(), person, auth, {
      ...{ schedule: scheduleId, execution: executionId, words: payload.text },
      agent: row?.agent ?? null,
      text: reminderText(payload.text, new Date(scheduledAt), new Date(), row?.zone),
    });
    await markOccurrenceStatus(person, scheduleId, executionId, "dispatched", sessionId, "claimed");
  },
});
