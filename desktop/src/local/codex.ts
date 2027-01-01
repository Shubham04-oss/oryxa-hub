// Codex, through the person's own installed, signed-in Codex and its app server, which speaks JSON
// lines (`codex app-server`). The wire shapes match `codex-rs/app-server-protocol` v2.
import { type ChildProcess, spawn } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  ANSWERING_MS,
  ASKING_MS,
  changedTo,
  find,
  instructions,
  isOld,
  namesSecret,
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
  Driver,
  End,
  MacPrompt,
  MacStatus,
  Model,
  Opening,
  Pick,
  Picture,
  PlanPart,
  PlanUse,
  Question,
  SmallAsk,
  TurnEvent,
} from "./driver.ts";

/** The oldest one these walls were tried on. */
export const oldest = "0.170.0";

type RequestId = number | string;

type Item = { id: string } & (
  | { type: "agentMessage"; text: string; questions?: Asked[] | null }
  | { type: "plan"; text: string }
  | { type: "contextCompaction" }
  | { type: "commandExecution"; command: string; status: string }
  | { type: "fileChange"; changes: Changed[]; status: string }
  | { type: "webSearch"; query: string; action?: { type: string; url?: string | null } | null }
  | { type: "other" }
);
type Changed = {
  path: string;
  kind: { type: string; move_path?: string | null };
  /** What changes in it, or the whole of a new one. */
  diff?: string;
};
type Asked = { title: string; options: string[] | null };
type Limit = {
  usedPercent: number;
  resetsAt: number | null;
  windowDurationMins?: number | null;
} | null;
type Limits = {
  limitId?: string | null;
  limitName?: string | null;
  primary?: Limit;
  secondary?: Limit;
};
/** One of `model/list`. */
export type Row = {
  id: string;
  model?: string;
  displayName?: string;
  hidden?: boolean;
  isDefault?: boolean;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  defaultReasoningEffort?: string;
};

type FileSystemSpecialPath =
  | { kind: "root" }
  | { kind: "minimal" }
  | { kind: "project_roots"; subpath?: string | null }
  | { kind: "tmpdir" }
  | { kind: "slash_tmp" }
  | { kind: "unknown"; path: string; subpath?: string | null };

type FileSystemPath =
  | { type: "path"; path: string }
  | { type: "glob_pattern"; pattern: string }
  | { type: "special"; value: FileSystemSpecialPath };

type FileSystemSandboxEntry = {
  path: FileSystemPath;
  access: "read" | "write" | "deny";
};

type AdditionalFileSystemPermissions = {
  read?: string[] | null;
  write?: string[] | null;
  globScanMaxDepth?: number | null;
  entries?: FileSystemSandboxEntry[] | null;
};

type AdditionalNetworkPermissions = {
  enabled?: boolean | null;
};

export type RequestPermissionProfile = {
  network?: AdditionalNetworkPermissions | null;
  fileSystem?: AdditionalFileSystemPermissions | null;
};

type UserInputQuestion = {
  id?: unknown;
  header?: unknown;
  question?: unknown;
  isOther?: unknown;
  isSecret?: unknown;
  options?: unknown;
};

type HookRunSummary = {
  status?: string;
  statusMessage?: string | null;
  entries?: { kind?: string; text?: string }[];
};

type Note = {
  threadId?: string | null;
  turnId?: string | null;
  itemId?: string;
  requestId?: RequestId;
  delta?: string;
  item?: Item;
  changes?: Changed[];
  kind?: string;
  command?: string | null;
  cwd?: string | null;
  reason?: string | null;
  grantRoot?: string | null;
  networkApprovalContext?: { host?: string; protocol?: string } | null;
  additionalPermissions?: RequestPermissionProfile | null;
  permissions?: RequestPermissionProfile | null;
  questions?: UserInputQuestion[];
  isBlocking?: boolean;
  serverName?: string;
  mode?: string;
  message?: string;
  requestedSchema?: unknown;
  url?: string;
  elicitationId?: string;
  _meta?: unknown;
  title?: string;
  description?: string;
  /** One of the hub's tools, and what Codex would give it. */
  tool?: string;
  arguments?: unknown;
  willRetry?: boolean;
  error?: { message?: string; codexErrorInfo?: unknown } | null;
  fromModel?: string;
  toModel?: string;
  plan?: { step?: unknown; status?: unknown }[];
  rateLimits?: { primary?: Limit; secondary?: Limit } | null;
  run?: HookRunSummary | null;
  turn?: { id: string; status: string; error: { codexErrorInfo?: unknown } | null };
};
type Message = {
  id?: RequestId;
  method?: string;
  params?: Note;
  result?: unknown;
  error?: unknown;
};

/** Distinct key for a JSON-RPC request id so numeric `1` and string `"1"` never collide. */
const requestKey = (id: RequestId) => `${typeof id}:${id}`;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Extracts the camelCase `CodexErrorInfo` variant name from either a string or a tagged object. */
export function errorCodeOf(info: unknown): string | undefined {
  if (typeof info === "string" && info) return info;
  if (isPlainObject(info)) {
    const keys = Object.keys(info);
    if (keys.length === 1) return keys[0];
  }
  return undefined;
}

const LIMIT_ERRORS = new Set([
  "usageLimitExceeded",
  "sessionBudgetExceeded",
  "apiKeySpendLimitExceeded",
  "projectSpendLimitExceeded",
  "organizationSpendLimitExceeded",
  "gatewaySpendLimitExceeded",
  "rateLimitExceeded",
]);

const FAILURE_REASONS: Record<string, string> = {
  contextWindowExceeded: "prompt_too_long",
  sandboxError: "sandbox_required_unavailable",
  serverOverloaded: "server_overloaded",
  policyCapacityUnavailable: "server_overloaded",
  flexUnavailable: "server_overloaded",
  inferenceHookDenied: "hook_stopped",
  tooManyDenials: "too_many_denials",
  httpConnectionFailed: "connection_failed",
  responseStreamConnectionFailed: "connection_failed",
  responseStreamDisconnected: "connection_failed",
  responseTooManyFailedAttempts: "connection_failed",
};

/** Where a folder really is, or nowhere. */
const realOf = (folder: string) => {
  try {
    return [realpathSync(folder)];
  } catch {
    return [];
  }
};

/**
 * Folders outside the workspace that hold the person's own programs, so the agent can run them. In
 * their home only the folder of programs itself, since a tool may keep its logins beside it.
 * ponytail: a tool in the home folder that needs more than its program, such as npm under nvm,
 * asks to leave the sandbox. Add its folder here if that comes up.
 */
export function programs(path: string, home: string, real = realOf): string[] {
  const folders = path.split(delimiter).map((entry) => {
    const folder = resolve(entry);
    const alone = folder.startsWith(`${home}/`) || basename(folder) !== "bin" || folder === "/bin";
    return alone ? folder : dirname(folder);
  });
  // By their real places: a link could lead to the home folder, and the sandbox takes none.
  const places = [...new Set(folders.flatMap(real))]
    // Never one that holds their home folder, or is it.
    .filter((folder) => relative(folder, home).startsWith(".."));
  return places.filter((folder) => !places.some((other) => folder.startsWith(`${other}/`)));
}

/** What of Codex's own would bring in tools, or words that nobody here wrote. */
const OFF = ["apps", "browser_use", "computer_use", "hooks", "memories", "plugins"];

