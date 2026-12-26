import { type RouteHandlerArgs, SessionStrandedError } from "eve/channels";
import { type Interaction, interaction } from "eve/events";
import { SessionNotActiveError } from "eve/sessions";
import { withAgent } from "#lib/agents.ts";
import { callerOf } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { type Query, transaction } from "#lib/db.ts";
import { eventId } from "#lib/events.ts";
import { awaited, viewOf } from "#lib/session-view.ts";

// ponytail: the newest only; page through older ones once someone has more.
const OPEN_LISTED = 100;
const DECIDED_LISTED = 20;

type Option = { id: string; label: string; description?: string };
type OpenRow = {
  id: string;
  kind: "approval" | "question";
  title: string;
  prompt: string;
  tool_name: string | null;
  options: Option[];
  allow_freeform: boolean;
  opened_at: Date;
  conversation_id: string | null;
};

/** What waits for the person, newest first, whichever conversation asks it. */
export async function openItems(query: Query) {
  // By its session: the web app records a conversation's a moment after its first turn begins.
  const rows = await query<OpenRow>(
    `select id, kind, title, prompt, tool_name, options, allow_freeform, opened_at,
            (select c.id from conversation c where c.session_id = i.session_id limit 1)
              as conversation_id
       from inbox_item i where status = 'open' order by opened_at desc, id desc limit $1`,
    [OPEN_LISTED],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    prompt: row.prompt,
    tool: row.tool_name,
    options: row.options,
    freeform: row.allow_freeform,
    since: row.opened_at.toISOString(),
    conversationId: row.conversation_id,
  }));
}

/** What waits for the person, and what they last said yes, no or something else to. */
export const inboxOf = (person: Person) =>
  transaction(person, async (query) => {
    const open = await openItems(query);
    const decided = await query<{ id: string; title: string; choice: string; at: Date }>(
      `select id, coalesce(nullif(title, ''), split_part(prompt, E'\\n', 1)) as title,
              coalesce(choice_label, '') as choice, settled_at as at
         from inbox_item where outcome in ('answered', 'accepted', 'declined')
        order by settled_at desc, id desc limit $1`,
      [DECIDED_LISTED],
    );
    return { open, decided };
  });

/** The person's answer as they read it: the choice's own words, or theirs. */
export function choiceOf({ request, answer }: Interaction): string | null {
  const picked = request.options?.find(({ id }) => id === answer?.optionId)?.label;
  return (picked ?? answer?.text)?.slice(0, 200) ?? null;
}

export type Given = { optionId: string } | { text: string };

/** Whether eve can never go on with a conversation, as after an upgrade: nothing in it waits any more. */
const isOver = (error: unknown) =>
  SessionStrandedError.is(error) || (SessionNotActiveError.is(error) && !error.retryable);

/**
 * Answers one item as this person, in the turn that waits for it: "already" when it was answered or
 * ended elsewhere. eve says what waits; our row says who answers it, so two windows send one answer.
 */
export async function answerItem(
  person: Person,
  id: string,
  given: Given,
  attachSession: RouteHandlerArgs["attachSession"],
  signal: AbortSignal,
): Promise<"ok" | "already"> {
  const [item] = await transaction(person, (query) =>
    query<{
      session_id: string;
      interaction_id: string;
      options: Option[];
      allow_freeform: boolean;
      status: "open" | "settled";
    }>(
      `select session_id, interaction_id, options, allow_freeform, status
         from inbox_item where id = $1`,
      [id],
    ),
  );
  if (!item) throw refuse(404, "inbox_item_not_found", "Nothing like that waits for you.");
  if (item.status === "settled") return "already";
  const choice =
    "text" in given
      ? item.allow_freeform && given.text
      : item.options.find((option) => option.id === given.optionId)?.label;
  if (!choice) throw refuse(400, "invalid_answer", "That is not one of the answers.");

  /** Takes the item for one answer; false when it was taken first. */
  const settle = async (outcome: string, words: string | null) =>
    (
      await transaction(person, (query) =>
        query(
          `update inbox_item set status = 'settled', outcome = $2, choice_label = $3,
             settled_at = now(), updated_at = now()
           where id = $1 and status = 'open' returning id`,
          [id, outcome, words],
        ),
      )
    ).length > 0;

  try {
    const session = attachSession(item.session_id);
    const view = await viewOf(session, signal);
    if (!awaited(view).has(item.interaction_id)) {
      // Its end was missed here, such as by a hub that went down: it waits for nobody.
      const ended = interaction(view, item.interaction_id);
      const outcome = ended?.outcome ?? (ended?.answer ? "answered" : "abandoned");
      await settle(outcome, ended ? choiceOf(ended) : null);
      return "already";
    }
    if (!(await settle("answered", choice.slice(0, 200)))) return "already";
    try {
      // ponytail: an answer in the chat, or a stop, in the moment since the read makes this one a new
      // message, as it would from the chat; eve has no way yet to answer only what is open. So it
      // names its agent too.
      await session.respond([{ interactionId: item.interaction_id, ...given }], {
        auth: await withAgent(callerOf(person), { session: item.session_id }),
        // The same for the same answer on another try, so one that did arrive is never sent twice.
        idempotencyKey: eventId("inbox.answer", id, "text" in given ? given.text : given.optionId),
      });
    } catch (error) {
      const over = isOver(error);
      // ponytail: a hub that dies right here leaves it open in its chat only.
      await transaction(person, (query) =>
        query(
          `update inbox_item set status = $2, outcome = $3, choice_label = null, updated_at = now()
           where id = $1 and outcome = 'answered'`,
          [id, ...(over ? ["settled", "abandoned"] : ["open", null])],
        ),
      );
      if (over) return "already";
      throw error;
    }
    return "ok";
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    console.error("answer not sent", { session: item.session_id, error: name });
    throw refuse(503, "answer_not_sent", "Your answer did not go through. Try again.");
  }
}
