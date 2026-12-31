import { deliveries, reply } from "eve/events";
import { defineHook } from "eve/hooks";
import { personOf } from "#lib/auth-person.ts";
import { wentOn } from "#lib/mac-link.ts";
import { saysAsleep } from "#lib/mac-model.ts";
import { isLateAnswer } from "#lib/session-view.ts";

/**
 * For each rest or late answer that was dropped, and each reminder, the paused reply it came after, whose
 * own rest may still come: eve counts it as a turn, and shows a hook no turn before the last.
 */
// ponytail: in memory, one short entry for each dropped until the hub restarts. After that a paused
// reply is only looked for as the last turn of its chat (`pickUp`, agent/lib/mac-model.ts).
const pausedBefore = new Map<string, string>();

// A reply that paused while the person's Mac slept, and its rest (docs/design.md, section 4). The
// rest belongs right after it: once anything else was said there, it is dropped.
export default defineHook({
  events: {
    "turn.started"({ data: { turnId, follows } }, ctx) {
      const { id, auth } = ctx.session;
      const isRest = deliveries(ctx.view, { turnId }).some((one) => one.reply);
      // Dropped by late-answer.ts, so nobody said anything.
      const isLate = isLateAnswer(ctx.view, turnId);
      const isReminder = Boolean(auth.current?.attributes.reminder);
      if (!isRest && !isLate) {
        const person = personOf(auth.current);
        if (person) wentOn(person, id);
        return;
      }
      const isPaused = follows && saysAsleep(reply(ctx.view, follows).at(-1)?.value);
      const paused = isPaused ? follows : pausedBefore.get(`${id}.${follows}`);
      if (isLate || isReminder) {
        if (paused) pausedBefore.set(`${id}.${turnId}`, paused);
        return;
      }
      // The Mac had told all of it by the time the person wrote, but their message came first. The
      // answer to that may have paused too, so its words alone don't say whose rest this is.
      if (paused && paused === auth.current?.attributes.mac_rest_for) return;
      if (paused) pausedBefore.set(`${id}.${turnId}`, paused);
      ctx.cancel("the conversation went on without it");
    },
  },
});
