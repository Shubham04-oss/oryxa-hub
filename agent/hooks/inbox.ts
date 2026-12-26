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
import { choiceOf } from "#lib/inbox.ts";
import { saysAsleep } from "#lib/mac-model.ts";

const TOOL = /^[\w.-]{1,128}$/;
// Postgres keeps no NUL and no half of a character, and the person should see that one was there.
const kept = (text: string) => Buffer.from(text).toString().replaceAll("\0", "\uFFFD");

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

// Our copy of what the person's conversations ask and end with, for the Inbox and Today. eve owns it.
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
              JSON.stringify(options, (_key, value) =>
                typeof value === "string" ? kept(value) : value,
              ),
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
    "turn.settled": (event, ctx) =>
      keep(ctx, async (person) => {
        const { turnId } = event.data;
        // The rest of a reply that paused begins in the middle of what it said.
        const rest = deliveries(ctx.view, { turnId }).some(({ reply }) => reply);
        if (turn(ctx.view, turnId)?.outcome !== "completed") return;
        const said = reply(ctx.view, turnId);
        const summary = chatSummary(said, rest);
        // One that paused as their Mac fell asleep is not over.
        if (!summary || saysAsleep(said.at(-1)?.value)) return;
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
