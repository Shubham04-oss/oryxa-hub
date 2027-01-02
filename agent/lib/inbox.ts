import { type RouteHandlerArgs, SessionStrandedError } from "eve/channels";
import { calls, deliveries, type Interaction, interaction, type SessionView } from "eve/events";
import { type Session, SessionNotActiveError } from "eve/sessions";
import { CALLED, MAIN, withAgent } from "#lib/agents.ts";
import { callerOf } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { type Query, transaction } from "#lib/db.ts";
import { eventId } from "#lib/events.ts";
import {
  isUnreadable,
  MAC_PROMPT_TOOL,
  type MacPrompt,
  summarizeMacPromptAnswer,
} from "#lib/mac-prompt-schema.ts";
import { awaited, viewOf } from "#lib/session-view.ts";
import { type Ticket, ticketSchema } from "#lib/ticket.ts";

// ponytail: the newest only; page through older ones once someone has more.
const OPEN_LISTED = 100;
const DECIDED_LISTED = 20;

type Option = { id: string; label: string; description?: string; ticket?: Ticket };
/** What the person's own Claude or Codex asks (`ask`, mac-link.ts), kept under this tool's name. */
export const MAC_ASK = "mac_ask";
export type MacQuestion = {
  question: string;
  options: { label: string; description: string }[];
  many: boolean;
};
/**
 * What the person's own Claude or Codex asked in a turn that is over, unless they wrote since: it is
 * no interaction of eve's, and their next message answers it (web/src/choice.tsx).
 */
