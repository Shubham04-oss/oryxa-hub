// A choice that is a ticket: a train, a room, a table. The web app draws it so in the place of the choice's
// words (web/src/data/inbox.ts). No Node built-ins here: the Mac's own questions are read with it too, in a
// module that eve's workflow compiler bundles (mac-prompt-schema.ts).
import * as z from "zod";

const words = (most: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(most)
    // One line, as a ticket has no room for two.
    .regex(/^[^\p{Cc}\u2028\u2029]*$/u);

export const ticketSchema = z.strictObject({
  over: words(40).optional().describe("The small line above, such as the day: Friday, 1 January"),
  big: words(24).describe("The one fact to choose by, such as when it leaves: 08:10"),
  under: words(40).optional().describe("Where and when it ends: Mumbai 11:20"),
  note: words(60).optional().describe("What else tells it apart: 3 h 10 min, direct"),
  price: words(24).optional().describe("With its currency: ₹1,240"),
  seat: words(24).optional().describe("The kind of seat, room or table: Window"),
});
export type Ticket = z.infer<typeof ticketSchema>;

/** The whole of a text that is one `ticket` block. */
const BLOCK = /^\s*(`{3,}|~{3,})ticket[^\S\n]*\n([\s\S]*?)\n\s*\1\s*$/i;
/** The ticket that a text is, or nothing for any other text, and for one that does not hold to the rules. */
export function ticketIn(text = ""): Ticket | undefined {
  const [, , json = ""] = BLOCK.exec(text) ?? [];
  try {
    return ticketSchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
}
