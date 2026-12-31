import { defineDynamic, defineInstructions } from "eve/instructions";
import { sharedIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { standingOf } from "#lib/job.ts";
import { seatOf } from "#lib/mac-model.ts";

// How the jobs of this chat stand, for whoever can begin some (agent/tools/jobs.ts). Read once per turn, and
// said again only when it has changed: it stays in the chat's history, so what came before it is not sent
// anew. Not where the answer goes to teammates.
export default defineDynamic(async (ctx) => {
  const { id, auth } = ctx.session;
  const person = personOf(auth.current);
  if (!person || !seatOf(auth.current) || sharedIn(auth.current)) return null;
  const content = await ctx
    .memo(["jobs", ctx.turn?.id ?? null], () => standingOf(person, id))
    .catch((error: unknown) => {
      // The turn goes on without it. Ids only.
      const name = error instanceof Error ? error.name : typeof error;
      console.error("jobs not told", { session: id, turn: ctx.turn?.id, error: name });
      return null;
    });
  return content ? defineInstructions({ role: "user", content }) : null;
});
