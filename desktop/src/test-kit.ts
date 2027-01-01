// What the tests share.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** Whether this machine has IPv6: a Linux may be without, as some containers are. */
export const hasSix = Object.values(networkInterfaces()).some((all) =>
  all?.some(({ address }) => address === "::1"),
);
/**
 * The address of this machine that stands in for the internet, where 127.0.0.1 is this Mac itself. A Mac
 * has no other of its own that every one of them has; a Linux answers to all of 127.
 */
export const away = hasSix ? "::1" : "127.0.0.2";

const made: string[] = [];
process.on("exit", () => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

/** A folder for a test, gone once its file has run, whether that went well or not. */
export function tempFolder(name: string): string {
  const folder = mkdtempSync(join(tmpdir(), `${name}-`));
  made.push(folder);
  return folder;
}

// A driver looks for its app in the usual folders of a Mac too, where whoever runs the tests may have
// their own. These come before those, and answer nothing. A test puts its own before these.
const nobodys = tempFolder("nobodys");
for (const app of ["claude", "codex", "opencode", "agy"]) {
  writeFileSync(join(nobodys, app), "#!/bin/sh\nexit 1\n");
  chmodSync(join(nobodys, app), 0o755);
}
process.env.PATH = [nobodys, process.env.PATH].join(delimiter);
// Neither may a test pick up user-installed Claude MCP servers from whoever runs it.
process.env.CLAUDE_CONFIG_DIR = nobodys;
