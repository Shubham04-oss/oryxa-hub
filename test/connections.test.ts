// The apps a person connects through Composio (docs/auth.md, section 3.8): whose connection it is,
// what the agent may do with it, and what never leaves the hub.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import { emptySessionView, foldEvents } from "eve/events";
import { defineInstructions } from "eve/instructions";
import type { ToolContext } from "eve/tools";
import type { ApprovalContext } from "eve/tools/approval";
import connections from "#connections/apps.ts";
import capabilities from "#instructions/capabilities.ts";
import { capabilitiesText, DRAWS } from "#lib/about.ts";
import { askByName } from "#lib/app-names.ts";
import {
  APP_NAMES,
  APP_TOOLS,
  APPS,
  type AppName,
  askWords,
  isApp,
  kindOf,
  toolsOf,
} from "#lib/apps.ts";
import { SESSION_COOKIE, sessions, type WorkosSettings } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { ComposioUnavailable, composio, composioFromEnv, composioUrl } from "#lib/composio.ts";
import { connectedApps } from "#lib/connections.ts";
import { eventId, type HubEvent, LOCAL_LOG } from "#lib/events.ts";
import { agentsOf, changeAgent, hubHandlers, makeAgent, removeAgent } from "#lib/hub-routes.ts";
import { askForApps, onlyTheRequester, PREPARES } from "#lib/permission.ts";
import { toolsFor } from "#lib/tools.ts";
import connectApp from "#tools/connect_app.ts";
import jobs from "#tools/jobs.ts";
import { API_KEY, startComposioStandIn } from "./composio-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { CLIENT_ID, startWorkosStandIn, API_KEY as WORKOS_KEY } from "./workos-stand-in.ts";

const WEB = "https://app.test";

/** A turn's caller as workosAuth makes it (agent/lib/auth.ts). */
const caller = (person: Person): SessionAuthContext => ({
  principalType: "user",
  principalId: person.personId,
  authenticator: "workos",
  attributes: { org_id: person.orgId, person_id: person.personId, role: person.role },
});
const standInCaller: SessionAuthContext = {
  principalType: "user",
  principalId: "local",
  authenticator: "local-dev",
  attributes: {},
};

/** What a dynamic definition returns for this caller, as eve calls it before a model call. */
async function resolved<T>(definition: object, who: SessionAuthContext | null): Promise<T> {
  const [dynamic] = Object.getOwnPropertySymbols(definition);
  const run = (definition as Record<symbol, (ctx: unknown) => Promise<T>>)[dynamic as symbol];
  return (run as (ctx: unknown) => Promise<T>)({
    session: { id: "ses_abc", auth: { current: who } },
    turn: { id: "turn_1" },
    // eve keeps a memo as JSON.
    memo: async (_key: unknown, read: () => Promise<unknown>) =>
      JSON.parse(JSON.stringify(await read())),
  });
}

/** What the hub logged as errors while `work` ran. */
async function errors(work: () => Promise<unknown>): Promise<unknown[][]> {
  const log = mock.method(console, "error", () => {});
  try {
    await work();
    return log.mock.calls.map((call) => call.arguments);
  } finally {
    log.mock.restore();
  }
}

