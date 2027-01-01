import { deliveries, failure, reply, runs, type TurnObservation, turn } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { type Person, personOf } from "#lib/auth-person.ts";
import { pausedBrief, saveBriefTurnOutcome } from "#lib/brief.ts";
import { publish, turnEvent } from "#lib/events.ts";
import { sayBriefSoon } from "#lib/job.ts";
import { turnOver } from "#lib/mac-link.ts";
import { beforeSleep, saysAsleep, seatOf } from "#lib/mac-model.ts";
import { briefCame } from "#lib/say-brief.ts";

/**
 * Keeps a brief once it is whole: one that paused as their Mac fell asleep with its rest, which goes on
 * from what it had `said`. Never throws.
 */
async function keepBrief(
  { session, view, now }: Pick<HookContext, "session" | "view" | "now">,
  person: Person,
  { turnId, outcome }: TurnObservation,
  said = "",
) {
  try {
    const parts = reply(view, turnId);
    const paused = saysAsleep(parts.at(-1)?.value);
    const words = parts.map(({ value }) => value).join("\n");
    if (paused) pausedBrief.update(() => ({ turn: turnId, said: beforeSleep(words) }));
    const [first, ...others] = parts;
    // As the Mac's own say it (agent/lib/mac-model.ts): it broke off, signed out or with the plan used up,
    // or had no words after its last step. No model ran for a rest, so that one says it itself.
    const isWhole =
      runs(view, { turnId }).at(-1)?.finishReason !== "other" &&
      !session.auth.current?.attributes.mac_rest_broke;
    const replyParts = first ? [{ ...first, value: `${said}${first.value}` }, ...others] : [];
    const saved = await saveBriefTurnOutcome({
      ...{ person, sessionId: session.id, turnId, now },
      outcome: isWhole ? outcome : "failed",
      paused,
      replyParts,
      scheduleInstance: session.schedule?.instance,
      occurrenceId: session.schedule?.occurrenceId,
    });
    // The last it wrote is the brief: what it said between its steps stays in the chat that it was made in.
    const text = String(replyParts.at(-1)?.value ?? "").trim();
    if (!saved || !text) return;
    briefCame(person, session.id, [text, saved.late].filter(Boolean).join("\n\n"));
    sayBriefSoon(person);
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
        const observed = turn(ctx.view, turnId);
        // Under the name macModel gives it (agent/lib/mac-model.ts).
        const wasCut = observed?.outcome === "cancelled" && !!seatOf(ctx.session.auth.current);
        if (person) turnOver(person, `${ctx.session.id}.${turnId}`, wasCut);
        const isRest = deliveries(ctx.view, { turnId }).some(({ reply }) => reply);
        const restFor = isRest && ctx.session.auth.current?.attributes.mac_rest_for;
        const paused = restFor ? pausedBrief.get() : undefined;
        // What they ask in its chat before the rest came may pause too, and is no brief.
        const isBriefs = paused && paused.turn === restFor;
        if (person && observed && (isBriefs || ctx.session.schedule?.definition === "brief"))
          await keepBrief(ctx, person, observed, paused?.said);
        // The rest of a reply that paused: the turn it is of has published its own. Or a reminder: no model ran.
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
