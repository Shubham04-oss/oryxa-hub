import { defineState } from "eve/context";
import { deliveries, runs } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { sharedIn } from "#lib/agents.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { tell } from "#lib/live.ts";
import { heard, turnOver, unheard } from "#lib/shared-chat.ts";

/**
 * The last turn that told of the chat: how far its agent had heard it before, and up to where eve has what
 * it was told in the conversation. eve saves both at once, so a restart in the middle of a step loses both.
 */
const told = defineState<{ turn?: string; from: number; to: number }>("hub.shared-chat", () => ({
  from: 0,
  to: 0,
}));

/** The last message that was an answer to a card. */
const answer = defineState<string | undefined>("hub.shared-chat-answer", () => undefined);

/** What the last message told of the chat (`withNews`, agent/channels/eve.ts), if anything. */
function newsOf({ session }: HookContext) {
  const { shared_chat_from, shared_chat_to } = session.auth.current?.attributes ?? {};
  return shared_chat_to && { from: Number(shared_chat_from), to: Number(shared_chat_to) };
}

/** Tells the person's own open windows that their agent stands otherwise in a shared chat (`standOf`). */
function stands({ session }: HookContext) {
  const caller = session.auth.current;
  const [person, chat] = [personOf(caller), sharedIn(caller)];
  if (person && chat) tell([person.personId], chat);
}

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

// What a person's agent was told of a shared chat counts as heard once a model has begun with it, so what
// they send while it answers does not bring it again. Not before: agent/hooks/in-team.ts may stop the turn as
// a model is asked. It is told again if the turn fails, since eve takes out of the conversation all that came
// in a turn that the model's provider refuses, or if the turn ends before eve has saved it there. Making the
// conversation shorter asks a model too, but tells it nothing new.
// ponytail: some is told twice. After another failure, say a gateway that is down, it is still there; and what
// comes while an agent answers goes with each message they send before its next step. And where a teammate's
// own words are what is refused, so is every message in our cloud until newer ones have pushed them out.
// Worse would be an agent that never knows what it missed. A hub killed in the instant between the end of a
// reply and eve saving it, or as eve takes a typed answer to a question, still loses what came with that one.
export default defineHook({
  events: {
    "turn.started": (_event, ctx) => stands(ctx),
    "interaction.opened": (_event, ctx) => stands(ctx),
    "interaction.settled": (_event, ctx) => stands(ctx),
    "response.submitted"({ data: { deliveryId } }) {
      answer.update(() => deliveryId);
    },
    async "model.started"({ data: { runId } }, ctx) {
      const [turn, news] = [ctx.turn?.id, newsOf(ctx)];
      if (!turn || !news) return;
      if (!runs(ctx.view, { turnId: turn }).some((run) => run.runId === runId)) return;
      // Of a message typed as the answer to a card eve keeps the answer, and drops what came with it.
      if (deliveries(ctx.view, { turnId: turn }).at(-1)?.deliveryId === answer.get()) return;
      const { turn: before, to } = told.get();
      told.update((last) => ({
        turn,
        from: last.turn === turn ? last.from : news.from,
        to: news.to,
      }));
      await mark(ctx, (person, chat) => heard(person, chat, news.from, news.to));
      if (before !== turn || to !== news.to) stands(ctx);
    },
    async "turn.settled"({ data: { turnId, outcome } }, ctx) {
      const [last, news] = [told.get(), newsOf(ctx)];
      const saved = last.turn === turnId;
      if (saved && outcome === "failed")
        await mark(ctx, (person, chat) => unheard(person, chat, last.from));
      else if (outcome !== "completed" && news && !(saved && last.to >= news.to))
        await mark(ctx, (person, chat) => unheard(person, chat, news.from));
      else if (saved) await mark(ctx, turnOver);
      stands(ctx);
    },
  },
});
