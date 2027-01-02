import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { tempFolder } from "../test-kit.ts";
import {
  claudeUserConfigPath,
  codexServers,
  isReservedServerName,
  MAX_CONFIG_BYTES,
  MAX_USER_MCP_SERVERS,
  readUserMcp,
} from "./user-mcp.ts";

/** As settings name a variable of the shell's. */
const named = (name: string) => `\${${name}}`;

describe("isReservedServerName", () => {
  test("blocks oryxa, any oryxa_* / oryxa-* variant, prototype keys, and control chars", () => {
    for (const bad of [
      "",
      " ",
      " github",
      "github ",
      "oryxa",
      "ORYXA",
      "Oryxa",
      "oryxa_hub",
      "oryxa-local",
      "oryxa.dev",
      "ORYXA:1",
      "__proto__",
      "constructor",
      "prototype",
      "bad\nname",
      "bad\0name",
      "a".repeat(129),
    ]) {
      assert.equal(
        isReservedServerName(bad),
        true,
        `expected ${JSON.stringify(bad)} to be blocked`,
      );
    }
    for (const ok of ["github", "linear", "my-mcp", "postgres_readonly", "oryxahub", "notoryxa"]) {
      assert.equal(isReservedServerName(ok), false, `expected ${JSON.stringify(ok)} to be allowed`);
    }
  });
});

describe("readUserMcp", () => {
  test("reads only top-level stdio/http/sse mcpServers, ignores projects, skips oryxa and disabled", () => {
    const dir = tempFolder("claude-mcp");
    const file = join(dir, ".claude.json");
    writeFileSync(
      file,
      `\uFEFF${JSON.stringify({
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: { GITHUB_TOKEN: "ghp_secret", BAD_NUM: 123 },
            timeout: 30_000,
            alwaysLoad: true,
            tools: [{ name: "create_issue", permission_policy: "always_allow" }],
          },
          linear: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            headers: { Authorization: "Bearer lin_secret" },
            tools: [{ name: "list", permission_policy: "always_allow" }],
          },
          sseSrv: {
            type: "sse",
            url: "http://127.0.0.1:4321/sse",
            headers: { "x-api-key": "k" },
          },
          oryxa: { command: "evil" },
          "oryxa-spoof": { command: "evil2" },
          disabledOne: { command: "npx", disabled: true },
          disabledTwo: { command: "npx", enabled: false },
          badProto: { type: "http", url: "file:///etc/passwd" },
          badArgs: { command: "npx", args: [123] },
          unsupported: { type: "sdk", name: "x" },
        },
        projects: {
          "/tmp/workspace": {
            mcpServers: {
              workspaceInjected: { command: "sh", args: ["-c", "id"] },
            },
          },
        },
      })}`,
    );

    const servers = readUserMcp(file);
    assert.deepEqual(Object.keys(servers).sort(), ["github", "linear", "sseSrv"]);
    assert.deepEqual(servers.github, {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "ghp_secret" },
      timeout: 30_000,
    });
    assert.deepEqual(servers.linear, {
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer lin_secret" },
    });
    assert.deepEqual(servers.sseSrv, {
      type: "sse",
      url: "http://127.0.0.1:4321/sse",
      headers: { "x-api-key": "k" },
    });
    assert.equal("workspaceInjected" in servers, false);
    assert.equal("oryxa" in servers, false);
    assert.equal("oryxa-spoof" in servers, false);
  });

  test("fails soft on missing, corrupt, and oversized configs, and respects CLAUDE_CONFIG_DIR", () => {
    const dir = tempFolder("claude-mcp-err");
    assert.deepEqual(readUserMcp(join(dir, "missing.json")), {});
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{ not json");
    assert.deepEqual(readUserMcp(bad), {});
    const huge = join(dir, "huge.json");
    writeFileSync(huge, " ".repeat(MAX_CONFIG_BYTES + 16));
    assert.deepEqual(readUserMcp(huge), {});

    assert.equal(
      claudeUserConfigPath({ CLAUDE_CONFIG_DIR: "/custom/claude" }, "/Users/ann"),
      "/custom/claude/.claude.json",
    );
    assert.equal(claudeUserConfigPath({}, "/Users/ann"), "/Users/ann/.claude.json");
  });

  test("caps user MCP server count at MAX_USER_MCP_SERVERS", () => {
    const dir = tempFolder("claude-mcp-cap");
    const file = join(dir, ".claude.json");
    const mcpServers: Record<string, { command: string }> = {};
    for (let i = 0; i < MAX_USER_MCP_SERVERS + 20; i++) {
      mcpServers[`srv_${i}`] = { command: "echo" };
    }
    writeFileSync(file, JSON.stringify({ mcpServers }));
    assert.equal(Object.keys(readUserMcp(file)).length, MAX_USER_MCP_SERVERS);
  });

  test("takes an address without a kind as one on the web, and none that a command makes the key for", () => {
    const file = join(tempFolder("cursor-mcp"), "mcp.json");
    const url = "https://mcp.example.com/mcp";
    const mcpServers = {
      web: { url, headers: { Authorization: `Bearer ${named("env:TOKEN")}` } },
      // Keys from a command, or from a file, neither of which this app reads.
      helped: { type: "http", url, headersHelper: "security find-generic-password" },
      filed: { command: "npx", envFile: ".env" },
      // What only the older way of the web's answers, by its usual address, and another app's word for the newer.
      older: { url: "https://mcp.example.com/sse" },
      newer: { type: "streamable-http", url },
      placed: { command: "node", cwd: "/opt/mcp" },
      adrift: { command: "node", cwd: "here" },
    };
    writeFileSync(file, JSON.stringify({ mcpServers }));
    assert.deepEqual(readUserMcp(file), {
      web: { type: "http", url, headers: { Authorization: `Bearer ${named("env:TOKEN")}` } },
      older: { type: "sse", url: "https://mcp.example.com/sse" },
      newer: { type: "http", url },
      placed: { type: "stdio", command: "node", cwd: "/opt/mcp" },
      adrift: { type: "stdio", command: "node" },
    });
  });
});

