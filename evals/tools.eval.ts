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

export default here.map(({ say, first }) =>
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
