import { deliveries, failure, reply, runs, type TurnObservation, turn } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { type Person, personOf } from "#lib/auth-person.ts";
import { saveBriefTurnOutcome } from "#lib/brief.ts";
import { publish, turnEvent } from "#lib/events.ts";
import { turnOver } from "#lib/mac-link.ts";
import { beforeSleep, saysAsleep } from "#lib/mac-model.ts";

/** Keeps a brief once it is whole: one that paused as their Mac fell asleep, with its rest. Never throws. */
async function keepBrief(
  { session, view, now }: Pick<HookContext, "session" | "view" | "now">,
  person: Person,
  { turnId, outcome }: TurnObservation,
  isRest: boolean,
) {
  try {
    const said = reply(view, turnId);
    const paused = session.auth.current?.attributes.mac_rest_for;
    // ponytail: eve shows a hook only the turn before, so with a late answer in between this is the rest
    // alone. Only a chat that asked something has one.
    const before = isRest && typeof paused === "string" ? reply(view, paused) : [];
    const [first, ...others] = said;
    const last = before.at(-1);
    const whole =
      first && last
        ? [
            ...before.slice(0, -1),
            { ...first, value: `${beforeSleep(String(last.value))}${first.value}` },
            ...others,
          ]
        : said;
    await saveBriefTurnOutcome({
      ...{ person, sessionId: session.id, turnId, outcome, now, isRest },
      paused: saysAsleep(said.at(-1)?.value),
      replyParts: whole,
      scheduleInstance: session.schedule?.instance,
      occurrenceId: session.schedule?.occurrenceId,
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    console.error("brief not saved", { session: session.id, turn: turnId, error: name });
  }
}

// Every settled turn becomes one event; what follows from it (usage, audit) subscribes to the bus.
export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      const turnId = event.data.turnId;
      try {
        const person = personOf(ctx.session.auth.current);
        // Under the name macModel gives it (agent/lib/mac-model.ts).
        if (person) turnOver(person, `${ctx.session.id}.${turnId}`);
        const observed = turn(ctx.view, turnId);
        const isRest = deliveries(ctx.view, { turnId }).some(({ reply }) => reply);
        if (person && observed && (isRest || ctx.session.schedule?.definition === "brief"))
          await keepBrief(ctx, person, observed, isRest);
        // The rest of a reply that paused: the turn it is of has published its own.
        if (isRest) return;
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