// ponytail: of two asked one after the other, an answer to the first alone counts for both here; the
// chat still shows the second.
export function askedOnMac(view: SessionView, turnId: string) {
  // A yes to a card is a delivery too, without words.
  const said = deliveries(view, { turnId }).filter(({ parts }) => parts?.length);
  const wrote = said.at(-1)?.startedAt ?? "";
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

type OpenRow = {
  id: string;
  kind: "approval" | "question";
  title: string;
  prompt: string;
  tool_name: string | null;
  options: Option[];
  allow_freeform: boolean;
  opened_at: Date;
  session_id: string;
  questions: MacQuestion[] | null;
  mac_prompt: MacPrompt | null;
  conversation_id: string | null;
  agent: string;
  job: { id: string; title: string; askedIn: string } | null;
};

/** The conversation of the item `i`, and whose it is: the main agent's where it is in none of ours. */
const ASKED_IN = `(select c.id from conversation c where c.session_id = i.session_id limit 1)`;
const ASKED_BY = `coalesce(
  (select c.agent_id from conversation c where c.session_id = i.session_id limit 1), ${MAIN})`;

/** What waits for the person, newest first, whichever conversation asks it. */
export async function openItems(query: Query) {
  // By its session: the web app records a conversation's a moment after its first turn begins.
  const rows = await query<OpenRow>(
    `select id, kind, title, prompt, tool_name, options, allow_freeform, opened_at,
            session_id, tool_input->'questions' as questions,
            tool_input->'prompt' as mac_prompt,
            ${ASKED_IN} as conversation_id, ${ASKED_BY} as agent,
            (select jsonb_build_object('id', c.id, 'title', c.title, 'askedIn', j.asked_in)
               from conversation c join job j on j.conversation_id = c.id
              where c.session_id = i.session_id limit 1) as job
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
    agent: row.agent,
    // Answered by a message in that session, which can reach the Mac that asked (`answerAsk`).
    ...(row.questions && { ask: { session: row.session_id, questions: row.questions } }),
    // Live-parked prompt from Claude Code, answered directly via `POST inbox/:id` (`mac_prompt`).
    ...(row.tool_name === MAC_PROMPT_TOOL && row.mac_prompt && { macPrompt: row.mac_prompt }),
    // Where they gave that job, which is where they look for it.
    ...(row.job && { job: row.job }),
  }));
}

/**
 * What to say of the newest things that wait, when they are news: whose they are and what kind, never
 * a word of what they ask, since anyone near the screen can read a notification.
 */
export const newsOf = (query: Query) =>
  query<{
    id: string;
    kind: OpenRow["kind"];
    agent: string;
    conversationId: string | null;
    askedIn: string | null;
  }>(
    `select i.id, i.kind, c.id as "conversationId", ${CALLED} as agent,
            (select asked_in from job where conversation_id = c.id) as "askedIn"
       from inbox_item i left join lateral
            (select id, agent_id from conversation where session_id = i.session_id limit 1) c on true
      where i.status = 'open' order by i.opened_at desc, i.id desc limit $1`,
    [OPEN_LISTED],
  );

/** What waits for the person, and what they last said yes, no or something else to. */
export const inboxOf = (person: Person) =>
  transaction(person, async (query) => {
    const open = await openItems(query);
    const decided = await query<{
      id: string;
      title: string;
      tool: string | null;
      choice: string;
      at: Date;
      conversationId: string | null;
      agent: string;
    }>(
      `select id, coalesce(nullif(title, ''), split_part(prompt, E'\\n', 1)) as title,
              tool_name as tool, coalesce(choice_label, '') as choice, settled_at as at,
              ${ASKED_IN} as "conversationId", ${ASKED_BY} as agent
         from inbox_item i where outcome in ('answered', 'accepted', 'declined')
        order by settled_at desc, id desc limit $1`,
      [DECIDED_LISTED],
    );
    return { open, decided };
  });

/** The person's answer as they read it: the choice's own words, or theirs. */
export function choiceOf({ request, answer, call }: Interaction): string | null {
  const picked = request.options?.find(({ id }) => id === answer?.optionId)?.label;
  if (call?.name === MAC_PROMPT_TOOL) {
    const prompt = (call.input as { prompt?: MacPrompt } | undefined)?.prompt;
    return summarizeMacPromptAnswer(answer?.text, picked, prompt);
  }
  return (picked ?? answer?.text)?.slice(0, 200) ?? null;
}

/** What a question offers, with the tickets that only its call has (agent/tools/ask_question.ts). */
export function optionsOf({ request, call }: Interaction): Option[] {
  const { options = [] } = request;
  if (call?.name !== "ask_question") return [...options];
  const given = (call.input as { options?: { label: string; ticket?: unknown }[] }).options;
  return options.map((option) => {
    const { ticket } = given?.find(({ label }) => label === option.id) ?? {};
    const { data } = ticketSchema.safeParse(ticket);
    return data ? { ...option, ticket: data } : option;
  });
}

/** Postgres keeps no NUL and no half of a character, and the person should see that one was there. */
export const kept = (text: string) => Buffer.from(text).toString().replaceAll("\0", "\uFFFD");
/** The same for every text in what is kept as JSON. */
export const keptJson = (value: unknown) =>
  JSON.stringify(value, (_key, one) => (typeof one === "string" ? kept(one) : one));

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Takes what the Mac's agent asked in this session as answered by these words of the person's: the
 * card's, which have each question on a line before its answer (web/src/choice.tsx), or any other.
 * `id` is the one item they answer. False when nothing of it waits any more.
 */
export const answerAsk = (person: Person, session: string, words: string, id?: string) =>
  transaction(person, async (query) => {
    const asked = await query<{ id: string; questions: MacQuestion[] }>(
      `select id, tool_input->'questions' as questions from inbox_item
        where session_id = $1 and tool_name = $2 and status = 'open' and ($3::text is null or id::text = $3)
        for update`,
      [session, MAC_ASK, id ?? null],
    );
    for (const { id, questions } of asked) {
      const known = new Set(questions.map(({ question }) => oneLine(question)));
      const said = words.split("\n").filter((line) => line.trim() && !known.has(line));
      await query(
        `update inbox_item set status = 'settled', outcome = 'answered', choice_label = $2,
           settled_at = now(), updated_at = now() where id = $1`,
        [id, kept(said.join(", ").slice(0, 200)) || null],
      );
    }
    return asked.length > 0;
  });

/** Puts back one whose answer did not reach eve, or closes it where nothing can. Says whether it is over. */
export async function putBack(person: Person, id: string, error: unknown): Promise<boolean> {
  const over = isChatOver(error);
  // ponytail: a hub that dies right here leaves it open in its chat only.
  await transaction(person, (query) =>
    query(
      `update inbox_item set status = $2, outcome = $3, choice_label = null, updated_at = now()
       where id = $1 and outcome = 'answered'`,
      [id, ...(over ? ["settled", "abandoned"] : ["open", null])],
    ),
  );
  return over;
}

export type Given = { optionId: string } | { text: string };

/** Whether eve can never go on with a conversation, as after an upgrade or 30 idle days: nothing waits there. */
export const isChatOver = (error: unknown) =>
  SessionStrandedError.is(error) || (SessionNotActiveError.is(error) && !error.retryable);

/** Why nothing goes on in a chat when eve takes nothing more there, if this is how it says so. */
export const whyOver = (error: unknown): "updated" | "error" | undefined => {
  if (!isChatOver(error)) return undefined;
  return SessionStrandedError.is(error) ? "updated" : "error";
};
/** How long one that is followed stays silent before it counts as going on: eve closes one that is over at once. */
const OPEN_MS = 200;
/**
 * The same where nothing is to be sent, or none if it takes more. Only to follow it tells: eve refuses that for
 * one from before an upgrade, and closes the stream of any other that is over, also where it could not write
 * down that it ended. Throws when it cannot tell.
 */
export async function overBy(session: Pick<Session, "stream">) {
  const late = AbortSignal.timeout(5_000);
  const stop = new AbortController();
  const waitForMore = () => setTimeout(() => stop.abort(), OPEN_MS);
  try {
    let isEmpty = true;
    for await (const { type } of session.stream({ follow: false, startIndex: -1, signal: late })) {
      if (type === "session.ended") return "error";
      isEmpty = false;
    }
    // Else from its last line on.
    if (isEmpty) waitForMore();
    const signal = AbortSignal.any([late, stop.signal]);
    for await (const { meta } of session.stream({ startIndex: -1, signal }))
      if (meta.endOfLine) waitForMore();
    // A read cut short ends quietly, as one that is over does.
    late.throwIfAborted();
    return stop.signal.aborted ? undefined : "error";
  } catch (error) {
    const why = whyOver(error);
    if (why) return why;
    throw error;
  }
}

/** To an answer to what their own app asks that the hub can't read: taken, it would count as a no. */
export const unreadable = () =>
  refuse(400, "invalid_answer", "That answer is too long. Make it shorter, and send it again.");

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
  fromMac: boolean,
): Promise<"ok" | "already"> {
  const [item] = await transaction(person, (query) =>
    query<{
      session_id: string;
      interaction_id: string;
      options: Option[];
      allow_freeform: boolean;
      status: "open" | "settled";
      tool_name: string | null;
      mac_prompt: MacPrompt | null;
    }>(
      `select session_id, interaction_id, options, allow_freeform, status, tool_name,
              tool_input->'prompt' as mac_prompt
         from inbox_item where id = $1`,
      [id],
    ),
  );
  if (!item) throw refuse(404, "inbox_item_not_found", "Nothing like that waits for you.");
  if (item.status === "settled") return "already";
  // eve waits for no answer to this one, and only a message can come from the Mac that asked.
  if (item.tool_name === MAC_ASK)
    throw refuse(409, "answer_in_chat", "Reload this page, or answer in the chat.");
  // As a message to that agent: a session alone, used elsewhere, says yes to nothing on their Mac.
  if (item.tool_name === MAC_PROMPT_TOOL && !fromMac)
    throw refuse(409, "mac_not_connected", "Your Mac app is not connected.");
  if (item.tool_name === MAC_PROMPT_TOOL && "text" in given && isUnreadable(given.text))
    throw unreadable();
  const isLong = "text" in given && given.text.length > 4000 && item.tool_name !== MAC_PROMPT_TOOL;
  const choice =
    "text" in given
      ? item.allow_freeform && !isLong && given.text
      : item.options.find((option) => option.id === given.optionId)?.label;
  if (!choice) throw refuse(400, "invalid_answer", "That is not one of the answers.");
  const choiceLabel = kept(
    item.tool_name === MAC_PROMPT_TOOL
      ? (summarizeMacPromptAnswer(
          "text" in given ? given.text : undefined,
          "optionId" in given ? choice : undefined,
          item.mac_prompt ?? undefined,
        ) ?? choice.slice(0, 200))
      : choice.slice(0, 200),
  );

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
    if (!(await settle("answered", choiceLabel))) return "already";
    try {
      // An answer in the chat, or a stop, in the moment since the read makes this one a new message,
      // as it would from the chat. So it names its agent too, and agent/hooks/late-answer.ts drops it.
      await session.respond([{ interactionId: item.interaction_id, ...given }], {
        auth: await withAgent(callerOf(person), { session: item.session_id }),
        // The same for the same answer on another try, so one that did arrive is never sent twice.
        idempotencyKey: eventId("inbox.answer", id, "text" in given ? given.text : given.optionId),
      });
    } catch (error) {
      if (await putBack(person, id, error)) return "already";
      throw error;
    }
    return "ok";
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    console.error("answer not sent", { session: item.session_id, error: name });
    throw refuse(503, "answer_not_sent", "Your answer did not go through. Try again.");
  }
}
