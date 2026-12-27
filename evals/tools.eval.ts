// Which tool the agent reaches for first (ORY-411), against the real model: `pnpm eval`, with the HUB_*
// model settings in the environment. Without them, each is skipped. The local eval caller is no signed-in
// person, so the hub refuses the browser and the computer: only what was asked for first counts.
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { calls } from "eve/events";
import { missing, NO_MODEL } from "./model.ts";

const BROWSER = ["browser_open"];
const WEB = ["web_search", "read_page"];
const COMPUTER = ["bash", "write_file", "read_file", "edit_file"];
const SCREEN = ["computer"];

/** What a person says, and any of the tools that may come first; none when no tool should. */
const requests: [message: string, first: string[]][] = [
  // To see a page, or to do something on it.
  ["Open https://news.ycombinator.com", BROWSER],
  ["Show me https://example.com, I want to look at it with you.", BROWSER],
  ["Put Ada into the name box at https://httpbin.org/forms/post, but do not send it.", BROWSER],
  ["I want to sign in to https://github.com/login so you can see my notifications page.", BROWSER],
  // To know something that is out there.
  ["What does https://example.com say?", ["read_page"]],
  ["Sum up https://www.iana.org/help/example-domains in one line.", ["read_page"]],
  ["What is the weather in Pune right now?", ["web_search"]],
  ["Find two well reviewed CRMs for a team of five.", ["web_search"]],
  ["What changed in the latest Node.js release?", WEB],
  // Everything else is the computer's.
  ["Save the first 50 prime numbers as a CSV file.", COMPUTER],
  ["Which Python version do you have?", COMPUTER],
  ["Clean up the duplicate rows in contacts.csv.", COMPUTER],
  ["Convert notes.md in my files to a PDF.", COMPUTER],
  // Its screen, for what only a picture shows, or only a mouse does.
  ["What is on your computer's screen right now?", SCREEN],
  ["Open the Files window on the computer's desktop.", SCREEN],
  ["Draw a small circle on https://excalidraw.com for me.", BROWSER],
  // Known already.
  ["What is the capital of France?", []],
];

export default requests.map(([message, first]) =>
  defineEval({
    description: `${first.join(" or ") || "no tool"}: ${message}`,
    tags: ["tools"],
    async test(t) {
      if (missing.length) return t.skip(NO_MODEL);
      const { view } = await t.send(message);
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
