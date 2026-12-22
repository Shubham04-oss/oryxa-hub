import { defineTool } from "eve/tools";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { lookAgain, pageForModel } from "#lib/browser.ts";
import { counted } from "#lib/events.ts";

export default defineTool({
  description:
    "Look again at the page open in the browser: after the person gives it back, or when it may " +
    "have changed on its own. browser_open and browser_act already return the page.",
  inputSchema: z.strictObject({}),
  // Housekeeping: the page is in the sidebar, so Chat's tool row leaves this out.
  label: false,
  execute: (_input, ctx) =>
    counted(
      ctx,
      "browser_look",
      async () => {
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a browser.");
        return lookAgain(person, ctx.abortSignal);
      },
      () => ({}),
    ),
  toModelOutput: pageForModel,
});
