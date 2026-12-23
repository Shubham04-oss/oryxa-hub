import { defineDynamic, defineInstructions } from "eve/instructions";
import { profileText } from "#lib/about.ts";
import { personOf } from "#lib/auth-person.ts";
import { profileOf } from "#lib/hub-routes.ts";

// Read once per turn, for the person the session verified: a change on the Settings page shows
// from their next message.
export default defineDynamic(async (ctx) => {
  const person = personOf(ctx.session.auth.current);
  if (!person) return null;
  const profile = await ctx.memo(["profile", ctx.turn?.id ?? null], () => profileOf(person));
  const content = profileText(profile);
  return content ? defineInstructions({ content }) : null;
});
