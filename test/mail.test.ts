// From an event to an email: to whom, when, and that it goes once (docs/superpowers/specs/2027-01-01-emails-design.md and
// 2027-01-01-letters-design.md).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import type { SQSClient } from "@aws-sdk/client-sqs";
import { disableInstrumentation } from "eve/instrumentation";
import { mailPollers } from "#instrumentation/mail.ts";
import { looksOf } from "#lib/agents.ts";
import { workosClient } from "#lib/auth.ts";
import type { HubEvent } from "#lib/events.ts";
import { heldUntil, mailFor, nextFor } from "#lib/mail.ts";
import { mailQueuesFromEnv, pollMailQueueOnce, startMailPollers } from "#lib/mail-queue.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { startSesStandIn } from "./ses-stand-in.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const origin = "https://app.test";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test("each agent's look is the one the web app shows", () => {
  const agent = (id: string, look: number | null = null, kind = "specialist") => ({
    ...{ id, look, kind },
  });
  const main = agent("m", null, "main");
  // "a" is 97, so 1 + 97 % 5 = 3; "f" wishes for the same, and takes the next that is free.
  assert.deepEqual(looksOf([main, agent("a"), agent("f"), agent("k")]), [0, 3, 4, 5]);
  assert.deepEqual(looksOf([{ ...main, look: 2 }, agent("a", 3), agent("f")]), [2, 3, 4]);
  // More than there are: some look alike, and none like the main one.
  const many = ["a", "b", "c", "d", "e", "f"].map((id) => agent(id));
  assert.deepEqual(looksOf([main, ...many]), [0, 3, 4, 5, 1, 2, 3]);
});

test("the queues are read only where the hub sends its own email", () => {
  const url = (name: string) => `https://sqs.ap-south-1.amazonaws.com/000000000000/${name}.fifo`;
  const all = {
    ...{ HUB_MAIL_QUEUE_URL: url("mail"), HUB_WAITS_QUEUE_URL: url("waits") },
    HUB_EMAIL_FROM: "Oryxa <signin@example.com>",
  };
  const on = { urls: [url("mail"), url("waits")], region: "ap-south-1" };
  assert.deepEqual(mailQueuesFromEnv(all), on);
  for (const name of Object.keys(all))
    assert.equal(mailQueuesFromEnv({ ...all, [name]: "" }), null);
  // The third came later, so an older setup goes on without it.
  const third = { ...all, HUB_NEWCOMERS_QUEUE_URL: url("newcomers") };
  assert.deepEqual(mailQueuesFromEnv(third)?.urls, [...on.urls, url("newcomers")]);
  // Nor without WorkOS, which has the addresses.
  for (const env of [{}, all]) assert.deepEqual(mailPollers(env), disableInstrumentation());
});

