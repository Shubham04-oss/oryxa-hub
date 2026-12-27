import { defineTool } from "eve/tools";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { actOnPage, pageForModel, site } from "#lib/browser.ts";
import { counted } from "#lib/events.ts";
import type { Act } from "#lib/mac-link.ts";
import { askOncePerSite, onlyTheRequester } from "#lib/permission.ts";

const WORDS = {
  click: ["Clicking", "Clicked"],
  type: ["Typing in", "Typed in"],
  select: ["Choosing in", "Chose in"],
} as const;

/** The step in full, so nobody approves blind: what is typed or chosen is shown, not just where. */
const inFull = ({ action, name, text, enter }: Act) =>
  action === "click"
    ? `click “${name}”`
    : `${action === "type" ? "type" : "choose"} “${text ?? ""}” in “${name}”` +
      (action === "type" && enter ? " and press Enter" : "");

export default defineTool({
  description:
    "Click, type or choose on the page open in the browser, then see what the page says. Name the " +
    "thing by the role and name it has in what you saw. Never a password or a code, and never the " +
    "last step of paying, sending or posting: ask the person to do those on the page themselves.",
  inputSchema: z.strictObject({
    site: z
      .string()
      .trim()
      .max(255)
      .refine((named) => site(named) !== "", "Name the site the page is on: example.com.")
      .describe("The site the page is on now: example.com."),
    action: z.enum(["click", "type", "select"]),
    role: z
      .enum([
        "button",
        "checkbox",
        "combobox",
        "link",
        "menuitem",
        "option",
        "radio",
        "searchbox",
        "slider",
        "spinbutton",
        "switch",
        "tab",
        "textbox",
      ])
      .describe("Its role, as the page's text gives it."),
    name: z.string().max(500).describe("Its name, exactly as in the quotes."),
    nth: z.int().min(1).max(500).optional().describe("Which one, when several share the name."),
    text: z.string().max(5_000).optional().describe("What to type, or the option to choose."),
    enter: z.boolean().optional().describe("Press Enter after typing."),
  }),
  label: {
    start: ({ action, name }) => `${WORDS[action][0]} “${name}”`,
    complete: ({ action, name }) => `${WORDS[action][1]} “${name}”`,
  },
  approval: {
    request: askOncePerSite,
    response: onlyTheRequester,
    prompt: ({ input }) =>
      `Use ${site(input.site)} for you?\nFirst: ${inFull(input)}. It can click and type there until ` +
      "this chat ends.",
  },
  execute: (input, ctx) =>
    counted(
      ctx,
      "browser_act",
      async () => {
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a browser.");
        return actOnPage(input, person, ctx);
      },
      () => ({}),
    ),
  toModelOutput: pageForModel,
});
