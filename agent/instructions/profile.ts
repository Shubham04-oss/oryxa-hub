import { defineDynamic, defineInstructions } from "eve/instructions";
import { personOf } from "#lib/auth-person.ts";
import { type Profile, profileOf } from "#lib/hub-routes.ts";

/** The person's profile as the model reads it; null when they have set nothing. */
export function profileText(profile: Profile): string | null {
  const lines = [
    profile.name && `- Call them ${profile.name}.`,
    profile.timeZone && `- Their time zone is ${profile.timeZone}. Give times in it.`,
    profile.workStart &&
      profile.workEnd &&
      `- They work ${profile.workStart} to ${profile.workEnd}, their time.`,
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return ["# The person you work for", "", ...lines].join("\n");
}

// Read once per turn, for the person the session verified: a change on the Settings page shows
// from their next message.
export default defineDynamic(async (ctx) => {
  const person = personOf(ctx.session.auth.current);
  if (!person) return null;
  const profile = await ctx.memo(["profile", ctx.turn?.id ?? null], () => profileOf(person));
  const content = profileText(profile);
  return content ? defineInstructions({ content }) : null;
});
