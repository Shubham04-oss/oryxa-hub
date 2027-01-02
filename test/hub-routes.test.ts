import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, type TestContext, test } from "node:test";
import type { RouteHandlerArgs } from "eve/channels";
import { emptySessionView, foldEvents, type ReceivedEvent } from "eve/events";
import working from "#hooks/working.ts";
import { withAgent } from "#lib/agents.ts";
import { callerOf, SESSION_COOKIE, sessions, type WorkosSettings } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { briefConversationId } from "#lib/brief.ts";
import { browserState } from "#lib/browser.ts";
import { editDocument, writeDocument } from "#lib/document.ts";
import { eventId, type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { hubHandlers } from "#lib/hub-routes.ts";
import { saysHowFar, taskBegins } from "#lib/job.ts";
import { type Down, openLink } from "#lib/mac-link.ts";
import { askFirst } from "#lib/permission.ts";
import { tellReminder } from "#lib/reminder.ts";
import { hashOf } from "#lib/skill-hash.ts";
import { VM_MAX_READ_FILE_BYTES, vmClient, vmIdFor } from "#lib/vm.ts";
import { SILENT_MS } from "#lib/working.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { startVmStandIn } from "./vm-stand-in.ts";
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
  look: number | null;
  made: string;
};
/** Every field any data route answers with. */
type Answer = {
  ok?: boolean;
  code?: string;
  displayName?: string | null;
  inboxCount?: number;
  agentState?: string;
  working?: {
    agent: string;
    conversationId: string | null;
    title?: string;
    progress?: object;
    computer?: true;
  }[];
  cloudReplies?: number;
  unseen?: Unseen[];
  agents?: Agent[];
  agent?: Agent;
  laptopPaired?: boolean;
  profile?: Record<
    | "name"
    | "title"
    | "timeZone"
    | "workStart"
    | "workEnd"
    | "quietStart"
    | "quietEnd"
    | "awayUntil",
    string
  > & { waitingMail?: boolean };
  conversations?: Conversation[];
  conversation?: Conversation & { session: string | null };
  url?: string;
  protocol?: string;
  control?: string;
  status?: string;
  open?: Record<string, unknown>[];
  decided?: Record<string, unknown>[];
  waiting?: Record<string, unknown>[];
  brief?: { conversationId: string; items: string[]; read?: true };
  briefIn?: string;
  schedule?: unknown;
  failed?: unknown;
  timeZone?: string;
  finished?: Record<string, unknown>[];
  tools?: string[];
  documents?: Record<string, unknown>[];
  document?: Record<string, unknown> & { versions: { n: number; at: string }[] };
  ours?: { name: string; installed: boolean }[];
  own?: { name: string; description: string; hash: string }[];
};
type Conversation = {
  id: string;
  title: string;
  lastActive: string;
  agent: string;
  main?: true;
  earlier?: string[];
};
type Unseen = {
  conversationId: string;
  agent: string;
  name: string;
  turn: string;
  at: string;
  failed: boolean;
  long: boolean;
};

type Hub = ReturnType<typeof hubHandlers>;

/** The channel's route table (agent/channels/hub.ts), as `METHOD path` with `:id` for the row. */
function handlerFor(hub: Hub, method: string, path: string) {
  const [first, id, more] = path.split("/");
  const routes: Record<string, keyof Hub> = {
    "GET frame": "frame",
    "GET agents": "agents",
    "GET agents/:id": "agent",
    "POST agents": "createAgent",
    "PATCH agents/:id": "changeAgent",
    "DELETE agents/:id": "removeAgent",
    "GET profile": "profile",
    "PUT profile": "saveProfile",
    "POST main": "main",
    "GET conversations": "conversations",
    "GET conversations/:id": "conversation",
    "PUT conversations/:id": "touchConversation",
    "PATCH conversations/:id": "recordSession",
    "PUT conversations/:id/seen": "seeConversation",
    "GET browser/:id": "browser",
    "PUT computer": "turnComputer",
    "POST files": "downloadFile",
    "POST pictures": "picture",
    "PUT browser/:id": "handBrowser",
    "GET documents": "documents",
    "GET documents/:id": "document",
    "GET skills": "skills",
    "PUT skills/:id": "saveSkill",
    "DELETE skills/:id": "removeSkill",
    "GET inbox": "inbox",
    "POST inbox/:id": "answerItem",
    "GET today": "today",
    "GET usage": "usage",
    "PUT brief": "saveBrief",
    "GET schedules": "schedules",
    "POST schedules": "addSchedule",
    "PATCH schedules/:id": "changeSchedule",
    "DELETE schedules/:id": "removeSchedule",
    "GET tools": "tools",
  };
  const route = [first, id !== undefined && ":id", more].filter(Boolean).join("/");
  const name = routes[`${method} ${route}`];
  assert.ok(name, `${method} ${path}`);
  // eve hands a handler its path parameters percent-decoded.
  const params: Record<string, string> = id === undefined ? {} : { id: decodeURIComponent(id) };
  return { handler: hub[name], params };
}

