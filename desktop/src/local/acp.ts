// Generic Agent Client Protocol (ACP v1) driver for BYO coding agents that speak newline-delimited
// JSON-RPC 2.0 over stdio (`opencode acp`, `agy acp`, etc.). Wire shapes match the canonical
// `agentclientprotocol/agent-client-protocol` v1 schema (`protocolVersion: 1`).
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { type AcpMcpServerHttp, type HubMcpBridge, startHubMcpBridge } from "./acp-mcp.ts";
import {
  ASKING_MS,
  changedTo,
  instructions,
  isOld,
  notThere,
  place,
  run,
  stripAnsi,
  theirApp,
  waitingOnMac,
  within,
} from "./common.ts";
import type {
  Call,
  Check,
  Driver,
  MacPrompt,
  MacStatus,
  Model,
  Opening,
  Pick,
  Question,
  TurnEvent,
} from "./driver.ts";

type RequestId = number | string;

type RpcError = { code?: number; message?: string; data?: unknown };

type RpcMessage = {
  jsonrpc?: string;
  id?: RequestId;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: RpcError;
};

export type PermissionOption = {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
};

export type ToolCallLocation = {
  path: string;
  line?: number | null;
};

export type ToolCallContent =
  | { type: "content"; content?: { type?: string; text?: string } }
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "terminal"; terminalId?: string }
  | { type: string };

export type AcpToolCall = {
  toolCallId: string;
  title?: string;
  name?: string;
  kind?: string;
  status?: string;
  content?: ToolCallContent[];
  locations?: ToolCallLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
};

