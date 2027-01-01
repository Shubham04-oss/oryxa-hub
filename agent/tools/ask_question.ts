import { defineDynamic, defineTool } from "eve/tools";
import { askQuestion } from "eve/tools/ask_question";
import * as z from "zod";
import { ticketSchema } from "#lib/ticket.ts";

/**
 * eve's own tool, with its handling of answers, whose choices may each have a ticket. What eve asks with has
 * no place for one, so it stays in the call's input: the chat reads it there, and the Inbox keeps it beside
 * the choice (agent/hooks/inbox.ts).
 */
const ask = defineTool({
  ...askQuestion,
  inputSchema: z.strictObject({
    question: z
      .string()
      .min(1)
      .max(2_000)
      .describe("The question to show the user, with the context needed to answer it."),
    options: z
      .array(
        z.strictObject({
          label: z.string().min(1).max(80).describe("User-facing label, 1-5 words."),
          description: z
            .string()
            .min(1)
            .max(200)
            .describe("One short sentence on the impact or tradeoff of choosing this option."),
          ticket: ticketSchema
            .optional()
            .describe(
              "For a journey, a booking or another thing with a time or a price: drawn in place of the " +
                "words above, so they still have to say it. For all of the choices or for none.",
            ),
        }),
      )
      .min(2)
      .max(3)
      // The label is what the answer comes back as.
      .refine((all) => new Set(all.map(({ label }) => label)).size === all.length, {
        message: "Option labels must be unique.",
      })
      .optional()
      .describe(
        'Two or three mutually exclusive choices, recommended option first. Omit for an open-ended question. Never include an "Other" option.',
      ),
  }),
});

// Only where somebody is there to answer: a brief that asked would wait, and never be sent.
export default defineDynamic(({ session }) => (session.schedule ? null : ask));
