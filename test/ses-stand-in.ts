// Amazon SES's place, on this machine: it keeps what it was sent, and refuses when it is told to.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

const SET = "arn:aws:ses:ap-south-1:000000000000:configuration-set/oryxa-hub-dev";
export const FROM = "Oryxa <signin@example.com>";
export const REPLY_TO = "hello@example.com";

/** Points the SDK at it; `on` sets what the hub needs to send at all, and `reset` takes that back. */
export async function startSesStandIn() {
  const seen: { req: IncomingMessage; body: string }[] = [];
  const now = {
    refuse: false,
    /** As a policy that lets nobody attach anything. */
    refusesPictures: false,
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      seen.push({ req, body });
      res.setHeader("content-type", "application/json");
      if (now.refusesPictures && JSON.parse(body).Content.Simple.Attachments) {
        res.writeHead(403, { "x-amzn-errortype": "AccessDeniedException" });
        return res.end(JSON.stringify({ message: "not authorized" }));
      }
      if (now.refuse) {
        // SES names the address it will not send to.
        res.writeHead(400, { "x-amzn-errortype": "MessageRejected" });
        const message = "Email address ada@example.com is not verified";
        return res.end(JSON.stringify({ message }));
      }
      res.end(JSON.stringify({ MessageId: "1" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    AWS_ENDPOINT_URL_SESV2: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
    AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
  });
  return {
    seen,
    now,
    on: () =>
      Object.assign(process.env, {
        ...{ HUB_EMAIL_FROM: FROM, HUB_EMAIL_SET_ARN: SET, HUB_EMAIL_REPLY_TO: REPLY_TO },
      }),
    reset() {
      seen.length = 0;
      Object.assign(now, { refuse: false, refusesPictures: false });
      delete process.env.HUB_EMAIL_FROM;
      delete process.env.HUB_EMAIL_SET_ARN;
      delete process.env.HUB_EMAIL_REPLY_TO;
    },
    close: () => server.close(),
  };
}
