// The one email the hub sends: the sign-in code, through Amazon SES (docs/auth.md, section 3.2).
import type { SESv2Client } from "@aws-sdk/client-sesv2";

let client: SESv2Client | undefined;

/**
 * Emails a one-time code. Does nothing until HUB_EMAIL_FROM and HUB_EMAIL_SET_ARN are set, as under
 * `eve dev`: WorkOS then sends its own. Plain text, so it holds no link or picture to track.
 */
export async function sendCode(to: string, code: string): Promise<void> {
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
          // Without the code: a subject shows on a locked phone.
          Subject: { Data: "Your Oryxa sign-in code" },
          Body: {
            Text: {
              Data:
                `Your sign-in code is ${code}\n\n` +
                "Enter it where you asked for it. It works for 10 minutes. We will never ask you " +
                "for it.\n\nIf you did not ask for it, ignore this email: nobody gets in without " +
                "the code.\n",
            },
          },
        },
      },
    }),
    { abortSignal: AbortSignal.timeout(10_000) },
  );
}
