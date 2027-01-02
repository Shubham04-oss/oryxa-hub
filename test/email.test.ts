import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { authHandlers, limiter } from "#lib/auth-routes.ts";
import { send, sendInvitation } from "#lib/email.ts";
import { picturesOf, postcardHtml, postcardText } from "#lib/email-html.ts";
import { PICTURES } from "#lib/email-pictures.ts";
import {
  codeLetter,
  invitationLetter,
  type Letter,
  placeLetter,
  startLetter,
  waitingLetter,
  weekLetter,
  welcomeLetter,
} from "#lib/letters.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { FROM, REPLY_TO, startSesStandIn } from "./ses-stand-in.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
let ses: Awaited<ReturnType<typeof startSesStandIn>>;
before(async () => {
  ses = await startSesStandIn();
});
after(() => {
  ses.close();
});
afterEach(() => ses.reset());
/** What a mail app shows of a mail's HTML: its words, without what is only for the machine. */
const shown = (html: string) =>
  html
    .replace(/^[\s\S]*<body[^>]*>/, "")
    .replace(/<\/?(span|b)\b[^>]*>/g, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(
      /&(amp|lt|gt|quot|#39);/g,
      (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"' })[name as "lt"] ?? "'",
    )
    .replace(/\s+/g, " ")
    .trim();
type Simple = {
  Subject: { Data: string; Charset: string };
  Body: Record<"Text" | "Html", { Data: string; Charset: string }>;
  Attachments?: {
    ContentId: string;
    ContentDisposition: string;
    ContentType: string;
    RawContent: string;
  }[];
};
const simpleIn = (n: number) => JSON.parse(ses.seen.at(n)?.body ?? "{}").Content.Simple as Simple;
/** That nothing in it tells anybody that it was opened, or comes from anywhere but the mail itself. */
function keepsToItself({ Body, Attachments = [] }: Simple, links: string[]) {
  const html = Body.Html.Data;
  keepsInside(html, links);
  const ids = [...html.matchAll(/ src="([^"]*)"/g)].map(([, src]) => src);
  assert.deepEqual(ids.sort(), Attachments.map(({ ContentId }) => `cid:${ContentId}`).sort());
  for (const { ContentDisposition, ContentType, RawContent } of Attachments) {
    assert.deepEqual([ContentDisposition, ContentType], ["INLINE", "image/png"]);
    assert.equal(Buffer.from(RawContent, "base64").subarray(1, 4).toString(), "PNG");
  }
}
function keepsInside(html: string, links: string[]) {
  assert.deepEqual(
    [...html.matchAll(/ href="([^"]*)"/g)].map(([, href]) => href),
    links,
  );
  assert.doesNotMatch(html, /<script|<link|<iframe|<form|url\(|@import|@font-face|javascript:/i);
  assert.equal((html.match(/https?:/g) ?? []).length, links.length);
  // Gmail cuts a longer one off.
  assert.ok(html.length < 50_000);
}
/** That each paragraph of the plain text stands in the drawn mail too. */
function saysTheSame(html: string, text: string) {
  const words = shown(html);
  // A button has its page under its name in the text, and on it in the other.
  for (const paragraph of text.trim().split("\n\n"))
    assert.ok(
      words.includes(
        paragraph
          .replace(/:\nhttp.*/, "")
          .replace(/\s+/g, " ")
          .trim(),
      ),
      paragraph,
    );
}
const turnOn = () => ses.on();

describe("sign-in code emails and limits", needsDatabase, () => {
  let db: HubDatabase;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let codeStart: (email: string) => Promise<Response>;

  before(async () => {
    db = await freshHubDatabase();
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
    await workos?.close();
    await db?.drop();
  });

  test("the hub sends the code WorkOS made, to the address that asked, through its own set", async () => {
    turnOn();
    assert.equal((await codeStart("Ada@Example.com")).status, 200);
    assert.equal(ses.seen.length, 1);
    const { req, body } = ses.seen[0] as (typeof ses.seen)[number];
    assert.equal(req.url, "/v2/email/outbound-emails");
    assert.match(String(req.headers.authorization), /\/ap-south-1\/ses\/aws4_request/);
    const sent = JSON.parse(body);
    const code = workos.codeFor("ada@example.com");
    assert.match(code ?? "", /^\d{6}$/);
    assert.equal(sent.FromEmailAddress, FROM);
    assert.deepEqual(sent.Destination, { ToAddresses: ["ada@example.com"] });
    assert.equal(sent.ConfigurationSetName, "oryxa-hub-dev");
    // An answer reaches a person, and not the address that only sends.
    assert.deepEqual(sent.ReplyToAddresses, [REPLY_TO]);
    assert.ok(sent.Content.Simple.Body.Text.Data.includes(code));
    // The subject shows on a locked phone.
    assert.ok(!sent.Content.Simple.Subject.Data.includes(code));
    // The same is drawn, with the code as one word to copy.
    const { Text, Html } = simpleIn(0).Body;
    assert.ok(Text.Data.startsWith(`Your sign-in code.\n\n${code}\n\n`));
    saysTheSame(Html.Data, Text.Data);
    assert.doesNotMatch(Html.Data, new RegExp(`<title>[^<]*${code}`));
    assert.match(Html.Data, /prefers-color-scheme:dark/);
    keepsToItself(simpleIn(0), []);
  });

  test("a mail that SES refuses for its pictures goes without them, and one that may be on its way not again", async (t) => {
    turnOn();
    ses.now.refusesPictures = true;
    assert.equal((await codeStart("mary@example.com")).status, 200);
    assert.equal(ses.seen.length, 2);
    assert.ok(
      shown(simpleIn(1).Body.Html.Data).includes(workos.codeFor("mary@example.com") ?? "none"),
    );
    keepsToItself(simpleIn(1), []);
    assert.ok(!ses.seen[1]?.body.includes("cid:"));
    // Nobody can tell whether a request that was cut off arrived.
    ses.seen.length = 0;
    t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
    t.mock.method(console, "error", () => {});
    await codeStart("mary@example.com");
    assert.equal(ses.seen.length, 0);
  });

  test("until it is set up, WorkOS sends its own, and the hub sends none", async () => {
    assert.equal((await codeStart("grace@example.com")).status, 200);
    assert.match(workos.codeFor("grace@example.com") ?? "", /^\d{6}$/);
    assert.equal(ses.seen.length, 0);
  });

  test("an email SES refuses changes nothing in the answer, and is logged by its kind only", async (t) => {
    turnOn();
    ses.now.refuse = true;
    const said: string[] = [];
    t.mock.method(console, "error", (...args: unknown[]) => said.push(args.join(" ")));
    const answer = await codeStart("ada@example.com");
    assert.deepEqual([answer.status, await answer.json()], [200, { ok: true }]);
    assert.deepEqual(said, ["workos: a one-time code was not sent: MessageRejected"]);
  });

  test("while WorkOS sends the codes, a flood of others' requests keeps nobody out", async () => {
    await db.superuser("delete from rate_limit");
    const allow = limiter("a test secret that is long enough to use", () => 0);
    for (let n = 0; n < 150; n++)
      assert.ok(await allow("start", `a${n}@example.com`, `caller ${n}`));
  });

  test("a flood of new addresses from everywhere stops at a ceiling, which passes", async () => {
    await db.superuser("delete from rate_limit");
    turnOn();
    let now = 0;
    const allow = limiter("a test secret that is long enough to use", () => now);
    const ask = (n: number) => allow("start", `a${n}@example.com`, `caller ${n}`);
    for (let n = 0; n < 100; n++) assert.ok(await ask(n), `${n}`);
    assert.equal(await ask(100), false);
    // Codes already sent can still be tried.
    assert.ok(await allow("verify", "a1@example.com", "caller 1"));
    now += 10 * 60_000;
    assert.ok(await ask(101));
  });
});

test("an invitation says the same as text and as HTML, once email is set up", async () => {
  const invitation = {
    to: "invitee@example.com",
    organizationName: "Acme\r\nInjected",
    inviterName: "Ada",
    webOrigin: WEB,
    token: "tok_secret_123&x=<1>",
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000 - 5_000),
  };
  await sendInvitation(invitation);
  assert.equal(ses.seen.length, 0);

  turnOn();
  await sendInvitation(invitation);
  assert.equal(ses.seen.length, 1);
  const sent = JSON.parse(ses.seen[0]?.body ?? "{}");
  assert.equal(sent.FromEmailAddress, FROM);
  assert.deepEqual(sent.Destination, { ToAddresses: ["invitee@example.com"] });
  assert.equal(sent.ConfigurationSetName, "oryxa-hub-dev");
  const { Subject, Body } = simpleIn(0);
  assert.equal(Subject.Data, "Join Acme Injected on Oryxa");
  // A name may be in any script.
  for (const part of [Subject, Body.Text, Body.Html]) assert.equal(part.Charset, "UTF-8");
  const link = `${WEB}/invite?token=tok_secret_123%26x%3D%3C1%3E`;
  assert.ok(Body.Text.Data.includes(`\n${link}\n`));
  keepsToItself(simpleIn(0), [link]);
  const [text, html] = [Body.Text.Data.replace(/\s+/g, " "), shown(Body.Html.Data)];
  saysTheSame(Body.Html.Data, Body.Text.Data);
  for (const fact of [
    "Ada",
    "Acme Injected",
    "You get an agent of your own, linked to ours. It works for you alone, and asks before it changes anything.",
    "It works for 7 days.",
    "Not expecting this? You can safely ignore it.",
  ])
    assert.ok(text.includes(fact) && html.includes(fact), fact);
  assert.ok(html.includes("Ada invites you to Acme Injected"));

  // Nobody's name is known, and it ends tomorrow.
  const last = { inviterName: undefined, expiresAt: new Date(Date.now() + 20 * 60 * 60_000) };
  await sendInvitation({ ...invitation, ...last });
  const other = simpleIn(1).Body;
  assert.ok(shown(other.Html.Data).includes("You are invited to Acme Injected"));
  for (const { Data } of Object.values(other)) assert.ok(Data.includes("It works for 1 day."));
});

test("a name is only ever words in an invitation", async () => {
  turnOn();
  const name = `<img src=x onerror="alert('1')"> & "Co"`;
  await sendInvitation({
    ...{
      to: `"<b>a</b>"@example.com`,
      organizationName: name,
      inviterName: `</h1><script>${name}`,
    },
    ...{ webOrigin: WEB, token: "t", expiresAt: new Date(Date.now() + 1e9) },
  });
  const { Body } = simpleIn(0);
  assert.ok(Body.Text.Data.startsWith(`</h1><script>${name} invites you to ${name}.\n\n`));
  keepsToItself(simpleIn(0), [`${WEB}/invite?token=t`]);
  assert.doesNotMatch(Body.Html.Data, /<b>|<img src=x|onerror="/);
  assert.ok(shown(Body.Html.Data).includes(`</h1><script>${name} invites you to ${name}`));
  assert.ok(shown(Body.Html.Data).includes(`"<b>a</b>"@example.com`));
  assert.match(Body.Html.Data, /<title>Join &lt;img/);
});

const OFF = `${WEB}/eve/v1/hub/letters/off?who=p.s`;
/** Where its button goes, and where it is turned off. */
const linksOf = ({ button, off }: Letter["card"]) =>
  [button?.link, off].filter((link) => link !== undefined);
/** One of each, with every name in it as given. */
const allWith = (name: string): Letter[] => {
  const facts = { ...{ name, organization: name, origin: WEB }, zone: "Asia/Kolkata" };
  const now = new Date("2027-01-01T05:20:00Z");
  const agents = [1, 0].map((look) => ({ name, look: look as 0 | 1, main: !look }));
  return [
    codeLetter({ to: `${name}@example.com`, code: "417529" }),
    invitationLetter({
      ...{ to: `${name}@example.com`, organization: name, inviter: name, days: 7 },
      link: `${WEB}/invite?token=t`,
    }),
    welcomeLetter({ ...facts, agent: name }),
    startLetter({ ...facts, agent: name, off: OFF }),
    weekLetter({ ...facts, off: OFF }),
    waitingLetter({ ...facts, agents, now, askedAt: new Date("2027-01-01T04:20:00Z") }),
    ...(["admin", "member", "owner", "handed-over", "removed"] as const).map((place) =>
      placeLetter({ ...facts, place, by: name, at: now, now }),
    ),
  ];
};

test("every mail is one letter, which says the same as its text and keeps to itself", () => {
  for (const { subject, card } of allWith("Riya")) {
    const html = postcardHtml(card, subject, true);
    saysTheSame(html, postcardText(card));
    for (const line of card.to) assert.ok(shown(html).includes(line), line);
    keepsInside(html, linksOf(card));
    assert.match(html, /prefers-color-scheme:dark/);
    // Each picture once, and each is one that we have.
    const shows = [...html.matchAll(/ src="cid:([^"]*)"/g)].map(([, name]) => name);
    assert.deepEqual(shows.sort(), picturesOf(card).sort());
    for (const name of picturesOf(card)) assert.ok(PICTURES[name], name);
    // What the piece of the app says is there for who listens to it, in either look.
    const says = [...html.matchAll(/class="(?:day|night)" alt="([^"]*)"/g)].map(([, alt]) => alt);
    assert.equal(new Set(says).size, card.scene ? 1 : 0, subject);
    // In the light look, or the dark one: never both.
    assert.equal(/class="night"[^>]*display:none/.test(html), card.scene !== undefined, subject);
    assert.doesNotMatch(postcardHtml(card, subject, false), /cid:|<img/);
  }
});

test("nothing is wider than a phone where a mail app leaves the sheet out", () => {
  for (const { subject, card } of allWith("Riya")) {
    const body = postcardHtml(card, subject, true).split("</head>")[1] ?? "";
    for (const [image, width] of body.matchAll(/<img[^>]*width="(\d+)"[^>]*>/g))
      if (Number(width) > 48) assert.match(image, /width:[\d.]+%/, subject);
    // Digits go on in the next line.
    assert.doesNotMatch(body, /<p[^>]*nowrap/);
  }
});

test("the line beside the subject in an inbox says what comes next, and never the code", () => {
  for (const { subject, card } of allWith("Riya")) {
    const [, hidden = "", rest = ""] =
      /<body[^>]*>\s*(<div[^>]*display:none[^>]*>[\s\S]*?<\/div>)([\s\S]*)/.exec(
        postcardHtml(card, subject, true),
      ) ?? [];
    const line = shown(`<body>${hidden}`).replace(/(&#847;|&zwnj;|&nbsp;|\s)+$/, "");
    assert.equal(line, `${card.lead} ${card.text}`);
    // An inbox goes on with the letter's own words, unless there is enough of nothing in between: a locked phone
    // would show the code.
    assert.ok((hidden.match(/&zwnj;/g) ?? []).length >= 100);
    if (card.code) assert.ok(!hidden.includes(card.code) && rest.includes(card.head));
  }
});

test("Outlook, which knows no greatest width, gets the letter's own and its one picture", () => {
  for (const { subject, card } of allWith("Riya")) {
    const html = postcardHtml(card, subject, true);
    // What only Outlook reads; every other app takes it for a remark.
    const forWord = html
      .replace(/<!--\[if !mso\]><!-->[\s\S]*?<!--<!\[endif\]-->/g, "")
      .replace(/<!--\[if mso\]>([\s\S]*?)<!\[endif\]-->/g, "$1");
    assert.match(forWord, /<table[^>]*width="640"[^>]*><tr><td>\s*<div class="card"/, subject);
    assert.match(forWord, /class="paper"[^>]*bgcolor="#ffffff"/);
    // It gives a link no room of its own, so the cell around it does.
    if (card.button) assert.match(forWord, /class="button"[^>]*mso-padding-alt:18px 32px/);
    assert.match(forWord, /<style>\*\{font-family:Arial/);
    assert.doesNotMatch(forWord, /-dark"/);
    assert.equal(forWord.match(/<table/g)?.length, forWord.match(/<\/table>/g)?.length);
  }
});

test("an address has its room, and a long one a line of its own on a phone", () => {
  const html = (name: string) => {
    const { subject, card } = welcomeLetter({
      ...{ name: "Riya", agent: "Atlas", origin: WEB },
      organization: name,
    });
    return postcardHtml(card, subject, true).split("</head>")[1] ?? "";
  };
  assert.match(html("Acme"), /class="to"[^>]*nowrap/);
  assert.match(html("Sample Studio Pune"), /class="to over"[^>]*nowrap/);
  assert.match(html("a".repeat(80)), /class="to over"[^>]*break-word/);
});

test("names are only ever words, however long and whatever is in them", () => {
  const evil = `<img src=x onerror="alert('1')"> & </h1><script>"Co"`;
  for (const name of [evil, "a".repeat(80)])
    for (const { subject, card } of allWith(name)) {
      const html = postcardHtml(card, subject, true);
      keepsInside(html, linksOf(card));
      assert.doesNotMatch(html, /onerror="|<img src=x|<\/h1><script/);
      saysTheSame(html, postcardText(card));
    }
});

test("a mail takes its stamps along, and no others", async () => {
  const waits = allWith("Mila")[5] as Letter;
  await send("riya@example.com", waits);
  assert.equal(ses.seen.length, 0);
  turnOn();
  await send("riya@example.com", waits);
  const { Subject, Attachments = [] } = simpleIn(0);
  assert.equal(Subject.Data, waits.subject);
  assert.deepEqual(Attachments.map(({ ContentId }) => ContentId).sort(), [
    ...["agent-0", "agent-1", "logo", "waits-1", "waits-main-0", "yes", "yes-dark"],
  ]);
  keepsToItself(simpleIn(0), [`${WEB}/inbox`]);
});

test("one that they can turn off says so to the mail app too, and no other does", async () => {
  turnOn();
  const all = allWith("Riya");
  for (const letter of all) await send("riya@example.com", letter);
  for (const [n, { card }] of all.entries()) {
    const sent = JSON.parse(ses.seen[n]?.body ?? "{}");
    assert.deepEqual(sent.ReplyToAddresses, [REPLY_TO]);
    assert.deepEqual(
      sent.Content.Simple.Headers,
      card.off && [
        { Name: "List-Unsubscribe", Value: `<${OFF}>` },
        { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
      ],
    );
  }
  assert.deepEqual(all.filter(({ card }) => card.off).length, 2);
});
