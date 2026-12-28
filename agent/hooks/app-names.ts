import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { keepNames } from "#lib/app-names.ts";
import { kindOf } from "#lib/apps.ts";

// Keeps the names in what a connected app's read answered, for the card of a later change to it.
export default defineHook({
  events: {
    "call.settled"(event, ctx) {
      const { callId } = event.data;
      try {
        const settled = call(ctx.view, callId);
        // Only reads: what a change answers can repeat what the model sent it.
        if (settled?.outcome !== "completed" || kindOf(settled.name) !== "read") return;
        keepNames(settled.name, settled.output);
      } catch (error) {
        // A hook that throws fails the turn; a card without a name must not. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("app names not kept", { session: ctx.session.id, id: callId, name });
      }
    },
  },
});
