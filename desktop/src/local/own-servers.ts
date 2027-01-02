// The MCP servers that the person has set up for themselves, started and called by the app and not by an
// AI app, so that one question holds for every use, whichever agent answers
// (docs/superpowers/specs/2027-01-01-own-mcp-servers-design.md). Nothing of them is logged.
import { homedir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  type CallToolResult,
  CallToolResultSchema,
  ErrorCode,
  ListToolsResultSchema,
  McpError,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { MAY_HAVE_RUN } from "../../../agent/lib/about.ts";
import { runsFrom } from "../rules.ts";
import { NOT_RUN } from "./agent.ts";
import { find } from "./common.ts";
import type { Answer } from "./driver.ts";
import type { OwnServer } from "./user-mcp.ts";

export type { OwnServer };

export type OwnTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The server says that it only reads, which nobody checks. */
  readOnlyHint: boolean;
};

/** How long one may take to start, to answer where its settings don't say, and to lie idle. */
const WAITS = { start: 30_000, call: 120_000, idle: 10 * 60_000 };
/** ponytail: of one with more tools than this, the rest is not there. */
const MOST_PAGES = 20;
/** Of a tool's name: what MCP itself sets. */
const MOST_NAME = 128;
const HIDES = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** How much of an answer the agent gets: enough to go on, and no whole database. */
const MOST_TEXT = 40_000;

/** Why a server is no use now, in words for the agent: never with an address, a key or the server's own. */
class Fault extends Error {}

type Live = {
  /** What it was started with: others want another. */
  settings: string;
  client: Promise<Client>;
  tools?: Promise<OwnTool[]>;
  /** How many wait for it. */
  uses: number;
  idle?: NodeJS.Timeout;
  close: () => void;
  /** Closes it, and waits for nothing. */
  end: () => void;
};

/** A name of the shell's, as Claude Code has it, and as Cursor does with `env:`. */
const NAMED = /\$\{(?:env:)?([A-Za-z_]\w*)(?::-([^}]*))?\}/g;

/** Waits for it, but not once `signal` is aborted: others may go on waiting. */
function unless<T>(signal: AbortSignal, answer: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stopped = () => reject(signal.reason);
    if (signal.aborted) return stopped();
    signal.addEventListener("abort", stopped, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", stopped));
  });
}

