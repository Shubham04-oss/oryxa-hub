// Emails the hub sends through Amazon SES: sign-in codes and team invitations (docs/auth.md, 3.2).
import type { SESv2Client } from "@aws-sdk/client-sesv2";
import { codeHtml, invitationHtml } from "#lib/email-html.ts";
import { COMET, STAMP } from "#lib/email-pictures.ts";

let client: SESv2Client | undefined;

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip control chars before putting names into email headers/body
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const cleanLine = (value: string) => value.replace(CONTROL, " ").trim();

type Mail = {
  to: string;
  subject: string;
  text: string;
  /** The same as it is drawn, with or without the pictures that go along. */
  html: (pictures: boolean) => string;
  pictures: { stamp?: string; comet: string };
};

/** Sends it as plain text and as HTML. Neither holds a link or a picture that tells who opened it. */
async function send({ to, subject, text, html, pictures }: Mail): Promise<void> {
  const { HUB_EMAIL_FROM: from, HUB_EMAIL_SET_ARN: set } = process.env;
  if (!from || !set) return;
  const { SESv2Client, SendEmailCommand } = await import("@aws-sdk/client-sesv2");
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
        Content: {
          Simple: {
            Subject: part(subject),
            Body: { Text: part(text), Html: part(html(whole)) },
            ...(whole && {
              Attachments: Object.entries(pictures).map(([name, png]) => ({
                ...{
                  FileName: `${name}.png`,
                  ContentId: name,
                  ContentDisposition: "INLINE" as const,
                },
                ...{ ContentType: "image/png", RawContent: Buffer.from(png, "base64") },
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

/**
 * Emails a one-time code. Does nothing until HUB_EMAIL_FROM and HUB_EMAIL_SET_ARN are set, as under
 * `eve dev`: WorkOS then sends its own.
 */
export async function sendCode(to: string, code: string): Promise<void> {
  // Without the code: a subject shows on a locked phone.
  const subject = "Your Oryxa sign-in code";
  await send({
    ...{ to, subject, pictures: { comet: COMET } },
    text:
      `Your sign-in code is ${code}\n\n` +
      "Enter it where you asked for it. It works for 10 minutes. We will never ask you " +
      "for it.\n\nIf you did not ask for it, ignore this email: nobody gets in without " +
      "the code.\n",
    html: (pictures) => codeHtml(code, subject, pictures),
  });
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Emails a team invitation link. Does nothing until HUB_EMAIL_FROM and HUB_EMAIL_SET_ARN are set. Never logs
 * the recipient address or token.
 */
export async function sendInvitation(options: {
  to: string;
  organizationName: string;
  inviterName?: string;
  webOrigin: string;
  token: string;
  expiresAt: Date;
}): Promise<void> {
  const organization = cleanLine(options.organizationName) || "a team";
  const inviter = options.inviterName ? cleanLine(options.inviterName) : "";
  const link = `${options.webOrigin}/invite?token=${encodeURIComponent(options.token)}`;
  const who = inviter ? `${inviter} invited` : "You have been invited";
  const days = Math.max(1, Math.round((options.expiresAt.getTime() - Date.now()) / DAY_MS));
  const works = `It works for ${days} day${days === 1 ? "" : "s"}.`;
  const subject = `Join ${organization} on Oryxa`;
  await send({
    ...{ to: options.to, subject, pictures: { stamp: STAMP, comet: COMET } },
    text:
      `${who} you to join ${organization} on Oryxa.\n\n` +
      "You get an agent of your own, linked to ours. It works for you alone, and asks before " +
      "it changes anything.\n\n" +
      `Accept your invitation here:\n${link}\n\n${works}\n\n` +
      "If you were not expecting this invitation, you can safely ignore this email.\n",
    html: (pictures) =>
      invitationHtml({ to: options.to, organization, inviter, link, works }, subject, pictures),
  });
}
