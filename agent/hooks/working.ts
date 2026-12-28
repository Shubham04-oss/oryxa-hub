import { idle } from "eve/events";
import { defineHook } from "eve/hooks";
import { agentIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { noteWork } from "#lib/working.ts";

// By every event, not only a turn's first and last: one that goes on after a restart, or after the
// person's answer, begins with neither. To eve a turn that only waits for the person is idle.
export default defineHook({
  events: {
    "*"(_event, { session, view, now }) {
      const caller = session.auth.current;
      const person = personOf(caller);
      if (person) noteWork(person, session.id, agentIn(caller), !idle(view), now);
    },
  },
});
