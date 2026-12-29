import { defineHook } from "eve/hooks";
import { sharedIn } from "#lib/agents.ts";
import { personOf } from "#lib/auth-person.ts";
import { heard } from "#lib/shared-chat.ts";

// What a person's agent was told of a shared chat (`withNews`, agent/channels/eve.ts) counts as heard once a
// model is asked with it. eve drops what came with a message that was taken back, and a hub may stop before
// the turn begins: then it is told again with their next message.
export default defineHook({
  events: {
    async "model.requested"(_event, { session }) {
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
