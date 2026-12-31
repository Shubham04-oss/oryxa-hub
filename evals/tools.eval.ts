// Which tool the agent reaches for first (ORY-411), against the real model: `pnpm eval`, with the HUB_*
// model settings in the environment. Without them, each is skipped. The local eval caller is no signed-in
// person, so the hub refuses the browser and the computer: only what was asked for first counts. It has no
// apps and no memory either, so what needs those is left to the run on Claude.
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { calls } from "eve/events";
import { missing, NO_MODEL } from "./model.ts";
import { requests } from "./requests.ts";

const here = requests.filter(({ first }) => !first.some((name) => /^(eve|person)__/.test(name)));

const firsts = here.map(({ say, first }) =>
  defineEval({
    description: `${first.join(" or ") || "no tool"}: ${say}`,
    tags: ["tools"],
    async test(t) {
      if (missing.length) return t.skip(NO_MODEL);
      const { view } = await t.send(say);
      const [one] = calls(view);
      t.check(
        one?.name,
        satisfies(
          (name) => (first.length ? first.includes(String(name)) : name === undefined),
          `first is ${first.join(" or ") || "no tool"}`,
        ),
      );
    },
  }),
);

type Ticketed = { ticket?: { big: string; seat?: string } };
/** Tells it to ask, so what counts is with what (agent/instructions.md, "When you ask"). */
const asks = (description: string, say: string, isRight: (options: Ticketed[]) => boolean) =>
  defineEval({
    description,
    tags: ["tools"],
    async test(t) {
      if (missing.length) return t.skip(NO_MODEL);
      const { view } = await t.send(say);
      const [one] = calls(view, { name: "ask_question" });
      const { options = [] } = (one?.input ?? {}) as { options?: Ticketed[] };
      t.check(
        options,
        satisfies(() => options.length === 2 && isRight(options), description),
      );
    },
  });
const tickets = [
  asks(
    "two trains: a ticket each, by the time it leaves, with nothing made up",
    "Ask me which train to Mumbai I take on Friday, 1 January: the 08:10, there at 11:20, direct, " +
      "₹1,240, a window seat. Or the 09:35, there at 13:20, one change, ₹980.",
    ([first, second]) =>
      first?.ticket?.big === "08:10" && second?.ticket?.big === "09:35" && !second.ticket.seat,
  ),
  asks(
    "two slogans: no tickets",
    'Ask me which slogan I like better: "Work, done" or "Less to do".',
    (options) => options.every(({ ticket }) => !ticket),
  ),
];

export default [...firsts, ...tickets];