export type AcpProvider = {
  /** What would be its seat (`App`), once it is offered: `"opencode"`, `"antigravity"`. */
  id: string;
  /** Human-readable vendor name used in prompts and statuses. */
  name: string;
  /** CLI binary name resolved via login shell `PATH`. */
  binary: string;
  /** Minimum supported CLI semver (optional). */
  minVersion?: string;
  /** Arguments to check CLI version (defaults to `["--version"]`). */
  versionArgs?: readonly string[];
  /** Optional CLI auth status probe (returns `"ready"` or `"signed_out"`). */
  checkAuth?: (bin: string, env: NodeJS.ProcessEnv) => Promise<"ready" | "signed_out">;
  /** Arguments passed when launching the ACP stdio server. */
  acpArgs: (cloud: boolean) => readonly string[];
  /** Arguments for interactive sign-in (run in a terminal when the user clicks Sign in). */
  loginArgs?: readonly string[];
  /** Whether this provider can isolate local tools completely in `cloud` mode. */
  supportsCloud: boolean;
  /** Optional isolated environment variables passed to the spawned ACP process. */
  env?: (base: NodeJS.ProcessEnv, path: string, cloud: boolean) => NodeJS.ProcessEnv;
  /** What each process gets for itself alone, and whether it then says that it goes by our rules. */
  guard?: (cloud: boolean) => {
    args: readonly string[];
    env: NodeJS.ProcessEnv;
    obeys: (folder: string) => Promise<boolean>;
  };
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Distinct key for a JSON-RPC request id so numeric `1` and string `"1"` never collide. */
const requestKey = (id: RequestId) => `${typeof id}:${id}`;

/** Strips null/undefined values so ACP patch semantics (`null` = unchanged) never erase details. */
function mergeToolCall(
  prior: AcpToolCall | undefined,
  update: Partial<AcpToolCall> | undefined,
  fallbackId = "unknown",
): AcpToolCall | undefined {
  if (!prior && !update) return undefined;
  const merged: Record<string, unknown> = { ...(prior ?? {}) };
  if (update) {
    for (const [k, v] of Object.entries(update)) {
      if (v === undefined || v === null) continue;
      if (k === "rawInput" && isEmptyInput(v)) continue;
      if (
        Array.isArray(v) &&
        v.length === 0 &&
        Array.isArray(merged[k]) &&
        (merged[k] as unknown[]).length > 0
      )
        continue;
      merged[k] = v;
    }
  }
  if (typeof merged.toolCallId !== "string" || !merged.toolCallId) {
    merged.toolCallId = fallbackId;
  }
  return merged as unknown as AcpToolCall;
}

const isEmptyInput = (value: unknown): boolean => {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
};

/** What OpenCode may do unasked: in the cloud the hub's tools alone, here also look at the workspace. */
const opencodeRules = (cloud: boolean): Record<string, string> =>
  cloud
    ? {
        "*": "deny",
        "oryxa_*": "allow",
      }
    : {
        "*": "ask",
        "oryxa_*": "allow",
        read: "allow",
        glob: "allow",
        grep: "allow",
        list: "allow",
        todowrite: "allow",
        todoread: "allow",
        question: "allow",
      };

/**
 * The environment of `opencode acp`. The person's own setup would beat our rules, so none of it counts:
 * not `~/.config/opencode`, `~/.opencode`, the workspace's `opencode.json`, a file or a rule named by an
 * `OPENCODE_*` of theirs, their plugins, nor Claude Code's notes and skills. Their sign-in is kept
 * elsewhere (`~/.local/share/opencode/auth.json`) and stays.
 */
export function opencodeEnv(
  base: NodeJS.ProcessEnv,
  path: string,
  cloud: boolean,
  configHome: string,
): NodeJS.ProcessEnv {
  const inherited = Object.entries(base).filter(([name]) => !name.startsWith("OPENCODE_"));
  return {
    ...Object.fromEntries(inherited),
    PATH: path,
    XDG_CONFIG_HOME: configHome,
    OPENCODE_CONFIG_DIR: configHome,
    // Its own tests' way to move the home folder, so not promised to stay: `obeys` looks each time.
    OPENCODE_TEST_HOME: configHome,
    OPENCODE_DISABLE_PROJECT_CONFIG: "true",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "true",
    OPENCODE_DISABLE_CLAUDE_CODE: "true",
    OPENCODE_PURE: "true",
    OPENCODE_PERMISSION: JSON.stringify(opencodeRules(cloud)),
  };
}

/**
 * Whether every agent of OpenCode's goes by our rules, as it lists them itself: the last rule that fits
 * decides, so nothing may be allowed after ours but what we allow. It adds one of its own there, for
 * reading where it keeps a tool's long output.
 */
export function opencodeObeys(agents: unknown, cloud: boolean): boolean {
  const ours = opencodeRules(cloud);
  if (!Array.isArray(agents) || agents.length === 0) return false;
  return agents.every((agent) => {
    const rules: unknown = isPlainObject(agent) && agent.permission;
    if (!Array.isArray(rules) || !rules.every(isPlainObject)) return false;
    const from = rules.findLastIndex(
      ({ permission, pattern }) => permission === "*" && pattern === "*",
    );
    return (
      rules[from]?.action === ours["*"] &&
      rules
        .slice(from + 1)
        .every(
          ({ permission, pattern, action }) =>
            action === "ask" ||
            action === "deny" ||
            ours[String(permission)] === "allow" ||
            (permission === "external_directory" && String(pattern).endsWith("/tool-output/*")),
        )
    );
  });
}

/** Parses `opencode auth list` output to tell whether at least one provider login is saved. */
export function parseOpencodeAuthList(stdout: string, stderr = ""): "ready" | "signed_out" {
  const combined = stripAnsi(`${stdout}\n${stderr}`).trim();
  if (!combined) return "signed_out";
  if (/\b0\s+credentials?\b/i.test(combined) || /no\s+credentials/i.test(combined)) {
    return "signed_out";
  }
  const countMatch = /\b(\d+)\s+credentials?\b/i.exec(combined);
  if (countMatch) return Number(countMatch[1]) > 0 ? "ready" : "signed_out";
  return "ready";
}

/** Creates an OpenCode provider config with its own isolated empty config directory. */
export function opencodeProvider(configHome: string): AcpProvider {
  return {
    id: "opencode",
    name: "OpenCode",
    binary: "opencode",
    // The oldest that the settings below, the password and the list of its rules were tried with.
    minVersion: "1.18.30",
    versionArgs: ["--version"],
    acpArgs: () => ["acp"],
    loginArgs: ["auth", "login"],
    supportsCloud: true,
    async checkAuth(bin, env) {
      const { stdout, stderr } = await run(bin, ["auth", "list"], {
        env,
        timeout: 15_000,
      }).catch(() => ({ stdout: "", stderr: "" }));
      return parseOpencodeAuthList(stdout, stderr);
    },
    env: (base, path, cloud) => {
      mkdirSync(configHome, { recursive: true, mode: 0o700 });
      return opencodeEnv(base, path, cloud, configHome);
    },
    // It also serves all it can do on this Mac's loopback, where any program could say yes for the
    // person: so behind a password that only this process has, and on no port known beforehand.
    guard(cloud) {
      const password = randomBytes(32).toString("base64url");
      // ponytail: a port that is taken fails this one start, and the next message picks another.
      const port = randomInt(20_000, 32_000);
      const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
      return {
        args: ["--port", String(port)],
        env: { OPENCODE_SERVER_PASSWORD: password },
        async obeys(folder) {
          const rules = `http://127.0.0.1:${port}/agent?directory=${encodeURIComponent(folder)}`;
          if ((await fetch(rules)).status !== 401) return false;
          const told = await fetch(rules, { headers: { authorization } });
          return told.ok && opencodeObeys(await told.json(), cloud);
        },
      };
    },
  };
}

/** Other ACP v1 providers: Antigravity, not offered yet and held from cloud mode. */
export const ACP_PROVIDERS = {
  antigravity: {
    id: "antigravity",
    name: "Antigravity",
    binary: "agy",
    minVersion: "1.6.0",
    versionArgs: ["--version"],
    acpArgs: () => [
      "acp",
      "--stdio",
      "--sandbox",
      "--disable-telemetry",
      "--include-default-customizations=false",
    ],
    loginArgs: ["acp", "--login"],
    // `agy acp` has no flag to strip local file/shell tools, so cloud mode must fail closed.
    supportsCloud: false,
  },
} as const satisfies Record<string, AcpProvider>;

const TOOL_KIND_MAP: Record<string, Call["kind"]> = {
  execute: "command",
  read: "read",
  edit: "write",
  delete: "write",
  move: "write",
  search: "search",
  fetch: "page",
};

/** Generic single-word placeholder titles agents send before the first `tool_call_update`. */
const GENERIC_TITLES = new Set([
  "bash",
  "shell",
  "command",
  "exec",
  "execute",
  "write",
  "edit",
  "read",
  "delete",
  "move",
  "webfetch",
  "websearch",
  "fetch",
  "glob",
  "grep",
  "list",
  "search",
  "tool",
]);

const isGenericTitle = (title: string | undefined): boolean => {
  const clean = title ? stripAnsi(title).trim().toLowerCase() : "";
  return !clean || GENERIC_TITLES.has(clean);
};

/** Maps an ACP `ToolCall` / `ToolCallUpdate` into a hub `Call` row. */
export function callOf(tc: AcpToolCall, folder: string): Call {
  const kind = (tc.kind && TOOL_KIND_MAP[tc.kind]) || "tool";
  const title = typeof tc.title === "string" ? stripAnsi(tc.title).trim() : "";
  const firstLoc = tc.locations?.[0]?.path;
  const fallback =
    firstLoc && kind !== "command"
      ? `${kind === "read" ? "Read" : kind === "write" ? "Edit" : "Use"} ${place(firstLoc, folder)}`
      : tc.name || "Use tool";
  return {
    id: tc.toolCallId,
    kind,
    text: (title || fallback).slice(0, 500),
  };
}

/** Extracts displayable, non-empty detail sections and concrete evidence flags for a permission sheet. */
function inspectToolCall(
  tc: AcpToolCall | undefined,
  folder: string,
): {
  detail: string;
  hasCommand: boolean;
  hasDiffOrContent: boolean;
  hasConcreteDetails: boolean;
} {
  if (!tc) {
    return { detail: "", hasCommand: false, hasDiffOrContent: false, hasConcreteDetails: false };
  }
  const parts: string[] = [];
  let hasCommand = false;
  let hasDiffOrContent = false;
  let hasLocations = false;
  let hasInput = false;

  const cleanTitle = typeof tc.title === "string" ? stripAnsi(tc.title).trim() : "";
  if (cleanTitle) parts.push(cleanTitle);

  if (Array.isArray(tc.locations) && tc.locations.length > 0) {
    const locs = tc.locations
      .filter(
        (loc): loc is ToolCallLocation =>
          isPlainObject(loc) && typeof loc.path === "string" && loc.path.trim().length > 0,
      )
      .map((loc) => `${place(loc.path, folder)}${loc.line ? `:${loc.line}` : ""}`);
    if (locs.length > 0) {
      hasLocations = true;
      parts.push(`Paths:\n${locs.join("\n")}`);
    }
  }

  if (Array.isArray(tc.content) && tc.content.length > 0) {
    for (const rawBlock of tc.content as unknown[]) {
      if (!isPlainObject(rawBlock)) continue;
      if (rawBlock.type === "diff" && typeof rawBlock.path === "string") {
        hasDiffOrContent = true;
        const header = `Diff ${place(rawBlock.path, folder)}`;
        const oldText = typeof rawBlock.oldText === "string" ? rawBlock.oldText : "";
        const newText = typeof rawBlock.newText === "string" ? rawBlock.newText : "";
        parts.push(
          oldText
            ? `${header}\n--- before\n${oldText}\n+++ after\n${newText}`
            : `${header}\n+++ new file\n${newText}`,
        );
      } else if (
        rawBlock.type === "content" &&
        isPlainObject(rawBlock.content) &&
        rawBlock.content.type === "text" &&
        typeof rawBlock.content.text === "string" &&
        rawBlock.content.text.trim()
      ) {
        hasDiffOrContent = true;
        parts.push(stripAnsi(rawBlock.content.text));
      }
    }
  }

  if (!isEmptyInput(tc.rawInput)) {
    hasInput = true;
    if (
      typeof tc.rawInput === "string" ||
      (isPlainObject(tc.rawInput) &&
        ((typeof tc.rawInput.command === "string" && tc.rawInput.command.trim().length > 0) ||
          (typeof tc.rawInput.cmd === "string" && tc.rawInput.cmd.trim().length > 0)))
    ) {
      hasCommand = true;
    }
    const raw =
      typeof tc.rawInput === "string"
        ? // As it is: the sheet writes out what it can't draw, and an escape sequence can hold words.
          tc.rawInput
        : (() => {
            try {
              return JSON.stringify(tc.rawInput, null, 2);
            } catch {
              return String(tc.rawInput);
            }
          })();
    if (raw.trim() && !parts.includes(raw.trim())) {
      parts.push(raw);
    }
  }

  if (!hasCommand && tc.kind === "execute" && cleanTitle && !isGenericTitle(cleanTitle)) {
    hasCommand = true;
  }

  const hasConcreteDetails = hasCommand || hasDiffOrContent || hasLocations || hasInput;
  return {
    detail: parts.join("\n\n"),
    hasCommand,
    hasDiffOrContent,
    hasConcreteDetails,
  };
}

/**
 * Validates an ACP `session/request_permission` payload and produces the trusted Electron sheet
 * `Question` along with the exact `allowOptionId` / `rejectOptionId` to return.
 * Fails closed (`undefined`) whenever no allow option exists OR the request omits concrete details
 * (e.g. bare `"bash"` with `{}` or an MCP tool call with empty `rawInput: {}`).
 */
export function permissionQuestionOf(
  params: Record<string, unknown>,
  folder: string,
  knownCalls?: ReadonlyMap<string, AcpToolCall>,
):
  | {
      question: Question;
      allowOptionId: string;
      rejectOptionId?: string;
    }
  | undefined {
  const rawOptions = Array.isArray(params.options) ? params.options : [];
  const options = rawOptions.filter(
    (opt): opt is PermissionOption =>
      isPlainObject(opt) &&
      typeof opt.optionId === "string" &&
      opt.optionId.length > 0 &&
      typeof opt.name === "string" &&
      typeof opt.kind === "string",
  );

  // Strictly prefer `allow_once`; only fall back to `allow_always` with explicit elevated warning.
  const allowOnce = options.find((o) => o.kind === "allow_once");
  const allowAlways = options.find((o) => o.kind === "allow_always");
  const allow = allowOnce ?? allowAlways;
  const reject =
    options.find((o) => o.kind === "reject_once") ??
    options.find((o) => o.kind === "reject_always");

  if (!allow) return undefined;

  const rawTc = isPlainObject(params.toolCall)
    ? (params.toolCall as unknown as Partial<AcpToolCall>)
    : undefined;
  const prior =
    typeof rawTc?.toolCallId === "string" ? knownCalls?.get(rawTc.toolCallId) : undefined;
  const merged = mergeToolCall(prior, rawTc);
  const inspected = inspectToolCall(merged, folder);

  // Fail closed when the agent hides what will run (e.g. bare title or empty `rawInput: {}`).
  if (!inspected.detail.trim() || !inspected.hasConcreteDetails) return undefined;
  const kind = merged?.kind;
  if (kind === "execute" && !inspected.hasCommand) return undefined;
  if (
    (kind === "edit" || kind === "delete" || kind === "move") &&
    !inspected.hasDiffOrContent &&
    !(!isEmptyInput(merged?.rawInput) && Boolean(merged?.locations?.length))
  ) {
    return undefined;
  }

  const onlyAlways = !allowOnce && Boolean(allowAlways);
  const what =
    kind === "execute"
      ? "Run this command on your Mac?"
      : kind === "edit" || kind === "delete" || kind === "move"
        ? "Change these files on your Mac?"
        : kind === "fetch"
          ? "Allow this network request?"
          : `Allow ${merged?.title ? stripAnsi(merged.title).slice(0, 120) : "this action"}?`;

  return {
    allowOptionId: allow.optionId,
    ...(reject && { rejectOptionId: reject.optionId }),
    question: {
      what,
      detail: inspected.detail,
      lasts: onlyAlways ? "conversation" : "once",
      ...(merged?.name || kind ? { tool: (merged?.name || kind || "Tool").slice(0, 128) } : {}),
      ...(onlyAlways && {
        defaultToNo: true,
        suppressAlwaysAllow: true,
        warning:
          "This agent only offered a persistent 'allow always' option for this action. Approve only if you trust it for the session.",
      }),
    },
  };
}

/** Maps an ACP `session/prompt` `StopReason` into a hub `TurnEvent` end event. */
export function endOfStopReason(stopReason: unknown): Extract<TurnEvent, { type: "end" }> {
  switch (stopReason) {
    case "end_turn":
      return { type: "end", end: "done" };
    case "cancelled":
      return { type: "end", end: "stopped" };
    case "max_tokens":
      return { type: "end", end: "failed", reason: "max_tokens" };
    case "max_turn_requests":
      return { type: "end", end: "failed", reason: "max_turns" };
    case "refusal":
      return { type: "end", end: "failed", reason: "refusal" };
    default:
      // Fail closed on unknown/missing stop reasons instead of silently treating them as done.
      return { type: "end", end: "failed" };
  }
}

/** Maps a JSON-RPC error from `session/prompt` or `session/new` into a hub end event. */
export function endOfRpcError(error: RpcError | undefined): Extract<TurnEvent, { type: "end" }> {
  if (error?.code === -32000) return { type: "end", end: "signed_out" };
  if (error?.code === -32800) return { type: "end", end: "stopped" };
  return { type: "end", end: "failed" };
}

/** Pure state machine turning ACP `session/update` notifications into `TurnEvent[]`. */
export function reader(folder: string) {
  let speaking = false;
  let hadToolSinceText = false;
  const knownCalls = new Map<string, AcpToolCall>();
  const emittedCalls = new Set<string>();

  const parsePlanEntries = (entries: unknown): TurnEvent[] => {
    if (!Array.isArray(entries)) return [];
    const tasks = entries.slice(0, 50).flatMap((entry, idx) => {
      if (!isPlainObject(entry) || typeof entry.content !== "string") return [];
      const description = stripAnsi(entry.content).trim().slice(0, 500);
      if (!description) return [];
      const status =
        entry.status === "in_progress"
          ? "running"
          : entry.status === "completed"
            ? "completed"
            : "pending";
      return [{ id: `plan_${idx}`, description, status }];
    });
    return [
      {
        type: "status",
        status: tasks.length > 0 ? { kind: "tasks", tasks } : { kind: "clear" },
      },
    ];
  };

  return {
    knownCalls,
    resetTurn() {
      speaking = false;
      hadToolSinceText = false;
    },
    read(update: unknown): TurnEvent[] {
      if (!isPlainObject(update) || typeof update.sessionUpdate !== "string") return [];
      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          const content = isPlainObject(update.content) ? update.content : undefined;
          if (content?.type !== "text" || typeof content.text !== "string" || !content.text)
            return [];
          const apart: TurnEvent[] =
            speaking && hadToolSinceText ? [{ type: "text", text: "\n\n" }] : [];
          speaking = true;
          hadToolSinceText = false;
          return [...apart, { type: "text", text: content.text }];
        }
        case "tool_call": {
          if (typeof update.toolCallId !== "string" || !update.toolCallId) return [];
          const tc = mergeToolCall(
            knownCalls.get(update.toolCallId),
            update as unknown as Partial<AcpToolCall>,
            update.toolCallId,
          );
          if (!tc) return [];
          knownCalls.set(tc.toolCallId, tc);
          hadToolSinceText = true;
          const terminal = tc.status === "completed" || tc.status === "failed";
          const deferGeneric =
            !terminal && isGenericTitle(tc.title) && !(tc.locations && tc.locations.length > 0);
          if (deferGeneric) return [];
          const out: TurnEvent[] = [];
          if (!emittedCalls.has(tc.toolCallId)) {
            emittedCalls.add(tc.toolCallId);
            out.push({ type: "call", call: callOf(tc, folder) });
          }
          if (tc.status === "completed") {
            out.push({ type: "called", id: tc.toolCallId, outcome: "done" });
          } else if (tc.status === "failed") {
            out.push({ type: "called", id: tc.toolCallId, outcome: "failed" });
          }
          return out;
        }
        case "tool_call_update": {
          if (typeof update.toolCallId !== "string" || !update.toolCallId) return [];
          const merged = mergeToolCall(
            knownCalls.get(update.toolCallId),
            update as unknown as Partial<AcpToolCall>,
            update.toolCallId,
          );
          if (!merged) return [];
          knownCalls.set(update.toolCallId, merged);
          const out: TurnEvent[] = [];
          const terminal = update.status === "completed" || update.status === "failed";
          const hasUsefulLabel = !isGenericTitle(merged.title) || Boolean(merged.locations?.length);
          if (!emittedCalls.has(update.toolCallId) && (hasUsefulLabel || terminal)) {
            emittedCalls.add(update.toolCallId);
            out.push({ type: "call", call: callOf(merged, folder) });
          }
          if (update.status === "completed") {
            out.push({ type: "called", id: update.toolCallId, outcome: "done" });
          } else if (update.status === "failed") {
            out.push({ type: "called", id: update.toolCallId, outcome: "failed" });
          }
          return out;
        }
        case "plan":
          return parsePlanEntries(update.entries);
        case "plan_update": {
          const plan = isPlainObject(update.plan) ? update.plan : undefined;
          return parsePlanEntries(plan?.entries ?? update.entries);
        }
        case "plan_removed":
          return [{ type: "status", status: { kind: "clear" } }];
        case "current_mode_update": {
          const mode =
            typeof update.currentModeId === "string"
              ? update.currentModeId.trim().slice(0, 64)
              : "";
          return mode ? [{ type: "status", status: { kind: "mode", permissionMode: mode } }] : [];
        }
        case "compaction_update": {
          if (update.status === "in_progress") {
            return [{ type: "status", status: { kind: "compacting" } }];
          }
          if (
            update.status === "completed" ||
            update.status === "failed" ||
            update.status === "cancelled"
          ) {
            return [{ type: "status", status: { kind: "clear" } }];
          }
          return [];
        }
        case "notice": {
          const title = typeof update.title === "string" ? stripAnsi(update.title).trim() : "";
          const desc =
            typeof update.description === "string" ? stripAnsi(update.description).trim() : "";
          const text = (desc ? (title ? `${title}: ${desc}` : desc) : title).slice(0, 2_000);
          if (!text) return [];
          const level =
            update.severity === "warning" || update.severity === "error" ? "warning" : "info";
          return [{ type: "status", status: { kind: "notice", level, text } }];
        }
        default:
          return [];
      }
    },
  };
}

