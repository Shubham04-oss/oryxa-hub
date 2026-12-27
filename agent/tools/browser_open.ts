import { defineTool } from "eve/tools";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { openPage, pageForModel, site } from "#lib/browser.ts";
import { counted } from "#lib/events.ts";
import { PageRefused, seenAddress, webAddress } from "#lib/read-page.ts";

// Opening only looks, so it sets no approval and never asks (agent/lib/permission.ts).
export default defineTool({
  description:
    "Open a web page in a real browser, beside the chat, where the person sees it too. For a page they " +
    "want opened or shown, one that needs clicking, typing or signing in, or one that can't be read " +
    "otherwise. Not to find or read something yourself: searching and reading are quicker. Only an " +
    "address the person gave you or a search returned. Returns what is on the page.",
  inputSchema: z.strictObject({
    url: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .describe("The page's full address, starting with https:// or http://."),
    on: z
      .literal("computer")
      .optional()
      .describe(
        "Only for a page that needs the computer tool: opens it on that screen. Leave out otherwise.",
      ),
  }),
  label: {
    start: ({ url }) => `Opening ${site(url)}`,
    complete: ({ url }) => `Opened ${site(url)}`,
  },
  execute: ({ url, on }, ctx) =>
    counted(
      ctx,
      "browser_open",
      async () => {
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a browser.");
        // The same rule as read_page: an address a page made up could carry what the person said.
        if (!seenAddress(url, ctx.messages)) {
          throw new PageRefused(
            "Only an address the person gave, or one a web search returned, is opened. " +
              "Click a link on the page, search for the page, or ask the person for its address.",
          );
        }
        return openPage({ url: webAddress(url).href, on }, person, ctx);
      },
      () => ({}),
    ),
  toModelOutput: pageForModel,
});
