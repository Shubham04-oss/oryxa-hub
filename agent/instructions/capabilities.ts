import { defineDynamic, defineInstructions } from "eve/instructions";
import { capabilitiesText } from "#lib/about.ts";
import { APP_NAMES, APPS, type AppName } from "#lib/apps.ts";
import { personOf } from "#lib/auth-person.ts";
import { composioFromEnv } from "#lib/composio.ts";
import { connectedApps } from "#lib/connections.ts";
import { seatOf, worksInCloud } from "#lib/mac-model.ts";
import { toolsFor } from "#lib/tools.ts";

// Read once per turn, for the person the session verified, as agent/connections/apps.ts is, so what
// the model is told it can use is what it has.
export default defineDynamic(async (ctx) => {
  const person = personOf(ctx.session.auth.current);
  if (!person) return null;
  let offered: readonly AppName[] = [];
  let live: AppName[] = [];
  try {
    // Without Composio's key the hub offers no apps, whatever was connected before.
    if (composioFromEnv()) {
      live = await ctx.memo(["capabilities", person.personId, ctx.turn?.id ?? null], async () =>
        (await connectedApps(person)).map(({ app }) => app),
      );
      offered = APP_NAMES;
    }
  } catch (error) {
    // As in agent/connections/apps.ts: without their apps the turn goes on. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("connections not loaded", {
      session: ctx.session.id,
      turn: ctx.turn?.id,
      error: name,
    });
  }
  const auth = ctx.session.auth.current;
  const lines = (connected: boolean) =>
    offered.filter((app) => live.includes(app) === connected).map((app) => APPS[app]);
  const app = seatOf(auth);
  const cloud = worksInCloud(auth);
  const tools = toolsFor({ app, cloud, browses: Boolean(auth?.attributes.mac_browser) });
  return defineInstructions({
    content: capabilitiesText({
      tools,
      connected: lines(true),
      connectable: lines(false),
      onMac: app !== undefined && !cloud,
    }),
  });
});
