// Whether Gemini wakes the agent for what matters, and for little else (ORY-443), against the real model:
// `pnpm eval`, with GEMINI_API_KEY in the environment. Without it, it is skipped. It sets `LIKELY` in
// agent/lib/matters.ts.
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { geminiFromEnv } from "#lib/gemini.ts";
import { sortOut } from "#lib/matters.ts";
import { examples, JOB_TITLE } from "./matters.ts";

/** Of the 32 that should be skipped. Each wakes the agent for nothing, which it then does not tell of. */
const MOST_LET_THROUGH = 6;

export default defineEval({
  description: "what matters gets through, and little else",
  tags: ["matters"],
  async test(t) {
    const gemini = geminiFromEnv();
    if (!gemini) return t.skip("no filter: set GEMINI_API_KEY");
    const lost: string[] = [];
    const letThrough: string[] = [];
    for (const note of new Set(examples.map((one) => one.note))) {
      const some = examples.filter((one) => one.note === note);
      const { kept } = await sortOut(
        gemini,
        some.map(({ item }) => item),
        { jobTitle: JOB_TITLE, note },
      );
      for (const { mark, item } of some) {
        const isKept = kept.includes(item);
        if (mark === "keep" && !isKept) lost.push(item.title);
        if (mark === "skip" && isKept) letThrough.push(item.title);
      }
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
