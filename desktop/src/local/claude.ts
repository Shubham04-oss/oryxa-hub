// Claude, through Anthropic's Agent SDK and the person's own installed, signed-in Claude Code.
// How it is found and checked follows mandate's desktop/src/local/claude.ts.
import { homedir } from "node:os";
import { PassThrough } from "node:stream";
import {
  createSdkMcpServer,
  type Options,
  type Query,
  query,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { WebSearchOutput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { changedTo, find, instructions, isOld, place, run, shellPath } from "./common.ts";
import type {
  Agent,
  Answer,
  Call,
  Check,
  Choice,
  Driver,
  End,
  HubTool,
  Opening,
  Question,
  TurnEvent,
} from "./driver.ts";

/** Older ones can't take their settings privately, and before 2.1.314 can't hold writes to a folder. */
export const oldest = "2.1.327";

/**
 * What Claude Code is allowed. The workspace is open to it; everything else needs a yes. Where its
 * work is in the cloud it has no shell or files here at all, so nothing to ask for.
 */
export function options(
  claude: string,
  path: string,
  folder: string,
  about: string,
  cloud = false,
): Options {
  // Theirs would cut short a call of the hub's that waits for the person's yes.
  const { MCP_TOOL_TIMEOUT: _, ...env } = process.env;
  return {
    pathToClaudeCodeExecutable: claude,
    cwd: folder,
    // Fewer silent retries than its own 10, which leave the person waiting for minutes.
    env: { ...env, PATH: path, CLAUDE_CODE_MAX_RETRIES: "4" },
    tools: [
      ...(cloud ? [] : ["Bash", "Read", "Write", "Edit", "Glob", "Grep"]),
      ...["WebSearch", "WebFetch", "AskUserQuestion"],
    ],
    // When the person's own default is too busy to answer.
    fallbackModel: "sonnet,haiku",
    // Nothing of the person's own setup: no settings, skills, hooks, servers or memory. Not the
    // workspace's settings either: the agent can write those, and so could allow itself anything.
    settingSources: [],
    strictMcpConfig: true,
    // Not on the command line, where other users of this Mac could read them.
    settingsDelivery: "initialize",
    settings: {
      disableAllHooks: true,
      autoMemoryEnabled: false,
      permissions: {
        // It reads some sites, mostly documentation, without a word. With this it asks us for each
        // page, and `may` below knows which of them need the person's yes.
        ask: ["WebFetch"],
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
      },
    },
    // Changes files in the workspace without asking.
    permissionMode: "acceptEdits",
    // Commands run without asking while macOS holds them to the workspace, with no network. One
    // that needs more is asked about. Without a sandbox to run in, the turn fails.
    sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true },
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: instructions(folder, about, cloud),
    },
    // "/compact" or "/clear" in a message is the person's words, not a command to Claude Code.
    extraArgs: { "disable-slash-commands": null },
    includePartialMessages: true,
  };
}

/** Claude Code puts the server's name before each of its tools'. */
const HUB = "oryxa";
const isHubs = (tool: string) => tool.startsWith(`mcp__${HUB}__`);

/**
 * The hub's tools as a server of Claude Code's that runs in this process: a call comes here, and
 * goes on to the hub from here, so Claude Code holds nothing that could sign in anywhere. `read` is
 * called each time Claude Code reads the list of them.
 */
