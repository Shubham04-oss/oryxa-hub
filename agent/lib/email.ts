// Emails the hub sends through Amazon SES: sign-in codes and team invitations (docs/auth.md, 3.2).
import type { SESv2Client } from "@aws-sdk/client-sesv2";

let client: SESv2Client | undefined;

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip control chars before putting names into email headers/body
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const cleanLine = (value: string) => value.replace(CONTROL, " ").trim();

async function sendText(to: string, subject: string, text: string): Promise<void> {
  const { HUB_EMAIL_FROM: from, HUB_EMAIL_SET_ARN: set } = process.env;
  if (!from || !set) return;
  const { SESv2Client, SendEmailCommand } = await import("@aws-sdk/client-sesv2");
  // The region and the name, from arn:aws:ses:<region>:<account>:configuration-set/<name>.
  client ??= new SESv2Client({ region: set.split(":")[3] });
  await client.send(
    new SendEmailCommand({
      FromEmailAddress: from,
      ConfigurationSetName: set.split("/")[1],
      Destination: { ToAddresses: [to] },
      Content: {
        Simple: {
          Subject: { Data: subject },
          Body: { Text: { Data: text } },
        },
      },
    }),
    { abortSignal: AbortSignal.timeout(10_000) },
  );
}

/**
 * Emails a one-time code. Does nothing until HUB_EMAIL_FROM and HUB_EMAIL_SET_ARN are set, as under
 * `eve dev`: WorkOS then sends its own. Plain text, so it holds no link or picture to track.
 */
export async function sendCode(to: string, code: string): Promise<void> {
  await sendText(
    to,
    // Without the code: a subject shows on a locked phone.
    "Your Oryxa sign-in code",
    `Your sign-in code is ${code}\n\n` +
      "Enter it where you asked for it. It works for 10 minutes. We will never ask you " +
      "for it.\n\nIf you did not ask for it, ignore this email: nobody gets in without " +
      "the code.\n",
  );
}

/**
 * Emails a team invitation link. Does nothing until HUB_EMAIL_FROM and HUB_EMAIL_SET_ARN are set.
 * Plain text only; never logs the recipient address or token.
 */
export async function sendInvitation(options: {
  to: string;
  organizationName: string;
  inviterName?: string;
  webOrigin: string;
  token: string;
}): Promise<void> {
  const orgName = cleanLine(options.organizationName) || "a team";
  const inviter = options.inviterName ? cleanLine(options.inviterName) : "";
  const link = `${options.webOrigin}/invite?token=${encodeURIComponent(options.token)}`;
  const who = inviter ? `${inviter} invited` : "You have been invited";
  await sendText(
    options.to,
    `Join ${orgName} on Oryxa`,
    `${who} you to join ${orgName} on Oryxa.\n\n` +
      `Accept your invitation here:\n${link}\n\n` +
      "If you were not expecting this invitation, you can safely ignore this email.\n",
  );
}