/** What Codex is allowed. The workspace is open to it; everything else needs a yes. */
export function config(folder: string, readable: readonly string[]): string {
  // A JSON string is a TOML one too.
  const q = (text: string) => JSON.stringify(text);
  return `# Written by the Oryxa app each time it starts Codex.
# The agent can write AGENTS.md in the workspace, and would then instruct itself.
project_doc_max_bytes = 0
# From OpenAI's index. A live page's address could carry the workspace's contents out.
web_search = "cached"
# Not its usual workspace mode, which reads the whole disk. No network either.
default_permissions = "oryxa"

[permissions.oryxa.filesystem]
":minimal" = "read"
${readable.map((path) => `${q(path)} = "read"\n`).join("")}
[permissions.oryxa.filesystem.":workspace_roots"]
"." = "write"

[projects.${q(folder)}]
trust_level = "untrusted"

[features]
${OFF.map((feature) => `${feature} = false\n`).join("")}`;
}

/** Without its own shell and pictures of files, so that it takes up the hub's tools instead. */
const inCloud = ["-c", "features.shell_tool=false", "-c", "features.view_image=false"];
/**
 * Nor anything else, and none of its notes, which are longer than the question: for one that has all it needs.
 * Said here, as `config` may not be written yet. What is left of its tools has nothing to work on without an
 * environment.
 */
const noTools = [
  ...inCloud,
  ...[
    'web_search="disabled"',
    "project_doc_max_bytes=0",
    // Agents of its own would go on the person's plan too.
    "agents.enabled=false",
    "tools.experimental_request_user_input.enabled=false",
    "skills.include_instructions=false",
    "include_permissions_instructions=false",
    "include_environment_context=false",
    ...[...OFF, "goals", "sleep_tool"].map((feature) => `features.${feature}=false`),
  ].flatMap((one) => ["-c", one]),
];

/** Only a login in a file can be shared by a link. */
const inFile = ["-c", 'cli_auth_credentials_store="file"'];

/**
 * Makes Codex a folder of ours, so nothing of the person's own setup is loaded: no servers, hooks,
 * rules or instructions. Only their login is shared, by a link we never read. The lock is shared
 * too, so that two Codexes don't renew one login at once.
 */
function settle(home: string, own: string) {
  mkdirSync(own, { recursive: true, mode: 0o700 });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const name of ["auth.json", "auth.lock"]) {
    const [link, theirs] = [join(home, name), join(own, name)];
    // Left alone when right: a conversation may be using it.
    if (
      lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() &&
      readlinkSync(link) === theirs
    )
      continue;
    rmSync(link, { force: true });
    symlinkSync(theirs, link);
  }
}

/**
 * The command itself, out of the shell call Codex wraps it in; whole when it isn't just that. Only out
 * of the system's own shells: the agent can write a program called bash, which would do as it likes.
 */
export function bare(command: string): string {
  const [, plain, quoted] =
    /^\/bin\/(?:ba|z)?sh -l?c (?:'([^']*)'|"((?:[^"\\]|\\.)*)")$/s.exec(command) ?? [];
  return plain ?? quoted?.replace(/\\(["\\$`])/g, "$1") ?? command;
}

const changeOf = ({ path, kind }: Changed, folder: string) =>
  `${{ add: "Write", delete: "Delete" }[kind.type] ?? "Edit"} ${place(path, folder)}${kind.move_path ? `, and move it to ${place(kind.move_path, folder)}` : ""}`;

const ACCESS_LABEL: Record<string, string> = { read: "Read", write: "Write", deny: "Deny" };

/** True when a path or glob covers the whole filesystem or the user's home folder. */
function isBroadPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed === "/" || trimmed === "~" || trimmed === "~/" || /^\/\*+$/.test(trimmed))
    return true;
  if (/^\*+(\/\*+)*$/.test(trimmed)) return true;
  const normalized = resolve(trimmed);
  if (normalized === "/") return true;
  try {
    const home = realpathSync(homedir());
    if (normalized === home || normalized === resolve(homedir())) return true;
  } catch {
    if (normalized === resolve(homedir())) return true;
  }
  return false;
}

/** True when a `RequestPermissionProfile` actually requests at least one permission field. */
function hasRequestedPermissions(profile: unknown): boolean {
  if (!isPlainObject(profile)) return false;
  for (const [key, val] of Object.entries(profile)) {
    if (val == null) continue;
    if (key === "network") {
      if (isPlainObject(val) && val.enabled === true) return true;
      if (!isPlainObject(val)) return true;
      continue;
    }
    if (key === "fileSystem") {
      if (!isPlainObject(val)) return true;
      const fs = val as AdditionalFileSystemPermissions;
      if (
        (Array.isArray(fs.entries) && fs.entries.length > 0) ||
        (Array.isArray(fs.read) && fs.read.length > 0) ||
        (Array.isArray(fs.write) && fs.write.length > 0) ||
        (fs.entries != null && !Array.isArray(fs.entries)) ||
        (fs.read != null && !Array.isArray(fs.read)) ||
        (fs.write != null && !Array.isArray(fs.write))
      ) {
        return true;
      }
      continue;
    }
    // Any unknown non-nullish top-level permission key counts as a request so callers fail closed.
    return true;
  }
  return false;
}

/** Formats a validated `FileSystemSandboxEntry` for human review, or undefined if unrecognized. */
function describeFsEntry(
  raw: unknown,
  folder: string,
): { line: string; entry: FileSystemSandboxEntry; grantsBroad: boolean } | undefined {
  if (!isPlainObject(raw)) return undefined;
  const access = raw.access;
  if (access !== "read" && access !== "write" && access !== "deny") return undefined;
  const label = ACCESS_LABEL[access];
  const path = raw.path;
  if (!isPlainObject(path) || typeof path.type !== "string") return undefined;
  if (path.type === "path" && typeof path.path === "string" && path.path.trim()) {
    const normalized = resolve(path.path.trim());
    return {
      line: `${label}: ${place(normalized, folder)}`,
      entry: { path: { type: "path", path: path.path }, access },
      grantsBroad: access !== "deny" && isBroadPath(normalized),
    };
  }
  if (path.type === "glob_pattern" && typeof path.pattern === "string" && path.pattern.trim()) {
    const pattern = path.pattern.trim();
    const broadGlob =
      access !== "deny" &&
      (isBroadPath(pattern) ||
        /^\/+\*\*/.test(pattern) ||
        /^~\/\*+/.test(pattern) ||
        pattern.includes("/../") ||
        pattern.startsWith("../"));
    return {
      line: `${label} (pattern): ${pattern}`,
      entry: { path: { type: "glob_pattern", pattern: path.pattern }, access },
      grantsBroad: broadGlob,
    };
  }
  if (path.type === "special" && isPlainObject(path.value) && typeof path.value.kind === "string") {
    const val = path.value;
    switch (val.kind) {
      case "root":
        return {
          line: `${label}: whole filesystem (/)`,
          entry: { path: { type: "special", value: { kind: "root" } }, access },
          grantsBroad: access !== "deny",
        };
      case "minimal":
        return {
          line: `${label}: minimal system paths`,
          entry: { path: { type: "special", value: { kind: "minimal" } }, access },
          grantsBroad: false,
        };
      case "project_roots": {
        const rawSub = typeof val.subpath === "string" ? val.subpath.trim() : "";
        // Refuse absolute or escaping subpaths (e.g. "/", "../../etc") that would leave workspace.
        if (
          rawSub &&
          (isAbsolute(rawSub) ||
            rawSub.startsWith("/") ||
            rawSub.startsWith("\\") ||
            rawSub.split(/[\\/]/).includes(".."))
        ) {
          return undefined;
        }
        const subpath = rawSub || undefined;
        return {
          line: `${label}: workspace${subpath ? `/${subpath}` : ""}`,
          entry: {
            path: {
              type: "special",
              value: { kind: "project_roots", ...(subpath !== undefined && { subpath }) },
            },
            access,
          },
          grantsBroad: false,
        };
      }
      case "tmpdir":
        return {
          line: `${label}: temporary folder ($TMPDIR)`,
          entry: { path: { type: "special", value: { kind: "tmpdir" } }, access },
          grantsBroad: false,
        };
      case "slash_tmp":
        return {
          line: `${label}: /tmp`,
          entry: { path: { type: "special", value: { kind: "slash_tmp" } }, access },
          grantsBroad: false,
        };
      default:
        // Never silently grant an unknown special path we cannot explain to the person.
        return undefined;
    }
  }
  return undefined;
}