describe("the apps and their tools", () => {
  test("the list is closed: five apps, and every tool classified under its own app", () => {
    assert.deepEqual([...APP_NAMES], Object.keys(APPS));
    assert.equal(APP_TOOLS.length, 49);
    assert.equal(new Set(APP_TOOLS).size, 49);
    for (const app of APP_NAMES) {
      for (const tool of toolsOf(app)) {
        assert.ok(tool.startsWith(`${app.toUpperCase()}_`), tool);
        assert.match(kindOf(`${app}__${tool}`) ?? "", /^(read|change|send)$/);
      }
    }
    // Everything whose name says it reaches or removes something is held to the strictest kind.
    for (const tool of APP_TOOLS.filter((name) =>
      /_(SEND|REPLY|FORWARD|SCHEDULE|DELETE)_|COMMENT$/.test(name),
    )) {
      assert.equal(kindOf(tool), "send", tool);
    }
  });

  test("a name the hub does not list has no kind, and an app's tool counts only as its app's", () => {
    for (const name of [
      "GMAIL_SEND_EMAIL",
      "gmail__GMAIL_DELETE_MESSAGE",
      // Its card could show only the draft's id, not what would be sent or to whom.
      "gmail__GMAIL_SEND_DRAFT",
      "slack__GMAIL_SEND_EMAIL",
      "gmail__gmail_send_email",
      "constructor",
      "",
    ]) {
      assert.equal(kindOf(name), undefined, name);
    }
    assert.equal(isApp("constructor"), false);
    assert.equal(isApp(undefined), false);
  });

  test("the card says the action and every argument in full, however long", () => {
    const body = "x".repeat(20_000);
    assert.equal(
      askWords({
        toolName: "gmail__GMAIL_SEND_EMAIL",
        input: {
          recipient_email: "sam@example.com",
          cc: ["a@example.com", "b@example.com"],
          bcc: [],
          subject: "",
          body,
          is_html: false,
          attachment: { name: "plan.pdf" },
        },
      }),
      [
        "Send an email with Gmail?",
        "Recipient email: sam@example.com",
        "Cc: a@example.com, b@example.com",
        "Bcc: []",
        "Subject: (empty)",
        `Body: ${body}`,
        "Is html: false",
        'Attachment: {"name":"plan.pdf"}',
      ].join("\n"),
    );
    // Every tool has words of its own.
    for (const toolName of APP_TOOLS) {
      assert.match(askWords({ toolName, input: {} }), /^[A-Z][a-z' ]+ with [A-Z][A-Za-z ]+\?$/);
    }
  });

  test("a value cannot pass for another argument: its line breaks are indented", () => {
    for (const lineBreak of ["\n", "\r\n", "\r", "\u2028", "\u0085"]) {
      assert.equal(
        askWords({
          toolName: "slack__SLACK_SEND_MESSAGE",
          input: { text: `Hi${lineBreak}Channel: general`, channel: "ceo" },
        }),
        "Send a message with Slack?\nText: Hi\n  Channel: general\nChannel: ceo",
      );
    }
  });

  test("the model is told what is connected, what could be, and nothing else", () => {
    const tools = ["web_search", "read_page", "browser_open", "change_profile"];
    const text = capabilitiesText({
      tools: [...tools, "morning_brief", "person__remember", "bash"],
      connected: [APPS.gmail],
      connectable: [APPS.slack],
    });
    assert.match(text, /^- Always: search the web; .+ morning brief; remember things about them/m);
    assert.match(text, /^- Their connected apps: Gmail \(read, draft and send email\)\.$/m);
    assert.match(text, /^- Apps they could connect, which you cannot use yet: Slack \(/m);
    assert.match(text, /^- Nothing else\. Never say you can use/m);
    assert.match(text, /^# Using your cloud computer$/m);
    assert.match(text, /\/workspace/);
    assert.match(text, /`read_file`, `write_file`, `edit_file` and `bash`/);
    assert.match(text, /downloads in the browser there is kept in `\/workspace\/Downloads`/);
    assert.match(text, /hand it over with `share_file`, and again after you change it/);
    assert.match(text, /`openpyxl`.*`docx`.*`PIL`.*`pdftotext`.*`unzip`.*Only `\/workspace` lasts/);
    assert.match(text, /To make a PDF, .*--print-to-pdf=out\.pdf in\.html/);
    assert.doesNotMatch(text, /On their Mac/);
    assert.doesNotMatch(text, /Notion/);
    const onMac = capabilitiesText({
      tools,
      connected: [APPS.gmail],
      connectable: [APPS.slack],
      onMac: true,
    });
    assert.match(onMac, /On their Mac, where you are running:/);
    assert.doesNotMatch(
      onMac,
      /Using your cloud computer|\/workspace|\bbash\b|read_file|share_file/,
    );
    // Nothing this hub, or this Mac, does not have.
    assert.doesNotMatch(onMac, /brief|remember|cloud computer/);
    const none = capabilitiesText({ tools, connected: [], connectable: [] });
    assert.doesNotMatch(none, /brief|remember|cloud computer/);
    assert.match(none, /They have connected no apps\./);
    assert.doesNotMatch(none, /could connect/);
    // Without a page that says it draws them: what their own Claude could write would be read as JSON.
    const claude = { tools, connected: [APPS.gmail], connectable: [], isClaude: true };
    const blocks = (draws?: string[]) =>
      capabilitiesText({ ...claude, draws }).match(/`(?:mail|ticket)` code block/g);
    assert.equal(blocks(), null);
    assert.deepEqual(blocks(["ticket"]), ["`ticket` code block"]);
    assert.deepEqual(blocks([...DRAWS]), ["`ticket` code block", "`mail` code block"]);
  });
});

describe("the key for Composio", () => {
  test("without a key there are no apps; an address that is not https stops the start", () => {
    assert.equal(composioFromEnv({}), null);
    assert.equal(composioFromEnv({ COMPOSIO_API_KEY: "" }), null);
    assert.deepEqual(composioFromEnv({ COMPOSIO_API_KEY: "k" }), {
      apiKey: "k",
      apiUrl: "https://backend.composio.dev",
    });
    for (const COMPOSIO_API_URL of ["http://composio.test", "nonsense", "ftp://127.0.0.1"]) {
      assert.throws(() => composioFromEnv({ COMPOSIO_API_KEY: "k", COMPOSIO_API_URL }));
    }
  });

  test("the key goes to an MCP address on Composio's own API and to no other", () => {
    const settings = { apiKey: "k", apiUrl: "https://backend.composio.dev" };
    const good = "https://backend.composio.dev/tool_router/v3/trs_1/mcp";
    assert.equal(composioUrl(good, settings), good);
    for (const bad of [
      "https://evil.test/tool_router/v3/trs_1/mcp",
      "https://backend.composio.dev.evil.test/mcp",
      "https://backend.composio.dev@evil.test/mcp",
      "https://mcp.composio.dev/mcp",
      "http://backend.composio.dev/mcp",
      "https://backend.composio.dev:8443/mcp",
      "//backend.composio.dev/mcp",
      "file:///etc/passwd",
      "",
    ]) {
      assert.throws(() => composioUrl(bad, settings), /not on Composio's API/, bad);
    }
  });

  test("a redirect never carries the key on, and a failure logs its kind only", async () => {
    let reached = 0;
    const elsewhere = createServer((_request, response) => {
      reached++;
      response.end("{}");
    });
    const secret = "sam@example.com said no";
    const failing = createServer((request, response) => {
      if (request.method === "GET") {
        const { port } = elsewhere.address() as AddressInfo;
        response.writeHead(307, { location: `http://127.0.0.1:${port}/` }).end();
      } else if (request.method === "PATCH") response.writeHead(429).end(secret);
      else response.end(JSON.stringify({ session_id: "../../v3", said: secret }));
    });
    for (const server of [elsewhere, failing]) {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    }
    const api = composio({
      apiKey: "k",
      apiUrl: `http://127.0.0.1:${(failing.address() as AddressInfo).port}`,
    });
    try {
      const logged = await errors(async () => {
        await assert.rejects(api.listAccounts("o:p"), ComposioUnavailable);
        await assert.rejects(api.bindAccount("trs_1", "gmail", "ca_1"), ComposioUnavailable);
        // An answer that is not what Composio documents is a failure too.
        await assert.rejects(api.createSession("o:p", "gmail"), ComposioUnavailable);
      });
      assert.equal(reached, 0);
      assert.deepEqual(logged, [
        ["composio: unavailable:", "TypeError"],
        ["composio: unavailable:", "HttpError 429"],
        ["composio: unavailable:", "ZodError"],
      ]);
    } finally {
      elsewhere.close();
      failing.close();
      failing.closeAllConnections();
    }
  });

  test("an answer with no body is a yes to a change, and a failure where one was due", async () => {
    const empty = createServer((_request, response) => response.writeHead(204).end());
    await new Promise<void>((resolve) => empty.listen(0, "127.0.0.1", resolve));
    const { port } = empty.address() as AddressInfo;
    const api = composio({ apiKey: "k", apiUrl: `http://127.0.0.1:${port}` });
    try {
      const logged = await errors(async () => {
        await api.deleteAccount("ca_1");
        await api.bindAccount("trs_1", "gmail", "ca_1");
        await assert.rejects(api.listAccounts("o:p"), ComposioUnavailable);
      });
      assert.deepEqual(logged, [["composio: unavailable:", "ZodError"]]);
    } finally {
      empty.close();
      empty.closeAllConnections();
    }
  });

  test("an id that is not Composio's kind never reaches a path", async () => {
    const sent = mock.method(globalThis, "fetch", async () => new Response("{}"));
    const api = composio({ apiKey: "k", apiUrl: "https://backend.composio.dev" });
    const bad = ["..", "../auth_configs/ac_1", "ca_1/../ca_2", "ca_1?x=1", "%2e%2e", ""];
    try {
      const logged = await errors(async () => {
        for (const id of bad) {
          await assert.rejects(api.deleteAccount(id), ComposioUnavailable, id);
          await assert.rejects(api.bindAccount(id, "gmail", "ca_1"), ComposioUnavailable, id);
          await assert.rejects(api.createLink(id, "gmail", WEB), ComposioUnavailable, id);
        }
      });
      assert.equal(sent.mock.callCount(), 0);
      assert.deepEqual(logged, Array(3 * bad.length).fill(["composio: unavailable:", "ZodError"]));
    } finally {
      sent.mock.restore();
    }
  });
});

describe("a person's connected apps", needsDatabase, () => {
  let db: HubDatabase;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let standIn: Awaited<ReturnType<typeof startComposioStandIn>>;
  let settings: WorkosSettings;
  let hub: ReturnType<typeof hubHandlers>;
  let dir: string;
  let ada: Awaited<ReturnType<typeof signedIn>>;
  let grace: Awaited<ReturnType<typeof signedIn>>;

  before(async () => {
    db = await freshHubDatabase();
    workos = await startWorkosStandIn({ quiet: true });
    standIn = await startComposioStandIn();
    settings = {
      clientId: CLIENT_ID,
      apiKey: WORKOS_KEY,
      apiUrl: workos.url,
      sessionSecret: "a test secret that is long enough to use",
      webOrigin: WEB,
      signUpAllow: [],
    };
    hub = hubHandlers(settings, standIn.settings);
    // The local event log is relative to the working directory: keep it out of the repository.
    dir = mkdtempSync(join(tmpdir(), "connections-"));
    process.chdir(dir);
    // Two people in one organization: the closest anyone gets to another's apps.
    ada = await signedIn("user_ada");
    grace = await signedIn("user_grace");
    process.env.COMPOSIO_API_KEY = API_KEY;
    process.env.COMPOSIO_API_URL = standIn.url;
  });
  after(async () => {
    delete process.env.COMPOSIO_API_KEY;
    delete process.env.COMPOSIO_API_URL;
    await standIn?.close();
    await workos?.close();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db.superuser("delete from connection");
    await db.superuser("update agent set permission = 'ask'");
    standIn.accounts.clear();
    standIn.calls.length = 0;
    standIn.used.length = 0;
    rmSync(join(dir, ".eve"), { recursive: true, force: true, maxRetries: 3 });
  });
  afterEach(() => {
    Object.assign(standIn.state, { down: false, mcpOrigin: "" });
  });

  type Answer = {
    ok?: boolean;
    code?: string;
    error?: string;
    url?: string;
    app?: string;
    apps?: { app: string; name: string; description: string; state: string }[];
  };
  // As agent/channels/hub.ts mounts them.
  const METHODS = {
    connections: "GET",
    connect: "PUT",
    completeConnection: "POST",
    disconnect: "DELETE",
  } as const;
  type Route = keyof typeof METHODS;

  /** A browser signed in as this WorkOS user, and the person they are. */
  async function signedIn(user: string) {
    const person = await personFor("org_01CONNECT", user);
    const at = await workos.sign({ sub: user, org_id: "org_01CONNECT", sid: `session_${user}` });
    const sealed = await sessions(settings).cookies.seal("session", { at, rt: "rt", em: "x@y.z" });
    /** One request to a route, as the browser sends it; its events are published before it returns. */
    const call = async (
      route: Route,
      { app, body, origin = WEB }: { app?: string; body?: object; origin?: string } = {},
      handlers = hub,
    ) => {
      const background: Promise<unknown>[] = [];
      const response = await handlers[route](
        new Request("http://127.0.0.1:3000/eve/v1/hub/connections", {
          method: METHODS[route],
          headers: { cookie: `${SESSION_COOKIE}=${sealed}`, origin },
          body: body && JSON.stringify(body),
        }),
        { params: app === undefined ? {} : { app }, waitUntil: (task) => background.push(task) },
      );
      await Promise.all(background);
      return { status: response.status, body: (await response.json()) as Answer };
    };
    return {
      person,
      call,
      /** Starts connecting, and signs in at the app: what the browser comes back with. */
      async start(app: AppName) {
        const started = await call("connect", { app });
        assert.equal(started.status, 200, JSON.stringify(started.body));
        return standIn.finish(started.body.url ?? "");
      },
      async connect(app: AppName) {
        const sessionUri = await this.start(app);
        const done = await call("completeConnection", { body: { sessionUri } });
        assert.deepEqual(done, { status: 200, body: { app } });
      },
      /** Each app's state, as the Settings page shows it. */
      async states() {
        const { status, body } = await call("connections");
        assert.equal(status, 200);
        return Object.fromEntries((body.apps ?? []).map((one) => [one.app, one.state]));
      },
    };
  }

  const published = (): HubEvent[] => {
    try {
      return readFileSync(LOCAL_LOG, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as HubEvent)
        .filter(({ type }) => type.startsWith("connection.") || type === "tool.used");
    } catch {
      return [];
    }
  };
  const rows = () =>
    db.superuser<{ id: string; account_id: string; live: boolean; removed: boolean }>(
      `select id, account_id, connected_at is not null and removed_at is null as live,
              removed_at is not null as removed
       from connection order by id`,
    );
  const permit = (person: Person, permission: "ask" | "do_anything") =>
    db.superuser(
      `update agent set permission = '${permission}' where person_id = '${person.personId}'`,
    );
  const NONE = Object.fromEntries(APP_NAMES.map((app) => [app, "not_connected"]));

  test("a hub without Composio's key has no such routes, and only the web app may call them", async () => {
    const without = hubHandlers(settings);
    for (const route of ["connections", "connect", "completeConnection", "disconnect"] as const) {
      const { status, body } = await ada.call(route, { app: "gmail" }, without);
      assert.equal(status, 404, route);
      assert.deepEqual(
        body,
        { ok: false, code: "not_configured", error: "Connected apps are not configured." },
        route,
      );
      // Reading changes nothing, and the browser keeps the answer from another site's page.
      if (route === "connections") continue;
      const foreign = await ada.call(route, { app: "gmail", origin: "https://evil.test" });
      assert.equal(foreign.status, 403, route);
    }
    const signedOut = await hub.connections(
      new Request("http://127.0.0.1:3000/eve/v1/hub/connections", { headers: { origin: WEB } }),
      { params: {}, waitUntil: () => {} },
    );
    assert.equal(signedOut.status, 401);
    assert.deepEqual(standIn.calls, []);
  });

  test("connecting: nothing is connected until the person comes back, then it is theirs", async () => {
    const before = await ada.call("connections");
    assert.deepEqual(before.body.apps?.[0], {
      app: "gmail",
      name: "Gmail",
      description: "Read, draft and send email",
      state: "not_connected",
    });
    assert.deepEqual(await ada.states(), NONE);
    // With nothing connected there is nothing to ask Composio.
    assert.equal(standIn.calls.length, 0);

    const sessionUri = await ada.start("gmail");
    assert.deepEqual(await ada.states(), NONE);
    assert.deepEqual(await connectedApps(ada.person), []);
    assert.deepEqual(published(), []);

    const done = await ada.call("completeConnection", { body: { sessionUri } });
    assert.deepEqual(done, { status: 200, body: { app: "gmail" } });
    assert.deepEqual(await ada.states(), { ...NONE, gmail: "connected" });
    const [row] = await rows();
    const [event, ...more] = published();
    assert.deepEqual(more, []);
    assert.deepEqual(
      { ...event, time: "" },
      {
        id: eventId("connection.connected", row?.id ?? ""),
        version: 1,
        time: "",
        org: ada.person.orgId,
        person: ada.person.personId,
        type: "connection.connected",
        data: { connection: row?.id, app: "gmail" },
      },
    );
    // Composio knows the person by our ids, and its session is pinned to the one account.
    const user = `${ada.person.orgId}:${ada.person.personId}`;
    const [created, linked, completed, bound] = standIn.calls;
    assert.deepEqual(created?.body, {
      user_id: user,
      toolkits: { enable: ["gmail"] },
      preload: { tools: "all" },
      manage_connections: { enable: false },
      workbench: { enable: false },
      proxy_execute: { enable: false },
      search: { enable: false },
      execute: { enable_multi_execute: false },
    });
    assert.deepEqual(linked?.body, { toolkit: "gmail", callback_url: `${WEB}/connected` });
    assert.deepEqual(completed?.body, { user_id: user, session_uri: sessionUri });
    assert.deepEqual(bound?.body, { connected_accounts: { gmail: [row?.account_id] } });
    assert.doesNotMatch(JSON.stringify(standIn.calls), /x@y\.z/);
  });

  test("one person sees, uses and disconnects none of another's apps", async () => {
    await ada.connect("gmail");
    assert.deepEqual(await grace.states(), NONE);
    assert.deepEqual(await connectedApps(grace.person), []);
    assert.equal(await resolved(connections, caller(grace.person)), null);
    const gone = await grace.call("disconnect", { app: "gmail" });
    assert.deepEqual([gone.status, gone.body.code], [404, "connection_not_found"]);
    assert.deepEqual(await ada.states(), { ...NONE, gmail: "connected" });
  });

  test("a link finished by someone else connects nothing, for either of them", async () => {
    const sessionUri = await ada.start("gmail");
    const wrong = await grace.call("completeConnection", { body: { sessionUri } });
    assert.deepEqual([wrong.status, wrong.body.code], [409, "wrong_person"]);
    assert.deepEqual(await grace.states(), NONE);
    assert.deepEqual(await ada.states(), NONE);
    assert.deepEqual(published(), []);

    // Were Composio to let it through, the hub's own row still belongs to Ada alone.
    const [row] = await rows();
    const account = standIn.accounts.get(row?.account_id ?? "");
    assert.ok(account);
    account.userId = `${grace.person.orgId}:${grace.person.personId}`;
    const again = await grace.call("completeConnection", { body: { sessionUri } });
    assert.deepEqual([again.status, again.body.code], [409, "wrong_person"]);
    assert.deepEqual(
      (await rows()).filter(({ live }) => live),
      [],
    );
    assert.deepEqual(published(), []);
  });

  test("a link that expired or was used, and a body that names none", async () => {
    const sessionUri = await ada.start("gmail");
    standIn.expire();
    const late = await ada.call("completeConnection", { body: { sessionUri } });
    assert.deepEqual([late.status, late.body.code], [404, "link_expired"]);

    const second = await ada.start("gmail");
    assert.equal(
      (await ada.call("completeConnection", { body: { sessionUri: second } })).status,
      200,
    );
    const twice = await ada.call("completeConnection", { body: { sessionUri: second } });
    assert.deepEqual([twice.status, twice.body.code], [404, "link_expired"]);

    standIn.calls.length = 0;
    for (const body of [
      {},
      { sessionUri: "" },
      { sessionUri: 7 },
      { sessionUri: "x".repeat(2001) },
      { sessionUri: "a\nb" },
      { sessionUri: second, person: "someone" },
    ]) {
      const bad = await ada.call("completeConnection", { body });
      assert.deepEqual([bad.status, bad.body.code], [400, "invalid_connection"]);
    }
    assert.deepEqual(standIn.calls, []);
  });

  test("an app the hub does not have cannot be connected or disconnected", async () => {
    for (const app of ["github", "GMAIL", "constructor", "../gmail"]) {
      const connect = await ada.call("connect", { app });
      assert.deepEqual([connect.status, connect.body.code], [404, "app_not_found"], app);
      const disconnect = await ada.call("disconnect", { app });
      assert.deepEqual([disconnect.status, disconnect.body.code], [404, "connection_not_found"]);
    }
    assert.deepEqual(standIn.calls, []);
  });

  test("connecting again replaces the older account, and leaves one live", async () => {
    await ada.connect("gmail");
    const [first] = await rows();
    await ada.connect("gmail");
    const [older, newer] = await rows();
    assert.deepEqual([older?.id, older?.live, older?.removed], [first?.id, false, true]);
    assert.equal(newer?.live, true);
    // The older account's tokens are gone from Composio too.
    assert.deepEqual([...standIn.accounts.keys()].includes(older?.account_id ?? ""), false);
    assert.deepEqual(await ada.states(), { ...NONE, gmail: "connected" });

    // Two links finished at the same moment still leave one.
    const both = [await ada.start("gmail"), await ada.start("gmail")];
    const done = await Promise.all(
      both.map((sessionUri) => ada.call("completeConnection", { body: { sessionUri } })),
    );
    assert.deepEqual(
      done.map(({ status }) => status),
      [200, 200],
    );
    assert.equal((await rows()).filter(({ live }) => live).length, 1);
  });

  test("the last step is tried twice, since the link that led to it is used up", async () => {
    const real = globalThis.fetch;
    const finish = async (failures: number) => {
      const sessionUri = await ada.start("notion");
      let tries = 0;
      const failing = mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
        args[1]?.method === "PATCH" && ++tries <= failures
          ? new Response("busy", { status: 503 })
          : real(...args),
      );
      try {
        const { status } = await ada.call("completeConnection", { body: { sessionUri } });
        return [status, tries];
      } finally {
        failing.mock.restore();
      }
    };
    assert.deepEqual(await finish(1), [200, 2]);
    assert.equal((await ada.states()).notion, "connected");
    assert.deepEqual(await finish(2), [502, 2]);
    // One that never finished leaves the live one as it was.
    assert.equal((await ada.states()).notion, "connected");
    await ada.call("disconnect", { app: "notion" });
  });

  test("finishing a link that something else settled meanwhile changes nothing", async () => {
    const real = globalThis.fetch;
    /** Finishes a link while `meanwhile` happens between Composio's yes and the hub's row. */
    const finish = async (sessionUri: string, meanwhile: string) => {
      const racing = mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
        const response = await real(...args);
        if (args[1]?.method === "PATCH") await db.superuser(meanwhile);
        return response;
      });
      try {
        const { status, body } = await ada.call("completeConnection", { body: { sessionUri } });
        return [status, body.code];
      } finally {
        racing.mock.restore();
      }
    };
    const started = "connected_at is null and removed_at is null";

    // The same link, finished by another request first: one connection, and one event of it.
    const twice = await ada.start("slack");
    assert.deepEqual(
      await finish(twice, `update connection set connected_at = now() where ${started}`),
      [404, "link_expired"],
    );
    assert.deepEqual(await ada.states(), { ...NONE, slack: "connected" });

    // Finished and disconnected again: it stays gone, and the live one it would replace stays live.
    await ada.connect("gmail");
    const before = published();
    const [live] = (await connectedApps(ada.person)).filter(({ app }) => app === "gmail");
    const gone = await ada.start("gmail");
    assert.deepEqual(
      await finish(
        gone,
        `update connection set connected_at = now(), removed_at = now() where ${started}`,
      ),
      [404, "link_expired"],
    );
    assert.deepEqual(
      (await connectedApps(ada.person)).filter(({ app }) => app === "gmail"),
      [live],
    );
    assert.ok(standIn.accounts.has(live?.accountId ?? ""));
    assert.deepEqual(published(), before);
  });

  test("links nobody finished never push a live account off Composio's page", async () => {
    await ada.connect("gmail");
    const userId = `${ada.person.orgId}:${ada.person.personId}`;
    for (let i = 0; i < 120; i++) {
      const id = `ca_abandoned_${i}`;
      const status = ["INITIATED", "EXPIRED", "FAILED"][i % 3] as string;
      standIn.accounts.set(id, { id, userId, app: "gmail", status });
    }
    assert.deepEqual(await ada.states(), { ...NONE, gmail: "connected" });
    const listed = await composio(standIn.settings).listAccounts(userId);
    assert.deepEqual(
      listed.map(({ status }) => status),
      ["ACTIVE"],
    );
  });

  test("an account the app no longer accepts needs connecting again", async () => {
    await ada.connect("slack");
    const [row] = await rows();
    const account = standIn.accounts.get(row?.account_id ?? "");
    assert.ok(account);
    account.status = "EXPIRED";
    assert.deepEqual(await ada.states(), { ...NONE, slack: "needs_reconnect" });
    standIn.accounts.delete(account.id);
    assert.deepEqual(await ada.states(), { ...NONE, slack: "needs_reconnect" });
  });

  test("disconnecting: the tokens go first; with Composio down nothing changes", async () => {
    await ada.connect("gmail");
    rmSync(LOCAL_LOG);
    standIn.state.down = true;
    const logged = await errors(async () => {
      const failed = await ada.call("disconnect", { app: "gmail" });
      assert.deepEqual([failed.status, failed.body.code], [502, "apps_unavailable"]);
      for (const route of ["connections", "connect"] as const) {
        const down = await ada.call(route, { app: "slack" });
        assert.deepEqual([down.status, down.body.code], [502, "apps_unavailable"], route);
      }
    });
    assert.deepEqual(logged, Array(3).fill(["composio: unavailable:", "HttpError 503"]));
    const [row, ...others] = await rows();
    assert.deepEqual([row?.live, others], [true, []]);
    assert.deepEqual(published(), []);

    standIn.state.down = false;
    const gone = await ada.call("disconnect", { app: "gmail" });
    assert.deepEqual(gone, { status: 200, body: { ok: true } });
    assert.equal(standIn.accounts.has(row?.account_id ?? ""), false);
    // Marked removed, never deleted.
    assert.deepEqual(
      (await rows()).map(({ id, removed }) => [id, removed]),
      [[row?.id, true]],
    );
    assert.deepEqual(
      published().map(({ id, type, person, data }) => ({ id, type, person, data })),
      [
        {
          id: eventId("connection.disconnected", row?.id ?? ""),
          type: "connection.disconnected",
          person: ada.person.personId,
          data: { connection: row?.id, app: "gmail" },
        },
      ],
    );
    assert.deepEqual(await ada.states(), NONE);
    const again = await ada.call("disconnect", { app: "gmail" });
    assert.deepEqual([again.status, again.body.code], [404, "connection_not_found"]);
  });

  test("disconnecting works for an account Composio has already lost", async () => {
    await ada.connect("gmail");
    standIn.accounts.clear();
    assert.equal((await ada.call("disconnect", { app: "gmail" })).status, 200);
    assert.deepEqual(await connectedApps(ada.person), []);
  });

  test("a session whose MCP address is elsewhere connects nothing", async () => {
    standIn.state.mcpOrigin = "https://evil.test";
    const logged = await errors(async () => {
      const { status, body } = await ada.call("connect", { app: "gmail" });
      assert.deepEqual([status, body.code], [502, "apps_unavailable"]);
    });
    assert.deepEqual(logged, [["composio: unavailable:", "Error"]]);
    assert.deepEqual(await rows(), []);
  });

  describe("what the agent may do with them", () => {
    const asks = (who: SessionAuthContext | null, toolName: string, toolAnnotations?: object) =>
      askForApps({
        session: { auth: { current: who } },
        toolName,
        toolAnnotations,
      } as unknown as ApprovalContext<Record<string, unknown>>);
    const READ = "gmail__GMAIL_FETCH_EMAILS";
    const CHANGE = "gmail__GMAIL_CREATE_EMAIL_DRAFT";
    const SEND = "gmail__GMAIL_SEND_EMAIL";

    test("reading never asks, a change asks on ask, and sending always asks", async () => {
      for (const [permission, change] of [
        ["ask", "user-approval"],
        ["do_anything", "approved"],
      ] as const) {
        await permit(ada.person, permission);
        const who = caller(ada.person);
        assert.equal(await asks(who, READ), "not-applicable", permission);
        assert.equal(await asks(who, CHANGE), change, permission);
        assert.equal(await asks(who, SEND), "user-approval", permission);
        // A server that says a read destroys something is held to a change's rule.
        assert.equal(await asks(who, READ, { destructiveHint: true }), change, permission);
        // Its hints never loosen anything.
        const harmless = { readOnlyHint: true, destructiveHint: false };
        assert.equal(await asks(who, CHANGE, harmless), change, permission);
        assert.equal(await asks(who, SEND, harmless), "user-approval", permission);
        for (const unlisted of ["gmail__GMAIL_DELETE_MESSAGE", "GMAIL_FETCH_EMAILS"]) {
          assert.deepEqual(
            await asks(who, unlisted, { readOnlyHint: true }),
            { type: "denied", reason: "The hub does not offer this action." },
            permission,
          );
        }
      }
    });

    test("every tool of the list gets its kind's answer, on do_anything too", async () => {
      await permit(ada.person, "do_anything");
      const expected = { read: "not-applicable", change: "approved", send: "user-approval" };
      for (const tool of APP_TOOLS) {
        const kind = kindOf(tool) as keyof typeof expected;
        assert.equal(await asks(caller(ada.person), tool), expected[kind], tool);
      }
    });

    test("a caller who is no signed-in person is denied, even a read", async () => {
      for (const who of [null, standInCaller]) {
        for (const tool of [READ, CHANGE, SEND, "unknown"]) {
          assert.deepEqual(await asks(who, tool), {
            type: "denied",
            reason: "Only a signed-in person's agent can use connected apps.",
          });
        }
      }
    });

    type Connection = {
      url: string;
      instanceKey: string;
      headers: () => Record<string, string>;
      tools: { allow: string[] };
      approval: { request: unknown; response: unknown; prompt: unknown };
    };

    test("a turn gets one guarded connection per app its person connected", async () => {
      await ada.connect("gmail");
      await ada.connect("linear");
      const found = await resolved<Record<string, Connection>>(connections, caller(ada.person));
      assert.deepEqual(Object.keys(found), ["gmail", "linear"]);
      const live = await connectedApps(ada.person);
      for (const { app, id, mcpUrl } of live) {
        const connection = found[app] as Connection;
        assert.equal(connection.url, mcpUrl);
        assert.equal(new URL(connection.url).origin, standIn.url);
        assert.equal(connection.instanceKey, id);
        assert.deepEqual(connection.tools, { allow: toolsOf(app) });
        assert.deepEqual(connection.approval, {
          request: askForApps,
          response: onlyTheRequester,
          prompt: askByName,
        });
        // The key is only in what makes the headers, never in what could be saved.
        assert.deepEqual(connection.headers(), { "x-api-key": API_KEY });
        assert.doesNotMatch(JSON.stringify(connection), new RegExp(API_KEY));
      }
    });

    test("a turn on the person's own Mac gets the same apps, guarded the same", async () => {
      await ada.connect("gmail");
      const { attributes, ...cloud } = caller(ada.person);
      const onMac = { ...cloud, attributes: { ...attributes, mac_seat: "claude" } };
      const [mac, inCloud] = [
        await resolved<Record<string, Connection>>(connections, onMac),
        await resolved<Record<string, Connection>>(connections, caller(ada.person)),
      ];
      assert.deepEqual(Object.keys(mac), ["gmail"]);
      assert.deepEqual(JSON.stringify(mac), JSON.stringify(inCloud));
      assert.equal(mac.gmail?.approval.request, askForApps);
      // The agent is told so, and what only that Mac has.
      const about = JSON.stringify(await resolved(capabilities, onMac));
      assert.match(about, /Their connected apps: Gmail/);
      assert.match(about, /On their Mac, where you are running/);
      const elsewhere = JSON.stringify(await resolved(capabilities, caller(ada.person)));
      assert.doesNotMatch(elsewhere, /their Mac/);
      // Where it runs loosens nothing: sending asks on do anything too.
      await permit(ada.person, "do_anything");
      assert.equal(await asks(onMac, CHANGE), "approved");
      assert.equal(await asks(onMac, SEND), "user-approval");
      await permit(ada.person, "ask");
      assert.equal(await asks(onMac, CHANGE), "user-approval");
    });

    test("nobody, nothing connected or no key: no connections, and no error", async () => {
      const logged = await errors(async () => {
        for (const who of [null, standInCaller, caller(ada.person)]) {
          assert.equal(await resolved(connections, who), null);
        }
        await ada.connect("gmail");
        delete process.env.COMPOSIO_API_KEY;
        try {
          assert.equal(await resolved(connections, caller(ada.person)), null);
        } finally {
          process.env.COMPOSIO_API_KEY = API_KEY;
        }
      });
      assert.deepEqual(logged, []);
    });

    test("an error while loading them costs the turn its apps, not the turn", async () => {
      await ada.connect("gmail");
      // A row whose address is not Composio's: the key must not go there.
      await db.superuser("update connection set mcp_url = 'https://evil.test/mcp'");
      const logged = await errors(async () => {
        assert.equal(await resolved(connections, caller(ada.person)), null);
        // An id that is none of ours, so the database refuses the scope.
        const nobody: Person = { orgId: "x", personId: "y", role: "member" };
        assert.equal(await resolved(connections, caller(nobody)), null);
      });
      const line = [
        "connections not loaded",
        { session: "ses_abc", turn: "turn_1", error: "Error" },
      ];
      assert.deepEqual(logged, [line, line]);
    });

    test("only the main agent is told that it can change the person's agents, and only alone with them", async () => {
      const text = async (more: Record<string, string>) => {
        const who = caller(ada.person);
        const attributes = { ...who.attributes, ...more };
        return JSON.stringify(await resolved(capabilities, { ...who, attributes }));
      };
      const { row } = await makeAgent(ada.person, { name: "Lawyer" });
      const main = (await agentsOf(ada.person))[0]?.id as string;
      const onMac = { agent_id: main, mac_seat: "claude" };
      for (const more of [{}, { agent_id: main }, onMac] as Record<string, string>[])
        assert.match(await text(more), /`manage_agents`/, JSON.stringify(more));
      const shared = { agent_id: main, shared_chat: randomUUID() };
      for (const more of [{ agent_id: row.id }, shared] as Record<string, string>[])
        assert.doesNotMatch(await text(more), /manage_agents/, JSON.stringify(more));
      await removeAgent(ada.person, row.id);
    });

    test("only the main agent, alone with them, is told of the others and how to give one work", async () => {
      const text = async (more: Record<string, string> = {}) => {
        const who = caller(ada.person);
        const attributes = { ...who.attributes, ...more };
        return JSON.stringify(await resolved(capabilities, { ...who, attributes }));
      };
      assert.doesNotMatch(await text(), /ask_agent/, "there is no other");
      const { row } = await makeAgent(ada.person, { name: "Lawyer", job: "Reads\nleases" });
      // As a string in a string: a line break in a job begins no line of its own.
      const said = JSON.parse(await text()).content as string;
      assert.match(said, /`eve__tool\(\{ name: "ask_agent", input: \{ id, agent, task \} \}\)`/);
      assert.ok(said.includes(`"Lawyer" (id ${row.id}; its job: "Reads\\nleases")`), said);
      assert.doesNotMatch(said, /`jobs`/, "our cloud's model has none");
      // Where the person's own plan answers, that is a job too, and how to use those is said there alone.
      const onMac = JSON.parse(await text({ mac_seat: "claude" })).content as string;
      assert.match(onMac, /Lawyer.+with `jobs`: `start`, with its `agent: \{ id, name \}`/);
      assert.match(onMac, /\n# Jobs\n/);
      // A job is given their newest message, and what is asked by `ask_agent` is not.
      assert.match(onMac, /sees nothing of this one but the person's newest message/);
      assert.match(said, /sees nothing of this one\. /);
      assert.doesNotMatch(onMac, /ask_agent/);
      await changeAgent(ada.person, row.id, { paused: true });
      assert.match(JSON.parse(await text()).content, /leases"; off, so it takes no work\)/);
      const shared = { shared_chat: randomUUID() };
      for (const more of [
        { agent_id: row.id },
        shared,
        { ...shared, mac_seat: "claude" },
        { in_job: "yes", mac_seat: "claude" },
      ] as Record<string, string>[])
        assert.doesNotMatch(await text(more), /ask_agent|Lawyer"/, JSON.stringify(more));
      // A job has none of its own, nor has a chat for a shared one. Another agent of theirs has.
      for (const [more, has] of [
        [{ in_job: "yes" }, false],
        [shared, false],
        [{ agent_id: row.id }, true],
      ] as [Record<string, string>, boolean][])
        assert.equal((await text({ ...more, mac_seat: "claude" })).includes("# Jobs"), has);
      await removeAgent(ada.person, row.id);
    });

    test("jobs are for their own plan alone, and a card for one is answered by who asked", async () => {
      const tool = (mac: Record<string, string>) => {
        const who = caller(ada.person);
        const attributes = { ...who.attributes, ...mac };
        return resolved<{ approval: { response: unknown } } | null>(jobs, { ...who, attributes });
      };
      assert.equal(await tool({}), null);
      assert.equal((await tool({ mac_seat: "claude" }))?.approval.response, onlyTheRequester);
    });

    test("the model is told exactly what this person has", async (t) => {
      await ada.connect("notion");
      const text = async (who: SessionAuthContext) =>
        JSON.stringify(await resolved(capabilities, who));
      const cloudAda = await text(caller(ada.person));
      assert.doesNotMatch(cloudAda, /remember things about them|cloud computer/);
      const set = { HUB_MEMORY_ID: "m1", HUB_SANDBOX_URL: "https://vm.test" };
      Object.assign(process.env, set, { HUB_SANDBOX_SECRET: "s".repeat(32) });
      t.after(() => {
        for (const name of [...Object.keys(set), "HUB_SANDBOX_SECRET"]) delete process.env[name];
      });
      const withBoth = await text(caller(ada.person));
      assert.match(withBoth, /remember things about them/);
      assert.match(withBoth, /# Using your cloud computer/);
      assert.match(withBoth, /\/workspace/);
      assert.match(cloudAda, /Their connected apps: Notion \([^)]*\)\./);
      assert.match(cloudAda, /cannot use yet: Gmail/);
      assert.doesNotMatch(cloudAda, /On their Mac/);
      const macAda = await text({
        ...caller(ada.person),
        attributes: { ...caller(ada.person).attributes, mac_seat: "claude" },
      });
      assert.match(macAda, /On their Mac/);
      assert.doesNotMatch(macAda, /Using your cloud computer|\/workspace|read_file|write_file/);
      // An hourly look is told of what it may use there, and of nothing else.
      const look = await text({
        ...caller(ada.person),
        attributes: {
          ...caller(ada.person).attributes,
          ...{ mac_seat: "claude", in_job: "j", [PREPARES]: "yes" },
        },
      });
      assert.match(look, /Gmail|Notion/);
      assert.doesNotMatch(look, /On their Mac|web_search|read_page|connect_app|schedules/);
      assert.match(await text(caller(grace.person)), /They have connected no apps/);
      assert.equal(await resolved(capabilities, standInCaller), null);
      delete process.env.COMPOSIO_API_KEY;
      try {
        // Without the key nothing works, so nothing is offered.
        assert.doesNotMatch(await text(caller(ada.person)), /Notion|Gmail/);
      } finally {
        process.env.COMPOSIO_API_KEY = API_KEY;
      }
    });

    test("an error while reading what they have leaves the model the hub's own tools", async () => {
      await ada.connect("gmail");
      const tools = toolsFor({ cloud: false, browses: false });
      const read = async (who: SessionAuthContext, has = tools) => {
        const content = capabilitiesText({ tools: has, connected: [], connectable: [] });
        const builtIn = JSON.stringify(defineInstructions({ content }));
        assert.equal(JSON.stringify(await resolved(capabilities, who)), builtIn);
      };
      const logged = await errors(async () => {
        // An id that is none of ours, so the database refuses the scope, and nothing says it is their
        // main agent.
        await read(
          caller({ orgId: "x", personId: "y", role: "member" }),
          tools.filter((tool) => tool !== "manage_agents"),
        );
        process.env.COMPOSIO_API_URL = "nonsense";
        try {
          await read(caller(ada.person));
        } finally {
          process.env.COMPOSIO_API_URL = standIn.url;
        }
      });
      const ids = { session: "ses_abc", turn: "turn_1", error: "Error" };
      const line = ["connections not loaded", ids];
      // Their skills are read apart, and only the database's refusal stops that.
      assert.deepEqual(logged, [line, ["skills not loaded", ids], line]);
    });

    test("connect_app says how an app stands, and never an address", async () => {
      const run = (who: SessionAuthContext | null, app: AppName) =>
        connectApp.execute({ app }, {
          session: { auth: { current: who } },
        } as unknown as ToolContext) as Promise<{ app: string; name: string; status: string }>;
      const status = async (app: AppName, who: SessionAuthContext | null = caller(ada.person)) => {
        const answer = await run(who, app);
        assert.deepEqual(Object.keys(answer), ["app", "name", "status"]);
        assert.doesNotMatch(JSON.stringify(answer), /http|link|ca_|trs_/);
        return answer.status;
      };
      assert.equal(await status("gmail"), "not_connected");
      // Asking starts nothing: the Connect card does, when the person presses it.
      assert.deepEqual([standIn.calls, await rows()], [[], []]);
      await ada.connect("gmail");
      assert.equal(await status("gmail"), "connected");
      assert.equal(await status("gmail", caller(grace.person)), "not_connected");
      for (const account of standIn.accounts.values()) account.status = "EXPIRED";
      assert.equal(await status("gmail"), "needs_reconnect");
      assert.equal(await status("gmail", standInCaller), "unavailable");
      standIn.state.down = true;
      await errors(async () => assert.equal(await status("gmail"), "unavailable"));
      const schema = connectApp.inputSchema as unknown as {
        safeParse: (input: unknown) => { success: boolean };
      };
      assert.equal(schema.safeParse({ app: "github" }).success, false);
      assert.equal(schema.safeParse({ app: "gmail", person: "x" }).success, false);
    });
  });

  test("an app's call is one tool.used: which tool and how it ended, never what it said", async () => {
    const { default: hook } = await import("#hooks/app-events.ts");
    const settle = async (name: string, data: object) => {
      rmSync(LOCAL_LOG, { force: true });
      const event = (line: number, type: string, more: object) => ({
        type,
        data: { callId: "call_7", ...more },
        scope: { turnId: "turn_0" },
        meta: {
          at: `2026-12-23T07:28:0${line}.000Z`,
          position: { line, index: 0 },
          endOfLine: true,
        },
      });
      const settled = event(3, "call.settled", data);
      const view = foldEvents(emptySessionView(), [
        event(0, "call.requested", {
          capability: { name, kind: "tool" },
          input: { body: "privacy canary" },
          owner: { runId: "run_1" },
        }),
        settled,
      ] as unknown as Parameters<typeof foldEvents>[1]);
      const run = hook.events?.["call.settled"] as (e: unknown, c: unknown) => unknown;
      await run(settled, {
        session: { id: "ses_abc", turn: { id: "turn_0" }, auth: { current: caller(ada.person) } },
        view,
        now: new Date("2026-12-23T07:28:03.000Z"),
      });
      return published();
    };
    const SEND = "gmail__GMAIL_SEND_EMAIL";
    const said = { outcome: "completed", output: { successful: true, data: "privacy canary" } };
    assert.deepEqual(await settle(SEND, said), [
      {
        id: eventId("tool.used", "ses_abc", "call_7"),
        version: 1,
        time: "2026-12-23T07:28:03.000Z",
        org: ada.person.orgId,
        person: ada.person.personId,
        session: "ses_abc",
        turn: "turn_0",
        type: "tool.used",
        data: { tool: SEND, outcome: "ok", duration_ms: 3000 },
      },
    ]);
    const outcomeOf = async (data: object) =>
      (await settle(SEND, data)).map((event) => (event.data as { outcome: string }).outcome);
    assert.deepEqual(await outcomeOf({ outcome: "completed", output: "text" }), ["ok"]);
    assert.deepEqual(await outcomeOf({ outcome: "completed", output: null }), ["ok"]);
    assert.deepEqual(await outcomeOf({ outcome: "completed", output: { successful: false } }), [
      "failed",
    ]);
    assert.deepEqual(
      await outcomeOf({ outcome: "failed", error: { code: "X", message: "privacy canary" } }),
      ["failed"],
    );
    // The hub's own tools count themselves; a call refused or stopped was not used.
    assert.deepEqual(await settle("web_search", said), []);
    assert.deepEqual(await settle("gmail__GMAIL_DELETE_MESSAGE", said), []);
    for (const outcome of ["rejected", "interrupted", "abandoned"]) {
      assert.deepEqual(await settle(SEND, { outcome }), [], outcome);
    }

    // A hook that throws would fail the person's turn.
    const run = hook.events?.["call.settled"] as (e: unknown, c: unknown) => unknown;
    const logged = await errors(async () =>
      run({ data: { callId: "call_7" } }, { session: { id: "ses_abc" }, view: undefined }),
    );
    assert.deepEqual(logged, [
      ["app event not built", { session: "ses_abc", id: "call_7", name: "TypeError" }],
    ]);
  });
});
