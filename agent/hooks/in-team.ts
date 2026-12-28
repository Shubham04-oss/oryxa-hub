import { defineHook, type HookContext } from "eve/hooks";
import { inTeam, personOf } from "#lib/auth-person.ts";

// A turn keeps the caller its message came with, so removing someone does not end a reply that is
// running. Before each step, the model's and every tool's, this asks whether they are still here.
async function stopIfRemoved(ctx: HookContext) {
  const person = personOf(ctx.session.auth.current);
  if (!person) return;
  try {
    if (await inTeam(person)) return;
  } catch (error) {
    // Not known is no. Never thrown on: eve lets a tool run whose hook threw (test/mac-turn.test.ts).
    console.error("not known whether they are in the team", {
      session: ctx.session.id,
      error: error instanceof Error ? error.name : typeof error,
    });
  }
  ctx.cancel("they are no longer in the team");
}

export default defineHook({
  events: {
    "model.requested": (_event, ctx) => stopIfRemoved(ctx),
    "call.started": (_event, ctx) => stopIfRemoved(ctx),
  },
});