/** Why a sheet is up. Codex's own words come last: only they may be cut, never where it goes or runs. */
const reasonOf = (words: string | null | undefined, ...facts: string[]) => {
  const own = words ? stripAnsi(words).trim().slice(0, 500) : "";
  const reason = [...facts, own].filter(Boolean).join("\n");
  return reason ? { reason } : {};
};

/**
 * Validates an `item/permissions/requestApproval` payload and produces both the exact trusted
 * Electron sheet `Question` and the exact narrowed `GrantedPermissionProfile` to return on approval.
 * Fails closed (`undefined`) whenever requested permissions are empty or contain uninspectable items.
 */
export function permissionsRequestOf(
  params: {
    permissions?: RequestPermissionProfile | null;
    reason?: string | null;
    cwd?: string | null;
  },
  folder: string,
): { question: Question; granted: RequestPermissionProfile } | undefined {
  const perms = params.permissions;
  if (!isPlainObject(perms)) return undefined;

  const lines: string[] = [];
  const granted: RequestPermissionProfile = {};
  let hasNetwork = false;
  let hasFs = false;
  let grantsBroad = false;

  if (perms.network != null) {
    if (!isPlainObject(perms.network)) return undefined;
    if (perms.network.enabled === true) {
      hasNetwork = true;
      granted.network = { enabled: true };
      lines.push("Network access: enabled");
    }
  }

  if (perms.fileSystem != null) {
    if (!isPlainObject(perms.fileSystem)) return undefined;
    const fs = perms.fileSystem;
    const depth =
      typeof fs.globScanMaxDepth === "number" &&
      Number.isInteger(fs.globScanMaxDepth) &&
      fs.globScanMaxDepth > 0
        ? fs.globScanMaxDepth
        : undefined;

    if (fs.entries != null) {
      if (!Array.isArray(fs.entries)) return undefined;
      const validEntries: FileSystemSandboxEntry[] = [];
      for (const rawEntry of fs.entries) {
        const described = describeFsEntry(rawEntry, folder);
        if (!described) return undefined;
        lines.push(described.line);
        validEntries.push(described.entry);
        if (described.grantsBroad) grantsBroad = true;
      }
      if (validEntries.length > 0) {
        hasFs = true;
        granted.fileSystem = {
          entries: validEntries,
          ...(depth !== undefined && { globScanMaxDepth: depth }),
        };
      }
    } else {
      const readPaths: string[] = [];
      const writePaths: string[] = [];
      if (fs.read != null) {
        if (!Array.isArray(fs.read)) return undefined;
        for (const p of fs.read) {
          if (typeof p !== "string" || !p.trim()) return undefined;
          const normalized = resolve(p.trim());
          readPaths.push(p);
          lines.push(`Read: ${place(normalized, folder)}`);
          if (isBroadPath(normalized)) grantsBroad = true;
        }
      }
      if (fs.write != null) {
        if (!Array.isArray(fs.write)) return undefined;
        for (const p of fs.write) {
          if (typeof p !== "string" || !p.trim()) return undefined;
          const normalized = resolve(p.trim());
          writePaths.push(p);
          lines.push(`Write: ${place(normalized, folder)}`);
          if (isBroadPath(normalized)) grantsBroad = true;
        }
      }
      if (readPaths.length > 0 || writePaths.length > 0) {
        hasFs = true;
        granted.fileSystem = {
          ...(readPaths.length > 0 && { read: readPaths }),
          ...(writePaths.length > 0 && { write: writePaths }),
          ...(depth !== undefined && { globScanMaxDepth: depth }),
        };
      }
    }
  }

  if (lines.length === 0) return undefined;

  const what =
    hasNetwork && hasFs
      ? "Allow extra network and file access for this reply?"
      : hasNetwork
        ? "Allow network access for this reply?"
        : "Allow extra file access for this reply?";
  const where = params.cwd && params.cwd !== folder ? `Folder: ${place(params.cwd, folder)}` : "";

  return {
    granted,
    question: {
      what,
      detail: lines.join("\n"),
      lasts: "once",
      tool: "Permissions",
      ...reasonOf(params.reason, where),
      ...(grantsBroad && {
        defaultToNo: true,
        suppressAlwaysAllow: true,
        warning: "Requests broad access across your Mac or home folder.",
      }),
    },
  };
}

/** An item as the calls it shows: a change of three files is three. */
export function callsOf(item: Item, folder: string): Call[] {
  const { id } = item;
  if (item.type === "commandExecution") return [{ id, kind: "command", text: bare(item.command) }];
  if (item.type === "fileChange")
    return item.changes.map((change, n) => ({
      id: `${id} ${n}`,
      kind: "write",
      text: changeOf(change, folder),
    }));
  if (item.type === "webSearch")
    return [
      item.action?.url
        ? { id, kind: "page", text: `Read ${item.action.url}` }
        : { id, kind: "web", text: `Search the web for ${item.query}` },
    ];
  return [];
}

const outcomes: Record<string, "failed" | "refused"> = { failed: "failed", declined: "refused" };

/** Formats a multi-question `requestUserInput` card as plain-text fallback for Inbox / chat. */
function questionsInWords(
  questions: readonly { question: string; options: readonly { label: string }[] }[],
): string {
  return questions
    .map(({ question, options }) =>
      options.length
        ? `${question}\n${options.map(({ label }) => `- ${label}`).join("\n")}`
        : question,
    )
    .join("\n\n")
    .slice(0, 40_000);
}

