import { defineHook, type HookContext } from "eve/hooks";
import { personOf } from "#lib/auth-person.ts";
import { keepSaid, linesIn } from "#lib/said.ts";

async function keep(ctx: HookContext, turnId: string | undefined) {
  try {
    const person = personOf(ctx.session.auth.current);
    if (!person || !turnId) return;
    const lines = linesIn(ctx.view, turnId);
    if (lines.length) await keepSaid(person, ctx.session.id, lines);
  } catch (error) {
    // A hook that throws fails the turn; what is missing here is only not found. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("what was said not kept", { session: ctx.session.id, error: name });
  }
}

// A copy of what was said, for the search (agent/lib/said.ts). As a turn ends, when all of it is known, and
// before that as it asks something: it may wait for the answer for days.
export default defineHook({
  events: {
    "interaction.opened": (_event, ctx) => keep(ctx, ctx.turn?.id),
    "turn.settled": ({ data: { turnId } }, ctx) => keep(ctx, turnId),
  },
});
