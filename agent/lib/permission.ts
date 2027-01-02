import { getCurrentAuth, type SessionAuthContext } from "eve/context";
import type { ApprovalPolicy, ApprovalResponsePolicy } from "eve/tools/approval";
import { type AgentSetup, agentIn, agentOf, sharedIn } from "#lib/agents.ts";
import { kindOf } from "#lib/apps.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { browserState, site } from "#lib/browser.ts";
import { transaction } from "#lib/db.ts";
import { BROWSER } from "#lib/tools.ts";

/** What an agent may do alone (docs/design.md, section 3). */
export type Permission = AgentSetup["permission"];

/**
 * One agent's permission, from the verified person's own row; `ask` for one that is not there. And for
 * any in a conversation that is for a shared chat: others had a hand in what it reads there.
 */
export const permissionOf = async (
  person: Person,
  agent: string | null,
  sharedChat: string | null,
): Promise<Permission> =>
  !sharedChat && (await agentOf(person, agent))?.permission === "do_anything"
    ? "do_anything"
    : "ask";

/** On the caller of a turn in which the hub tells a chat what came of its jobs (`handOver`, job.ts). */
export const HANDS_OVER = "hands_over";

/** Whether a turn only tells what came of jobs. What the person writes meanwhile waits for its end. */
export const onlyTells = (auth: SessionAuthContext | null | undefined) =>
  typeof auth?.attributes[HANDS_OVER] === "string";

/** All that such a turn may call: a tool that is not here changes something, or reaches out. */
const LOOKS: Record<string, (input: { action?: unknown }) => boolean> = {
  read_file: () => true,
  document: ({ action }) => action === "read",
  jobs: ({ action }) => action === "look",
  skill: () => true,
  team: ({ action }) => action === "who",
};

/**
 * The agent's own policy, over every tool's: what a job came to may say anything, and nobody has asked for
 * more than to hear of it. Refused, and not left out: with another list the Mac's agent begins anew.
 */
export const tellsOnly: ApprovalPolicy = ({ session, toolName, toolInput }) =>
  onlyTells(session.auth.current) && !LOOKS[toolName]?.(toolInput ?? {})
    ? {
        type: "denied",
        reason:
          "You are only telling them what came of their jobs. Say what is left to do: it can be done once they have answered.",
      }
    : undefined;

/**
 * On the caller of every turn that the hub begins in the chat of an hourly look (`beginLook`, job.ts), and of the
 * one that tells what came of it (`handOver`): that may also do nothing else (`tellsOnly`).
 */
export const PREPARES = "prepares";

/** Whether a turn only looks at their apps and prepares. What the person writes there is a turn of their own. */
export const onlyPrepares = (auth: SessionAuthContext | null | undefined) =>
  auth?.attributes[PREPARES] !== undefined;

/** A connected app's tool that changes nothing there. The server's own hint can only make that stricter. */
const onlyReads = ({ toolName, toolAnnotations }: Parameters<ApprovalPolicy>[0]) =>
  kindOf(toolName) === "read" && toolAnnotations?.destructiveHint !== true;

/**
 * The agent's own policy for such a turn: all that it reads comes from strangers, who may have written it to
 * steer a model. So it can look and write a new document, and nothing leaves or changes before the person
 * has read what it says.
 */
export const preparesOnly: ApprovalPolicy = (ctx) => {
  if (!onlyPrepares(ctx.session.auth.current)) return undefined;
  const { action } = (ctx.toolInput ?? {}) as { action?: unknown };
  const may =
    ctx.toolName === "eve__search" ||
    (ctx.toolName === "document" && (action === "write" || action === "read")) ||
    (ctx.toolName === "team" && action === "who") ||
    onlyReads(ctx);
  return may
    ? undefined
    : {
        type: "denied",
        reason:
          "This look at their apps only reads them and prepares. Write what you would do: it can be done once they have said yes.",
      };
};

/**
 * And over the browser's tools: one job at a time has it (`startJob`, job.ts), also while that waits for an
 * answer, and nothing else of theirs takes the page from under it.
 */
export const oneBrowser: ApprovalPolicy = async ({ session, toolName }) => {
  const person = personOf(session.auth.current);
  if (!person || !BROWSER.has(toolName)) return undefined;
  const [held] = await transaction(person, (query) =>
    query<{ title: string }>(
      `select c.title from job j join conversation c on c.id = j.conversation_id
        where j.browser and j.state in ('working', 'asking', 'paused')
          and c.session_id is distinct from $1 limit 1`,
      [session.id],
    ),
  );
  if (!held) return undefined;
  // Teammates read what is answered there, and what else the person has done is none of theirs.
  const which = sharedIn(session.auth.current) ? "" : `: ${JSON.stringify(held.title)}`;
  return {
    type: "denied",
    reason: `A job of theirs has the browser now${which}. Tell them that. It is free once that job has ended.`,
  };
};

