import { defineHook } from "eve/hooks";
import { isLateAnswer } from "#lib/session-view.ts";

// An answer whose card closed before eve took it, from the chat, the Inbox or Slack: eve begins a turn
// with it, which our cloud would answer for money. A turn that a real answer goes on with began before.
export default defineHook({
  events: {
    "turn.started"({ data: { turnId } }, ctx) {
      if (isLateAnswer(ctx.view, turnId)) ctx.cancel("nothing waited for this answer");
    },
  },
});