function signalGroup(child: ChildProcess, sig: NodeJS.Signals) {
  if (process.platform !== "win32" && typeof child.pid === "number" && child.pid > 0) {
    try {
      process.kill(-child.pid, sig);
      return;
    } catch {
      // Not a process group leader (e.g. test mock) or already gone: fall back to child.kill.
    }
  }
  try {
    child.kill(sig);
  } catch {}
}

/** Those that run. As the app quits they end at once: a timer to force them would go with it. */
const running = new Set<ChildProcess>();
process.on("exit", () => {
  for (const child of running) signalGroup(child, "SIGKILL");
});

/** Terminates an ACP child and its entire process group (SIGTERM -> SIGKILL fallback). */
function killTree(child: ChildProcess) {
  signalGroup(child, "SIGTERM");
  const hard = setTimeout(() => signalGroup(child, "SIGKILL"), 1_500);
  hard.unref?.();
  child.once("exit", () => clearTimeout(hard));
}

/** JSON-RPC 2.0 stdio transport for an ACP child process. */
function connect(
  child: ChildProcess,
  hear: (message: RpcMessage & { method: string }) => void,
  gone: () => void,
) {
  const waiting = new Map<
    number,
    { done: (result: unknown) => void; failed: (error: RpcError) => void }
  >();
  let calls = 0;
  let exited = false;
  const write = (message: object) => {
    if (!exited) child.stdin?.write(`${JSON.stringify(message)}\n`);
  };
  const over = () => {
    if (exited) return;
    exited = true;
    for (const { failed } of waiting.values()) failed({ code: -32001, message: "process exited" });
    waiting.clear();
    gone();
  };
  child.on("error", over);
  child.on("exit", over);
  child.stdin?.on("error", () => undefined);
  if (child.stdout) {
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: RpcMessage;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const { id, method, error, result } = message;
      if (typeof method === "string") return hear({ ...message, method });
      if (typeof id !== "number") return;
      const call = waiting.get(id);
      waiting.delete(id);
      if (error) call?.failed(error);
      else call?.done(result);
    });
  }
  return {
    write,
    call: (method: string, params: object) =>
      new Promise<unknown>((done, failed) => {
        if (exited) return failed({ code: -32001, message: "process exited" });
        const id = ++calls;
        waiting.set(id, { done, failed });
        write({ jsonrpc: "2.0", id, method, params });
      }),
  };
}

