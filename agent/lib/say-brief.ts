// The morning brief in the person's main chat. It is made in a chat of its own (agent/schedules/brief.ts), and
// then posted there as their agent's own words, as a reminder is: no model runs for that.
import { callerOf } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { isFree, mainNow } from "#lib/main-chat.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import { hubSession, localDateInTimeZone } from "#lib/scheduler.ts";
import { BRIEF } from "#lib/session-view.ts";

/** The newest brief of each person that their main chat has not got yet, by the session it was made in. */
// ponytail: in memory, so a hub that restarts meanwhile leaves one where it was made, which Home opens.
const waiting = new Map<string, { session: string; text: string }>();

/** A brief is whole, and waits to be said. */
export const briefCame = (person: Person, session: string, text: string) =>
  void waiting.set(person.personId, { session, text });

/**
 * Says the brief that waits, if any, unless something else has to be answered in the main chat first: the end
 * of each turn there asks for this again (agent/hooks/job.ts). No more once they have read it where it was
 * made, or once its day is over.
 */
export const sayBrief = (person: Person): Promise<void> =>
  oneAtATime(`brief ${person.personId}`, async () => {
    const brief = waiting.get(person.personId);
    if (!brief) return;
    const [made] = await transaction(person, (query) =>
      query<{ day: string; zone: string | null }>(
        `select b.brief_date::text as day, p.time_zone as zone
           from brief b join conversation c on c.id = b.conversation_id join person p on p.id = b.person_id
          where b.session_id = $1 and not c.main and c.seen_at is null`,
        [brief.session],
      ),
    );
    if (made?.day !== localDateInTimeZone(new Date(), made?.zone)) {
      waiting.delete(person.personId);
      return;
    }
    const main = await mainNow(person);
    if (!(await isFree(person, main.id))) return;
    // Before it is there, so that whoever looks at it has looked later.
    const at = new Date();
    const auth = callerOf(person);
    await (await hubSession(main.session)).reply(brief.text + BRIEF, {
      // By that the hooks tell its turn from the rest of a paused reply.
      auth: { ...auth, attributes: { ...auth.attributes, reminder: "brief" } },
      idempotencyKey: `brief:${brief.session}`,
    });
    waiting.delete(person.personId);
    await transaction(person, async (query) => {
      await query("update brief set conversation_id = $2, updated_at = $3 where session_id = $1", [
        ...[brief.session, main.id, at],
      ]);
      await query("update conversation set seen_at = $2 where session_id = $1", [
        ...[brief.session, new Date()],
      ]);
      await query("update conversation set last_active_at = now() where id = $1", [main.id]);
    });
  });