/** Turns Codex's messages into events, all but the end of a turn. */
export function reader(folder: string) {
  let saying: string | undefined;
  let retries = 0;
  let retrying = false;
  const text = (id: string, said: string): TurnEvent[] => {
    // Clear any "Retrying…" banner once output resumes.
    const cleared: TurnEvent[] = retrying ? [{ type: "status", status: { kind: "clear" } }] : [];
    retrying = false;
    // Each stretch of text between tool calls is its own paragraph.
    const apart: TurnEvent[] = saying && saying !== id ? [{ type: "text", text: "\n\n" }] : [];
    saying = id;
    return [...cleared, ...apart, { type: "text", text: said }];
  };
  return (method: string, params: Note): TurnEvent[] => {
    const { itemId, delta, item } = params;
    if (method === "turn/started") {
      saying = undefined;
      retries = 0;
      retrying = false;
      return [];
    }
    if ((method === "item/agentMessage/delta" || method === "item/plan/delta") && itemId && delta)
      return text(itemId, delta);
    if (method === "thread/compacted") return [{ type: "status", status: { kind: "clear" } }];
    if (method === "error") {
      if (params.willRetry) {
        retries = Math.min(retries + 1, 100);
        retrying = true;
        return [
          {
            type: "status",
            status: { kind: "retrying", attempt: retries, maxRetries: Math.max(retries, 5) },
          },
        ];
      }
      retrying = false;
      const msg =
        typeof params.error?.message === "string"
          ? stripAnsi(params.error.message).trim().slice(0, 2_000)
          : "";
      return msg
        ? [{ type: "status", status: { kind: "notice", level: "warning", text: msg } }]
        : [];
    }
    if (method === "model/rerouted") {
      const to = typeof params.toModel === "string" ? stripAnsi(params.toModel).trim() : "";
      return to
        ? [
            {
              type: "status",
              status: {
                kind: "notice",
                level: "info",
                text: `Switched to ${to}.`.slice(0, 2_000),
              },
            },
          ]
        : [];
    }
    if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
      const tasks = params.plan.slice(0, 50).flatMap((entry, idx) => {
        const step = typeof entry.step === "string" ? stripAnsi(entry.step).trim() : "";
        if (!step) return [];
        const status =
          entry.status === "inProgress"
            ? "running"
            : entry.status === "completed"
              ? "completed"
              : "pending";
        return [{ id: `plan_${idx}`, description: step.slice(0, 500), status }];
      });
      return [
        { type: "status", status: tasks.length > 0 ? { kind: "tasks", tasks } : { kind: "clear" } },
      ];
    }
    if (method === "warning" || method === "guardianWarning") {
      const msg =
        typeof params.message === "string" ? stripAnsi(params.message).trim().slice(0, 2_000) : "";
      return msg
        ? [{ type: "status", status: { kind: "notice", level: "warning", text: msg } }]
        : [];
    }
    if (method === "hook/completed" && params.run) {
      const { status, statusMessage, entries } = params.run;
      if (status !== "blocked" && status !== "stopped" && status !== "failed") return [];
      const fromEntries = (entries ?? [])
        .filter((e) => e.kind === "stop" || e.kind === "error" || e.kind === "warning")
        .map((e) => (typeof e.text === "string" ? e.text.trim() : ""))
        .filter(Boolean)
        .join("\n");
      const msg = stripAnsi(fromEntries || statusMessage || "")
        .trim()
        .slice(0, 2_000);
      return msg
        ? [{ type: "status", status: { kind: "notice", level: "warning", text: msg } }]
        : [];
    }
    if (method === "modelProvider/authRecoveryStarted") {
      return [
        {
          type: "status",
          status: { kind: "notice", level: "info", text: "Renewing Codex sign-in…" },
        },
      ];
    }
    if (method === "modelProvider/authRecoveryCompleted") {
      return [{ type: "status", status: { kind: "clear" } }];
    }
    if (!item) return [];
    if (item.type === "contextCompaction") {
      if (method === "item/started") return [{ type: "status", status: { kind: "compacting" } }];
      if (method === "item/completed") return [{ type: "status", status: { kind: "clear" } }];
      return [];
    }
    const calls = callsOf(item, folder);
    // What a search looked for is known only once it is over.
    const late = item.type === "webSearch";
    if (method === "item/started" && !late)
      return calls.map((call) => ({ type: "call" as const, call }));
    if (method !== "item/completed") return [];
    // Some messages come whole. A question to the person is shown as one, not as text.
    if (item.type === "agentMessage")
      return item.questions || saying === item.id || !item.text ? [] : text(item.id, item.text);
    if (item.type === "plan")
      return saying === item.id || !item.text ? [] : text(item.id, item.text);
    const outcome = ("status" in item && outcomes[item.status]) || ("done" as const);
    return calls.flatMap((call) => [
      ...(late ? [{ type: "call" as const, call }] : []),
      { type: "called" as const, id: call.id, outcome },
    ]);
  };
}

/** Codex's app server: calls to it, and what it says. */
function connect(
  child: ChildProcess,
  hear: (message: Message & { method: string }) => void,
  gone: () => void,
) {
  const waiting = new Map<number, { done: (result: unknown) => void; failed: () => void }>();
  let calls = 0;
  const write = (message: object) => child.stdin?.write(`${JSON.stringify(message)}\n`);
  const over = () => {
    for (const { failed } of waiting.values()) failed();
    waiting.clear();
    gone();
  };
  child.on("error", over);
  child.on("exit", over);
  // Writing to one that just died: its exit says so.
  child.stdin?.on("error", () => undefined);
  if (child.stdout)
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: Message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const { id, method, error, result } = message;
      if (method) return hear({ ...message, method });
      if (typeof id !== "number") return;
      const call = waiting.get(id);
      waiting.delete(id);
      if (error) call?.failed();
      else call?.done(result);
    });
  return {
    write,
    call: (method: string, params: object) =>
      new Promise<unknown>((done, failed) => {
        waiting.set(++calls, { done, failed: () => failed(new Error(`${method} failed`)) });
        write({ id: calls, method, params });
      }),
  };
}

type Asks = ReturnType<typeof connect>["call"];

/** Codex takes nothing else before this. */
async function greet({ call, write }: ReturnType<typeof connect>) {
  const clientInfo = { name: "oryxa_hub", title: "Oryxa Hub", version: "1" };
  const capabilities = { experimentalApi: true, requestAttestation: false };
  await call("initialize", { clientInfo, capabilities });
  write({ method: "initialized" });
}

/** All its models, its default first, but for those that it doesn't show in its own list. */
async function rowsOf(call: Asks): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null | undefined;
  do {
    const page = (await call("model/list", { cursor })) as {
      data: Row[];
      nextCursor?: string | null;
    };
    rows.push(...page.data.filter(({ hidden }) => !hidden));
    cursor = page.nextCursor;
  } while (cursor && rows.length < 200);
  return rows.sort((a, b) => Number(b.isDefault ?? false) - Number(a.isDefault ?? false));
}

const modelsIn = (rows: readonly Row[]): Model[] =>
  rows.map(({ id, displayName, supportedReasoningEfforts = [] }) => ({
    id,
    name: displayName || id,
    efforts: supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort),
  }));

/** What is used of the plan, by how long each part of it counts: Codex names neither a session nor a week. */
export function usageIn(answer: unknown): PlanUse | null {
  const { rateLimits, rateLimitsByLimitId } = (answer ?? {}) as {
    rateLimits?: Limits | null;
    rateLimitsByLimitId?: Record<string, Limits> | null;
  };
  const partsOf = (limits?: Limits | null) => {
    const parts: { session?: PlanPart; week?: PlanPart } = {};
    for (const [limit, usual] of [
      [limits?.primary, 300],
      [limits?.secondary, 10_080],
    ] as const) {
      const part = limit && planPart(limit.usedPercent, (limit.resetsAt ?? 0) * 1000);
      if (part) parts[(limit.windowDurationMins ?? usual) > 24 * 60 ? "week" : "session"] = part;
    }
    return parts;
  };
  const { session, week } = partsOf(rateLimits);
  const models = Object.entries(rateLimitsByLimitId ?? {}).flatMap(([id, limits]) => {
    const { week } = partsOf(limits);
    const name = limits.limitName;
    return name && week && id !== rateLimits?.limitId ? [{ name, ...week }] : [];
  });
  if (!session && !week && !models.length) return null;
  return {
    ...(session && { session }),
    ...(week && { week }),
    ...(models.length && { models }),
    at: new Date().toISOString(),
  };
}