describe("an email for an event", needsDatabase, () => {
  let db: HubDatabase;
  let ses: Awaited<ReturnType<typeof startSesStandIn>>;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let client: ReturnType<typeof workosClient>;
  let org: string;
  const said: unknown[][] = [];

  before(async () => {
    db = await freshHubDatabase();
    process.env.HUB_DATABASE_URL = db.url("hub_app");
    ses = await startSesStandIn();
    workos = await startWorkosStandIn({ quiet: true });
    client = workosClient(settings());
  });
  const settings = () => ({
    ...{ clientId: CLIENT_ID, apiKey: API_KEY, apiUrl: workos.url, webOrigin: origin },
    ...{ sessionSecret: "a test secret that is long enough to use", signUpAllow: [] },
  });
  after(async () => {
    ses?.close();
    await workos?.close();
    await db?.drop();
  });
  beforeEach(async () => {
    ses.on();
    for (const level of ["log", "warn", "error"] as const)
      mock.method(console, level, (...words: unknown[]) => void said.push(words));
    org = randomUUID();
    await db.superuser(`insert into org (id, name) values ('${org}', 'Sample Studio')`);
  });
  afterEach(() => {
    ses.reset();
    workos.failPaths.clear();
    mock.restoreAll();
    // Nothing that is logged names anybody, whatever happened.
    assert.doesNotMatch(JSON.stringify(said.splice(0)), /@|Riya|Asha|Sample|Mila|Atlas/);
  });

  type Options = { zone?: string; workos?: boolean; quiet?: [string, string]; role?: string };
  async function person(name: string, options: Options = {}) {
    const { zone, quiet, role = "member" } = options;
    const id = randomUUID();
    const email = `${name.split(" ")[0]?.toLowerCase()}.${id.slice(0, 8)}@example.com`;
    const { userId } = workos.member(email);
    const text = (value?: string) => (value ? `'${value}'` : "null");
    await db.superuser(`insert into person (id, org_id, role, display_name, time_zone)
      values ('${id}', '${org}', '${role}', '${name}', ${text(zone)})`);
    await db.superuser(`insert into identity (org_id, person_id, provider, issuer, subject)
      values ('${org}', '${id}', ${options.workos === false ? "'slack'" : "'workos'"}, 'workos:${org}', '${userId}')`);
    await db.superuser(`insert into profile (person_id, org_id, quiet_start, quiet_end)
      values ('${id}', '${org}', ${text(quiet?.[0])}, ${text(quiet?.[1])})`);
    await agent(id, "Main", null, "main");
    return { id, email, userId };
  }
  async function agent(whose: string, name: string, look: number | null, kind = "specialist") {
    const id = randomUUID();
    await db.superuser(`insert into agent (id, org_id, person_id, kind, name, look)
      values ('${id}', '${org}', '${whose}', '${kind}', '${name}', ${look})`);
    return id;
  }
  /** A question in a chat of theirs, asked then; the event that says so. */
  async function asks(whose: string, at: Date, by?: string): Promise<HubEvent> {
    const session = `ses_${randomUUID()}`;
    await db.superuser(`insert into conversation (id, org_id, person_id, title, session_id, agent_id)
      values ('${randomUUID()}', '${org}', '${whose}', 'Goa', '${session}', ${by ? `'${by}'` : "null"})`);
    await db.superuser(`insert into inbox_item
        (org_id, person_id, session_id, interaction_id, kind, prompt, opened_at)
      values ('${org}', '${whose}', '${session}', 'i1', 'question', 'Which hotel?', '${at.toISOString()}')`);
    return event(whose, { type: "question.asked", session, data: {} }, at);
  }
  const event = (by: string, more: object, at = new Date()) =>
    ({
      id: randomUUID(),
      version: 1,
      time: at.toISOString(),
      org,
      person: by,
      ...more,
    }) as HubEvent;
  const settle = (asked: HubEvent) =>
    db.superuser(
      `update inbox_item set status = 'settled', outcome = 'answered' where session_id = '${asked.session}'`,
    );
  const mailed = async (whose: string) =>
    (
      await db.superuser<{ told: boolean }>(
        `select mailed_at is not null as told from inbox_item where person_id = '${whose}' order by opened_at`,
      )
    ).map(({ told }) => told);
  const marks = async (id: string) =>
    (await db.superuser(`select 1 from mail_sent where event_id = '${id}'`)).length;

  const mailer = (now?: Date) => ({
    ...{ workos: client, origin, secret: settings().sessionSecret },
    ...(now && { now: () => now }),
  });
  /** What was sent: to whom, its subject and its text. */
  const sent = () =>
    ses.seen.map(({ body }) => {
      const { Destination, Content } = JSON.parse(body);
      const { Subject, Body } = Content.Simple;
      return [Destination.ToAddresses.join(), Subject.Data, Body.Text.Data as string] as const;
    });
  const only = () => {
    assert.equal(ses.seen.length, 1);
    return sent()[0] as readonly [string, string, string];
  };

  describe("a change in the team", () => {
    test("reaches whom it happened to, and nobody else", async () => {
      const asha = await person("Asha Rao", { role: "owner" });
      const riya = await person("Riya Shah", { zone: "Asia/Kolkata" });
      const at = new Date("2026-12-31T05:20:00Z");
      const changes: [more: object, subject: string, text: RegExp][] = [
        [
          { type: "member.role_changed", data: { target: riya.id, from: "member", to: "admin" } },
          "You are an admin of Sample Studio now",
          /Asha Rao made you an admin of Sample Studio today at 10:50\./,
        ],
        [
          { type: "member.role_changed", data: { target: riya.id, from: "admin", to: "member" } },
          "You are a member of Sample Studio now",
          /Asha Rao changed your role/,
        ],
        [
          { type: "member.role_changed", data: { target: riya.id, from: "admin", to: "owner" } },
          "You own Sample Studio now",
          /Asha Rao made you its owner/,
        ],
        [
          {
            type: "ownership.transferred",
            data: { from: asha.id, to: riya.id, self_role: "admin" },
          },
          "You own Sample Studio now",
          /Asha Rao handed it over to you/,
        ],
      ];
      for (const [more, subject, text] of changes) {
        const change = event(asha.id, more, at);
        assert.equal(await heldUntil(change, mailer(at)), null);
        assert.equal(await mailFor(change, mailer(at)), "sent");
        const [to, head, words] = only();
        assert.deepEqual([to, head], [riya.email, subject]);
        assert.match(words, text);
        ses.seen.length = 0;
      }
    });

    test("one who was removed still hears of it", async () => {
      const asha = await person("Asha", { role: "owner" });
      const riya = await person("Riya");
      await db.superuser(`update person set removed_at = now() where id = '${riya.id}'`);
      const gone = event(asha.id, { type: "member.removed", data: { target: riya.id } });
      assert.equal(await mailFor(gone, mailer()), "sent");
      const [to, subject, text] = only();
      assert.deepEqual([to, subject], [riya.email, "You are no longer in Sample Studio"]);
      assert.doesNotMatch(text, /Asha|https?:/);
    });

    test("what they did to themselves is no news, nor is it where WorkOS knows nobody", async () => {
      const asha = await person("Asha", { role: "owner" });
      const dev = await person("Dev", { workos: false });
      const data = { from: "owner", to: "admin" };
      for (const target of [asha.id, dev.id, randomUUID()]) {
        const change = event(asha.id, {
          ...{ type: "member.role_changed", data: { target, ...data } },
        });
        assert.equal(await mailFor(change, mailer()), "nothing");
      }
      assert.deepEqual(sent(), []);
    });

    test("once, however often its event arrives, and again after a failure", async () => {
      const asha = await person("Asha", { role: "owner" });
      const riya = await person("Riya");
      const data = { target: riya.id, from: "member", to: "admin" };
      const change = event(asha.id, { type: "member.role_changed", data });
      // Away: nothing is taken yet.
      workos.failPaths.add("/user_management/users/");
      await assert.rejects(mailFor(change, mailer()));
      assert.equal(await marks(change.id), 0);
      workos.failPaths.clear();
      ses.now.refuse = true;
      await assert.rejects(mailFor(change, mailer()));
      assert.equal(await marks(change.id), 0);
      ses.now.refuse = false;
      ses.seen.length = 0;
      assert.equal(await mailFor(change, mailer()), "sent");
      assert.equal(await mailFor(change, mailer()), "repeat");
      assert.equal(ses.seen.length, 1);
      assert.equal(await marks(change.id), 1);
    });

    test("a role is no news any more to one who was removed since", async () => {
      const asha = await person("Asha", { role: "owner" });
      const riya = await person("Riya");
      await db.superuser(`update person set removed_at = now() where id = '${riya.id}'`);
      const data = { target: riya.id, from: "member", to: "admin" };
      const change = event(asha.id, { type: "member.role_changed", data });
      assert.equal(await mailFor(change, mailer()), "nothing");
      assert.deepEqual(sent(), []);
    });

    test("nobody is there any more at WorkOS", async () => {
      const asha = await person("Asha", { role: "owner" });
      const riya = await person("Riya");
      await db.superuser(
        `update identity set subject = 'user_gone_${riya.id}' where person_id = '${riya.id}'`,
      );
      const gone = event(asha.id, { type: "member.removed", data: { target: riya.id } });
      assert.equal(await mailFor(gone, mailer()), "nothing");
      assert.equal(await marks(gone.id), 0);
    });
  });

  describe("the welcome", () => {
    const joins = (id: string, at?: Date) =>
      event(id, { type: "person.created", data: { via: "workos" } }, at);

    test("comes ten minutes later, with the name they gave meanwhile", async () => {
      const riya = await person("");
      const at = new Date("2027-01-01T09:00:00Z");
      const joined = joins(riya.id, at);
      const due = new Date(at.getTime() + 10 * MINUTE);
      assert.deepEqual(await heldUntil(joined, mailer(at)), due);
      assert.equal(await heldUntil(joined, mailer(due)), null);
      await db.superuser(`update person set display_name = 'Riya Shah' where id = '${riya.id}'`);
      assert.equal(await mailFor(joined, mailer(due)), "sent");
      const [to, subject, text] = only();
      assert.deepEqual([to, subject], [riya.email, "Welcome to Oryxa"]);
      assert.match(text, /^Welcome, Riya\.\n[\s\S]*I am Atlas, your chief of staff/);
      assert.equal(await mailFor(joined, mailer(due)), "repeat");
    });

    /** What they said in a chat, or what an agent did. */
    const says = (whose: string, byAgent = false) =>
      db.superuser(`insert into said (org_id, person_id, session_id, id, by_agent, text, folded, said_at)
        values ('${org}', '${whose}', 'ses_1', '${randomUUID()}', ${byAgent}, 'Goa', 'goa', now())`);
    const at = new Date("2027-01-01T09:00:00Z");
    const after = (ms: number) => new Date(at.getTime() + ms);

    test("is followed by a hand after two days, and a note after a week", async () => {
      const riya = await person("Riya Shah");
      // What the agent says by itself is no question of theirs.
      await says(riya.id, true);
      const joined = joins(riya.id, at);
      assert.equal(await mailFor(joined, mailer(after(10 * MINUTE))), "sent");
      assert.deepEqual(nextFor(joined, mailer(after(10 * MINUTE))), after(2 * DAY));
      // It comes back every twelve hours, as SQS holds nothing for longer.
      const half = after(12 * HOUR);
      assert.equal(await heldUntil(joined, mailer(half)), null);
      assert.equal(await mailFor(joined, mailer(half)), "repeat");
      assert.deepEqual(nextFor(joined, mailer(half)), after(2 * DAY));

      assert.equal(await mailFor(joined, mailer(after(2 * DAY))), "sent");
      assert.deepEqual(nextFor(joined, mailer(after(2 * DAY))), after(7 * DAY));
      assert.equal(await mailFor(joined, mailer(after(3 * DAY))), "repeat");
      // A welcome that could not go on the first day is none, and no hand comes with it on one day.
      assert.deepEqual(await heldUntil(joined, mailer(after(47 * HOUR))), after(2 * DAY));
      // The day before the next one nothing goes, whatever has failed until then.
      assert.deepEqual(await heldUntil(joined, mailer(after(6 * DAY))), after(7 * DAY));

      assert.equal(await heldUntil(joined, mailer(after(7 * DAY))), null);
      assert.equal(await mailFor(joined, mailer(after(7 * DAY))), "sent");
      assert.equal(await mailFor(joined, mailer(after(8 * DAY))), "repeat");
      assert.equal(nextFor(joined, mailer(after(7 * DAY))), null);

      const all = sent();
      assert.deepEqual(
        all.map(([to, subject]) => [to, subject]),
        ["Welcome to Oryxa", "Start with one thing", "How is it going, Riya?"].map((subject) => [
          ...[riya.email, subject],
        ]),
      );
      assert.match(all[1]?.[2] ?? "", /\nAsk Atlas:\nhttps:\/\/app\.test\/\n/);
      assert.match(all[2]?.[2] ?? "", /\nShubham\nI make Oryxa\n/);
      // Both can be turned off, by a link that names nobody; the welcome is not one of those.
      const off =
        /\nNo more emails like this:\nhttps:\/\/app\.test\/eve\/v1\/hub\/letters\/off\?who=[\w.-]+\n$/;
      assert.deepEqual(
        all.map(([, , text]) => off.test(text)),
        [false, true, true],
      );
      assert.equal(await marks(joined.id), 3);
    });

    test("gives no hand to one who has asked something, and the note all the same", async () => {
      const riya = await person("Riya");
      await says(riya.id);
      const joined = joins(riya.id, at);
      assert.equal(await mailFor(joined, mailer(after(2 * DAY))), "nothing");
      assert.equal(await marks(joined.id), 0);
      assert.equal(await mailFor(joined, mailer(after(7 * DAY))), "sent");
      assert.equal(only()[1], "How is it going, Riya?");
    });

    test("is the only one for somebody who turned the others off, or is gone", async () => {
      const riya = await person("Riya");
      const dev = await person("Dev");
      await db.superuser(`update profile set tips_mail = false where person_id = '${riya.id}'`);
      await db.superuser(`update person set removed_at = now() where id = '${dev.id}'`);
      for (const { id } of [riya, dev])
        for (const days of [2, 7])
          assert.equal(await mailFor(joins(id, at), mailer(after(days * DAY))), "nothing");
      assert.deepEqual(sent(), []);
      assert.equal(await mailFor(joins(riya.id, at), mailer(after(HOUR))), "sent");
    });

    test("is followed by nothing in quiet hours", async () => {
      const riya = await person("Riya", { zone: "Asia/Kolkata", quiet: ["13:00", "16:00"] });
      const joined = joins(riya.id, at);
      // 14:30 there, until 16:00.
      for (const days of [2, 7])
        assert.deepEqual(
          await heldUntil(joined, mailer(after(days * DAY))),
          after(days * DAY + 90 * MINUTE),
        );
      // Somebody who has just come is there.
      assert.equal(await heldUntil(joined, mailer(after(10 * MINUTE))), null);
    });

    test("is for nobody who came by Slack, or is gone again", async () => {
      const dev = await person("Dev", { workos: false });
      const riya = await person("Riya");
      await db.superuser(`update person set removed_at = now() where id = '${riya.id}'`);
      for (const { id } of [dev, riya]) assert.equal(await mailFor(joins(id), mailer()), "nothing");
      assert.deepEqual(sent(), []);
    });
  });

  describe("what waits for a yes", () => {
    const now = new Date("2026-12-31T06:17:00Z");
    const before = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);

    test("is told of an hour later, all of it in one email", async () => {
      const riya = await person("Riya Shah", { zone: "Asia/Kolkata" });
      const mila = await agent(riya.id, "Mila", 1);
      const first = await asks(riya.id, before(60), mila);
      const second = await asks(riya.id, before(20));
      assert.deepEqual(await heldUntil(first, mailer(before(60))), now);
      assert.equal(await heldUntil(first, mailer(now)), null);
      assert.equal(await mailFor(first, mailer(now)), "sent");
      const [to, subject, text] = only();
      assert.deepEqual([to, subject], [riya.email, "Mila and Atlas need your yes"]);
      assert.match(text, /They asked you an hour ago/);
      assert.match(text, /https:\/\/app\.test\/inbox/);
      // Never what it is about, or in which chat.
      assert.doesNotMatch(ses.seen[0]?.body ?? "", /hotel|Goa/);
      assert.match(
        ses.seen[0]?.body ?? "",
        /waits-1[\s\S]*waits-main-0|waits-main-0[\s\S]*waits-1/,
      );
      assert.deepEqual(await mailed(riya.id), [true, true]);
      const later = new Date(now.getTime() + 40 * MINUTE);
      assert.equal(await mailFor(second, mailer(later)), "nothing");
      assert.equal(ses.seen.length, 1);
    });

    test("one that was answered is none, and a younger one keeps its own hour", async () => {
      const riya = await person("Riya");
      const first = await asks(riya.id, before(60));
      await asks(riya.id, before(10));
      await settle(first);
      assert.equal(await mailFor(first, mailer(now)), "nothing");
      assert.deepEqual(await mailed(riya.id), [false, false]);
      assert.deepEqual(sent(), []);
    });

    test("one that nobody answered for days sets off none, and is in none", async () => {
      // As from before the hub sent its own email, in a chat that nothing can answer any more.
      const riya = await person("Riya");
      await asks(riya.id, before(21 * 24 * 60));
      const answered = await asks(riya.id, before(60));
      await settle(answered);
      assert.equal(await mailFor(answered, mailer(now)), "nothing");
      const asked = await asks(riya.id, before(60));
      assert.equal(await mailFor(asked, mailer(now)), "sent");
      assert.match(only()[2], /It asked you an hour ago/);
      assert.deepEqual((await mailed(riya.id))[0], false);
    });

    test("an approval is told of the same, one agent once, and a removed one as the main one", async () => {
      const riya = await person("Riya");
      const mila = await agent(riya.id, "Mila", 1);
      const gone = await agent(riya.id, "Gone", 2);
      const { session } = await asks(riya.id, before(61), mila);
      await asks(riya.id, before(60), mila);
      await asks(riya.id, before(60), gone);
      await db.superuser(`update agent set removed_at = now() where id = '${gone}'`);
      const approval = { type: "approval.requested", session, data: { tool: "gmail__SEND" } };
      assert.equal(await mailFor(event(riya.id, approval, before(61)), mailer(now)), "sent");
      assert.equal(only()[1], "Mila and Atlas need your yes");
    });

    test("nobody who turned it off, or is gone, hears of it", async () => {
      const riya = await person("Riya");
      const dev = await person("Dev");
      const [hers, his] = [await asks(riya.id, before(60)), await asks(dev.id, before(60))];
      await db.superuser(`update profile set waiting_mail = false where person_id = '${riya.id}'`);
      await db.superuser(`update person set removed_at = now() where id = '${dev.id}'`);
      assert.equal(await mailFor(hers, mailer(now)), "nothing");
      assert.equal(await mailFor(his, mailer(now)), "nothing");
      assert.deepEqual([await mailed(riya.id), await mailed(dev.id)], [[false], [false]]);
      // The local stand-in under `eve dev` is nobody.
      const { org: _org, person: _person, ...nobody } = hers;
      assert.equal(await heldUntil(nobody as HubEvent, mailer(now)), null);
      assert.equal(await mailFor(nobody as HubEvent, mailer(now)), "nothing");
    });

    test("in quiet hours it waits for their end", async () => {
      const quiet: [string, string] = ["22:00", "08:00"];
      const riya = await person("Riya", { zone: "Asia/Kolkata", quiet });
      // 21:30 there.
      const at = new Date("2026-12-31T16:00:00Z");
      const asked = await asks(riya.id, at);
      const morning = new Date("2027-01-01T02:30:00Z");
      assert.deepEqual(await heldUntil(asked, mailer(at)), morning);
      // Late, as after the hub was down: the night is no better for it.
      const night = new Date(at.getTime() + 5 * HOUR);
      assert.deepEqual(await heldUntil(asked, mailer(night)), morning);
      assert.equal(await heldUntil(asked, mailer(morning)), null);
      assert.equal(await mailFor(asked, mailer(morning)), "sent");
      assert.match(only()[2], /It asked you 10 hours ago/);
    });

    test("is given back when SES does not take it", async () => {
      const riya = await person("Riya");
      const asked = await asks(riya.id, before(60));
      ses.now.refuse = true;
      await assert.rejects(mailFor(asked, mailer(now)));
      assert.deepEqual(await mailed(riya.id), [false]);
      ses.now.refuse = false;
      assert.equal(await mailFor(asked, mailer(now)), "sent");
      assert.deepEqual(await mailed(riya.id), [true]);
    });
  });

  describe("the queue that brings it", () => {
    const at = new Date("2026-12-31T05:00:00Z");
    /** One message in SQS's place, and what was done with it. */
    function queue(body: string) {
      const done: [name: string, ...seconds: number[]][] = [];
      const sqsClient = {
        async send(command: { constructor: { name: string }; input: Record<string, unknown> }) {
          const { name } = command.constructor;
          done.push([name, ...([command.input.VisibilityTimeout ?? []].flat() as number[])]);
          if (name !== "ReceiveMessageCommand") return {};
          return { Messages: [{ MessageId: "m1", ReceiptHandle: "r1", Body: body }] };
        },
      };
      const poll = (now: Date, passes = 0) => {
        // Time goes on while one event is seen to.
        let at = now.getTime() - passes;
        const clock = {
          ...mailer(),
          now: () => {
            at += passes;
            return new Date(at);
          },
        };
        return pollMailQueueOnce({
          ...{ queueUrl: "https://sqs.test/q", region: "ap-south-1", mailer: clock },
          sqsClient: sqsClient as unknown as SQSClient,
        });
      };
      return { done, poll };
    }
    const TAKEN = ["ReceiveMessageCommand"];
    /** As EventBridge wraps it. */
    const wrapped = (one: HubEvent) =>
      JSON.stringify({ id: "b1", source: "oryxa.hub", detail: one });
    const later = (minutes: number) => new Date(at.getTime() + minutes * MINUTE);

    test("one that is due is sent, and leaves the queue", async () => {
      const riya = await person("Riya");
      const { done, poll } = queue(wrapped(await asks(riya.id, at)));
      assert.equal(await poll(later(60)), 1);
      assert.equal(only()[0], riya.email);
      assert.deepEqual(done, [TAKEN, ["DeleteMessageCommand"]]);
    });

    test("one of somebody new goes back after each email but the last", async () => {
      const riya = await person("Riya");
      const { done, poll } = queue(
        wrapped(event(riya.id, { type: "person.created", data: { via: "workos" } }, at)),
      );
      const HELD = ["ChangeMessageVisibilityCommand", 43_080];
      assert.equal(await poll(later(10)), 0);
      assert.equal(only()[1], "Welcome to Oryxa");
      assert.deepEqual(done.splice(0), [TAKEN, HELD]);
      assert.equal(await poll(later(7 * 24 * 60 - 60)), 0);
      assert.deepEqual(done.splice(0), [TAKEN, ["ChangeMessageVisibilityCommand", 3600]]);
      assert.equal(await poll(later(7 * 24 * 60)), 1);
      assert.deepEqual(done, [TAKEN, ["DeleteMessageCommand"]]);
      assert.equal(ses.seen.length, 2);
    });

    test("one that is seen to as its time turns keeps what is still to come", async () => {
      const riya = await person("Riya");
      const { done, poll } = queue(
        wrapped(event(riya.id, { type: "person.created", data: { via: "workos" } }, at)),
      );
      // The hand goes in the last moment that it may, and takes until after that.
      const last = new Date(later(6 * 24 * 60).getTime() - 1);
      assert.equal(await poll(last, 5_000), 0);
      assert.equal(only()[1], "Start with one thing");
      assert.deepEqual(done, [TAKEN, ["ChangeMessageVisibilityCommand", 43_080]]);
    });

    test("one that is held goes back until then, and for no longer than SQS takes", async () => {
      const riya = await person("Riya");
      const { done, poll } = queue(wrapped(await asks(riya.id, at)));
      assert.equal(await poll(later(20)), 0);
      assert.deepEqual(done.splice(0), [TAKEN, ["ChangeMessageVisibilityCommand", 2400]]);
      // Quiet but for an hour a day: 06:00 until 05:00 the next day.
      const quiet = `quiet_start = '06:00', quiet_end = '05:00'`;
      await db.superuser(`update profile set ${quiet} where person_id = '${riya.id}'`);
      assert.equal(await poll(later(60)), 0);
      // Twelve hours from when it was taken, less the two minutes that this may have lasted.
      assert.deepEqual(done, [TAKEN, ["ChangeMessageVisibilityCommand", 43_080]]);
      assert.deepEqual(sent(), []);
    });

    test("one that fails stays, and so does one that is no event of ours", async () => {
      const riya = await person("Riya");
      const asked = await asks(riya.id, at);
      const failing = queue(wrapped(asked));
      ses.now.refuse = true;
      assert.equal(await failing.poll(later(60)), 0);
      assert.deepEqual(failing.done, [TAKEN]);
      assert.deepEqual(said.at(-1), ["mail: not sent", { id: asked.id, error: "MessageRejected" }]);
      for (const body of ["{", "{}", JSON.stringify({ detail: { ...asked, type: "x" } })]) {
        const odd = queue(body);
        assert.equal(await odd.poll(later(60)), 0);
        assert.deepEqual(odd.done, [TAKEN]);
        assert.deepEqual(said.at(-1), ["mail: malformed event", { id: "m1" }]);
      }
    });

    test("the hub reads both, until it is stopped", async () => {
      const asked = new Set<string>();
      const sqs = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          asked.add(JSON.parse(body).QueueUrl);
          res.setHeader("content-type", "application/x-amz-json-1.0");
          setTimeout(() => res.end("{}"), 20);
        });
      });
      await new Promise<void>((resolve) => sqs.listen(0, "127.0.0.1", resolve));
      const host = `http://127.0.0.1:${(sqs.address() as AddressInfo).port}`;
      process.env.AWS_ENDPOINT_URL_SQS = host;
      const urls = ["mail", "waits"].map((name) => `${host}/000000000000/${name}.fifo`);
      const pollers = startMailPollers({ urls, region: "ap-south-1" }, settings());
      for (let n = 0; n < 300 && asked.size < 2; n++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      await pollers.stop();
      delete process.env.AWS_ENDPOINT_URL_SQS;
      sqs.close();
      assert.deepEqual([...asked].sort(), urls);
    });

    test("nothing is taken while the database is away", async () => {
      const { done, poll } = queue("{}");
      const limit = (most: number) =>
        db.superuser(
          `do $$ begin
             execute format('alter database %I connection limit ${most}', current_database());
             perform pg_terminate_backend(pid) from pg_stat_activity
               where datname = current_database() and usename = 'hub_app';
           end $$`,
        );
      await limit(0);
      await assert.rejects(poll(at));
      await limit(-1);
      assert.deepEqual(done, []);
    });
  });

  test("any other event is no email", async () => {
    const riya = await person("Riya");
    const other = event(riya.id, { type: "profile.changed", data: { fields: ["name"] } });
    assert.equal(await heldUntil(other, mailer()), null);
    assert.equal(await mailFor(other, mailer()), "nothing");
  });
});
