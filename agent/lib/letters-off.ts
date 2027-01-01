// Turning off the emails that nothing of somebody's own has set off (docs/auth.md, 3.2): the link in each, and where
// it leads. It works signed out, as whoever reads it may not be, so its signature says whose they are.
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { WorkosSettings } from "#lib/auth.ts";
import { type Scope, transaction } from "#lib/db.ts";
import { postcardHtml } from "#lib/email-html.ts";
import { eventId, publish } from "#lib/events.ts";
import type { Letter } from "#lib/letters.ts";

type Whom = { orgId: string; personId: string };

/** What it is good for is this alone, so it has no end: an old email's works too. */
function signed(secret: string, whom: Whom): string {
  const key = new Uint8Array(hkdfSync("sha256", secret, "", "oryxa-hub letters off", 32));
  const ids = `${whom.orgId}.${whom.personId}`;
  return `${ids}.${createHmac("sha256", key).update(ids).digest("base64url")}`;
}

export const offLink = (secret: string, origin: string, whom: Whom) =>
  `${origin}/eve/v1/hub/letters/off?who=${signed(secret, whom)}`;

/** Whose they are, or null for a link that the hub did not make. */
function whose(secret: string, request: Request): Whom | null {
  const who = Buffer.from(new URL(request.url).searchParams.get("who") ?? "");
  const [orgId = "", personId = ""] = who.toString().split(".");
  const right = Buffer.from(signed(secret, { orgId, personId }));
  return who.length === right.length && timingSafeEqual(who, right) ? { orgId, personId } : null;
}

const STILL = "You still get sign-in codes, invitations, and word of what waits for your yes.";
const pages = {
  ask: {
    subject: "No more emails like this?",
    card: {
      ...{ head: "No more emails like this?", lead: "You won’t get tips or notes from us." },
      ...{ text: STILL, button: { name: "Turn them off", link: "" } },
      ...{ to: [], stamps: ["oryxa"] },
    },
  },
  done: {
    subject: "They are off",
    card: {
      ...{ head: "They are off.", lead: "You won’t get tips or notes from us.", text: STILL },
      ...{ to: [], stamps: ["oryxa"] },
    },
  },
  lost: {
    subject: "This link does not work",
    card: {
      ...{ head: "This link does not work.", lead: "A part of it may be missing." },
      text: "Open it from the email once more, or reply to that email, and a person turns them off.",
      ...{ to: [], stamps: ["oryxa"] },
    },
  },
} satisfies Record<string, Letter>;

/** A letter as a page: its pictures in it, and its button one that sends. */
async function page(name: keyof typeof pages): Promise<Response> {
  const { subject, card } = pages[name];
  const { PICTURES } = await import("#lib/email-pictures.ts");
  const html = postcardHtml(card, subject, true)
    .replace(
      /cid:([\w-]+)/g,
      (_, one: keyof typeof PICTURES) => `data:image/png;base64,${PICTURES[one]}`,
    )
    .replace(
      /<a href="" style="([^"]*)">([^<]*)<\/a>/,
      '<form method="post"><button style="border:0;background:none;cursor:pointer;$1">$2</button></form>',
    );
  return new Response(html, {
    status: name === "lost" ? 404 : 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'",
      // The address says who it is.
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex",
    },
  });
}

const turnOff = (whom: Scope & Whom) =>
  transaction(whom, async (query) => {
    const [changed] = await query<{ at: string }>(
      `update profile set tips_mail = false, updated_at = now() where tips_mail
       returning (extract(epoch from updated_at) * 1000000)::bigint::text as at`,
    );
    return changed?.at;
  });

export function lettersOff(settings: Pick<WorkosSettings, "sessionSecret"> | null) {
  const of = (request: Request) => settings && whose(settings.sessionSecret, request);
  return {
    /** Changes nothing: what opens every link in an email, to look at it, would turn them off. */
    ask: async (request: Request) => page(of(request) ? "ask" : "lost"),
    /** Also for a mail app's own button, which sends the same with no page. */
    off: async (request: Request) => {
      const whom = of(request);
      if (!whom) return page("lost");
      const at = await turnOff(whom);
      if (at)
        await publish({
          id: eventId("profile.changed", whom.personId, at),
          ...{ version: 1, time: new Date().toISOString(), org: whom.orgId, person: whom.personId },
          ...{ type: "profile.changed", data: { fields: ["tips_mail"] } },
        });
      return page("done");
    },
  };
}
