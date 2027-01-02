// The hourly look at a person's connected apps (ORY-443): when one is due, what it reads, and up to when each
// app then counts as read. Composio and Gemini are stand-ins; a run that begins is in test/look-run.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import { APP_NAMES, type AppName } from "#lib/apps.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { completeConnect, startConnect } from "#lib/connections.ts";
import { stopJobs } from "#lib/job.ts";
import { type Facts, isDue, lookIfDue, watchApps } from "#lib/looks.ts";
import { openLink } from "#lib/mac-link.ts";
import { mainChat } from "#lib/main-chat.ts";
import { newOn } from "#lib/new-on-list.ts";
import { keepChannel } from "#lib/scheduler.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";
import { startComposioStandIn } from "./composio-stand-in.ts";
import { startGeminiStandIn } from "./gemini-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const HOUR = 60 * 60_000;
const at = new Date("2027-01-01T10:00:00.000Z");
const ago = (ms: number) => new Date(at.getTime() - ms);

test("a look is due once an hour, and not while one of these says no", () => {
  const due: Facts = {
    ...{ looks: true, paused: false, open: false, oldest: ago(HOUR), tried: undefined },
    ...{ zone: "UTC", quietStart: "22:00", quietEnd: "07:00" },
  };
  assert.equal(isDue(due, at), true);
  assert.equal(isDue({ ...due, tried: ago(HOUR) }, at), true);
  const not: Record<string, Partial<Facts>> = {
    "they turned it off": { looks: false },
    "their agent is off": { paused: true },
    "one is open, or not told yet": { open: true },
    "no app has a list": { oldest: null },
    "each was read within the hour": { oldest: ago(HOUR - 1) },
    "the last try was within the hour": { tried: ago(HOUR - 1) },
    "quiet hours": { quietStart: "09:00", quietEnd: "11:00" },
    "quiet hours where they are": { zone: "Asia/Kolkata", quietStart: "15:00", quietEnd: "16:00" },
  };
  for (const [why, one] of Object.entries(not))
    assert.equal(isDue({ ...due, ...one }, at), false, why);
});

