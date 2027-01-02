// Claude, through Anthropic's Agent SDK and the person's own installed, signed-in Claude Code.
// How it is found and checked follows mandate's desktop/src/local/claude.ts.
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  createSdkMcpServer,
  type HookCallback,
  type McpServerConfig,
  type ModelInfo,
  type Options,
  type Query,
  query,
  type SDKControlGetUsageResponse,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { WebSearchOutput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  ASKING_MS,
  changedTo,
  find,
  instructions,
  isOld,
  notThere,
  place,
  planPart,
  run,
  shellPath,
  stripAnsi,
  waitingOnMac,
  within,
} from "./common.ts";
import type {
  Agent,
  Answer,
  Call,
  Check,
  Choice,
  Driver,
  End,
  HubTool,
  MacPrompt,
  MacStatus,
  Model,
  Opening,
  Pick,
  PlanUse,
  Question,
  TurnEvent,
} from "./driver.ts";
import {
  claudeUserMcpAskRules,
  isReservedServerName,
  readClaudeUserMcp,
  type UserClaudeMcpServer,
} from "./user-mcp.ts";

/** Older ones can't take their settings privately, and before 2.1.314 can't hold writes to a folder. */
export const oldest = "2.1.327";

/** Extra runtime metadata `sdk.mjs` forwards to `canUseTool` beyond its base `.d.ts` options. */
export type CanUseToolMeta = {
  signal?: AbortSignal;
  title?: string;
  displayName?: string;
  description?: string;
  blockedPath?: string;
  decisionReason?: string;
  decisionReasonType?: string;
  commandReason?: string;
  toolWarning?: string;
  defaultToNo?: boolean;
  suppressAlwaysAllowRule?: boolean;
  autoModeUnchecked?: boolean;
  requiresUserInteraction?: boolean;
  nonBlocking?: boolean;
  noSandbox?: boolean;
  protectedFile?: string;
  linkOutside?: { path: string; landing: string };
  matchedAskRule?: { source: string; toolName: string; ruleContent?: string };
  mcpServer?: { name: string; source: string };
  agentID?: string;
  toolUseID?: string;
};

export { stripAnsi };

let empty: string | undefined;
/**
 * A folder with nothing in it, for an agent that is to reach none of this Mac's files. Claude Code itself puts
 * a file that a message names, as in "@notes.md", in front of the model and asks nobody, if it is in its
 * folder; and the names in a message may be a stranger's.
 */
function nowhere(): string {
  empty ??= mkdtempSync(join(tmpdir(), "oryxa-"));
  // macOS clears away what lies there for days, and the same conversation goes on only in the same folder.
  mkdirSync(empty, { recursive: true, mode: 0o700 });
  return empty;
}

/**
 * What Claude Code is allowed. The workspace is open to it; everything else needs a yes. Where its
 * work is in the cloud it has no shell or files here at all, so nothing to ask for. With `only` it has
 * no tool of Claude Code's own, and `canUseTool` answers for all but the hub's.
 */
export function options(
  claude: string,
  path: string,
  folder: string,
  about: string,
  cloud = false,
  extraAsk: readonly string[] = [],
  only = false,
): Options {
  // Theirs would cut short a call of the hub's that waits for the person's yes.
  const { MCP_TOOL_TIMEOUT: _, ...env } = process.env;
  return {
    pathToClaudeCodeExecutable: claude,
    cwd: cloud || only ? nowhere() : folder,
    // Fewer silent retries than its own 10, which leave the person waiting for minutes.
    env: { ...env, PATH: path, CLAUDE_CODE_MAX_RETRIES: "4" },
    tools: only
      ? []
      : [
          ...(cloud
            ? []
            : ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "EnterPlanMode", "ExitPlanMode"]),
          ...["WebSearch", "WebFetch", "AskUserQuestion"],
        ],
    toolConfig: {
      askUserQuestion: { previewFormat: "markdown" },
    },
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
      // Else a model of its own says yes to commands while the person has yet to see the plan.
      useAutoModeDuringPlan: false,
      permissions: {
        // It reads some sites, mostly documentation, without a word. With this it asks us for each
        // page, and `may` below knows which of them need the person's yes. User-configured MCP
        // servers are also listed here so every call prompts on this Mac even if readOnlyHint is set.
        ask: ["WebFetch", ...extraAsk],
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
      },
    },
    // Changes files in the workspace without asking.
    permissionMode: only ? "default" : "acceptEdits",
    // Commands run without asking while macOS holds them to the workspace, with no network. One
    // that needs more is asked about. Without a sandbox to run in, the turn fails.
    sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true },
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: instructions(folder, about, cloud, only),
    },
    // "/compact" or "/clear" in a message is the person's words, not a command to Claude Code.
    extraArgs: { "disable-slash-commands": null },
    includePartialMessages: true,
  };
}

/** Minimal read-only options for asking Claude Code about itself (models, plan usage) without a turn. */
export function probeOptions(claude: string, path: string): Options {
  const { MCP_TOOL_TIMEOUT: _, ...env } = process.env;
  return {
    pathToClaudeCodeExecutable: claude,
    cwd: tmpdir(),
    env: { ...env, PATH: path, CLAUDE_CODE_MAX_RETRIES: "2" },
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    settingsDelivery: "initialize",
    settings: {
      disableAllHooks: true,
      autoMemoryEnabled: false,
    },
    // No tools or prompt run here, so don't fail metadata probes when OS sandboxing is unavailable.
    sandbox: { enabled: false },
    extraArgs: { "disable-slash-commands": null },
  };
}

/** Claude Code puts the server's name before each of its tools'. */
const HUB = "oryxa";
/**
 * Trust our in-process `oryxa` MCP server by its authoritative `source === "sdk"` provenance when
 * the CLI provides it (sdk.d.ts warns never to trust tool-name prefixes alone), falling back to the
 * prefix on older CLIs that omit `mcpServer`.
 */
export const isHubs = (tool: string, mcpServer?: { name: string; source: string }) =>
  mcpServer
    ? mcpServer.source === "sdk" && mcpServer.name === HUB
    : tool.startsWith(`mcp__${HUB}__`);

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

