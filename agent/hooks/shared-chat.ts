import { defineState } from "eve/context";
import { defineHook, type HookContext } from "eve/hooks";
import { sharedIn } from "#lib/agents.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { heard, unheard } from "#lib/shared-chat.ts";

/** The last turn that told of the chat, and how far their agent had heard it before. */
const told = defineState<{ turn?: string; from: number }>("hub.shared-chat", () => ({ from: 0 }));

async function mark(
  { session }: HookContext,
  write: (person: Person, chat: string) => Promise<unknown>,
) {
  const caller = session.auth.current;
  const [person, chat] = [personOf(caller), sharedIn(caller)];
  if (!person || !chat) return;
  try {
    await write(person, chat);
  } catch (error) {
    // A hook that throws fails the turn. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("shared chat not marked as heard", { session: session.id, error: name });
  }
}

// What a person's agent was told of a shared chat (`withNews`, agent/channels/eve.ts) counts as heard once a
// model is asked with it, so what they send while it answers does not bring it again. If the turn then
// fails it is told again: when the model's provider refuses, eve takes out of the conversation all that
// came in that turn. Making the conversation shorter asks a model too, but tells it nothing new.
// ponytail: after another failure, say a gateway that is down, it is still there, and so told twice. And
// where a teammate's own words are what is refused, so is every message in our cloud until newer ones have
// pushed them out. Worse would be an agent that never knows what it missed.
export default defineHook({
  events: {
    async "model.requested"({ data: { owner } }, ctx) {
      const { shared_chat_from, shared_chat_to } = ctx.session.auth.current?.attributes ?? {};
      if (!("turnId" in owner) || !shared_chat_to) return;
      const [turn, from] = [owner.turnId, Number(shared_chat_from)];
      if (told.get().turn !== turn) told.update(() => ({ turn, from }));
      await mark(ctx, (person, chat) => heard(person, chat, from, Number(shared_chat_to)));
    },
    async "turn.settled"({ data: { turnId, outcome } }, ctx) {
      const { turn, from } = told.get();
      if (outcome !== "failed" || turn !== turnId) return;
      await mark(ctx, (person, chat) => unheard(person, chat, from));
    },
  },
});
