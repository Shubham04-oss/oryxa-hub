import {
  calls,
  deliveries,
  type Interaction,
  interaction,
  openInteractions,
  reply,
  turn,
} from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { type Person, personOf } from "#lib/auth-person.ts";
import { chatSummary } from "#lib/brief.ts";
import { transaction } from "#lib/db.ts";
import { answerAsk, choiceOf, kept, keptJson, MAC_ASK, type MacQuestion } from "#lib/inbox.ts";
import { saysAsleep } from "#lib/mac-model.ts";
import { isLateAnswer } from "#lib/session-view.ts";
import { turnBegan, turnEnded } from "#lib/unseen.ts";

const TOOL = /^[\w.-]{1,128}$/;

async function keep(ctx: HookContext, work: (person: Person) => Promise<unknown>) {
  try {
    const person = personOf(ctx.session.auth.current);
    if (person) await work(person);
  } catch (error) {
    // A hook that throws fails the turn; what is missing here is still in its chat. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("inbox not kept", { session: ctx.session.id, error: name });
  }
}

/** What an event is about. Not silently: one missing from the view would never show. */
function askedIn(ctx: HookContext, interactionId: string) {
  const asked = interaction(ctx.view, interactionId);
  if (!asked) throw Object.assign(new Error(), { name: "NotInView" });
  return asked;
}

const settle = (person: Person, session: string, asked: Interaction, outcome: string) => {
  const choice = choiceOf(asked);
  return transaction(person, (query) =>
    query(
      `update inbox_item set status = 'settled', outcome = $3,
         choice_label = coalesce($4, choice_label), settled_at = now(), updated_at = now()
       where session_id = $1 and interaction_id = $2`,
      [session, asked.interactionId, outcome, choice && kept(choice)],
    ),
  );
};

/**
 * What the person's own Claude or Codex asked in a turn that is over, unless they wrote since: it is
 * no interaction of eve's, and their next message answers it (web/src/choice.tsx).
 */
// ponytail: of two asked one after the other, an answer to the first alone counts for both here; the
// chat still shows the second.
function askedOnMac(view: HookContext["view"], turnId: string) {
  const wrote = deliveries(view, { turnId }).at(-1)?.startedAt ?? "";
  const asks = calls(view, { turnId, name: MAC_ASK })
    .filter(({ startedAt = "" }) => startedAt > wrote)
    .map(({ input }) => input as { text: string; questions: MacQuestion[] });
  // One asked twice wants one answer.
  const questions = new Map(
    asks.flatMap((ask) => ask.questions.map((one) => [JSON.stringify(one), one])),
  );
  return {
    prompt: [...new Set(asks.map(({ text }) => text.trim()))].join("\n\n"),
    questions: [...questions.values()],
  };
}

// Our copy of what the person's conversations ask and end with, for the Inbox, Today and the marks on
// the chats they have not looked at. eve owns it.
export default defineHook({
  events: {
    "interaction.opened": (event, ctx) =>
      keep(ctx, async (person) => {
        const { request, call, turnId } = askedIn(ctx, event.data.interactionId);
        // A sign-in is no answer of the person's: its card, in the chat, opens the page for it.
        if (request.kind !== "approval" && request.kind !== "question") return;
        const { title = "", options = [], allowFreeform = !options.length } = request;
        // A title too long for its column is said in full with the rest, never cut.
        const [head, prompt] =
          title.length > 200 ? ["", `${title}\n${request.prompt}`] : [title, request.prompt];
        await transaction(person, (query) =>
          query(
            `insert into inbox_item (org_id, person_id, session_id, turn_id, interaction_id, kind,
                                     title, prompt, tool_name, options, allow_freeform)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
             on conflict (person_id, session_id, interaction_id) do nothing`,
            [
              person.orgId,
              person.personId,
              ctx.session.id,
              turnId,
              event.data.interactionId,
              request.kind,
              kept(head),
              kept(prompt),
              call && TOOL.test(call.name) ? call.name : null,
              keptJson(options),
              allowFreeform,
            ],
          ),
        );
      }),
    "interaction.settled": (event, ctx) =>
      keep(ctx, (person) =>
        settle(person, ctx.session.id, askedIn(ctx, event.data.interactionId), event.data.outcome),
      ),
    // A step that asks two things settles neither until both are answered.
    "response.admitted": (_event, ctx) =>
      keep(ctx, async (person) => {
        for (const asked of openInteractions(ctx.view))
          if (asked.answer) await settle(person, ctx.session.id, asked, "answered");
      }),
    // Their next message answers what the Mac asked; the rest of a paused reply, or a late answer, none.
    "turn.started": (event, ctx) =>
      keep(ctx, async (person) => {
        const { turnId } = event.data;
        const said = deliveries(ctx.view, { turnId });
        if (isLateAnswer(ctx.view, turnId) || said.some(({ reply }) => reply)) return;
        await turnBegan(person, ctx.session.id);
        const words = said.flatMap(({ parts = [] }) =>
          parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])),
        );
        await answerAsk(person, ctx.session.id, words.join("\n"));
      }),
    "turn.settled": (event, ctx) =>
      keep(ctx, async (person) => {
        const { turnId } = event.data;
        // The rest of a reply that paused begins in the middle of what it said.
        const rest = deliveries(ctx.view, { turnId }).some(({ reply }) => reply);
        const over = turn(ctx.view, turnId);
        if (over?.outcome === "failed") await turnEnded(person, ctx.session.id, over);
        if (over?.outcome !== "completed") return;
        const { prompt, questions } = askedOnMac(ctx.view, turnId);
        if (questions.length)
          await transaction(person, (query) =>
            query(
              `insert into inbox_item (org_id, person_id, session_id, turn_id, interaction_id, kind,
                                       prompt, tool_name, tool_input, allow_freeform)
               values ($1, $2, $3, $4, $4, 'question', $5, $6, $7::jsonb, true)
               on conflict (person_id, session_id, interaction_id) do nothing`,
              [
                ...[person.orgId, person.personId, ctx.session.id, turnId],
                ...[kept(prompt), MAC_ASK, keptJson({ questions })],
              ],
            ),
          );
        const said = reply(ctx.view, turnId);
        // One that paused as their Mac fell asleep is not over.
        if (saysAsleep(said.at(-1)?.value)) return;
        if (!questions.length) await turnEnded(person, ctx.session.id, over, rest);
        const summary = chatSummary(said, rest);
        if (!summary) return;
        // ponytail: a first turn over before the web app recorded its session is not listed.
        await transaction(person, (query) =>
          query(
            `update conversation set last_summary = $2, turn_updated_at = now()
              where session_id = $1 and kind = 'chat'`,
            [ctx.session.id, summary],
          ),
        );
      }),
  },
});