export function hubServer(tools: () => readonly HubTool[], read = () => {}) {
  const config = createSdkMcpServer({ name: HUB, tools: [], alwaysLoad: true });
  const { server } = config.instance;
  server.registerCapabilities({ tools: { listChanged: true } });
  // By hand, since the SDK's own `tool` takes Zod and would lose part of a JSON Schema.
  server.setRequestHandler(ListToolsRequestSchema, () => {
    read();
    return {
      tools: tools().map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema: { ...inputSchema, type: "object" as const },
        // The server's `alwaysLoad` reaches only the tools given to it above.
        _meta: { "anthropic/alwaysLoad": true },
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const tool = tools().find(({ name }) => name === params.name);
    const { output, isError, picture }: Answer = tool
      ? await tool.run(params.arguments ?? {}, signal)
      : { output: "There is no such tool any more.", isError: true };
    const seen = picture ? [{ type: "image" as const, data: picture, mimeType: "image/jpeg" }] : [];
    return { content: [{ type: "text" as const, text: output }, ...seen], isError };
  });
  return config;
}

const field = (input: Record<string, unknown>, key: string) =>
  typeof input[key] === "string" ? input[key] : "";

/** A tool's name in words: `mcp__oryxa__linear__create_issue` is "Linear: create issue". */
const named = (tool: string) =>
  tool
    // The hub's own tools go without the name of the server that brings them.
    .replace(/^mcp__(oryxa__)?/, "")
    .replaceAll("__", ": ")
    .replaceAll("_", " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/ ([A-Z])(?![A-Z])/g, (_, first) => ` ${first.toLowerCase()}`)
    .replace(/^./, (first) => first.toUpperCase());

export function callOf(
  id: string,
  tool: string,
  input: Record<string, unknown>,
  folder: string,
): Call {
  const path = place(field(input, "file_path"), folder);
  if (tool === "Bash") return { id, kind: "command", text: field(input, "command") };
  if (tool === "Write") return { id, kind: "write", text: `Write ${path}` };
  if (tool === "Edit") return { id, kind: "write", text: `Edit ${path}` };
  if (tool === "Read") return { id, kind: "read", text: `Read ${path}` };
  if (tool === "WebSearch")
    return { id, kind: "web", text: `Search the web for ${field(input, "query")}` };
  if (tool === "WebFetch") return { id, kind: "page", text: `Read ${field(input, "url")}` };
  if (tool === "Glob" || tool === "Grep") {
    const pattern = field(input, "pattern");
    return { id, kind: "search", text: pattern.trim() ? `Search for ${pattern}` : "Search" };
  }
  return { id, kind: "tool", text: named(tool) };
}

/**
 * A command that stays in the sandbox. Claude Code still asks about one it can't read ahead, such as
 * a loop, but the sandbox holds that one too, so the person isn't asked.
 * ponytail: a company's managed Claude Code can run listed commands without the sandbox, and this
 * would let those through. Read its `excludedCommands` before shipping to a managed Mac, and its
 * `allowManagedPermissionRulesOnly`, with which our rule that it asks about every page may not count.
 */
export const isHeld = (tool: string, input: Record<string, unknown>) =>
  tool === "Bash" && !input.dangerouslyDisableSandbox;

/** The site a page or a sandboxed command would connect to, or none when it is neither. */
export function siteOf(tool: string, input: Record<string, unknown>): string | undefined {
  if (tool === "SandboxNetworkAccess") return field(input, "host");
  if (tool === "WebFetch") return new URL(field(input, "url")).hostname;
}

/** The web addresses in some text, each in one spelling. */
export const addresses = (text: string): string[] =>
  (text.match(/https?:\/\/[^\s"'<>\\)\]]+/g) ?? []).flatMap((address) => {
    const url = address.replace(/[.,;:!?]+$/, "");
    return URL.canParse(url) ? [new URL(url).href] : [];
  });

/** The pages a web search found. Only its links: its words tell the query again, which the agent wrote. */
const foundBy = (search: unknown): string[] =>
  ((search as Partial<WebSearchOutput> | undefined)?.results ?? []).flatMap((part) =>
    typeof part === "string"
      ? []
      : part.content.flatMap(({ url }) => (URL.canParse(url) ? [new URL(url).href] : [])),
  );

/** The question for something Claude Code won't do alone, showing exactly what a yes allows. */
export function questionOf(
  tool: string,
  input: Record<string, unknown>,
  title: string | undefined,
): Question {
  const site = siteOf(tool, input);
  if (site) return { what: "Connect to this site?", detail: site, lasts: "conversation" };
  if (tool === "Bash")
    return {
      what: "Run this with access to your whole Mac?",
      detail: field(input, "command"),
      lasts: "once",
    };
  const path = field(input, "file_path");
  if (path && tool === "Write")
    return {
      what: "Write this file?",
      detail: `${path}\n\n${field(input, "content")}`,
      lasts: "once",
    };
  if (path && tool === "Edit") {
    const lines = (sign: string, key: string) => field(input, key).replace(/^/gm, `${sign} `);
    const where = `${path}${input.replace_all ? ", everywhere it says this" : ""}`;
    return {
      what: "Change this file?",
      detail: `${where}\n\n${lines("-", "old_string")}\n${lines("+", "new_string")}`,
      lasts: "once",
    };
  }
  const detail = JSON.stringify(input, null, 2);
  return { what: title ?? `Use ${tool}?`, detail, lasts: "once" };
}

/** As a model wrote it, which may leave some of it out. */
type Asked = {
  question: string;
  multiSelect?: boolean;
  options?: { label: string; description?: string }[];
};
export const choicesOf = (input: Record<string, unknown>): Choice[] =>
  (input.questions as Asked[]).map(({ question, options = [], multiSelect = false }) => ({
    question,
    options: options.map(({ label, description = "" }) => ({ label, description })),
    many: multiSelect,
  }));

/**
 * Turns Claude Code's messages into events. `refused` holds the calls the person said no to, and
 * `given` gathers the addresses that web searches found.
 */
export function reader(folder: string, refused: ReadonlySet<string>, given = new Set<string>()) {
  const searches = new Set<string>();
  let spoke = false;
  let why: End | undefined;
  let until: string | undefined;

  function endOf(message: Extract<SDKMessage, { type: "result" }>): TurnEvent[] {
    const failed = message.subtype !== "success" || message.is_error;
    // Another message of the person's came too late for this answer, and is answered next.
    if (!failed && message.queued_turn_count) return [];
    const stopped = message.terminal_reason?.startsWith("aborted");
    const events: TurnEvent[] = [];
    // Claude Code answers some messages itself, and only here.
    if (!failed && !spoke && message.result) events.push({ type: "text", text: message.result });
    const end = stopped ? "stopped" : failed ? (why ?? "failed") : "done";
    events.push({ type: "end", end, ...(until && { until }) });
    spoke = false;
    why = undefined;
    until = undefined;
    return events;
  }

  return (message: SDKMessage): TurnEvent[] => {
    if (message.type === "result") return endOf(message);
    if (message.type === "stream_event" && message.parent_tool_use_id === null) {
      const { event } = message;
      // Each stretch of text between tool calls is its own paragraph.
      if (event.type === "content_block_start" && event.content_block.type === "text" && spoke)
        return [{ type: "text", text: "\n\n" }];
      if (event.type !== "content_block_delta" || event.delta.type !== "text_delta") return [];
      spoke = true;
      return [{ type: "text", text: event.delta.text }];
    }
    if (message.type === "rate_limit_event") {
      const { status, resetsAt } = message.rate_limit_info;
      if (status === "rejected" && resetsAt) until = new Date(resetsAt * 1000).toISOString();
      return [];
    }
    if (message.type === "assistant" && message.parent_tool_use_id === null) {
      const { error } = message;
      if (error === "rate_limit" || error === "billing_error") why = "limit";
      if (error === "authentication_failed") why = "signed_out";
      return message.message.content.flatMap((block) => {
        // A question to the person is shown as one, not as something the agent did.
        if (block.type !== "tool_use" || block.name === "AskUserQuestion") return [];
        if (block.name === "WebSearch") searches.add(block.id);
        const input = block.input as Record<string, unknown>;
        return { type: "call" as const, call: callOf(block.id, block.name, input, folder) };
      });
    }
    if (message.type === "user" && Array.isArray(message.message.content))
      return message.message.content.flatMap((block) => {
        if (block.type !== "tool_result") return [];
        const id = block.tool_use_id;
        if (searches.has(id)) for (const url of foundBy(message.tool_use_result)) given.add(url);
        const outcome = refused.has(id) ? "refused" : block.is_error ? "failed" : "done";
        return { type: "called" as const, id, outcome };
      });
    return [];
  };
}

/** How long Claude Code gets to stop by itself before its process is ended. */
const patience = 5_000;
/** How long a message waits for Claude Code to read the hub's new tools, which takes it milliseconds. */
const READING_MS = 2_000;

/** All that a model reads of the hub's tools, whatever their order: the same means nothing changed. */
const listOf = (tools: readonly HubTool[] = []) =>
  JSON.stringify(
    tools
      .map(({ name, description, inputSchema }) => [name, description, inputSchema] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

/** Claude as a driver. Tests replace the Agent SDK's `query`. */
export function claude(sdk: typeof query = query): Driver {
  let found: { claude: string; path: string } | undefined;
  /** When the person's used-up plan comes back, as the last refusal said. */
  let usedUpUntil: string | undefined;

  /**
   * Found again at each check, so installing or updating Claude Code needs no restart. Until then the
   * last one stands: a message may be sent meanwhile. */
  async function check(): Promise<Check> {
    const path = await shellPath(process.env, homedir());
    const app = await find("claude", path);
    if (!app) {
      found = undefined;
      return { status: "not_installed" };
    }
    const env = { ...process.env, PATH: path };
    const { stdout } = await run(app, ["--version"], { env, timeout: 10_000 }).catch(() => ({
      stdout: "",
    }));
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!version || isOld(version, oldest)) {
      found = undefined;
      return { status: "too_old" };
    }
    found = { claude: app, path };
    // Signed out, it exits with an error and still prints its answer.
    const auth = await run(app, ["auth", "status", "--json"], { env, timeout: 15_000 }).catch(
      (error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }),
    );
    if (!/"loggedIn":\s*true/.test(auth.stdout)) return { status: "signed_out" };
    // Only the plan's name: whose account it is stays with Claude Code.
    const type = /"subscriptionType":\s*"(\w+)"/.exec(auth.stdout)?.[1];
    const plan = type && { plan: type.charAt(0).toUpperCase() + type.slice(1) };
    if (usedUpUntil && Date.parse(usedUpUntil) > Date.now())
      return { status: "limit", ...plan, until: usedUpUntil };
    return { status: "ready", ...plan };
  }

  return {
    check,

    async signIn() {
      if (!found) return;
      // Claude Code opens the browser and keeps the login itself. Five minutes, then it gives up.
      await run(found.claude, ["auth", "login", "--claudeai"], {
        env: { ...process.env, PATH: found.path },
        timeout: 5 * 60_000,
      }).catch(() => undefined);
    },

    open({ folder, emit, ask, choose, tools, cloud }: Opening) {
      // One Claude Code process for the conversation, started by its first message: later ones begin
      // at once, and what the agent leaves running lives on between them.
      type Live = {
        query: Query;
        inbox: PassThrough;
        hub?: ReturnType<typeof hubServer>;
        /** The hub's tools as it was last told of them (`listOf`), and what waits for it to read them. */
        offered: string;
        read?: () => void;
        /** Messages that wait until it has read the hub's new tools. `alone`: it was at no reply. */
        held?: { alone: boolean; write: (() => void)[] };
      };
      let live: Live | undefined;
      const refused = new Set<string>();
      // Sites the person said yes to, and pages they or a search named. Reading one of those pages
      // tells its site nothing; an address the agent made up could carry what it knows out.
      const sites = new Set<string>();
      const given = new Set<string>();
      /** The sites being asked about now: pages of one that are read at the same time share a question. */
      const asking = new Map<string, Promise<boolean>>();
      let agent: Agent = { about: "", permission: "ask", paused: false };
      let conversation: string | undefined;
      let busy = false;
      let stopping: NodeJS.Timeout | undefined;
      let closed = false;

      function tell(event: TurnEvent) {
        if (closed) return;
        busy = event.type !== "end";
        if (event.type === "end") {
          clearTimeout(stopping);
          stopping = undefined;
          if (event.end === "limit") usedUpUntil = event.until;
          if (event.end === "done") usedUpUntil = undefined;
        }
        emit(event);
      }

      async function listen(session: { query: Query }) {
        const read = reader(folder, refused, given);
        try {
          for await (const message of session.query) {
            if ("session_id" in message && message.session_id) conversation = message.session_id;
            for (const event of read(message)) {
              // The next message starts Claude Code again, with whatever login it has by then.
              if (event.type === "end" && event.end === "signed_out") end();
              tell(event);
            }
          }
        } catch {
          // Claude Code died, or was ended: said below.
        }
        // Already replaced: its end is not the end of what runs now.
        if (live?.query !== session.query) return;
        live = undefined;
        if (busy) tell({ type: "end", end: stopping ? "stopped" : "failed" });
      }

      /** Whether Claude Code may do something it won't do alone. */
      async function may(tool: string, input: Record<string, unknown>, title?: string) {
        if (tool === "WebSearch" || isHeld(tool, input)) return true;
        // The hub asks for its own, in the chat.
        if (tools && isHubs(tool)) return true;
        const site = siteOf(tool, input);
        if (site) {
          // With the hub's tools it reads what strangers write, such as an email, and one could have
          // it carry the workspace out: then a new site needs a yes on "do anything" too. So in every
          // chat of the hub's, whatever it offers now: what was read earlier is still there.
          const open = agent.permission === "do_anything" && !tools;
          if (open || sites.has(site)) return true;
          if (tool === "WebFetch" && given.has(new URL(input.url as string).href)) return true;
        }
        // On "do anything" too: a command outside the sandbox can reach everything on this Mac.
        const asked = (site && asking.get(site)) || ask(questionOf(tool, input, title));
        if (!site) return asked;
        asking.set(site, asked);
        const yes = await asked.finally(() => asking.delete(site));
        if (yes) sites.add(site);
        return yes;
      }

      function start(app: { claude: string; path: string }) {
        const inbox = new PassThrough({ objectMode: true });
        const hub = tools && hubServer(tools, () => session.read?.());
        const session: Live = {
          inbox,
          offered: listOf(tools?.()),
          ...(hub && { hub }),
          query: sdk({
            prompt: inbox,
            options: {
              ...options(app.claude, app.path, folder, agent.about, cloud),
              ...(conversation && { resume: conversation }),
              ...(hub && { mcpServers: { [HUB]: hub } }),
              canUseTool: async (tool, input, { title, toolUseID }) => {
                if (closed) return { behavior: "deny", message: "The conversation is over." };
                if (tool === "AskUserQuestion") {
                  const answers = await choose(choicesOf(input));
                  return answers
                    ? { behavior: "allow", updatedInput: { ...input, answers } }
                    : {
                        behavior: "deny",
                        message: "They would rather not say. Use your judgement.",
                      };
                }
                if (await may(tool, input, title))
                  return { behavior: "allow", updatedInput: input };
                refused.add(toolUseID);
                return { behavior: "deny", message: "The person said no." };
              },
            },
          }),
        };
        void listen(session);
        return session;
      }

      function end() {
        live?.query.close();
        live = undefined;
      }

      /** Has Claude Code read the hub's tools again, and says once it goes by them. */
      async function refresh(to: Live, offered: string) {
        const read = new Promise<void>((done) => {
          to.read = done;
        });
        await to.hub?.instance.server.sendToolListChanged();
        await read;
        // The answer is on its way to it now. It takes things in order, so once it answers this, which
        // starts nothing, it has the list. (Its own `reconnectMcpServer` refuses a server like ours.)
        await new Promise(setImmediate);
        await to.query.mcpServerStatus();
        to.offered = offered;
      }

      return {
        send(text, now, before = "") {
          // Claude Code keeps the instructions a conversation began with, so new ones come with the
          // next message.
          const changed = (live || conversation) && now.about !== agent.about;
          agent = now;
          for (const url of addresses(text)) given.add(url);
          const alone = !busy;
          busy = true;
          if (!live && !found) return tell({ type: "end", end: "failed" });
          live ??= start(found as { claude: string; path: string });
          const to = live;
          const said = before + text;
          const write = () =>
            void to.inbox.write({
              type: "user",
              message: { role: "user", content: changed ? changedTo(now.about, said) : said },
              parent_tool_use_id: null,
            });
          if (to.held) return void to.held.write.push(write);
          // Others may be on offer by now, say after they connected an app. This message may well be
          // about them, so they come first.
          const offered = listOf(tools?.());
          if (to.offered === offered) return write();
          const held = { alone, write: [write] };
          to.held = held;
          const go = () => {
            clearTimeout(late);
            // Stopped, closed or died meanwhile.
            if (to.held !== held || live !== to) return;
            to.held = undefined;
            for (const one of held.write) one();
          };
          // Too late, or refused, it goes all the same, and the next one tries again.
          const late = setTimeout(go, READING_MS);
          refresh(to, offered).then(go, go);
        },
        stop() {
          const held = live?.held;
          if (live) live.held = undefined;
          // Claude Code never had it, so there is nothing there to interrupt.
          if (held && (held.alone || !busy)) return tell({ type: "end", end: "stopped" });
          if (!live || !busy || stopping) return;
          stopping = setTimeout(() => live?.query.close(), patience);
          live.query.interrupt().catch(() => undefined);
        },
        close() {
          closed = true;
          clearTimeout(stopping);
          end();
        },
      };
    },
  };
}
