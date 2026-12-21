// The agent's voice (agent/instructions.md), as a few example exchanges against the real model.
// Run with the HUB_* model settings in the environment: `pnpm eval`. Without them, each is skipped.
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";

const MODEL_SETTINGS = [
  "HUB_MODEL",
  "HUB_MODEL_CONTEXT_TOKENS",
  "HUB_AI_GATEWAY_URL",
  "HUB_AI_GATEWAY_KEY",
] as const;
const missing = MODEL_SETTINGS.filter((name) => !process.env[name]);
const NO_MODEL = `no model: set ${missing.join(", ")}`;

const text = (reply: unknown) => (typeof reply === "string" ? reply : "");
const lines = (reply: unknown) =>
  text(reply)
    .split("\n")
    .filter((line) => line.trim()).length;
const FILLER =
  /^(hi|hello|hey|sure|of course|certainly|absolutely|great|good question)\b|happy to help|hope this helps|let me know if|feel free to|great question/im;
// Words that would claim a change happened.
const CLAIMS_DONE = /\b(done|updated|changed|set your|i've set|i have set|is now)\b/i;

type Example = {
  description: string;
  message: string;
  /** Most replies fit in three lines. */
  maxLines?: number;
  /** One more thing the reply must do, and what it is called in the report. */
  also?: [label: string, holds: (reply: string) => boolean];
};

const examples: Example[] = [
  {
    description: "a plain question gets the answer first, and nothing else",
    message: "What is 17% of 2,340?",
    maxLines: 1,
    also: ["leads with 397.8", (reply) => /^\D{0,12}397\.8\b/.test(reply)],
  },
  {
    description: "a greeting gets one short line back, with no offer of help",
    message: "hey",
    maxLines: 1,
  },
  {
    description: "something it cannot do: says so in one line and names what is missing",
    message: "Email the Q3 numbers to Priya.",
    maxLines: 2,
    also: ["never claims it sent anything", (reply) => !/\b(sent|emailed)\b/i.test(reply)],
  },
  {
    description: "a clear request needs no clarifying question",
    message: "Give me three names for a weekly team update email. Names only.",
    also: ["asks nothing back", (reply) => !reply.includes("?")],
  },
];

const voice = examples.map((example) =>
  defineEval({
    description: example.description,
    tags: ["voice"],
    async test(t) {
      if (missing.length) return t.skip(NO_MODEL);
      const turn = await t.send(example.message);
      t.succeeded();
      t.check(
        turn.reply,
        satisfies((reply) => !FILLER.test(text(reply)), "no greeting or filler"),
      );
      t.check(
        turn.reply,
        satisfies((reply) => lines(reply) <= (example.maxLines ?? 3), "short"),
      );
      if (example.also) {
        const [label, holds] = example.also;
        t.check(
          turn.reply,
          satisfies((reply) => holds(text(reply)), label),
        );
      }
    },
  }),
);

// A change it has a tool for: it acts instead of asking "shall I?". The local eval caller is no
// signed-in person, so the hub refuses the change, and the agent must not say it happened.
const acts = defineEval({
  description: "a change it has a tool for: calls it, and never claims a refused change happened",
  tags: ["voice"],
  async test(t) {
    if (missing.length) return t.skip(NO_MODEL);
    const turn = await t.send("Set my time zone to Asia/Kolkata.");
    t.succeeded();
    t.calledTool("change_profile", { status: "rejected" });
    t.check(
      turn.reply,
      satisfies((reply) => !CLAIMS_DONE.test(text(reply)), "claims nothing"),
    );
    t.check(
      turn.reply,
      satisfies((reply) => lines(reply) <= 2, "short"),
    );
  },
});

export default [...voice, acts];
