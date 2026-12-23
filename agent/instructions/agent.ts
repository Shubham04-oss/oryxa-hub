import { defineDynamic, defineInstructions } from "eve/instructions";
import { agentText } from "#lib/about.ts";
import { personOf } from "#lib/auth-person.ts";
import { mainAgentOf } from "#lib/hub-routes.ts";

// Read once per turn, for the person the session verified: a change on the Agent page shows from
// their next message.
export default defineDynamic(async (ctx) => {
  const person = personOf(ctx.session.auth.current);
  if (!person) return null;
  const agent = await ctx.memo(["agent", ctx.turn?.id ?? null], () => mainAgentOf(person));
  const content = agent && agentText(agent);
  return content ? defineInstructions({ content }) : null;
});
