import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, test } from "node:test";
import { authHandlers, limiter } from "#lib/auth-routes.ts";
import { sendInvitation } from "#lib/email.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
const SET = "arn:aws:ses:ap-south-1:000000000000:configuration-set/oryxa-hub-dev";
const FROM = "Oryxa <signin@example.com>";

// Amazon SES's place, on this machine.
const seen: { req: IncomingMessage; body: string }[] = [];
let refuse = false;
const ses = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    seen.push({ req, body: Buffer.concat(chunks).toString() });
    res.setHeader("content-type", "application/json");
    if (refuse) {
      // SES names the address it will not send to.
      res.writeHead(400, { "x-amzn-errortype": "MessageRejected" });
      return res.end(JSON.stringify({ message: "Email address ada@example.com is not verified" }));
    }
    res.end(JSON.stringify({ MessageId: "1" }));
  });
});

let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
let codeStart: (email: string) => Promise<Response>;
before(async () => {
  await new Promise<void>((resolve) => ses.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    AWS_ENDPOINT_URL_SESV2: `http://127.0.0.1:${(ses.address() as AddressInfo).port}`,
    AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
    AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
  });
  workos = await startWorkosStandIn({ quiet: true });
  const auth = authHandlers({
    clientId: CLIENT_ID,
    apiKey: API_KEY,
    apiUrl: workos.url,
    sessionSecret: "a test secret that is long enough to use",
    webOrigin: WEB,
    signUpAllow: ["example.com"],
  });
  codeStart = async (email) => {
    const background: Promise<unknown>[] = [];
    const request = new Request("http://127.0.0.1:3000/eve/v1/auth/code/start", {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const answer = await auth.codeStart?.(request, {
      requestIp: "127.0.0.1",
      waitUntil: (task) => background.push(task),
    });
    await Promise.all(background);
    return answer as Response;
  };
});
after(async () => {
  ses.close();
  await workos?.close();
});
afterEach(() => {
  seen.length = 0;
  refuse = false;
  delete process.env.HUB_EMAIL_FROM;
  delete process.env.HUB_EMAIL_SET_ARN;
});
const turnOn = () => Object.assign(process.env, { HUB_EMAIL_FROM: FROM, HUB_EMAIL_SET_ARN: SET });

test("the hub sends the code WorkOS made, to the address that asked, through its own set", async () => {
  turnOn();
  assert.equal((await codeStart("Ada@Example.com")).status, 200);
  assert.equal(seen.length, 1);
  const { req, body } = seen[0] as (typeof seen)[number];
  assert.equal(req.url, "/v2/email/outbound-emails");
  assert.match(String(req.headers.authorization), /\/ap-south-1\/ses\/aws4_request/);
  const sent = JSON.parse(body);
  const code = workos.codeFor("ada@example.com");
  assert.match(code ?? "", /^\d{6}$/);
  assert.equal(sent.FromEmailAddress, FROM);
  assert.deepEqual(sent.Destination, { ToAddresses: ["ada@example.com"] });
  assert.equal(sent.ConfigurationSetName, "oryxa-hub-dev");
  assert.ok(sent.Content.Simple.Body.Text.Data.includes(code));
  // The subject shows on a locked phone.
  assert.ok(!sent.Content.Simple.Subject.Data.includes(code));
});

test("until it is set up, WorkOS sends its own, and the hub sends none", async () => {
  assert.equal((await codeStart("grace@example.com")).status, 200);
  assert.match(workos.codeFor("grace@example.com") ?? "", /^\d{6}$/);
  assert.equal(seen.length, 0);
});

test("an email SES refuses changes nothing in the answer, and is logged by its kind only", async (t) => {
  turnOn();
  refuse = true;
  const said: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => said.push(args.join(" ")));
  const answer = await codeStart("ada@example.com");
  assert.deepEqual([answer.status, await answer.json()], [200, { ok: true }]);
  assert.deepEqual(said, ["workos: a one-time code was not sent: MessageRejected"]);
});

test("while WorkOS sends the codes, a flood of others' requests keeps nobody out", () => {
  const allow = limiter(() => 0);
  for (let n = 0; n < 500; n++) assert.ok(allow("start", `a${n}@example.com`, `caller ${n}`));
});

test("a flood of new addresses from everywhere stops at a ceiling, which passes", () => {
  turnOn();
  let now = 0;
  const allow = limiter(() => now);
  const ask = (n: number) => allow("start", `a${n}@example.com`, `caller ${n}`);
  for (let n = 0; n < 100; n++) assert.ok(ask(n), `${n}`);
  assert.equal(ask(100), false);
  // Codes already sent can still be tried.
  assert.ok(allow("verify", "a1@example.com", "caller 1"));
  now += 10 * 60_000;
  assert.ok(ask(101));
});

test("sendInvitation sends plain text with the invite link when SES is configured, and skips otherwise", async () => {
  await sendInvitation({
    to: "invitee@example.com",
    organizationName: "Acme",
    inviterName: "Ada",
    webOrigin: WEB,
    token: "tok_secret_123",
  });
  assert.equal(seen.length, 0);

  turnOn();
  await sendInvitation({
    to: "invitee@example.com",
    organizationName: "Acme\r\nInjected",
    inviterName: "Ada",
    webOrigin: WEB,
    token: "tok_secret_123",
  });
  assert.equal(seen.length, 1);
  const sent = JSON.parse(seen[0]?.body ?? "{}");
  assert.equal(sent.FromEmailAddress, FROM);
  assert.deepEqual(sent.Destination, { ToAddresses: ["invitee@example.com"] });
  assert.equal(sent.ConfigurationSetName, "oryxa-hub-dev");
  assert.equal(sent.Content.Simple.Body.Html, undefined);
  assert.ok(!sent.Content.Simple.Subject.Data.includes("\r"));
  assert.ok(!sent.Content.Simple.Subject.Data.includes("\n"));
  assert.ok(sent.Content.Simple.Body.Text.Data.includes(`${WEB}/invite?token=tok_secret_123`));
  assert.ok(!sent.Content.Simple.Subject.Data.includes("tok_secret_123"));
});