/** Escalation reasons that MUST prompt a human even when `dangerouslyDisableSandbox` is false. */
const ESCALATED_BASH_REASONS = new Set([
  "safetyCheck",
  "subcommandResults",
  "sandboxOverride",
  "mode",
]);

/**
 * A command that stays strictly in the sandbox with no safety escalation, symlink escape, blocked
 * path, or rule-forced ask. Claude Code still asks about one it can't statically parse, such as a
 * loop, and the macOS sandbox holds that one too.
 * ponytail: a company's managed Claude Code can run listed commands without the sandbox if its CLI
 * predates `noSandbox`; also read `allowManagedPermissionRulesOnly` before shipping to managed Macs.
 */
export const isHeld = (tool: string, input: Record<string, unknown>, meta?: CanUseToolMeta) =>
  tool === "Bash" &&
  !input.dangerouslyDisableSandbox &&
  !meta?.noSandbox &&
  !meta?.blockedPath &&
  !meta?.linkOutside &&
  !meta?.protectedFile &&
  !meta?.matchedAskRule &&
  !meta?.defaultToNo &&
  !meta?.toolWarning &&
  !meta?.autoModeUnchecked &&
  !meta?.requiresUserInteraction &&
  !(meta?.decisionReasonType && ESCALATED_BASH_REASONS.has(meta.decisionReasonType));

/** The site a page or a sandboxed command would connect to, or none when it is neither. */
export function siteOf(tool: string, input: Record<string, unknown>): string | undefined {
  if (tool === "SandboxNetworkAccess") return field(input, "host");
  if (tool === "WebFetch") {
    const url = field(input, "url");
    return URL.canParse(url) ? new URL(url).hostname : undefined;
  }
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
  meta?: CanUseToolMeta,
): Question {
  const warnings = [
    meta?.toolWarning && stripAnsi(meta.toolWarning),
    meta?.protectedFile && `Protected file: ${meta.protectedFile}`,
    meta?.linkOutside &&
      `Link ${meta.linkOutside.path} leads outside the workspace to ${meta.linkOutside.landing}`,
  ].filter((w): w is string => Boolean(w));
  const rawReason = meta?.commandReason ?? meta?.decisionReason;
  const reason = rawReason ? stripAnsi(rawReason).trim() : undefined;
  const extra: Partial<Question> = {
    ...(meta && { tool }),
    ...(meta?.blockedPath && { blockedPath: meta.blockedPath }),
    ...(reason && { reason }),
    ...(warnings.length > 0 && { warning: warnings.join("\n") }),
    ...(meta?.defaultToNo && { defaultToNo: true }),
    ...(meta?.suppressAlwaysAllowRule && { suppressAlwaysAllow: true }),
    ...(meta?.agentID && { agentId: meta.agentID }),
  };

  const site = siteOf(tool, input);
  if (site) return { what: "Connect to this site?", detail: site, lasts: "conversation", ...extra };
  if (tool === "Bash") {
    const escapesSandbox = Boolean(input.dangerouslyDisableSandbox || meta?.noSandbox);
    return {
      what: escapesSandbox ? "Run this with access to your whole Mac?" : "Run this command?",
      detail: field(input, "command"),
      lasts: "once",
      ...extra,
    };
  }
  const path = field(input, "file_path");
  if (path && tool === "Write")
    return {
      what: "Write this file?",
      detail: `${path}\n\n${field(input, "content")}`,
      lasts: "once",
      ...extra,
    };
  if (path && tool === "Edit") {
    const lines = (sign: string, key: string) => field(input, key).replace(/^/gm, `${sign} `);
    const where = `${path}${input.replace_all ? ", everywhere it says this" : ""}`;
    return {
      what: "Change this file?",
      detail: `${where}\n\n${lines("-", "old_string")}\n${lines("+", "new_string")}`,
      lasts: "once",
      ...extra,
    };
  }
  if ((meta?.mcpServer || tool.startsWith("mcp__")) && !isHubs(tool, meta?.mcpServer)) {
    const parts = tool.split("__");
    const serverFromName = parts[0] === "mcp" && parts.length >= 3 ? parts[1] : undefined;
    const rawServer = meta?.mcpServer?.name || serverFromName || "MCP";
    const rawPrefix = meta?.mcpServer?.name ? `mcp__${meta.mcpServer.name}__` : undefined;
    const normPrefix = meta?.mcpServer?.name
      ? `mcp__${meta.mcpServer.name.replace(/[^a-zA-Z0-9_-]/g, "_")}__`
      : undefined;
    const toolFromName =
      rawPrefix && tool.startsWith(rawPrefix)
        ? tool.slice(rawPrefix.length)
        : normPrefix && tool.startsWith(normPrefix)
          ? tool.slice(normPrefix.length)
          : parts[0] === "mcp" && parts.length >= 3
            ? parts.slice(2).join("__")
            : tool;
    const serverName = stripAnsi(rawServer).trim().slice(0, 80);
    const toolName = stripAnsi(toolFromName).trim().slice(0, 80);
    return {
      what: `Run ${serverName}: ${toolName}?`,
      detail: JSON.stringify(input, null, 2),
      lasts: "once",
      ...extra,
      tool: `${serverName}:${toolName}`.slice(0, 128),
      suppressAlwaysAllow: true,
    };
  }
  const detail = JSON.stringify(input, null, 2);
  return { what: title ? stripAnsi(title) : `Use ${tool}?`, detail, lasts: "once", ...extra };
}

/** As a model wrote it, which may leave some of it out. */
type Asked = {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: { label: string; description?: string; preview?: string }[];
};
export const choicesOf = (input: Record<string, unknown>): Choice[] =>
  ((input.questions as Asked[] | undefined) ?? []).map(
    ({ question, header, options = [], multiSelect = false }) => ({
      question,
      ...(typeof header === "string" && header.trim() && { header: header.trim() }),
      options: options.map(({ label, description = "", preview }) => ({
        label,
        description,
        ...(typeof preview === "string" && preview.trim() && { preview }),
      })),
      many: multiSelect,
    }),
  );

