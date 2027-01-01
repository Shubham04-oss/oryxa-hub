import {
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
import { eventId, publish } from "#lib/events.ts";
import { answerAsk, askedOnMac, choiceOf, kept, keptJson, MAC_ASK, optionsOf } from "#lib/inbox.ts";
import { endOf, isOfJob, isToldThere } from "#lib/job.ts";
import { saysAsleep } from "#lib/mac-model.ts";
import { MAC_PROMPT_TOOL } from "#lib/mac-prompt-schema.ts";
import { HANDS_OVER } from "#lib/permission.ts";
import { tellReminder } from "#lib/reminder.ts";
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

/** Once, as the row is: an approval has its own event (approval-events.ts). */
const questionAsked = (person: Person, ctx: HookContext, turn: string | undefined, id: string) =>
  publish({
    id: eventId("question.asked", ctx.session.id, id),
    version: 1,
    time: ctx.now.toISOString(),
    org: person.orgId,
    person: person.personId,
    session: ctx.session.id,
    turn,
    type: "question.asked",
    data: {},
  });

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

// Our copy of what the person's conversations ask and end with, for the Inbox, Today and the marks on
// the chats they have not looked at. eve owns it.
export default defineHook({
  events: {
    "interaction.opened": (event, ctx) =>
      keep(ctx, async (person) => {
        const asked = askedIn(ctx, event.data.interactionId);
        const { request, call, turnId } = asked;
        // A sign-in is no answer of the person's: its card, in the chat, opens the page for it.
        if (request.kind !== "approval" && request.kind !== "question") return;
        const options = optionsOf(asked);
        const { title = "", allowFreeform = !options.length } = request;
        // A title too long for its column is said in full with the rest, never cut.
        const [head, prompt] =
          title.length > 200 ? ["", `${title}\n${request.prompt}`] : [title, request.prompt];
        const toolName = call && TOOL.test(call.name) ? call.name : null;
        const toolInput = toolName === MAC_PROMPT_TOOL && call?.input ? keptJson(call.input) : null;
        const [written] = await transaction(person, (query) =>
          query(
            `insert into inbox_item (org_id, person_id, session_id, turn_id, interaction_id, kind,
                                     title, prompt, tool_name, tool_input, options, allow_freeform)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12)
             on conflict (person_id, session_id, interaction_id) do nothing
             returning id`,
            [
              person.orgId,
              person.personId,
              ctx.session.id,
              turnId,
              event.data.interactionId,
              request.kind,
              kept(head),
              kept(prompt),
              toolName,
              toolInput,
              keptJson(options),
              allowFreeform,
            ],
          ),
        );
        if (written && request.kind === "question")
          await questionAsked(person, ctx, turnId, event.data.interactionId);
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
    // Their next message answers what the Mac asked; what the hub posted, or a late answer, none.
    "turn.started": (event, ctx) =>
      keep(ctx, async (person) => {
        const { turnId } = event.data;
        const said = deliveries(ctx.view, { turnId });
        if (isLateAnswer(ctx.view, turnId) || said.some(({ reply }) => reply)) return;
        await turnBegan(person, ctx.session.id);
        // What came of their jobs is no word of theirs (job.ts).
        if (turn(ctx.view, turnId)?.metadata?.[HANDS_OVER] !== undefined) return;
        const words = said.flatMap(({ parts = [] }) =>
          parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])),
        );
        await answerAsk(person, ctx.session.id, words.join("\n"));
      }),
    "turn.settled": (event, ctx) =>
      keep(ctx, async (person) => {
        const { turnId } = event.data;
        const over = turn(ctx.view, turnId);
        // What the hub said there by itself: a reminder, or a brief (say-brief.ts).
        const byHub = ctx.session.auth.current?.attributes.reminder;
        const posted = deliveries(ctx.view, { turnId }).some(({ reply }) => reply)
          ? byHub === "brief"
            ? "quiet"
            : byHub
              ? "reminder"
              : "rest"
          : ctx.session.schedule || over?.metadata?.[HANDS_OVER] !== undefined
            ? "schedule"
            : undefined;
        if (over?.outcome === "failed") await turnEnded(person, ctx.session.id, over);
        if (over?.outcome !== "completed") return;
        const { prompt, questions } = askedOnMac(ctx.view, turnId);
        if (questions.length) {
          const [written] = await transaction(person, (query) =>
            query(
              `insert into inbox_item (org_id, person_id, session_id, turn_id, interaction_id, kind,
                                       prompt, tool_name, tool_input, allow_freeform)
               values ($1, $2, $3, $4, $4, 'question', $5, $6, $7::jsonb, true)
               on conflict (person_id, session_id, interaction_id) do nothing
               returning id`,
              [
                ...[person.orgId, person.personId, ctx.session.id, turnId],
                ...[kept(prompt), MAC_ASK, keptJson({ questions })],
              ],
            ),
          );
          if (written) await questionAsked(person, ctx, turnId, turnId);
        }
        const said = reply(ctx.view, turnId);
        // One that paused as their Mac fell asleep is not over.
        if (saysAsleep(said.at(-1)?.value)) return;
        // What came of a task is told where it was asked for, so there is one notification and not two.
        // ponytail: still two when its Mac slept and the app was then opened anew, which comes as a rest.
        const isTold = isOfJob(ctx.view, over) && isToldThere(endOf(ctx.view, turnId));
        if (!questions.length)
          await turnEnded(person, ctx.session.id, over, isTold ? "quiet" : posted);
        // The rest of a reply that paused begins in the middle of what it said.
        const summary = chatSummary(said, posted === "rest");
        if (!summary) return;
        // ponytail: a first turn over before the web app recorded its session is not listed.
        await transaction(person, (query) =>
          query(
            `update conversation set last_summary = $2, turn_updated_at = now()
              where session_id = $1 and kind in ('chat', 'job')`,
            [ctx.session.id, summary],
          ),
        );
        if (posted === "reminder") await tellReminder(person);
      }),
  },
});
