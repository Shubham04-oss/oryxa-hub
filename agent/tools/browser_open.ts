import { defineTool } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { openPage, pageForModel, site } from "#lib/browser.ts";
import { counted } from "#lib/events.ts";
import { seatOf } from "#lib/mac-model.ts";
import { onlyTheRequester, SCHEDULED_APPROVAL_DENIED } from "#lib/permission.ts";
import { PageRefused, seenAddress, webAddress } from "#lib/read-page.ts";

/**
 * With `ask`, an address that nobody gave: only the person's yes opens it, on `do_anything` too, since
 * a page may have made it up to carry away what they said. Only for their own Claude and Codex, which
 * search with a tool of their own, so the hub never sees what it found.
 */
export const askForAddress: ApprovalPolicy<{ url: string; ask?: true }> = ({
  session,
  toolInput,
}) => {
  if (toolInput && !toolInput.ask) return "not-applicable";
  const auth = session.auth.current;
  if (!personOf(auth) || !seatOf(auth))
    return { type: "denied", reason: "Search for the page, or ask the person for its address." };
  if (session.schedule !== undefined) return SCHEDULED_APPROVAL_DENIED;
  try {
    // One that would be refused after the yes asks nobody.
    if (toolInput) webAddress(toolInput.url);
  } catch (error) {
    return { type: "denied", reason: (error as Error).message };
  }
  return "user-approval";
};

// Opening only looks, so it asks for nothing but an address that nobody gave.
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
    ask: z
      .literal(true)
      .optional()
      .describe(
        "Only when you are Claude or Codex on the person's Mac, for an address you found with your " +
          "own web search: shows them the full address, and opens it once they say yes. Leave out " +
          "for an address they gave you.",
      ),
  }),
  label: {
    start: ({ url }) => `Opening ${site(url)}`,
    complete: ({ url }) => `Opened ${site(url)}`,
  },
  approval: {
    request: askForAddress,
    response: onlyTheRequester,
    // As it will be sent, so nothing in it can hide or look like something else.
    prompt: ({ input }) => `Open this page?\n${webAddress(input.url).href}`,
  },
  execute: ({ url, on, ask }, ctx) =>
    counted(
      ctx,
      "browser_open",
      async () => {
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a browser.");
        // The same rule as read_page: an address a page made up could carry what the person said.
        // One with `ask` gets here only with their yes to it (askForAddress).
        if (!ask && !seenAddress(url, ctx.messages)) {
          throw new PageRefused(
            seatOf(ctx.session.auth.current)
              ? "The person did not give this address. If you found it by searching, call this again " +
                  "with ask set to true: they see the address and say yes or no."
              : "Only an address the person gave, or one a web search returned, is opened. " +
                  "Click a link on the page, search for the page, or ask the person for its address.",
          );
        }
        return openPage({ url: webAddress(url).href, on }, person, ctx);
      },
      () => ({}),
    ),
  toModelOutput: pageForModel,
});
