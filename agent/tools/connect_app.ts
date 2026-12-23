import { HttpError } from "eve/channels/auth";
import { defineTool } from "eve/tools";
import * as z from "zod";
import { APP_NAMES, APPS } from "#lib/apps.ts";
import { personOf } from "#lib/auth-person.ts";
import { composioFromEnv } from "#lib/composio.ts";
import { type AppState, listApps } from "#lib/connections.ts";

// Reading only, so it sets no approval. It never returns an address: the chat's Connect card asks
// the hub for one when the person presses it, so no sign-in link passes through a model.
export default defineTool({
  description:
    "Check whether one of the person's apps is connected. When it is not, or needs connecting " +
    "again, the chat shows them a Connect button: say that in one line, and stop.",
  inputSchema: z.strictObject({ app: z.enum(APP_NAMES).describe("The app to use.") }),
  label: {
    start: ({ app }) => `Checking ${APPS[app].name}`,
    complete: ({ app }) => `Checked ${APPS[app].name}`,
  },
  async execute({ app }, ctx) {
    const { name } = APPS[app];
    const is = (status: AppState | "unavailable") => ({ app, name, status });
    const person = personOf(ctx.session.auth.current);
    const settings = composioFromEnv();
    if (!person || !settings) return is("unavailable");
    try {
      const apps = await listApps(person, settings);
      return is(apps.find((one) => one.app === app)?.state ?? "unavailable");
    } catch (error) {
      if (HttpError.is(error)) return is("unavailable");
      throw error;
    }
  },
});
