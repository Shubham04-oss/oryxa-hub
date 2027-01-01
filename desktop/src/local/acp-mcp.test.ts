import assert from "node:assert/strict";
import http from "node:http";
import { describe, test } from "node:test";
import { startHubMcpBridge } from "./acp-mcp.ts";
import type { HubTool } from "./driver.ts";

/** Raw HTTP request helper that allows custom Host and Origin headers for security testing. */
function rawRequest(
  url: string,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: options.path ?? parsed.pathname,
        method: options.method ?? "POST",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe("ACP loopback HTTP MCP bridge", () => {
  test("enforces bearer auth, loopback Host, Origin rejection, method/path checks, and body limit", async () => {
    const abort = new AbortController();
    const bridge = await startHubMcpBridge({ tools: () => [], signal: () => abort.signal });
    try {
      assert.match(bridge.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      assert.equal(bridge.config.type, "http");
      assert.equal(bridge.config.name, "oryxa");
      assert.equal(bridge.config.headers[0]?.value, `Bearer ${bridge.token}`);

      // Missing or wrong bearer token -> 401
      assert.equal((await rawRequest(bridge.url, { body: "{}" })).status, 401);
      assert.equal(
        (
          await rawRequest(bridge.url, {
            headers: { authorization: "Bearer wrong-token" },
            body: "{}",
          })
        ).status,
        401,
      );

      // Browser Origin header -> 403 even with valid token
      assert.equal(
        (
          await rawRequest(bridge.url, {
            headers: {
              authorization: `Bearer ${bridge.token}`,
              origin: "https://evil.example",
            },
            body: "{}",
          })
        ).status,
        403,
      );

      // DNS rebinding Host header -> 403 even with valid token
      assert.equal(
        (
          await rawRequest(bridge.url, {
            headers: {
              authorization: `Bearer ${bridge.token}`,
              host: "rebind.evil.example",
            },
            body: "{}",
          })
        ).status,
        403,
      );

      // Wrong path -> 404; GET -> 405; DELETE -> 200
      assert.equal(
        (
          await rawRequest(bridge.url, {
            path: "/other",
            headers: { authorization: `Bearer ${bridge.token}` },
            body: "{}",
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await rawRequest(bridge.url, {
            method: "GET",
            headers: { authorization: `Bearer ${bridge.token}` },
          })
        ).status,
        405,
      );
      assert.equal(
        (
          await rawRequest(bridge.url, {
            method: "DELETE",
            headers: { authorization: `Bearer ${bridge.token}` },
          })
        ).status,
        200,
      );

      // Oversized payload -> 413
      assert.equal(
        (
          await rawRequest(bridge.url, {
            headers: { authorization: `Bearer ${bridge.token}` },
            body: "x".repeat(4 * 1024 * 1024 + 16),
          })
        ).status,
        413,
      );
    } finally {
      await bridge.close();
    }
  });

  test("serves initialize, notifications, tools/list, tools/call with images, batching, and abort propagation", async () => {
    let abort = new AbortController();
    let readCount = 0;
    let lastSignal: AbortSignal | undefined;
    /** Called once a tool runs that waits to be stopped: what stops it before that would stop nothing. */
    let hangs = () => {};
    const isHanging = () => new Promise<void>((done) => (hangs = done));
    const tools: HubTool[] = [
      {
        name: "eve__tool",
        description: "Runs a hub app tool.",
        inputSchema: { properties: { q: { type: "string" } } },
        run: async (input, signal) => {
          lastSignal = signal;
          const q = (input as { q?: string }).q ?? "";
          if (q === "hang") {
            hangs();
            return new Promise((done) => {
              signal.addEventListener("abort", () => done({ output: "aborted", isError: true }), {
                once: true,
              });
            });
          }
          return { output: `ok:${q}`, isError: false, picture: q === "img" ? "anBn" : undefined };
        },
      },
    ];

    const bridge = await startHubMcpBridge({
      tools: () => tools,
      signal: () => abort.signal,
      onRead: () => {
        readCount++;
      },
    });
    const post = (body: unknown) =>
      rawRequest(bridge.url, {
        headers: {
          authorization: `Bearer ${bridge.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    try {
      const init = await post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      });
      assert.equal(init.status, 200);
      assert.ok(init.headers["mcp-session-id"]);
      assert.deepEqual(JSON.parse(init.body), {
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "oryxa", version: "1" },
        },
      });

      // Notification returns 202 with empty body.
      const notif = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
      assert.equal(notif.status, 202);
      assert.equal(notif.body, "");

      // Batch ping + tools/list
      const batch = await post([
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
      ]);
      assert.equal(batch.status, 200);
      assert.equal(readCount, 1);
      const batchJson = JSON.parse(batch.body) as { id: number; result: unknown }[];
      assert.deepEqual(batchJson[0]?.result, {});
      assert.deepEqual(batchJson[1]?.result, {
        tools: [
          {
            name: "eve__tool",
            description: "Runs a hub app tool.",
            inputSchema: { type: "object", properties: { q: { type: "string" } } },
          },
        ],
      });

      // tools/call with picture + unknown tool error
      const imgCall = await post({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "eve__tool", arguments: { q: "img" } },
      });
      assert.deepEqual(JSON.parse(imgCall.body).result, {
        content: [
          { type: "text", text: "ok:img" },
          { type: "image", data: "anBn", mimeType: "image/jpeg" },
        ],
        isError: false,
      });

      const missing = await post({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "nope", arguments: {} },
      });
      assert.equal(JSON.parse(missing.body).result.isError, true);

      // Aborting turn signal aborts in-flight tool.run
      let running = isHanging();
      const pending = post({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "eve__tool", arguments: { q: "hang" } },
      });
      await running;
      assert.equal(lastSignal?.aborted, false);
      abort.abort();
      abort = new AbortController();
      const abortedRes = await pending;
      assert.equal(JSON.parse(abortedRes.body).result.output, undefined);
      assert.equal(JSON.parse(abortedRes.body).result.content[0].text, "aborted");
      assert.equal(JSON.parse(abortedRes.body).result.isError, true);

      // M6: MCP notifications/cancelled aborts the matching in-flight tools/call by requestId.
      running = isHanging();
      const pendingCancel = post({
        jsonrpc: "2.0",
        id: "call-cancel-1",
        method: "tools/call",
        params: { name: "eve__tool", arguments: { q: "hang" } },
      });
      await running;
      assert.equal(lastSignal?.aborted, false);
      const cancelNotif = await post({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: "call-cancel-1", reason: "timeout" },
      });
      assert.equal(cancelNotif.status, 202);
      const cancelledRes = await pendingCancel;
      assert.equal(JSON.parse(cancelledRes.body).result.content[0].text, "aborted");
      assert.equal(JSON.parse(cancelledRes.body).result.isError, true);
    } finally {
      await bridge.close();
    }
  });
});