/** eve, as the routes that need it find it. */
const noEve = {
  attachSession: (): never => assert.fail("this route reaches no session"),
  from: (): never => assert.fail("this route begins no session"),
  resolveSession: (): never => assert.fail("this route begins no session"),
  invokeTool: (): never => assert.fail("this route calls no tool"),
};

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
  beforeEach(() => rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 }));

  // Sign-in publishes these itself, without waiting (agent/lib/auth-person.ts); they are not the routes'.
  const atSignIn = (event: HubEvent) =>
    event.type === "org.created" ||
    event.type === "person.created" ||
    (event.type === "agent.created" && event.data.kind === "main");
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
      .filter((event) => !atSignIn(event));
  }

  let eve: Record<keyof typeof noEve, (...given: never[]) => unknown> = noEve;
  afterEach(() => {
    eve = noEve;
    begunBy.clear();
  });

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
    const { handler, params } = handlerFor(hub, method, path.replace(/\?.*/, ""));
    const background: Promise<unknown>[] = [];
    const response = await handler(
      new Request(`http://127.0.0.1:3000/eve/v1/hub/${path}`, {
        method,
        headers,
        body: body && method !== "GET" ? JSON.stringify(body) : undefined,
      }),
      {
        params,
        waitUntil: (task: Promise<unknown>) => background.push(task),
        ...(eve as typeof noEve),
        // A page that records a session: eve says who began it.
        ...(method === "PATCH" && { attachSession: begunAs }),
      },
    );
    await Promise.all(background);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { status, headers: sent } = response;
    // Anything but words of ours is a file.
    const isFile = sent.get("content-type") !== "application/json";
    const bytes = isFile ? Buffer.from(await response.arrayBuffer()) : undefined;
    return { status, sent, bytes, body: (isFile ? {} : await response.json()) as Answer };
  }

  /** Who began each eve session, as its first delivery says. */
  const begunBy = new Map<string, string>();
  const begunAs = ((session: string) => ({
    stream: async function* () {
      const id = begunBy.get(session);
      yield { type: "session.started", data: {} };
      if (id) yield { type: "delivery.admitted", data: { principal: { id, type: "user" } } };
    },
  })) as unknown as RouteHandlerArgs["attachSession"];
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
      call(method: string, path: string, body?: object, origin?: string | null) {
        const { session } = (body ?? {}) as { session?: unknown };
        // Whoever names a session first is who began it.
        if (method === "PATCH" && typeof session === "string" && !begunBy.has(session))
          begunBy.set(session, browser.person);
        return request(browser.cookie, method, path, body, origin);
      },
      /** The same session, with its access token past expiry. */
      async expire() {
        browser.cookie = await seal(await token(Math.floor(Date.now() / 1000) - 5));
      },
      workosOrg,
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
    assert.deepEqual(frame.body, {
      ...{ displayName: null, inboxCount: 0, waiting: [], brief: null, agentState: "idle" },
      ...{ working: [], unseen: [], filesToMac: true, shared: true },
    });
  });

  describe("who works, in whichever chat", () => {
    type Fact = [type: string, data: object];
    const turnId = "turn_0";
    const began: Fact[] = [
      [
        "delivery.admitted",
        { deliveryId: "d0", principal: { id: "p1", type: "user" }, source: {} },
      ],
      ["turn.started", { turnId, cause: { deliveryId: "d0" }, follows: null }],
      ["delivery.consumed", { deliveryId: "d0", turnId, parts: [{ kind: "text", text: "Go" }] }],
      ["model.requested", { runId: "r0", owner: { turnId } }],
    ];
    const over = (outcome: string): Fact => ["turn.settled", { turnId, outcome }];
    const asks: Fact[] = [
      ["model.settled", { runId: "r0", outcome: "completed" }],
      [
        "interaction.opened",
        {
          interactionId: "i0",
          subject: { turnId },
          request: { kind: "question", prompt: "Which one?" },
        },
      ],
    ];

    type Browser = Awaited<ReturnType<typeof newPerson>>;
    /** eve tells the hub's hook of the last of these, which are all that a session has so far. */
    function hears(
      who: Browser,
      session: string,
      facts: Fact[],
      agent?: string,
      now = new Date(),
      more = {},
    ) {
      const events = facts.map(([type, data], line) => ({
        ...{ type, data },
        meta: { at: now.toISOString(), endOfLine: true, position: { line, index: 0 } },
      })) as unknown as ReceivedEvent[];
      const caller = callerOf({ orgId: who.org, personId: who.person, role: "owner" });
      const attributes = { ...caller.attributes, ...(agent && { agent_id: agent }), ...more };
      const ctx = {
        session: { id: session, auth: { current: { ...caller, attributes } } },
        ...{ view: foldEvents(emptySessionView(), events), now },
        ...{ position: events.at(-1)?.meta.position, turn: { id: turnId } },
      };
      return working.events["*"]?.(events.at(-1) as never, ctx as never);
    }
    const works = async (who: Browser) => (await who.call("GET", "frame")).body.working;
    /** eve says that this session works, and then nothing for so long. */
    async function silent(who: Browser, session: string, ms: number) {
      await hears(who, session, began);
      await db.superuser(
        `update working set heard_at = '${new Date(Date.now() - ms).toISOString()}' where session_id = '${session}'`,
      );
    }

    async function chatOf(who: Browser, session: string | null, agent?: string) {
      const id = randomUUID();
      await who.call("PUT", `conversations/${id}`, { title: "Go", ...(agent && { agent }) });
      if (session) await who.call("PATCH", `conversations/${id}`, { session });
      return id;
    }

    test("from a turn's first event until it is over, however it ends", async () => {
      const ada = await newPerson();
      const chat = await chatOf(ada, "ses_ends");
      for (const outcome of ["completed", "failed", "cancelled"]) {
        for (const n of [2, 3, 4]) {
          await hears(ada, "ses_ends", began.slice(0, n));
          assert.deepEqual(await works(ada), [
            { agent: ada.main, conversationId: chat, title: "Go" },
          ]);
        }
        await hears(ada, "ses_ends", [...began, over(outcome)]);
        assert.deepEqual(await works(ada), [], outcome);
      }
    });

    test("not while it waits for the person, and again once they have answered", async () => {
      const ada = await newPerson();
      const chat = await chatOf(ada, "ses_waits");
      await hears(ada, "ses_waits", [...began, ...asks]);
      assert.deepEqual(await works(ada), []);
      const goesOn: Fact[] = [
        ["interaction.settled", { interactionId: "i0", outcome: "answered" }],
        ["model.requested", { runId: "r1", owner: { turnId } }],
      ];
      await hears(ada, "ses_waits", [...began, ...asks, ...goesOn]);
      assert.deepEqual(await works(ada), [{ agent: ada.main, conversationId: chat, title: "Go" }]);
    });

    test("in a first turn that begins before its chat has a session, and in no chat of ours", async () => {
      const ada = await newPerson();
      const lawyer = await specialist(ada, "Lawyer");
      const chat = await chatOf(ada, null, lawyer);
      await hears(ada, "ses_first", began, lawyer);
      assert.deepEqual(await works(ada), [{ agent: lawyer, conversationId: null }]);
      await ada.call("PATCH", `conversations/${chat}`, { session: "ses_first" });
      assert.deepEqual(await works(ada), [{ agent: lawyer, conversationId: chat, title: "Go" }]);
      // As from Slack, which names no agent.
      await hears(ada, "ses_first", [...began, over("completed")], lawyer);
      await hears(ada, "ses_slack", began);
      assert.deepEqual(await works(ada), [{ agent: ada.main, conversationId: null }]);
    });

    test("for the main one once its agent is removed, and for one that is off", async () => {
      const ada = await newPerson();
      const lawyer = await specialist(ada, "Lawyer");
      const chat = await chatOf(ada, "ses_removed", lawyer);
      await hears(ada, "ses_removed", began, lawyer);
      await ada.call("DELETE", `agents/${lawyer}`);
      await ada.call("PATCH", `agents/${ada.main}`, { state: "paused" });
      const { working, agentState } = (await ada.call("GET", "frame")).body;
      assert.deepEqual(working, [{ agent: ada.main, conversationId: chat, title: "Go" }]);
      assert.equal(agentState, "paused");
    });

    test("on what: a job how far it says it is, and the main chat, which has no name, nothing", async () => {
      const ada = await newPerson();
      const [main, job] = [await chatOf(ada, "ses_main"), await chatOf(ada, "ses_job")];
      await superuser(`update conversation set main = true where id = '${main}'`);
      const person = { orgId: ada.org, personId: ada.person };
      await taskBegins(person as Person, { id: job, askedIn: main, seat: "claude" });
      await hears(ada, "ses_main", began);
      await hears(ada, "ses_job", began);
      const at = { agent: ada.main, conversationId: job, title: "Go", askedIn: main };
      const both = async () =>
        (await works(ada))?.sort(
          (a, b) => +(a.conversationId === job) - +(b.conversationId === job),
        );
      assert.deepEqual(await both(), [{ agent: ada.main, conversationId: main }, at]);
      assert.equal(await saysHowFar(person as Person, "ses_job", { done: 31, of: 37 }), true);
      assert.equal(await saysHowFar(person as Person, "ses_main", { done: 1, of: 2 }), false);
      assert.deepEqual((await both())?.[1], { ...at, progress: { done: 31, of: 37 } });
    });

    const calls = (name: string, input = {}): Fact => [
      "call.requested",
      { callId: `c-${name}`, owner: { turnId }, input, capability: { kind: "tool", name } },
    ];

    test("on the computer, from a step on its screen until one elsewhere", async (t) => {
      const ada = await newPerson();
      const chat = await chatOf(ada, "ses_screen");
      const at = { agent: ada.main, conversationId: chat, title: "Go" };
      t.mock.method(browserState, "get", () => ({ id: "vm_1", yes: [] }));
      for (const [name, screen] of [
        ["browser_open", true],
        ["web_search", false],
        ["computer", true],
        ["bash", false],
        ["mac_browser", false],
      ] as const) {
        await hears(ada, "ses_screen", [...began, calls(name)]);
        assert.deepEqual(await works(ada), [{ ...at, ...(screen && { computer: true }) }], name);
      }
      // Between two steps it is there still.
      await hears(ada, "ses_screen", [...began, calls("browser_act")]);
      await hears(ada, "ses_screen", began);
      assert.deepEqual(await works(ada), [{ ...at, computer: true }]);
      await hears(ada, "ses_screen", [...began, over("completed")]);
      await hears(ada, "ses_screen", began);
      assert.deepEqual(await works(ada), [at], "the next turn begins elsewhere");
    });

    test("not on the computer, in the Browser of their own Mac app", async (t) => {
      const ada = await newPerson();
      const chat = await chatOf(ada, "ses_mac");
      let page: string | undefined;
      t.mock.method(browserState, "get", () => ({ id: page, yes: [] }));
      const onIt = async (name: string, input?: object) => {
        const facts = [...began, calls(name, input)];
        await hears(ada, "ses_mac", facts, undefined, undefined, { mac_browser: "a1" });
        const [{ computer = false, ...rest } = {}] = (await works(ada)) ?? [];
        assert.deepEqual(rest, { agent: ada.main, conversationId: chat, title: "Go" });
        return computer;
      };
      assert.equal(await onIt("browser_open"), false);
      page = "mac";
      assert.equal(await onIt("browser_act"), false);
      assert.equal(await onIt("browser_look"), false);
      assert.equal(await onIt("computer"), true, "its mouse and keys are nowhere else");
      assert.equal(await onIt("browser_open", { on: "computer" }), true);
      page = "vm_1";
      assert.equal(await onIt("browser_look"), true, "the page is there now");
    });

    test("not for ever when eve never says that it is over", async () => {
      const ada = await newPerson();
      await silent(ada, "ses_dead", SILENT_MS - 60_000);
      assert.equal((await works(ada))?.length, 1);
      await silent(ada, "ses_dead", SILENT_MS + 1000);
      assert.deepEqual(await works(ada), []);
    });

    test("until eve says so, asked once it is silent: one that died with its session tells no hook", async (t) => {
      const ada = await newPerson();
      let status = "running";
      const asked: string[] = [];
      const attachSession = (id: string) => {
        asked.push(id);
        return { getTurnState: async () => ({ status }) };
      };
      eve = { ...noEve, attachSession };
      await silent(ada, "ses_died", 1000);
      assert.equal((await works(ada))?.length, 1);
      assert.deepEqual(asked, []);
      await silent(ada, "ses_died", 30_000);
      assert.equal((await works(ada))?.length, 1);
      assert.deepEqual(asked, ["ses_died"]);
      // Once a minute, however many windows look and whatever it says in between: eve reads all of the chat for it.
      status = "idle";
      await Promise.all([works(ada), works(ada)]);
      await silent(ada, "ses_died", 11_000);
      assert.equal((await works(ada))?.length, 1);
      assert.deepEqual(asked, ["ses_died"]);
      const now = Date.now;
      t.mock.method(Date, "now", () => now() + 60_000);
      assert.deepEqual(await works(ada), []);
      assert.deepEqual(asked, ["ses_died", "ses_died"]);
    });

    test("for nobody else, in the same organization or another", async () => {
      const ada = await newPerson();
      await hears(ada, "ses_hers", began);
      assert.deepEqual(await works(await newPerson(ada.workosOrg)), []);
      assert.deepEqual(await works(await newPerson()), []);
      assert.equal((await works(ada))?.length, 1);
    });

    test("an older web app, which reads the agents too seldom to hear the end, is not told", async () => {
      const ada = await newPerson();
      await hears(ada, "ses_older", began);
      const { agents } = (await ada.call("GET", "agents")).body;
      assert.equal(agents?.[0]?.state, "idle");
    });
  });

  test("the roster: the main agent first, then specialists; a removed one is gone", async () => {
    const ada = await newPerson();
    const later = await specialist(ada, "Lawyer");
    const removed = await specialist(ada, "Old");
    await superuser(`update agent set removed_at = now() where id = '${removed}'`);

    const roster = await ada.call("GET", "agents");
    assert.equal(roster.status, 200);
    const rows = await superuser<{ made: Date }>(
      `select created_at as made from agent where person_id = '${ada.person}' order by created_at`,
    );
    const [made, madeLater] = rows.map((row) => row.made.toISOString());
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
          look: null,
          made,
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
          look: null,
          made: madeLater,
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
      // Which one comes first, whatever is wrong with the change.
      const neither = await ada.call("PATCH", "agents/main", { nonsense: true });
      assert.equal(neither.body.code, "agent_not_found");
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
        look: null,
        made: changed.body.agent?.made,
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

  test("how it looks: one of the app's six, as they picked it, and published by the field alone", async () => {
    const ada = await newPerson();
    const lawyer = await specialist(ada, "Lawyer");
    for (const look of [0, 5]) {
      const changed = await ada.call("PATCH", `agents/${lawyer}`, { look });
      assert.deepEqual([changed.status, changed.body.agent?.look], [200, look]);
    }
    // What else changes leaves it, and picking it again is no change.
    await ada.call("PATCH", `agents/${lawyer}`, { job: "Reads contracts, and writes them." });
    await ada.call("PATCH", `agents/${lawyer}`, { look: 5 });
    const { agents } = (await ada.call("GET", "agents")).body;
    assert.deepEqual(
      agents?.map(({ look }) => look),
      [null, 5],
    );
    assert.deepEqual(
      published().map(({ data }) => data),
      [["look"], ["look"], ["job"]].map((fields) => ({ kind: "specialist", fields })),
    );
  });

  test("a new agent: by its name alone, asking first, and published", async () => {
    const ada = await newPerson();
    const made = await ada.call("POST", "agents", { name: "  Lawyer  " });
    assert.equal(made.status, 200);
    const { id, made: at, ...rest } = made.body.agent as Agent;
    assert.ok(Math.abs(Date.parse(at) - Date.now()) < 60_000);
    assert.deepEqual(rest, {
      kind: "specialist",
      name: "Lawyer",
      job: "",
      instructions: "",
      permission: "ask",
      runMode: "cloud",
      state: "idle",
      look: null,
    });
    assert.deepEqual(
      (await ada.call("GET", "agents")).body.agents?.map((agent) => agent.id),
      [ada.main, id],
    );
    const [event, ...more] = published();
    assert.deepEqual(more, []);
    assert.deepEqual(event, {
      id: eventId("agent.created", id),
      version: 1,
      time: event?.time,
      org: ada.org,
      person: ada.person,
      agent: id,
      type: "agent.created",
      data: { kind: "specialist" },
    });
  });

  test("a new agent the hub does not take is refused, and nothing is made", async () => {
    const ada = await newPerson();
    await ada.call("POST", "agents", { name: "Lawyer" });
    published();
    for (const [body, status, code] of [
      [{}, 400, "invalid_change"],
      [{ name: " " }, 400, "invalid_change"],
      [{ name: "x".repeat(101) }, 400, "invalid_change"],
      [{ job: "Reads contracts." }, 400, "invalid_change"],
      // How it is set up comes after, on its own page: nothing here can make one that never asks.
      [{ name: "Quick", permission: "do_anything" }, 400, "invalid_change"],
      [{ name: "Quick", kind: "main" }, 400, "invalid_change"],
      [{ name: "lawyer" }, 409, "name_taken"],
    ] as const) {
      const refused = await ada.call("POST", "agents", body);
      assert.deepEqual([refused.status, refused.body.code], [status, code], JSON.stringify(body));
    }
    assert.equal((await ada.call("GET", "agents")).body.agents?.length, 2);
    assert.deepEqual(published(), []);
  });

  test("no other goes by the name that a main one without a name is shown by", async () => {
    const ada = await newPerson();
    const names = async (call: "POST" | "PATCH", path: string, name: string) => {
      const { status, body } = await ada.call(call, path, { name });
      return status === 200 ? 200 : body.code;
    };
    const lawyer = await specialist(ada, "Lawyer");
    assert.equal(await names("POST", "agents", "ATLAS"), "name_taken");
    assert.equal(await names("PATCH", `agents/${lawyer}`, "Atlas"), "name_taken");
    // Its own, given by hand, and then another's once it has a different one.
    assert.equal(await names("PATCH", `agents/${ada.main}`, "Atlas"), 200);
    assert.equal(await names("PATCH", `agents/${ada.main}`, "Riya"), 200);
    assert.equal(await names("PATCH", `agents/${lawyer}`, "Atlas"), 200);
    assert.equal(await names("PATCH", `agents/${ada.main}`, "Main"), "name_taken");
  });

  test("a person has at most 20 agents, however many they ask for at once", async () => {
    const ada = await newPerson();
    for (let n = 0; n < 17; n++) await specialist(ada, `Agent ${n}`);
    const asked = await Promise.all(
      ["A", "B", "C", "D"].map((name) => ada.call("POST", "agents", { name })),
    );
    assert.deepEqual(asked.map(({ status }) => status).sort(), [200, 200, 409, 409]);
    assert.equal(asked.find(({ status }) => status === 409)?.body.code, "too_many_agents");
    // A removed one makes room.
    const { agents = [] } = (await ada.call("GET", "agents")).body;
    assert.equal(agents.length, 20);
    await ada.call("DELETE", `agents/${agents.at(-1)?.id}`);
    assert.equal((await ada.call("POST", "agents", { name: "E" })).status, 200);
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
      ...[-1, 6, 1.5, "1", null].map((look): [object, number, string] => [
        { look },
        400,
        "invalid_change",
      ]),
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

  test("work that a removed agent still has stays its own, so it asks first, whatever the main one may do", async () => {
    const ada = await newPerson();
    await ada.call("PATCH", `agents/${ada.main}`, { permission: "do_anything" });
    const scout = await specialist(ada, "Scout");
    const chats: Record<string, string> = {};
    for (const [name, kind, state, why] of [
      ["a chat", "chat"],
      ["a job being saved", "job"],
      ["a job in line", "job", "in_line"],
      ["a job whose Mac closed", "job", "failed", "mac_closed"],
      ["a task that is paused", "chat", "paused"],
      ["a task that ended", "chat", "done"],
    ] as const) {
      const id = randomUUID();
      chats[name] = id;
      await ada.call("PUT", `conversations/${id}`, { title: name, agent: scout });
      await superuser(`update conversation set kind = '${kind}' where id = '${id}'`);
      if (!state) continue;
      await superuser(
        `insert into job (org_id, person_id, conversation_id, asked_in, seat, work, browser, brief, state, why)
         values ('${ada.org}', '${ada.person}', '${id}', '${id}', 'claude', 'mac', false, ${state === "in_line" ? "'null'" : "null"}, '${state}', ${why ? `'${why}'` : "null"})`,
      );
    }
    assert.deepEqual((await ada.call("DELETE", `agents/${scout}`)).body, { ok: true });
    const person: Person = { orgId: ada.org, personId: ada.person, role: "owner" };
    const may: Record<string, unknown> = {};
    for (const [name, chat] of Object.entries(chats)) {
      const current = await withAgent(callerOf(person), { chat });
      may[name] = await askFirst({ session: { auth: { current } } } as never);
    }
    assert.deepEqual(may, {
      "a chat": "approved",
      "a job being saved": "user-approval",
      "a job in line": "user-approval",
      "a job whose Mac closed": "user-approval",
      "a task that is paused": "user-approval",
      "a task that ended": "approved",
    });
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

  test("the profile: saved whole, display name and title on person, the chosen name in the frame", async () => {
    const ada = await newPerson();
    const unset = {
      name: "",
      title: "",
      timeZone: "",
      workStart: "",
      workEnd: "",
      quietStart: "",
      quietEnd: "",
      awayUntil: "",
    };
    assert.deepEqual((await ada.call("GET", "profile")).body, { profile: unset });
    const profile = {
      name: "Ada",
      title: "Staff Engineer",
      timeZone: "Asia/Kolkata",
      workStart: "09:30",
      workEnd: "18:00",
      quietStart: "22:00",
      quietEnd: "07:30",
      awayUntil: "",
    };
    assert.deepEqual((await ada.call("PUT", "profile", profile)).body, { ok: true });
    assert.deepEqual((await ada.call("GET", "profile")).body, { profile });
    assert.equal((await ada.call("GET", "frame")).body.displayName, "Ada");
    const [person] = await superuser<{ display_name: string; title: string; time_zone: string }>(
      `select display_name, title, time_zone from person where id = '${ada.person}'`,
    );
    assert.deepEqual(person, {
      display_name: "Ada",
      title: "Staff Engineer",
      time_zone: "Asia/Kolkata",
    });

    // The same again changes nothing; clearing a field sets it back to unset.
    await ada.call("PUT", "profile", profile);
    await ada.call("PUT", "profile", { ...profile, name: "", workEnd: "" });
    assert.deepEqual((await ada.call("GET", "profile")).body.profile, {
      ...profile,
      name: "",
      workEnd: "",
    });
    assert.equal((await ada.call("GET", "frame")).body.displayName, null);

    // An older page omitting title keeps the existing title intact.
    const { title: _omitted, ...withoutTitle } = { ...profile, name: "Ada L", workEnd: "" };
    assert.deepEqual((await ada.call("PUT", "profile", withoutTitle)).body, { ok: true });
    assert.equal((await ada.call("GET", "profile")).body.profile?.title, "Staff Engineer");

    const events = published();
    const who = { version: 1, org: ada.org, person: ada.person, type: "profile.changed" };
    assert.deepEqual(
      events.map(({ id, time, ...rest }) => rest),
      [
        {
          ...who,
          data: {
            fields: [
              "name",
              "title",
              "time_zone",
              "work_start",
              "work_end",
              "quiet_start",
              "quiet_end",
            ],
          },
        },
        { ...who, data: { fields: ["name", "work_end"] } },
        { ...who, data: { fields: ["name"] } },
      ],
    );
    // Without the event's own time, which can be 22:00 too.
    const said = events.map((event) => ({ ...event, time: "" }));
    assert.doesNotMatch(JSON.stringify(said), /Ada|Staff|Kolkata|09:30|22:00/);
  });

  test("quiet hours: an older page's save leaves them as they are, and empty ones clear them", async () => {
    const ada = await newPerson();
    const older = { name: "Ada", timeZone: "", workStart: "", workEnd: "" };
    await ada.call("PUT", "profile", { ...older, quietStart: "22:00", quietEnd: "07:30" });
    published();

    assert.deepEqual((await ada.call("PUT", "profile", { ...older, name: "Ada L" })).body, {
      ok: true,
    });
    const quiet = { quietStart: "22:00", quietEnd: "07:30" };
    const kept = { ...older, name: "Ada L", title: "", ...quiet, awayUntil: "" };
    assert.deepEqual((await ada.call("GET", "profile")).body.profile, kept);

    await ada.call("PUT", "profile", { ...kept, quietEnd: "08:00" });
    const cleared = { ...kept, quietStart: "", quietEnd: "" };
    await ada.call("PUT", "profile", cleared);
    assert.deepEqual((await ada.call("GET", "profile")).body.profile, cleared);
    assert.deepEqual(
      published().map(({ data }) => data),
      [{ fields: ["name"] }, { fields: ["quiet_end"] }, { fields: ["quiet_start", "quiet_end"] }],
    );
    // The table keeps the rule too: a start and an end, or neither.
    await assert.rejects(
      superuser(`update profile set quiet_start = '22:00' where person_id = '${ada.person}'`),
      /profile_quiet_hours/,
    );
  });

  test("away until a day: kept by what an older page saves, and gone by itself as that day begins", async () => {
    const ada = await newPerson();
    const older = { name: "Ada", timeZone: "Pacific/Kiritimati", workStart: "", workEnd: "" };
    // The date where they are, which is the first on Earth to have it.
    const day = (ahead: number) =>
      new Date(Date.now() + 14 * 60 * 60_000 + ahead * 86_400_000).toISOString().slice(0, 10);
    const away = async () => (await ada.call("GET", "profile")).body.profile?.awayUntil;
    await ada.call("PUT", "profile", { ...older, awayUntil: day(1) });
    assert.equal(await away(), day(1));
    await ada.call("PUT", "profile", { ...older, name: "Ada L" });
    assert.equal(await away(), day(1));
    const changes = () => published().map(({ data }) => data);
    assert.deepEqual(changes(), [
      { fields: ["name", "time_zone", "away_until"] },
      { fields: ["name"] },
    ]);

    // As it stands in the row once that day has come: nobody has to take it away, and that is no change.
    await superuser(`update person set away_until = '${day(0)}' where id = '${ada.person}'`);
    assert.equal(await away(), "");
    await ada.call("PUT", "profile", { ...older, name: "Ada L", awayUntil: "" });
    // Nor is a day that has been, as a page says that was open all the while.
    await ada.call("PUT", "profile", { ...older, name: "Ada L", awayUntil: day(0) });
    await ada.call("PUT", "profile", { ...older, name: "Ada L", awayUntil: "0000-01-01" });
    assert.deepEqual(changes(), []);

    await ada.call("PUT", "profile", { ...older, name: "Ada L", awayUntil: day(9) });
    await ada.call("PUT", "profile", { ...older, name: "Ada L", awayUntil: "" });
    assert.equal(await away(), "");
    assert.deepEqual(changes(), [{ fields: ["away_until"] }, { fields: ["away_until"] }]);
  });

  test("no email when something waits: kept by what an older page saves", async (t) => {
    const ada = await newPerson();
    // Where the hub sends none, the page has no switch for it.
    assert.ok(!("waitingMail" in ((await ada.call("GET", "profile")).body.profile ?? {})));
    process.env.HUB_WAITS_QUEUE_URL = "https://sqs.test/waits";
    t.after(() => delete process.env.HUB_WAITS_QUEUE_URL);
    assert.equal((await ada.call("GET", "profile")).body.profile?.waitingMail, true);
    const older = { name: "Ada", timeZone: "", workStart: "", workEnd: "" };
    await ada.call("PUT", "profile", older);
    published();
    const mails = async () => (await ada.call("GET", "profile")).body.profile?.waitingMail;
    await ada.call("PUT", "profile", { ...older, waitingMail: false });
    assert.equal(await mails(), false);
    await ada.call("PUT", "profile", { ...older, name: "Ada L" });
    assert.equal(await mails(), false);
    await ada.call("PUT", "profile", { ...older, name: "Ada L", waitingMail: true });
    assert.equal(await mails(), true);
    assert.deepEqual(
      published().map(({ data }) => data),
      [{ fields: ["waiting_mail"] }, { fields: ["name"] }, { fields: ["waiting_mail"] }],
    );
  });

  test("a profile the hub does not take is refused, and changes nothing", async () => {
    const ada = await newPerson();
    const quiet = { quietStart: "22:00", quietEnd: "07:30" };
    const unset = { name: "", title: "", timeZone: "", workStart: "", workEnd: "" };
    const saved = { ...unset, ...quiet, awayUntil: "" };
    await ada.call("PUT", "profile", saved);
    published();
    const fine = { name: "Ada", timeZone: "UTC", workStart: "", workEnd: "" };
    for (const wrong of [
      {},
      { name: "Ada" },
      { ...fine, extra: true },
      { ...fine, name: 7 },
      { ...fine, name: "x".repeat(101) },
      { ...fine, title: 7 },
      { ...fine, title: "x".repeat(101) },
      { ...fine, title: "bad\ttitle" },
      { ...fine, timeZone: "Mars/Olympus" },
      { ...fine, timeZone: "+05:30" },
      { ...fine, timeZone: "Asia/Kolkata; drop table person" },
      { ...fine, workStart: "9am" },
      { ...fine, workEnd: "24:00" },
      { ...fine, ...quiet, quietStart: "10pm" },
      { ...fine, ...quiet, quietEnd: "24:00" },
      { ...fine, ...quiet, quietEnd: null },
      // One without the other, whether the other is empty or not there at all.
      { ...fine, quietStart: "23:00", quietEnd: "" },
      { ...fine, quietStart: "", quietEnd: "08:00" },
      { ...fine, quietStart: "23:00" },
      { ...fine, quietEnd: "" },
      { ...fine, awayUntil: "Monday" },
      { ...fine, awayUntil: "2099-02-30" },
      { ...fine, awayUntil: "+012026-01-01" },
      { ...fine, awayUntil: null },
      { ...fine, waitingMail: "no" },
      { ...fine, waitingMail: null },
    ]) {
      const refused = await ada.call("PUT", "profile", wrong);
      assert.deepEqual(
        [refused.status, refused.body.code],
        [400, "invalid_profile"],
        JSON.stringify(wrong),
      );
    }
    assert.deepEqual((await ada.call("GET", "profile")).body.profile, saved);
    assert.deepEqual(published(), []);
  });

  test("conversations: listed newest first, each started once, its eve session kept once", async () => {
    const ada = await newPerson();
    assert.deepEqual((await ada.call("GET", "conversations")).body, { conversations: [] });
    const [first, second] = [randomUUID(), randomUUID()];

    assert.deepEqual(
      (await ada.call("PUT", `conversations/${first}`, { title: " Plan the offsite " })).body,
      {
        ok: true,
      },
    );
    await ada.call("PUT", `conversations/${second}`, { title: "Hire a designer" });
    // A later message marks it active again; its title stays its first line.
    await ada.call("PUT", `conversations/${first}`, { title: "Book the venue" });

    const listed = (await ada.call("GET", "conversations")).body.conversations ?? [];
    assert.deepEqual(
      listed.map(({ id, title }) => [id, title]),
      [
        [first, "Plan the offsite"],
        [second, "Hire a designer"],
      ],
    );
    for (const { lastActive } of listed)
      assert.equal(new Date(lastActive).toISOString(), lastActive);
    assert.deepEqual((await ada.call("GET", `conversations/${first}`)).body, {
      conversation: { ...listed[0], session: null },
    });

    // eve's session, once its first message is accepted; the same again changes nothing.
    assert.deepEqual(
      (await ada.call("PATCH", `conversations/${first}`, { session: "ses_01abc-9" })).body,
      {
        ok: true,
      },
    );
    await ada.call("PATCH", `conversations/${first}`, { session: "ses_01abc-9" });
    assert.equal(
      (await ada.call("GET", `conversations/${first}`)).body.conversation?.session,
      "ses_01abc-9",
    );
    // One conversation is one eve session for life.
    const other = await ada.call("PATCH", `conversations/${first}`, { session: "ses_other" });
    assert.deepEqual([other.status, other.body.code], [409, "session_recorded"]);

    const events = published();
    const who = { version: 1, org: ada.org, person: ada.person };
    assert.deepEqual(events, [
      {
        ...who,
        id: eventId("conversation.started", ada.person, first),
        time: events[0]?.time,
        type: "conversation.started",
        data: { conversation: first },
      },
      {
        ...who,
        id: eventId("conversation.started", ada.person, second),
        time: events[1]?.time,
        type: "conversation.started",
        data: { conversation: second },
      },
      {
        ...who,
        id: eventId("conversation.changed", ada.person, first, "ses_01abc-9"),
        time: events[2]?.time,
        session: "ses_01abc-9",
        type: "conversation.changed",
        data: { conversation: first, fields: ["session_id"] },
      },
    ]);
    // Ids only: never a title, which is the person's own words.
    assert.doesNotMatch(JSON.stringify(events), /offsite|designer|venue/);
  });

  test("conversations: the older ones come a page at a time, each once, whatever changes meanwhile", async () => {
    const ada = await newPerson();
    const grace = await newPerson(ada.workosOrg);
    await grace.call("PUT", `conversations/${randomUUID()}`, { title: "Hers" });
    // Some at the very same moment, and some a millionth of a second apart.
    await db.superuser(
      `insert into conversation (org_id, person_id, id, title, last_active_at)
       select '${ada.org}', '${ada.person}', gen_random_uuid(), 'Chat ' || n,
              timestamptz '2026-12-01 10:00:00.000001Z' + (n / 3) * interval '1 microsecond'
       from generate_series(1, 230) n`,
    );
    type Page = { conversations: Conversation[]; next?: string };
    const read = async (before?: string) => {
      const query = before === undefined ? "" : `?before=${encodeURIComponent(before)}`;
      return (await ada.call("GET", `conversations${query}`)).body as unknown as Page;
    };
    const first = await read();
    assert.equal(first.conversations.length, 100);
    // One of the older ones is written in, and a new one begins.
    const second = await read(first.next);
    const moved = second.conversations[7]?.id ?? "";
    await ada.call("PUT", `conversations/${moved}`, { title: "Again" });
    await ada.call("PUT", `conversations/${randomUUID()}`, { title: "New" });
    const third = await read(second.next);
    assert.deepEqual([second.conversations.length, third.conversations.length], [100, 30]);
    assert.equal(third.next, undefined);
    const ids = [first, second, third].flatMap(({ conversations }) => conversations);
    assert.equal(new Set(ids.map(({ id }) => id)).size, 230);
    assert.ok(ids.every(({ title }) => title.startsWith("Chat ")));
    const noDay = `2026-99-99T00:00:00.000000Z_${moved}`;
    for (const bad of ["", "x", noDay, `${first.next}'`, "' or 1=1 --"]) {
      const { status, body } = await ada.call(
        "GET",
        `conversations?before=${encodeURIComponent(bad)}`,
      );
      assert.deepEqual([status, body.code], [400, "invalid_page"], bad);
    }
  });

  test("POST main begins the one main chat, also when asked twice at once, and it is the main agent's", async () => {
    const ada = await newPerson();
    eve = { ...noEve, ...new ChannelStandIn().channel };
    const [one, other] = await Promise.all([
      ada.call("POST", "main", {}),
      ada.call("POST", "main"),
    ]);
    assert.equal(one.status, 200);
    assert.deepEqual(other.body, one.body);
    const { conversation } = one.body;
    assert.deepEqual(conversation, {
      ...{ id: conversation?.id, title: "Main chat", lastActive: conversation?.lastActive },
      ...{ agent: ada.main, main: true, session: "session_1", earlier: [] },
    });
    assert.deepEqual(
      published().map(({ type, data }) => [type, data]),
      [["conversation.started", { conversation: conversation?.id }]],
    );
    assert.deepEqual((await ada.call("GET", `conversations/${conversation?.id}`)).body, one.body);
    // It has its session for the first message already, and keeps that.
    const path = `conversations/${conversation?.id}`;
    const { status, body } = await ada.call("PATCH", path, { session: "session_other" });
    assert.deepEqual([status, body.code], [409, "session_recorded"]);
  });

  test("no other chat takes a session of the main one, now or from before", async () => {
    const ada = await newPerson();
    const channel = new ChannelStandIn();
    eve = { ...noEve, ...channel.channel };
    await ada.call("POST", "main", {});
    channel.stranded.add("session_1");
    await ada.call("POST", "main", { over: "session_1" });
    const other = randomUUID();
    await ada.call("PUT", `conversations/${other}`, { title: "Trip" });
    for (const session of ["session_1", "session_2"]) {
      const { status, body } = await ada.call("PATCH", `conversations/${other}`, { session });
      assert.deepEqual([status, body.code], [409, "session_recorded"], session);
    }
    const its = await ada.call("PATCH", `conversations/${other}`, { session: "session_trip" });
    assert.equal(its.status, 200);
  });

  test("nor one of any other chat, also of one that worked for a shared chat they have left", async () => {
    const ada = await newPerson();
    const [trip, side, other] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [trip, side, other])
      await ada.call("PUT", `conversations/${id}`, { title: "Trip" });
    const take = async (id: string, session: string) => {
      const { status, body } = await ada.call("PATCH", `conversations/${id}`, { session });
      return [status, body.code];
    };
    assert.deepEqual(await take(trip, "session_trip"), [200, undefined]);
    assert.deepEqual(await take(side, "session_now"), [200, undefined]);
    const [own, shared] = [`'${ada.org}', '${ada.person}'`, randomUUID()];
    await superuser(`
      insert into shared_chat (org_id, started_by, id, title) values (${own}, '${shared}', 'Trip');
      insert into shared_chat_member (org_id, person_id, chat_id, left_at)
        values (${own}, '${shared}', now());
      insert into shared_chat_agent (org_id, person_id, chat_id, conversation_id)
        values (${own}, '${shared}', '${side}');
      update conversation set past_sessions = '{session_before}' where id = '${side}'`);
    for (const session of ["session_trip", "session_now", "session_before"])
      assert.deepEqual(await take(other, session), [409, "session_recorded"], session);
    assert.deepEqual(await take(other, "session_other"), [200, undefined]);
    assert.deepEqual(await take(other, "session_other"), [200, undefined], "its own stays");
  });

  test("POST main with { over } begins the next session once, and keeps the one before", async () => {
    const ada = await newPerson();
    const channel = new ChannelStandIn();
    eve = { ...noEve, ...channel.channel };
    const { conversation } = (await ada.call("POST", "main", {})).body;
    const works = await ada.call("POST", "main", { over: "session_1" });
    assert.deepEqual(works.body.conversation, conversation, "eve still takes messages for it");

    channel.stranded.add("session_1");
    const again = () => ada.call("POST", "main", { over: "session_1" });
    const next = { ...conversation, session: "session_2", earlier: ["session_1"] };
    for (const { status, body } of await Promise.all([again(), again()]))
      assert.deepEqual([status, body.conversation], [200, next]);
    assert.deepEqual((await again()).body.conversation, next);
    const other = await ada.call("POST", "main", { over: "session_of_another" });
    assert.deepEqual(other.body.conversation, next);

    for (const bad of [{ over: "" }, { over: 1 }, { over: "a b" }, { session: "session_2" }]) {
      const { status, body } = await ada.call("POST", "main", bad);
      assert.deepEqual([status, body.code], [400, "invalid_conversation"], JSON.stringify(bad));
    }
  });

  test("the list leaves out jobs, marks the main chat and always has it on the first page", async () => {
    const ada = await newPerson();
    eve = { ...noEve, ...new ChannelStandIn().channel };
    const { conversation } = (await ada.call("POST", "main", {})).body;
    const id = conversation?.id;
    await db.superuser(`update conversation set last_active_at = '2026-11-01Z' where id = '${id}'`);
    await db.superuser(
      `insert into conversation (org_id, person_id, id, title, kind, last_active_at)
       select '${ada.org}', '${ada.person}', gen_random_uuid(), kind || ' ' || n, kind,
              timestamptz '2026-12-01 10:00Z' + n * interval '1 minute'
         from generate_series(1, 150) n, unnest(array['chat', 'job']) kind`,
    );
    type Page = { conversations: Conversation[]; next?: string };
    const read = async (query = "") =>
      (await ada.call("GET", `conversations${query}`)).body as unknown as Page;
    const first = await read();
    assert.equal(first.conversations.length, 100);
    assert.deepEqual(
      first.conversations.filter(({ main }) => main).map((one) => one.id),
      [id],
    );
    const second = await read(`?before=${encodeURIComponent(first.next ?? "")}`);
    assert.equal(second.next, undefined);
    const all = [...first.conversations, ...second.conversations];
    assert.equal(all.length, 151, "each once");
    assert.equal(new Set(all.map((one) => one.id)).size, 151);
    assert.ok(all.every(({ title }) => !title.startsWith("job")));
    assert.ok(second.conversations.every((one) => !("main" in one) && !("earlier" in one)));
  });

  test("a conversation keeps the agent it began with, and goes to the main one when that is removed", async () => {
    const ada = await newPerson();
    const lawyer = await specialist(ada, "Lawyer");
    const cook = await specialist(ada, "Cook");
    const [withLawyer, withMain, older] = [randomUUID(), randomUUID(), randomUUID()];
    const withCook = randomUUID();
    const begin = (id: string, agent?: string) =>
      ada.call("PUT", `conversations/${id}`, { title: "Plans", ...(agent && { agent }) });
    assert.equal((await begin(withLawyer, lawyer)).status, 200);
    assert.equal((await begin(withCook, cook)).status, 200);
    assert.equal((await begin(withMain, ada.main)).status, 200);
    // As an older page starts one, which knows of no other agent.
    assert.equal((await begin(older)).status, 200);
    // Its next messages change nothing about whose it is.
    await begin(withLawyer);
    await begin(withLawyer, ada.main);

    const agents = async () => {
      const { conversations = [] } = (await ada.call("GET", "conversations")).body;
      return Object.fromEntries(conversations.map(({ id, agent }) => [id, agent]));
    };
    const rest = { [withCook]: cook, [withMain]: ada.main, [older]: ada.main };
    assert.deepEqual(await agents(), { ...rest, [withLawyer]: lawyer });
    const one = await ada.call("GET", `conversations/${withLawyer}`);
    assert.equal(one.body.conversation?.agent, lawyer);

    await ada.call("DELETE", `agents/${lawyer}`);
    assert.deepEqual(await agents(), { ...rest, [withLawyer]: ada.main });
  });

  test("a conversation begins only with a live agent of the person's own", async () => {
    const ada = await newPerson("org_01WITH");
    const grace = await newPerson("org_01WITH");
    const removed = await specialist(ada, "Old");
    await ada.call("DELETE", `agents/${removed}`);
    published();
    for (const [agent, status, code] of [
      [removed, 404, "agent_not_found"],
      [grace.main, 404, "agent_not_found"],
      [randomUUID(), 404, "agent_not_found"],
      ["main", 404, "agent_not_found"],
      [7, 400, "invalid_conversation"],
    ] as const) {
      const refused = await ada.call("PUT", `conversations/${randomUUID()}`, { title: "x", agent });
      assert.deepEqual([refused.status, refused.body.code], [status, code], String(agent));
    }
    assert.deepEqual((await ada.call("GET", "conversations")).body.conversations, []);
    assert.deepEqual(published(), []);
  });

  test("a conversation the hub does not take is refused, and changes nothing", async () => {
    const ada = await newPerson();
    const id = randomUUID();
    for (const wrong of [
      {},
      { title: "" },
      { title: "   " },
      { title: "x".repeat(81) },
      { title: "Tab\there" },
      { title: 7 },
      { title: "Fine", session: "ses_1" },
    ]) {
      const refused = await ada.call("PUT", `conversations/${id}`, wrong);
      assert.deepEqual(
        [refused.status, refused.body.code],
        [400, "invalid_conversation"],
        JSON.stringify(wrong),
      );
    }
    assert.deepEqual((await ada.call("GET", "conversations")).body.conversations, []);

    await ada.call("PUT", `conversations/${id}`, { title: "Plans" });
    published();
    for (const wrong of [
      {},
      { session: "" },
      { session: "ses 1" },
      { session: "ses_1; drop table conversation" },
      { session: "x".repeat(129) },
      { session: 7 },
      { session: "ses_1", title: "Renamed" },
    ]) {
      const refused = await ada.call("PATCH", `conversations/${id}`, wrong);
      assert.deepEqual(
        [refused.status, refused.body.code],
        [400, "invalid_conversation"],
        JSON.stringify(wrong),
      );
    }
    // Anything but one of the web app's ids is no conversation, rather than a database error.
    for (const missing of [randomUUID(), "c1", "' or 1=1 --", id.toUpperCase()]) {
      const path = `conversations/${encodeURIComponent(missing)}`;
      for (const [method, body] of [
        ["GET", undefined],
        ["PATCH", { session: "ses_1" }],
      ] as const) {
        const refused = await ada.call(method, path, body);
        assert.deepEqual(
          [refused.status, refused.body.code],
          [404, "conversation_not_found"],
          missing,
        );
      }
    }
    assert.deepEqual(
      (await ada.call("PUT", `conversations/${encodeURIComponent("c1")}`, { title: "x" })).body
        .code,
      "conversation_not_found",
    );
    assert.equal((await ada.call("GET", `conversations/${id}`)).body.conversation?.session, null);
    assert.deepEqual(published(), []);
  });

  test("nobody puts a session on their conversation that another person began, or nobody", async () => {
    const ada = await newPerson("org_01BEGAN");
    const grace = await newPerson("org_01BEGAN");
    const [hers, mine] = [randomUUID(), randomUUID()];
    await grace.call("PUT", `conversations/${hers}`, { title: "Private" });
    await grace.call("PATCH", `conversations/${hers}`, { session: "ses_private" });
    // Ada owns the team, and reads the ids of sessions in its audit log.
    await ada.call("PUT", `conversations/${mine}`, { title: "Mine" });
    begunBy.set("ses_nobodys", "");
    for (const session of ["ses_private", "ses_nobodys"]) {
      const { status, body } = await ada.call("PATCH", `conversations/${mine}`, { session });
      assert.deepEqual([status, body.code], [409, "session_not_theirs"], session);
    }
    assert.equal((await ada.call("GET", `conversations/${mine}`)).body.conversation?.session, null);
  });

  test("one person never reads or changes another's conversations, in their organization or another", async () => {
    const ada = await newPerson("org_01TALKS");
    const grace = await newPerson("org_01TALKS");
    const linus = await newPerson();
    const id = randomUUID();
    await ada.call("PUT", `conversations/${id}`, { title: "Ada's plan" });
    await ada.call("PATCH", `conversations/${id}`, { session: "ses_ada" });
    const before = await superuser(`select * from conversation where person_id = '${ada.person}'`);
    published();

    for (const other of [grace, linus]) {
      assert.deepEqual((await other.call("GET", "conversations")).body.conversations, []);
      assert.equal((await other.call("GET", `conversations/${id}`)).status, 404);
      assert.equal(
        (await other.call("PATCH", `conversations/${id}`, { session: "ses_mine" })).status,
        404,
      );
      // The same id from someone else is their own conversation, never Ada's.
      assert.deepEqual((await other.call("PUT", `conversations/${id}`, { title: "Mine" })).body, {
        ok: true,
      });
      assert.deepEqual(
        (await other.call("GET", "conversations")).body.conversations?.map(({ title }) => title),
        ["Mine"],
      );
    }
    assert.deepEqual(
      await superuser(`select * from conversation where person_id = '${ada.person}'`),
      before,
    );
    assert.deepEqual(
      (await ada.call("GET", "conversations")).body.conversations?.map(({ title }) => title),
      ["Ada's plan"],
    );
    assert.deepEqual(
      published().map(({ type, person }) => [type, person]),
      [
        ["conversation.started", grace.person],
        ["conversation.started", linus.person],
      ],
    );
  });

  test("skills: ours are put in and taken out, a copy is kept as it was sent, and each person has their own", async () => {
    const ada = await newPerson();
    const grace = await signedIn(ada.workosOrg, "user_01GRACE_SKILLS");
    const installed = async (who: typeof ada | typeof grace) =>
      (await who.call("GET", "skills")).body.ours?.flatMap((one) =>
        one.installed ? one.name : [],
      );
    assert.deepEqual(await installed(ada), []);
    assert.equal((await ada.call("PUT", "skills/weekly-report", {})).status, 200);
    assert.deepEqual(await installed(ada), ["weekly-report"]);
    assert.deepEqual(await installed(grace), []);
    assert.equal((await ada.call("PUT", "skills/no-such-skill", {})).status, 404);

    const text = "---\nname: brand-voice\ndescription: How we write\n---\nShort.";
    const files = [{ path: "SKILL.md", text }];
    assert.equal((await ada.call("PUT", "skills/brand-voice", { files })).status, 200);
    const { own } = (await ada.call("GET", "skills")).body;
    assert.deepEqual(own, [
      { name: "brand-voice", description: "How we write", hash: hashOf(files) },
    ]);
    assert.deepEqual((await grace.call("GET", "skills")).body.own, []);
    const refused = await ada.call("PUT", "skills/brand-voice", { files: [] });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, "invalid_skill");

    for (const name of ["weekly-report", "brand-voice", "brand-voice"])
      assert.equal((await ada.call("DELETE", `skills/${name}`)).status, 200);
    assert.deepEqual(await installed(ada), []);
    assert.deepEqual((await ada.call("GET", "skills")).body.own, []);
  });

  test("documents: the newest change first, at most 100, and one with the text of any version kept", async () => {
    const ada = await newPerson();
    const owner = { orgId: ada.org, personId: ada.person, role: "owner" as const };
    assert.deepEqual((await ada.call("GET", "documents")).body, { documents: [] });
    const make = (title: string) =>
      writeDocument(owner, { title, body: `# ${title}`, session: "ses_docs" });
    const { id } = await make("Hotels");
    const plan = await make("Plan");
    await editDocument(owner, id, { body: "# Rio" });

    const { documents = [] } = (await ada.call("GET", "documents")).body;
    const [updated] = documents.map((one) => one.updated as string);
    assert.deepEqual(documents, [
      { id, title: "Hotels", version: 2, updated },
      { id: plan.id, title: "Plan", version: 1, updated: documents[1]?.updated },
    ]);
    assert.ok(Date.parse(updated as string) > Date.now() - 60_000);

    const one = await ada.call("GET", `documents/${id}`);
    const { versions = [] } = one.body.document ?? {};
    assert.deepEqual(one.body.document, {
      ...{ id, title: "Hotels", version: 2, updated, body: "# Rio", versions },
    });
    assert.deepEqual(
      versions.map(({ n }) => n),
      [2, 1],
    );
    assert.ok(versions.every(({ at }) => new Date(at).toISOString() === at));
    // An older one: its text, and all else as it is.
    assert.deepEqual((await ada.call("GET", `documents/${id}?version=1`)).body.document, {
      ...one.body.document,
      body: "# Hotels",
    });

    const grace = await signedIn(ada.workosOrg, "user_01GRACE_DOCS");
    const linus = await newPerson();
    for (const [who, path] of [
      ...["3", "0", "-1", "1.0", "", "one", "99999999999"].map(
        (n) => [ada, `documents/${id}?version=${n}`] as const,
      ),
      [ada, `documents/${randomUUID()}`],
      [ada, "documents/mine"],
      [grace, `documents/${id}`],
      [linus, `documents/${id}?version=1`],
    ] as const) {
      const { status, body } = await who.call("GET", path);
      assert.deepEqual([status, body.code], [404, "document_not_found"], path);
    }
    assert.deepEqual((await grace.call("GET", "documents")).body.documents, []);

    for (let n = 0; n < 100; n++) await make(`Note ${n}`);
    const newest = (await ada.call("GET", "documents")).body.documents ?? [];
    assert.deepEqual([newest.length, newest[0]?.title], [100, "Note 99"]);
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

  type Browser = Awaited<ReturnType<typeof newPerson>>;
  type Fact = Parameters<typeof foldEvents>[1] extends Iterable<infer One> ? One : never;
  const APPROVE = [
    { id: "approve", label: "Approve" },
    { id: "deny", label: "Deny" },
  ];
  /** eve's events of one running turn, in order, as its stream gives them. */
  const turnOf = (...facts: [type: string, data: object][]) =>
    (
      [
        ["session.started", {}],
        ["turn.started", { turnId: "turn_1", cause: { policy: "system" }, follows: null }],
        ...facts,
      ] as const
    ).map(([type, data], line) => ({
      type,
      data,
      meta: { position: { line, index: 0 }, at: "2026-12-26T00:00:00.000Z", endOfLine: true },
    })) as unknown as Fact[];
  const asks = (interactionId: string, request: object): [string, object][] => [
    [
      "call.requested",
      {
        callId: `call_${interactionId}`,
        capability: { name: "gmail__GMAIL_SEND_EMAIL", kind: "tool" },
        input: {},
        owner: { runId: "run_1" },
      },
    ],
    [
      "interaction.opened",
      { interactionId, subject: { callId: `call_${interactionId}` }, request },
    ],
  ];
  const settles = (interactionId: string, outcome: string): [string, object] => [
    "interaction.settled",
    { interactionId, outcome },
  ];
  const SEND = {
    kind: "approval",
    prompt: "Send an email with Gmail?\nTo: grace@example.com",
    options: APPROVE,
  };

  /** What eve's hook does with the last of a session's events, or another of the same moment. */
  async function hears(
    browser: Browser,
    session: string,
    facts: Fact[],
    last = facts.at(-1) as Fact,
    more: Record<string, string> = {},
  ) {
    const { default: hook } = await import("#hooks/inbox.ts");
    const run = hook.events?.[last.type as "interaction.opened"] as
      | ((event: unknown, ctx: unknown) => Promise<void>)
      | undefined;
    const person = { orgId: browser.org, personId: browser.person, role: "member" as const };
    const caller = callerOf(person);
    const current = { ...caller, attributes: { ...caller.attributes, ...more } };
    await run?.(last, {
      session: { id: session, auth: { current } },
      view: foldEvents(emptySessionView(), facts),
      now: new Date(),
    });
  }
  /** An eve session with these events, and the answers it was given; read by so many at the same time. */
  function sessionWith(facts: Fact[] | Error, readers = 1) {
    let reading = 0;
    const given: { session: string; answers: unknown; options: Record<string, unknown> }[] = [];
    const attachSession = (session: string) => ({
      async *stream() {
        if (facts instanceof Error) throw facts;
        reading += 1;
        while (reading < readers) await new Promise((resolve) => setTimeout(resolve, 1));
        yield* facts;
      },
      async respond(answers: unknown, options: Record<string, unknown>) {
        given.push({ session, answers, options });
      },
    });
    eve = { ...noEve, attachSession };
    return given;
  }
  const itemIn = async (browser: Browser) =>
    (await browser.call("GET", "inbox")).body.open?.[0]?.id as string;

  test("what a chat asks waits in the Inbox and is counted, until it settles", async () => {
    const ada = await newPerson();
    const chat = randomUUID();
    await ada.call("PUT", `conversations/${chat}`, { title: "Write to Grace" });
    await ada.call("PATCH", `conversations/${chat}`, { session: "ses_write" });
    const facts: [string, object][] = asks("int_1", SEND);
    await hears(ada, "ses_write", turnOf(...facts));
    // The same event twice is one item, and a sign-in is no approval: its own card has it.
    await hears(ada, "ses_write", turnOf(...facts));
    await hears(ada, "ses_write", turnOf(...asks("int_2", { kind: "sign-in", prompt: "Sign in" })));

    const { open, decided } = (await ada.call("GET", "inbox")).body;
    const [{ id, since, ...item } = {}] = open ?? [];
    assert.equal(open?.length, 1);
    assert.match(String(id), /^[0-9a-f-]{36}$/);
    assert.ok(Math.abs(Date.now() - Date.parse(String(since))) < 60_000);
    assert.deepEqual(item, {
      kind: "approval",
      title: "",
      prompt: SEND.prompt,
      tool: "gmail__GMAIL_SEND_EMAIL",
      options: APPROVE,
      freeform: false,
      conversationId: chat,
      agent: ada.main,
    });
    assert.deepEqual(decided, []);
    assert.equal((await ada.call("GET", "frame")).body.inboxCount, 1);
    assert.deepEqual((await ada.call("GET", "today")).body.waiting, open);

    // Answered in the chat, or anywhere else: it is gone from here too.
    await hears(ada, "ses_write", turnOf(...facts, settles("int_1", "declined")));
    const after = (await ada.call("GET", "inbox")).body;
    assert.deepEqual(after.open, []);
    assert.equal(after.decided?.[0]?.title, "Send an email with Gmail?");
    assert.equal((await ada.call("GET", "frame")).body.inboxCount, 0);
  });

  test("the frame says what waits by its kind and its agent's name, and never a word of it", async () => {
    const ada = await newPerson();
    const chat = randomUUID();
    const agent = await specialist(ada, "Lawyer");
    await ada.call("PUT", `conversations/${chat}`, { title: "Secret plan", agent });
    await ada.call("PATCH", `conversations/${chat}`, { session: "ses_law" });
    await hears(ada, "ses_law", turnOf(...asks("int_1", SEND)));
    // In no chat the hub lists, so the main one's, which has no name yet.
    await hears(ada, "ses_new", turnOf(...asks("int_2", { kind: "question", prompt: "Which?" })));
    const { waiting, brief } = (await ada.call("GET", "frame")).body;
    const [{ id: second } = {}, { id: first } = {}] = waiting ?? [];
    assert.deepEqual(waiting, [
      { id: second, kind: "question", agent: "Atlas", conversationId: null },
      { id: first, kind: "approval", agent: "Lawyer", conversationId: chat },
    ]);
    assert.equal(brief, null);
  });

  test("a question of the Mac's waits until the person writes: in the same turn too, and no card's yes counts", async () => {
    const ada = await newPerson();
    const questions = [{ question: "Who for?", many: false, options: [] }];
    let line = 0;
    const at = (second: number, type: string, data: object) =>
      ({
        ...{ type, data },
        meta: {
          position: { line: line++, index: 0 },
          endOfLine: true,
          at: `2026-12-26T00:00:0${second}.000Z`,
        },
      }) as unknown as Fact;
    const says = (second: number, deliveryId: string, ...texts: string[]) => [
      at(second, "delivery.admitted", { deliveryId }),
      at(second, "delivery.consumed", {
        ...{ deliveryId, turnId: "turn_1" },
        parts: texts.map((text) => ({ kind: "text", text })),
      }),
    ];
    const asked = (second: number, callId: string) => [
      at(second, "call.requested", {
        ...{ callId, capability: { name: "mac_ask", kind: "tool" }, owner: { runId: "run_1" } },
        input: { text: "Who for?", questions },
      }),
    ];
    const turn = (facts: () => Fact[]) => [
      at(0, "session.started", {}),
      at(1, "turn.started", { turnId: "turn_1", cause: { deliveryId: "d1" }, follows: null }),
      ...says(1, "d1", "Write it"),
      at(2, "model.requested", { runId: "run_1", owner: { turnId: "turn_1" } }),
      ...facts(),
      at(9, "turn.settled", { turnId: "turn_1", outcome: "completed" }),
    ];
    await hears(
      ada,
      "ses_said",
      turn(() => [...asked(3, "q1"), ...says(4, "d2", "Investors")]),
    );
    assert.deepEqual((await ada.call("GET", "inbox")).body.open, []);
    // Asked again after what they wrote, twice the same: it waits, once.
    const again = () => [
      ...[...asked(3, "q1"), ...says(4, "d2", "Hm")],
      ...[...asked(5, "q2"), ...asked(6, "q3")],
    ];
    await hears(ada, "ses_asks", turn(again));
    const { open } = (await ada.call("GET", "inbox")).body;
    assert.deepEqual(
      open?.map(({ prompt, ask }) => [prompt, ask]),
      [["Who for?", { session: "ses_asks", questions }]],
    );
    // A yes to a card comes without words.
    const bob = await newPerson();
    await hears(
      bob,
      "ses_card",
      turn(() => [...asked(3, "q1"), ...says(4, "d2")]),
    );
    assert.equal((await bob.call("GET", "inbox")).body.open?.length, 1);
  });

  test("a question is an event once, without a word of it; an approval is another's", async () => {
    const ada = await newPerson();
    published();
    const prompt = "Which hotel in Goa?";
    const facts = turnOf(...asks("int_1", { kind: "question", prompt, title: "Goa" }));
    await hears(ada, "ses_event", facts);
    await hears(ada, "ses_event", facts);
    await hears(ada, "ses_event", turnOf(...asks("int_2", SEND)));
    // What their Mac asked is a question too.
    const mac = turnOf(
      ["model.requested", { runId: "run_1", owner: { turnId: "turn_1" } }],
      [
        "call.requested",
        {
          ...{ callId: "q1", capability: { name: "mac_ask", kind: "tool" } },
          ...{
            input: { text: prompt, questions: [{ question: prompt, options: [] }] },
            owner: { runId: "run_1" },
          },
        },
      ],
      ["turn.settled", { turnId: "turn_1", outcome: "completed" }],
    );
    await hears(ada, "ses_event_mac", mac);
    await hears(ada, "ses_event_mac", mac);
    const events = published().filter(({ type }) => type === "question.asked");
    const who = { version: 1, org: ada.org, person: ada.person, turn: "turn_1", data: {} };
    assert.deepEqual(
      events.map(({ time, type, ...rest }) => rest),
      [
        { ...who, id: eventId("question.asked", "ses_event", "int_1"), session: "ses_event" },
        {
          ...who,
          id: eventId("question.asked", "ses_event_mac", "turn_1"),
          session: "ses_event_mac",
        },
      ],
    );
  });

  test("one that ended without the person's answer is not listed as decided", async () => {
    const ada = await newPerson();
    const facts = asks("int_1", SEND);
    await hears(ada, "ses_stopped", turnOf(...facts));
    await hears(ada, "ses_stopped", turnOf(...facts, settles("int_1", "withdrawn")));
    const { open, decided } = (await ada.call("GET", "inbox")).body;
    assert.deepEqual([open, decided], [[], []]);
  });

  describe("a chat that finished, until the person has looked at it", () => {
    // Before now, as every turn that has ended.
    const START = Date.now() - 60 * 60_000;
    const at = (second: number) => new Date(START + second * 1000).toISOString();
    type Step = [second: number, type: string, data: object];
    const timed = (...steps: Step[]) =>
      steps.map(([second, type, data], line) => ({
        ...{ type, data },
        meta: { position: { line, index: 0 }, at: at(second), endOfLine: true },
      })) as unknown as Fact[];
    /** A turn from its first second to its last, begun by what the person wrote unless it is said otherwise. */
    const begins = (turnId: string, from: number, parts: object[] | "rest" = [{ text: "Go" }]) => {
      const deliveryId = `d_${turnId}`;
      const isRest = parts === "rest";
      const said = isRest ? [] : parts.map((part) => ({ kind: "text", ...part }));
      return [
        [from, "delivery.admitted", { deliveryId, ...(isRest && { reply: true }) }],
        [from, "turn.started", { turnId, cause: { deliveryId }, follows: null }],
        [from, "delivery.consumed", { deliveryId, turnId, parts: said }],
        [from, "model.requested", { runId: `r_${turnId}`, owner: { turnId } }],
      ] satisfies Step[];
    };
    const ends = (turnId: string, to: number, outcome = "completed", value = "Done."): Step[] => {
      const part = { partId: `p_${turnId}`, runId: `r_${turnId}` };
      return [
        [to, "content.completed", { ...part, kind: "text", phase: "reply", value }],
        [to, "turn.settled", { turnId, outcome, reply: [part.partId] }],
      ];
    };
    /** eve tells the hub of a turn's start and of its end. */
    async function takes(
      who: Browser,
      session: string,
      begun: Step[],
      ended: Step[] = [],
      more?: Record<string, string>,
    ) {
      const start = timed(...begun);
      await hears(who, session, start, start[1], more);
      if (ended.length) await hears(who, session, timed(...begun, ...ended), undefined, more);
    }
    async function chatOf(who: Browser, session: string, agent?: string) {
      const id = randomUUID();
      const title = "Secret plan";
      await who.call("PUT", `conversations/${id}`, { title, ...(agent && { agent }) });
      await who.call("PATCH", `conversations/${id}`, { session });
      return id;
    }
    const unseen = async (who: Browser) => (await who.call("GET", "frame")).body.unseen ?? [];
    const turns = async (who: Browser) => (await unseen(who)).map(({ turn }) => turn);
    const see = (who: Browser, chat: string, second: number) =>
      who.call("PUT", `conversations/${chat}/seen`, { at: at(second) });

    test("is marked with its turn and its agent, without a word of it, and not once it is seen", async () => {
      const ada = await newPerson();
      const lawyer = await specialist(ada, "Lawyer");
      const [mine, theirs] = [await chatOf(ada, "ses_f1"), await chatOf(ada, "ses_f2", lawyer)];
      assert.deepEqual(await unseen(ada), []);
      await takes(ada, "ses_f1", begins("turn_0", 0), ends("turn_0", 5));
      await takes(ada, "ses_f2", begins("turn_0", 0), ends("turn_0", 9, "failed"));
      const common = { turn: "turn_0", long: false, reminder: false };
      const hers = { ...common, conversationId: mine, agent: ada.main, name: "Atlas" };
      assert.deepEqual(await unseen(ada), [
        {
          ...{ ...common, conversationId: theirs, agent: lawyer, name: "Lawyer" },
          ...{ at: at(9), failed: true },
        },
        { ...hers, at: at(5), failed: false },
      ]);
      assert.deepEqual((await see(ada, theirs, 9)).body, { ok: true });
      assert.deepEqual(await unseen(ada), [{ ...hers, at: at(5), failed: false }]);
      await see(ada, mine, 5);
      assert.deepEqual(await unseen(ada), []);
      // Its next one is news again.
      await takes(ada, "ses_f1", begins("turn_1", 20), ends("turn_1", 25));
      assert.deepEqual(await turns(ada), ["turn_1"]);
    });

    test("seen as it ended, before the hub has noted that it did; and a late word of an older one", async () => {
      const ada = await newPerson();
      const chat = await chatOf(ada, "ses_race");
      await see(ada, chat, 5);
      await takes(ada, "ses_race", begins("turn_0", 0), ends("turn_0", 5));
      assert.deepEqual(await unseen(ada), []);
      await takes(ada, "ses_race", begins("turn_1", 10), ends("turn_1", 15));
      await see(ada, chat, 5);
      assert.deepEqual(await turns(ada), ["turn_1"]);
      await see(ada, chat, 15);
      await see(ada, chat, 5);
      assert.deepEqual(await unseen(ada), [], "never back");
    });

    test("not one that the person ended, or that waits for them or for their Mac", async () => {
      const ada = await newPerson();
      await chatOf(ada, "ses_over");
      const questions = [{ question: "Who for?", many: false, options: [] }];
      const asksOnMac: Step = [
        3,
        "call.requested",
        {
          ...{ callId: "q1", capability: { name: "mac_ask", kind: "tool" } },
          ...{ owner: { runId: "r_turn_0" }, input: { text: "Who for?", questions } },
        },
      ];
      for (const [why, begun, ended] of [
        ["stopped", begins("turn_0", 0), ends("turn_0", 5, "cancelled")],
        ["asks", [...begins("turn_0", 0), asksOnMac], ends("turn_0", 5)],
        [
          "asleep",
          begins("turn_0", 0),
          ends("turn_0", 5, "completed", "I found\n\nYour Mac is asleep."),
        ],
      ] as const) {
        await takes(ada, "ses_over", [...begun], [...ended]);
        assert.deepEqual(await unseen(ada), [], why);
      }
    });

    test("only the last turn counts: a next one takes the mark away, a dropped answer does not", async () => {
      const ada = await newPerson();
      await chatOf(ada, "ses_next");
      await takes(ada, "ses_next", begins("turn_0", 0), ends("turn_0", 5));
      await takes(ada, "ses_next", begins("turn_1", 6, []), ends("turn_1", 6, "cancelled"));
      await takes(ada, "ses_next", begins("turn_2", 7, "rest"), ends("turn_2", 7, "cancelled"));
      assert.deepEqual(await turns(ada), ["turn_0"]);
      await takes(ada, "ses_next", begins("turn_3", 8));
      assert.deepEqual(await unseen(ada), []);
    });

    test("is worth telling of after a minute of work, without what it waited for the person", async () => {
      const ada = await newPerson();
      await chatOf(ada, "ses_long");
      const isLong = async (turn: string, to: number, begun = begins(turn, 0)) => {
        await takes(ada, "ses_long", begun, ends(turn, to));
        const [one] = await unseen(ada);
        assert.equal(one?.turn, turn);
        return one?.long;
      };
      assert.equal(await isLong("turn_0", 59), false);
      assert.equal(await isLong("turn_1", 60), true);
      // Two asked at once, answered after 40 and 50 seconds: it waited for 50.
      const waited = async (turn: string) => {
        for (const [n, seconds] of [40, 50].entries())
          await superuser(
            `insert into inbox_item (org_id, person_id, session_id, turn_id, interaction_id, kind,
                                     status, outcome, opened_at, settled_at)
             values ('${ada.org}', '${ada.person}', 'ses_long', '${turn}', '${turn}_${n}', 'approval',
                     'settled', 'accepted', '${at(5)}', '${at(5 + seconds)}')`,
          );
      };
      await waited("turn_2");
      assert.equal(await isLong("turn_2", 109), false);
      await waited("turn_3");
      assert.equal(await isLong("turn_3", 110), true);
      // The rest of a reply that paused: a Mac is only called asleep after a minute.
      assert.equal(await isLong("turn_4", 0, begins("turn_4", 0, "rest")), true);
    });

    test("a reminder is told to a Mac app that takes one, as it comes or once that Mac is back", async (t) => {
      const ada = await newPerson();
      const owner = { orgId: ada.org, personId: ada.person };
      const chat = await chatOf(ada, "ses_tea");
      const comes = (turn: string, second: number) =>
        takes(ada, "ses_tea", begins(turn, second, "rest"), ends(turn, second), {
          reminder: "yes",
        });
      const macOn = async (reminds: boolean) => {
        const told: Down[] = [];
        const line = openLink(owner, "a1".repeat(32), undefined, true, true, reminds);
        const reader = line.getReader();
        t.after(() => reader.cancel());
        void (async () => {
          for (let next = await reader.read(); !next.done; next = await reader.read()) {
            const frame = new TextDecoder().decode(next.value);
            if (frame.startsWith("data: ")) told.push(JSON.parse(frame.slice(6)));
          }
        })();
        await tellReminder(owner);
        return async () => {
          await new Promise((resolve) => setImmediate(resolve));
          return told.splice(0).map((down) => down.type === "reminder" && down.ids);
        };
      };
      const mac = await macOn(true);
      assert.deepEqual(await mac(), [], "none yet");
      await comes("turn_0", 5);
      assert.deepEqual(await mac(), [[`${chat} turn_0`]]);
      // A turn of the agent's is the app's own to tell.
      await takes(ada, "ses_tea", begins("turn_1", 6), ends("turn_1", 90));
      assert.deepEqual(await mac(), []);
      await comes("turn_2", 100);
      await mac();
      const back = await macOn(true);
      assert.deepEqual(await back(), [[`${chat} turn_2`]], "it may have come while that was away");
      const older = await macOn(false);
      await comes("turn_3", 200);
      assert.deepEqual(await older(), [], "an app that does not say so would take it for a turn");

      // An hour before that one, and not looked at either.
      const milk = await chatOf(ada, "ses_milk");
      const before = [begins("turn_0", -3600, "rest"), ends("turn_0", -3600)] as const;
      await takes(ada, "ses_milk", ...before, { reminder: "yes" });

      const profile = { name: "", title: "", timeZone: "UTC", workStart: "", workEnd: "" };
      await ada.call("PUT", "profile", profile);
      const quiet = (from: string, to: string) =>
        superuser(
          `update profile set quiet_start = ${from}, quiet_end = ${to} where person_id = '${ada.person}'`,
        );
      const time = (ago: number) => `(now() at time zone 'UTC')::time - interval '${ago} minutes'`;
      await quiet(time(1), time(-2));
      assert.deepEqual(await (await macOn(true))(), [], "not in their quiet hours");
      await quiet(time(60), time(50));
      const rest = await (await macOn(true))();
      assert.deepEqual(rest, [[`${milk} turn_0`]], "nor after them, of what came in them");
      await quiet("null", "null");
      assert.deepEqual(await (await macOn(true))(), [[`${chat} turn_3`, `${milk} turn_0`]]);
      await see(ada, chat, 200);
      await see(ada, milk, -3600);
      assert.deepEqual(await (await macOn(true))(), [], "seen");
    });

    test("a brief's without a word of its own, and never one in no chat, or another person's", async () => {
      const ada = await newPerson();
      const [brief, chat] = [await chatOf(ada, "ses_brief"), await chatOf(ada, "ses_mine")];
      await superuser(`update conversation set kind = 'brief' where id = '${brief}'`);
      for (const session of ["ses_brief", "ses_slack"])
        await takes(ada, session, begins("turn_0", 0), ends("turn_0", 90));
      // Home says that it is there, and its own notification.
      const news = (await unseen(ada)) ?? [];
      assert.deepEqual(
        news.map(({ conversationId, long }) => [conversationId, long]),
        [[brief, false]],
      );
      await see(ada, brief, 90);
      assert.deepEqual(await unseen(ada), []);
      await takes(ada, "ses_mine", begins("turn_0", 0), ends("turn_0", 5));
      published();
      for (const other of [await newPerson(ada.workosOrg), await newPerson()]) {
        assert.deepEqual(await unseen(other), []);
        const refused = await see(other, chat, 5);
        assert.deepEqual([refused.status, refused.body.code], [404, "conversation_not_found"]);
        await takes(other, "ses_mine", begins("turn_1", 6));
      }
      assert.deepEqual(await turns(ada), ["turn_0"]);
      assert.deepEqual(published(), [], "what they looked at is no event");
    });

    test("seen takes the time a turn ended, and nothing else", async () => {
      const ada = await newPerson();
      const chat = await chatOf(ada, "ses_bad");
      const wrongs = [
        ...[{}, { at: 7 }, { at: "" }, { at: "soon" }, { at: null }, { at: "-004800-01-01" }],
        // It would hide all that ends until then.
        { at: new Date(Date.now() + 5 * 60_000).toISOString() },
        { at: at(5), agent: ada.main },
      ];
      for (const wrong of wrongs) {
        const refused = await ada.call("PUT", `conversations/${chat}/seen`, wrong);
        assert.deepEqual(
          [refused.status, refused.body.code],
          [400, "invalid_conversation"],
          JSON.stringify(wrong),
        );
      }
      for (const missing of [randomUUID(), "c1"])
        assert.equal((await see(ada, missing, 5)).body.code, "conversation_not_found");
    });
  });

  test("the Inbox hook never throws, whatever it is handed", async (t) => {
    const { default: hook } = await import("#hooks/inbox.ts");
    const log = t.mock.method(console, "error", () => {});
    const ada = await newPerson();
    const person = { orgId: ada.org, personId: ada.person, role: "member" as const };
    for (const type of ["interaction.opened", "interaction.settled", "turn.settled"] as const) {
      const run = hook.events?.[type] as unknown as (event: object, ctx: object) => Promise<void>;
      const session = { id: "ses_x", auth: { current: callerOf(person) } };
      await run({ type, data: {} }, { session, view: undefined, now: new Date() });
    }
    assert.deepEqual(
      log.mock.calls.map(({ arguments: [line, detail] }) => [
        line,
        (detail as { session: string }).session,
      ]),
      Array(3).fill(["inbox not kept", "ses_x"]),
    );
  });

  test("an answer from the Inbox reaches the turn that waits for it, as this person, once", async () => {
    const ada = await newPerson();
    const chat = randomUUID();
    const agent = await specialist(ada, "Lawyer");
    await ada.call("PUT", `conversations/${chat}`, { title: "Write to Grace", agent });
    await ada.call("PATCH", `conversations/${chat}`, { session: "ses_send" });
    const asked = asks("int_1", SEND);
    await hears(ada, "ses_send", turnOf(...asked));
    const id = await itemIn(ada);
    const given = sessionWith(turnOf(...asked), 2);
    // Two windows at once: one of them answers, and the other is told so.
    const both = await Promise.all([
      ada.call("POST", `inbox/${id}`, { optionId: "approve" }),
      ada.call("POST", `inbox/${id}`, { optionId: "approve" }),
    ]);
    assert.deepEqual(both.map(({ status, body }) => [status, body.status]).sort(), [
      [200, "already"],
      [200, "ok"],
    ]);
    assert.equal(
      (await ada.call("POST", `inbox/${id}`, { optionId: "deny" })).body.status,
      "already",
    );
    const who = callerOf({ orgId: ada.org, personId: ada.person, role: "owner" });
    assert.deepEqual(given, [
      {
        session: "ses_send",
        answers: [{ interactionId: "int_1", optionId: "approve" }],
        options: {
          // With its chat's agent, for an answer that comes too late and begins a turn of its own.
          auth: { ...who, attributes: { ...who.attributes, agent_id: agent } },
          idempotencyKey: eventId("inbox.answer", id, "approve"),
        },
      },
    ]);
    // Decided at once, before eve's hook has heard of it; the hook then keeps what was chosen.
    for (const heard of [false, true]) {
      if (heard) await hears(ada, "ses_send", turnOf(...asked, settles("int_1", "accepted")));
      const { open, decided } = (await ada.call("GET", "inbox")).body;
      assert.deepEqual(open, []);
      assert.deepEqual(
        decided?.map(({ id: _, at: __, ...one }) => one),
        [
          {
            ...{ title: "Send an email with Gmail?", tool: "gmail__GMAIL_SEND_EMAIL" },
            // Whose it was and where, so that it can be opened again.
            ...{ choice: "Approve", conversationId: chat, agent },
          },
        ],
      );
    }
  });

  test("an answer nothing waits for is never sent: eve would make it a new message", async () => {
    const ada = await newPerson();
    const facts = asks("int_1", SEND);
    await hears(ada, "ses_gone", turnOf(...facts));
    const id = await itemIn(ada);
    // Settled, but this hub went down before its hook ran.
    const given = sessionWith(turnOf(...facts, settles("int_1", "withdrawn")));
    const answered = await ada.call("POST", `inbox/${id}`, { optionId: "approve" });
    assert.deepEqual([answered.status, answered.body.status], [200, "already"]);
    assert.deepEqual(given, []);
    assert.equal((await ada.call("GET", "frame")).body.inboxCount, 0);
  });

  test("one the chat has answered no longer waits, though eve still holds the step for another", async () => {
    const ada = await newPerson();
    const both = [...asks("int_1", SEND), ...asks("int_2", { ...SEND, prompt: "Send another?" })];
    await hears(ada, "ses_two", turnOf(...both.slice(0, 2)));
    await hears(ada, "ses_two", turnOf(...both));
    const { open } = (await ada.call("GET", "inbox")).body;
    const first = open?.find(({ prompt }) => prompt === SEND.prompt)?.id;
    const value = { optionId: "deny" };
    const answered = turnOf(
      ...both,
      ["response.submitted", { responseId: "r1", interactionId: "int_1", deliveryId: "d1", value }],
      ["response.admitted", { responseId: "r1" }],
    );
    // Its hook has not run yet: a yes from here must not replace the no.
    const given = sessionWith(answered);
    const late = await ada.call("POST", `inbox/${first}`, { optionId: "approve" });
    assert.deepEqual([late.body.status, given], ["already", []]);
    await superuser(`update inbox_item set status = 'open', outcome = null where id = '${first}'`);
    await hears(ada, "ses_two", answered);
    const after = (await ada.call("GET", "inbox")).body;
    assert.deepEqual(
      after.open?.map(({ prompt }) => prompt),
      ["Send another?"],
    );
    assert.deepEqual(
      after.decided?.map(({ id, choice }) => [id, choice]),
      [[first, "Deny"]],
    );
  });

  test("one in a conversation that eve can no longer go on with is closed, not asked for ever", async () => {
    const { SessionStrandedError } = await import("eve/channels");
    const ada = await newPerson();
    const facts = turnOf(...asks("int_1", SEND));
    await hears(ada, "ses_stranded", facts);
    const id = await itemIn(ada);
    const stranded = Object.assign(Object.create(SessionStrandedError.prototype), {
      message: "built by another eve",
    });
    const attachSession = () => ({
      async *stream() {
        yield* facts;
      },
      respond: () => Promise.reject(stranded),
    });
    eve = { ...noEve, attachSession };
    const answered = await ada.call("POST", `inbox/${id}`, { optionId: "approve" });
    assert.deepEqual([answered.status, answered.body.status], [200, "already"]);
    const { open, decided } = (await ada.call("GET", "inbox")).body;
    assert.deepEqual([open, decided], [[], []]);
  });

  test("a choice Postgres could not keep as it is still reaches the Inbox", async () => {
    const ada = await newPerson();
    const options = [{ id: "a", label: "One\u0000\ud800" }];
    await hears(ada, "ses_odd", turnOf(...asks("int_1", { ...SEND, options })));
    const [item] = (await ada.call("GET", "inbox")).body.open ?? [];
    assert.deepEqual(item?.options, [{ id: "a", label: "One\ufffd\ufffd" }]);
  });

  test("an answer that did not reach eve leaves the item open to answer again", async (t) => {
    const ada = await newPerson();
    const facts = turnOf(...asks("int_1", SEND));
    await hears(ada, "ses_down", facts);
    const id = await itemIn(ada);
    t.mock.method(console, "error", () => {});
    sessionWith(new Error("the stream is down"));
    const unread = await ada.call("POST", `inbox/${id}`, { optionId: "approve" });
    assert.deepEqual([unread.status, unread.body.code], [503, "answer_not_sent"]);
    const keys: string[] = [];
    const attachSession = () => ({
      async *stream() {
        yield* facts;
      },
      respond: (_answers: unknown, { idempotencyKey }: { idempotencyKey: string }) => {
        keys.push(idempotencyKey);
        return Promise.reject(new Error("the database is down"));
      },
    });
    eve = { ...noEve, attachSession };
    for (const optionId of ["approve", "approve", "deny"]) {
      const unsent = await ada.call("POST", `inbox/${id}`, { optionId });
      assert.deepEqual([unsent.status, unsent.body.code], [503, "answer_not_sent"]);
    }
    // eve takes a key once, whatever comes with it: the same answer again is one, another is not.
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[0], keys[2]);
    assert.equal(await itemIn(ada), id);
    assert.equal((await ada.call("GET", "frame")).body.inboxCount, 1);
  });

  test("an answer that is not one of those offered is refused; own words only where asked for", async () => {
    const ada = await newPerson();
    const question = { kind: "question", prompt: "Which one?", options: [{ id: "a", label: "A" }] };
    await hears(ada, "ses_ask", turnOf(...asks("int_1", SEND)));
    const approval = await itemIn(ada);
    for (const bad of [
      {},
      { optionId: "do_anything" },
      { optionId: "approve", text: "and this" },
      { text: "yes" },
      { optionId: "approve", extra: true },
    ]) {
      const refused = await ada.call("POST", `inbox/${approval}`, bad);
      assert.deepEqual([refused.status, refused.body.code], [400, "invalid_answer"]);
    }
    const facts = turnOf(...asks("int_2", { ...question, allowFreeform: true }));
    await hears(ada, "ses_ask", facts);
    const own = await itemIn(ada);
    assert.notEqual(own, approval);
    for (const text of ["", "   ", "x".repeat(4001), "nul\u0000"]) {
      assert.equal((await ada.call("POST", `inbox/${own}`, { text })).status, 400);
    }
    const given = sessionWith(facts);
    assert.equal((await ada.call("POST", `inbox/${own}`, { text: " Neither " })).body.status, "ok");
    assert.deepEqual(given[0]?.answers, [{ interactionId: "int_2", text: "Neither" }]);
    assert.equal((await ada.call("GET", "inbox")).body.decided?.[0]?.choice, "Neither");
  });

  test("one person never sees or answers what another is asked", async () => {
    const ada = await newPerson("org_01ASKED");
    await hears(ada, "ses_ada", turnOf(...asks("int_1", SEND)));
    const id = await itemIn(ada);
    for (const other of [await newPerson("org_01ASKED"), await newPerson()]) {
      const { open, decided } = (await other.call("GET", "inbox")).body;
      assert.deepEqual([open, decided], [[], []]);
      assert.deepEqual((await other.call("GET", "today")).body.waiting, []);
      assert.equal((await other.call("GET", "frame")).body.inboxCount, 0);
      const refused = await other.call("POST", `inbox/${id}`, { optionId: "approve" });
      assert.deepEqual([refused.status, refused.body.code], [404, "inbox_item_not_found"]);
    }
    assert.equal((await ada.call("POST", "inbox/not-an-id", { optionId: "approve" })).status, 404);
    assert.equal(await itemIn(ada), id);
  });

  test("what somebody's own app asks is theirs alone, also in a chat that works for a shared one", async () => {
    const [ada, ben] = [await newPerson("org_01PLANS"), await newPerson("org_01PLANS")];
    await hears(ada, "ses_plan", turnOf(...asks("int_1", { ...SEND, kind: "question" })));
    const id = await itemIn(ada);
    const macPrompt = { kind: "plan", plan: "Book it" };
    const input = JSON.stringify({ call: "p1", text: "Book it", prompt: macPrompt });
    await superuser(
      `update inbox_item set tool_name = 'mac_prompt', tool_input = '${input}' where id = '${id}'`,
    );
    const chat = randomUUID();
    assert.equal((await ada.call("PUT", `conversations/${chat}`, { title: "Trip" })).status, 200);
    await superuser(`update conversation set session_id = 'ses_plan' where id = '${chat}'`);
    await superuser(
      `with shared as (insert into shared_chat (org_id, id, title, started_by)
                       values ('${ada.org}', gen_random_uuid(), 'Trip', '${ada.person}') returning id),
            members as (insert into shared_chat_member (org_id, chat_id, person_id)
                     select '${ada.org}', id, p::uuid
                       from shared, unnest(array['${ada.person}', '${ben.person}']) p)
       insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
       select '${ada.org}', id, '${ada.person}', '${chat}' from shared`,
    );
    const [mine] = (await ada.call("GET", "inbox")).body.open ?? [];
    assert.deepEqual([mine?.id, mine?.macPrompt], [id, macPrompt]);
    assert.deepEqual((await ben.call("GET", "inbox")).body.open, []);
    const yes = { optionId: "approve" };
    assert.equal((await ben.call("POST", `inbox/${id}`, yes)).status, 404);
    // Nor hers from anywhere but the app that asked.
    const refused = await ada.call("POST", `inbox/${id}`, yes);
    assert.deepEqual([refused.status, refused.body.code], [409, "mac_not_connected"]);
    assert.equal(await itemIn(ada), id);
  });

  test("today: the brief of this day where the person is, and what finished this week", async () => {
    const ada = await newPerson();
    const empty = (await ada.call("GET", "today")).body;
    assert.deepEqual(empty, {
      ...{ waiting: [], brief: null, failed: null, timeZone: "", finished: [] },
      schedule: "unavailable",
    });
    // Kiritimati is a day ahead of Pago Pago at every hour, so one of the two briefs is not today's.
    await superuser(
      `update person set time_zone = 'Pacific/Kiritimati' where id = '${ada.person}'`,
    );
    const chat = randomUUID();
    await ada.call("PUT", `conversations/${chat}`, { title: "Brief" });
    for (const [zone, text] of [
      ["Pacific/Kiritimati", "Two invoices are due"],
      ["Pacific/Pago_Pago", "Yesterday's"],
    ]) {
      await superuser(
        `insert into brief (org_id, person_id, brief_date, conversation_id, items)
         values ('${ada.org}', '${ada.person}', (now() at time zone '${zone}')::date, '${chat}',
                 '${JSON.stringify([{ text, href: `/chat/${chat}` }]).replaceAll("'", "''")}')`,
      );
    }
    const chats = [];
    for (const [title, summary, days, kind] of [
      ["Invoices", "All three are paid.", 1, "chat"],
      ["Old", "Done long ago.", 8, "chat"],
      ["Still going", "", 0, "chat"],
      ["Morning brief", "Two invoices are due", 0, "brief"],
    ] as const) {
      const id = randomUUID();
      chats.push(id);
      await superuser(
        `insert into conversation (org_id, person_id, id, title, last_summary, kind, turn_updated_at)
         values ('${ada.org}', '${ada.person}', '${id}', '${title}', '${summary}', '${kind}',
                 now() - interval '${days} days')`,
      );
    }
    // What the main agent handed off counts once it is done: a job, or a routine in its chat.
    const lawyer = await specialist(ada, "Lawyer");
    const jobs = [];
    for (const [title, state, kind] of [
      ["Contract", "done", "job"],
      ["Still at it", "working", "job"],
      ["Broke off", "failed", "job"],
      ["Every Friday", "done", "chat"],
      ["Every hour", "working", "chat"],
    ] as const) {
      const id = randomUUID();
      jobs.push(id);
      await superuser(
        `with one as (insert into conversation (org_id, person_id, id, title, last_summary, kind, agent_id,
                                                turn_updated_at, last_active_at)
                      values ('${ada.org}', '${ada.person}', '${id}', '${title}', 'Read.', '${kind}',
                              '${lawyer}', now() - interval '${2 + jobs.length} days', now()))
         insert into job (org_id, person_id, conversation_id, asked_in, state, why, seat, work)
         values ('${ada.org}', '${ada.person}', '${id}', '${chat}', '${state}',
                 ${state === "failed" ? "'error'" : "null"}, 'claude', 'mac')`,
      );
    }
    // An hourly look at their apps is told in the main chat and seen nowhere else.
    await superuser(
      `with one as (insert into conversation (org_id, person_id, id, title, last_summary, kind, turn_updated_at)
                    values ('${ada.org}', '${ada.person}', '${randomUUID()}', 'A look', 'x', 'job', now())
                    returning id)
       insert into job (org_id, person_id, conversation_id, asked_in, state, look, seat, work)
       select '${ada.org}', '${ada.person}', id, '${chat}', 'done', true, 'claude', 'mac' from one`,
    );
    const { brief, finished } = (await ada.call("GET", "today")).body;
    assert.deepEqual(brief, { conversationId: chat, items: ["Two invoices are due"] });
    const ofLawyer = { summary: "Read.", agent: lawyer };
    assert.deepEqual(
      finished?.map(({ at, ...one }) => one),
      [
        { id: chats[0], title: "Invoices", summary: "All three are paid.", agent: ada.main },
        { id: jobs[0], title: "Contract", ...ofLawyer },
        { id: jobs[3], title: "Every Friday", ...ofLawyer },
      ],
    );
    // In the list of chats none of them stands: each is in that of the chat that asked for it.
    const listed = (await ada.call("GET", "conversations")).body.conversations ?? [];
    assert.deepEqual(listed.map(({ title }) => title).sort(), [
      ...["Brief", "Invoices", "Morning brief", "Old", "Still going"],
    ]);

    // Once the brief was said in the main chat, it is there alone, and read as soon as they have looked there.
    const own = chats[3];
    await superuser(`update conversation set main = true where id = '${chat}'`);
    await superuser(`update conversation set session_id = 'ses_brief' where id = '${own}'`);
    await superuser(
      `update brief set session_id = 'ses_brief' where person_id = '${ada.person}'
          and brief_date = (select max(brief_date) from brief where person_id = '${ada.person}')`,
    );
    const isListed = async () =>
      (await ada.call("GET", "conversations")).body.conversations?.some(({ id }) => id === own);
    assert.equal(await isListed(), false);
    const { body: frame } = await ada.call("GET", "frame");
    assert.deepEqual([frame.brief, frame.briefIn], [own, chat]);
    for (const [seen, read] of [
      ["now() - interval '1 hour'", undefined],
      ["now()", true],
    ] as const) {
      await superuser(`update conversation set seen_at = ${seen} where id = '${chat}'`);
      assert.equal((await ada.call("GET", "today")).body.brief?.read, read);
    }
    // While it could not be said there, it stands in its own.
    await superuser(`update brief set conversation_id = '${own}' where session_id = 'ses_brief'`);
    assert.equal(await isListed(), true);
    const { body: before } = await ada.call("GET", "frame");
    assert.deepEqual([before.brief, before.briefIn], [own, undefined]);
  });

  test("usage: their own replies of our cloud this month, and the days each agent worked", async (t) => {
    const ada = await newPerson();
    const lawyer = await specialist(ada, "Lawyer");
    const idle = await specialist(ada, "Idle");
    const gone = await specialist(ada, "Gone");
    await superuser(`update agent set removed_at = now() where id = '${gone}'`);
    const mate = await newPerson(ada.workosOrg);
    // An owner may read the whole team's rows, and still gets only their own here.
    assert.equal(
      (await superuser(`select 1 from person where id = '${ada.person}' and role = 'owner'`))
        .length,
      1,
    );
    // Just past midnight on the 1st of January where she is, and still December in UTC.
    await superuser(`update person set time_zone = 'Asia/Kolkata' where id = '${ada.person}'`);
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T19:00:00Z") });
    const none = Array(7).fill(false);
    const empty = await ada.call("GET", "usage");
    assert.deepEqual(empty.body, {
      ...{ cloudReplies: 0, agents: { [ada.main]: none, [lawyer]: none, [idle]: none } },
    });
    const turn = (
      at: string,
      more: { who?: typeof ada; agent?: string; body?: string; out?: number } = {},
    ) => {
      const { who = ada, agent, body = "cloud", out = 5 } = more;
      return superuser(
        `insert into usage_ledger (event_id, occurred_at, org_id, person_id, agent_id, session_id, turn_id,
                                   body, model, input_tokens, output_tokens)
         values (gen_random_uuid(), '${at}', '${who.org}', '${who.person}',
                 ${agent ? `'${agent}'` : "null"}, 's', 't', '${body}', 'm', 1, ${out})`,
      );
    };
    // This month there, on the main agent, which a brief's row does not name.
    await turn("2026-12-31T18:45:00Z");
    // Nothing was written, though it worked.
    await turn("2026-12-31T18:46:00Z", { out: 0 });
    // Last month there, and yesterday.
    await turn("2026-12-31T18:15:00Z", { agent: lawyer });
    // On her own plan: work, and none of our cloud's.
    await turn("2026-12-25T18:45:00Z", { agent: lawyer, body: "local", out: 0 });
    // The day before the first of the seven, and by somebody who is gone or somebody else.
    await turn("2026-12-25T18:15:00Z", { agent: lawyer });
    await turn("2026-12-31T18:50:00Z", { agent: gone });
    await turn("2026-12-31T18:50:00Z", { who: mate });
    const { body } = await ada.call("GET", "usage");
    assert.deepEqual(body, {
      cloudReplies: 2,
      agents: {
        [ada.main]: [...none.slice(1), true],
        [lawyer]: [true, false, false, false, false, true, false],
        [idle]: none,
      },
    });
  });

  test("the brief's time: kept with its days, turned off, and a refusal passed on", async (t) => {
    const ada = await newPerson();
    const off = await ada.call("PUT", "brief", { time: "09:00" });
    assert.deepEqual([off.status, off.body.code], [404, "not_configured"]);
    const QUEUE = "ap-south-1:123456789012:hub-test-schedules.fifo";
    Object.assign(process.env, {
      HUB_SCHEDULER_GROUP: "hub-test",
      HUB_SCHEDULER_QUEUE_ARN: `arn:aws:sqs:${QUEUE}`,
      HUB_SCHEDULER_ROLE_ARN: "arn:aws:iam::123456789012:role/hub-test-scheduler-delivery",
    });
    t.after(() => {
      for (const name of ["GROUP", "QUEUE_ARN", "ROLE_ARN"])
        delete process.env[`HUB_SCHEDULER_${name}`];
    });
    assert.equal((await ada.call("GET", "today")).body.schedule, null);
    for (const bad of [{}, { time: "9" }, { time: "24:00" }, { time: "09:00", days: [1] }]) {
      const refused = await ada.call("PUT", "brief", bad);
      assert.deepEqual([refused.status, refused.body.code], [400, "invalid_brief"]);
    }
    const asked: unknown[][] = [];
    let output: object = { status: "on" };
    const invokeTool = async (...given: unknown[]) => {
      asked.push(given);
      return { outcome: "completed", output, modelOutput: output };
    };
    eve = { ...noEve, invokeTool };
    const auth = callerOf({ orgId: ada.org, personId: ada.person, role: "owner" });
    assert.deepEqual((await ada.call("PUT", "brief", { time: "09:00" })).body, { ok: true });
    assert.deepEqual(asked.pop(), ["morning_brief", { action: "set", time: "09:00" }, { auth }]);

    const expression = { type: "cron", cron: "5 9 * * 1,5", timezone: "Asia/Kolkata" };
    await superuser(
      `insert into schedule (org_id, person_id, collection, namespace, name, expression,
                             expression_json, time_zone, payload, creator, clock_name)
       values ('${ada.org}', '${ada.person}', 'brief', 'n', 'morning-brief', '${expression.cron}',
               '${JSON.stringify(expression)}', '${expression.timezone}', '{}', '{}', 's-1')`,
    );
    assert.deepEqual((await ada.call("GET", "today")).body.schedule, {
      time: "09:05",
      days: [1, 5],
    });
    // What it looks at first, and why it would be skipped: both as agent/schedules/brief.ts has them.
    await superuser(
      `update schedule set payload = '{"envelope": {"payload": {"focus": "invoices"}}}'
        where person_id = '${ada.person}'`,
    );
    const quiet = (start: string, end: string) =>
      superuser(
        `update profile set quiet_start = ${start}, quiet_end = ${end} where person_id = '${ada.person}'`,
      );
    const schedule = async () => (await ada.call("GET", "today")).body.schedule;
    const plain = { time: "09:05", days: [1, 5], focus: "invoices" };
    assert.deepEqual(await schedule(), plain);
    await quiet("'22:00'", "'09:30'");
    assert.deepEqual(await schedule(), { ...plain, skipped: "quiet" });
    await quiet("null", "null");
    const main = `where kind = 'main' and person_id = '${ada.person}'`;
    await superuser(`update agent set paused_at = now() ${main}`);
    assert.deepEqual(await schedule(), { ...plain, skipped: "off" });
    await superuser(`update agent set paused_at = null ${main}`);

    // Today's failed: it says so, and leads to its chat once there is one. Yesterday's is over.
    const failed = async () => (await ada.call("GET", "today")).body.failed;
    const [{ id: scheduleId }] = (await superuser<{ id: string }>(
      `select id from schedule where person_id = '${ada.person}'`,
    )) as [{ id: string }];
    const ran = (execution: string, days: number, status: string) =>
      superuser(
        `insert into schedule_occurrence (schedule_id, execution_id, org_id, person_id, scheduled_at, status)
         values ('${scheduleId}', '${execution}', '${ada.org}', '${ada.person}',
                 now() - interval '${days} days', '${status}')`,
      );
    await ran("tick:old", 2, "failed");
    assert.equal(await failed(), null);
    await ran("tick:new", 0, "failed");
    assert.deepEqual(await failed(), { conversationId: null });
    const chat = briefConversationId(scheduleId, "tick:new");
    await superuser(
      `insert into conversation (org_id, person_id, id, session_id, title, kind)
       values ('${ada.org}', '${ada.person}', '${chat}', 'ses_failed', 'Brief', 'brief')`,
    );
    assert.deepEqual(await failed(), { conversationId: chat });
    // Today's waits for their Mac app: it says so while that is closed. Yesterday's will not come.
    await superuser(`delete from schedule_occurrence where schedule_id = '${scheduleId}'`);
    await ran("tick:old", 2, "waiting");
    assert.deepEqual(await schedule(), plain);
    await ran("tick:new", 0, "waiting");
    assert.deepEqual(await schedule(), { ...plain, waits: true });
    // In their quiet hours the brief is dropped as the app opens, so nothing waits for it then.
    const now = `(now() at time zone '${expression.timezone}')::time`;
    await quiet(`${now} - interval '1 minute'`, `${now} + interval '2 minutes'`);
    assert.doesNotMatch(JSON.stringify(await schedule()), /waits/);
    await quiet("null", "null");
    const line = openLink(
      { orgId: ada.org, personId: ada.person },
      "a1".repeat(32),
      () => {},
      false,
    );
    assert.deepEqual(await schedule(), plain);
    await line.cancel();
    // A new time is not a new choice of days.
    await ada.call("PUT", "brief", { time: "10:30" });
    assert.deepEqual(asked.pop()?.[1], { action: "set", time: "10:30", days: [1, 5] });
    await ada.call("PUT", "brief", { time: null });
    assert.deepEqual(asked.pop()?.[1], { action: "stop" });
    output = { status: "refused", reason: "Their time zone is not known." };
    const refused = await ada.call("PUT", "brief", { time: "10:30" });
    assert.deepEqual([refused.status, refused.body.code], [409, "brief_refused"]);

    // Turn on from a computer: its time zone is used only while the person has none.
    output = { status: "on" };
    const zone = async () => (await ada.call("GET", "today")).body.timeZone;
    const mars = await ada.call("PUT", "brief", { time: "09:00", timeZone: "Mars/Olympus" });
    assert.deepEqual([mars.status, mars.body.code], [400, "invalid_brief"]);
    assert.equal(await zone(), "");
    await ada.call("PUT", "brief", { time: "09:00", timeZone: "Asia/Kolkata" });
    assert.equal(await zone(), "Asia/Kolkata");
    await ada.call("PUT", "brief", { time: "09:00", timeZone: "Europe/London" });
    assert.equal(await zone(), "Asia/Kolkata");
  });

  test("a request from another site, or with no origin, is refused on every changing route", async () => {
    const ada = await newPerson();
    const changes: [string, string, object][] = [
      ["POST", "agents", { name: "Evil" }],
      ["PATCH", `agents/${ada.main}`, { name: "Evil" }],
      ["DELETE", `agents/${ada.main}`, {}],
      ["PUT", "profile", { name: "Evil", timeZone: "", workStart: "", workEnd: "" }],
      ["PUT", `conversations/${randomUUID()}`, { title: "Evil" }],
      ["PATCH", `conversations/${randomUUID()}`, { session: "ses_evil" }],
      ["PUT", `conversations/${randomUUID()}/seen`, { at: new Date().toISOString() }],
      ["POST", `inbox/${randomUUID()}`, { optionId: "approve" }],
      ["PUT", "brief", { time: "09:00" }],
      ["POST", "schedules", { kind: "reminder", text: "Evil", at: "2027-01-01T09:00" }],
      ["PATCH", `schedules/${randomUUID()}`, { on: false }],
      ["DELETE", `schedules/${randomUUID()}`, {}],
    ];
    for (const [method, path, body] of changes) {
      for (const origin of ["https://evil.example", null]) {
        const refused = await ada.call(method, path, body, origin);
        assert.deepEqual([refused.status, refused.body.code], [403, "cross_site_request"], path);
      }
    }
    assert.equal((await ada.call("GET", "agents", undefined, null)).status, 200, "reads need none");
    const { agents } = (await ada.call("GET", "agents")).body;
    assert.deepEqual(
      agents?.map(({ name }) => name),
      ["Main"],
    );
    assert.deepEqual((await ada.call("GET", "conversations")).body.conversations, []);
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
      ["GET", "conversations"],
      ["GET", `conversations/${randomUUID()}`],
      ["PUT", `conversations/${randomUUID()}`],
      ["PATCH", `conversations/${randomUUID()}`],
      ["PUT", `conversations/${randomUUID()}/seen`],
      ["GET", "documents"],
      ["GET", `documents/${randomUUID()}`],
      ["GET", "inbox"],
      ["POST", `inbox/${randomUUID()}`],
      ["GET", "today"],
      ["PUT", "brief"],
      ["GET", "schedules"],
      ["POST", "schedules"],
      ["PATCH", `schedules/${randomUUID()}`],
      ["DELETE", `schedules/${randomUUID()}`],
      ["GET", "tools"],
    ];
    const answers = async (cookie: string) => {
      const codes = [];
      for (const [method, path] of routes) {
        const { status, body } = await request(cookie, method, path, {
          name: "X",
          title: "X",
          session: "ses_x",
        });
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

  async function cloudComputers(t: TestContext) {
    const vmStandIn = await startVmStandIn();
    const prevUrl = process.env.HUB_SANDBOX_URL;
    const prevSecret = process.env.HUB_SANDBOX_SECRET;
    process.env.HUB_SANDBOX_URL = vmStandIn.url;
    process.env.HUB_SANDBOX_SECRET = vmStandIn.secret;
    t.after(async () => {
      if (prevUrl === undefined) delete process.env.HUB_SANDBOX_URL;
      else process.env.HUB_SANDBOX_URL = prevUrl;
      if (prevSecret === undefined) delete process.env.HUB_SANDBOX_SECRET;
      else process.env.HUB_SANDBOX_SECRET = prevSecret;
      await vmStandIn.close();
    });
    return vmStandIn;
  }

  test("a person stops their own computer and wakes it, and only a change is an event", async (t) => {
    const ada = await newPerson();
    const grace = await newPerson();
    await cloudComputers(t);
    const awake = async (who: typeof ada) =>
      (await who.call("GET", "browser/current")).status === 200;
    assert.ok((await awake(ada)) && (await awake(grace)));
    published();

    for (const on of [false, false, true, true]) {
      assert.deepEqual((await ada.call("PUT", "computer", { on })).body, { ok: true });
      assert.equal(await awake(ada), on);
      assert.ok(await awake(grace), "nobody else's");
    }
    assert.deepEqual(
      published().map(({ type, person, org, data }) => ({ type, person, org, data })),
      [false, true].map((on) => ({
        type: "computer.turned",
        person: ada.person,
        org: ada.org,
        data: { on },
      })),
    );

    for (const wrong of [{}, { on: "no" }, { on: true, person: grace.person }]) {
      const refused = await ada.call("PUT", "computer", wrong);
      assert.deepEqual([refused.status, refused.body.code], [400, "invalid_computer"]);
    }
    const forged = await ada.call("PUT", "computer", { on: false }, "https://evil.test");
    assert.equal(forged.status, 403);
    assert.ok(await awake(ada));
  });

  test("a hub without cloud computers says so", async () => {
    const ada = await newPerson();
    const answer = await ada.call("PUT", "computer", { on: true });
    assert.deepEqual([answer.status, answer.body.code], [404, "computer_not_found"]);
  });

  /** A person with a cloud computer, and a file on it as the card in their chat has it. */
  async function withFile(t: TestContext, path: string, content: string | Uint8Array) {
    const ada = await newPerson();
    const computers = await cloudComputers(t);
    const vm = vmClient(computers.settings);
    const her = { orgId: ada.org, personId: ada.person };
    await vm.writeFile(her, path, content);
    published();
    const card = { path, sha256: createHash("sha256").update(content).digest("hex") };
    const write = (now: string | Uint8Array) => vm.writeFile(her, path, now);
    const run = (command: string) => vm.exec(her, { command });
    return { ada, computers, card, write, run };
  }

  test("a file the agent handed over comes as a download, whatever is in it", async (t) => {
    const page = "<script>alert(document.cookie)</script>";
    const names = {
      "trains.html": `filename="trains.html"; filename*=UTF-8''trains.html`,
      'a"b\\c;.xlsx': `filename="a_b_c_.xlsx"; filename*=UTF-8''a%22b%5Cc%3B.xlsx`,
      "it's (1)*.csv": `filename="it_s (1)_.csv"; filename*=UTF-8''it%27s%20%281%29%2A.csv`,
      "रेल ₹.pdf": `filename="___ _.pdf"; filename*=UTF-8''%E0%A4%B0%E0%A5%87%E0%A4%B2%20%E2%82%B9.pdf`,
      "x\r\nset-cookie: a=b": `filename="x__set-cookie_ a_b"; filename*=UTF-8''x__set-cookie%3A%20a%3Db`,
      "bill\u202excod.exe": `filename="bill_xcod.exe"; filename*=UTF-8''bill_xcod.exe`,
    };
    const { ada, card } = await withFile(t, "/workspace/trains.html", page);
    const vm = vmClient({
      url: process.env.HUB_SANDBOX_URL ?? "",
      secret: process.env.HUB_SANDBOX_SECRET ?? "",
    });
    for (const [name, says] of Object.entries(names)) {
      const path = `/workspace/out/${name}`;
      await vm.writeFile({ orgId: ada.org, personId: ada.person }, path, page);
      const { status, sent, bytes } = await ada.call("POST", "files", { ...card, path });
      assert.equal(status, 200, name);
      assert.equal(bytes?.toString(), page);
      assert.equal(sent.get("content-type"), "application/octet-stream");
      assert.equal(sent.get("x-content-type-options"), "nosniff");
      assert.equal(sent.get("set-cookie"), null);
      const disposition = sent.get("content-disposition") ?? "";
      assert.ok(disposition.startsWith("attachment; "), disposition);
      assert.ok(disposition.includes(says), disposition);
    }
    assert.deepEqual(published(), []);
  });

  test("as large as the computer hands over, also from an older one that reads less at once", async (t) => {
    const large = Buffer.alloc(VM_MAX_READ_FILE_BYTES, "0123456789");
    const { ada, computers, card, run } = await withFile(t, "/workspace/large.bin", large);
    for (const most of [2 * 1024 * 1024, VM_MAX_READ_FILE_BYTES]) {
      computers.state.maxReadBytes = most;
      const { status, bytes } = await ada.call("POST", "files", card);
      assert.equal(status, 200);
      assert.ok(bytes?.equals(large));
    }
    await run("printf x >> large.bin");
    const { status, body } = await ada.call("POST", "files", card);
    assert.deepEqual([status, body.code], [413, "file_too_large"]);
  });

  test("nobody gets a file of someone else's, or without signing in", async (t) => {
    const { ada, card } = await withFile(t, "/workspace/plan.txt", "hers");
    const grace = await newPerson();
    const code = async (asked: ReturnType<typeof ada.call>) => {
      const { status, body, bytes } = await asked;
      assert.equal(bytes, undefined);
      return `${status} ${body.code}`;
    };
    // The same organization's, too: whose computer it is, only the session says.
    const mate = await newPerson(ada.workosOrg);
    for (const who of [grace, mate])
      assert.equal(await code(who.call("POST", "files", card)), "404 file_gone");
    for (const more of [
      { person: ada.person },
      { org: ada.org },
      { vmId: vmIdFor({ orgId: ada.org, personId: ada.person }) },
    ])
      assert.equal(
        await code(grace.call("POST", "files", { ...card, ...more })),
        "400 invalid_file",
      );
    assert.equal(await code(request("", "POST", "files", card)), "401 sign_in_required");
    for (const origin of ["https://evil.test", null])
      assert.equal(await code(ada.call("POST", "files", card, origin)), "403 cross_site_request");
    assert.equal((await ada.call("POST", "files", card)).bytes?.toString(), "hers");
  });

  test("only a file in /workspace, by its own path", async (t) => {
    const { ada, card, run } = await withFile(t, "/workspace/plan.txt", "x");
    const made = await run(
      "ln -s /etc/hostname out; ln -s ../tmp-eve tmp; printf x > ../tmp-eve/a.txt;" +
        "ln -s plan.txt in; mkdir folder",
    );
    assert.equal(made.exitCode, 0, made.stderr);
    for (const [path, says] of [
      ["/etc/hostname", "403 file_refused"],
      ["/workspace/../etc/hostname", "403 file_refused"],
      ["../../etc/hostname", "403 file_refused"],
      ["/tmp/.eve/a.txt", "403 file_refused"],
      ["/workspace/out", "403 file_refused"],
      ["/workspace/tmp/a.txt", "409 file_changed"],
      ["/workspace/in", "409 file_changed"],
      ["/workspace/folder", "409 file_changed"],
      ["/workspace", "409 file_changed"],
      ["", "403 file_refused"],
      ["/workspace/a\0b", "403 file_refused"],
      ["x".repeat(1025), "400 invalid_file"],
      [7, "400 invalid_file"],
    ] as const) {
      const { status, body, bytes } = await ada.call("POST", "files", { ...card, path });
      assert.equal(`${status} ${body.code}`, says, String(path).slice(0, 40));
      assert.equal(bytes, undefined);
    }
    for (const sha256 of [undefined, "", "0".repeat(63), [card.sha256]]) {
      const { body } = await ada.call("POST", "files", { path: card.path, sha256 });
      assert.equal(body.code, "invalid_file");
    }
  });

  test("a picture on a choice is a picture by what is in it, and only its person's", async (t) => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const kinds = {
      "image/png": png,
      "image/jpeg": Buffer.from("ffd8ffe000104a464946", "hex"),
      "image/webp": Buffer.from("RIFF\x1a\0\0\0WEBPVP8 ", "latin1"),
    };
    const { ada, computers, card, write, run } = await withFile(t, "/workspace/plan.png", png);
    const { path } = card;
    const code = async (asked: ReturnType<typeof ada.call>) => {
      const { status, body, bytes } = await asked;
      assert.equal(bytes, undefined);
      return `${status} ${body.code}`;
    };
    for (const [kind, content] of Object.entries(kinds)) {
      await write(content);
      const { status, sent, bytes } = await ada.call("POST", "pictures", { path });
      assert.deepEqual([status, sent.get("content-type")], [200, kind]);
      assert.equal(sent.get("x-content-type-options"), "nosniff");
      assert.equal(sent.get("cache-control"), "no-store");
      assert.ok(bytes?.equals(content));
    }
    for (const other of [
      "",
      "<script>",
      "<svg xmlns='http://www.w3.org/2000/svg'/>",
      "GIF89a",
      "RIFF",
    ]) {
      await write(other);
      assert.equal(await code(ada.call("POST", "pictures", { path })), "415 not_a_picture", other);
    }
    await write(png);

    const mate = await newPerson(ada.workosOrg);
    assert.equal(await code(mate.call("POST", "pictures", { path })), "404 file_gone");
    assert.equal(await code(request("", "POST", "pictures", { path })), "401 sign_in_required");
    const forged = ada.call("POST", "pictures", { path }, "https://evil.test");
    assert.equal(await code(forged), "403 cross_site_request");
    await run(`ln -s plan.png link.png; truncate -s ${2 * 1024 * 1024 + 1} large.png`);
    for (const [given, says] of [
      [{ path: "https://evil.test/a.png" }, "404 file_gone"],
      [{ path: "../../etc/hostname" }, "403 file_refused"],
      [{ path: "/workspace/link.png" }, "409 file_changed"],
      [{ path: "/workspace/large.png" }, "413 file_too_large"],
      [{ path: 7 }, "400 invalid_file"],
      [{ path: "x".repeat(1025) }, "400 invalid_file"],
      [{ path, person: ada.person }, "400 invalid_file"],
    ] as const)
      assert.equal(await code(ada.call("POST", "pictures", given)), says);
    // It is not woken for a picture.
    computers.state.asleep = true;
    assert.equal(await code(ada.call("POST", "pictures", { path })), "409 computer_asleep");
    assert.deepEqual(published(), []);
  });

  test("a file that changed or went, and a computer that is not there, each say so", async (t) => {
    const { ada, computers, card, write, run } = await withFile(t, "/workspace/secret.txt", "one");
    const lines: string[] = [];
    t.mock.method(console, "error", (...line: unknown[]) => lines.push(JSON.stringify(line)));
    const says = async () => {
      const { status, body, bytes } = await ada.call("POST", "files", card);
      return bytes ? bytes.toString() : `${status} ${body.code}`;
    };
    await write("two");
    assert.equal(await says(), "409 file_changed");
    await write("one");
    assert.equal(await says(), "one");
    await run("rm secret.txt");
    assert.equal(await says(), "404 file_gone");
    await write("one");

    // By itself or by the person's Stop: a download does not wake it, and they can.
    await ada.call("PUT", "computer", { on: false });
    published();
    const before = computers.calls.length;
    assert.equal(await says(), "409 computer_asleep");
    assert.deepEqual(
      computers.calls.slice(before).map(({ path }) => path),
      ["/v1/browser/status"],
    );
    await ada.call("PUT", "computer", { on: true });
    assert.equal(await says(), "one");

    computers.state.down = true;
    assert.equal(await says(), "503 computer_unreachable");
    delete process.env.HUB_SANDBOX_URL;
    delete process.env.HUB_SANDBOX_SECRET;
    assert.equal(await says(), "404 computer_not_found");
    // Neither its name nor what is in it is written down anywhere.
    assert.ok(!JSON.stringify([published(), lines]).includes("secret"));
  });

  test("a browser's live picture and its handover are for the person whose browser it is", async (t) => {
    const ada = await newPerson();
    const grace = await newPerson();
    const vmStandIn = await cloudComputers(t);

    const adaVm = vmIdFor({ orgId: ada.org, personId: ada.person });
    published();

    const seen = await ada.call("GET", `browser/${adaVm}`);
    assert.equal(seen.status, 200);
    assert.equal(seen.body.control, "agent");
    assert.match(seen.body.url ?? "", new RegExp(`^ws://127\\.0\\.0\\.1:\\d+/live/${adaVm}$`));
    assert.match(
      seen.body.protocol ?? "",
      /^oryxa-live\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    );

    assert.equal((await ada.call("PUT", `browser/${adaVm}`, { control: "person" })).status, 200);
    assert.equal((await ada.call("GET", `browser/${adaVm}`)).body.control, "person");
    const events = published();
    assert.deepEqual(
      events.map(({ type, person, org, data }) => ({ type, person, org, data })),
      [{ type: "browser.handed", person: ada.person, org: ada.org, data: { to: "person" } }],
    );
    // The event names nobody's page: not the site, not the browser id.
    assert.ok(!JSON.stringify(events).includes(adaVm));

    for (const control of ["everyone", "", 1, undefined]) {
      const refused = await ada.call("PUT", `browser/${adaVm}`, { control } as object);
      assert.equal(refused.status, 400, String(control));
    }
    // Someone else sees no such browser, and cannot take it.
    for (const answer of [
      await grace.call("GET", `browser/${adaVm}`),
      await grace.call("PUT", `browser/${adaVm}`, { control: "agent" }),
    ]) {
      assert.equal(answer.status, 404);
      assert.equal(answer.body.code, "browser_not_found");
    }
    assert.equal((await ada.call("GET", `browser/${adaVm}`)).body.control, "person");
    // A handover from another site is refused.
    const forged = await ada.call(
      "PUT",
      `browser/${adaVm}`,
      { control: "agent" },
      "https://evil.test",
    );
    assert.equal(forged.body.code, "cross_site_request");
    assert.deepEqual(published(), []);

    // When the VM backend is temporarily unreachable, return 503 browser_unavailable.
    vmStandIn.state.down = true;
    const downGet = await ada.call("GET", `browser/${adaVm}`);
    assert.deepEqual([downGet.status, downGet.body.code], [503, "browser_unavailable"]);
    const downPut = await ada.call("PUT", `browser/${adaVm}`, { control: "agent" });
    assert.deepEqual([downPut.status, downPut.body.code], [503, "browser_unavailable"]);
  });

  describe("while the main agent is off", () => {
    const ENV_KEYS = [
      "WORKOS_CLIENT_ID",
      "WORKOS_API_KEY",
      "WORKOS_API_URL",
      "HUB_SESSION_SECRET",
      "HUB_WEB_ORIGIN",
      "EVE_DEV",
    ] as const;
    const savedEnv = new Map<string, string | undefined>();
    let chat: { method: string; path: string; handler: (...args: never[]) => unknown }[];
    let guardEveRoutes: typeof import("#channels/eve.ts").guardEveRoutes;
    before(async () => {
      for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
      // The agent's own channel, as eve serves it. It reads its settings as it loads.
      Object.assign(process.env, {
        WORKOS_CLIENT_ID: settings.clientId,
        WORKOS_API_KEY: settings.apiKey,
        WORKOS_API_URL: settings.apiUrl,
        HUB_SESSION_SECRET: settings.sessionSecret,
        HUB_WEB_ORIGIN: WEB,
      });
      const mod = await import("#channels/eve.ts");
      chat = (mod.default as unknown as { routes: typeof chat }).routes;
      guardEveRoutes = mod.guardEveRoutes;
    });
    after(() => {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    /** One request to the agent's own routes: a new message, control, or stream read. */
    async function ask(
      cookie: string | null,
      method: string,
      path: string,
      body?: object,
      origin?: string | null,
      more: Record<string, string> = {},
    ) {
      const route = chat.find((r) => r.method === method && r.path === `/eve/v1/${path}`);
      assert.ok(route, `${method} ${path}`);
      const resolvedOrigin =
        origin === undefined ? (cookie ? WEB : "http://127.0.0.1:3000") : origin;
      const response = (await (route.handler as (...args: unknown[]) => unknown)(
        new Request(`http://127.0.0.1:3000/eve/v1/${path.replace(":sessionId", "session_x")}`, {
          method,
          headers: {
            ...(cookie && { cookie }),
            ...(resolvedOrigin && { origin: resolvedOrigin }),
            ...more,
          },
          body: body && JSON.stringify(body),
        }),
        { params: { sessionId: "session_x" } },
      )) as Response;
      return { status: response.status, body: await response.json() };
    }
    const say = (cookie: string | null) => ask(cookie, "POST", "session", { message: "Hi" });
    // Past every check, eve needs its running server to start the session, which a test has not.
    const LET_THROUGH = /requires internal channel dispatch context/;
    const PAUSED = {
      status: 409,
      body: { ok: false, code: "agent_paused", error: "Your agent is off." },
    };

    test("a new message is refused, and taken again once it is on", async () => {
      const ada = await newPerson();
      assert.match((await say(ada.cookie)).body.error, LET_THROUGH);
      await ada.call("PATCH", `agents/${ada.main}`, { state: "paused" });
      assert.deepEqual(await say(ada.cookie), PAUSED);
      await ada.call("PATCH", `agents/${ada.main}`, { state: "idle" });
      assert.match((await say(ada.cookie)).body.error, LET_THROUGH);
    });

    test("each chat is with its own agent: only that one being off stops it", async () => {
      const ada = await newPerson();
      const lawyer = await specialist(ada, "Lawyer");
      const chats = { [lawyer]: randomUUID(), [ada.main]: randomUUID() };
      for (const [agent, id] of Object.entries(chats))
        await ada.call("PUT", `conversations/${id}`, { title: "Plans", agent });
      /** Its first message, which names the chat, as eve's session is not there to go by. */
      const first = (agent: string) =>
        ask(ada.cookie, "POST", "session", { message: "Hi" }, undefined, {
          "x-oryxa-chat": chats[agent] ?? "",
        });
      const turn = (agent: string, state: "idle" | "paused") =>
        ada.call("PATCH", `agents/${agent}`, { state });

      await turn(lawyer, "paused");
      assert.deepEqual(await first(lawyer), PAUSED);
      assert.match((await first(ada.main)).body.error, LET_THROUGH);
      const next = (more?: Record<string, string>) =>
        ask(ada.cookie, "POST", "session/:sessionId", { message: "Hi" }, undefined, more);
      assert.deepEqual(await next({ "x-oryxa-chat": chats[lawyer] ?? "" }), PAUSED);
      // Once the row has eve's session, that says it, whatever chat a page says it is in, or none.
      await ada.call("PATCH", `conversations/${chats[lawyer]}`, { session: "session_x" });
      assert.deepEqual(await next(), PAUSED);
      assert.deepEqual(await next({ "x-oryxa-chat": chats[ada.main] ?? "" }), PAUSED);
      assert.deepEqual(await ask(ada.cookie, "POST", "session/:sessionId/compact", {}), PAUSED);

      await turn(lawyer, "idle");
      await turn(ada.main, "paused");
      // Theirs has begun, so its first message goes to another one of the same agent.
      chats[lawyer] = randomUUID();
      await ada.call("PUT", `conversations/${chats[lawyer]}`, { title: "Plans", agent: lawyer });
      assert.match((await first(lawyer)).body.error, LET_THROUGH);
      assert.notEqual((await next()).body.code, "agent_paused");
      assert.deepEqual(await first(ada.main), PAUSED);
    });

    test("a first message sent again begins no second session, however slow the first", async () => {
      const ada = await newPerson();
      const [mine, other] = [randomUUID(), randomUUID()];
      for (const id of [mine, other])
        await ada.call("PUT", `conversations/${id}`, { title: "Plans" });
      let began = 0;
      let isDown = true;
      const { workosAuth } = await import("#lib/auth.ts");
      const [guarded] = guardEveRoutes(
        [
          {
            method: "POST",
            path: "/eve/v1/session",
            async handler() {
              if (isDown) return Response.json({ ok: false }, { status: 500 });
              const session = `ses_${++began}`;
              await new Promise((resolve) => setTimeout(resolve, 50));
              const headers = { "x-eve-session-id": session };
              return Response.json({ ok: true }, { status: 202, headers });
            },
          } as never,
        ],
        [workosAuth(settings)],
      );
      const first = async (chat: string) => {
        const headers = { cookie: ada.cookie, origin: WEB, "x-oryxa-chat": chat };
        const request = new Request("http://127.0.0.1:3000/eve/v1/session", {
          ...{ method: "POST", headers, body: JSON.stringify({ message: "Hi" }) },
        });
        const { handler } = guarded as unknown as {
          handler: (...args: unknown[]) => Promise<Response>;
        };
        const response = await handler(request, { waitUntil: () => {} });
        return [response.status, ((await response.json()) as { code?: string }).code];
      };
      // One that began nothing leaves the way free.
      assert.deepEqual(await first(mine), [500, undefined]);
      isDown = false;
      const again = [409, "session_recorded"];
      const both = Promise.all([first(mine), first(mine)]);
      assert.deepEqual(await first(other), [202, undefined]);
      assert.deepEqual((await both).sort(), [[202, undefined], again]);
      assert.deepEqual([await first(mine), began], [again, 2]);
    });

    test("a message for a chat that is not the person's goes to no agent", async () => {
      const ada = await newPerson();
      const grace = await newPerson(ada.workosOrg);
      const hers = randomUUID();
      await grace.call("PUT", `conversations/${hers}`, { title: "Hers" });
      for (const chat of [hers, randomUUID(), "c1", "' or 1=1 --"]) {
        const refused = await ask(ada.cookie, "POST", "session", { message: "Hi" }, undefined, {
          "x-oryxa-chat": chat,
        });
        assert.deepEqual([refused.status, refused.body.code], [404, "conversation_not_found"]);
      }
    });

    test("it is only that person's, and only their main agent", async () => {
      const ada = await newPerson();
      const grace = await newPerson(ada.workosOrg);
      const lawyer = await specialist(ada, "Lawyer");
      await grace.call("PATCH", `agents/${grace.main}`, { state: "paused" });
      await ada.call("PATCH", `agents/${lawyer}`, { state: "paused" });
      assert.equal((await say(grace.cookie)).body.code, "agent_paused");
      assert.match((await say(ada.cookie)).body.error, LET_THROUGH);
    });

    test("old conversations are still read, and cancelling a turn still works", async () => {
      const ada = await newPerson();
      const id = "0198c000-0000-7000-8000-00000000000f";
      await ada.call("PUT", `conversations/${id}`, { title: "Plan the offsite" });
      const look = () => ask(ada.cookie, "GET", "session/:sessionId/stream");
      const before = await look();
      await ada.call("PATCH", `agents/${ada.main}`, { state: "paused" });
      assert.equal((await ada.call("GET", "conversations")).body.conversations?.length, 1);
      assert.equal((await ada.call("GET", `conversations/${id}`)).status, 200);
      const { status, body } = await look();
      assert.deepEqual([status, body.code], [before.status, before.body.code]);
      assert.notEqual(body.code, "agent_paused");
      const cancel = await ask(ada.cookie, "POST", "session/:sessionId/cancel", {});
      assert.notEqual(cancel.body.code, "agent_paused");
    });

    test("follow-up messages and compaction on an existing session are refused while off", async () => {
      const ada = await newPerson();
      assert.notEqual(
        (await ask(ada.cookie, "POST", "session/:sessionId", { message: "Follow up" })).body.code,
        "agent_paused",
      );
      assert.notEqual(
        (await ask(ada.cookie, "POST", "session/:sessionId/compact", {})).body.code,
        "agent_paused",
      );

      await ada.call("PATCH", `agents/${ada.main}`, { state: "paused" });
      assert.deepEqual(
        await ask(ada.cookie, "POST", "session/:sessionId", { message: "Follow up" }),
        PAUSED,
      );
      assert.deepEqual(
        await ask(ada.cookie, "POST", "session/:sessionId", {
          message: [{ type: "text", text: "Parts" }],
        }),
        PAUSED,
      );
      assert.deepEqual(await ask(ada.cookie, "POST", "session/:sessionId/compact", {}), PAUSED);

      // Origin and auth checks still run before the pause check.
      for (const [path, body] of [
        ["session/:sessionId", { message: "Follow up" }],
        ["session/:sessionId/compact", {}],
      ] as const) {
        const cross = await ask(ada.cookie, "POST", path, body, "https://evil.example");
        assert.deepEqual([cross.status, cross.body.code], [403, "cross_site_request"], path);
        const unauth = await ask(null, "POST", path, body);
        assert.equal(unauth.status, 401, path);
      }

      // Resuming lifts the block on both routes.
      await ada.call("PATCH", `agents/${ada.main}`, { state: "idle" });
      assert.notEqual(
        (await ask(ada.cookie, "POST", "session/:sessionId", { message: "Back" })).body.code,
        "agent_paused",
      );
      assert.notEqual(
        (await ask(ada.cookie, "POST", "session/:sessionId/compact", {})).body.code,
        "agent_paused",
      );
    });

    test("stale answers are refused, off or on, while open approvals and questions still pass", async () => {
      const { localDev } = await import("eve/channels/auth");
      const { workosAuth } = await import("#lib/auth.ts");
      const ada = await newPerson();
      await ada.call("PATCH", `agents/${ada.main}`, { state: "paused" });

      type FakeEvent = {
        type: string;
        data: Record<string, unknown>;
        meta: { position: { line: number; index: number }; at: string; endOfLine: boolean };
      };
      const line = (n: number, type: string, data: Record<string, unknown>): FakeEvent => ({
        type,
        data,
        meta: { position: { line: n, index: 0 }, at: "2026-12-23T00:00:00.000Z", endOfLine: true },
      });
      const turnStarted = [
        line(0, "session.started", {}),
        line(1, "turn.started", { turnId: "turn_1", cause: { policy: "system" }, follows: null }),
      ];
      const openApproval = [
        ...turnStarted,
        line(2, "interaction.opened", {
          interactionId: "req_approve",
          subject: { turnId: "turn_1" },
          request: { kind: "approval", prompt: "Run tool?" },
        }),
      ];
      const openQuestion = [
        ...turnStarted,
        line(2, "interaction.opened", {
          interactionId: "req_question",
          subject: { turnId: "turn_1" },
          request: { kind: "question", prompt: "Which one?" },
        }),
      ];
      const settledApproval = [
        ...openApproval,
        line(3, "interaction.settled", { interactionId: "req_approve", outcome: "accepted" }),
      ];
      const openSignIn = [
        ...turnStarted,
        line(2, "interaction.opened", {
          interactionId: "req_signin",
          subject: { turnId: "turn_1" },
          request: { kind: "sign-in", prompt: "Sign in" },
        }),
      ];
      const idleSession = [
        ...turnStarted,
        line(2, "turn.settled", { turnId: "turn_1", outcome: "completed" }),
      ];

      let streamEvents: FakeEvent[] | Error = idleSession;
      let admitted = true;
      let responded = 0;
      let prewarmed = 0;
      let streamed = 0;

      // Simulates eveChannel's POST /eve/v1/session/:sessionId after auth + session admission.
      const baseRoute = {
        method: "POST" as const,
        path: "/eve/v1/session/:sessionId",
        async handler(
          request: Request,
          args: { attachSession: (id: string) => Record<string, (...a: unknown[]) => unknown> },
        ) {
          const text = await request.text();
          const body = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
          if (!admitted) {
            return Response.json({ ok: false, code: "session_not_active" }, { status: 409 });
          }
          const session = args.attachSession("session_x");
          if (Object.keys(body).length === 0) {
            await session.prewarm?.();
            return Response.json({ ok: true, status: "ready" }, { status: 200 });
          }
          const delivery = await session.respond?.(body.answers, { auth: null });
          return Response.json({ ok: true, ...(delivery as object) }, { status: 202 });
        },
      };

      const [guarded] = guardEveRoutes([baseRoute as never], [workosAuth(settings), localDev()]);
      assert.ok(guarded && guarded.transport !== "websocket");

      const fakeSession = {
        id: "session_x",
        stream() {
          streamed++;
          return {
            async *[Symbol.asyncIterator]() {
              if (streamEvents instanceof Error) throw streamEvents;
              for (const event of streamEvents) yield event;
            },
          };
        },
        async respond() {
          responded++;
          return { sessionId: "session_x", deliveryId: "del_1" };
        },
        async prewarm() {
          prewarmed++;
          return { status: "ready" };
        },
      };

      const post = async (body: object) => {
        const res = await guarded.handler(
          new Request("http://127.0.0.1:3000/eve/v1/session/session_x", {
            method: "POST",
            headers: { cookie: ada.cookie, origin: WEB },
            body: JSON.stringify(body),
          }),
          { params: { sessionId: "session_x" }, attachSession: () => fakeSession } as never,
        );
        return { status: res.status, body: await res.json() };
      };

      // Stale answers when no turn is active, no interaction is open, interaction already settled,
      // sign-in interaction, mixed open+stale, or stream read failure -> all refused with 409.
      for (const [label, events, answers] of [
        ["idle session", idleSession, [{ interactionId: "req_1", optionId: "approve" }]],
        [
          "running turn without interaction",
          turnStarted,
          [{ interactionId: "req_fake", text: "hi" }],
        ],
        [
          "already settled approval",
          settledApproval,
          [{ interactionId: "req_approve", optionId: "approve" }],
        ],
        ["open sign-in interaction", openSignIn, [{ interactionId: "req_signin", text: "hi" }]],
        [
          "mixed open and stale answers",
          openApproval,
          [
            { interactionId: "req_approve", optionId: "approve" },
            { interactionId: "req_stale", text: "extra prompt" },
          ],
        ],
        [
          "unreadable stream fails closed",
          new Error("stream down"),
          [{ interactionId: "req_approve", optionId: "approve" }],
        ],
      ] as const) {
        streamEvents = events instanceof Error ? events : [...events];
        responded = 0;
        assert.deepEqual(await post({ answers: [...answers] }), PAUSED, label);
        assert.equal(responded, 0, `${label}: must not dispatch respond`);
      }

      // Genuine waiting approval and question on an already-open turn still go through.
      for (const [label, events, answers] of [
        ["open approval", openApproval, [{ interactionId: "req_approve", optionId: "approve" }]],
        ["open question", openQuestion, [{ interactionId: "req_question", text: "Option B" }]],
      ] as const) {
        streamEvents = [...events];
        responded = 0;
        const res = await post({ answers: [...answers] });
        assert.equal(res.status, 202, label);
        assert.equal(responded, 1, label);
      }

      // Empty prewarm stays allowed while paused.
      prewarmed = 0;
      assert.equal((await post({})).status, 200);
      assert.equal(prewarmed, 1);

      // Non-member session is rejected by admission before reading the stream (no oracle).
      admitted = false;
      streamed = 0;
      streamEvents = openApproval;
      const foreign = await post({
        answers: [{ interactionId: "req_approve", optionId: "approve" }],
      });
      assert.deepEqual([foreign.status, foreign.body.code], [409, "session_not_active"]);
      assert.equal(streamed, 0);

      // Once resumed too: eve would make a paid message of it.
      admitted = true;
      await ada.call("PATCH", `agents/${ada.main}`, { state: "idle" });
      responded = 0;
      streamEvents = idleSession;
      const stale = await post({ answers: [{ interactionId: "req_stale", text: "hi" }] });
      assert.deepEqual([stale.status, stale.body.code, responded], [409, "not_asked", 0]);
      streamEvents = openQuestion;
      const open = await post({ answers: [{ interactionId: "req_question", text: "B" }] });
      assert.deepEqual([open.status, responded], [202, 1]);
    });

    test("`eve dev`'s stand-in caller, who has no agent of ours, is let through", async (t) => {
      t.after(() => {
        delete process.env.EVE_DEV;
      });
      assert.equal((await say(null)).status, 401);
      process.env.EVE_DEV = "1";
      assert.match((await say(null)).body.error, LET_THROUGH);
      assert.notEqual(
        (await ask(null, "POST", "session/:sessionId", { message: "Hi" })).body.code,
        "agent_paused",
      );
      assert.notEqual(
        (await ask(null, "POST", "session/:sessionId/compact", {})).body.code,
        "agent_paused",
      );
    });
  });

  describe("the tools the agent has", () => {
    const SETTINGS = {
      HUB_WEB_SEARCH_REGION: "ap-northeast-1",
      HUB_MEMORY_ID: "hub_memory-0123456789",
      HUB_SANDBOX_URL: "https://vm.example",
      HUB_SANDBOX_SECRET: "a sandbox secret that is long enough to use",
      HUB_SCHEDULER_GROUP: "hub",
      HUB_SCHEDULER_QUEUE_ARN: "arn:aws:sqs:ap-south-1:123456789012:hub.fifo",
      HUB_SCHEDULER_ROLE_ARN: "arn:aws:iam::123456789012:role/hub",
      COMPOSIO_API_KEY: "a key",
    };
    const was = Object.keys(SETTINGS).map((name) => [name, process.env[name]] as const);
    beforeEach(() => void Object.assign(process.env, SETTINGS));
    afterEach(() => {
      for (const [name, value] of was) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    const tools = async (asked = "") => {
      const { status, body } = await (await newPerson()).call("GET", `tools${asked}`);
      assert.equal(status, 200);
      return new Set<string>(body.tools);
    };
    const sandbox = ["bash", "read_file", "write_file", "edit_file", "share_file"];
    const has = (all: Set<string>, names: string[]) => names.filter((name) => all.has(name));

    test("every file in agent/tools is one it knows of, and works with all settings there", async () => {
      const files = readdirSync(new URL("../agent/tools", import.meta.url))
        .filter((file) => file.endsWith(".ts"))
        .map((file) => file.slice(0, -3));
      // Our cloud's model begins no jobs, and the person's own app has those in place of `ask_agent`.
      // `mac_prompt` is no agent's: with it the hub shows what the person's own app asks.
      const inCloud = files.filter((name) => name !== "jobs" && name !== "mac_prompt");
      assert.deepEqual([...(await tools())].sort(), [...inCloud, "person__remember"].sort());
      const some = ["ask_agent", "jobs", "mac_prompt"];
      assert.deepEqual(has(await tools("?seat=claude"), some), ["jobs"]);
    });

    test("only those whose settings are there", async () => {
      for (const name of Object.keys(SETTINGS)) delete process.env[name];
      assert.deepEqual(
        [...(await tools())],
        [
          ...["read_page", "ask_question", "change_profile", "document", "skill", "team"],
          "manage_agents",
          "ask_agent",
        ],
      );
      // The Mac app's own Browser needs nothing of the hub's.
      assert.ok((await tools("?can=browse")).has("browser_open"));
    });

    test("the person's own app has its own web tools, and the hub's that the Mac's agent gets", async () => {
      const cloud = await tools("?seat=claude&work=cloud&can=browse");
      assert.deepEqual(has(cloud, [...sandbox, "computer"]), [...sandbox, "computer"]);
      const mac = await tools("?seat=claude&work=mac&can=browse");
      assert.deepEqual(has(mac, [...sandbox, "computer"]), ["computer"]);
      assert.ok(mac.has("morning_brief") && mac.has("person__remember"));
      // Its own search, whatever the hub has.
      delete process.env.HUB_WEB_SEARCH_REGION;
      const web = ["web_search", "read_page"];
      assert.deepEqual(has(await tools("?seat=claude&can=browse"), web), web);
      assert.deepEqual(has(await tools("?seat=codex&can=browse"), web), ["web_search"]);
    });

    test("an app without a Browser works on its Mac, and has only the cloud computer's browser", async () => {
      const old = await tools("?seat=claude&work=cloud");
      assert.deepEqual(has(old, [...sandbox, "computer", "browser_open"]), ["browser_open"]);
    });

    test("the web tools it gives each app are those the Mac app lets it use", () => {
      const driver = (app: string) =>
        readFileSync(new URL(`../desktop/src/local/${app}.ts`, import.meta.url), "utf8");
      assert.match(driver("claude"), /"WebSearch"/);
      assert.match(driver("claude"), /"WebFetch"/);
      assert.match(driver("codex"), /web_search\W+cached/);
    });
  });

  test("a hub without a browser has none to show", async () => {
    const ada = await newPerson();
    assert.equal((await ada.call("GET", "browser/01BROWSER")).status, 404);
  });
});

describe("without WorkOS (`eve dev`)", () => {
  test("every data route says sign-in is not configured", async () => {
    const hub = hubHandlers(null);
    for (const [name, handler] of Object.entries(hub)) {
      const response = await handler(new Request("http://127.0.0.1:3000/eve/v1/hub/x"), {
        params: {},
        waitUntil: () => {},
        ...noEve,
      });
      assert.equal(response.status, 404, name);
      assert.equal(((await response.json()) as Answer).code, "not_configured", name);
    }
  });
});
