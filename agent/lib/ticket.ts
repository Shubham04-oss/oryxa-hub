// A choice that is a ticket: a train, a room, a table. The web app draws it so in the place of the choice's
// words (web/src/data/inbox.ts). No Node built-ins here: the Mac's own questions are read with it too, in a
// module that eve's workflow compiler bundles (mac-prompt-schema.ts).
import * as z from "zod";
import { PICTURE_HELPS } from "#lib/about.ts";

const words = (most: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(most)
    // One line, as a ticket has no room for two.
    .regex(/^[^\p{Cc}\u2028\u2029]*$/u);

/** A file on the agent's computer and never an address: a page of ours loads nothing from a stranger. */
const pictureSchema = z.strictObject({
  path: z
    .string()
    .trim()
    .max(1024)
    .regex(
      /^\/workspace\/[^\p{Cc}]+\.(png|jpe?g|webp)$/iu,
      "A PNG, JPEG or WebP file in /workspace.",
    )
    .describe(
      "The file, such as /workspace/rooms/deskhouse.png, up to 2 MB. Leave it there, unchanged.",
    ),
  alt: words(120).describe("What it shows, for somebody who cannot see it: A long table for six"),
});

export const ticketSchema = z.strictObject({
  over: words(40).optional().describe("The small line above, such as the day: Friday, 1 January"),
  big: words(24).describe("The one fact to choose by, such as when it leaves: 08:10"),
  under: words(40).optional().describe("Where and when it ends: Mumbai 11:20"),
  note: words(60).optional().describe("What else tells it apart: 3 h 10 min, direct"),
  price: words(24).optional().describe("With its currency: ₹1,240"),
  seat: words(24).optional().describe("The kind of seat, room or table: Window"),
  picture: pictureSchema
    .optional()
    .describe(`A picture on top of it, that you have as a file. ${PICTURE_HELPS}`),
});
export type Ticket = z.infer<typeof ticketSchema>;

/** The whole of a trimmed text that is one `ticket` block. No space here runs over lines, so it stays linear. */
const BLOCK = /^(`{3,}|~{3,})ticket[^\S\n]*\n([\s\S]*?)\n[^\S\n]*\1$/i;
/** The ticket that a text is, or nothing for any other text, and for one that does not hold to the rules. */
export function ticketIn(text = ""): Ticket | undefined {
  const [, , json = ""] = BLOCK.exec(text.trim()) ?? [];
  try {
    const given = JSON.parse(json);
    // With a picture that cannot be had, such as an address or a file on the Mac, it is a ticket all the same.
    const { picture: _, ...rest } = given;
    return ticketSchema.safeParse(given).data ?? ticketSchema.safeParse(rest).data;
  } catch {
    return undefined;
  }
}
