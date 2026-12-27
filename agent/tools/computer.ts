import { defineTool } from "eve/tools";
import * as z from "zod";
import { personOf } from "#lib/auth-person.ts";
import { site } from "#lib/browser.ts";
import { screenForModel, useComputer } from "#lib/computer.ts";
import { counted } from "#lib/events.ts";
import { askForComputer, onlyTheRequester } from "#lib/permission.ts";

const inputSchema = z.strictObject({
  action: z.enum([
    ...(["look", "click", "double_click", "right_click"] as const),
    ...(["drag", "scroll", "type", "press"] as const),
  ]),
  x: z.int().min(0).max(1279).optional().describe("Pixels from the picture's left edge."),
  y: z.int().min(0).max(799).optional().describe("Pixels from the picture's top edge."),
  toX: z.int().min(0).max(1279).optional().describe("Where a drag ends."),
  toY: z.int().min(0).max(799).optional().describe("Where a drag ends."),
  amount: z.int().min(-30).max(30).optional().describe("Notches to scroll: below zero is up."),
  text: z.string().max(300).optional().describe("What to type, where the keys go now."),
  keys: z.string().max(40).optional().describe("What to press: Enter, ArrowDown, Control+A."),
  site: z
    .string()
    .trim()
    .max(255)
    .refine((named) => site(named) !== "", "Name the site the page is on: example.com.")
    .optional()
    .describe("The site the page is on now, example.com. Needed for anything on a web page."),
  what: z.string().max(100).optional().describe("What is there, for the person: the Save button."),
});
type Step = z.infer<typeof inputSchema>;

const WORDS = {
  look: ["Looking at the screen", "Looked at the screen"],
  click: ["Clicking", "Clicked"],
  double_click: ["Double-clicking", "Double-clicked"],
  right_click: ["Right-clicking", "Right-clicked"],
  drag: ["Dragging", "Dragged"],
  scroll: ["Scrolling", "Scrolled"],
  type: ["Typing", "Typed"],
  press: ["Pressing", "Pressed"],
} as const;
const label = ({ action, what, keys }: Step, tense: 0 | 1) => {
  const on = action === "press" ? keys : action !== "look" && what && `“${what}”`;
  return [WORDS[action][tense], on].filter(Boolean).join(" ");
};

/** The step in full, so nobody approves blind: a place on the screen says nothing by itself. */
const inFull = ({ action, what, text, keys }: Step) =>
  action === "type"
    ? `type “${text ?? ""}”`
    : action === "press"
      ? `press ${keys ?? ""}`
      : action.replace("_", "-") + (what ? ` what it sees as “${what}”` : "");

export default defineTool({
  description:
    "See the screen of the person's cloud computer, 1280 by 800 pixels, and use its mouse and keys. " +
    "Every step shows you the screen after it. For what browser_open and browser_act cannot do on a " +
    "web page, such as a drawing, a map or dragging, and for the Files window on its desktop. Open " +
    "the page on this screen first: browser_open with on set to computer. Never a password or a code, " +
    "and never the last step of paying, sending or posting: ask the person to do those there themselves.",
  inputSchema,
  label: { start: (step) => label(step, 0), complete: (step) => label(step, 1) },
  approval: {
    request: askForComputer,
    response: onlyTheRequester,
    prompt: ({ input }) =>
      `Use ${site(input.site ?? "")} for you?\nFirst: ${inFull(input)}. It can use the mouse and ` +
      "the keys there until this chat ends.",
  },
  execute: ({ what: _, ...step }, ctx) =>
    counted(
      ctx,
      "computer",
      async () => {
        const person = personOf(ctx.session.auth.current);
        if (!person) throw new Error("Only a signed-in person's agent has a computer.");
        return useComputer(step, person, ctx);
      },
      () => ({}),
    ),
  toModelOutput: screenForModel,
});
