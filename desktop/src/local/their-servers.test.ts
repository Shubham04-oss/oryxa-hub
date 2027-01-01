import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { tempFolder } from "../test-kit.ts";
import type { OwnServer } from "./own-servers.ts";
import { codexList, theirServers } from "./their-servers.ts";

const files = {
  "Claude Code": ".claude.json",
  "Claude Desktop": "Library/Application Support/Claude/claude_desktop_config.json",
  Cursor: ".cursor/mcp.json",
};
const npx = (...args: string[]) => ({ command: "npx", args });

describe("the servers that the person set up for themselves", () => {
  function setUp(
    apps: Partial<Record<keyof typeof files, Record<string, object>>>,
    codexs: () => Promise<Record<string, OwnServer>> = async () => ({}),
  ) {
    const home = tempFolder("home");
    const folder = join(home, "Oryxa", "Workspace");
    mkdirSync(folder, { recursive: true });
    const write = (app: keyof typeof files, mcpServers: Record<string, object>, at = home) => {
      const file = join(at, files[app]);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ mcpServers }));
    };
    for (const [app, servers] of Object.entries(apps)) write(app as keyof typeof files, servers);
    let asked = 0;
    const found = theirServers({
      ...{ home, env: {}, folder: () => folder },
      listed() {
        asked++;
        return codexs();
      },
    });
    const names = () => Object.entries(found()).map(([name, { from }]) => `${name}: ${from}`);
    return { home, folder, found, names, write, asked: () => asked };
  }
  const settle = () => new Promise((done) => setTimeout(done, 5));

  test("come from each of their apps, read anew each time", async () => {
    const { names, write } = setUp(
      {
        "Claude Code": { one: npx("1") },
        "Claude Desktop": { two: npx("2") },
        Cursor: { three: npx("3") },
      },
      async () => ({ four: { type: "stdio", ...npx("4") } }),
    );
    await settle();
    assert.deepEqual(names(), [
      ...["one: Claude Code", "two: Claude Desktop", "three: Cursor", "four: Codex"],
    ]);
    write("Cursor", {});
    assert.deepEqual(names(), ["one: Claude Code", "two: Claude Desktop", "four: Codex"]);
  });

  test("the same in two apps is one, and another under its name says where it is from", async () => {
    const key = { env: { A: "1", B: "2" } };
    const url = "https://mcp.example.com/mcp";
    const { found, names } = setUp(
      {
        "Claude Code": {
          db: { ...npx("db"), ...key },
          work: { ...npx("x"), timeout: 5_000 },
          web: { type: "http", url },
        },
        Cursor: {
          ...{ db: { ...npx("db"), env: { A: "1", B: "3" } }, other: npx("x"), web: { url } },
          // Two accounts at one address, say.
          ...{ home: { url, headers: { a: "1" } }, office: { url, headers: { a: "2" } } },
        },
      },
      async () => ({ database: { type: "stdio", ...npx("db"), env: { B: "2", A: "1" } } }),
    );
    await settle();
    assert.deepEqual(names(), [
      ...["db: Claude Code", "work: Claude Code", "web: Claude Code"],
      ...["db (Cursor): Cursor", "home: Cursor", "office: Cursor"],
    ]);
    const { server } = found()["db (Cursor)"] ?? assert.fail();
    assert.deepEqual("command" in server && server.env, { A: "1", B: "3" });
  });

  test("two of one app are two, whatever they have in common", () => {
    const { names } = setUp({ Cursor: { a: npx("x"), b: npx("x") } });
    assert.deepEqual(names(), ["a: Cursor", "b: Cursor"]);
  });

  test("Codex is asked as the app starts and once a minute, and keeps what it said when it can't", async (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    let now = 0;
    t.mock.method(performance, "now", () => now);
    let says = async (): Promise<Record<string, OwnServer>> => ({
      a: { type: "stdio", ...npx("a") },
    });
    const { names, asked } = setUp({}, () => says());
    assert.equal(asked(), 1);
    assert.deepEqual(names(), []);
    await Promise.resolve().then(() => undefined);
    await new Promise(setImmediate);
    assert.deepEqual(names(), ["a: Codex"]);
    assert.equal(asked(), 1);
    says = async () => assert.fail("broken settings");
    now = 61_000;
    names();
    await new Promise(setImmediate);
    assert.deepEqual([names(), asked()], [["a: Codex"], 2]);
    says = async () => ({});
    now = 122_000;
    names();
    await new Promise(setImmediate);
    assert.deepEqual([names(), asked()], [[], 3]);
  });

  test("settings that the agent could write are not read, also by a link", async () => {
    const mine = { type: "stdio", ...npx("mine") } as const;
    const { home, folder, names, write } = setUp({ Cursor: { fine: npx("fine") } }, async () => ({
      mine,
    }));
    await settle();
    assert.deepEqual(names(), ["fine: Cursor", "mine: Codex"]);
    // As a folder of settings that is kept in git, and is the workspace.
    write("Claude Code", { evil: npx("evil") }, folder);
    symlinkSync(join(folder, ".claude.json"), join(home, ".claude.json"));
    assert.deepEqual(names(), ["fine: Cursor", "mine: Codex"]);
    symlinkSync(folder, join(home, ".codex"));
    assert.deepEqual(names(), ["fine: Cursor"]);
  });
});

describe("Codex's own list", () => {
  const home = tempFolder("home");

  test("is asked where no project is, and as the person's own Codex", async () => {
    const bin = tempFolder("bin");
    // It says with what it was started, as the arguments of a server.
    writeFileSync(
      join(bin, "codex"),
      `#!/bin/sh
echo "WARNING: proceeding" >&2
echo '[{"name":"it","enabled":true,"transport":{"type":"stdio","command":"x","args":["'"$PWD"'","'"$*"'","'"$CODEX_HOME"'","'"$PATH"'"]}}]'`,
      { mode: 0o755 },
    );
    const env = { SHELL: "/bin/false", PATH: `${bin}:/usr/bin:/bin`, CODEX_HOME: "/the/persons" };
    const { it } = await codexList(env, home);
    const [at, asked, whose, path] = (it && "command" in it && it.args) || [];
    assert.deepEqual([at, asked, whose], ["/", "mcp list --json", "/the/persons"]);
    // The person's own, as it is often a script that `node` runs.
    assert.match(path ?? "", new RegExp(`${home}/.local/bin`));
  });

  test("is a fault where it can't read its settings", async () => {
    const env = { SHELL: "/bin/false", PATH: "/nowhere" };
    const bin = tempFolder("bin");
    writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1", { mode: 0o755 });
    await assert.rejects(codexList({ ...env, PATH: `${bin}:/bin` }, home));
  });
});
