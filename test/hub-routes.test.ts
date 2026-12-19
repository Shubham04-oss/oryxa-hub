import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { SESSION_COOKIE, sessions, type WorkosSettings } from "#lib/auth.ts";
import { eventId, type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { hubHandlers } from "#lib/hub-routes.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

const WEB = "https://app.test";

type Agent = {
  id: string;
  kind: string;
  name: string;
  job: string;
  instructions: string;
  permission: string;
  runMode: string;
  state: string;
};
/** Every field any data route answers with. */
type Answer = {
  ok?: boolean;
  code?: string;
  displayName?: string | null;
  inboxCount?: number;
  agentState?: string;
  agents?: Agent[];
  agent?: Agent;
  laptopPaired?: boolean;
  profile?: { name: string; timeZone: string; workStart: string; workEnd: string };
};

type Hub = ReturnType<typeof hubHandlers>;

/** The channel's route table (agent/channels/hub.ts), as `METHOD path` with `:id` for the agent. */
function handlerFor(hub: Hub, method: string, path: string) {
  const [first, id] = path.split("/");
  const routes: Record<string, keyof Hub> = {
    "GET frame": "frame",
    "GET agents": "agents",
    "GET agents/:id": "agent",
    "PATCH agents/:id": "changeAgent",
    "DELETE agents/:id": "removeAgent",
    "GET profile": "profile",
    "PUT profile": "saveProfile",
  };
  const name = routes[`${method} ${id === undefined ? first : `${first}/:id`}`];
  assert.ok(name, `${method} ${path}`);
  // eve hands a handler its path parameters percent-decoded.
  const params: Record<string, string> = id === undefined ? {} : { id: decodeURIComponent(id) };
  return { handler: hub[name], params };
}

describe("the data behind the web app's pages", needsDatabase, () => {
  let db: HubDatabase;
  let standIn: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let settings: WorkosSettings;
  let hub: Hub;
  let dir: string;

  before(async () => {
    db = await freshHubDatabase();
    standIn = await startWorkosStandIn({ quiet: true });
    settings = {
      clientId: CLIENT_ID,
      apiKey: API_KEY,
      apiUrl: standIn.url,
      sessionSecret: "a test secret that is long enough to use",
      webOrigin: WEB,
      signUpAllow: ["example.com"],
    };
    hub = hubHandlers(settings);
    // The local event log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "hub-routes-"));
    process.chdir(dir);
  });
  after(async () => {
    await standIn?.close();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => rmSync(join(dir, ".eve"), { recursive: true, force: true }));

  // Sign-in publishes these itself, without waiting (agent/lib/auth-person.ts); they are not the routes'.
  const SIGN_IN_EVENTS = new Set(["org.created", "person.created", "agent.created"]);
  /** What the routes published since the last look. */
  function published(): HubEvent[] {
    let lines: string[] = [];
    try {
      lines = readFileSync(LOCAL_LOG, "utf8").trim().split("\n");
      rmSync(LOCAL_LOG);
    } catch {}
    return lines
      .filter(Boolean)
      .map((line) => JSON.parse(line) as HubEvent)
      .filter(({ type }) => !SIGN_IN_EVENTS.has(type));
  }

  /** One request to a data route, as the browser sends it; its events are published before it returns. */
  async function request(
    cookie: string,
    method: string,
    path: string,
    body?: object,
    origin: string | null = WEB,
  ) {
    const headers: Record<string, string> = { cookie };
    if (origin) headers.origin = origin;
    const { handler, params } = handlerFor(hub, method, path);
    const background: Promise<unknown>[] = [];
    const response = await handler(
      new Request(`http://127.0.0.1:3000/eve/v1/hub/${path}`, {
        method,
        headers,
        body: body && method !== "GET" ? JSON.stringify(body) : undefined,
      }),
      { params, waitUntil: (task) => background.push(task) },
    );
    await Promise.all(background);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: (await response.json()) as Answer };
  }

  const superuser = <Row extends Record<string, unknown>>(sql: string) => db.superuser<Row>(sql);

  /** A browser signed in as this WorkOS user in this WorkOS organization. */
  async function signedIn(workosOrg: string, user: string) {
    const cookies = sessions(settings).cookies;
    const token = (expires?: number) =>
      standIn.sign({ sub: user, org_id: workosOrg, sid: `session_${user}` }, expires);
    const seal = async (at: string) =>
      `${SESSION_COOKIE}=${await cookies.seal("session", { at, rt: "rt_unused", em: "x@example.com" })}`;
    const browser = {
      cookie: await seal(await token()),
      call: (method: string, path: string, body?: object, origin?: string | null) =>
        request(browser.cookie, method, path, body, origin),
      /** The same session, with its access token past expiry. */
      async expire() {
        browser.cookie = await seal(await token(Math.floor(Date.now() / 1000) - 5));
      },
      person: "",
      org: "",
      main: "",
    };
    // The first request creates the person and their main agent, as sign-in would.
    const roster = await browser.call("GET", "agents");
    assert.equal(roster.status, 200);
    browser.main = roster.body.agents?.[0]?.id ?? "";
    const [row] = await superuser<{ person_id: string; org_id: string }>(
      `select person_id, org_id from identity where subject = '${user}'`,
    );
    browser.person = row?.person_id ?? "";
    browser.org = row?.org_id ?? "";
    return browser;
  }

  let people = 0;
  /** A new person: in their own new organization, or in `workosOrg`. */
  const newPerson = (workosOrg = `org_01NEW${++people}`) =>
    signedIn(workosOrg, `user_01P${++people}`);

  async function specialist(browser: { person: string; org: string }, name: string) {
    const [row] = await superuser<{ id: string }>(
      `insert into agent (org_id, person_id, kind, name, job)
       values ('${browser.org}', '${browser.person}', 'specialist', '${name}', 'Reads contracts.')
       returning id`,
    );
    return row?.id as string;
  }

  test("a new person's frame: no chosen name yet, nothing open, the agent idle", async () => {
    const ada = await newPerson();
    const frame = await ada.call("GET", "frame");
    assert.equal(frame.status, 200);
    assert.deepEqual(frame.body, { displayName: null, inboxCount: 0, agentState: "idle" });
  });

  test("the roster: the main agent first, then specialists; a removed one is gone", async () => {
    const ada = await newPerson();
    const later = await specialist(ada, "Lawyer");
    const removed = await specialist(ada, "Old");
    await superuser(`update agent set removed_at = now() where id = '${removed}'`);

    const roster = await ada.call("GET", "agents");
    assert.equal(roster.status, 200);
    assert.deepEqual(roster.body, {
      agents: [
        {
          id: ada.main,
          kind: "main",
          name: "Main",
          job: "",
          instructions: "",
          permission: "ask",
          runMode: "cloud",
          state: "idle",
        },
        {
          id: later,
          kind: "specialist",
          name: "Lawyer",
          job: "Reads contracts.",
          instructions: "",
          permission: "ask",
          runMode: "cloud",
          state: "idle",
        },
      ],
      laptopPaired: false,
    });
    const one = await ada.call("GET", `agents/${later}`);
    assert.deepEqual(one.body, { agent: roster.body.agents?.[1], laptopPaired: false });
    for (const id of [removed, "00000000-0000-7000-8000-000000000000", "main", "' or 1=1 --"]) {
      const missing = await ada.call("GET", `agents/${encodeURIComponent(id)}`);
      assert.equal(missing.status, 404, id);
      assert.equal(missing.body.code, "agent_not_found");
    }
  });

  test("one agent: changed and paused, each change published by the fields it changed", async () => {
    const ada = await newPerson();
    const changed = await ada.call("PATCH", `agents/${ada.main}`, {
      name: "  Friday  ",
      job: "Runs my week.",
      instructions: "Be brief.\nNo emoji.",
      permission: "do_anything",
    });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.body, {
      ok: true,
      agent: {
        id: ada.main,
        kind: "main",
        name: "Friday",
        job: "Runs my week.",
        instructions: "Be brief.\nNo emoji.",
        permission: "do_anything",
        runMode: "cloud",
        state: "idle",
      },
    });
    assert.deepEqual((await ada.call("GET", `agents/${ada.main}`)).body.agent, changed.body.agent);

    const paused = await ada.call("PATCH", `agents/${ada.main}`, { state: "paused" });
    assert.equal(paused.body.agent?.state, "paused");
    assert.equal((await ada.call("GET", "frame")).body.agentState, "paused");
    // Pausing again, or saving what is already there, writes and publishes nothing.
    await ada.call("PATCH", `agents/${ada.main}`, { state: "paused", name: "Friday" });
    const resumed = await ada.call("PATCH", `agents/${ada.main}`, { state: "idle" });
    assert.equal(resumed.body.agent?.state, "idle");
    assert.equal((await ada.call("GET", "frame")).body.agentState, "idle");

    const events = published();
    const who = { version: 1, org: ada.org, person: ada.person, agent: ada.main };
    assert.deepEqual(
      events.map(({ id, time, ...rest }) => rest),
      [
        {
          ...who,
          type: "agent.changed",
          data: { kind: "main", fields: ["name", "job", "instructions", "permission"] },
        },
        { ...who, type: "agent.changed", data: { kind: "main", fields: ["paused_at"] } },
        { ...who, type: "agent.changed", data: { kind: "main", fields: ["paused_at"] } },
      ],
    );
    assert.equal(new Set(events.map(({ id }) => id)).size, 3, "each change is its own fact");
    // Ids and numbers only: no name, job or instructions in any event.
    assert.doesNotMatch(JSON.stringify(events), /Friday|week|brief/);
  });

  test("a change the hub does not take is refused, and changes nothing", async () => {
    const ada = await newPerson();
    const lawyer = await specialist(ada, "Lawyer");
    const refusals: [object, number, string][] = [
      [{}, 400, "invalid_change"],
      [{ nmae: "Typo" }, 400, "invalid_change"],
      [{ name: "" }, 400, "invalid_change"],
      [{ name: "   " }, 400, "invalid_change"],
      [{ name: "x".repeat(101) }, 400, "invalid_change"],
      [{ name: "Tab\there" }, 400, "invalid_change"],
      [{ name: 7 }, 400, "invalid_change"],
      [{ job: "x".repeat(501) }, 400, "invalid_change"],
      [{ instructions: "nul\u0000" }, 400, "invalid_change"],
      [{ permission: "hold" }, 400, "invalid_change"],
      [{ state: "working" }, 400, "invalid_change"],
      [{ runMode: "moon" }, 400, "invalid_change"],
      [{ runMode: "local" }, 409, "laptop_not_paired"],
      [{ runMode: "hybrid" }, 409, "laptop_not_paired"],
      // One live agent per name, whatever the case.
      [{ name: "lawyer" }, 409, "name_taken"],
    ];
    for (const [change, status, code] of refusals) {
      const refused = await ada.call("PATCH", `agents/${ada.main}`, change);
      assert.deepEqual([refused.status, refused.body.code], [status, code], JSON.stringify(change));
      assert.equal(refused.body.ok, false);
    }
    const [main] = (await ada.call("GET", "agents")).body.agents ?? [];
    assert.equal(main?.name, "Main");
    assert.equal((await ada.call("PATCH", `agents/${lawyer}`, { name: "Lawyer" })).status, 200);
    assert.deepEqual(published(), []);
  });

  test("only a specialist can be removed: marked removed, never deleted, and published", async () => {
    const ada = await newPerson();
    const kept = await ada.call("DELETE", `agents/${ada.main}`);
    assert.deepEqual([kept.status, kept.body.code], [409, "main_agent"]);

    const lawyer = await specialist(ada, "Lawyer");
    assert.deepEqual((await ada.call("DELETE", `agents/${lawyer}`)).body, { ok: true });
    assert.deepEqual(
      (await ada.call("GET", "agents")).body.agents?.map(({ id }) => id),
      [ada.main],
    );
    const [row] = await superuser<{ removed: boolean }>(
      `select removed_at is not null as removed from agent where id = '${lawyer}'`,
    );
    assert.equal(row?.removed, true);
    assert.equal((await ada.call("DELETE", `agents/${lawyer}`)).status, 404);
    assert.equal((await ada.call("PATCH", `agents/${lawyer}`, { name: "Back" })).status, 404);
    // Its name is free again.
    assert.equal((await ada.call("PATCH", `agents/${ada.main}`, { name: "Lawyer" })).status, 200);

    const removed = published().find(({ type }) => type === "agent.removed");
    assert.deepEqual(removed && { ...removed, time: "" }, {
      id: eventId("agent.removed", lawyer),
      version: 1,
      time: "",
      org: ada.org,
      person: ada.person,
      agent: lawyer,
      type: "agent.removed",
      data: { kind: "specialist" },
    });
  });

  test("the profile: saved whole, the time zone on the person, the chosen name in the frame", async () => {
    const ada = await newPerson();
    assert.deepEqual((await ada.call("GET", "profile")).body, {
      profile: { name: "", timeZone: "", workStart: "", workEnd: "" },
    });
    const profile = { name: "Ada", timeZone: "Asia/Kolkata", workStart: "09:30", workEnd: "18:00" };
    assert.deepEqual((await ada.call("PUT", "profile", profile)).body, { ok: true });
    assert.deepEqual((await ada.call("GET", "profile")).body, { profile });
    assert.equal((await ada.call("GET", "frame")).body.displayName, "Ada");
    const [person] = await superuser<{ time_zone: string }>(
      `select time_zone from person where id = '${ada.person}'`,
    );
    assert.equal(person?.time_zone, "Asia/Kolkata");

    // The same again changes nothing; clearing a field sets it back to unset.
    await ada.call("PUT", "profile", profile);
    await ada.call("PUT", "profile", { ...profile, name: "", workEnd: "" });
    assert.deepEqual((await ada.call("GET", "profile")).body.profile, {
      ...profile,
      name: "",
      workEnd: "",
    });
    assert.equal((await ada.call("GET", "frame")).body.displayName, null);

    const events = published();
    const who = { version: 1, org: ada.org, person: ada.person, type: "profile.changed" };
    assert.deepEqual(
      events.map(({ id, time, ...rest }) => rest),
      [
        { ...who, data: { fields: ["name", "time_zone", "work_start", "work_end"] } },
        { ...who, data: { fields: ["name", "work_end"] } },
      ],
    );
    assert.doesNotMatch(JSON.stringify(events), /Ada|Kolkata|09:30/);
  });

  test("a profile the hub does not take is refused, and changes nothing", async () => {
    const ada = await newPerson();
    const fine = { name: "Ada", timeZone: "UTC", workStart: "", workEnd: "" };
    for (const wrong of [
      {},
      { name: "Ada" },
      { ...fine, extra: true },
      { ...fine, name: 7 },
      { ...fine, name: "x".repeat(101) },
      { ...fine, timeZone: "Mars/Olympus" },
      { ...fine, timeZone: "+05:30" },
      { ...fine, timeZone: "Asia/Kolkata; drop table person" },
      { ...fine, workStart: "9am" },
      { ...fine, workEnd: "24:00" },
    ]) {
      const refused = await ada.call("PUT", "profile", wrong);
      assert.deepEqual([refused.status, refused.body.code], [400, "invalid_profile"]);
    }
    assert.equal((await ada.call("GET", "profile")).body.profile?.name, "");
    assert.deepEqual(published(), []);
  });

  test("one person never reads or changes another's rows, in their organization or another", async () => {
    const ada = await newPerson("org_01SHARED");
    const grace = await newPerson("org_01SHARED");
    const linus = await newPerson();
    assert.equal(ada.org, grace.org);
    assert.notEqual(ada.org, linus.org);
    const lawyer = await specialist(ada, "Lawyer");
    await ada.call("PUT", "profile", {
      name: "Ada",
      timeZone: "Asia/Kolkata",
      workStart: "",
      workEnd: "",
    });
    published();

    for (const other of [grace, linus]) {
      assert.deepEqual(
        (await other.call("GET", "agents")).body.agents?.map(({ id }) => id),
        [other.main],
      );
      for (const id of [ada.main, lawyer]) {
        assert.equal((await other.call("GET", `agents/${id}`)).status, 404);
        assert.equal((await other.call("PATCH", `agents/${id}`, { name: "Mine" })).status, 404);
        assert.equal((await other.call("DELETE", `agents/${id}`)).status, 404);
      }
      assert.equal((await other.call("GET", "profile")).body.profile?.name, "");
      assert.equal((await other.call("GET", "frame")).body.displayName, null);
      // Saving their own profile never touches Ada's time zone, though person rows share an org.
      await other.call("PUT", "profile", {
        name: "Other",
        timeZone: "Europe/London",
        workStart: "",
        workEnd: "",
      });
    }
    const [ours] = await superuser<{ name: string; tz: string; agents: string }>(
      `select pr.name, p.time_zone as tz,
              (select string_agg(name, ',' order by name) from agent
               where person_id = p.id and removed_at is null) as agents
       from person p join profile pr on pr.person_id = p.id where p.id = '${ada.person}'`,
    );
    assert.deepEqual(ours, { name: "Ada", tz: "Asia/Kolkata", agents: "Lawyer,Main" });
    // Only the others' own profile changes were published, each about its own person.
    assert.deepEqual(
      published().map(({ type, person }) => [type, person]),
      [
        ["profile.changed", grace.person],
        ["profile.changed", linus.person],
      ],
    );
  });

  test("a request from another site, or with no origin, is refused on every changing route", async () => {
    const ada = await newPerson();
    const changes: [string, string, object][] = [
      ["PATCH", `agents/${ada.main}`, { name: "Evil" }],
      ["DELETE", `agents/${ada.main}`, {}],
      ["PUT", "profile", { name: "Evil", timeZone: "", workStart: "", workEnd: "" }],
    ];
    for (const [method, path, body] of changes) {
      for (const origin of ["https://evil.example", null]) {
        const refused = await ada.call(method, path, body, origin);
        assert.deepEqual([refused.status, refused.body.code], [403, "cross_site_request"], path);
      }
    }
    assert.equal((await ada.call("GET", "agents", undefined, null)).status, 200, "reads need none");
    assert.equal((await ada.call("GET", "agents")).body.agents?.[0]?.name, "Main");
    assert.deepEqual(published(), []);
  });

  test("only the session decides who is asking: none, a forged or expired one, a removed person", async () => {
    const ada = await newPerson();
    const routes: [string, string][] = [
      ["GET", "frame"],
      ["GET", "agents"],
      ["GET", `agents/${ada.main}`],
      ["PATCH", `agents/${ada.main}`],
      ["DELETE", `agents/${ada.main}`],
      ["GET", "profile"],
      ["PUT", "profile"],
    ];
    const answers = async (cookie: string) => {
      const codes = [];
      for (const [method, path] of routes) {
        const { status, body } = await request(cookie, method, path, { name: "X" });
        codes.push(`${status} ${body.code}`);
      }
      return [...new Set(codes)];
    };
    assert.deepEqual(await answers(""), ["401 sign_in_required"]);
    assert.deepEqual(await answers(`${SESSION_COOKIE}=forged`), ["401 sign_in_required"]);
    const other = sessions({
      ...settings,
      sessionSecret: "another secret that is long enough too",
    });
    const foreign = await other.cookies.seal("session", { at: "x", rt: "y", em: "z" });
    assert.deepEqual(await answers(`${SESSION_COOKIE}=${foreign}`), ["401 sign_in_required"]);

    const expired = await newPerson();
    await expired.expire();
    assert.deepEqual(await answers(expired.cookie), ["401 invalid_token"]);

    await superuser(`update person set removed_at = now() where id = '${ada.person}'`);
    assert.deepEqual(await answers(ada.cookie), ["403 person_removed"]);
    assert.deepEqual(published(), []);
  });
});

describe("without WorkOS (`eve dev`)", () => {
  test("every data route says sign-in is not configured", async () => {
    const hub = hubHandlers(null);
    for (const [name, handler] of Object.entries(hub)) {
      const response = await handler(new Request("http://127.0.0.1:3000/eve/v1/hub/x"), {
        params: {},
        waitUntil: () => {},
      });
      assert.equal(response.status, 404, name);
      assert.equal(((await response.json()) as Answer).code, "not_configured", name);
    }
  });
});