describe("the hourly look", needsDatabase, () => {
  let db: HubDatabase;
  let dir: string;
  const cwd = process.cwd();
  let apps: Awaited<ReturnType<typeof startComposioStandIn>>;
  let gemini: Awaited<ReturnType<typeof startGeminiStandIn>>;
  let eve: ChannelStandIn;
  let ada: Person;
  let main: { id: string; session: string };
  let people = 0;
  let line: ReadableStreamDefaultReader<Uint8Array>;
  const online = (looks = true) =>
    openLink(ada, "a1".repeat(32), undefined, false, false, false, false, looks).getReader();

  before(async () => {
    db = await freshHubDatabase();
    // The local event log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "looks-"));
    process.chdir(dir);
  });
  after(async () => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
    await db.drop();
  });
  beforeEach(async () => {
    mock.method(console, "error", () => {});
    [apps, gemini] = await Promise.all([startComposioStandIn(), startGeminiStandIn()]);
    // Whatever says "matters" does.
    gemini.state.answer = ({ input, questions }) =>
      "list" in questions
        ? { list: Object.keys((questions.list as { criteria: object }).criteria)[0] }
        : {
            needs: input.includes("matters") ? 0.9 : 0.1,
            bulk: input.includes("Sale") ? 0.9 : 0.1,
          };
    ada = await personFor("org_01LOOKS", `user_looks_${++people}`);
    eve = new ChannelStandIn();
    // Sessions are unique over everyone.
    eve.begun = people * 100;
    keepChannel(eve.channel);
    main = await mainChat(ada);
    line = online();
  });
  afterEach(async () => {
    await stopJobs(ada, {});
    await line.cancel();
    await Promise.all([apps.close(), gemini.close()]);
    mock.restoreAll();
  });

  const LIST: Record<AppName, string> = {
    gmail: "GMAIL_FETCH_EMAILS",
    googlecalendar: "GOOGLECALENDAR_EVENTS_LIST",
    slack: "SLACK_SEARCH_MESSAGES",
    notion: "NOTION_SEARCH_NOTION_PAGE",
    linear: "LINEAR_LIST_LINEAR_ISSUES",
  };
  /** What an app's list answers with. */
  const list = (...things: object[]) => ({ things });
  type More = { lookedAt?: Date; watch?: object | null };
  /** Connects an app as they do. It was last read two hours ago, and was empty then, unless said otherwise. */
  async function connect(app: AppName, { lookedAt = ago(2 * HOUR), watch }: More = {}) {
    const { url } = await startConnect(ada, app, apps.settings, "https://app.test");
    await completeConnect(ada, apps.finish(url), apps.settings);
    const now = watch === undefined ? { tool: LIST[app], input: {} } : watch;
    // What a look at the same list leaves behind while that is empty.
    const { seen } = newOn(list(), { app, seen: null, lookedAt }, lookedAt);
    await db.superuser(
      `update connection set looked_at = '${lookedAt.toISOString()}',
              watch = ${now ? `'${JSON.stringify(now)}'` : "null"},
              seen = ${now ? `'{${seen}}'` : "null"}
        where person_id = '${ada.personId}' and app = '${app}'`,
    );
    apps.state.data[LIST[app]] = list();
  }
  const look = (now = at, email?: string) =>
    lookIfDue(ada, { apps: apps.settings, gemini: gemini.settings }, email, now);
  const rows = () =>
    db.superuser<{
      app: AppName;
      at: Date;
      to: Date | null;
      watch: { tool?: string } | null;
      seen: string[] | null;
    }>(
      `select app, looked_at as at, looking_to as to, watch, seen from connection
        where person_id = '${ada.personId}' order by app`,
    );
  /** Up to when each of their apps counts as read. */
  const readTo = async () =>
    Object.fromEntries((await rows()).map(({ app, at }) => [app, at.toISOString()]));
  const briefs = async () =>
    eve.sent.filter(({ options }) => options.auth?.attributes.prepares).map(({ text }) => text);
  const mail = (id: string, more: object = {}) => ({
    ...{ id, subject: `${id} matters`, from: "bob@example.com" },
    ...{ messageTimestamp: ago(HOUR / 2).toISOString(), ...more },
  });
  const gmail = (...mails: object[]) => {
    apps.state.data.GMAIL_FETCH_EMAILS = list(...mails);
  };
  const AT = at.toISOString();
  const BEFORE = ago(2 * HOUR).toISOString();

  /** As Composio lists one of an app's tools. */
  const tool = (slug: string) => ({
    ...{
      slug,
      name: slug.toLowerCase(),
      description: `What ${slug} does.`,
      tags: ["readOnlyHint"],
    },
    ...{ input_parameters: { required: [], properties: {} }, is_deprecated: false },
  });

  test("the first look picks each app's list and learns what is on it, and wakes nobody", async () => {
    apps.state.tools = {
      gmail: [tool("GMAIL_FETCH_EMAILS")],
      slack: [tool("SLACK_SEND_MESSAGE")],
    };
    gmail(mail("m1"));
    await connect("gmail", { watch: null });
    await connect("slack", { watch: null });
    await look();
    const [inGmail, inSlack] = await rows();
    assert.equal(inGmail?.watch?.tool, "GMAIL_FETCH_EMAILS");
    assert.ok(inGmail?.seen?.length);
    assert.equal(inGmail?.at.toISOString(), AT);
    // One without any such list is written down as that, and never asked again.
    assert.deepEqual(inSlack?.watch, {});
    assert.deepEqual(await briefs(), []);
    apps.calls.length = 0;
    await look(new Date(at.getTime() + HOUR));
    assert.ok(!apps.calls.some(({ path }) => path === "/api/v3.1/tools"));
    assert.equal((await readTo()).slack, inSlack?.at.toISOString());
  });

  test("when Gemini cannot pick the list, the next look does", async () => {
    apps.state.tools = { gmail: [tool("GMAIL_FETCH_EMAILS")] };
    await connect("gmail", { watch: null });
    gemini.state.failures = 9;
    await look();
    assert.deepEqual(
      (await rows()).map(({ watch, at }) => [watch, at.toISOString()]),
      [[null, BEFORE]],
    );
  });

  test("what matters begins one run, about all that the apps had", async () => {
    await connect("gmail");
    await connect("linear");
    gmail(mail("m1"), mail("m2", { subject: "Sale" }));
    apps.state.data.LINEAR_LIST_LINEAR_ISSUES = list({ id: "i1", title: "Login matters" });
    await look();
    const [brief, ...more] = await briefs();
    assert.equal(more.length, 0);
    assert.match(brief ?? "", /"app":"gmail","id":"m1".*"title":"m1 matters"/);
    assert.match(brief ?? "", /"app":"linear","id":"i1"/);
    assert.doesNotMatch(brief ?? "", /Sale/);
    assert.match(brief ?? "", /^gmail: 1 advertising/m);
    // Only once the run is over does any of it count as read.
    for (const { at, to } of await rows())
      assert.deepEqual([at.toISOString(), to?.toISOString()], [BEFORE, AT]);
  });

  test("nothing that matters, or nothing new: nobody is woken, and it counts as read", async () => {
    await connect("gmail");
    gmail(mail("m1", { subject: "Sale" }));
    await look();
    assert.deepEqual([await briefs(), await readTo()], [[], { gmail: AT }]);
    const asked = gemini.calls.length;
    assert.equal(asked, 1);
    const later = new Date(at.getTime() + HOUR);
    await look(later);
    assert.equal(gemini.calls.length, asked, "Gemini is asked about nothing twice");
    assert.deepEqual([await briefs(), await readTo()], [[], { gmail: later.toISOString() }]);
  });

  test("one app that fails, or gives no list, is asked again, and the others go on", async () => {
    await connect("gmail");
    await connect("linear");
    await connect("notion");
    gmail(mail("m1", { subject: "Sale" }));
    // An answer that is no list, and a tool that Composio refuses.
    apps.state.data.LINEAR_LIST_LINEAR_ISSUES = { said: "Try later." };
    await db.superuser(
      `update connection set watch = '{"tool":"NOTION_NO_MORE","input":{}}'
        where person_id = '${ada.personId}' and app = 'notion'`,
    );
    await look();
    assert.deepEqual(await readTo(), { gmail: AT, linear: BEFORE, notion: BEFORE });
  });

  test("Gemini down: nothing counts as read, and nobody is woken for a newsletter", async () => {
    await connect("gmail");
    gmail(mail("m1"));
    gemini.state.failures = 99;
    await look();
    assert.deepEqual([await briefs(), await readTo()], [[], { gmail: BEFORE }]);
  });

  test("after a holiday it goes back three days, and no further", async () => {
    await connect("googlecalendar", { lookedAt: ago(14 * 24 * HOUR) });
    await db.superuser(
      `update connection set watch = '{"tool":"GOOGLECALENDAR_EVENTS_LIST","input":{},"since":"updatedMin"}'
        where person_id = '${ada.personId}'`,
    );
    await look();
    // And ten minutes, for what an app lists late.
    assert.deepEqual(apps.used.at(-1)?.input, { updatedMin: "2026-12-29T09:50:00Z" });
  });

  test("nor for an app that cannot be asked since when: what is older says so itself", async () => {
    const DAY = 24 * HOUR;
    await connect("gmail", { lookedAt: ago(14 * DAY) });
    gmail(
      mail("new"),
      mail("undated", { messageTimestamp: undefined }),
      mail("old", { messageTimestamp: ago(4 * DAY).toISOString() }),
    );
    await look();
    const [brief] = await briefs();
    assert.match(brief ?? "", /"id":"new"/);
    assert.match(brief ?? "", /"id":"undated"/);
    assert.doesNotMatch(brief ?? "", /"id":"old"/);
  });

  test("an hour after the last look what is new counts, whatever day it gives itself", async () => {
    await connect("gmail");
    const known = mail("m1", { subject: "Sale" });
    gmail(known);
    await look();
    gmail(mail("old", { messageTimestamp: ago(96 * HOUR).toISOString() }), known);
    await look(new Date(at.getTime() + HOUR));
    assert.match((await briefs())[0] ?? "", /"id":"old"/);
  });

  test("one that could not be told, as their plan was used up, holds up no other", async () => {
    await connect("gmail");
    gmail(mail("m1"));
    await look();
    const told = (handed: string) =>
      db.superuser(
        `update job set state = 'done', ended_turn = 'turn_0', handed_turn = ${handed}
          where person_id = '${ada.personId}'`,
      );
    gmail(mail("m2"), mail("m1"));
    await told("null");
    await look(new Date(at.getTime() + HOUR));
    assert.equal((await briefs()).length, 1, "it is about to be told");
    await told("'tried-turn_0'");
    await look(new Date(at.getTime() + HOUR));
    assert.equal((await briefs()).length, 2);
  });

  test("what they sent themselves is no news to them", async () => {
    await connect("gmail");
    gmail(mail("m1", { from: "Ada <ada@example.com>" }));
    await look(at, "Ada@example.com");
    assert.equal(gemini.calls.length, 0);
    assert.deepEqual([await briefs(), await readTo()], [[], { gmail: AT }]);
  });

  test("what they said matters, and their job, go along to Gemini", async () => {
    await connect("gmail");
    await db.superuser(`update person set title = 'Founder' where id = '${ada.personId}'`);
    await db.superuser(
      `insert into profile (org_id, person_id, matters)
         values ('${ada.orgId}', '${ada.personId}', 'Anything from Bob')
       on conflict (person_id) do update set matters = excluded.matters`,
    );
    gmail(mail("m1"));
    await look();
    const { person } = JSON.parse(gemini.calls[0]?.body.input ?? "{}");
    assert.deepEqual(person, { job_title: "Founder", note: "Anything from Bob" });
  });

  test("once an hour, also when it could not read anything", async () => {
    await connect("gmail");
    apps.state.down = true;
    await look();
    const had = apps.calls.length;
    await look(new Date(at.getTime() + HOUR - 1));
    assert.equal(apps.calls.length, had);
    await look(new Date(at.getTime() + HOUR));
    assert.ok(apps.calls.length > had);
  });

  test("a database that gives no lease fails nobody, and is one line in the log", async () => {
    await connect("gmail");
    await db.superuser("alter table hub_lease rename to hub_lease_away");
    try {
      await look();
    } finally {
      await db.superuser("alter table hub_lease_away rename to hub_lease");
    }
    const lines = (console.error as unknown as ReturnType<typeof mock.fn>).mock.calls;
    assert.deepEqual(
      lines.map(({ arguments: line }) => line),
      [["apps not looked at", { person: ada.personId, connection: undefined, error: "error" }]],
    );
  });

  test("two lines one after the other begin one look", async () => {
    await connect("gmail");
    gmail(mail("m1"));
    await Promise.all([look(), look()]);
    assert.equal((await briefs()).length, 1);
    // Nor another while that one goes on, however late it is.
    await look(new Date(at.getTime() + 5 * HOUR));
    assert.equal((await briefs()).length, 1);
  });

  test("while the main chat is busy it waits, and looks as soon as that is free", async () => {
    await connect("gmail");
    eve.turns.set(main.session, "turn_0");
    await look();
    assert.equal(apps.used.length, 0);
    eve.turns.delete(main.session);
    await look(new Date(at.getTime() + 60_000));
    assert.equal(apps.used.length, 1);
  });

  test("who has left the team is looked at no more", async () => {
    await connect("gmail");
    await db.superuser(`update person set removed_at = now() where id = '${ada.personId}'`);
    await look();
    assert.equal(apps.used.length, 0);
    await db.superuser(`update person set removed_at = null where id = '${ada.personId}'`);
  });

  test("Gemini is asked of at most 200 things, the newest of each app first", async () => {
    for (const app of APP_NAMES) await connect(app);
    for (const app of APP_NAMES)
      apps.state.data[LIST[app]] = list(
        ...Array.from({ length: 50 }, (_, n) =>
          mail(`${app}-${n}`, { messageTimestamp: ago(n * 1000).toISOString() }),
        ),
      );
    await look();
    const asked = gemini.calls.map(({ body }) => JSON.parse(body.input).item.title as string);
    assert.equal(asked.length, 200);
    for (const app of APP_NAMES) {
      const some = asked.filter((title) => title.startsWith(`${app}-`));
      assert.deepEqual([some.length, some.includes(`${app}-39 matters`)], [40, true], app);
    }
    const [brief] = await briefs();
    assert.match(brief ?? "", /^gmail has more that is new/m);
  });

  test("the clock goes with the line, where the app there can take such a turn", async () => {
    await connect("gmail", { lookedAt: new Date(Date.now() - 2 * HOUR) });
    const keys = {
      COMPOSIO_API_KEY: apps.settings.apiKey,
      COMPOSIO_API_URL: apps.settings.apiUrl,
      GEMINI_API_KEY: gemini.settings.apiKey,
      GEMINI_API_URL: gemini.settings.apiUrl,
    };
    const had = Object.fromEntries(Object.keys(keys).map((key) => [key, process.env[key]]));
    const restore = () => {
      for (const [key, value] of Object.entries(had))
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    };
    mock.timers.enable({ apis: ["setInterval"] });
    /** A minute goes by, and what it begins is done. */
    const minute = async () => {
      mock.timers.tick(60_000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      return apps.used.length;
    };
    try {
      // Without one of the two keys there is no clock.
      Object.assign(process.env, { ...keys, GEMINI_API_KEY: "" });
      watchApps(ada);
      assert.equal(await minute(), 0);
      Object.assign(process.env, keys);
      await line.cancel();
      line = online(false);
      watchApps(ada);
      assert.equal(await minute(), 0, "an app that does not say so");
      await line.cancel();
      line = online();
      assert.equal(await minute(), 0, "the clock of the line before has ended");
      watchApps(ada);
      assert.equal(await minute(), 1);
    } finally {
      mock.timers.reset();
      restore();
    }
  });
});
