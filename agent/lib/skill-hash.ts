// Apart from skill-file.ts, which has to do without Node's own modules.
import { createHash } from "node:crypto";
import type { SkillFile } from "#lib/skill-file.ts";

/** Whether two skills have the same texts, without comparing these. */
export const hashOf = (files: readonly SkillFile[]): string =>
  createHash("sha256")
    .update(
      JSON.stringify(
        files.map(({ path, text }) => [path, text]).sort(([a = ""], [b = ""]) => (a < b ? -1 : 1)),
      ),
    )
    .digest("hex");
