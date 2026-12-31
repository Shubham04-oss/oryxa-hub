// What the tests share.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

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
