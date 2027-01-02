import { idle } from "eve/events";
import { defineHook } from "eve/hooks";
import { agentIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { isOnScreen } from "#lib/browser.ts";
import { noteWork } from "#lib/working.ts";

// By every event, not only a turn's first and last: one that goes on after a restart, or after the
// person's answer, begins with neither. To eve a turn that only waits for the person is idle.
export default defineHook({
  events: {
    async "*"(event, { session, turn, view, now, position }) {
      const caller = session.auth.current;
      const person = personOf(caller);
      if (!person) return;
      const onScreen =
        event.type === "call.requested"
          ? isOnScreen(event.data.capability.name, event.data.input, caller)
          : undefined;
      const how = { works: !idle(view), turn: turn?.id, onScreen, line: position.line };
      try {
        await noteWork(person, session.id, agentIn(caller), how, now);
      } catch (error) {
        // A hook that throws fails the turn. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("work not noted", { session: session.id, error: name });
      }
    },
  },
});
