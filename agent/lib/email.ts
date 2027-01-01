// Emails the hub sends through Amazon SES (docs/auth.md, 3.2). What they say is in letters.ts.
import type { SESv2Client } from "@aws-sdk/client-sesv2";
import { picturesOf, postcardHtml, postcardText } from "#lib/email-html.ts";
import { codeLetter, invitationLetter, type Letter } from "#lib/letters.ts";

let client: SESv2Client | undefined;

/**
 * Sends it as plain text and as HTML. Neither holds a link or a picture that tells who opened it. Does nothing
 * until HUB_EMAIL_FROM and HUB_EMAIL_SET_ARN are set, as under `eve dev`. Never logs the address. An answer goes
 * to HUB_EMAIL_REPLY_TO, where a person reads it.
 */
export async function send(to: string, { subject, card }: Letter): Promise<void> {
  const { HUB_EMAIL_FROM: from, HUB_EMAIL_SET_ARN: set, HUB_EMAIL_REPLY_TO: reply } = process.env;
  if (!from || !set) return;
  const { SESv2Client, SendEmailCommand } = await import("@aws-sdk/client-sesv2");
  const { PICTURES } = await import("#lib/email-pictures.ts");
  // The region and the name, from arn:aws:ses:<region>:<account>:configuration-set/<name>.
  client ??= new SESv2Client({ region: set.split(":")[3] });
  const sender = client;
  const part = (Data: string) => ({ Data, Charset: "UTF-8" });
  const attempt = (whole: boolean) =>
    sender.send(
      new SendEmailCommand({
        FromEmailAddress: from,
        ConfigurationSetName: set.split("/")[1],
        Destination: { ToAddresses: [to] },
        ...(reply && { ReplyToAddresses: [reply] }),
        Content: {
          Simple: {
            Subject: part(subject),
            Body: {
              Text: part(postcardText(card)),
              Html: part(postcardHtml(card, subject, whole)),
            },
            // For the mail app's own button: one press, and no page to open (RFC 8058).
            ...(card.off && {
              Headers: [
                { Name: "List-Unsubscribe", Value: `<${card.off}>` },
                { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
              ],
            }),
            ...(whole && {
              Attachments: picturesOf(card).map((name) => ({
                ...{
                  FileName: `${name}.png`,
                  ContentId: name,
                  ContentDisposition: "INLINE" as const,
                },
                ...{ ContentType: "image/png", RawContent: Buffer.from(PICTURES[name], "base64") },
              })),
            }),
          },
        },
      }),
      { abortSignal: AbortSignal.timeout(10_000) },
    );
  await attempt(true).catch((error) => {
    // Refused, so nothing was sent. Should it be for the pictures, nobody is kept out by those.
    if ((error as { $fault?: string } | null)?.$fault !== "client") throw error;
    return attempt(false);
  });
}

/** Emails a one-time code. Until email is set up, WorkOS sends its own. */
export const sendCode = (to: string, code: string) => send(to, codeLetter({ to, code }));

const DAY_MS = 24 * 60 * 60_000;

/** Emails a team invitation link. Never logs the recipient address or token. */
export const sendInvitation = (options: {
  to: string;
  organizationName: string;
  inviterName?: string;
  webOrigin: string;
  token: string;
  expiresAt: Date;
}) =>
  send(
    options.to,
    invitationLetter({
      ...{ to: options.to, organization: options.organizationName },
      inviter: options.inviterName ?? "",
      link: `${options.webOrigin}/invite?token=${encodeURIComponent(options.token)}`,
      days: Math.max(1, Math.round((options.expiresAt.getTime() - Date.now()) / DAY_MS)),
    }),
  );
