import { HttpError } from "eve/channels/auth";
import { defineTool } from "eve/tools";
import * as z from "zod";
import type { Profile } from "#lib/about.ts";
import { personOf } from "#lib/auth-person.ts";
import { publish } from "#lib/events.ts";
import { profileIn, saveProfile } from "#lib/hub-routes.ts";
import { askFirst, onlyTheRequester } from "#lib/permission.ts";
import { moveBriefToTimeZone } from "#lib/scheduler.ts";

const BLANK: Profile = { name: "", timeZone: "", workStart: "", workEnd: "" };
const LABELS: Record<keyof Profile, string> = {
  name: "What to call you",
  timeZone: "Time zone",
  workStart: "Work starts",
  workEnd: "Work ends",
};

const field = (description: string) => z.string().optional().describe(description);

export default defineTool({
  description:
    "Change the person's own profile: what to call them, their time zone and their working hours. " +
    "Only the fields given change; an empty string clears one.",
  inputSchema: z
    .strictObject({
      name: field("What to call them."),
      timeZone: field("Their time zone, an IANA name such as Asia/Kolkata."),
      workStart: field("When their working day starts, HH:MM on a 24-hour clock."),
      workEnd: field("When their working day ends, HH:MM on a 24-hour clock."),
    })
    // The Settings page's checks, before anyone is asked to approve a change that would fail.
    .superRefine((change, ctx) => {
      if (Object.values(change).every((value) => value === undefined)) {
        ctx.addIssue({ code: "custom", message: "Name at least one thing to change." });
      }
      try {
        profileIn({ ...BLANK, ...change });
      } catch (error) {
        if (!HttpError.is(error)) throw error;
        ctx.addIssue({ code: "custom", message: error.message });
      }
    }),
  label: { start: () => "Changing your profile", complete: () => "Changed your profile" },
  approval: {
    request: askFirst,
    response: onlyTheRequester,
    // Every change in full, so nobody approves blind; one line, as a card's heading shows it.
    prompt: ({ input }) => {
      const changes = (Object.keys(LABELS) as (keyof Profile)[]).flatMap((key) => {
        const value = input[key]?.trim();
        if (value === undefined) return [];
        return [`${LABELS[key]}: ${value === "" ? "cleared" : value}`];
      });
      return `Change your profile? ${changes.join("; ")}.`;
    },
  },
  async execute(change, ctx) {
    const person = personOf(ctx.session.auth.current);
    if (!person) throw new Error("Only a signed-in person's agent can change this.");
    // The same code and the same event as the Settings page.
    const event = await saveProfile(person, (current) => ({ ...current, ...change }));
    if (event) await publish(event);
    await moveBriefToTimeZone(person);
    return { changed: event?.data.fields ?? [] };
  },
});
