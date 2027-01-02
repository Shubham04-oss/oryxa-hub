// An MCP server to test with (own-servers.test.ts): over stdio when it is run, or given to a test's own HTTP server.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";

const text = (words: string) => ({ content: [{ type: "text", text: words }] });
const wait = (ms: unknown) => new Promise((done) => setTimeout(done, Number(ms)));

export function standIn() {
  const server = new Server(
    { name: "stand-in", version: "1" },
    { capabilities: { tools: { listChanged: true } } },
  );
  const names = [
    ...["where", "long", "slow", "crash", "picture", "fails", "refuses", "more", "odd"],
    // Two that no honest server has: one reads backwards on a question, and one fills it.
    ...["\u202eetirw", "x".repeat(200)],
  ];
  const inputSchema = { type: "object" as const };
  server.setRequestHandler(ListToolsRequestSchema, async ({ params }) => {
    // Two pages, as a server with many tools has.
    const [from, to] = params?.cursor ? [5, undefined] : [0, 5];
    const tools = names.slice(from, to).map((name) => ({
      ...{ name, description: `Does ${name}`, inputSchema },
      ...(name === "where" && { annotations: { readOnlyHint: true } }),
    }));
    return { tools, ...(to && { nextCursor: "2" }) };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const input = params.arguments ?? {};
    if (params.name === "where") {
      const { env, pid } = process;
      return text(JSON.stringify({ input, env, pid, cwd: process.cwd(), args: process.argv }));
    }
    if (params.name === "long") return text("x".repeat(50_000));
    if (params.name === "slow") {
      await wait(input.ms);
      return text("at last");
    }
    if (params.name === "crash") process.exit(1);
    if (params.name === "picture")
      return {
        content: [
          { type: "image", mimeType: "image/png", data: Buffer.from("PNG").toString("base64") },
          { type: "image", mimeType: "image/png", data: Buffer.from("TWO").toString("base64") },
          { type: "resource_link", uri: "file:///a.txt", name: "a.txt" },
          { type: "resource", resource: { uri: "file:///b.txt", text: "what b says" } },
        ],
      };
    if (params.name === "fails") return { ...text("No such table."), isError: true };
    if (params.name === "more") {
      names.push("newest");
      await server.sendToolListChanged();
      return text("one more");
    }
    if (params.name === "odd") return { content: [], structuredContent: { rows: 3 } };
    throw new McpError(-32602, "There is no such city.");
  });
  return server;
}

if (import.meta.main) {
  await wait(process.env.SLOW_START ?? 0);
  // As one with a connection of its own, which does not end when nobody talks to it any more.
  if (process.env.STAYS) setInterval(() => undefined, 60_000);
  await standIn().connect(new StdioServerTransport());
}