/** It would do things unasked that need a yes, so it gets nothing to do. */
class RulesNotKept extends Error {}

/** How long one gets to start, with a first start's own work, before its process group is killed. */
const STARTING_MS = 60_000;

/** How long an ACP child gets to stop after `session/cancel` before its process group is killed. */
const patience = 5_000;

/** Shell-safe single-quoting for Terminal sign-in command construction on macOS. */
const shQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

type AcpSelectValue = { value: string; name: string };
type AcpConfigOption = {
  id: string;
  name?: string;
  category?: string | null;
  type?: string;
  currentValue?: string;
  options?: unknown[];
};
type AcpLegacyModelState = {
  currentModelId?: string;
  availableModels?: { modelId?: string; name?: string }[];
};

function selectValuesOf(options: unknown): AcpSelectValue[] {
  if (!Array.isArray(options)) return [];
  const out: AcpSelectValue[] = [];
  for (const item of options) {
    if (!isPlainObject(item)) continue;
    if (Array.isArray(item.options)) {
      out.push(...selectValuesOf(item.options));
      continue;
    }
    if (typeof item.value === "string" && item.value) {
      out.push({
        value: item.value,
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.value,
      });
    }
  }
  return out;
}

function configOptionOf(
  configOptions: unknown,
  categories: readonly string[],
  ids: readonly string[],
): AcpConfigOption | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  const rows = configOptions.filter(
    (item): item is AcpConfigOption =>
      isPlainObject(item) && typeof item.id === "string" && item.id.length > 0,
  );
  return (
    rows.find((row) => typeof row.category === "string" && categories.includes(row.category)) ??
    rows.find((row) => ids.includes(row.id))
  );
}