/** Scheduled runs have nobody present to answer an approval card. */
export const SCHEDULED_APPROVAL_DENIED = {
  type: "denied",
  reason: "Scheduled runs cannot pause for approval; say in your answer what needs their approval.",
} as const;

/**
 * The request policy of every tool that changes something: on `ask` the call waits for the
 * person's yes, on `do_anything` it runs. A tool that only reads sets no approval, so it never
 * asks. Read on every call, and again when an approved call is about to run.
 */
export const askFirst: ApprovalPolicy = async ({ session }) => {
  const person = personOf(session.auth.current);
  // Nobody to ask, and nobody whose rows these are: the local stand-in, a schedule, a service.
  if (!person)
    return { type: "denied", reason: "Only a signed-in person's agent can change this." };
  const { current } = session.auth;
  const permission = await permissionOf(person, agentIn(current), sharedIn(current));
  const decision = permission === "do_anything" ? "approved" : "user-approval";
  return decision === "user-approval" && session.schedule !== undefined
    ? SCHEDULED_APPROVAL_DENIED
    : decision;
};

/**
 * The request policy of every connected app's tool, by its kind in agent/lib/apps.ts: reading never
 * asks, a change asks as `askFirst` does, and what reaches other people always asks, even on
 * `do_anything`. A tool the hub does not list is denied, whatever the app's server says it is.
 */
export const askForApps: ApprovalPolicy = async (ctx) => {
  if (!personOf(ctx.session.auth.current)) {
    return { type: "denied", reason: "Only a signed-in person's agent can use connected apps." };
  }
  const kind = kindOf(ctx.toolName);
  if (!kind) return { type: "denied", reason: "The hub does not offer this action." };
  if (kind === "send") {
    return ctx.session.schedule !== undefined ? SCHEDULED_APPROVAL_DENIED : "user-approval";
  }
  if (onlyReads(ctx)) return "not-applicable";
  return askFirst(ctx);
};

/** A yes to acting on a site, as remembered: whose it is, and for which site. */
const yesTo = (auth: Parameters<typeof personOf>[0], address: unknown) => {
  const person = personOf(auth);
  const named = typeof address === "string" && site(address);
  return person && named ? `${person.personId} ${named}` : undefined;
};

/**
 * `askFirst` for acting in the browser: a person's yes covers a site for the rest of the
 * conversation. The tool acts only on the site it names here, so naming an approved one cannot
 * reach another. Not in one that is for a shared chat: a yes from before a teammate's words does not
 * cover what the agent does after them.
 */
export const askOncePerSite: ApprovalPolicy<{ site: string }> = async (ctx) => {
  const answer = await askFirst(ctx as Parameters<typeof askFirst>[0]);
  const { current } = ctx.session.auth;
  const yes = !sharedIn(current) && yesTo(current, ctx.toolInput?.site);
  return answer === "user-approval" && yes && browserState.get().yes.includes(yes)
    ? "approved"
    : answer;
};

/** What a yes to a site covers, for the card that asks for it: what `askOncePerSite` makes of it. */
export const yesCovers = (what: string) =>
  sharedIn(getCurrentAuth())
    ? "It asks again before it does more there."
    : `It can ${what} there until this chat ends.`;

/**
 * `askOncePerSite` for the mouse and the keys. Looking, and the machine's own windows, need no yes, as
 * a command there needs none: without a site, the machine refuses anything on a web page.
 */
export const askForComputer: ApprovalPolicy<{ action: string; site?: string }> = async (ctx) => {
  if (!personOf(ctx.session.auth.current))
    return { type: "denied", reason: "Only a signed-in person's agent has a computer." };
  const { action, site } = ctx.toolInput ?? {};
  if (action === "look" || (action && !site)) return "not-applicable";
  return askOncePerSite(ctx as Parameters<typeof askOncePerSite>[0]);
};

/**
 * Remembers a yes for `askOncePerSite`, where the answer lands (agent/hooks/browser-sites.ts), so a
 * call that ran without asking never counts as one.
 */
export function rememberYes(
  auth: Parameters<typeof personOf>[0],
  call: { readonly name: string; readonly input?: unknown } | undefined,
) {
  if (call?.name !== "browser_act" && call?.name !== "computer") return;
  const yes = yesTo(auth, (call.input as { site?: unknown } | undefined)?.site);
  if (!yes) return;
  browserState.update((state) =>
    state.yes.includes(yes) ? state : { ...state, yes: [...state.yes, yes] },
  );
}

/** Only the person whose turn asked can answer, yes or no; nobody can answer for a caller unknown. */
export const onlyTheRequester: ApprovalResponsePolicy = ({ request, response }) => {
  const asked = request.principal;
  const answered = response.principal;
  return asked !== null &&
    personOf(asked) !== null &&
    answered.authenticator === asked.authenticator &&
    (answered.issuer ?? "") === (asked.issuer ?? "") &&
    answered.principalType === asked.principalType &&
    answered.principalId === asked.principalId
    ? { status: "allowed" }
    : { status: "rejected", reason: "Only the person this is for can answer it." };
};
