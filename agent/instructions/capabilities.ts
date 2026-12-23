import { defineDynamic, defineInstructions } from "eve/instructions";
import { capabilitiesText } from "#lib/about.ts";
import { APP_NAMES, APPS } from "#lib/apps.ts";
import { personOf } from "#lib/auth-person.ts";
import { composioFromEnv } from "#lib/composio.ts";
import { connectedApps } from "#lib/connections.ts";

// Read once per turn, for the person the session verified, as agent/connections/apps.ts is, so what
// the model is told it can use is what it has.
export default defineDynamic(async (ctx) => {
  const person = personOf(ctx.session.auth.current);
  if (!person) return null;
  // Without Composio's key the hub offers no apps, whatever was connected before.
  const offered = composioFromEnv() ? APP_NAMES : [];
  const live = await ctx.memo(["capabilities", person.personId, ctx.turn?.id ?? null], async () =>
    offered.length > 0 ? (await connectedApps(person)).map(({ app }) => app) : [],
  );
  const lines = (connected: boolean) =>
    offered.filter((app) => live.includes(app) === connected).map((app) => APPS[app]);
  return defineInstructions({
    content: capabilitiesText({ connected: lines(true), connectable: lines(false) }),
  });
});
