// Reads the MCP servers that the person set up for all of their work in one of their AI apps
// (their-servers.ts): from a file of settings as Claude Code, Claude Desktop and Cursor write it, and
// from what Codex prints of its own.
//
// - Only those for all of their projects: top-level `mcpServers`, never a project's `.mcp.json` or
//   `projects[*].mcpServers`, as the agent can write files in a project, and never hooks,
//   permissions, memory, skills or rules.
// - No server may collide with or impersonate our trusted "oryxa" hub server
//   (rejects "oryxa" and any "oryxa_*"/"oryxa-*" normalized prefix).
// - Strip any per-tool allow policies or `alwaysLoad` flags: what runs without a question is for the
//   person to say in this app (own-tools.ts).
// - Never log secret env/header values, and fail soft (empty) on missing/corrupt/oversized files.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  McpHttpServerConfig,
  McpSSEServerConfig,
  McpStdioServerConfig,
} from "@anthropic-ai/claude-agent-sdk";

/** Hard cap on config file size read from disk so a corrupt or hostile file cannot exhaust memory. */
export const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
/** Of more than these, the rest is not there. */
export const MAX_USER_MCP_SERVERS = 64;

/** One as its settings have it. */
export type OwnServer =
  (McpStdioServerConfig & { cwd?: string }) | McpHttpServerConfig | McpSSEServerConfig;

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

/** Where Claude Code keeps them, for all of their projects. */
export function claudeUserConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? join(dir, ".claude.json") : join(home, ".claude.json");
}

function kindOf({ type, url }: Record<string, unknown>): unknown {
  // `http` by the names that Codex and others have for it.
  if (typeof type === "string" && /^streamable[-_]?http$/i.test(type)) return "http";
  if (type !== undefined || typeof url !== "string") return type ?? "stdio";
  // Cursor leaves it out.
  // ponytail: one of the older kind is known by its usual address only, and not tried as both.
  return /\/sse\/?$/.test(url) ? "sse" : "http";
}

/** One server's settings, or nothing where it is switched off or this app can't use it. */
function serverOf(entry: unknown): OwnServer | undefined {
  if (!isRecord(entry) || entry.disabled === true || entry.enabled === false) return undefined;
  const timeout = positiveNumber(entry.timeout, 999);
  const kind = kindOf(entry);
  if (kind === "stdio") {
    const { command, cwd } = entry;
    if (typeof command !== "string" || !command.trim() || hasControlChars(command))
      return undefined;
    const args = entry.args === undefined ? undefined : stringArray(entry.args);
    // ponytail: one with its keys in a file of their own is left out, until somebody has one.
    if ((entry.args !== undefined && !args) || entry.envFile) return undefined;
    const env = stringMap(entry.env);
    return {
      ...{ type: "stdio", command },
      ...(args && { args }),
      ...(env && { env }),
      ...(typeof cwd === "string" && isAbsolute(cwd) && !hasControlChars(cwd) && { cwd }),
      ...(timeout && { timeout }),
    };
  }
  // One whose key a command makes is left out: this app runs no such command.
  if ((kind !== "http" && kind !== "sse") || !isHttpUrl(entry.url) || entry.headersHelper)
    return undefined;
  const headers = stringMap(entry.headers);
  return {
    ...{ type: kind, url: entry.url },
    ...(headers && { headers }),
    ...(timeout && { timeout }),
  };
}

function serversOf(entries: Iterable<[name: string, entry: unknown]>): Record<string, OwnServer> {
  const out: Record<string, OwnServer> = {};
  let count = 0;
  for (const [name, entry] of entries) {
    if (count >= MAX_USER_MCP_SERVERS) break;
    const server = isReservedServerName(name) ? undefined : serverOf(entry);
    if (!server) continue;
    out[name] = server;
    count++;
  }
  return out;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Those in an app's file of settings: only top-level `mcpServers`. */
export function readUserMcp(configFile: string): Record<string, OwnServer> {
  const config = parsed(readBoundedText(configFile) ?? "");
  if (!isRecord(config) || !isRecord(config.mcpServers)) return {};
  return serversOf(Object.entries(config.mcpServers));
}

/**
 * Those in what `codex mcp list --json` prints. Where it takes a value from its shell, the value names it
 * as the other apps do (own-servers.ts fills it in). Throws where that is no list.
 * ponytail: it does not print which tools of one are switched off in Codex, so they can be used here.
 */
export function codexServers(printed: string): Record<string, OwnServer> {
  const all = parsed(printed);
  if (!Array.isArray(all)) throw new Error("no list");
  return serversOf(
    all.filter(isRecord).map(({ name, enabled, transport, tool_timeout_sec: seconds }) => {
      const it = isRecord(transport) ? transport : {};
      const named = (Array.isArray(it.env_vars) ? it.env_vars : [])
        .map((one) => (isRecord(one) && one.source !== "remote" ? one.name : one))
        .filter((one) => typeof one === "string");
      const fromShell = Object.entries(stringMap(it.env_http_headers) ?? {});
      const token = it.bearer_token_env_var;
      return [
        typeof name === "string" ? name : "",
        {
          ...it,
          enabled,
          timeout: typeof seconds === "number" ? seconds * 1_000 : undefined,
          env: {
            // Codex starts it without those that are not set, as it dials without such a header.
            ...Object.fromEntries(named.map((one) => [one, `\${${one}:-}`])),
            ...stringMap(it.env),
          },
          headers: {
            ...stringMap(it.http_headers),
            ...Object.fromEntries(fromShell.map(([header, one]) => [header, `\${${one}:-}`])),
            ...(typeof token === "string" && { Authorization: `Bearer \${${token}}` }),
          },
          headersHelper: it.http_headers_helper,
        },
      ];
    }),
  );
}
