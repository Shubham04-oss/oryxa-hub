import { defineTool } from "eve/tools";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { actOnPage, type NextAct, pageForModel, site } from "#lib/browser.ts";
import { counted } from "#lib/events.ts";
import { askOncePerSite, onlyTheRequester } from "#lib/permission.ts";

const WORDS = {
  click: ["Clicking", "Clicked"],
  type: ["Typing in", "Typed in"],
  select: ["Choosing in", "Chose in"],
} as const;

/** The step in full, so nobody approves blind: what is typed or chosen is shown, not just where. */
const inFull = ({ action, name, text, enter }: NextAct) =>
  action === "click"
    ? `click “${name}”`
    : `${action === "type" ? "type" : "choose"} “${text ?? ""}” in “${name}”` +
      (action === "type" && enter ? " and press Enter" : "");

const step = {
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
};

/** Slack's card shows 3,000 letters of what was asked for, the names of its parts too, and cuts the rest. */
const MOST_ON_CARD = 2_800;

type Steps = NextAct & { more?: NextAct[] };
const label = ({ action, name, more = [] }: Steps, tense: 0 | 1) =>
  `${WORDS[action][tense]} “${name}”` +
  (more.length > 0 ? ` and ${more.length} more step${more.length === 1 ? "" : "s"}` : "");

export default defineTool({
  description:
    "Click, type or choose on the page open in the browser, then see what is new on it. Name the " +
    "thing by the role and name it has in what you saw. Do all that you can already see to do in one " +
    "call, such as a whole form: the first step here, the others in more. Never a password or a code, " +
    "and never the last step of paying, sending or posting: ask the person to do those on the page " +
    "themselves.",
  inputSchema: z
    .strictObject({
      site: z
        .string()
        .trim()
        .max(255)
        .refine((named) => site(named) !== "", "Name the site the page is on: example.com.")
        .describe("The site the page is on now: example.com."),
      ...step,
      more: z
        .array(z.strictObject(step))
        .max(19)
        .optional()
        .describe(
          "The steps after this one on the same page, in order. They end if another page comes.",
        ),
    })
    .refine(
      (input) => !input.more?.length || JSON.stringify(input).length <= MOST_ON_CARD,
      "That is more than the person can be shown at once. Do it in two calls, or more.",
    ),
  label: {
    start: (input) => label(input, 0),
    complete: (input) => label(input, 1),
  },
  approval: {
    request: askOncePerSite,
    response: onlyTheRequester,
    prompt: ({ input }) =>
      `Use ${site(input.site)} for you?\nFirst: ${[input, ...(input.more ?? [])].map(inFull).join(", then ")}. ` +
      "It can click and type there until this chat ends.",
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
