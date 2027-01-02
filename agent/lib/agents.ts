// Which of the person's agents a turn is with. The conversation's own row says (docs/schema.md,
// `conversation`); the channel reads it as each message comes, and keeps it on the turn's caller.
import type { SessionAuthContext } from "eve/context";
import { type Agent, ATLAS, UNNAMED } from "#lib/about.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";

/** What the person set up on an agent's page, as its turns go by it. */
export type AgentSetup = Agent & { permission: "ask" | "do_anything"; paused: boolean };

/** The person's main agent, as a subquery: row-level security shows only their own. */
export const MAIN = "(select id from agent where kind = 'main' and removed_at is null)";

/** What the agent of the conversation `c` is called (`calledOf`), as a subquery. */
export const CALLED = `(select case when kind = 'main' and name = '${UNNAMED}' then '${ATLAS}' else name end
  from agent where id = coalesce(c.agent_id, ${MAIN}))`;

/** The agent this turn's caller is with, as `withAgent` set it; null is the main one, as for a brief. */
export const agentIn = (auth: SessionAuthContext | null | undefined): string | null => {
  const id = auth?.attributes.agent_id;
  return typeof id === "string" ? id : null;
};

/**
 * The shared chat that this turn's conversation is for, as `withAgent` set it: what teammates wrote is
 * among what its agent reads.
 */
export const sharedIn = (auth: SessionAuthContext | null | undefined): string | null => {
  const id = auth?.attributes.shared_chat;
  return typeof id === "string" ? id : null;
};

/**
 * Whether this caller is at the person's Mac, as the hub wrote down when the message came with that Mac's key
 * (`seated`). What later runs there by itself is set by no other: a session alone puts no Mac to work.
 */
export const atTheirMac = (auth: SessionAuthContext | null | undefined) =>
  Boolean(auth?.attributes.mac_seat ?? auth?.attributes.from_mac);

/**
 * Whether a turn is their main agent's, in a chat of the person's own: in a shared one others read the
 * answer, and had a hand in what was asked. What it may do with their other agents hangs on it.
 */
export const mainAlone = (auth: SessionAuthContext | null | undefined, agent: Agent | null) =>
  agent?.main === true && !sharedIn(auth);

/** One of the verified person's own agents; null for one that is removed, or is not theirs. */
export async function agentOf(person: Person, id: string | null): Promise<AgentSetup | null> {
  const [row] = await transaction(person, (query) =>
    query<AgentSetup>(
      `select kind = 'main' as main, name, job, instructions, permission,
              paused_at is not null as paused
         from agent where id = coalesce($1, ${MAIN}) and removed_at is null`,
      [id],
    ),
  );
  return row ?? null;
}

/**
 * The verified caller, with the agent that this conversation of theirs is with, and the shared chat it
 * is for, if any. Found by eve's session, or by the web app's id until the row has that; as it came
 * when there is no such row.
 */
export async function withAgent<Caller extends SessionAuthContext>(
  caller: Caller,
  { session = null, chat = null }: { session?: string | null; chat?: string | null },
): Promise<Caller> {
  const person = personOf(caller);
  if (!person || !(session || chat)) return caller;
  const [row] = await transaction(person, (query) =>
    query<{ agent: string; shared: string | null }>(
      `select coalesce(agent_id, ${MAIN}) as agent,
              (select chat_id from shared_chat_agent where conversation_id = conversation.id) as shared
         from conversation
        where session_id = $1 or id = $2
        order by session_id = $1 desc nulls last limit 1`,
      [session, chat],
    ),
  );
  if (!row) return caller;
  const shared = row.shared && { shared_chat: row.shared };
  return { ...caller, attributes: { ...caller.attributes, agent_id: row.agent, ...shared } };
}

/**
 * Each agent's character, for the list with the oldest first: the one that the person picked, or else one by its id,
 * where 0 is the main one's alone. As `charactersOf` in web/src/agents.tsx has it, whose test compares the two.
 */
export function looksOf(
  agents: readonly { id: string; kind: string; look: number | null }[],
): number[] {
  const taken: number[] = [];
  for (const { id, kind, look } of agents) {
    const own = [...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
    const wishes = [0, 1, 2, 3, 4].map((step) => 1 + ((own + step) % 5));
    const free = wishes.find((character) => !taken.includes(character)) ?? wishes[0];
    taken.push(look ?? (kind === "main" ? 0 : free));
  }
  return taken;
}
