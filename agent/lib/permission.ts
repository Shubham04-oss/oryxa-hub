import type { ApprovalPolicy, ApprovalResponsePolicy } from "eve/tools/approval";
import { type Person, personOf } from "#lib/auth-person.ts";
import { browserState, site } from "#lib/browser.ts";
import { transaction } from "#lib/db.ts";

/** What the person's main agent may do alone (docs/design.md, section 3). */
export type Permission = "ask" | "do_anything";

/** The main agent's permission, from the verified person's own row; anything else is `ask`. */
export async function permissionOf(person: Person): Promise<Permission> {
  // Row-level security shows only this person's agents.
  const [row] = await transaction(person, (query) =>
    query<{ permission: Permission }>(
      "select permission from agent where kind = 'main' and removed_at is null",
    ),
  );
  return row?.permission === "do_anything" ? "do_anything" : "ask";
}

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
  return (await permissionOf(person)) === "do_anything" ? "approved" : "user-approval";
};

/**
 * `askFirst` for acting in the browser: one yes covers a site for the rest of the conversation. The
 * tool acts only on the site it names here, so naming an approved one cannot reach another.
 */
export const askOncePerSite: ApprovalPolicy<{ site: string }> = async (ctx) => {
  const answer = await askFirst(ctx as Parameters<typeof askFirst>[0]);
  const named = ctx.toolInput && site(ctx.toolInput.site);
  return answer === "user-approval" && named && browserState.get().sites.includes(named)
    ? "approved"
    : answer;
};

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
