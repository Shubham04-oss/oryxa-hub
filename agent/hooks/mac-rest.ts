import { deliveries, reply } from "eve/events";
import { defineHook } from "eve/hooks";
import { personOf } from "#lib/auth-person.ts";
import { wentOn } from "#lib/mac-link.ts";
import { saysAsleep } from "#lib/mac-model.ts";

// A reply that paused while the person's Mac slept, and its rest (docs/design.md, section 4). The
// rest belongs right after it: once anything else was said there, it is dropped.
export default defineHook({
  events: {
    "turn.started"({ data: { turnId, follows } }, ctx) {
      const isRest = deliveries(ctx.view, { turnId }).some((one) => one.reply);
      if (!isRest) {
        const person = personOf(ctx.session.auth.current);
        if (person) wentOn(person, ctx.session.id);
        return;
      }
      // The Mac had told all of it by the time the person wrote, but their message came first.
      const paused = follows && saysAsleep(reply(ctx.view, follows).at(-1)?.value);
      if (!paused) ctx.cancel("the conversation went on without it");
    },
  },
});
