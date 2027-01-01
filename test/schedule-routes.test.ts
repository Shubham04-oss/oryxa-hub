// The page of reminders and routines: what it lists, and that it changes them by the rules their agent is held
// to. What eve itself does as one is set is in brief-turn.test.ts, on a real hub.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import { SESSION_COOKIE, sessions, type WorkosSettings } from "#lib/auth.ts";
import { type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { hubHandlers } from "#lib/hub-routes.ts";
import { openLink } from "#lib/mac-link.ts";
import { expressionOf } from "#lib/schedule-rules.ts";
import { contextFor, hubScheduleProvider } from "#lib/scheduler.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { SchedulerStandIn } from "./scheduler-stand-in.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";
const MAC = "a1".repeat(32);

type Timed = {
  id: string;
  kind: string;
  text: string;
  agent: string;
  conversationId: string | null;
  at?: string;
  cron?: string;
  days: string;
  time: string;
  next: string | null;
  on: boolean;
  skipped?: string;
};
type Answer = {
  ok?: boolean;
  code?: string;
  clock?: boolean;
  timeZone?: string;
  schedules?: Timed[];
  schedule?: Timed;
};
type Person = Awaited<ReturnType<Awaited<ReturnType<typeof theHub>>["signedIn"]>>;

/** EventBridge Scheduler, as the AWS SDK calls it: the stand-in that knows its rules, over HTTP. */
async function startAws(standIn: SchedulerStandIn): Promise<{ server: Server; url: string }> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { pathname, searchParams } = new URL(request.url ?? "", "http://aws");
    const Name = pathname.split("/").at(-1);
    const more = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const what = { POST: "Create", PUT: "Update", DELETE: "Delete" }[request.method ?? ""];
    const input = { GroupName: searchParams.get("groupName") ?? undefined, ...more, Name };
    const command = { constructor: { name: `${what}ScheduleCommand` }, input };
    const { status, body } = await standIn.schedulerClient.send(command as never).then(
      (body: object) => ({ status: 200, body }),
      (error: Error & { $metadata: { httpStatusCode: number } }) => ({
        status: error.$metadata.httpStatusCode,
        body: { __type: error.name, Message: error.message },
      }),
    );
    const type = "__type" in body ? { "x-amzn-errortype": String(body.__type) } : {};
    response.writeHead(status, { "content-type": "application/json", ...type });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function theHub() {
  const db = await freshHubDatabase();
  const standIn = await startWorkosStandIn({ quiet: true });
  const settings: WorkosSettings = {
    clientId: CLIENT_ID,
    apiKey: API_KEY,
    apiUrl: standIn.url,
    sessionSecret: "a test secret that is long enough to use",
    webOrigin: WEB,
    signUpAllow: ["example.com"],
  };
  const hub = hubHandlers(settings);
  /** What the page had the agent's tool do, and as whom. */
  const asked: { input: Record<string, string>; auth: { attributes: object } }[] = [];
  /** The tool as eve runs it: its schedule is made by the hub's own provider, in eve's envelope. */
  const invokeTool = async (
    name: string,
    input: Record<string, string>,
    { auth }: { auth: { attributes: Record<string, string> } },
  ) => {
    assert.equal(name, "schedules");
    asked.push({ input, auth });
    const { kind = "", text } = input;
    const { agent_id: agent, mac_seat: app = "claude", org_id: orgId, person_id } = auth.attributes;
    const [person] = await db.superuser<{ zone: string }>(
      `select time_zone as zone from person where id = '${person_id}'`,
    );
    const expression = expressionOf(input, person?.zone ?? null);
    assert.ok(expression);
    const mine = { orgId, personId: person_id, text, agent };
    const payload =
      kind === "task"
        ? { envelope: { payload: { ...mine, app } }, input: { text, agent, app } }
        : { envelope: { payload: mine }, input: { text } };
    const { name: id } = await hubScheduleProvider.create(
      contextFor({ collection: kind, namespace: `user:${person_id}` }),
      { name: `${kind}--${randomUUID()}`, expression, payload },
    );
    return { outcome: "completed", output: { status: "on", one: { id } } };
  };
  const eve = { invokeTool };

  const lines: { cancel(): Promise<void> }[] = [];
  async function signedIn(workosOrg: string, user: string) {
    const call = async (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      id = "",
      body?: object,
      more: Record<string, string> = {},
    ) => {
      const [route, params] = (
        {
          GET: ["schedules", {}],
          POST: ["addSchedule", {}],
          PATCH: ["changeSchedule", { id }],
          DELETE: ["removeSchedule", { id }],
        } as const
      )[method];
      // Anew each time, as the clock here moves on.
      const at = await standIn.sign({ sub: user, org_id: workosOrg, sid: `session_${user}` });
      const sealed = await sessions(settings).cookies.seal("session", {
        ...{ at, rt: "rt_unused", em: "x@example.com" },
      });
      const headers = {
        ...{ cookie: `${SESSION_COOKIE}=${sealed}`, origin: WEB, "x-oryxa-mac": MAC, ...more },
      };
      const response = await hub[route](
        new Request(`http://127.0.0.1:3000/eve/v1/hub/schedules/${id}`, {
          ...{ method, headers, body: body && JSON.stringify(body) },
        }),
        { params, waitUntil: () => {}, ...(eve as never as { invokeTool: never }) },
      );
      return { status: response.status, body: (await response.json()) as Answer };
    };
    assert.equal((await call("GET")).status, 200);
    const [row] = await db.superuser<{ org: string; person: string; main: string }>(
      `select i.org_id as org, i.person_id as person, a.id as main
         from identity i join agent a on a.person_id = i.person_id where i.subject = '${user}'`,
    );
    assert.ok(row);
    // Their Mac app is on the line, whose page this is.
    const line = openLink({ orgId: row.org, personId: row.person }, MAC).getReader();
    await line.read();
    lines.push(line);
    return {
      ...row,
      call,
      /** The answer when it worked. */
      async done(method: "POST" | "PATCH", body: object, id?: string, more = {}): Promise<Timed> {
        const { status, body: answer } = await call(method, id, body, more);
        assert.equal(status, 200, answer.code);
        assert.ok(answer.schedule);
        return answer.schedule;
      },
      async refusal(...asked: Parameters<typeof call>) {
        const { status, body } = await call(...asked);
        return `${status} ${body.code}`;
      },
      async list() {
        const { schedules } = (await call("GET")).body;
        assert.ok(schedules);
        return schedules;
      },
    };
  }
  const close = async () => {
    await Promise.all(lines.map((line) => line.cancel()));
    await standIn.close();
    await db.drop();
  };
  return { db, eve, asked, signedIn, close };
}

describe("the page of reminders and routines", needsDatabase, () => {
  let hub: Awaited<ReturnType<typeof theHub>>;
  let db: HubDatabase;
  let aws: SchedulerStandIn;
  let server: Server;
  let dir: string;
  let ada: Person;
  const env = { ...process.env };
  const cwd = process.cwd();
  /** 12:47 on a Thursday in Kolkata. */
  const itIs = (now: string) => mock.timers.setTime(Date.parse(now));

  before(async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T07:17:00Z") });
    hub = await theHub();
    db = hub.db;
    dir = mkdtempSync(join(tmpdir(), "schedule-routes-"));
    process.chdir(dir);
    aws = new SchedulerStandIn();
    const started = await startAws(aws);
    server = started.server;
    Object.assign(process.env, {
      AWS_ENDPOINT_URL_SCHEDULER: started.url,
      AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "not-a-real-secret",
    });
  });
  after(async () => {
    mock.timers.reset();
    process.chdir(cwd);
    process.env = env;
    server?.closeAllConnections();
    server?.close();
    await hub?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let people = 0;
  beforeEach(async () => {
    Object.assign(process.env, {
      HUB_SCHEDULER_GROUP: aws.settings.groupName,
      HUB_SCHEDULER_QUEUE_ARN: aws.settings.queueArn,
      HUB_SCHEDULER_QUEUE_URL: aws.settings.queueUrl,
      HUB_SCHEDULER_ROLE_ARN: aws.settings.roleArn,
    });
    itIs("2026-12-31T07:17:00Z");
    ada = await hub.signedIn(`org_01TIMES${++people}`, `user_ada${people}`);
    await place(ada, "Asia/Kolkata");
    published();
    hub.asked.length = 0;
  });
  const invokeTool = () => hub.eve.invokeTool;
  let usual: ReturnType<typeof invokeTool>;
  before(() => {
    usual = invokeTool();
  });
  afterEach(() => {
    hub.eve.invokeTool = usual;
  });

  const place = (who: Person, zone: string) =>
    db.superuser(`update person set time_zone = '${zone}' where id = '${who.person}'`);
  const quiet = (from: string, to: string) =>
    db.superuser(
      `update profile set quiet_start = '${from}', quiet_end = '${to}' where person_id = '${ada.person}'`,
    );
  async function specialist(who: Person, name: string) {
    const [row] = await db.superuser<{ id: string }>(
      `insert into agent (org_id, person_id, kind, name)
       values ('${who.org}', '${who.person}', 'specialist', '${name}') returning id`,
    );
    return row?.id as string;
  }
  /** What was published since the last look, but for what signing in does. */
  function published(): [string, object][] {
    let lines: string[] = [];
    try {
      lines = readFileSync(LOCAL_LOG, "utf8").trim().split("\n");
      rmSync(LOCAL_LOG);
    } catch {}
    return lines
      .map((line) => JSON.parse(line) as HubEvent)
      .filter(({ type }) => type.startsWith("schedule."))
      .map(({ type, data }) => [type, data]);
  }
  const clockOf = ({ id }: Timed) => aws.schedules.get(`${aws.settings.groupName}:s-${id}`);
  /** The brief, as its own tool sets it. */
  async function brief(cron = "0 8 * * 1,2,3,4,5", focus = "mail from clients") {
    const expression = JSON.stringify({ type: "cron", cron, timezone: "Asia/Kolkata" });
    const payload = JSON.stringify({ envelope: { payload: { focus } }, input: { focus } });
    const [row] = await db.superuser<{ id: string }>(
      `insert into schedule (org_id, person_id, collection, namespace, name, expression, expression_json,
                             time_zone, payload, creator, clock_name)
       values ('${ada.org}', '${ada.person}', 'brief', 'n', 'morning-brief', '${cron}', '${expression}',
               'Asia/Kolkata', '${payload}', '{}', 's-${randomUUID()}') returning id`,
    );
    return row?.id as string;
  }
  const call = { kind: "reminder", text: "Call Priya about the lease", at: "2026-12-31T17:00" };
  const invoices = { kind: "task", text: "Look for invoices that nobody paid" };

  test("lists what may still come, in words and by the clocks where they are", async () => {
    assert.deepEqual((await ada.call("GET")).body, {
      ...{ clock: true, timeZone: "Asia/Kolkata", schedules: [] },
    });
    const mila = await specialist(ada, "Mila");
    const today = await ada.done("POST", call);
    const plants = await ada.done("POST", {
      ...call,
      text: "Water the plants",
      at: undefined,
      cron: "0 10 * * 0",
    });
    const unpaid = await ada.done("POST", { ...invoices, agent: mila, cron: "0 10 * * 1-5" });
    const id = await brief();
    assert.deepEqual(today, {
      ...{ id: today.id, kind: "reminder", text: "Call Priya about the lease", agent: ada.main },
      ...{ conversationId: null, at: "2026-12-31T17:00", days: "Today", time: "17:00" },
      ...{ next: "2026-12-31T11:30:00.000Z", on: true },
    });
    assert.deepEqual(
      (await ada.list()).map(({ kind, text, agent, days, time, next }) => [
        ...[kind, text, agent, `${days} ${time}`, next],
      ]),
      [
        ["reminder", today.text, ada.main, "Today 17:00", today.next],
        ["reminder", plants.text, ada.main, "Every Sunday 10:00", "2027-01-03T04:30:00.000Z"],
        ["task", unpaid.text, mila, "Weekdays 10:00", "2027-01-01T04:30:00.000Z"],
        ["brief", "mail from clients", ada.main, "Weekdays 08:00", "2027-01-01T02:30:00.000Z"],
      ],
    );

    // Switched off it is still there, and comes never. A removed agent's are the main one's.
    await ada.done("PATCH", { on: false }, unpaid.id);
    await db.superuser(`update agent set removed_at = now() where id = '${mila}'`);
    const off = (await ada.list()).find((one) => one.id === unpaid.id);
    assert.partialDeepStrictEqual(off, { on: false, next: null, time: "10:00", agent: ada.main });

    // Its own chat, once it has one: the newest, and never the main chat.
    const came = async (schedule: string, session: string, days: number, more = "false") => {
      const chat = randomUUID();
      await db.superuser(
        `insert into conversation (org_id, person_id, id, session_id, title, main)
         values ('${ada.org}', '${ada.person}', '${chat}', '${session}', 'x', ${more})`,
      );
      await db.superuser(
        `insert into schedule_occurrence
           (schedule_id, execution_id, org_id, person_id, scheduled_at, status, session_id)
         values ('${schedule}', '${session}', '${ada.org}', '${ada.person}',
                 now() - interval '${days} days', 'dispatched', '${session}')`,
      );
      return chat;
    };
    await came(id, "ses_old", 2);
    const newest = await came(id, "ses_new", 1);
    await came(plants.id, "ses_main", 1, "true");
    const chats = (await ada.list()).map(({ conversationId }) => conversationId);
    assert.deepEqual(chats, [null, null, null, newest]);

    // One that waits for their Mac is not over. One that has come is, and so is one that never will.
    itIs("2026-12-31T12:00:00Z");
    assert.partialDeepStrictEqual((await ada.list())[0], { id: today.id, days: "Today", on: true });
    await db.superuser(`update schedule set state = 'inactive' where id = '${today.id}'`);
    assert.equal((await ada.list()).length, 3);
    await db.superuser(`update schedule set state = 'completed' where id = '${today.id}'`);
    assert.equal((await ada.list()).length, 3);
    assert.equal(await ada.refusal("PATCH", today.id, { on: true }), "404 schedule_not_found");
  });

  test("one that would be skipped says why, and quiet hours leave it no next time", async () => {
    const mila = await specialist(ada, "Mila");
    const early = await ada.done("POST", { ...invoices, cron: "0 7 * * *" });
    const both = await ada.done("POST", { ...invoices, cron: "0 7,13 * * *" });
    const once = await ada.done("POST", { ...invoices, at: "2027-01-01T07:00" });
    const hers = await ada.done("POST", { ...invoices, cron: "0 12 * * *", agent: mila });
    const words = await ada.done("POST", { ...call, at: undefined, cron: "0 7 * * *" });
    const own = await brief("0 7 * * 1,2,3,4,5");
    const all = async () =>
      new Map(
        (await ada.list()).map(({ id, time, next, on, skipped }) => [
          id,
          { time, next, on, ...(skipped && { skipped }) },
        ]),
      );
    const [seven, noon] = ["2027-01-01T01:30:00.000Z", "2027-01-01T06:30:00.000Z"];
    const comes = { time: "07:00", next: seven, on: true };
    const before = await all();
    for (const id of [early.id, once.id, words.id, own]) assert.deepEqual(before.get(id), comes);

    await quiet("22:00", "08:00");
    await db.superuser(`update agent set paused_at = now() where id = '${mila}'`);
    const skipped = { ...comes, next: null, skipped: "quiet" };
    assert.deepEqual(
      [...(await all())],
      [
        [early.id, skipped],
        // At the other of its times it does come.
        [both.id, { time: "13:00", next: "2026-12-31T07:30:00.000Z", on: true }],
        [once.id, skipped],
        // The page knows by itself when she is on again.
        [hers.id, { time: "12:00", next: noon, on: true, skipped: "off" }],
        [words.id, comes],
        [own, skipped],
      ],
    );
    // With the main one off, what is hers waits for her alone.
    await db.superuser(`update agent set paused_at = null where id = '${mila}'`);
    await db.superuser(`update agent set paused_at = now() where id = '${ada.main}'`);
    await quiet("00:00", "01:00");
    const why = [...(await all()).values()].map(({ skipped = "" }) => skipped);
    assert.deepEqual(why, ["off", "off", "off", "", "", "off"]);
  });

  test("what runs on their Mac is set from there alone, and anywhere else only switched off", async () => {
    const away = { "x-oryxa-mac": "b2".repeat(32) };
    const task = { kind: "task", text: "Sort my notes", cron: "0 11 * * *" };
    const no = "409 mac_not_connected";
    assert.equal(await ada.refusal("POST", "", task, away), no);
    const { id } = await ada.done("POST", task);
    for (const change of [
      { text: "Send them" },
      { cron: "0 12 * * *" },
      { on: true },
      { agent: ada.main },
    ])
      assert.equal(await ada.refusal("PATCH", id, change, away), no, JSON.stringify(change));
    assert.equal((await ada.done("PATCH", { on: false }, id, away)).on, false);
    assert.equal(await ada.refusal("PATCH", id, { on: true }, away), no);
    // A reminder only says their own words to them.
    const tea = await ada.done("POST", { ...task, kind: "reminder", text: "Tea" }, "", away);
    assert.equal((await ada.done("PATCH", { text: "Green tea" }, tea.id, away)).text, "Green tea");
  });

  test("sets one by their agent's tool, for the agent and the plan that they picked", async () => {
    const mila = await specialist(ada, "Mila");
    const { asked } = hub;
    const set = await ada.done(
      ...[
        "POST" as const,
        { ...invoices, text: " Look \n for   it ", agent: mila, cron: "0 16 * * 5" },
      ],
      ...(["", { "x-oryxa-seat": "codex" }] as const),
    );
    assert.deepEqual([set.days, set.time, set.text], ["Every Friday", "16:00", "Look for it"]);
    assert.deepEqual(asked.pop(), {
      input: { action: "set", kind: "task", text: "Look for it", cron: "0 16 * * 5" },
      auth: {
        ...{ principalType: "user", principalId: ada.person, authenticator: "workos" },
        attributes: {
          ...{ org_id: ada.org, person_id: ada.person, role: "owner" },
          ...{ agent_id: mila, mac_seat: "codex" },
        },
      },
    });
    assert.deepEqual(published(), [["schedule.created", { schedule: set.id, collection: "task" }]]);
    // Without one it is their Claude, by the tool's own rule. No app steps in for one that is not offered.
    await ada.done("POST", { ...invoices, cron: "0 9 * * *" });
    assert.doesNotMatch(JSON.stringify(asked.at(-1)), /mac_seat/);
    for (const seat of ["opencode", "cloud", ""]) {
      const no = await ada.refusal("POST", "", invoices, { "x-oryxa-seat": seat });
      assert.equal(no, "409 app_not_offered");
    }
    // The main one is named too, or it could not change its own later.
    assert.partialDeepStrictEqual(asked.at(-1)?.auth.attributes, { agent_id: ada.main });
    // A moment, wherever the page is, is the time that the clocks show where they are.
    const { at, days } = await ada.done("POST", { ...call, at: "2027-01-01T03:30:00.000Z" });
    assert.deepEqual([at, days], ["2027-01-01T09:00", "Tomorrow"]);
  });

  test("refuses what the tool would, by a code for each, and nothing is set", async () => {
    await quiet("22:00", "08:00");
    const daily = { ...invoices, cron: "0 9 * * *" };
    for (const [body, refusal] of [
      [{ ...call, at: "2026-12-31T12:47" }, "409 in_the_past"],
      [{ ...call, at: "2026-12-31T07:17:00Z" }, "409 in_the_past"],
      [{ ...call, at: undefined, cron: "0,30 9 * * *" }, "409 too_often"],
      [{ ...call, at: undefined, cron: "*/5 * * * *" }, "409 too_often"],
      [{ ...daily, cron: "0 9-13 * * *" }, "409 too_often"],
      [{ ...daily, cron: "0 7 * * *" }, "409 in_quiet_hours"],
      [{ ...daily, cron: "0 9,22 * * *" }, "409 in_quiet_hours"],
      [{ ...daily, cron: "0 9 30 2 *" }, "400 invalid_schedule"],
      [{ ...daily, cron: "0 25 * * *" }, "400 invalid_schedule"],
      [{ ...daily, cron: "0 9 1 * 1" }, "400 invalid_schedule"],
      [{ ...daily, cron: "at nine" }, "400 invalid_schedule"],
      [{ ...call, at: "2027-02-30T09:00" }, "400 invalid_schedule"],
      [{ ...call, at: "tomorrow" }, "400 invalid_schedule"],
      [{ ...call, cron: "0 9 * * *" }, "400 invalid_schedule"],
      [{ ...call, at: undefined }, "400 invalid_schedule"],
      [{ ...call, text: " \n " }, "400 invalid_schedule"],
      [{ ...call, text: "x".repeat(1001) }, "400 invalid_schedule"],
      [{ ...call, kind: "brief" }, "400 invalid_schedule"],
      [{ ...call, person: randomUUID() }, "400 invalid_schedule"],
      [{ ...daily, agent: "mila" }, "400 invalid_schedule"],
      [{ ...daily, agent: randomUUID() }, "404 agent_not_found"],
    ] as const)
      assert.equal(await ada.refusal("POST", "", body), refusal, JSON.stringify(body));
    await db.superuser(`update person set time_zone = null where id = '${ada.person}'`);
    assert.equal(await ada.refusal("POST", "", call), "409 no_time_zone");
    assert.equal((await ada.call("GET")).body.timeZone, "");
    assert.deepEqual([hub.asked, await ada.list(), published()], [[], [], []]);
    // It may come in them as a reminder, without a notification.
    await place(ada, "Asia/Kolkata");
    await ada.done("POST", { ...call, at: "2026-12-31T23:00" });
  });

  test("twenty are on at once and ten of them tasks: one that is off makes room, and needs it again", async () => {
    const daily = { ...call, at: undefined, cron: "0 9 * * *" };
    const tasks: Timed[] = [];
    for (let n = 0; n < 10; n++) tasks.push(await ada.done("POST", { ...daily, kind: "task" }));
    assert.equal(await ada.refusal("POST", "", { ...daily, kind: "task" }), "409 too_many");
    const [first] = tasks as [Timed];
    await ada.done("PATCH", { on: false }, first.id);
    await ada.done("POST", { ...daily, kind: "task" });
    assert.equal(await ada.refusal("PATCH", first.id, { on: true }), "409 too_many");
    const reminders: Timed[] = [];
    for (let n = 0; n < 10; n++) reminders.push(await ada.done("POST", daily));
    assert.equal(await ada.refusal("POST", "", daily), "409 too_many");
    // Two switched on at once find one place.
    const [one, other] = reminders as [Timed, Timed];
    await ada.done("PATCH", { on: false }, one.id);
    await ada.done("PATCH", { on: false }, other.id);
    await ada.done("POST", daily);
    const both = [one, other].map(({ id }) => ada.call("PATCH", id, { on: true }));
    const codes = (await Promise.all(both)).map(({ status }) => status);
    assert.deepEqual(codes.sort(), [200, 409]);
    // What is on may still change, and the brief is none of them.
    await ada.done("PATCH", { text: "Call Dev" }, tasks[1]?.id);
    const id = await brief();
    await ada.done("PATCH", { on: false }, id);
    await ada.done("PATCH", { on: true }, id);

    // The tool counts again as it sets one: another took the last place while it was asked.
    await ada.call("DELETE", other.id);
    await ada.call("DELETE", one.id);
    hub.eve.invokeTool = async (...given) => {
      hub.eve.invokeTool = usual;
      await ada.done("POST", daily);
      assert.equal(given[1].kind, "reminder");
      return { outcome: "completed", output: { status: "refused", reason: "20 are on" } } as never;
    };
    assert.equal(await ada.refusal("POST", "", daily), "409 too_many");
    // And where nothing says why, they are told to try again.
    await ada.call("DELETE", (await ada.list())[1]?.id);
    hub.eve.invokeTool = async () => ({ outcome: "failed", error: {} }) as never;
    assert.equal(await ada.refusal("POST", "", daily), "503 schedule_unavailable");
  });

  test("changes the words, the agent and the time, and only a change is an event", async () => {
    const [mila, juno] = [await specialist(ada, "Mila"), await specialist(ada, "Juno")];
    const { id } = await ada.done("POST", { ...invoices, agent: mila, cron: "0 10 * * 1-5" });
    published();
    const changed = ["schedule.changed", { schedule: id, collection: "task" }];
    const change = { text: "Look  for bills", agent: juno, cron: "0 16 * * 5" };
    const now = await ada.done("PATCH", change, id);
    assert.partialDeepStrictEqual(now, {
      text: "Look for bills",
      agent: juno,
      days: "Every Friday",
    });
    assert.deepEqual(published(), [changed]);
    // In both places that eve keeps: what a run goes by, and what their agent is told.
    const kept = async () =>
      (
        await db.superuser<{ payload: Record<"envelope" | "input", object> }>(
          `select payload from schedule where id = '${id}'`,
        )
      )[0]?.payload;
    const said = { text: "Look for bills", agent: juno, app: "claude" };
    assert.deepEqual(await kept(), {
      envelope: { payload: { ...said, orgId: ada.org, personId: ada.person } },
      input: said,
    });
    assert.equal(clockOf(now)?.ScheduleExpression, "cron(0 16 ? * 6 *)");
    assert.doesNotMatch(JSON.stringify(clockOf(now)), /bills/);

    // All of it again, as an editor saves it: nothing changed.
    await ada.done("PATCH", { ...change, on: true }, id);
    assert.deepEqual(published(), []);
    // While it is off it can be changed, and stays off; its clock too.
    await ada.done("PATCH", { on: false }, id);
    const off = await ada.done("PATCH", { at: "2027-01-04T09:00" }, id);
    assert.deepEqual([off.days, off.next, off.cron], ["Monday 4 January", null, undefined]);
    assert.equal(clockOf(now)?.State, "DISABLED");
    assert.deepEqual(published(), [changed, changed]);
    const on = await ada.done("PATCH", { on: true, text: "Look for receipts" }, id);
    assert.deepEqual([on.on, on.next], [true, "2027-01-04T03:30:00.000Z"]);
    assert.deepEqual(
      [
        clockOf(on)?.State,
        clockOf(on)?.ScheduleExpression,
        clockOf(on)?.ScheduleExpressionTimezone,
      ],
      ["ENABLED", "at(2027-01-04T09:00:00)", "Asia/Kolkata"],
    );
    published();

    for (const [body, refusal] of [
      [{}, "400 invalid_schedule"],
      [{ on: "yes" }, "400 invalid_schedule"],
      [{ text: "" }, "400 invalid_schedule"],
      [{ kind: "reminder" }, "400 invalid_schedule"],
      [{ at: "2027-01-05T09:00", cron: "0 9 * * *" }, "400 invalid_schedule"],
      [{ at: "2026-12-31T09:00", text: "Not kept" }, "409 in_the_past"],
      [{ cron: "0 * * * *" }, "409 too_often"],
      [{ agent: randomUUID() }, "404 agent_not_found"],
    ] as const)
      assert.equal(await ada.refusal("PATCH", id, body), refusal, JSON.stringify(body));
    assert.deepEqual([await ada.list(), published()], [[on], []]);

    // What is said only is nobody's work.
    const reminder = await ada.done("POST", call);
    assert.equal(await ada.refusal("PATCH", reminder.id, { agent: mila }), "400 invalid_schedule");
    await ada.done("PATCH", { agent: ada.main, text: "Call Dev" }, reminder.id);

    // Gone for good, its clock too.
    published();
    assert.deepEqual((await ada.call("DELETE", id)).body, { ok: true });
    assert.deepEqual(published(), [["schedule.removed", { schedule: id, collection: "task" }]]);
    assert.equal(clockOf(on), undefined);
    assert.equal(await ada.refusal("DELETE", id), "404 schedule_not_found");
    assert.equal(
      await ada.refusal("PATCH", "morning-brief", { on: true }),
      "404 schedule_not_found",
    );
  });

  test("one that is off is checked again as it is switched on: its hour may be quiet by now, or over", async () => {
    const task = await ada.done("POST", { ...invoices, cron: "0 21 * * *" });
    const once = await ada.done("POST", call);
    await ada.done("PATCH", { on: false }, task.id);
    await ada.done("PATCH", { on: false }, once.id);
    await quiet("20:00", "08:00");
    assert.equal(await ada.refusal("PATCH", task.id, { on: true }), "409 in_quiet_hours");
    // Its words may change without a new time, though it would be skipped then.
    await ada.done("PATCH", { text: "Look for bills" }, task.id);
    assert.equal((await ada.done("PATCH", { on: true, cron: "0 19 * * *" }, task.id)).on, true);
    itIs("2026-12-31T11:30:30Z");
    assert.deepEqual(
      (await ada.list()).map(({ id }) => id),
      [task.id],
    );
    assert.equal(await ada.refusal("PATCH", once.id, { on: true }), "404 schedule_not_found");
  });

  test("one that is removed while it is changed leaves no clock that runs on", async (t) => {
    t.mock.method(console, "error", () => {});
    for (let n = 0; n < 12; n++) {
      const one = await ada.done("POST", { ...call, at: undefined, cron: "0 9 * * *" });
      const change = ada.call("PATCH", one.id, { cron: "0 10 * * *", text: `Call ${n}` });
      const remove = ada.call("DELETE", one.id);
      assert.equal((await remove).status, 200);
      await change;
      assert.equal(clockOf(one), undefined, `round ${n}`);
    }
    assert.deepEqual(await ada.list(), []);
  });

  test("the brief is switched, moved and told what to look at, by its own rules", async () => {
    const id = await brief();
    const off = await ada.done("PATCH", { on: false }, id);
    assert.deepEqual([off.on, off.next, off.days], [false, null, "Weekdays"]);
    const on = await ada.done("PATCH", { on: true, cron: "30 09 * * 1-3", text: "Invoices" }, id);
    // As its own tool writes it, or Today would not know when it comes.
    assert.deepEqual([on.cron, on.time, on.text], ["30 9 * * 1,2,3", "09:30", "Invoices"]);
    assert.equal((await ada.done("PATCH", { cron: "0 9 * * 0-6" }, id)).cron, "0 9 * * *");
    assert.equal((await ada.done("PATCH", { text: "" }, id)).text, "");
    await quiet("22:00", "08:00");
    for (const [body, refusal] of [
      [{ cron: "0 7 * * *" }, "409 in_quiet_hours"],
      [{ cron: "0 9,17 * * *" }, "400 invalid_schedule"],
      [{ cron: "0 9 1 * *" }, "400 invalid_schedule"],
      [{ cron: "0 9 * * 8" }, "400 invalid_schedule"],
      [{ at: "2027-01-01T09:00" }, "400 invalid_schedule"],
      [{ agent: await specialist(ada, "Mila") }, "400 invalid_schedule"],
    ] as const)
      assert.equal(await ada.refusal("PATCH", id, body), refusal, JSON.stringify(body));
    published();
    assert.equal((await ada.call("DELETE", id)).status, 200);
    assert.deepEqual(published(), [["schedule.removed", { schedule: id, collection: "brief" }]]);
    assert.deepEqual(await ada.list(), []);
  });

  test("nobody sees, changes or gives work to what is somebody else's, in their organization either", async () => {
    const grace = await hub.signedIn(`org_01TIMES${people}`, `user_grace${people}`);
    await place(grace, "Asia/Kolkata");
    const { id } = await grace.done("POST", call);
    const hers = await specialist(grace, "Hers");
    published();
    assert.deepEqual(await ada.list(), []);
    for (const body of [{ on: false }, { text: "Mine" }])
      assert.equal(await ada.refusal("PATCH", id, body), "404 schedule_not_found");
    assert.equal(await ada.refusal("DELETE", id), "404 schedule_not_found");
    const task = { ...invoices, cron: "0 9 * * *" };
    assert.equal(await ada.refusal("POST", "", { ...task, agent: hers }), "404 agent_not_found");
    const mine = await ada.done("POST", task);
    assert.equal(await ada.refusal("PATCH", mine.id, { agent: hers }), "404 agent_not_found");
    assert.partialDeepStrictEqual(await grace.list(), [{ id, on: true, text: call.text }]);
  });

  test("while the clock is off they are still listed, and nothing changes", async () => {
    const { id } = await ada.done("POST", call);
    published();
    for (const name of ["GROUP", "QUEUE_ARN", "QUEUE_URL", "ROLE_ARN"])
      delete process.env[`HUB_SCHEDULER_${name}`];
    const { body } = await ada.call("GET");
    assert.deepEqual([body.clock, body.schedules?.length], [false, 1]);
    assert.equal(await ada.refusal("POST", "", call), "409 clock_off");
    assert.equal(await ada.refusal("PATCH", id, { on: false }), "409 clock_off");
    assert.equal(await ada.refusal("DELETE", id), "409 clock_off");
    assert.deepEqual(published(), []);
  });

  test("one whose clock could not be reached stays as it was, and says so", async (t) => {
    const { id } = await ada.done("POST", call);
    published();
    const logged = t.mock.method(console, "error", () => {});
    // One that is gone there can go here too; any other refusal keeps it.
    t.mock.method(aws.schedulerClient, "send", async () => {
      throw Object.assign(new Error("no"), {
        ...{ name: "ValidationException", $metadata: { httpStatusCode: 400 } },
      });
    });
    assert.equal(await ada.refusal("PATCH", id, { on: false }), "503 schedule_unavailable");
    assert.equal(await ada.refusal("PATCH", id, { text: "x" }), "503 schedule_unavailable");
    assert.equal(await ada.refusal("DELETE", id), "503 schedule_unavailable");
    assert.partialDeepStrictEqual(await ada.list(), [{ id, on: true, text: call.text }]);
    assert.deepEqual(published(), []);
    const first = logged.mock.calls[0]?.arguments;
    assert.deepEqual(first, ["schedule not changed", { id, error: "ValidationException" }]);
  });
});
