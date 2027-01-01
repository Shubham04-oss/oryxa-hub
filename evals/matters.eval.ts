// Whether Gemini wakes the agent for what matters, and for little else (ORY-443), against the real model:
// `pnpm eval`, with GEMINI_API_KEY in the environment. Without it, it is skipped. It sets `LIKELY` in
// agent/lib/matters.ts.
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { geminiFromEnv } from "#lib/gemini.ts";
import { judge, whySkipped } from "#lib/matters.ts";
import { examples, JOB_TITLE } from "./matters.ts";

/** Of the 34 that should be skipped. Each wakes the agent for nothing, which it then does not tell of. */
const MOST_LET_THROUGH = 6;

export default defineEval({
  description: "what matters gets through, and little else",
  tags: ["matters"],
  async test(t) {
    const gemini = geminiFromEnv();
    if (!gemini) return t.skip("no filter: set GEMINI_API_KEY");
    const lost: string[] = [];
    const letThrough: string[] = [];
    // One after the other: sixty at once could be more than a new key may ask.
    for (const { mark, name, item, note } of examples) {
      const decided = await judge(gemini, item, { jobTitle: JOB_TITLE, note });
      const isKept = !whySkipped(decided);
      // With how likely each yes was, which is what the limits are set by.
      const said = `${name} ${JSON.stringify(decided === "refused" ? decided : decided.answers)}`;
      if (mark === "keep" && !isKept) lost.push(said);
      if (mark === "skip" && isKept) letThrough.push(said);
    }
    t.check(
      lost,
      satisfies(() => lost.length === 0, `nothing lost: ${lost.join("; ") || "none"}`),
    );
    t.check(
      letThrough,
      satisfies(
        () => letThrough.length <= MOST_LET_THROUGH,
        `at most ${MOST_LET_THROUGH} let through: ${letThrough.join("; ") || "none"}`,
      ),
    );
  },
});
