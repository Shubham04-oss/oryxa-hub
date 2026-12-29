import { defineHook } from "eve/hooks";
import { sharedIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { heard } from "#lib/shared-chat.ts";

// What a person's agent was told of a shared chat (`withNews`, agent/channels/eve.ts) counts as heard once a
// model has answered with it, or was stopped as it did. eve drops what came with a message that was taken
// back, or that the model's provider refused: then it is told again with their next message.
// ponytail: where a teammate's own words are what is refused, so is every message in our cloud until newer
// ones have pushed them out. Worse would be an agent that never knows what it missed.
export default defineHook({
  events: {
    async "model.settled"({ data }, { session }) {
      if (data.outcome !== "completed" && data.outcome !== "interrupted") return;
      const caller = session.auth.current;
      const [person, chat] = [personOf(caller), sharedIn(caller)];
      const to = Number(caller?.attributes.shared_chat_to);
      if (!person || !chat || !to) return;
      try {
        await heard(person, chat, to);
      } catch (error) {
        // Told twice at worst; a hook that throws fails the turn. Ids only.
        const name = error instanceof Error ? error.name : typeof error;
        console.error("shared chat not marked as heard", { session: session.id, error: name });
      }
    },
  },
});