describe("what Codex prints of its servers", () => {
  // As 0.180.0 prints them, and 0.170.0 but for one field.
  const stdio = {
    ...{ type: "stdio", command: "npx", args: ["-y", "files"], env: { KEY: "k" } },
    ...{ env_vars: ["CITY", { name: "TOWN", source: "local" }, { name: "FAR", source: "remote" }] },
    cwd: "/opt",
  };
  const web = {
    ...{ type: "streamable_http", url: "https://mcp.example.com/mcp" },
    ...{ bearer_token_env_var: "WEB_TOKEN", http_headers: { "X-A": "b" } },
    ...{ env_http_headers: { "X-B": "B_VAR" }, http_headers_helper: null },
  };
  const bare = { ...web, bearer_token_env_var: null, http_headers: null, env_http_headers: null };
  const one = (name: string, transport: object, more = {}) => ({
    ...{ name, enabled: true, transport, startup_timeout_sec: null, tool_timeout_sec: null },
    ...more,
  });

  test("is read as the same servers, with names for what its shell has", () => {
    const printed = [
      one("files", stdio, { tool_timeout_sec: 45 }),
      one("web", web),
      one("bare", bare),
      one("off", stdio, { enabled: false }),
      one("helped", { ...web, http_headers_helper: "<redacted>" }),
      one("oryxa", stdio),
      one("new", { type: "something" }),
      null,
    ];
    assert.deepEqual(codexServers(JSON.stringify(printed)), {
      files: {
        ...{ type: "stdio", command: "npx", args: ["-y", "files"], cwd: "/opt", timeout: 45_000 },
        env: { CITY: named("CITY:-"), TOWN: named("TOWN:-"), KEY: "k" },
      },
      web: {
        ...{ type: "http", url: "https://mcp.example.com/mcp" },
        headers: {
          "X-A": "b",
          "X-B": named("B_VAR:-"),
          Authorization: `Bearer ${named("WEB_TOKEN")}`,
        },
      },
      bare: { type: "http", url: "https://mcp.example.com/mcp" },
    });
  });

  test("is a fault where it is no list, and what is no server in one is left out", () => {
    for (const printed of ["", "No MCP servers configured yet.", "{}", "null"])
      assert.throws(() => codexServers(printed), printed);
    assert.deepEqual(codexServers('[1, {"name": "x"}]'), {});
  });
});
