import { defineHook } from "eve/hooks";
import { isBehindStop, TAKEN_BACK } from "#lib/session-view.ts";

// Stop means stop: what was sent before it and not heard yet is the person's again (docs/design.md,
// section 4). The page puts it back in the box by what is saved here.
export default defineHook({
  events: {
    "turn.started"({ data: { turnId, follows } }, ctx) {
      if (!isBehindStop(ctx.view, turnId, follows)) return;
      ctx.emitData(TAKEN_BACK, true);
      ctx.cancel("the person pressed Stop after sending it");
    },
  },
});
