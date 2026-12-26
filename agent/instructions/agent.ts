import { defineDynamic, defineInstructions } from "eve/instructions";
import { agentText } from "#lib/about.ts";
import { agentIn, agentOf } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";

// Read once per turn, for the person the session verified: a change on the Agent page shows from
// their next message. Once per agent too: a message into a running turn can find its chat's gone.
export default defineDynamic(async (ctx) => {
  const auth = ctx.session.auth.current;
  const person = personOf(auth);
  if (!person) return null;
  const id = agentIn(auth);
  const agent = await ctx.memo(["agent", ctx.turn?.id ?? null, id], () => agentOf(person, id));
  return agent && defineInstructions({ content: agentText(agent) });
});