/**
 * Extracts models and effort levels from ACP v1 `configOptions` (`category: "model"` and
 * `category: "thought_level"`) or legacy `models` (`availableModels` / `currentModelId`), putting
 * the active/default model first.
 */
export function acpModelsIn(configOptions: unknown, legacyModels?: unknown): Model[] {
  const effortOpt = configOptionOf(
    configOptions,
    ["thought_level"],
    ["thought_level", "reasoning_effort", "effort"],
  );
  const efforts = selectValuesOf(effortOpt?.options).map(({ value }) => value);

  const modelOpt = configOptionOf(configOptions, ["model"], ["model"]);
  if (modelOpt) {
    const entries = selectValuesOf(modelOpt.options);
    const current = typeof modelOpt.currentValue === "string" ? modelOpt.currentValue : undefined;
    const ordered = current
      ? [
          ...entries.filter(({ value }) => value === current),
          ...entries.filter(({ value }) => value !== current),
        ]
      : entries;
    return ordered.map(({ value, name }) => ({ id: value, name, efforts }));
  }

  if (isPlainObject(legacyModels) && Array.isArray(legacyModels.availableModels)) {
    const state = legacyModels as AcpLegacyModelState;
    const entries = (state.availableModels ?? []).flatMap((m) =>
      isPlainObject(m) && typeof m.modelId === "string" && m.modelId
        ? [
            {
              id: m.modelId,
              name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : m.modelId,
            },
          ]
        : [],
    );
    const current = typeof state.currentModelId === "string" ? state.currentModelId : undefined;
    const ordered = current
      ? [
          ...entries.filter(({ id }) => id === current),
          ...entries.filter(({ id }) => id !== current),
        ]
      : entries;
    return ordered.map(({ id, name }) => ({ id, name, efforts }));
  }

  return [];
}

const pickOf = ({ model, effort }: Pick) => JSON.stringify([model, effort]);

/**
 * Creates a `Driver` for any ACP v1 provider (`opencode`, `antigravity`, etc.).
 * Tests may replace `start` (`spawn`) and `bridgeFactory` (`startHubMcpBridge`).
 */
