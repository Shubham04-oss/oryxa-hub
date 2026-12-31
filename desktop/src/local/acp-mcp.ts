// Per-session loopback Streamable HTTP MCP server exposing the hub's closed tool list to ACP
// agents (`session/new` `mcpServers: [{ type: "http", ... }]`). Bound strictly to 127.0.0.1 with
// a 32-byte per-session bearer token, strict Host checking, and Origin rejection so browser pages
// or other local processes cannot reach or rebind it. Zero hub cookies or OAuth tokens ever cross.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Answer, HubTool } from "./driver.ts";

/** ACP v1 `McpServerHttp` entry passed in `session/new`. */
export type AcpMcpServerHttp = {
  type: "http";
  name: string;
  url: string;
  headers: { name: string; value: string }[];
};

export type HubMcpBridge = {
  /** Ready to include directly in ACP `session/new` `mcpServers`. */
  config: AcpMcpServerHttp;
  url: string;
  token: string;
  close: () => Promise<void>;
};

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MCP_PATH = "/mcp";

type RpcMessage = {
  jsonrpc?: unknown;
  id?: number | string | null;
  method?: unknown;
  params?: unknown;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Constant-time check for `Authorization: Bearer <token>`. */
function authorized(header: string | undefined, expected: Buffer): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice("Bearer ".length), "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Reads an HTTP request body up to `MAX_BODY_BYTES`, rejecting oversized payloads. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let oversized = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        oversized = true;
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(oversized ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, sessionId?: string) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    ...(sessionId && { "mcp-session-id": sessionId }),
  });
  res.end(payload);
}

/**
 * Starts an ephemeral loopback HTTP MCP server serving `tools()` to one ACP session.
 * `signal()` returns the active turn's abort signal so stopping or ending a turn cancels in-flight
 * hub tool calls cleanly.
 */
export async function startHubMcpBridge(options: {
  tools: () => readonly HubTool[];
  signal: () => AbortSignal;
  onRead?: () => void;
  name?: string;
}): Promise<HubMcpBridge> {
  const token = randomBytes(32).toString("hex");
  const expectedToken = Buffer.from(token, "utf8");
  const sessionId = randomBytes(16).toString("hex");
  const serverName = options.name ?? "oryxa";
  /** In-flight tool calls keyed by JSON-RPC request id so `notifications/cancelled` aborts them. */
  const inFlight = new Map<string, AbortController>();
  const idKey = (id: number | string) => `${typeof id}:${id}`;
  let port = 0;
  let closed = false;

  async function handleOne(
    msg: RpcMessage,
    reqSignal: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    const hasId = msg.id !== undefined && msg.id !== null;
    const id = hasId ? msg.id : undefined;
    const method = typeof msg.method === "string" ? msg.method : "";
    const params = isObject(msg.params) ? msg.params : {};

    // Notifications (no `id`): honour MCP `notifications/cancelled` by aborting the matching call.
    if (!hasId) {
      if (method === "notifications/cancelled") {
        const rid = params.requestId;
        if (typeof rid === "number" || typeof rid === "string") {
          const key = idKey(rid);
          const controller = inFlight.get(key);
          if (controller) {
            inFlight.delete(key);
            controller.abort("mcp_cancelled");
          }
        }
      }
      return null;
    }

    if (method === "initialize") {
      const protocolVersion =
        typeof params.protocolVersion === "string" && params.protocolVersion
          ? params.protocolVersion
          : "2025-03-26";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: serverName, version: "1" },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      options.onRead?.();
      const list = closed ? [] : options.tools();
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: list.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema: { ...inputSchema, type: "object" },
          })),
        },
      };
    }

    if (method === "tools/call") {
      const toolName = typeof params.name === "string" ? params.name : "";
      const args = isObject(params.arguments) ? params.arguments : {};
      const tool = closed ? undefined : options.tools().find(({ name }) => name === toolName);
      const callAbort = new AbortController();
      const key = typeof id === "number" || typeof id === "string" ? idKey(id) : undefined;
      if (key) inFlight.set(key, callAbort);
      const combined = AbortSignal.any([options.signal(), reqSignal, callAbort.signal]);
      try {
        const answer: Answer = tool
          ? await tool.run(args, combined)
          : { output: "There is no such tool any more.", isError: true };
        const seen = answer.picture
          ? [{ type: "image", data: answer.picture, mimeType: "image/jpeg" }]
          : [];
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: answer.output }, ...seen],
            isError: answer.isError,
          },
        };
      } finally {
        if (key && inFlight.get(key) === callAbort) inFlight.delete(key);
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Method not found" },
    };
  }

  const server = createServer(async (req, res) => {
    // Reject browser requests (Origin header) and DNS rebinding (non-loopback Host header).
    if (req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${port}`) {
      res.writeHead(403).end();
      return;
    }
    if (!authorized(req.headers.authorization, expectedToken)) {
      res.writeHead(401).end();
      return;
    }
    const urlPath = (req.url ?? "").split("?")[0];
    if (urlPath !== MCP_PATH) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(200).end();
      return;
    }
    if (req.method === "GET") {
      res.writeHead(405, { allow: "POST, DELETE" }).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST, DELETE" }).end();
      return;
    }

    const reqAbort = new AbortController();
    // Track client disconnect on `res` (not `req`, which emits `close` as soon as the body is read).
    res.on("close", () => {
      if (!res.writableEnded) reqAbort.abort();
    });

    let raw: string | null;
    try {
      raw = await readBody(req);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (raw === null) {
      res.writeHead(413).end();
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      sendJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }

    try {
      if (Array.isArray(parsed)) {
        const responses = (
          await Promise.all(
            parsed.filter(isObject).map((entry) => handleOne(entry as RpcMessage, reqAbort.signal)),
          )
        ).filter((item): item is Record<string, unknown> => item !== null);
        if (responses.length === 0) {
          res.writeHead(202).end();
          return;
        }
        sendJson(res, 200, responses, sessionId);
        return;
      }
      if (!isObject(parsed)) {
        sendJson(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        });
        return;
      }
      const reply = await handleOne(parsed as RpcMessage, reqAbort.signal);
      if (reply === null) {
        res.writeHead(202).end();
        return;
      }
      const isInit = parsed.method === "initialize";
      sendJson(res, 200, reply, isInit ? sessionId : undefined);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: "2.0",
          id:
            isObject(parsed) && (typeof parsed.id === "number" || typeof parsed.id === "string")
              ? parsed.id
              : null,
          error: { code: -32603, message: "Internal error" },
        });
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const addr = server.address() as AddressInfo | null;
      if (!addr) return reject(new Error("Could not bind loopback MCP bridge"));
      port = addr.port;
      resolve();
    });
  });

  const url = `http://127.0.0.1:${port}${MCP_PATH}`;
  return {
    url,
    token,
    config: {
      type: "http",
      name: serverName,
      url,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    },
    close: () => {
      closed = true;
      for (const controller of inFlight.values()) controller.abort("bridge_closed");
      inFlight.clear();
      server.closeAllConnections?.();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
