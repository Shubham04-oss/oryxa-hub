import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { opencode } from "./local/acp.ts";
import { claude } from "./local/claude.ts";
import { codex } from "./local/codex.ts";
import { tempFolder } from "./test-kit.ts";

test("no test finds or starts an app of whoever runs it, also where their shell does not answer", async () => {
  const home = tempFolder("home");
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["claude", "codex", "opencode"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\ntouch ${home}/started\necho 99.0.0\n`);
    chmodSync(join(bin, name), 0o755);
  }
  Object.assign(process.env, { HOME: home, SHELL: "/usr/bin/false" });
  const workspace = () => "/the/workspace";
  const drivers = [
    claude(workspace, () => assert.fail("a check sends nothing")),
    codex(join(home, "ours"), workspace, undefined, join(home, "theirs")),
    opencode(join(home, "opencode"), workspace),
  ];
  for (const driver of drivers) assert.deepEqual(await driver.check(), { status: "too_old" });
  assert.equal(existsSync(join(home, "started")), false);
});
