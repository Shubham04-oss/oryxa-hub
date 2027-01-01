// Security-hardened reader for user-scoped MCP server configs installed in the person's own
// Claude Code (~/.claude.json or $CLAUDE_CONFIG_DIR/.claude.json).
//
// Option A invariants:
// - Read ONLY user-scoped top-level `mcpServers` — never workspace/project `.mcp.json` or
//   `projects[*].mcpServers` (the agent can write workspace files), and never hooks, permissions,
//   memory, skills, or rules.
// - Never allow any user server to collide with or impersonate our trusted "oryxa" hub server
//   (rejects "oryxa" and any "oryxa_*"/"oryxa-*" normalized prefix).
// - Force per-call human approval via Claude `settings.permissions.ask` wildcard rules, and strip
//   any per-tool allow policies or `alwaysLoad` flags.
// - Never log secret env/header values, and fail soft (empty) on missing/corrupt/oversized files.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  McpHttpServerConfig,
  McpSSEServerConfig,
  McpStdioServerConfig,
} from "@anthropic-ai/claude-agent-sdk";

/** Hard cap on config file size read from disk so a corrupt or hostile file cannot exhaust memory. */
export const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
/** Maximum number of user MCP servers forwarded to any single session. */
export const MAX_USER_MCP_SERVERS = 64;

export type UserClaudeMcpServer = McpStdioServerConfig | McpHttpServerConfig | McpSSEServerConfig;

const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * True when a server name is invalid or could collide with / match rules for our trusted `oryxa`
 * hub server.
 */
export function isReservedServerName(name: string): boolean {
  if (!name || name.length > 128 || name.trim() !== name) return true;
  if (hasControlChars(name) || PROTOTYPE_KEYS.has(name)) return true;
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "_");
  return normalized === "oryxa" || normalized.startsWith("oryxa_");
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 4_096) return false;
  if (hasControlChars(value)) return false;
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
}

function stringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const entries: [string, string][] = [];
  for (const [k, v] of Object.entries(value)) {
    if (!k || PROTOTYPE_KEYS.has(k) || hasControlChars(k)) continue;
    if (typeof v !== "string") continue;
    entries.push([k, v]);
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length === value.length ? items : undefined;
}

function positiveNumber(value: unknown, min = 0): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > min ? value : undefined;
}

/** Reads a regular UTF-8 file up to `MAX_CONFIG_BYTES` without TOCTOU races; returns null on error. */
function readBoundedText(filePath: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_CONFIG_BYTES) return null;
    const buf = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const n = readSync(fd, buf, offset, stat.size - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    return buf
      .subarray(0, offset)
      .toString("utf8")
      .replace(/^\uFEFF/, "");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors on read-only descriptors.
      }
    }
  }
}

/** User-scoped Claude Code config file path (never project `.mcp.json`). */
export function claudeUserConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? join(dir, ".claude.json") : join(home, ".claude.json");
}

/**
 * Reads ONLY top-level user-scoped `mcpServers` from Claude Code's config file.
 * Ignores `projects[*].mcpServers`, skips disabled/invalid/"oryxa" entries, and strips any
 * per-tool allow policies or `alwaysLoad` flags.
 */
export function readClaudeUserMcp(
  configFile: string = claudeUserConfigPath(),
): Record<string, UserClaudeMcpServer> {
  const raw = readBoundedText(configFile);
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) return {};

  const out: Record<string, UserClaudeMcpServer> = {};
  let count = 0;
  for (const [name, entry] of Object.entries(parsed.mcpServers)) {
    if (count >= MAX_USER_MCP_SERVERS) break;
    if (isReservedServerName(name) || !isRecord(entry)) continue;
    if (entry.disabled === true || entry.enabled === false) continue;

    const kind = entry.type;
    const timeout = positiveNumber(entry.timeout, 999);

    if (kind === undefined || kind === "stdio") {
      if (
        typeof entry.command !== "string" ||
        !entry.command.trim() ||
        hasControlChars(entry.command)
      ) {
        continue;
      }
      const args = entry.args === undefined ? undefined : stringArray(entry.args);
      if (entry.args !== undefined && !args) continue;
      const env = stringMap(entry.env);
      out[name] = {
        type: "stdio",
        command: entry.command,
        ...(args && { args }),
        ...(env && { env }),
        ...(timeout && { timeout }),
      };
      count++;
      continue;
    }

    if (kind === "http" || kind === "sse") {
      if (!isHttpUrl(entry.url)) continue;
      const headers = stringMap(entry.headers);
      out[name] = {
        type: kind,
        url: entry.url,
        ...(headers && { headers }),
        ...(timeout && { timeout }),
      };
      count++;
    }
  }
  return out;
}

/**
 * Generates Claude Code `settings.permissions.ask` wildcard rules for every loaded user MCP server
 * so `canUseTool` is always invoked (even for tools annotated `readOnlyHint: true`).
 */
export function claudeUserMcpAskRules(servers: Record<string, unknown>): string[] {
  const rules = new Set<string>();
  for (const name of Object.keys(servers)) {
    if (isReservedServerName(name)) continue;
    rules.add(`mcp__${name}__*`);
    // Claude Code replaces characters outside `[a-zA-Z0-9_-]` with `_` in MCP tool names.
    const normalized = name.replace(/[^a-zA-Z0-9_-]/g, "_");
    if (normalized !== name) rules.add(`mcp__${normalized}__*`);
  }
  return [...rules];
}
