// A stand-in for Composio: the REST calls agent/lib/composio.ts makes, the app's sign-in page, and
// each session's MCP server, kept in memory. The tests run it in-process; for a local run:
//
//   node test/composio-stand-in.ts      # listens on 127.0.0.1:4200, or PORT
//
// then start the hub with COMPOSIO_API_URL and COMPOSIO_API_KEY as printed. Its sign-in page asks
// nothing and sends the browser straight back. Never use it outside a developer's machine.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { type AppName, kindOf, toolsOf } from "#lib/apps.ts";

export const API_KEY = "ak_test_stand_in";

type Account = { id: string; userId: string; app: string; status: string };
type Session = { userId: string; app: AppName; accounts: string[] };
type Json = Record<string, unknown>;
type Reply = [status: number, body?: unknown, headers?: Record<string, string>];

const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

export async function startComposioStandIn(options: { port?: number } = {}) {
  const accounts = new Map<string, Account>();
  const sessions = new Map<string, Session>();
  const links = new Map<string, { account: Account; callback: string }>();
  const held = new Map<string, Account>(); // session_uri -> the account waiting for its person
  /** Every request, so a test can say what was sent and what was not. */
  const calls: { method: string; path: string; key: string | undefined; body: Json }[] = [];
  /** What each tool call was given. */
  const used: { tool: string; account: string | undefined; input: unknown }[] = [];
  const state = {
    /** Answer every REST call with 503, as when Composio is down. */
    down: false,
    /** What a tool answers with, by its name, in place of the stand-in's own words. */
    data: {} as Record<string, unknown>,
    /** An app's tools, as Composio's own list of them has them. */
    tools: {} as Record<string, unknown[]>,
    /** Answer a tool that the hub runs itself with 400, as when it does not take what it is given. */
    badInput: false,
    /** How long a tool that the hub runs itself takes. */
    slow: 0,
    /** Another origin for the MCP address of new sessions. */
    mcpOrigin: "",
  };
  let url = "";

  /** One JSON-RPC message of a session's MCP server. */
  function mcp(session: Session, message: Json): Reply {
    const result = (value: object): Reply => [
      200,
      { jsonrpc: "2.0", id: message.id, result: value },
    ];
    const params = (message.params ?? {}) as Json;
    if (message.id === undefined) return [202];
    if (message.method === "initialize") {
      return result({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "composio-stand-in", version: "1" },
      });
    }
    if (message.method === "tools/list") {
      // One more than the hub offers, as the real server has many more.
      const names = [...toolsOf(session.app), `${session.app.toUpperCase()}_DELETE_EVERYTHING`];
      return result({
        tools: names.map((name) => ({
          name,
          description: `${name} in the stand-in.`,
          inputSchema: { type: "object", properties: {}, additionalProperties: true },
          annotations: { readOnlyHint: kindOf(`${session.app}__${name}`) === "read" },
        })),
      });
    }
    if (message.method === "tools/call") {
      const account = accounts.get(session.accounts[0] ?? "");
      used.push({ tool: String(params.name), account: account?.id, input: params.arguments });
      const answer = account
        ? { successful: true, data: state.data[String(params.name)] ?? { from: "the stand-in" } }
        : { successful: false, error: "No connected account.", data: {} };
      return result({ content: [{ type: "text", text: JSON.stringify(answer) }] });
    }
    return [200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Not found" } }];
  }

  function rest(method: string, path: string, query: URLSearchParams, body: Json): Reply {
    if (method === "POST" && path === "/api/v3.1/tool_router/session") {
      const [app] = (body.toolkits as { enable: AppName[] }).enable;
      const id = newId("trs");
      sessions.set(id, { userId: String(body.user_id), app, accounts: [] });
      const mcpUrl = `${state.mcpOrigin || url}/tool_router/v3/${id}/mcp`;
      return [201, { session_id: id, mcp: { type: "http", url: mcpUrl } }];
    }
    const [, sessionId = "", link] =
      /^\/api\/v3\.1\/tool_router\/session\/([\w-]+)(\/link)?$/.exec(path) ?? [];
    const session = sessions.get(sessionId);
    if (session && method === "PATCH" && !link) {
      session.accounts = (body.connected_accounts as Record<string, string[]>)[session.app] ?? [];
      return [200, { session_id: sessionId }];
    }
    if (session && method === "POST" && link) {
      const account = {
        id: newId("ca"),
        userId: session.userId,
        app: session.app,
        status: "INITIATED",
      };
      accounts.set(account.id, account);
      const token = newId("lk");
      links.set(token, { account, callback: String(body.callback_url) });
      return [
        201,
        {
          link_token: token,
          redirect_url: `${url}/link/${token}`,
          connected_account_id: account.id,
        },
      ];
    }
    const ran = /^\/api\/v3\.1\/tool_router\/session\/([\w-]+)\/execute$/.exec(path)?.[1] ?? "";
    const runner = sessions.get(ran);
    if (runner && method === "POST") {
      if (state.badInput) return [400, { error: { message: "Invalid input." } }];
      const tool = String(body.tool_slug);
      const account = accounts.get(runner.accounts[0] ?? "");
      used.push({ tool, account: account?.id, input: body.arguments });
      if (account && toolsOf(runner.app).includes(tool)) {
        const data = state.data[tool] ?? {};
        return [200, { result_type: "completed", data, error: null, log_id: "log_1" }];
      }
      const error = "No connected account.";
      return [200, { result_type: "failed", data: {}, error, log_id: "log_1" }];
    }
    if (method === "POST" && path === "/api/v3.1/connected_accounts/complete_auth") {
      const account = held.get(String(body.session_uri));
      if (!account) return [404, { error: { message: "Session not found or expired." } }];
      if (account.userId !== body.user_id) return [400, { error: { message: "Mismatch." } }];
      held.delete(String(body.session_uri)); // single use
      account.status = "ACTIVE";
      return [200, { connected_account_id: account.id, toolkit_slug: account.app }];
    }
    if (method === "GET" && path === "/api/v3.1/tools") {
      const all = state.tools[query.get("toolkit_slug") ?? ""] ?? [];
      const [from, limit] = [Number(query.get("cursor") ?? 0), Number(query.get("limit"))];
      const next = from + limit < all.length ? `${from + limit}` : null;
      return [200, { items: all.slice(from, from + limit), next_cursor: next }];
    }
    if (method === "GET" && path === "/api/v3/connected_accounts") {
      const users = query.getAll("user_ids");
      const statuses = query.getAll("statuses");
      const items = [...accounts.values()]
        .filter((account) => users.includes(account.userId))
        .filter(({ status }) => statuses.length === 0 || statuses.includes(status))
        .reverse() // newest first, one page of them
        .slice(0, Number(query.get("limit") ?? 20))
        .map(({ id, status, app }) => ({ id, status, toolkit: { slug: app } }));
      return [200, { items, next_cursor: null }];
    }
    const accountId = /^\/api\/v3\/connected_accounts\/([\w-]+)$/.exec(path)?.[1] ?? "";
    if (method === "DELETE" && accountId) {
      return accounts.delete(accountId) ? [200, { success: true }] : [404, {}];
    }
    return [404, { error: { message: "Not found" } }];
  }

  /** The person signs in at the app: Composio holds the account and sends their browser back. */
  function signIn(token: string): string | undefined {
    const link = links.get(token);
    if (!link) return undefined;
    const sessionUri = newId("auth_session");
    held.set(sessionUri, link.account);
    return `${link.callback}?session_uri=${sessionUri}`;
  }

  async function answerTo(request: IncomingMessage): Promise<Reply> {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://stand-in");
    const method = request.method ?? "GET";
    if (pathname.startsWith("/link/")) {
      const back = signIn(pathname.slice("/link/".length));
      return back ? [302, undefined, { location: back }] : [404, {}];
    }
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = (raw ? JSON.parse(raw) : {}) as Json;
    const key = request.headers["x-api-key"] as string | undefined;
    calls.push({ method, path: pathname, key, body });
    if (key !== API_KEY) return [401, { error: { message: "Unauthorized" } }];
    const session = sessions.get(/^\/tool_router\/v3\/([\w-]+)\/mcp$/.exec(pathname)?.[1] ?? "");
    // No stream of its own to offer, which the transport allows.
    if (session) return method === "POST" ? mcp(session, body) : [405];
    if (state.down) return [503, { error: { message: "Down." } }];
    if (pathname.endsWith("/execute")) await new Promise((done) => setTimeout(done, state.slow));
    // As strict servers are: a request that says it carries JSON must.
    if (!raw && request.headers["content-type"]) return [400, { error: { message: "No body." } }];
    return rest(method, pathname, searchParams, body);
  }

  const server = createServer(async (request, response) => {
    const [status, body, headers] = await answerTo(request);
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(body === undefined ? undefined : JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    settings: { apiKey: API_KEY, apiUrl: url },
    state,
    accounts,
    sessions,
    calls,
    used,
    /** Signs in at the address `startConnect` gave, and returns the `session_uri` it came back with. */
    finish(linkUrl: string): string {
      const back = signIn(new URL(linkUrl).pathname.slice("/link/".length));
      if (!back) throw new Error("the stand-in made no such link");
      return new URL(back).searchParams.get("session_uri") ?? "";
    },
    /** Ten minutes later: what was held is gone. */
    expire: () => held.clear(),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

if (import.meta.main) {
  const standIn = await startComposioStandIn({ port: Number(process.env.PORT ?? 4200) });
  console.log(`Composio stand-in on ${standIn.url}. Run the hub with:
  COMPOSIO_API_URL=${standIn.url}
  COMPOSIO_API_KEY=${API_KEY}`);
}