/** How long Codex gets to stop by itself before its process is ended. */
const patience = 5_000;

/** What Codex hears in place of a secret: the answer to a question stays in the chat's record. */
export const NO_SECRETS =
  "They did not see this question: what is typed in this chat stays in its record, so no secret goes through it. Tell them to give it in Codex itself, by running `codex` in Terminal, and not to type it here.";

/** `home` is a folder of ours for Codex. Tests replace `spawn` and where the person's own is. */
export function codex(
  home: string,
  start: typeof spawn = spawn,
  // ponytail: someone who moves theirs with CODEX_HOME in their shell looks signed out.
  own = process.env.CODEX_HOME || join(homedir(), ".codex"),
): Driver {
  let found: { codex: string; path: string } | undefined;
  /** When the person's used-up plan comes back, as Codex last said. */
  let usedUpUntil: string | undefined;
  const isUsedUp = () => !!usedUpUntil && Date.parse(usedUpUntil) > Date.now();
  const envOf = (path: string) => ({ ...process.env, PATH: path, CODEX_HOME: home });

  /**
   * Found again at each check, so installing or updating Codex needs no restart. Until then the
   * last one stands: a message may be sent meanwhile. */
  async function check(): Promise<Check> {
    const path = await shellPath(process.env, homedir());
    const app = await find("codex", path);
    if (!app) {
      found = undefined;
      return { status: "not_installed" };
    }
    settle(home, own);
    const ask = (...args: string[]) => run(app, args, { env: envOf(path), timeout: 15_000 });
    const { stdout } = await ask("--version").catch(() => ({ stdout: "" }));
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!version || isOld(version, oldest)) {
      found = undefined;
      return { status: "too_old" };
    }
    found = { codex: app, path };
    // It says so by how it exits.
    const signedIn = await ask(...inFile, "login", "status").then(
      () => true,
      () => false,
    );
    if (!signedIn) return { status: "signed_out" };
    if (isUsedUp()) return { status: "limit", until: usedUpUntil };
    return { status: "ready" };
  }

  type Talk = { ms?: number; flags?: string[]; gone?: () => void } & {
    hear?: Parameters<typeof connect>[1];
  };
  /** Codex with no conversation that is kept. Asked about itself, as most often, it uses nothing of the plan. */
  async function ask<T>(
    question: (call: Asks) => Promise<T>,
    { ms = ASKING_MS, flags = [], hear = () => {}, gone = () => {} }: Talk = {},
  ): Promise<T | undefined> {
    if (!found) await check();
    if (!found) return undefined;
    const child = start(found.codex, ["app-server", ...inFile, ...flags], {
      cwd: home,
      env: envOf(found.path),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const link = connect(child, hear, gone);
    try {
      return await within(
        ms,
        greet(link).then(() => question(link.call)),
      );
    } catch {
      // Too old for the question, signed out, or gone.
      return undefined;
    } finally {
      child.kill();
    }
  }

  async function small({ model, system, text, schema }: SmallAsk): Promise<unknown> {
    if (isUsedUp()) return undefined;
    let said: string | undefined;
    let end: (words?: string) => void = () => {};
    const over = new Promise<string | undefined>((done) => {
      end = done;
    });
    const question = async (call: Asks) => {
      const rows = await rowsOf(call);
      // The newest comes first among those that are no default.
      const row = rows.find(({ id }) => id === model) ?? rows.find(({ id }) => /luna/i.test(id));
      if (!row) return undefined;
      const { thread } = (await call("thread/start", {
        cwd: home,
        ephemeral: true,
        approvalPolicy: "never",
        baseInstructions: system,
        environments: [],
      })) as { thread: { id: string } };
      await call("turn/start", {
        threadId: thread.id,
        model: row.model ?? row.id,
        effort: modelsIn([row])[0]?.efforts.find((one) => one === "low") ?? null,
        outputSchema: schema,
        input: [{ type: "text", text, text_elements: [] }],
      });
      const words = await over;
      return words && JSON.parse(words);
    };
    return ask(question, {
      ms: ANSWERING_MS,
      flags: noTools,
      hear({ method, params: { item, turn } = {} }) {
        if (method === "item/completed" && item?.type === "agentMessage") said = item.text;
        // One request is over. Without words its model called a tool, and would go on as long as it likes.
        if (method === "thread/tokenUsage/updated") end(said);
        if (method === "turn/completed") end(turn?.status === "completed" ? said : undefined);
      },
      gone: () => end(),
    });
  }

  return {
    check,
    small,
    keepsTools: true,
    models: async () => modelsIn((await ask(rowsOf)) ?? []),
    async usage() {
      const used = await ask(async (call) => usageIn(await call("account/rateLimits/read", {})));
      return used ?? null;
    },

    async signIn() {
      if (!found) return;
      // Codex opens the browser and keeps the login itself, through the link, where the person's own
      // Codex finds it too. Five minutes, then it gives up.
      await run(found.codex, [...inFile, "login"], {
        env: envOf(found.path),
        timeout: 5 * 60_000,
      }).catch(() => undefined);
    },

    open({ folder, emit, ask, choose, prompt: askPrompt, tools, cloud }: Opening) {
      // One process for the conversation, started by its first message, as with Claude.
      type Live = ReturnType<typeof connect> & {
        child: ChildProcess;
        ready: Promise<unknown>;
        /** Its models, asked for once, and the one it goes by if that is not its own default. */
        rows?: Promise<Row[]>;
        picked?: string;
      };
      let live: Live | undefined;
      let agent: Agent = { about: "", permission: "ask", paused: false };
      let pick: Pick = {};
      let conversation: string | undefined;
      let turn: string | undefined;
      let busy = false;
      let stopping: NodeJS.Timeout | undefined;
      let closed = false;
      /** Grows when a reply is cut short: the questions it asked no longer want an answer. */
      let cut = 0;
      /** Active local Mac approval sheets so `waiting_on_mac` clears only when the last closes. */
      let localAsks = 0;
      /** The hub's tools at work for this reply. Codex doesn't say when it gives up on one. */
      let calls = new AbortController();
      /** Pending server requests tracked so `serverRequest/resolved` or stop/close can cancel them. */
      const pendingRequests = new Map<string, AbortController>();
      /** Request keys already resolved by the server so we never send a stale JSON-RPC reply. */
      const resolvedByServer = new Set<string>();

      const abortPendingRequests = (clearResolved = false) => {
        for (const controller of pendingRequests.values()) controller.abort();
        pendingRequests.clear();
        if (clearResolved) resolvedByServer.clear();
      };
      const giveUp = () => {
        calls.abort();
        calls = new AbortController();
        abortPendingRequests();
      };

      function tell(event: TurnEvent) {
        if (closed) return;
        if (event.type === "end") {
          busy = false;
          clearTimeout(stopping);
          stopping = undefined;
          turn = undefined;
          giveUp();
          if (event.end !== "done") cut++;
          if (event.end === "limit") usedUpUntil = event.until;
          if (event.end === "done") usedUpUntil = undefined;
        }
        emit(event);
      }

      const emitStatus = (status: MacStatus) => tell({ type: "status", status });

      function askOnMac(question: Question, signal?: AbortSignal): Promise<boolean> {
        if (closed || signal?.aborted) return Promise.resolve(false);
        localAsks++;
        emitStatus(waitingOnMac(question.tool));
        return ask(question, signal).finally(() => {
          localAsks = Math.max(0, localAsks - 1);
          if (localAsks === 0 && busy && !closed) emitStatus({ kind: "clear" });
        });
      }

      /** When the used-up part of the plan comes back, if Codex knows. */
      async function comesBack(): Promise<string | undefined> {
        const late = new Promise((done) => setTimeout(done, patience));
        const answer = await Promise.race([live?.call("account/rateLimits/read", {}), late]).catch(
          () => undefined,
        );
        const limits = (answer as { rateLimits?: Limits } | undefined)?.rateLimits;
        const times = [limits?.primary, limits?.secondary].flatMap((limit) =>
          limit && limit.usedPercent >= 100 && limit.resetsAt ? [limit.resetsAt * 1000] : [],
        );
        return times.length ? new Date(Math.max(...times)).toISOString() : undefined;
      }

      async function ended({ status, error }: NonNullable<Note["turn"]>) {
        if (status === "completed") return tell({ type: "end", end: "done" });
        if (status === "interrupted") return tell({ type: "end", end: "stopped" });
        const code = errorCodeOf(error?.codexErrorInfo);
        const end: End =
          code && LIMIT_ERRORS.has(code)
            ? "limit"
            : code === "unauthorized"
              ? "signed_out"
              : "failed";
        const reason =
          end === "failed" && code && Object.hasOwn(FAILURE_REASONS, code)
            ? FAILURE_REASONS[code]
            : undefined;
        const until = end === "limit" ? await comesBack() : undefined;
        // The next message starts Codex again, with whatever login it has by then.
        if (end === "signed_out") finish();
        tell({ type: "end", end, ...(until && { until }), ...(reason && { reason }) });
      }

      /** Its questions wait for nobody: the answers go back as the person's next message. */
      async function decide(questions: Asked[]) {
        const then = cut;
        const answers = await choose(
          questions.map(({ title, options }) => ({
            question: title,
            options: (options ?? []).map((label) => ({ label, description: "" })),
            many: false,
          })),
        );
        if (closed || cut !== then) return;
        const said = Object.entries(answers ?? {}).map(
          ([question, answer]) => `${question} ${answer}`,
        );
        deliver(said.join("\n") || "I would rather not say. Use your judgement.", []);
      }

      /** What Codex won't do alone. It shows exactly what a yes allows, and everything else is a no. */
      async function may(method: string, params: Note, signal: AbortSignal): Promise<boolean> {
        if (cloud || signal.aborted) return false;
        if (method === "item/commandExecution/requestApproval") {
          const { command, kind, reason, cwd, networkApprovalContext, additionalPermissions } =
            params;
          if (!command || typeof command !== "string" || !command.trim()) return false;
          const human = kind === "humanCommand";
          const writeStdin = kind === "writeStdin";
          const netHost =
            typeof networkApprovalContext?.host === "string" && networkApprovalContext.host.trim()
              ? networkApprovalContext.host.trim()
              : undefined;
          const netProto =
            typeof networkApprovalContext?.protocol === "string" && networkApprovalContext.protocol
              ? networkApprovalContext.protocol
              : "https";
          const what = writeStdin
            ? "Send this input to a running command?"
            : netHost
              ? `Connect to ${netHost} and run this?`
              : human
                ? "Confirm this command? It requires your explicit approval."
                : "Run this? It can reach your whole Mac.";
          const requestsExtra = hasRequestedPermissions(additionalPermissions);
          const extraPerms = requestsExtra
            ? permissionsRequestOf({ permissions: additionalPermissions }, folder)
            : undefined;
          // Fail closed whenever a command requests extra permissions we cannot display in full.
          if (requestsExtra && !extraPerms) return false;
          // Include every requested permission in full in `detail` (never truncated at 500 chars).
          const detail = extraPerms
            ? `${bare(command)}\n\nAdditional permissions requested:\n${extraPerms.question.detail}`
            : bare(command);
          const careful = human || Boolean(extraPerms?.question.defaultToNo);
          const warning = extraPerms?.question.warning;
          return askOnMac(
            {
              what,
              detail,
              lasts: "once",
              tool: "Command",
              ...reasonOf(
                reason,
                netHost ? `Network access: ${netProto}://${netHost}` : "",
                cwd && cwd !== folder ? `Folder: ${place(cwd, folder)}` : "",
              ),
              ...(warning && { warning: warning.slice(0, 500) }),
              ...(careful && { defaultToNo: true, suppressAlwaysAllow: true }),
            },
            signal,
          );
        }
        const files =
          method === "item/fileChange/requestApproval" && changing.get(params.itemId ?? "");
        if (!files || files.length === 0) return false;
        const grantRoot =
          typeof params.grantRoot === "string" && params.grantRoot.trim()
            ? place(params.grantRoot.trim(), folder)
            : undefined;
        return askOnMac(
          {
            what: files.length > 1 ? "Change these files?" : "Change this file?",
            detail: files
              .map((change) => `${changeOf(change, folder)}\n${change.diff ?? ""}`.trim())
              .join("\n\n"),
            lasts: grantRoot ? "conversation" : "once",
            tool: "FileChange",
            ...(params.reason && { reason: stripAnsi(params.reason).trim().slice(0, 500) }),
            ...(grantRoot && {
              blockedPath: grantRoot,
              defaultToNo: true,
              suppressAlwaysAllow: true,
              warning: `May allow writes anywhere under ${grantRoot} for this conversation.`,
            }),
          },
          signal,
        );
      }
      const changing = new Map<string, Changed[]>();

      /** Handles `item/permissions/requestApproval` via the trusted local Mac approval sheet only. */
      async function approvePermissions(
        params: Note,
        signal: AbortSignal,
      ): Promise<{ permissions: RequestPermissionProfile; scope: "turn" }> {
        const denied = { permissions: {}, scope: "turn" as const };
        if (cloud || closed || signal.aborted) return denied;
        const built = permissionsRequestOf(params, folder);
        if (!built) return denied;
        const yes = await askOnMac(built.question, signal);
        return yes ? { permissions: built.granted, scope: "turn" } : denied;
      }

      /** Handles blocking `item/tool/requestUserInput` via live-parked `mac_prompt` (or local `choose`). */
      async function requestUserInput(
        params: Note,
        signal: AbortSignal,
      ): Promise<{ answers: Record<string, { answers: string[] }> }> {
        if (params.isBlocking === false) return { answers: {} };
        const asked = Array.isArray(params.questions) ? params.questions : [];
        const isSecret = (q: unknown) => {
          if (!isPlainObject(q)) return false;
          const isTyped = !Array.isArray(q.options) || q.options.length === 0;
          // Of the question itself only how it ends: "Where is the API key kept?" asks for none.
          const end = String(q.question ?? "")
            .split(/\s+/)
            .slice(-2)
            .join(" ");
          return q.isSecret === true || (isTyped && namesSecret(q.header, end));
        };
        const answers: Record<string, { answers: string[] }> = {};
        for (const q of asked)
          if (isSecret(q) && typeof q.id === "string") answers[q.id] = { answers: [NO_SECRETS] };
        const raw = asked.filter((q) => !isSecret(q));
        const seenQuestions = new Set<string>();
        const mapped = raw.slice(0, 10).flatMap((q) => {
          if (!isPlainObject(q)) return [];
          const id = typeof q.id === "string" && q.id.length > 0 ? q.id : "";
          const baseQuestion = typeof q.question === "string" ? stripAnsi(q.question).trim() : "";
          if (!id || !baseQuestion) return [];
          const header =
            typeof q.header === "string" && q.header.trim()
              ? stripAnsi(q.header).trim().slice(0, 100)
              : undefined;
          let question = baseQuestion.slice(0, 40_000);
          if (seenQuestions.has(question)) {
            const titled = header ? `${header}: ${baseQuestion}` : baseQuestion;
            question = titled.slice(0, 40_000);
            let n = 2;
            while (seenQuestions.has(question)) {
              question = `${titled} (${n++})`.slice(0, 40_000);
            }
          }
          seenQuestions.add(question);
          const rawOpts = Array.isArray(q.options) ? q.options : [];
          const options = rawOpts.slice(0, 20).flatMap((opt) => {
            if (!isPlainObject(opt) || typeof opt.label !== "string") return [];
            return [
              {
                label: stripAnsi(opt.label).slice(0, 1_000),
                description:
                  typeof opt.description === "string"
                    ? stripAnsi(opt.description).slice(0, 4_000)
                    : "",
              },
            ];
          });
          return [
            {
              id,
              macQuestion: {
                question,
                ...(header && { header }),
                options,
                many: false,
              },
            },
          ];
        });
        if (mapped.length === 0 || closed || signal.aborted) return { answers };

        const macQuestions = mapped.map(({ macQuestion }) => macQuestion);
        if (askPrompt) {
          const outcome = await askPrompt(
            { kind: "question", questions: macQuestions },
            questionsInWords(macQuestions),
            signal,
          );
          if (
            outcome?.kind === "question" &&
            (outcome.status === "answered" || outcome.status === "replied_in_chat") &&
            outcome.answers
          ) {
            for (const { id, macQuestion } of mapped) {
              const rawVal = Object.hasOwn(outcome.answers, macQuestion.question)
                ? outcome.answers[macQuestion.question]
                : undefined;
              const trimmed = typeof rawVal === "string" ? rawVal.trim() : "";
              if (trimmed) answers[id] = { answers: [trimmed] };
            }
          }
          return { answers };
        }

        // Local Electron window fallback (no hub prompt bridge): abort resolves to empty answers.
        const chosen = await new Promise<Record<string, string> | undefined>((done) => {
          const onAbort = () => done(undefined);
          signal.addEventListener("abort", onAbort, { once: true });
          void choose(macQuestions).then(
            (res) => {
              signal.removeEventListener("abort", onAbort);
              done(res);
            },
            () => {
              signal.removeEventListener("abort", onAbort);
              done(undefined);
            },
          );
        });
        if (!chosen || signal.aborted) return { answers };
        for (const { id, macQuestion } of mapped) {
          const rawVal = Object.hasOwn(chosen, macQuestion.question)
            ? chosen[macQuestion.question]
            : undefined;
          const trimmed = typeof rawVal === "string" ? rawVal.trim() : "";
          if (trimmed) answers[id] = { answers: [trimmed] };
        }
        return { answers };
      }

      /** Handles blocking `mcpServer/elicitation/request` (form & url modes) via live-parked `mac_prompt`. */
      async function elicitMcp(
        params: Note,
        signal: AbortSignal,
      ): Promise<{
        action: "accept" | "decline" | "cancel";
        content: Record<string, string | number | boolean | string[]> | null;
        _meta: null;
      }> {
        const declined = { action: "decline" as const, content: null, _meta: null };
        const cancelled = { action: "cancel" as const, content: null, _meta: null };
        if (!askPrompt || closed || signal.aborted) return declined;
        // A yes to what a tool connected to Codex does is no question for the chat. We connect none.
        if (isPlainObject(params._meta) && "codex_approval_kind" in params._meta) return declined;

        const normalizedMode =
          params.mode === "url"
            ? "url"
            : params.mode === "form" ||
                params.mode === "openai/form" ||
                params.mode === "openaiForm"
              ? "form"
              : undefined;
        // Unsupported modes such as `openai/userVerification` (hardware proof) fail closed.
        if (!normalizedMode) return declined;
        if (normalizedMode === "url" && (typeof params.url !== "string" || !params.url.trim()))
          return declined;

        const serverName =
          typeof params.serverName === "string" && params.serverName.trim()
            ? stripAnsi(params.serverName).trim().slice(0, 200)
            : "MCP server";
        const message =
          typeof params.message === "string" ? stripAnsi(params.message).slice(0, 10_000) : "";
        const title =
          typeof params.title === "string" && params.title.trim()
            ? stripAnsi(params.title).trim().slice(0, 500)
            : undefined;
        const description =
          typeof params.description === "string" && params.description.trim()
            ? stripAnsi(params.description).trim().slice(0, 4_000)
            : undefined;

        const elicitationPrompt: MacPrompt = {
          kind: "elicitation",
          serverName,
          message,
          mode: normalizedMode,
          ...(normalizedMode === "url" &&
            typeof params.url === "string" && { url: params.url.trim().slice(0, 4_000) }),
          ...(typeof params.elicitationId === "string" &&
            params.elicitationId.trim() && {
              elicitationId: params.elicitationId.trim().slice(0, 200),
            }),
          ...(title && { title }),
          ...(description && { description }),
          ...(normalizedMode === "form" &&
            isPlainObject(params.requestedSchema) && {
              requestedSchema: params.requestedSchema as Record<string, never>,
            }),
        };
        const text = [title || `${serverName} needs your input`, description, message]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 40_000);

        const outcome = await askPrompt(elicitationPrompt, text, signal);
        if (outcome?.kind === "elicitation") {
          if (outcome.action !== "accept")
            return { action: outcome.action, content: null, _meta: null };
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
            : null;
          return { action: "accept", content, _meta: null };
        }
        return cancelled;
      }

      /** Has the hub run one of its tools, with its own approvals, and puts the answer as Codex does. */
      async function hubs({ tool, arguments: input }: Note, signal: AbortSignal) {
        const known = closed ? undefined : tools?.().find(({ name }) => name === tool);
        const { output, isError, picture }: Answer = known
          ? await known.run(input ?? {}, signal)
          : { output: "There is no such tool any more.", isError: true };
        const seen = picture
          ? [{ type: "inputImage", imageUrl: `data:image/jpeg;base64,${picture}` }]
          : [];
        return {
          contentItems: [{ type: "inputText", text: output }, ...seen],
          success: !isError,
        };
      }

      function launch(app: { codex: string; path: string }): Live {
        settle(home, own);
        const readable = programs(app.path, realpathSync(homedir()));
        writeFileSync(join(home, "config.toml"), config(folder, readable));
        const child = start(app.codex, ["app-server", ...inFile, ...(cloud ? inCloud : [])], {
          cwd: folder,
          env: envOf(app.path),
          stdio: ["pipe", "pipe", "ignore"],
        });
        const read = reader(folder);
        const trackRequest = (id: RequestId) => {
          const key = requestKey(id);
          pendingRequests.get(key)?.abort();
          const controller = new AbortController();
          pendingRequests.set(key, controller);
          return {
            signal: controller.signal,
            finish() {
              if (pendingRequests.get(key) === controller) pendingRequests.delete(key);
              return resolvedByServer.delete(key);
            },
          };
        };
        const hear = async ({ id, method, params = {} }: Message & { method: string }) => {
          // One already replaced, or closed, asks for nothing and says nothing any more.
          if (live !== self) return;
          if (id !== undefined) {
            const req = trackRequest(id);
            const combined = AbortSignal.any([calls.signal, req.signal]);
            let response:
              | { result: unknown }
              | { error: { code: number; message: string } }
              | undefined;
            try {
              if (method === "item/tool/call") {
                response = { result: await hubs(params, combined) };
              } else if (
                method === "item/commandExecution/requestApproval" ||
                method === "item/fileChange/requestApproval"
              ) {
                const yes = !closed && (await may(method, params, combined));
                response = { result: { decision: yes ? "accept" : "decline" } };
              } else if (method === "item/permissions/requestApproval") {
                response = { result: await approvePermissions(params, combined) };
              } else if (method === "item/tool/requestUserInput") {
                response = { result: await requestUserInput(params, combined) };
              } else if (method === "mcpServer/elicitation/request") {
                response = { result: await elicitMcp(params, combined) };
              } else {
                response = { error: { code: -32601, message: "not here" } };
              }
            } catch {
              response = { error: { code: -32603, message: "request failed" } };
            } finally {
              const resolved = req.finish();
              // Suppress stale JSON-RPC replies after `serverRequest/resolved`, stop, close, or restart.
              if (!resolved && !combined.aborted && live === self && !closed && response) {
                link.write({ id, ...response });
              }
            }
            return;
          }

          // Out-of-band cancellation from the server: dismiss any matching sheet or parked prompt.
          if (method === "serverRequest/resolved" && params.requestId !== undefined) {
            const key = requestKey(params.requestId);
            const controller = pendingRequests.get(key);
            if (controller) {
              resolvedByServer.add(key);
              pendingRequests.delete(key);
              controller.abort("server_resolved");
            }
            return;
          }

          const { item } = params;
          if (method === "item/started" && item?.type === "fileChange")
            changing.set(item.id, item.changes);
          if (
            method === "item/fileChange/patchUpdated" &&
            params.itemId &&
            Array.isArray(params.changes)
          ) {
            changing.set(params.itemId, params.changes);
            return;
          }

          // Account-level rate-limit updates have no threadId: warn when >= 90% used during a reply.
          if (method === "account/rateLimits/updated") {
            if (!busy || !params.rateLimits) return;
            const nearing = [params.rateLimits.primary, params.rateLimits.secondary].filter(
              (limit): limit is NonNullable<Limit> =>
                Boolean(limit && limit.usedPercent >= 90 && limit.usedPercent < 100),
            );
            if (!nearing.length) return;
            const resets = nearing.flatMap((limit) =>
              limit.resetsAt ? [limit.resetsAt * 1000] : [],
            );
            const resetsAt = resets.length
              ? new Date(Math.max(...resets)).toISOString()
              : undefined;
            emitStatus({ kind: "rate_limit_warning", ...(resetsAt && { resetsAt }) });
            return;
          }

          // Threadless warnings still belong to the active turn.
          if (method === "warning" && !params.threadId) {
            if (!busy) return;
            for (const event of read(method, params)) tell(event);
            return;
          }

          // A helper's own work is part of the call that started it.
          if (params.threadId !== conversation) return;
          if (method === "turn/started") {
            turn = params.turn?.id;
            busy = true;
            if (stopping) interrupt();
          }
          for (const event of read(method, params)) tell(event);
          if (method === "item/completed" && item?.type === "agentMessage" && item.questions)
            void decide(item.questions);
          if (method === "turn/completed" && params.turn) await ended(params.turn);
        };
        const link = connect(child, hear, () => {
          // Already replaced: its end is not the end of what runs now.
          if (live !== self) return;
          live = undefined;
          abortPendingRequests(true);
          if (busy) tell({ type: "end", end: stopping ? "stopped" : "failed" });
        });
        const begin = async () => {
          await greet(link);
          const thread = {
            cwd: folder,
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            developerInstructions: instructions(folder, agent.about, cloud),
            // On resuming, Codex goes by those the conversation began with (`keepsTools`).
            ...(tools && {
              dynamicTools: tools().map(({ name, description, inputSchema }) => ({
                type: "function",
                name,
                description,
                inputSchema,
              })),
            }),
          };
          const { thread: opened } = (await (conversation
            ? link.call("thread/resume", { ...thread, threadId: conversation })
            : link.call("thread/start", thread))) as { thread: { id: string } };
          conversation = opened.id;
        };
        const self: Live = { ...link, child, ready: begin() };
        return self;
      }

      function finish() {
        const was = live;
        live = undefined;
        was?.child.kill();
      }

      /** What a turn answers with. Codex keeps it for later ones, so its default has to be said again too. */
      async function picks(to: Live, { model, effort }: Pick) {
        if (!model && !effort && !to.picked) return {};
        to.rows ??= rowsOf(to.call);
        const rows = await to.rows.catch(() => []);
        if (rows.length === 0) {
          // What it has is not known, so nothing is missing: the next message asks again.
          to.rows = undefined;
          return {};
        }
        const row = rows.find((one) => one.id === model || one.model === model);
        if (model && !row && to.picked !== model)
          emitStatus({ kind: "notice", level: "warning", text: notThere("Codex", model) });
        to.picked = model ?? effort;
        const now = (row ?? rows[0]) as Row;
        const level = modelsIn([now])[0]?.efforts.find((one) => one === effort);
        return { model: now.model ?? now.id, effort: level ?? now.defaultReasoningEffort ?? null };
      }

      /** While it works, Codex reads this at its next step; else it starts a reply. */
      function deliver(text: string, pictures: readonly Picture[]) {
        const wanted = pick;
        busy = true;
        if (!live && !found) return tell({ type: "end", end: "failed" });
        live ??= launch(found as { codex: string; path: string });
        const to = live;
        to.ready
          .then(() => picks(to, wanted))
          .then((picked) =>
            to.call("turn/start", {
              ...picked,
              threadId: conversation,
              input: [
                { type: "text", text, text_elements: [] },
                ...pictures.map(({ type, data }) => ({
                  type: "image",
                  url: `data:${type};base64,${Buffer.from(data).toString("base64")}`,
                })),
              ],
              // With none, Codex has no computer to run or change anything on, whatever tool it tries.
              ...(cloud && { environments: [] }),
            }),
          )
          .catch(() => {
            // Gone is said when it goes; this is one that lives and won't answer.
            if (live !== to) return;
            finish();
            tell({ type: "end", end: "failed" });
          });
      }

      const interrupt = () =>
        live
          ?.call("turn/interrupt", { threadId: conversation, turnId: turn })
          .catch(() => undefined);

      return {
        send(text, now, before = "", wanted = {}, pictures = []) {
          pick = wanted;
          // Codex keeps the instructions a conversation began with, so new ones come with the next
          // message. Its answer to "do anything" is the same: sites are closed to it either way.
          const changed = (live || conversation) && now.about !== agent.about;
          agent = now;
          deliver(changed ? changedTo(now.about, before + text) : before + text, pictures);
        },
        stop() {
          cut++;
          giveUp();
          if (!live || !busy || stopping) return;
          stopping = setTimeout(() => live?.child.kill(), patience);
          // Before the turn has begun there is nothing to interrupt yet: done when it does.
          if (turn) interrupt();
        },
        close() {
          closed = true;
          clearTimeout(stopping);
          giveUp();
          resolvedByServer.clear();
          finish();
        },
      };
    },
  };
}
