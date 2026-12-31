// What the tests share.
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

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
