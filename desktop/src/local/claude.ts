// Claude, through Anthropic's Agent SDK and the person's own installed, signed-in Claude Code.
// How it is found and checked follows mandate's desktop/src/local/claude.ts.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { type Options, type Query, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  Agent,
  Call,
  Check,
  Choice,
  Driver,
  End,
  Opening,
  Question,
  TurnEvent,
} from "./driver.ts";

const run = promisify(execFile);

/** Older ones can't take their settings privately, and before 2.1.314 can't hold writes to a folder. */
export const oldest = "2.1.327";

export const isOld = (version: string) =>
  version.localeCompare(oldest, undefined, { numeric: true }) < 0;

/**
 * The person's own PATH. An app opened from Finder gets only the system's folders, where neither
 * Claude Code nor their tools are, so this asks their login shell.
 */
export async function shellPath(env: NodeJS.ProcessEnv, home: string): Promise<string> {
  // Marked, since a login shell may print a greeting first.
  const { stdout } = await run(env.SHELL || "/bin/zsh", ["-ilc", 'echo "ORYXA_PATH=$PATH"'], {
    env,
    timeout: 5_000,
  }).catch(() => ({ stdout: "" }));
  const own = /^ORYXA_PATH=(.*)$/m.exec(stdout)?.[1] ?? "";
  const usual = [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const all = [...own.split(delimiter), ...(env.PATH ?? "").split(delimiter), ...usual];
  // A relative entry would find programs in whatever folder the agent is in.
  return [...new Set(all.filter(isAbsolute))].join(delimiter);
}

async function find(path: string): Promise<string | undefined> {
  for (const folder of path.split(delimiter)) {
    const claude = join(folder, "claude");
    const runs = await access(claude, constants.X_OK).then(
      () => true,
      () => false,
    );
    if (runs) return claude;
  }
}

/** What Claude Code is allowed. The workspace is open to it; everything else needs a yes. */
export function options(claude: string, path: string, folder: string, about: string): Options {
  return {
    pathToClaudeCodeExecutable: claude,
    cwd: folder,
    // Fewer silent retries than its own 10, which leave the person waiting for minutes.
    env: { ...process.env, PATH: path, CLAUDE_CODE_MAX_RETRIES: "4" },
    tools: [
      ...["Bash", "Read", "Write", "Edit", "Glob", "Grep"],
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
      append:
        `You are the person's Oryxa agent on their Mac. Your workspace is ${folder}: keep what you make there. You may do more than write code. Be blunt and brief. They talk to you in the Oryxa app, not a terminal: it has no slash commands or settings to send them to, and it asks them itself when a command needs more than the sandbox gives.\n\n${about}`.trim(),
    },
    // "/compact" or "/clear" in a message is the person's words, not a command to Claude Code.
    extraArgs: { "disable-slash-commands": null },
    includePartialMessages: true,
  };
}

const field = (input: Record<string, unknown>, key: string) =>
  typeof input[key] === "string" ? input[key] : "";

/** A path as the person thinks of it: from the workspace, or whole when it is outside. */
const place = (path: string, folder: string) => {
  const inside = relative(folder, path);
  return inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path;
};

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
  return { id, kind: "search", text: `Search for ${field(input, "pattern") || tool}` };
}

/**
 * A command that stays in the sandbox. Claude Code still asks about one it can't read ahead, such as
 * a loop, but the sandbox holds that one too, so the person isn't asked.
 * ponytail: a company's managed Claude Code can run listed commands without the sandbox, and this
 * would let those through. Read its `excludedCommands` before shipping to a managed Mac.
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
  if (field(input, "file_path"))
    return { what: "Change this file?", detail: field(input, "file_path"), lasts: "once" };
  const detail = JSON.stringify(input, null, 2);
  return { what: title ?? `Use ${tool}?`, detail, lasts: "once" };
}

type Asked = { question: string; multiSelect: boolean; options: Choice["options"] };
export const choicesOf = (input: Record<string, unknown>): Choice[] =>
  (input.questions as Asked[]).map(({ question, options, multiSelect }) => ({
    question,
    options: options.map(({ label, description }) => ({ label, description })),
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
        if (searches.has(id))
          for (const url of addresses(JSON.stringify(block.content))) given.add(url);
        const outcome = refused.has(id) ? "refused" : block.is_error ? "failed" : "done";
        return { type: "called" as const, id, outcome };
      });
    return [];
  };
}

/** A message that comes with a change the person made to their agent since the last one. */
const changedTo = (about: string, text: string) =>
  `I changed how you are set up. From now on this replaces what you were told before:\n\n${about}\n\n---\n\n${text}`;

/** How long Claude Code gets to stop by itself before its process is ended. */
const patience = 5_000;

/** Claude as a driver. Tests replace the Agent SDK's `query`. */
export function claude(sdk: typeof query = query): Driver {
  let found: { claude: string; path: string } | undefined;
  /** When the person's used-up plan comes back, as the last refusal said. */
  let usedUpUntil: string | undefined;

  /** Found again at each check, so installing or updating Claude Code needs no restart. */
  async function check(): Promise<Check> {
    found = undefined;
    const path = await shellPath(process.env, homedir());
    const app = await find(path);
    if (!app) return { status: "not_installed" };
    const env = { ...process.env, PATH: path };
    const { stdout } = await run(app, ["--version"], { env, timeout: 10_000 }).catch(() => ({
      stdout: "",
    }));
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!version || isOld(version)) return { status: "too_old" };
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

    open({ folder, emit, ask, choose }: Opening) {
      // One Claude Code process for the conversation, started by its first message: later ones begin
      // at once, and what the agent leaves running lives on between them.
      let live: { query: Query; inbox: PassThrough } | undefined;
      const refused = new Set<string>();
      // Sites the person said yes to, and pages they or a search named. Reading one of those pages
      // tells its site nothing; an address the agent made up could carry what it knows out.
      const sites = new Set<string>();
      const given = new Set<string>();
      let agent: Agent = { about: "", permission: "ask" };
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
        const site = siteOf(tool, input);
        if (site) {
          if (agent.permission === "do_anything" || sites.has(site)) return true;
          if (tool === "WebFetch" && given.has(new URL(input.url as string).href)) return true;
        }
        // On "do anything" too: a command outside the sandbox can reach everything on this Mac.
        const yes = await ask(questionOf(tool, input, title));
        if (yes && site) sites.add(site);
        return yes;
      }

      function start(app: { claude: string; path: string }) {
        const inbox = new PassThrough({ objectMode: true });
        const session = {
          inbox,
          query: sdk({
            prompt: inbox,
            options: {
              ...options(app.claude, app.path, folder, agent.about),
              ...(conversation && { resume: conversation }),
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

      return {
        send(text, now) {
          // Claude Code keeps the instructions a conversation began with, so new ones come with the
          // next message.
          const changed = (live || conversation) && now.about !== agent.about;
          agent = now;
          for (const url of addresses(text)) given.add(url);
          busy = true;
          if (!live && !found) return tell({ type: "end", end: "failed" });
          live ??= start(found as { claude: string; path: string });
          live.inbox.write({
            type: "user",
            message: { role: "user", content: changed ? changedTo(now.about, text) : text },
            parent_tool_use_id: null,
          });
        },
        stop() {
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