/** Formats structured choices in plain words for fallback channels and transcripts. */
const choicesInWords = (choices: readonly Choice[]) =>
  choices
    .map(({ question, options }) =>
      [
        question,
        ...options.map(({ label, description }) =>
          description ? `- ${label}: ${description}` : `- ${label}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");

/** Builds a safe, structured `MacPrompt` for `ExitPlanMode`. */
export function planPromptOf(input: Record<string, unknown>): { prompt: MacPrompt; text: string } {
  const plan = typeof input.plan === "string" && input.plan.trim() ? input.plan.trim() : undefined;
  const rawAllowed = Array.isArray(input.allowedPrompts) ? input.allowedPrompts : [];
  const allowedPrompts = rawAllowed.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { tool, prompt } = entry as Record<string, unknown>;
    return typeof tool === "string" && typeof prompt === "string" ? [{ tool, prompt }] : [];
  });
  const text = [
    "Approve this plan?",
    plan,
    allowedPrompts.length
      ? `Allowed commands:\n${allowedPrompts.map(({ tool, prompt }) => `- ${tool}: ${prompt}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    prompt: {
      kind: "plan",
      ...(plan && { plan }),
      ...(allowedPrompts.length > 0 && { allowedPrompts }),
    },
    text,
  };
}

/** Builds a structured `MacPrompt` for a CLI `request_user_dialog` (`refusal_fallback_prompt`). */
export function dialogPromptOf(
  dialogKind: string,
  payload: Record<string, unknown>,
): { prompt: MacPrompt; text: string } | undefined {
  if (dialogKind === "refusal_fallback_prompt") {
    const original =
      typeof payload.original_model === "string" ? payload.original_model : "the current model";
    const fallback =
      typeof payload.fallback_model === "string" ? payload.fallback_model : "a fallback model";
    const explanation =
      typeof payload.explanation === "string" && payload.explanation.trim()
        ? payload.explanation.trim()
        : `${original} refused this request.`;
    const title = "Try a different model?";
    const message = `${explanation} Retry with ${fallback}?`;
    return {
      prompt: {
        kind: "dialog",
        dialogKind,
        title,
        message,
        payload: payload as Record<string, never>,
        options: [
          {
            id: "retry",
            label: `Retry with ${fallback}`,
            description: "Try this request once on the fallback model.",
          },
          {
            id: "sticky",
            label: `Switch to ${fallback}`,
            description: "Use the fallback model for the rest of this chat.",
          },
        ],
      },
      text: `${title}\n${message}`,
    };
  }
  return undefined;
}

/** Dialog kinds this driver renders via `onUserDialog`. */
export const SUPPORTED_DIALOG_KINDS = ["refusal_fallback_prompt"] as const;

/** Extracts a safe `https://claude.ai/...` URL from startup error text if present. */
function safeTermsUrl(errors?: readonly string[]): string | undefined {
  for (const line of errors ?? []) {
    for (const url of addresses(line)) {
      if (URL.canParse(url)) {
        const parsed = new URL(url);
        if (parsed.protocol === "https:" && /(^|\.)claude\.ai$/i.test(parsed.hostname))
          return parsed.href;
      }
    }
  }
}

/** Terminal reasons that mean the person's usage/plan limit is reached (blocking_limit is context full). */
const LIMIT_TERMINAL_REASONS = new Set(["five_hour_line_reached", "budget_exhausted"]);

/** Interactive tools rendered as prompt cards or mode transitions rather than generic activity rows. */
const INTERACTIVE_TOOLS = new Set(["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"]);

export type ReaderHooks = {
  onInit?: (info: { capabilities: readonly string[]; permissionMode?: string }) => void;
  onElicitationComplete?: (elicitationId: string) => void;
};

/**
 * Turns Claude Code's messages into events. `refused` holds the calls the person said no to, and
 * `given` gathers the addresses that web searches found.
 */
export function reader(
  folder: string,
  refused: ReadonlySet<string>,
  given = new Set<string>(),
  hooks: ReaderHooks = {},
) {
  const searches = new Set<string>();
  /** Tracks live non-ambient background tasks/subagents for status display. */
  const tasks = new Map<
    string,
    { id: string; description: string; status: string; taskType?: string }
  >();
  /** Last reported elapsed second per tool_use_id, so tool_progress stays throttled. */
  const progressAt = new Map<string, number>();
  let spoke = false;
  let why: End | undefined;
  let until: string | undefined;

  const taskStatus = (): TurnEvent => ({
    type: "status",
    status: { kind: "tasks", tasks: [...tasks.values()].slice(0, 50) },
  });

  function endOf(message: Extract<SDKMessage, { type: "result" }>): TurnEvent[] {
    const failed = message.subtype !== "success" || message.is_error;
    // Another message of the person's came too late for this answer, and is answered next.
    if (!failed && message.queued_turn_count) return [];
    const stopped = message.terminal_reason?.startsWith("aborted");
    const startupReason =
      message.subtype !== "success" ? message.startup_failure_reason : undefined;
    const reason = startupReason ?? message.terminal_reason;
    const detail =
      startupReason === "consumer_terms_accept_on_web" && message.subtype !== "success"
        ? safeTermsUrl(message.errors)
        : undefined;
    const events: TurnEvent[] = [];
    // Claude Code answers some messages itself, and only here.
    if (!failed && !spoke && message.result) events.push({ type: "text", text: message.result });
    const isLimit = why === "limit" || (reason !== undefined && LIMIT_TERMINAL_REASONS.has(reason));
    const isSignedOut = why === "signed_out" || startupReason === "org_signin_ended";
    const end: End = stopped
      ? "stopped"
      : failed
        ? isSignedOut
          ? "signed_out"
          : isLimit
            ? "limit"
            : "failed"
        : "done";
    events.push({
      type: "end",
      end,
      ...(until && { until }),
      ...(failed && !stopped && reason && { reason }),
      ...(detail && { detail }),
    });
    spoke = false;
    why = undefined;
    until = undefined;
    progressAt.clear();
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
      const iso = resetsAt ? new Date(resetsAt * 1000).toISOString() : undefined;
      if (status === "rejected" && iso) {
        until = iso;
        return [];
      }
      if (status === "allowed_warning") {
        return [
          {
            type: "status",
            status: { kind: "rate_limit_warning", ...(iso && { resetsAt: iso }) },
          },
        ];
      }
      return [];
    }

    if (message.type === "tool_progress" && message.parent_tool_use_id === null) {
      const elapsed = Math.floor(message.elapsed_time_seconds);
      const last = progressAt.get(message.tool_use_id);
      if (elapsed < 3 || (last !== undefined && elapsed - last < 5)) return [];
      progressAt.set(message.tool_use_id, elapsed);
      return [
        {
          type: "status",
          status: {
            kind: "tool_progress",
            step: message.tool_use_id.slice(0, 200),
            tool: named(message.tool_name).slice(0, 128),
            elapsedSeconds: Math.min(86_400, Math.max(0, elapsed)),
            ...(message.description && { description: message.description.slice(0, 500) }),
          },
        },
      ];
    }

    if (message.type === "auth_status") {
      if (message.error) {
        return [
          {
            type: "status",
            status: {
              kind: "notice",
              level: "warning",
              text: stripAnsi(message.error).slice(0, 500),
            },
          },
        ];
      }
      if (message.isAuthenticating) {
        return [
          {
            type: "status",
            status: { kind: "notice", level: "info", text: "Signing in to Claude…" },
          },
        ];
      }
      return [];
    }

    if (message.type === "system") {
      if (message.subtype === "init") {
        hooks.onInit?.({
          capabilities: message.capabilities ?? [],
          permissionMode: message.permissionMode,
        });
        return [];
      }
      if (message.subtype === "status") {
        if (message.status === "compacting") {
          return [{ type: "status", status: { kind: "compacting" } }];
        }
        if (message.permissionMode) {
          return [
            { type: "status", status: { kind: "mode", permissionMode: message.permissionMode } },
          ];
        }
        if (message.status === null) {
          return [{ type: "status", status: { kind: "clear" } }];
        }
        return [];
      }
      if (message.subtype === "api_retry") {
        return [
          {
            type: "status",
            status: {
              kind: "retrying",
              attempt: Math.min(100, Math.max(1, Math.round(message.attempt))),
              maxRetries: Math.min(100, Math.max(1, Math.round(message.max_retries))),
              delayMs: Math.min(86_400_000, Math.max(0, message.retry_delay_ms)),
            },
          },
        ];
      }
      if (message.subtype === "notification") {
        const level =
          message.priority === "immediate" || message.priority === "high" ? "warning" : "info";
        const text = stripAnsi(message.text).trim().slice(0, 2_000);
        return text ? [{ type: "status", status: { kind: "notice", level, text } }] : [];
      }
      if (message.subtype === "informational") {
        const text = stripAnsi(message.content).trim().slice(0, 2_000);
        return text
          ? [{ type: "status", status: { kind: "notice", level: message.level, text } }]
          : [];
      }
      if (message.subtype === "permission_denied") {
        return [
          {
            type: "status",
            status: {
              kind: "permission_denied",
              tool: named(message.tool_name).slice(0, 128),
              reason: stripAnsi(message.message || message.decision_reason || "Denied").slice(
                0,
                1_000,
              ),
            },
          },
        ];
      }
      if (message.subtype === "elicitation_complete") {
        hooks.onElicitationComplete?.(message.elicitation_id);
        return [];
      }
      if (message.subtype === "model_refusal_fallback") {
        return [
          {
            type: "status",
            status: {
              kind: "notice",
              level: "info",
              text: `Retrying with ${message.fallback_model}.`,
            },
          },
        ];
      }
      if (message.subtype === "model_refusal_no_fallback") {
        return [
          {
            type: "status",
            status: {
              kind: "notice",
              level: "warning",
              text: `${message.original_model} refused this request.`,
            },
          },
        ];
      }
      if (message.subtype === "task_started") {
        if (message.ambient || message.skip_transcript) return [];
        tasks.set(message.task_id, {
          id: message.task_id,
          description: message.description.slice(0, 500),
          status: "running",
          ...(message.task_type && { taskType: message.task_type }),
        });
        return [taskStatus()];
      }
      if (message.subtype === "task_updated") {
        const existing = tasks.get(message.task_id);
        if (!existing) return [];
        const status = message.patch.status ?? existing.status;
        if (status === "completed" || status === "failed" || status === "killed") {
          tasks.delete(message.task_id);
        } else {
          tasks.set(message.task_id, {
            ...existing,
            status,
            ...(message.patch.description && {
              description: message.patch.description.slice(0, 500),
            }),
          });
        }
        return [taskStatus()];
      }
      if (message.subtype === "task_progress") {
        const existing = tasks.get(message.task_id);
        if (!existing) return [];
        tasks.set(message.task_id, {
          ...existing,
          description: (message.summary || message.description || existing.description).slice(
            0,
            500,
          ),
        });
        return [taskStatus()];
      }
      if (message.subtype === "task_notification") {
        if (!tasks.delete(message.task_id)) return [];
        return [taskStatus()];
      }
      if (message.subtype === "background_tasks_changed") {
        tasks.clear();
        for (const t of message.tasks) {
          if (t.ambient) continue;
          tasks.set(t.task_id, {
            id: t.task_id,
            description: t.description.slice(0, 500),
            status: "running",
            ...(t.task_type && { taskType: t.task_type }),
          });
        }
        return [taskStatus()];
      }
      return [];
    }

    if (message.type === "assistant" && message.parent_tool_use_id === null) {
      const { error } = message;
      if (error === "rate_limit" || error === "billing_error") why = "limit";
      if (error === "authentication_failed") why = "signed_out";
      return message.message.content.flatMap((block) => {
        // Interactive prompts are shown as cards, not as something the agent did.
        if (block.type !== "tool_use" || INTERACTIVE_TOOLS.has(block.name)) return [];
        if (block.name === "WebSearch") searches.add(block.id);
        const input = block.input as Record<string, unknown>;
        return { type: "call" as const, call: callOf(block.id, block.name, input, folder) };
      });
    }

    if (message.type === "user" && Array.isArray(message.message.content))
      return message.message.content.flatMap((block) => {
        if (block.type !== "tool_result") return [];
        const id = block.tool_use_id;
        progressAt.delete(id);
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

type ModelRow = ModelInfo & { overflow?: boolean };

/** Its default: the row that has the default's model under its own name, or the default's own row. */
const defaultOf = (rows: readonly ModelRow[]) => {
  const usual = rows.find(({ value }) => value === "default") ?? rows[0];
  if (!usual) return undefined;
  const named =
    rows.find(
      (row) => row !== usual && usual.resolvedModel && row.resolvedModel === usual.resolvedModel,
    ) ??
    (!usual.resolvedModel && usual.value === "default"
      ? rows.find(
          (row) =>
            row !== usual &&
            (row.displayName === usual.description.split(" · ")[0]?.trim() ||
              usual.description.includes(`(currently ${row.displayName})`)),
        )
      : undefined);
  return named ?? usual;
};

/** Claude Code's models, its default first and current lineup ahead of legacy `overflow` models. */
export function modelsIn(rows: readonly ModelRow[]): Model[] {
  const first = defaultOf(rows);
  const others = rows.filter((row) => row !== first && row.value !== "default");
  const ordered = [
    ...others.filter((row) => !row.overflow),
    ...others.filter((row) => row.overflow),
  ];
  return (first ? [first, ...ordered] : []).map((row) => ({
    id: row.value,
    // "Its name · what it is good for": no other row has that model, so only the words name it.
    name: row.value === "default" ? (row.description.split(" · ")[0] ?? "") : row.displayName,
    efforts: row.supportsEffort ? [...(row.supportedEffortLevels ?? [])] : [],
  }));
}

/** What is used of the plan. Null without one, as with an API key. */
function usageIn({ rate_limits: limits }: SDKControlGetUsageResponse): PlanUse | null {
  if (!limits) return null;
  type Window = { utilization: number | null; resets_at: string | null } | null | undefined;
  const partOf = (window: Window) =>
    window ? planPart(window.utilization, Date.parse(window.resets_at ?? "")) : undefined;
  const session = partOf(limits.five_hour);
  const week = partOf(limits.seven_day);
  // Claude Code before the list of models had one field for each of two.
  const apart = limits.model_scoped?.map(({ display_name, ...window }) => ({
    name: display_name,
    window,
  })) ?? [
    { name: "Opus", window: limits.seven_day_opus },
    { name: "Sonnet", window: limits.seven_day_sonnet },
  ];
  const models = apart.flatMap(({ name, window }) => {
    const part = partOf(window);
    return part ? [{ name, ...part }] : [];
  });
  if (!session && !week && !models.length) return null;
  return {
    ...(session && { session }),
    ...(week && { week }),
    ...(models.length && { models }),
    at: new Date().toISOString(),
  };
}

/** A pick, to tell one from another. */
const pickOf = ({ model, effort }: Pick) => JSON.stringify([model, effort]);

/** Claude as a driver. Tests replace the Agent SDK's `query`. */
export function claude(
  sdk: typeof query = query,
  readUserMcp: () => Record<string, UserClaudeMcpServer> = readClaudeUserMcp,
): Driver {
  let found: { claude: string; path: string; version: string } | undefined;
  /** When the person's used-up plan comes back, as the last refusal said. */
  let usedUpUntil: string | undefined;

  /**
   * Found again at each check, so installing or updating Claude Code needs no restart. Until then the
   * last one stands: a message may be sent meanwhile.
   */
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
    found = { claude: app, path, version };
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

  /** Claude Code with nothing to do, to ask it about itself. It gets no message, so no plan is used. */
  async function ask<T>(question: (claude: Query) => Promise<T>): Promise<T | undefined> {
    if (!found) await check();
    if (!found) return undefined;
    const asked = sdk({
      prompt: new PassThrough({ objectMode: true }),
      options: probeOptions(found.claude, found.path),
    });
    try {
      return await within(ASKING_MS, question(asked));
    } catch {
      // Too old for the question, signed out, or gone.
      return undefined;
    } finally {
      asked.close();
    }
  }

  return {
    check,
    fingerprint: () => found && `${found.claude}@${found.version}`,
    models: async () => modelsIn((await ask((claude) => claude.supportedModels())) ?? []),
    async usage() {
      // Its name says that it will change: one that is gone, or has another shape, is no answer.
      const used = await ask(async (claude) =>
        usageIn(
          await claude.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
            skipBehaviors: true,
          }),
        ),
      );
      return used ?? null;
    },

    async signIn() {
      if (!found) return;
      // Claude Code opens the browser and keeps the login itself. Five minutes, then it gives up.
      await run(found.claude, ["auth", "login", "--claudeai"], {
        env: { ...process.env, PATH: found.path },
        timeout: 5 * 60_000,
      }).catch(() => undefined);
    },

    open({
      folder,
      emit,
      ask,
      choose,
      prompt: askPrompt,
      takesPlans,
      tools,
      cloud,
      only,
      alone,
    }: Opening) {
      // One Claude Code process for the conversation, started by its first message: later ones begin
      // at once, and what the agent leaves running lives on between them.
      type Live = {
        query: Query;
        inbox: PassThrough;
        hub?: ReturnType<typeof hubServer>;
        /** The hub's tools as it was last told of them (`listOf`), and what waits for it to read them. */
        offered: string;
        read?: () => void;
        /** The model and effort it goes by, as they were picked. */
        picked: string;
        /** Messages that wait until it has read the hub's new tools, or the pick. `alone`: it was at no reply. */
        held?: { alone: boolean; write: (() => void)[] };
      };
      let live: Live | undefined;
      const refused = new Set<string>();
      // Sites the person said yes to, and pages they or a search named. Reading one of those pages
      // tells its site nothing; an address the agent made up could carry what it knows out.
      const sites = new Set<string>();
      const given = new Set<string>();
      /** The sites being asked about now: parallel reads of one site share one sheet with ref-counted abort. */
      const asking = new Map<
        string,
        { promise: Promise<boolean>; waiters: number; abort: AbortController }
      >();
      /** Active URL-mode MCP elicitations keyed by elicitationId so `elicitation_complete` closes them. */
      const elicitations = new Map<string, { complete: () => void }>();
      /** Active local Mac permission sheets, so status clears only once the last one closes. */
      let localAsks = 0;
      /** Capabilities advertised in `system/init` for feature-detecting protocol extensions. */
      let capabilities = new Set<string>();
      let agent: Agent = { about: "", permission: "ask", paused: false };
      let conversation: string | undefined;
      /** By its own word it plans, or asks before each edit, as they chose: also in the next process. */
      let asksFirst: "plan" | "default" | undefined;
      let busy = false;
      let stopping: NodeJS.Timeout | undefined;
      let closed = false;

      function tell(event: TurnEvent) {
        if (closed) return;
        if (event.type !== "status") busy = event.type !== "end";
        if (event.type === "end") {
          clearTimeout(stopping);
          stopping = undefined;
          if (event.end === "limit") usedUpUntil = event.until;
          if (event.end === "done") usedUpUntil = undefined;
        }
        emit(event);
      }

      const emitStatus = (status: MacStatus) => tell({ type: "status", status });
      const canPlan = () => !cloud && !!askPrompt && (takesPlans?.() ?? true);

      async function listen(session: { query: Query }) {
        const read = reader(folder, refused, given, {
          onInit({ capabilities: caps }) {
            capabilities = new Set(caps);
          },
          onElicitationComplete(elicitationId) {
            const pending = elicitations.get(elicitationId);
            if (!pending) return;
            elicitations.delete(elicitationId);
            pending.complete();
          },
        });
        try {
          for await (const message of session.query) {
            if ("session_id" in message && message.session_id) conversation = message.session_id;
            if ("permissionMode" in message && message.permissionMode)
              asksFirst =
                message.permissionMode === "plan" || message.permissionMode === "default"
                  ? message.permissionMode
                  : undefined;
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
      async function may(
        tool: string,
        input: Record<string, unknown>,
        meta?: CanUseToolMeta,
      ): Promise<boolean> {
        if (meta?.signal?.aborted) return false;
        if (tool === "WebSearch" || isHeld(tool, input, meta)) return true;
        // The hub asks for its own, in the chat.
        if (tools && isHubs(tool, meta?.mcpServer)) return true;
        const site = siteOf(tool, input);
        if (site) {
          // With the hub's tools it reads what strangers write, such as an email, and one could have
          // it carry the workspace out: then a new site needs a yes on "do anything" too. So in every
          // chat of the hub's, whatever it offers now: what was read earlier is still there.
          const open = agent.permission === "do_anything" && !tools;
          if (open || sites.has(site)) return true;
          const url = field(input, "url");
          if (tool === "WebFetch" && URL.canParse(url) && given.has(new URL(url).href)) return true;
        }
        const question = questionOf(tool, input, meta?.title, meta);
        const promptLocal = (signal?: AbortSignal) => {
          localAsks++;
          emitStatus(waitingOnMac(tool));
          return ask(question, signal).finally(() => {
            localAsks = Math.max(0, localAsks - 1);
            if (localAsks === 0) emitStatus({ kind: "clear" });
          });
        };
        // On "do anything" too: a command outside the sandbox or a user MCP tool can reach everything on this Mac.
        if (alone?.()) return false;
        if (!site) return promptLocal(meta?.signal);
        let shared = asking.get(site);
        if (!shared) {
          const abort = new AbortController();
          const promise = promptLocal(abort.signal).finally(() => asking.delete(site));
          shared = { promise, waiters: 0, abort };
          asking.set(site, shared);
        }
        shared.waiters++;
        const entry = shared;
        const onCallerAbort = () => {
          entry.waiters--;
          // Only dismiss the shared sheet when every waiting caller for this site has aborted.
          if (entry.waiters <= 0) entry.abort.abort();
        };
        meta?.signal?.addEventListener("abort", onCallerAbort, { once: true });
        const yes = await new Promise<boolean>((resolve) => {
          const aborted = () => resolve(false);
          meta?.signal?.addEventListener("abort", aborted, { once: true });
          void entry.promise.then((res) => {
            meta?.signal?.removeEventListener("abort", aborted);
            resolve(res);
          });
        }).finally(() => {
          meta?.signal?.removeEventListener("abort", onCallerAbort);
        });
        if (yes && !meta?.suppressAlwaysAllowRule) sites.add(site);
        return yes;
      }

      /** Programmatic SDK hooks so lifecycle signals reach the UI even when not emitted as messages. */
      function buildHooks(): Options["hooks"] {
        const noticeHook: HookCallback = async (input) => {
          if (input.hook_event_name === "Notification") {
            const text = stripAnsi(
              input.title ? `${input.title}: ${input.message}` : input.message,
            ).slice(0, 2_000);
            if (text) emitStatus({ kind: "notice", level: "notice", text });
          }
          return { continue: true };
        };
        const preCompactHook: HookCallback = async () => {
          emitStatus({ kind: "compacting" });
          return { continue: true };
        };
        const postCompactHook: HookCallback = async () => {
          emitStatus({ kind: "clear" });
          return { continue: true };
        };
        const postModelSwitchHook: HookCallback = async (input) => {
          if (input.hook_event_name === "PostModelSwitch" && input.source === "auto") {
            emitStatus({
              kind: "notice",
              level: "info",
              text: `Switched to ${input.to_model}.`,
            });
          }
          return { continue: true };
        };
        // Here and not in `canUseTool`, which is not told the mode, nor asked about planning or a command
        // that the sandbox holds. A plan still to be approved is no time to change files or invoke
        // external MCP servers, and a plan that nobody can approve would never end.
        const planHook: HookCallback = async (input) => {
          if (input.hook_event_name !== "PreToolUse") return { continue: true };
          const permissionDecisionReason =
            input.tool_name === "EnterPlanMode"
              ? canPlan()
                ? undefined
                : "Nobody can approve a plan here. Do the work without one."
              : input.permission_mode === "plan"
                ? input.tool_name === "Bash"
                  ? "No commands while you plan. Look with Read, Glob and Grep, and run it once they approved your plan (ExitPlanMode)."
                  : input.tool_name.startsWith("mcp__") &&
                      !input.tool_name.startsWith(`mcp__${HUB}__`)
                    ? "No external MCP tools while you plan. Finish your plan and call ExitPlanMode before running external tools."
                    : undefined
                : undefined;
          if (!permissionDecisionReason) return { continue: true };
          refused.add(input.tool_use_id);
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason,
            },
          };
        };
        return {
          PreToolUse: [{ matcher: "Bash|EnterPlanMode|mcp__.*", hooks: [planHook] }],
          Notification: [{ hooks: [noticeHook] }],
          PreCompact: [{ hooks: [preCompactHook] }],
          PostCompact: [{ hooks: [postCompactHook] }],
          PostModelSwitch: [{ hooks: [postModelSwitchHook] }],
        };
      }

      function start(app: { claude: string; path: string }) {
        const inbox = new PassThrough({ objectMode: true });
        const hub = tools && hubServer(tools, () => session.read?.());
        const rawUserMcp = !cloud && !only && !alone?.() ? readUserMcp() : {};
        const userMcp: Record<string, UserClaudeMcpServer> = {};
        for (const [name, cfg] of Object.entries(rawUserMcp)) {
          if (!isReservedServerName(name)) userMcp[name] = cfg;
        }
        const extraAsk = claudeUserMcpAskRules(userMcp);
        const mcpServers: Record<string, McpServerConfig> = {
          ...userMcp,
          ...(hub && { [HUB]: hub }),
        };
        const hasMcpServers = Object.keys(mcpServers).length > 0;
        const session: Live = {
          inbox,
          offered: listOf(tools?.()),
          picked: pickOf({}),
          ...(hub && { hub }),
          query: sdk({
            prompt: inbox,
            options: {
              ...options(app.claude, app.path, folder, agent.about, cloud, extraAsk, only),
              ...(conversation && { resume: conversation }),
              ...(asksFirst && { permissionMode: asksFirst }),
              ...(hasMcpServers && { mcpServers }),
              hooks: buildHooks(),
              ...(askPrompt && {
                supportedDialogKinds: [...SUPPORTED_DIALOG_KINDS],
                onUserDialog: async (request, { signal }) => {
                  if (closed || signal.aborted) return { behavior: "cancelled" };
                  const built = dialogPromptOf(request.dialogKind, request.payload);
                  if (!built) return { behavior: "cancelled" };
                  const outcome = await askPrompt(built.prompt, built.text, signal);
                  if (outcome?.kind === "dialog" && outcome.behavior === "completed") {
                    const action =
                      typeof outcome.result === "object" &&
                      outcome.result !== null &&
                      "action" in outcome.result
                        ? (outcome.result as { action?: unknown }).action
                        : undefined;
                    if (
                      request.dialogKind === "refusal_fallback_prompt" &&
                      (action === "retry" || action === "sticky")
                    ) {
                      return { behavior: "completed", result: { action } };
                    }
                  }
                  return { behavior: "cancelled" };
                },
                onElicitation: async (request, { signal }) => {
                  if (closed || signal.aborted) return { action: "decline" };
                  const mode = request.mode ?? (request.url ? "url" : "form");
                  const rawOrder = (request as { propertyOrder?: unknown }).propertyOrder;
                  const propertyOrder =
                    Array.isArray(rawOrder) &&
                    rawOrder.every((k): k is string => typeof k === "string")
                      ? rawOrder
                      : undefined;
                  const elicitationPrompt: MacPrompt = {
                    kind: "elicitation",
                    serverName: request.serverName,
                    message: request.message,
                    mode,
                    ...(request.url && { url: request.url }),
                    ...(request.elicitationId && { elicitationId: request.elicitationId }),
                    ...(request.title && { title: request.title }),
                    ...(request.displayName && { displayName: request.displayName }),
                    ...(request.description && { description: request.description }),
                    ...(request.requestedSchema && {
                      requestedSchema: request.requestedSchema as Record<string, never>,
                    }),
                    ...(propertyOrder && { propertyOrder }),
                  };
                  const text = [
                    request.title ||
                      request.displayName ||
                      `${request.serverName} needs your input`,
                    request.message,
                  ]
                    .filter(Boolean)
                    .join("\n\n");
                  let completedOutOfBand = false;
                  const localAbort = new AbortController();
                  const combined = AbortSignal.any([signal, localAbort.signal]);
                  if (mode === "url" && request.elicitationId) {
                    elicitations.set(request.elicitationId, {
                      complete() {
                        completedOutOfBand = true;
                        localAbort.abort("completed");
                      },
                    });
                  }
                  try {
                    const outcome = await askPrompt(elicitationPrompt, text, combined);
                    if (completedOutOfBand) return { action: "accept" };
                    if (outcome?.kind === "elicitation") {
                      if (outcome.action !== "accept") return { action: outcome.action };
                      const rawContent = outcome.content;
                      const isPlain =
                        typeof rawContent === "object" &&
                        rawContent !== null &&
                        !Array.isArray(rawContent);
                      const content = isPlain
                        ? Object.fromEntries(
                            Object.entries(rawContent).filter(
                              (entry): entry is [string, string | number | boolean | string[]] => {
                                const v = entry[1];
                                return (
                                  typeof v === "string" ||
                                  (typeof v === "number" && Number.isFinite(v)) ||
                                  typeof v === "boolean" ||
                                  (Array.isArray(v) && v.every((item) => typeof item === "string"))
                                );
                              },
                            ),
                          )
                        : undefined;
                      return { action: "accept", ...(content && { content }) };
                    }
                    return { action: "cancel" };
                  } finally {
                    if (request.elicitationId) elicitations.delete(request.elicitationId);
                  }
                },
              }),
              canUseTool: async (tool, input, rawOpts) => {
                const meta = rawOpts as CanUseToolMeta;
                if (closed || meta.signal?.aborted)
                  return { behavior: "deny", message: "The conversation is over." };
                // It has no other, so this is for one that a later Claude Code would bring all the same.
                if (only && !isHubs(tool, meta.mcpServer)) {
                  if (meta.toolUseID) refused.add(meta.toolUseID);
                  return { behavior: "deny", message: "You have only Oryxa's own tools here." };
                }

                if (tool === "AskUserQuestion") {
                  const choices = choicesOf(input);
                  const tracksUnanswered = capabilities.has("ask_user_question_unanswered_v1");
                  if (askPrompt && choices.length > 0) {
                    const outcome = await askPrompt(
                      {
                        kind: "question",
                        questions: choices,
                        previewFormat: "markdown",
                        ...(tracksUnanswered && { tracksUnanswered: true }),
                      },
                      choicesInWords(choices),
                      meta.signal,
                    );
                    if (outcome?.kind === "question") {
                      if (outcome.status === "answered" && outcome.answers) {
                        return {
                          behavior: "allow",
                          updatedInput: {
                            ...input,
                            answers: outcome.answers,
                            ...(outcome.annotations && { annotations: outcome.annotations }),
                          },
                        };
                      }
                      if (outcome.status === "replied_in_chat" && outcome.answers) {
                        // Do NOT attach unanswered:"replied_in_chat": the CLI drops `answers` when that
                        // annotation is set (expecting a separate user message that eve already consumed).
                        return {
                          behavior: "allow",
                          updatedInput: {
                            ...input,
                            answers: outcome.answers,
                          },
                        };
                      }
                      if (outcome.status === "skipped" && tracksUnanswered) {
                        return {
                          behavior: "allow",
                          updatedInput: {
                            ...input,
                            answers: Object.fromEntries(
                              choices.map(({ question }) => [question, "[No preference]"]),
                            ),
                            annotations: Object.fromEntries(
                              choices.map(({ question }) => [
                                question,
                                { unanswered: "skipped" as const },
                              ]),
                            ),
                          },
                        };
                      }
                    }
                    return {
                      behavior: "deny",
                      message: "They would rather not say. Use your judgement.",
                    };
                  }
                  const answers = await choose(choices);
                  return answers
                    ? { behavior: "allow", updatedInput: { ...input, answers } }
                    : {
                        behavior: "deny",
                        message: "They would rather not say. Use your judgement.",
                      };
                }

                if (tool === "EnterPlanMode") {
                  if (!canPlan()) {
                    return {
                      behavior: "deny",
                      message: "Plan mode is not available in this chat.",
                    };
                  }
                  return { behavior: "allow", updatedInput: input };
                }

                if (tool === "ExitPlanMode") {
                  if (cloud || !askPrompt) {
                    return {
                      behavior: "deny",
                      message: "Plan mode approval is not available in this chat.",
                    };
                  }
                  const built = planPromptOf(input);
                  const outcome = await askPrompt(built.prompt, built.text, meta.signal);
                  if (outcome?.kind === "plan" && outcome.status === "approved") {
                    // Defense in depth: never permit remote callers to escalate beyond acceptEdits/default.
                    const mode = outcome.mode === "default" ? "default" : "acceptEdits";
                    return {
                      behavior: "allow",
                      updatedInput: input,
                      updatedPermissions: [{ type: "setMode", mode, destination: "session" }],
                    };
                  }
                  if (meta.toolUseID) refused.add(meta.toolUseID);
                  if (outcome?.kind === "plan" && outcome.status === "rejected") {
                    return {
                      behavior: "deny",
                      message: outcome.feedback || "The person asked to revise the plan.",
                    };
                  }
                  return {
                    behavior: "deny",
                    message: "The plan prompt was closed before an answer arrived.",
                  };
                }

                // Never allow mutating hub tools or sandboxed Bash writes while Claude is in plan mode.
                if (meta.decisionReasonType === "mode") {
                  if (meta.toolUseID) refused.add(meta.toolUseID);
                  return {
                    behavior: "deny",
                    message:
                      "You are in plan mode. Finish your plan and call ExitPlanMode before making changes or running actions.",
                  };
                }

                if (await may(tool, input, meta)) return { behavior: "allow", updatedInput: input };
                if (meta.toolUseID) refused.add(meta.toolUseID);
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

      /** Has Claude Code answer with this from now on, or with its own default. */
      async function answerWith(to: Live, pick: Pick) {
        to.picked = pickOf(pick);
        const rows = await to.query.supportedModels();
        const row =
          pick.model &&
          (rows.find(({ value }) => value === pick.model) ??
            rows.find((row) => row.value !== "default" && row.resolvedModel === pick.model) ??
            rows.find((row) => row.resolvedModel === pick.model));
        const has =
          row &&
          (await to.query.setModel(row.value).then(
            () => true,
            () => false,
          ));
        if (!has) await to.query.setModel();
        if (pick.model && !has)
          emitStatus({ kind: "notice", level: "warning", text: notThere("Claude", pick.model) });
        const level = (has ? row : defaultOf(rows))?.supportedEffortLevels?.find(
          (one) => one === pick.effort,
        );
        // Null is the model's own.
        await to.query.applyFlagSettings({ effortLevel: level ?? null });
      }

      return {
        send(text, now, before = "", pick = {}, pictures = []) {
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
          const said = changed ? changedTo(now.about, before + text) : before + text;
          const seen = pictures.map(({ type, data }) => ({
            type: "image",
            source: {
              type: "base64",
              media_type: type,
              data: Buffer.from(data).toString("base64"),
            },
          }));
          const content = seen.length ? [{ type: "text", text: said }, ...seen] : said;
          const write = () =>
            void to.inbox.write({
              type: "user",
              message: { role: "user", content },
              parent_tool_use_id: null,
            });
          if (to.held) {
            // The newest pick is for both: they are most likely answered in one go.
            if (to.picked !== pickOf(pick)) answerWith(to, pick).catch(() => undefined);
            return void to.held.write.push(write);
          }
          // Others may be on offer by now, say after they connected an app. This message may well be
          // about them, so they come first.
          const offered = listOf(tools?.());
          const isNews = to.offered !== offered;
          const isPicked = to.picked !== pickOf(pick);
          if (!isNews && !isPicked) return write();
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
          // One that has yet to start can't answer before it knows the pick either.
          const late = setTimeout(go, isPicked ? ASKING_MS : READING_MS);
          const ready = [isNews && refresh(to, offered), isPicked && answerWith(to, pick)];
          void Promise.allSettled(ready).then(go);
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