export function ownServers({
  folder,
  path,
  valuesOf,
  toJpeg,
  waits: given = {},
}: {
  /** The one that the agent works in, as it is now. */
  folder: () => string;
  /** The person's own PATH (`shellPath`). */
  path: () => Promise<string>;
  /** What the person's shell has under these names (`shellValues`). */
  valuesOf: (names: readonly string[]) => Promise<Map<string, string>>;
  /** A picture of any kind as the JPEG that `Answer` takes; nothing if it is none. */
  toJpeg: (data: Buffer) => Buffer | undefined;
  waits?: Partial<typeof WAITS>;
}) {
  const waits = { ...WAITS, ...given };
  const open = new Map<string, Live>();

  /** Its settings with the names of the shell's filled in, as the apps they are from do. */
  async function filled(server: OwnServer): Promise<OwnServer> {
    const names = [...JSON.stringify(server).matchAll(NAMED)].map(([, name = ""]) => name);
    if (!names.length) return server;
    const values = await valuesOf([...new Set(names)]);
    const fill = (text: string, its: Record<string, string> = {}) =>
      text.replace(NAMED, (whole, name: string, other?: string) => {
        // The program's own to fill in, as `mcp-remote` does to keep a key out of what it is given.
        if (Object.hasOwn(its, name) && !whole.startsWith("${env:")) return whole;
        // Cursor's own name for their home, which no shell has.
        const value = values.get(name) ?? (name === "userHome" ? homedir() : other);
        if (value === undefined)
          throw new Fault(`needs ${name}, which is not set in the person's shell.`);
        return value;
      });
    const all = (map?: Record<string, string>) =>
      map &&
      Object.fromEntries(
        Object.entries(map).flatMap(([key, text]) => {
          const value = fill(text);
          // One that may be unset is not there then, which to a program is not the same as empty.
          return value || !text.endsWith(":-}") ? [[key, value]] : [];
        }),
      );
    return "command" in server
      ? {
          ...server,
          command: fill(server.command, server.env),
          ...(server.args && { args: server.args.map((arg) => fill(arg, server.env)) }),
          ...(server.env && { env: all(server.env) }),
        }
      : {
          ...server,
          url: fill(server.url),
          ...(server.headers && { headers: all(server.headers) }),
        };
  }

  async function transportTo(settings: OwnServer): Promise<Transport> {
    const server = await filled(settings);
    if ("command" in server) {
      const PATH = server.env?.PATH ?? (await path());
      const command = server.command.includes("/")
        ? server.command
        : await find(server.command, PATH);
      if (!command) throw new Fault(`needs the program ${server.command}, which was not found.`);
      // The SDK adds the short list of variables that a program is safe to have.
      const env = { ...server.env, PATH };
      const args = server.args ?? [];
      // Never the workspace either: `npx` runs what it finds in its folder, and the agent can write that one.
      const cwd = server.cwd ?? homedir();
      if (runsFrom(folder(), homedir(), [cwd, command, ...args, ...Object.values(env)], cwd))
        throw new Fault(
          "runs from the folder that you work in, where you could change it, so this app does not start it. Tell them so.",
        );
      return new StdioClientTransport({ command, args, env, cwd, stderr: "ignore" });
    }
    const how = { requestInit: { headers: server.headers ?? {} } };
    const url = new URL(server.url);
    // Its `sessionId` may be undefined, which the project's stricter types tell from being left out.
    return (
      server.type === "sse"
        ? new SSEClientTransport(url, how)
        : new StreamableHTTPClientTransport(url, how)
    ) as Transport;
  }

  /** Starts it, or dials it. It may ask nothing of us: no model, no files, no questions. */
  function begin(name: string, server: OwnServer): Live {
    const client = new Client({ name: "oryxa-hub", version: "1" }, { capabilities: {} });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Fault("did not start in time.")), waits.start);
    });
    const start = async () => {
      const transport = await transportTo(server);
      if (closed) throw new Fault("was stopped.");
      await client.connect(transport, { timeout: waits.start });
      return client;
    };
    let closed = false;
    const one: Live = {
      settings: JSON.stringify(server),
      client: Promise.race([start(), late]).finally(() => clearTimeout(timer)),
      uses: 0,
      close() {
        closed = true;
        clearTimeout(one.idle);
        if (open.get(name) === one) open.delete(name);
        void client.close().catch(() => undefined);
      },
      end() {
        const { transport } = client;
        const pid = transport instanceof StdioClientTransport && transport.pid;
        one.close();
        try {
          if (pid) process.kill(pid);
        } catch {
          // It has ended by itself.
        }
      },
    };
    // Gone by itself, or never there: the next use starts it again.
    client.onclose = one.close;
    one.client.catch(one.close);
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      one.tools = undefined;
    });
    return one;
  }

  /** Does something with a server, which stays for as long as anybody does, and a while after. */
  async function using<T>(name: string, server: OwnServer, work: (one: Live) => Promise<T>) {
    let one = open.get(name);
    if (one?.settings !== JSON.stringify(server)) {
      one?.close();
      one = begin(name, server);
      open.set(name, one);
    }
    const used = one;
    clearTimeout(used.idle);
    used.uses++;
    try {
      return await work(used);
    } finally {
      used.uses--;
      if (!used.uses && open.get(name) === used)
        used.idle = setTimeout(used.close, waits.idle).unref();
    }
  }

  async function listed(client: Client): Promise<OwnTool[]> {
    const all: OwnTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MOST_PAGES; page++) {
      const params = cursor ? { cursor } : {};
      const timeout = waits.start;
      const { tools, nextCursor } = await client.request(
        { method: "tools/list", params },
        ListToolsResultSchema,
        { timeout },
      );
      // One that would hide or reorder part of a question, or fill it, is left out.
      for (const { name, description = "", inputSchema, annotations } of tools)
        if (name.length <= MOST_NAME && !HIDES.test(name))
          all.push({
            ...{ name, description, inputSchema },
            readOnlyHint: annotations?.readOnlyHint === true,
          });
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return all;
  }
  const toolsOf = (one: Live) => {
    if (!one.tools) {
      const reading = one.client.then(listed);
      one.tools = reading;
      // It may have forgotten us, as after a restart of its own: the next use begins anew.
      reading.catch(one.close);
    }
    return one.tools;
  };

  /** What went wrong before anything was asked of the server, in words for the agent. */
  function whyNot(name: string, error: unknown): string {
    const it = JSON.stringify(name);
    if (error instanceof Fault) return `${it} ${error.message}`;
    if (statusOf(error) === 401)
      return `${it} wants a sign-in, which this app can't do for it yet. Tell them so.`;
    return `${it} did not start.`;
  }

  /** What a tool answered, in words. Its pictures are for the model to see, of which it takes one. */
  function answerOf({ content, structuredContent, isError = false }: CallToolResult): Answer {
    let picture: string | undefined;
    const words = content.map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "resource_link") return `${part.name}: ${part.uri}`;
      if (part.type === "resource")
        return "text" in part.resource ? part.resource.text : `(${part.resource.uri}, not as text)`;
      if (part.type === "audio") return "(A sound is left out.)";
      if (picture) return "(Another picture is left out.)";
      picture = toJpeg(Buffer.from(part.data, "base64"))?.toString("base64");
      return picture ? "" : "(A picture that can't be shown is left out.)";
    });
    if (!content.length && structuredContent) words.push(JSON.stringify(structuredContent));
    const all = words.filter(Boolean).join("\n");
    const output =
      all.length > MOST_TEXT
        ? `${all.slice(0, MOST_TEXT).toWellFormed()}\n(The rest is left out: ${all.length} characters in all.)`
        : all;
    return { output, isError, ...(picture && { picture }) };
  }

  return {
    /** The tools of one, for which it may have to start. Rejects with words for the agent. */
    tools: (name: string, server: OwnServer, signal: AbortSignal): Promise<OwnTool[]> =>
      using(name, server, (one) => unless(signal, toolsOf(one))).catch((error) => {
        throw signal.aborted ? signal.reason : new Error(whyNot(name, error));
      }),

    /** Never rejects. What was sent and not answered may have run, and is not sent again. */
    async call(
      name: string,
      server: OwnServer,
      tool: string,
      input: unknown,
      signal: AbortSignal,
    ): Promise<Answer> {
      let sent = false;
      try {
        return await using(name, server, async (one) => {
          const known = (await unless(signal, toolsOf(one))).some((its) => its.name === tool);
          const which = `${JSON.stringify(name)} has no tool named ${JSON.stringify(tool)}.`;
          if (!known) return { output: which, isError: true };
          const client = await one.client;
          sent = true;
          const params = { name: tool, arguments: input as Record<string, unknown> };
          try {
            // Not its `callTool`, which takes an answer that is not as the tool said for a failure of the call.
            const result = await client.request(
              { method: "tools/call", params },
              CallToolResultSchema,
              { signal, timeout: server.timeout ?? waits.call },
            );
            return answerOf(result);
          } catch (error) {
            // Forgotten too, perhaps.
            if (statusOf(error)) one.close();
            throw error;
          }
        });
      } catch (error) {
        if (!sent) return signal.aborted ? NOT_RUN : { output: whyNot(name, error), isError: true };
        // The server's own word on it.
        if (error instanceof McpError && !BROKEN.has(error.code) && !signal.aborted)
          return answerOf({ content: [{ type: "text", text: error.message }], isError: true });
        const status = statusOf(error) ?? 0;
        // Refused at the door.
        if (status >= 400 && status < 500) return NOT_RUN;
        return { output: MAY_HAVE_RUN, isError: true };
      }
    },

    /** Ends them all at once: the app may be gone before the SDK has asked them nicely. */
    close() {
      for (const one of [...open.values()]) one.end();
    },
  };
}

/** Of the SDK's own, not of the server's: the call was sent, and nobody knows what came of it. */
const BROKEN = new Set<number>([ErrorCode.ConnectionClosed, ErrorCode.RequestTimeout]);

/** What a server on the web answered with instead, by the SDK's two kinds of fault that have it. */
function statusOf(error: unknown): number | undefined {
  const { code } = Object(error) as { code?: unknown };
  return typeof code === "number" && code >= 400 && code < 600 ? code : undefined;
}
