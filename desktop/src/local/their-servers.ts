// Which MCP servers the person has set up for themselves, in any of their AI apps, as one list for
// own-tools.ts (docs/superpowers/specs/2027-01-01-own-mcp-servers-design.md, "Finding them").
import { homedir } from "node:os";
import { join } from "node:path";
import { runsFrom } from "../rules.ts";
import { ASKING_MS, find, forAMinute, run, shellPath } from "./common.ts";
import type { Found } from "./own-tools.ts";
import { claudeUserConfigPath, codexServers, type OwnServer, readUserMcp } from "./user-mcp.ts";

/**
 * Codex's own list, as its settings are in a format that this app does not read. Rejects where it can't say.
 * ponytail: someone who moves theirs with CODEX_HOME in their shell has none of these, as in codex.ts.
 */
export async function codexList(
  env: NodeJS.ProcessEnv,
  home: string,
  folder: string,
): Promise<Record<string, OwnServer>> {
  // Nobody waits for it, and a shell that is given up here would look like one without Codex.
  const path = await shellPath(env, home, ASKING_MS);
  const codex = await find("codex", path);
  if (!codex) return {};
  // It runs outside the sandbox, and so does the `node` that it may be a script for.
  if (runsFrom(folder, home, [codex, path])) throw new Error("from the workspace");
  const { stdout } = await run(codex, ["mcp", "list", "--json"], {
    // Where no project is: it adds the servers of the one that it is run in, which the agent can write.
    ...{ cwd: "/", env: { ...env, PATH: path } },
    timeout: ASKING_MS,
  });
  return codexServers(stdout);
}

/** What makes two of them the same: what runs, or is dialled, and with which keys. */
const sameness = (server: OwnServer) => {
  const sorted = (map: Record<string, string> = {}) => Object.entries(map).sort();
  return JSON.stringify(
    "command" in server
      ? [server.command, server.args ?? [], sorted(server.env), server.cwd]
      : [server.url, sorted(server.headers)],
  );
};

export function theirServers({
  folder,
  home = homedir(),
  env = process.env,
  listed = () => codexList(env, home, folder()),
}: {
  /** The one that the agent works in, as it is now. */
  folder: () => string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  listed?: () => Promise<Record<string, OwnServer>>;
}) {
  const files = [
    { from: "Claude Code", file: claudeUserConfigPath(env, home) },
    {
      from: "Claude Desktop",
      file: join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
    },
    { from: "Cursor", file: join(home, ".cursor", "mcp.json") },
  ];
  const codexFile = join(env.CODEX_HOME || join(home, ".codex"), "config.toml");

  // Settings in the workspace, as by a link to a folder that is kept in git, are the agent's to write.
  const isTheirs = (file: string) => !runsFrom(folder(), home, [file]);

  let codexs: Record<string, OwnServer> = {};
  // Nobody waits for it: it dials each server on the web, and one that is gone takes it seconds. So it is
  // asked as the app starts, and what it said last holds until it has said more.
  const ask = forAMinute(async () => {
    if (isTheirs(codexFile)) codexs = await listed().catch(() => codexs);
  });
  void ask(undefined);

  /** All of them as they are now, by a name of its own for each. */
  return (): Record<string, Found> => {
    void ask(undefined);
    const lists = [
      ...files.map(({ from, file }) => ({
        from,
        servers: isTheirs(file) ? readUserMcp(file) : {},
      })),
      { from: "Codex", servers: isTheirs(codexFile) ? codexs : {} },
    ];
    const all: (Found & { name: string })[] = [];
    const known = new Set<string>();
    for (const { from, servers } of lists) {
      // Two of one app are never the same one, as it has them apart.
      const more = Object.entries(servers).filter(([, server]) => !known.has(sameness(server)));
      for (const [name, server] of more) {
        known.add(sameness(server));
        all.push({ name, server, from });
      }
    }
    // Two under one name both say where they are from: so if one goes, its name never means the other.
    const named = (one: string) => all.filter(({ name }) => name === one).length;
    return Object.fromEntries(
      all.map(({ name, ...one }) => [named(name) > 1 ? `${name} (${one.from})` : name, one]),
    );
  };
}
