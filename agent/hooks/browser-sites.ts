import { interaction } from "eve/events";
import { defineHook } from "eve/hooks";
import { rememberYes } from "#lib/permission.ts";

// A yes to acting on a site covers it for the rest of the conversation (agent/lib/permission.ts).
export default defineHook({
  events: {
    "interaction.settled": (event, ctx) => {
      try {
        if (event.data.outcome !== "accepted") return;
        const asked = interaction(ctx.view, event.data.interactionId);
        if (asked?.request.kind === "approval") {
          rememberYes(ctx.session.auth.current, asked.call);
        }
      } catch (error) {
        // A hook that throws fails the turn; forgetting a yes only asks again. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("browser site not remembered", { session: ctx.session.id, name });
      }
    },
  },
});
