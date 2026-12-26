import { defineDynamic, defineInstructions } from "eve/instructions";
import { agentText } from "#lib/about.ts";
import { agentIn, agentOf } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";

// Read once per turn, for the person the session verified: a change on the Agent page shows from
// their next message.
export default defineDynamic(async (ctx) => {
  const auth = ctx.session.auth.current;
  const person = personOf(auth);
  if (!person) return null;
  const agent = await ctx.memo(["agent", ctx.turn?.id ?? null], () =>
    agentOf(person, agentIn(auth)),
  );
  return agent && defineInstructions({ content: agentText(agent) });
});
