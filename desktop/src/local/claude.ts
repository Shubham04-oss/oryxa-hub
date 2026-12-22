// Claude, through Anthropic's Agent SDK and the person's own installed, signed-in Claude Code.
// How it is found and checked follows mandate's desktop/src/local/claude.ts.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { type Options, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Call, Driver, Question, Result, Status, Turn, TurnEvent } from "./driver.ts";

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
export function options(claude: string, path: string, folder: string): Options {
  return {
    pathToClaudeCodeExecutable: claude,
    cwd: folder,
    // Fewer silent retries than its own 10, which leave the person waiting for minutes.
    env: { ...process.env, PATH: path, CLAUDE_CODE_MAX_RETRIES: "4" },
    tools: ["Bash", "Read", "Write", "Edit", "Glob", "Grep"],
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
      append: `You are the person's Oryxa agent on their Mac. Your workspace is ${folder}: keep what you make there. You may do more than write code. Be blunt and brief.`,
    },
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
  return { id, kind: "search", text: `Search for ${field(input, "pattern") || tool}` };
}

/** The question for something Claude Code won't do alone, showing exactly what a yes allows. */
export function questionOf(
  tool: string,
  input: Record<string, unknown>,
  title: string | undefined,
): Question {
  if (tool === "Bash")
    return {
      what:
        input.dangerouslyDisableSandbox === true
          ? "Run this with access to your whole Mac?"
          : "Run this command?",
      detail: field(input, "command"),
    };
  if (tool === "SandboxNetworkAccess")
    return { what: "Let a command connect to this address?", detail: field(input, "host") };
  if (field(input, "file_path"))
    return { what: "Change this file?", detail: field(input, "file_path") };
  return { what: title ?? `Use ${tool}?`, detail: JSON.stringify(input, null, 2) };
}

/** Reads a turn's messages into its events and its result. `refused` holds the calls told no. */
export function reader(folder: string, refused: ReadonlySet<string>) {
  let spoke = false;
  // Until Claude Code says otherwise: it may die without a word.
  const result: Result = { end: "failed" };

  function read(message: SDKMessage): TurnEvent[] {
    if ("session_id" in message && message.session_id) result.conversation = message.session_id;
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
      if (status === "rejected" && resetsAt) result.until = new Date(resetsAt * 1000).toISOString();
      return [];
    }
    if (message.type === "assistant" && message.parent_tool_use_id === null) {
      const { error } = message;
      if (error === "rate_limit" || error === "billing_error") result.end = "limit";
      if (error === "authentication_failed") result.end = "signed_out";
      return message.message.content.flatMap((block) =>
        block.type === "tool_use"
          ? {
              type: "call" as const,
              call: callOf(block.id, block.name, block.input as Record<string, unknown>, folder),
            }
          : [],
      );
    }
    if (message.type === "user" && Array.isArray(message.message.content))
      return message.message.content.flatMap((block) => {
        if (block.type !== "tool_result") return [];
        const id = block.tool_use_id;
        const outcome = refused.has(id) ? "refused" : block.is_error ? "failed" : "done";
        return { type: "called" as const, id, outcome };
      });
    if (message.type === "result" && message.subtype === "success" && !message.is_error)
      result.end = "done";
    return [];
  }
  return { read, result };
}

/** Claude as a driver. Tests replace the Agent SDK's `query`. */
export function claude(sdk: typeof query = query): Driver {
  let found: { claude: string; path: string } | undefined;

  /** Found again at each check, so installing or updating Claude Code needs no restart. */
  async function check(): Promise<Status> {
    found = undefined;
    const path = await shellPath(process.env, homedir());
    const app = await find(path);
    if (!app) return "not_installed";
    const env = { ...process.env, PATH: path };
    const { stdout } = await run(app, ["--version"], { env, timeout: 10_000 }).catch(() => ({
      stdout: "",
    }));
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!version || isOld(version)) return "too_old";
    found = { claude: app, path };
    // Signed out, it exits with an error and still prints its answer.
    const auth = await run(app, ["auth", "status", "--json"], { env, timeout: 15_000 }).catch(
      (error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }),
    );
    return /"loggedIn":\s*true/.test(auth.stdout) ? "ready" : "signed_out";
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

    async run(turn: Turn) {
      const { signal, folder, conversation } = turn;
      if (!found) await check();
      if (!found) return { end: "failed" };
      const refused = new Set<string>();
      const { read, result } = reader(folder, refused);
      if (conversation) result.conversation = conversation;
      const abortController = new AbortController();
      const stop = () => abortController.abort();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      try {
        // ponytail: a new Claude Code process for each message, which delays its first word. Keep one
        // warm for each conversation (the SDK's streaming input) if that wait is felt.
        for await (const message of sdk({
          prompt: turn.text,
          options: {
            ...options(found.claude, found.path, folder),
            ...(conversation && { resume: conversation }),
            abortController,
            canUseTool: async (tool, input, { title, toolUseID }) => {
              if (await turn.ask(questionOf(tool, input, title)))
                return { behavior: "allow", updatedInput: input };
              refused.add(toolUseID);
              return { behavior: "deny", message: "The person said no." };
            },
          },
        }))
          for (const event of read(message)) turn.emit(event);
      } catch {
        // Stopped, or Claude Code died: the result says which.
      } finally {
        signal.removeEventListener("abort", stop);
      }
      return signal.aborted ? { ...result, end: "stopped" } : result;
    },
  };
}
