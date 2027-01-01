import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { tempFolder } from "../test-kit.ts";
import {
  claudeUserConfigPath,
  claudeUserMcpAskRules,
  isReservedServerName,
  MAX_CONFIG_BYTES,
  MAX_USER_MCP_SERVERS,
  readClaudeUserMcp,
} from "./user-mcp.ts";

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

describe("readClaudeUserMcp", () => {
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

    const servers = readClaudeUserMcp(file);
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

  test("generates ask rules including normalized server names", () => {
    const rules = claudeUserMcpAskRules({
      github: {},
      "my-server": {},
      "prod.db": {},
      oryxa: {},
    });
    assert.deepEqual(rules.sort(), [
      "mcp__github__*",
      "mcp__my-server__*",
      "mcp__prod.db__*",
      "mcp__prod_db__*",
    ]);
  });

  test("fails soft on missing, corrupt, and oversized configs, and respects CLAUDE_CONFIG_DIR", () => {
    const dir = tempFolder("claude-mcp-err");
    assert.deepEqual(readClaudeUserMcp(join(dir, "missing.json")), {});
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{ not json");
    assert.deepEqual(readClaudeUserMcp(bad), {});
    const huge = join(dir, "huge.json");
    writeFileSync(huge, " ".repeat(MAX_CONFIG_BYTES + 16));
    assert.deepEqual(readClaudeUserMcp(huge), {});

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
    assert.equal(Object.keys(readClaudeUserMcp(file)).length, MAX_USER_MCP_SERVERS);
  });
});
