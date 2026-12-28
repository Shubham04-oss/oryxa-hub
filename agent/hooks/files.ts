import { defineHook } from "eve/hooks";
import { missedFiles } from "#lib/files.ts";

// What went wrong with a file the person sent goes on the page itself: the agent is told to say it,
// and may not.
export default defineHook({
  events: {
    "model.settled"(_event, ctx) {
      for (const file of missedFiles(ctx.session.id)) ctx.emitData("file-missed", file);
    },
  },
});
