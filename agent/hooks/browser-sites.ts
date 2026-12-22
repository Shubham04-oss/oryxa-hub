import { interaction } from "eve/events";
import { defineHook } from "eve/hooks";
import { browserState, site } from "#lib/browser.ts";

// A yes to acting on a site covers it for the rest of the conversation (askOncePerSite): it is
// remembered here, where the person's answer lands, so a call that ran without asking never counts.
export default defineHook({
  events: {
    "interaction.settled": (event, ctx) => {
      if (event.data.outcome !== "accepted") return;
      const asked = interaction(ctx.view, event.data.interactionId);
      if (asked?.request.kind !== "approval" || asked.call?.name !== "browser_act") return;
      const { site: named } = (asked.call.input ?? {}) as { site?: unknown };
      if (typeof named !== "string") return;
      const here = site(named);
      browserState.update((state) =>
        state.sites.includes(here) ? state : { ...state, sites: [...state.sites, here] },
      );
    },
  },
});
