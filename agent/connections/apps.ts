import { defineDynamic, defineMcpClientConnection } from "eve/connections";
import { APPS, askWords, toolsOf } from "#lib/apps.ts";
import { personOf } from "#lib/auth-person.ts";
import { composioFromEnv, composioUrl } from "#lib/composio.ts";
import { connectedApps } from "#lib/connections.ts";
import { seatOf } from "#lib/mac-model.ts";
import { askForApps, onlyTheRequester } from "#lib/permission.ts";

// One MCP connection per app the turn's verified person connected, named after the app. Read once
// per turn: an app connected on the Settings page is there from their next message.
export default defineDynamic(async (ctx) => {
  try {
    const settings = composioFromEnv();
    const person = personOf(ctx.session.auth.current);
    // ponytail: on their Mac the agent can't use the hub's tools yet (ORY-404), so none is opened.
    if (!settings || !person || seatOf(ctx.session.auth.current)) return null;
    // By person as well as turn, so nobody who joins a running turn gets another's apps.
    const live = await ctx.memo(["connections", person.personId, ctx.turn?.id ?? null], () =>
      connectedApps(person),
    );
    if (live.length === 0) return null;
    return Object.fromEntries(
      live.map((row) => [
        row.app,
        defineMcpClientConnection({
          url: composioUrl(row.mcpUrl, settings),
          description: `${APPS[row.app].name}: ${APPS[row.app].description}`,
          instanceKey: row.id,
          // Made at each request, so the key is never part of what eve saves.
          headers: () => ({ "x-api-key": settings.apiKey }),
          tools: { allow: toolsOf(row.app) },
          approval: { request: askForApps, response: onlyTheRequester, prompt: askWords },
        }),
      ]),
    );
  } catch (error) {
    // Without their apps the person can still talk to their agent. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("connections not loaded", {
      session: ctx.session.id,
      turn: ctx.turn?.id,
      error: name,
    });
    return null;
  }
});
