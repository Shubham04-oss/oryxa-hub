import { deliveries, failure, reply, runs, turn } from "eve/events";
import { defineHook } from "eve/hooks";
import { personOf } from "#lib/auth-person.ts";
import { saveBriefTurnOutcome } from "#lib/brief.ts";
import { publish, turnEvent } from "#lib/events.ts";
import { turnOver } from "#lib/mac-link.ts";

// Every settled turn becomes one event; what follows from it (usage, audit) subscribes to the bus.
export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      const turnId = event.data.turnId;
      try {
        const person = personOf(ctx.session.auth.current);
        // Under the name macModel gives it (agent/lib/mac-model.ts).
        if (person) turnOver(person, `${ctx.session.id}.${turnId}`);
        // The rest of a reply that paused: the turn it is of has published its own.
        if (deliveries(ctx.view, { turnId }).some(({ reply }) => reply)) return;
        const observed = turn(ctx.view, turnId);
        if (person && observed && ctx.session.schedule?.definition === "brief") {
          try {
            await saveBriefTurnOutcome({
              person,
              sessionId: ctx.session.id,
              turnId,
              outcome: observed.outcome,
              replyParts: reply(ctx.view, turnId),
              scheduleInstance: ctx.session.schedule.instance,
              occurrenceId: ctx.session.schedule.occurrenceId,
              now: ctx.now,
            });
          } catch (error) {
            const name = error instanceof Error ? error.name : typeof error;
            console.error("brief not saved", {
              session: ctx.session.id,
              turn: turnId,
              error: name,
            });
          }
        }
        const built =
          observed &&
          turnEvent({
            session: ctx.session.id,
            turn: observed,
            runs: runs(ctx.view, { turnId }),
            failure: failure(ctx.view, turnId),
            attributes: ctx.session.auth.current?.attributes,
            now: ctx.now,
          });
        // ponytail: eve has saved the turn by now, so a crash before this publish loses its usage;
        // only a sweep of eve's session streams closes that (docs/schema.md, section 5).
        if (built) await publish(built);
      } catch (error) {
        // A hook that throws fails the turn; a lost event must not. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("turn event not built", {
          session: ctx.session.id,
          turn: turnId,
          error: name,
        });
      }
    },
  },
});
