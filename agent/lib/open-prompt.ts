// What the person's own app asks live and waits for (`mac_prompt`), as the rest of the hub finds it.
import { openInteractions } from "eve/events";
import type { Session } from "eve/sessions";
import { resumeHook } from "eve/workflow/api";
import type { Person } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { overBy } from "#lib/inbox.ts";
import { MAC_PROMPT_TOOL, macPromptInputSchema, macPromptToken } from "#lib/mac-prompt-schema.ts";
import { viewOf } from "#lib/session-view.ts";

/** For how long a card may take to close. */
const CLOSE_MS = 5_000;

/** Whether a message is itself an answer to these: one of theirs, with the key of their Mac app. */
const TAKES_WORDS = new Set(["question", "plan"]);

/**
 * Closes what their app asks there, so that a message sent next is read as one: eve would take it for the
 * answer, and nobody would read it. Before every message, also the hub's own. With `isTheirs`, for one of
 * the person's with their Mac app's key, a question and a plan stay open. Throws when a card won't close.
 */
export async function closePrompts(
  session: Pick<Session, "id" | "stream" | "getTurnState">,
  isTheirs = false,
): Promise<void> {
  const closed = new Set<string>();
  for (const end = Date.now() + CLOSE_MS; ; ) {
    // Spares reading a whole chat before most messages.
    if ((await session.getTurnState()).status === "idle") return;
    const open = openInteractions(await viewOf(session)).flatMap(({ call, answer }) => {
      if (call?.name !== MAC_PROMPT_TOOL || answer) return [];
      const { data } = macPromptInputSchema.safeParse(call.input);
      return data && !(isTheirs && TAKES_WORDS.has(data.prompt.kind)) ? [data.call] : [];
    });
    if (!open.length) return;
    // None closes in a session that eve takes nothing more in, and eve refuses the message by itself.
    if (!closed.size && (await overBy(session))) return;
    if (Date.now() > end) throw new Error("What their app asks there does not close.");
    for (const call of open) {
      if (closed.has(call)) continue;
      try {
        await resumeHook(macPromptToken(session.id, call), { reason: "cancelled" });
        closed.add(call);
      } catch {
        // Answered or closed in this moment, or not there yet: the next look says.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Where this call of their Mac's waits, by the card it has in their Inbox: after a restart nothing else says. */
export const sessionOfPrompt = async (person: Person, call: string): Promise<string | undefined> =>
  (
    await transaction(person, (query) =>
      query<{ session: string }>(
        `select session_id as session from inbox_item
          where status = 'open' and tool_name = $1 and tool_input->>'call' = $2`,
        [MAC_PROMPT_TOOL, call],
      ),
    )
  )[0]?.session;