export function acp(
  provider: AcpProvider,
  workspace: () => string,
  start: typeof spawn = spawn,
  bridgeFactory: typeof startHubMcpBridge = startHubMcpBridge,
): Driver {
  let found: { binary: string; path: string; version?: string } | undefined;

  const envOf = (path: string, cloud: boolean): NodeJS.ProcessEnv =>
    provider.env ? provider.env(process.env, path, cloud) : { ...process.env, PATH: path };

  async function check(): Promise<Check> {
    const { app: bin, path } = await theirApp(provider.binary, workspace(), process.env, homedir());
    if (!bin) {
      found = undefined;
      return { status: "not_installed" };
    }
    const env = envOf(path, false);
    const { stdout, stderr } = await run(bin, [...(provider.versionArgs ?? ["--version"])], {
      env,
      timeout: 15_000,
    }).catch(() => ({ stdout: "", stderr: "" }));
    const combined = `${stdout}\n${stderr}`;
    const version = /\d+\.\d+\.\d+/.exec(combined)?.[0];
    if (provider.minVersion && (!version || isOld(version, provider.minVersion))) {
      found = undefined;
      return { status: "too_old" };
    }
    found = { binary: bin, path, version };
    if (provider.checkAuth) {
      const authStatus = await provider.checkAuth(bin, env);
      if (authStatus === "signed_out") return { status: "signed_out" };
    }
    return { status: "ready" };
  }

  /** Starts the ACP agent briefly without a prompt to read its model and effort options. */
  async function models(): Promise<Model[]> {
    if (!found) await check();
    if (!found) return [];
    const child = start(found.binary, [...provider.acpArgs(false)], {
      cwd: tmpdir(),
      env: envOf(found.path, false),
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "ignore"],
    });
    running.add(child);
    child.once("exit", () => running.delete(child));
    const link = connect(
      child,
      () => undefined,
      () => undefined,
    );
    try {
      const result = await within(
        ASKING_MS,
        (async () => {
          const init = (await link.call("initialize", {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
            },
            clientInfo: { name: "oryxa_hub", title: "Oryxa Hub", version: "1" },
          })) as { agentCapabilities?: Record<string, unknown> };
          const caps = isPlainObject(init?.agentCapabilities) ? init.agentCapabilities : {};
          const sessionCaps = isPlainObject(caps.sessionCapabilities)
            ? caps.sessionCapabilities
            : isPlainObject(caps.session_capabilities)
              ? caps.session_capabilities
              : {};
          if (sessionCaps.options) {
            const opts = (await link.call("session/options", { cwd: tmpdir() })) as Record<
              string,
              unknown
            >;
            return acpModelsIn(opts?.configOptions, opts?.models);
          }
          const created = (await link.call("session/new", {
            cwd: tmpdir(),
            mcpServers: [],
          })) as Record<string, unknown>;
          const list = acpModelsIn(created?.configOptions, created?.models);
          if (sessionCaps.close && typeof created?.sessionId === "string" && created.sessionId) {
            await link
              .call("session/close", { sessionId: created.sessionId })
              .catch(() => undefined);
          }
          return list;
        })(),
      );
      return result ?? [];
    } catch {
      return [];
    } finally {
      killTree(child);
    }
  }

  return {
    check,
    fingerprint: () => found && `${found.binary}@${found.version ?? ""}`,
    models,
    keepsTools: true,

    async signIn() {
      if (!found || !provider.loginArgs?.length) return;
      // ACP CLI sign-in commands (e.g. `opencode auth login`, `agy acp --login`) require a TTY.
      // On macOS, launch Terminal.app directly so the user sees the interactive prompt/link.
      if (process.platform === "darwin") {
        const cmd = [found.binary, ...provider.loginArgs].map(shQuote).join(" ");
        const escaped = cmd.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
        await run(
          "osascript",
          [
            "-e",
            `tell application "Terminal" to do script "${escaped}"`,
            "-e",
            'tell application "Terminal" to activate',
          ],
          { timeout: 15_000 },
        ).catch(() => undefined);
        return;
      }
      await run(found.binary, [...provider.loginArgs], {
        env: envOf(found.path, false),
        timeout: 5 * 60_000,
      }).catch(() => undefined);
    },

    open({ folder, emit, ask, prompt: askPrompt, tools, cloud = false, only, alone }: Opening) {
      type Live = ReturnType<typeof connect> & {
        child: ChildProcess;
        ready: Promise<void>;
        setupDone: boolean;
        loadingHistory: boolean;
        supportsSystemPrompt: boolean;
        supportsClose: boolean;
        configOptions?: unknown;
        legacyModels?: unknown;
        picked: string;
      };
      let live: Live | undefined;
      let mcpBridge: HubMcpBridge | undefined;
      let agent = { about: "", permission: "ask" as "ask" | "do_anything", paused: false };
      let sessionId: string | undefined;
      let defaultModel: string | undefined;
      let defaultEffort: string | undefined;
      let sentInstructions = false;
      let busy = false;
      let inFlightPrompt = false;
      const queuedPrompts: { text: string; pick: Pick }[] = [];
      let stopping: NodeJS.Timeout | undefined;
      let closed = false;
      let localAsks = 0;
      let turnCalls = new AbortController();
      const pendingRequests = new Map<string, AbortController>();
      const elicitations = new Map<string, { complete: () => void }>();
      const state = reader(folder);

      const abortPendingRequests = () => {
        for (const controller of pendingRequests.values()) controller.abort();
        pendingRequests.clear();
      };

      const giveUp = () => {
        turnCalls.abort();
        turnCalls = new AbortController();
        abortPendingRequests();
      };

      function tell(event: TurnEvent) {
        if (closed) return;
        if (event.type === "end") {
          busy = false;
          inFlightPrompt = false;
          clearTimeout(stopping);
          stopping = undefined;
          giveUp();
        }
        emit(event);
        // Drain one queued prompt at a time after a finished turn (preserving sequential RPC order).
        if (event.type === "end" && !closed && queuedPrompts.length > 0) {
          const next = queuedPrompts.shift();
          if (next !== undefined) startPrompt(next.text, next.pick);
        }
      }

      const emitStatus = (status: MacStatus) => tell({ type: "status", status });

      function askOnMac(question: Question, signal: AbortSignal): Promise<boolean> {
        if (closed || signal.aborted) return Promise.resolve(false);
        localAsks++;
        emitStatus(waitingOnMac(question.tool));
        return ask(question, signal).finally(() => {
          localAsks = Math.max(0, localAsks - 1);
          if (localAsks === 0 && busy && !closed) emitStatus({ kind: "clear" });
        });
      }

      /** Handles `session/request_permission` strictly through the trusted local Electron sheet. */
      async function handlePermission(
        params: Record<string, unknown>,
        signal: AbortSignal,
      ): Promise<{
        outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
      }> {
        const cancelled = { outcome: { outcome: "cancelled" as const } };
        if (sessionId && typeof params.sessionId === "string" && params.sessionId !== sessionId) {
          return cancelled;
        }
        const built = permissionQuestionOf(params, folder, state.knownCalls);
        const reject = (optionId?: string) =>
          optionId ? { outcome: { outcome: "selected" as const, optionId } } : cancelled;

        if (closed || signal.aborted) return cancelled;
        if (cloud || alone?.() || !built) {
          const rawOptions = Array.isArray(params.options) ? params.options : [];
          const rejOpt = rawOptions.find(
            (o): o is PermissionOption =>
              isPlainObject(o) &&
              typeof o.optionId === "string" &&
              (o.kind === "reject_once" || o.kind === "reject_always"),
          );
          return reject(rejOpt?.optionId);
        }

        const yes = await askOnMac(built.question, signal);
        if (signal.aborted || closed) return cancelled;
        return yes
          ? { outcome: { outcome: "selected", optionId: built.allowOptionId } }
          : reject(built.rejectOptionId);
      }

      /** Handles `elicitation/create` (`form` & `url`) via live-parked `mac_prompt`. */
      async function handleElicitation(
        params: Record<string, unknown>,
        signal: AbortSignal,
      ): Promise<
        | { action: "accept"; content?: Record<string, string | number | boolean | string[]> }
        | { action: "decline" }
        | { action: "cancel" }
      > {
        if (sessionId && typeof params.sessionId === "string" && params.sessionId !== sessionId) {
          return { action: "cancel" };
        }
        if (signal.aborted) return { action: "cancel" };
        if (!askPrompt || closed) return { action: "decline" };
        const mode = params.mode === "url" ? "url" : params.mode === "form" ? "form" : undefined;
        if (!mode) return { action: "decline" };
        if (mode === "url" && (typeof params.url !== "string" || !params.url.trim())) {
          return { action: "decline" };
        }

        const serverName = provider.name;
        const message =
          typeof params.message === "string" ? stripAnsi(params.message).slice(0, 10_000) : "";
        const elicitationId =
          typeof params.elicitationId === "string" && params.elicitationId.trim()
            ? params.elicitationId.trim().slice(0, 200)
            : undefined;
        const requestedSchema =
          mode === "form" && isPlainObject(params.requestedSchema)
            ? (params.requestedSchema as Record<string, never>)
            : undefined;

        const elicitationPrompt: MacPrompt = {
          kind: "elicitation",
          serverName,
          message,
          mode,
          ...(mode === "url" &&
            typeof params.url === "string" && { url: params.url.trim().slice(0, 4_000) }),
          ...(elicitationId && { elicitationId }),
          ...(requestedSchema && { requestedSchema }),
        };
        const text = [`${serverName} needs your input`, message].filter(Boolean).join("\n\n");

        let completedOutOfBand = false;
        const localAbort = new AbortController();
        const combined = AbortSignal.any([signal, localAbort.signal]);
        if (mode === "url" && elicitationId) {
          elicitations.set(elicitationId, {
            complete() {
              completedOutOfBand = true;
              localAbort.abort("completed");
            },
          });
        }
        try {
          const outcome = await askPrompt(elicitationPrompt, text, combined);
          if (completedOutOfBand) return { action: "accept" };
          if (signal.aborted) return { action: "cancel" };
          if (outcome?.kind === "elicitation") {
            if (outcome.action !== "accept") return { action: outcome.action };
            const rawContent = outcome.content;
            const content = isPlainObject(rawContent)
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
          if (elicitationId) elicitations.delete(elicitationId);
        }
      }

      function launch(app: { binary: string; path: string }): Live {
        const guard = provider.guard?.(cloud);
        const child = start(app.binary, [...provider.acpArgs(cloud), ...(guard?.args ?? [])], {
          cwd: folder,
          env: { ...envOf(app.path, cloud), ...guard?.env },
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "ignore"],
        });

        running.add(child);
        child.once("exit", () => running.delete(child));

        const trackRequest = (id: RequestId) => {
          const key = requestKey(id);
          pendingRequests.get(key)?.abort();
          const controller = new AbortController();
          pendingRequests.set(key, controller);
          return {
            signal: controller.signal,
            finish() {
              if (pendingRequests.get(key) === controller) pendingRequests.delete(key);
            },
          };
        };

        const hear = async ({ id, method, params = {} }: RpcMessage & { method: string }) => {
          if (live !== self) return;
          if (id !== undefined) {
            const req = trackRequest(id);
            const combined = AbortSignal.any([turnCalls.signal, req.signal]);
            let response:
              | { result: unknown }
              | { error: { code: number; message: string } }
              | undefined;
            try {
              if (method === "session/request_permission") {
                response = { result: await handlePermission(params, combined) };
              } else if (method === "elicitation/create") {
                response = { result: await handleElicitation(params, combined) };
              } else {
                response = { error: { code: -32601, message: "not supported" } };
              }
            } catch {
              response = { error: { code: -32603, message: "request failed" } };
            } finally {
              req.finish();
              // Per ACP cancellation spec, receivers MUST still reply after `$/cancel_request`
              // (with `{ outcome: { outcome: "cancelled" } }` / `{ action: "cancel" }` or `-32800`)
              // as long as the child process is still live and open.
              if (live === self && !closed && response) {
                link.write({ jsonrpc: "2.0", id, ...response });
              }
            }
            return;
          }

          if (method === "$/cancel_request" && params.requestId !== undefined) {
            const rid = params.requestId as RequestId;
            if (typeof rid === "number" || typeof rid === "string") {
              const key = requestKey(rid);
              const controller = pendingRequests.get(key);
              if (controller) {
                pendingRequests.delete(key);
                controller.abort("agent_cancelled");
              }
            }
            return;
          }

          if (method === "elicitation/complete" && typeof params.elicitationId === "string") {
            const pending = elicitations.get(params.elicitationId);
            if (pending) {
              elicitations.delete(params.elicitationId);
              pending.complete();
            }
            return;
          }

          if (method === "session/update") {
            if (self.loadingHistory) return;
            if (sessionId && params.sessionId !== sessionId) return;
            if (
              isPlainObject(params.update) &&
              params.update.sessionUpdate === "config_option_update" &&
              Array.isArray(params.update.configOptions)
            ) {
              self.configOptions = params.update.configOptions;
            }
            for (const event of state.read(params.update)) tell(event);
          }
        };

        const link = connect(child, hear, () => {
          if (live !== self) return;
          live = undefined;
          abortPendingRequests();
          if (busy) tell({ type: "end", end: stopping ? "stopped" : "failed" });
        });

        const self: Live = {
          ...link,
          child,
          setupDone: false,
          loadingHistory: false,
          supportsSystemPrompt: false,
          supportsClose: false,
          picked: pickOf({}),
          ready: Promise.resolve(),
        };

        const captureOptions = (payload: unknown) => {
          if (!isPlainObject(payload)) return;
          if (Array.isArray(payload.configOptions)) {
            self.configOptions = payload.configOptions;
            const modelOpt = configOptionOf(payload.configOptions, ["model"], ["model"]);
            if (defaultModel === undefined && typeof modelOpt?.currentValue === "string") {
              defaultModel = modelOpt.currentValue;
            }
            const effortOpt = configOptionOf(
              payload.configOptions,
              ["thought_level"],
              ["thought_level", "reasoning_effort", "effort"],
            );
            if (defaultEffort === undefined && typeof effortOpt?.currentValue === "string") {
              defaultEffort = effortOpt.currentValue;
            }
          }
          if (isPlainObject(payload.models)) {
            self.legacyModels = payload.models;
            if (defaultModel === undefined && typeof payload.models.currentModelId === "string") {
              defaultModel = payload.models.currentModelId;
            }
          }
        };

        self.ready = (async () => {
          const initResult = (await link.call("initialize", {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
              elicitation: { form: {}, url: {} },
              session: { compaction: {}, notices: {} },
              plan: {},
            },
            clientInfo: { name: "oryxa_hub", title: "Oryxa Hub", version: "1" },
          })) as {
            agentCapabilities?: Record<string, unknown>;
          };

          if (guard && !(await guard.obeys(folder))) throw new RulesNotKept();

          const caps = isPlainObject(initResult?.agentCapabilities)
            ? initResult.agentCapabilities
            : {};
          const mcpCaps = isPlainObject(caps.mcpCapabilities)
            ? caps.mcpCapabilities
            : isPlainObject(caps.mcp_capabilities)
              ? caps.mcp_capabilities
              : {};
          const sessionCaps = isPlainObject(caps.sessionCapabilities)
            ? caps.sessionCapabilities
            : isPlainObject(caps.session_capabilities)
              ? caps.session_capabilities
              : {};
          self.supportsSystemPrompt = Boolean(sessionCaps.systemPrompt);
          self.supportsClose = Boolean(sessionCaps.close);

          const mcpServers: AcpMcpServerHttp[] = [];
          if (tools && mcpCaps.http === true) {
            if (!mcpBridge) {
              const started = await bridgeFactory({
                tools,
                signal: () => turnCalls.signal,
              });
              // Avoid leaking the loopback listener if close() or relaunch happened while binding.
              if (closed || live !== self) {
                void started.close();
                return;
              }
              mcpBridge = started;
            }
            if (closed || live !== self) return;
            mcpServers.push(mcpBridge.config);
          }

          const systemPrompt = self.supportsSystemPrompt
            ? {
                mode: "append",
                content: [{ type: "text", text: instructions(folder, agent.about, cloud) }],
              }
            : undefined;

          if (sessionId && (sessionCaps.resume || caps.loadSession || caps.load_session)) {
            const useResume = Boolean(sessionCaps.resume);
            const resumeMethod = useResume ? "session/resume" : "session/load";
            try {
              // Suppress replayed history updates during `session/load` so old turns aren't re-emitted.
              if (!useResume) self.loadingHistory = true;
              const resumed = await link.call(resumeMethod, {
                sessionId,
                cwd: folder,
                mcpServers,
                ...(systemPrompt && { systemPrompt }),
              });
              captureOptions(resumed);
              if (self.supportsSystemPrompt) sentInstructions = true;
              self.setupDone = true;
              return;
            } catch {
              sessionId = undefined;
              sentInstructions = false;
            } finally {
              self.loadingHistory = false;
            }
          }

          const created = (await link.call("session/new", {
            cwd: folder,
            mcpServers,
            ...(systemPrompt && { systemPrompt }),
          })) as { sessionId?: string };
          if (typeof created?.sessionId !== "string" || !created.sessionId) {
            throw { code: -32603, message: "session/new returned no sessionId" };
          }
          sessionId = created.sessionId;
          captureOptions(created);
          if (self.supportsSystemPrompt) sentInstructions = true;
          self.setupDone = true;
        })();
        const late = setTimeout(() => signalGroup(child, "SIGKILL"), STARTING_MS);
        const isUp = () => clearTimeout(late);
        self.ready.then(isUp, isUp);

        return self;
      }

      function finish() {
        const was = live;
        live = undefined;
        if (was && sessionId && was.supportsClose) {
          was.call("session/close", { sessionId }).catch(() => undefined);
        }
        if (was) killTree(was.child);
      }

      /** Applies the person's picked model and effort via ACP config options before prompting. */
      async function applyPick(to: Live, pick: Pick) {
        const key = pickOf(pick);
        if (to.picked === key || !sessionId) return;

        let ok = true;
        const modelOpt = configOptionOf(to.configOptions, ["model"], ["model"]);
        const knownModels = acpModelsIn(to.configOptions, to.legacyModels);
        const targetModel = pick.model ?? defaultModel;
        const hasModel = !pick.model || knownModels.some(({ id }) => id === pick.model);
        if (pick.model && knownModels.length > 0 && !hasModel) {
          tell({
            type: "status",
            status: {
              kind: "notice",
              level: "warning",
              text: notThere(provider.name, pick.model),
            },
          });
        }
        const resolvedModel = hasModel ? targetModel : defaultModel;
        if (resolvedModel) {
          if (modelOpt) {
            try {
              const res = await to.call("session/set_config_option", {
                sessionId,
                configId: modelOpt.id,
                value: resolvedModel,
              });
              if (isPlainObject(res) && Array.isArray(res.configOptions)) {
                to.configOptions = res.configOptions;
              }
            } catch {
              ok = false;
            }
          } else if (to.legacyModels) {
            try {
              await to.call("session/set_model", { sessionId, modelId: resolvedModel });
            } catch {
              ok = false;
            }
          }
        }

        // Re-read effort options after switching models since available thought levels can vary per model.
        const effortOpt = configOptionOf(
          to.configOptions,
          ["thought_level"],
          ["thought_level", "reasoning_effort", "effort"],
        );
        if (effortOpt) {
          const validEfforts = new Set(selectValuesOf(effortOpt.options).map(({ value }) => value));
          const targetEffort =
            pick.effort && validEfforts.has(pick.effort) ? pick.effort : defaultEffort;
          if (targetEffort && targetEffort !== effortOpt.currentValue) {
            try {
              const res = await to.call("session/set_config_option", {
                sessionId,
                configId: effortOpt.id,
                value: targetEffort,
              });
              if (isPlainObject(res) && Array.isArray(res.configOptions)) {
                to.configOptions = res.configOptions;
              }
            } catch {
              ok = false;
            }
          }
        }
        if (ok) to.picked = key;
      }

      function startPrompt(text: string, pick: Pick) {
        if (cloud && !provider.supportsCloud) {
          return tell({ type: "end", end: "failed", reason: "acp_cloud_unsupported" });
        }
        // ponytail: none of these can be held to the hub's tools yet, nor is one offered. OpenCode's rules
        // for the cloud come closest, for when it is.
        if (only) return tell({ type: "end", end: "failed", reason: "acp_only_unsupported" });
        busy = true;
        inFlightPrompt = true;
        state.resetTurn();
        if (!live && !found) return tell({ type: "end", end: "failed" });
        live ??= launch(found as { binary: string; path: string });
        const to = live;
        to.ready
          .then(async () => {
            if (live !== to || closed) return;
            if (stopping) {
              tell({ type: "end", end: "stopped" });
              return;
            }
            await applyPick(to, pick);
            if (live !== to || closed) return;
            if (stopping) {
              tell({ type: "end", end: "stopped" });
              return;
            }
            const payload =
              !sentInstructions && !to.supportsSystemPrompt
                ? `${instructions(folder, agent.about, cloud)}\n\n---\n\n${text}`
                : text;
            sentInstructions = true;
            return to.call("session/prompt", {
              sessionId,
              prompt: [{ type: "text", text: payload }],
            });
          })
          .then(
            (result) => {
              if (live !== to || closed) return;
              if (result === undefined) {
                if (busy) tell({ type: "end", end: "failed" });
                return;
              }
              const stopReason = isPlainObject(result) ? result.stopReason : undefined;
              tell(endOfStopReason(stopReason));
            },
            (err: RpcError | RulesNotKept) => {
              if (live !== to || closed) return;
              if (err instanceof RulesNotKept) {
                finish();
                return tell({ type: "end", end: "failed", reason: "rules_not_kept" });
              }
              if (err?.code === -32001) return; // Process exit handler already emitted end.
              const end = endOfRpcError(err);
              // Always tear down on auth loss or any failed initialize/session setup so next send relaunches.
              if (end.end === "signed_out" || !to.setupDone) finish();
              tell(end);
            },
          );
      }

      function deliver(text: string, pick: Pick) {
        if (inFlightPrompt) {
          queuedPrompts.push({ text, pick });
          return;
        }
        startPrompt(text, pick);
      }

      return {
        send(text, now, before = "", pick = {}) {
          const changed = sentInstructions && now.about !== agent.about;
          agent = now;
          deliver(changed ? changedTo(now.about, before + text) : before + text, pick);
        },
        stop() {
          queuedPrompts.length = 0;
          giveUp();
          if (!live || !busy || stopping) return;
          const target = live.child;
          stopping = setTimeout(() => killTree(target), patience);
          if (sessionId) {
            live.write({
              jsonrpc: "2.0",
              method: "session/cancel",
              params: { sessionId },
            });
          }
        },
        close() {
          closed = true;
          queuedPrompts.length = 0;
          clearTimeout(stopping);
          giveUp();
          elicitations.clear();
          finish();
          const bridge = mcpBridge;
          mcpBridge = undefined;
          void bridge?.close();
        },
      };
    },
  };
}

export const opencode = (
  configHome: string,
  workspace: () => string,
  start: typeof spawn = spawn,
  bridgeFactory: typeof startHubMcpBridge = startHubMcpBridge,
) => acp(opencodeProvider(configHome), workspace, start, bridgeFactory);

export const antigravity = (
  workspace: () => string,
  start: typeof spawn = spawn,
  bridgeFactory: typeof startHubMcpBridge = startHubMcpBridge,
) => acp(ACP_PROVIDERS.antigravity, workspace, start, bridgeFactory);
