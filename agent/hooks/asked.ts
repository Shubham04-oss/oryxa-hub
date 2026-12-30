import { reply, turn } from "eve/events";
import { defineHook } from "eve/hooks";
import { resumeHook } from "eve/workflow/api";
import { ASKED_BY, type AskedEnd } from "#lib/asked.ts";
import { personOf } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { askedOnMac } from "#lib/inbox.ts";
import { saysAsleep } from "#lib/mac-model.ts";

/** As much of an answer as goes back. The rest is in the chat it is from. */
const MOST = 20_000;

// What another agent of the person's came to goes back to the main agent's call that asked for it.
export default defineHook({
  events: {
    async "turn.settled"({ data: { turnId } }, { session, view }) {
      // Who began the chat: a person who writes there meanwhile is the turn's caller from then on.
      const { initiator } = session.auth;
      const token = initiator?.attributes[ASKED_BY];
      const person = personOf(initiator);
      const over = turn(view, turnId);
      // Only the turn that began with the work is for the call: what is said there later is theirs.
      if (typeof token !== "string" || !person || over?.metadata?.[ASKED_BY] !== token) return;
      const last = reply(view, turnId).at(-1)?.value;
      const words = typeof last === "string" ? last.trim() : "";
      // ponytail: it goes on once their Mac wakes, but tells nobody then: the call that waits ends after
      // its half hour, and says where the answer will be.
      if (saysAsleep(words)) return;
      const how: AskedEnd =
        over.outcome === "cancelled"
          ? { problem: "The person stopped it." }
          : askedOnMac(view, turnId).prompt
            ? { problem: "It asked the person something in its own chat, and goes on there." }
            : over.outcome === "completed" && words
              ? { answer: words.length > MOST ? `${words.slice(0, MOST)} … (cut short)` : words }
              : { problem: "It could not finish. What it did is in its own chat." };
      try {
        await resumeHook(token, how);
        // They have the answer where they asked, so its own chat has no news for them.
        if ("answer" in how)
          await transaction(person, (query) =>
            query("update conversation set seen_at = greatest(seen_at, $2) where session_id = $1", [
              session.id,
              over.endedAt,
            ]),
          );
      } catch (error) {
        // Nothing waits any more, as after a stop or half an hour. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("nobody waits for this answer", { session: session.id, error: name });
      }
    },
  },
});
