// Which tools the person's own Claude reaches for (ORY-426), through this app's own driver, with the words
// and tools that a real hub gives it: `pnpm --filter @oryxa-hub/desktop eval [times] [pattern of the request]`.
// It uses the plan of whoever is signed in to Claude Code here, and needs the hub's test database
// (HUB_TEST_DATABASE_URL). No tool of the hub's runs: their answers are played (evals/requests.ts). The
// app's own web search is real.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Options, query } from "@anthropic-ai/claude-agent-sdk";
import { long, quick, type Request, requests, type Step } from "../../../evals/requests.ts";
import { claude } from "./claude.ts";
import type { HubTool } from "./driver.ts";

const [times = "1", only = ""] = process.argv.slice(2);
/** Chats at once, and how long one may take. */
const AT_ONCE = 6;
const LONGEST_MS = 180_000;

const asked = [...requests, ...quick, ...long].filter(({ say }) => new RegExp(only).test(say));
if (!(Number(times) >= 1) || !asked.length)
  throw new Error("Say how many times first, then a pattern that a request matches.");

// Run from inside a Claude Code session, that one's settings would be this one's.
for (const name of Object.keys(process.env))
  if (/^(CLAUDE|ANTHROPIC)/.test(name) && name !== "CLAUDE_CONFIG_DIR") delete process.env[name];

const folder = mkdtempSync(join(tmpdir(), "oryxa-tools-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
process.on("SIGINT", () => process.exit(130));

/** What a real hub sends the Mac with a message, saved by a test of the whole hub. */
const saved = join(folder, "told.json");
const root = fileURLToPath(new URL("../../..", import.meta.url));
const pattern = "--test-name-pattern=what the Mac is told";
const hub = spawnSync(process.execPath, ["--test", pattern, "test/mac-turn.test.ts"], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, HUB_TOLD: saved },
});
if (!existsSync(saved))
  throw new Error(`The hub did not say what it tells the Mac:\n${hub.stdout}`);
/** `found`: what a real search for each of the hub's own that are in no list gives, by its name. */
type Told = { about: string; tools: Omit<HubTool, "run">[]; found: Record<string, unknown> };
const told: Told = JSON.parse(readFileSync(saved, "utf8"));

const models = new Set<string>();
// Cloud work, as it is until the person picks their Mac: Claude Code gets no shell and no files here, so
// it needs no sandbox, which not every machine has. This ends the run if that ever stops being so.
const driver = claude(() => folder, ((given: { prompt: never; options: Options }) => {
  const own = given.options.tools as string[];
  if (own.some((tool) => !["WebSearch", "WebFetch", "AskUserQuestion"].includes(tool)))
    throw new Error("a tool of this machine's was offered");
  // Nor does it leave its chats among those of whoever is signed in.
  const options = { ...given.options, sandbox: { enabled: false }, persistSession: false };
  const chat = query({ ...given, options });
  const messages = chat[Symbol.asyncIterator].bind(chat);
  chat[Symbol.asyncIterator] = async function* () {
    for await (const message of { [Symbol.asyncIterator]: messages }) {
      if (message.type === "system" && message.subtype === "init") models.add(message.model);
      yield message;
    }
  };
  return chat;
}) as typeof query);
const { status } = await driver.check();
if (status !== "ready") throw new Error(`Claude Code is not ready here: ${status}`);

/** What it did with one request, until it was done, or with its first tool where only that counts. */
function put({ say, answers = {}, wrong, first }: Request) {
  let resolve = (_: { steps: Step[]; words: string; fault?: string }) => {};
  const over = new Promise<Parameters<typeof resolve>[0]>((done) => {
    resolve = done;
  });
  const steps: Step[] = [];
  // A page's address is asked about only after the read is told of, so those run to the end as well.
  const whole = wrong || first.includes("web_search") || first.includes("read_page");
  let words = "";
  const end = (fault?: string) => {
    clearTimeout(late);
    session.close();
    resolve({ steps, words, ...(fault && { fault }) });
  };
  const took = (tool: string, input: Record<string, unknown>) => {
    steps.push({ tool, input });
    if (!whole) end();
  };
  const session = driver.open({
    folder,
    cloud: true,
    // The app asks before a page whose address nobody gave: the agent made it up.
    ask: async ({ detail }) => {
      end(`went to an address nobody gave: ${detail}`);
      return false;
    },
    choose: async () => {
      took("ask_question", {});
      return undefined;
    },
    tools: () =>
      told.tools.map((tool) => ({
        ...tool,
        run: async (input) => {
          took(tool.name, input as Step["input"]);
          // As link.ts hands on what the hub answers.
          const wants =
            /remind|schedul|alarm|recur|repeat|every|daily|weekly|later|at a time/i.test(
              JSON.stringify(input),
            )
              ? "schedules"
              : "manage_agents";
          const played = tool.name === "eve__search" ? JSON.stringify(told.found[wants]) : "Done.";
          return { output: answers[tool.name]?.(input as Step["input"]) ?? played, isError: false };
        },
      })),
    emit(event) {
      if (event.type === "text") words += event.text;
      if (event.type === "end") end(event.end === "done" ? undefined : `ended: ${event.end}`);
      if (event.type !== "call") return;
      if (event.call.kind === "web") took("web_search", { query: event.call.text });
      if (event.call.kind === "page") took("read_page", { url: event.call.text });
    },
  });
  const late = setTimeout(() => end("took too long"), LONGEST_MS);
  session.send(say, { about: told.about, permission: "do_anything", paused: false });
  return over;
}

const misses = asked.map((): string[] => []);
const queue = asked.flatMap((_, n) => Array.from({ length: Number(times) }, () => n));
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
      const request = asked[n] as Request;
      const { steps, words, fault } = await put(request);
      const tools = steps.map(({ tool }) => tool);
      const [one] = tools;
      const right = request.first.length ? one && request.first.includes(one) : !one;
      const why =
        fault ??
        (right
          ? request.wrong?.(steps)
          : `wanted ${request.first.join(" or ") || "no tool"} first, got ${one ?? "none"}`);
      if (why)
        misses[n]?.push(
          `${why}\n       ${tools.join(", ") || "no tool"}. Said: ${words.trim().slice(0, 200)}`,
        );
    }
  }),
);
for (const [n, { say }] of asked.entries()) {
  const missed = misses[n] ?? [];
  console.log(
    `${missed.length ? "MISS" : "ok  "} ${Number(times) - missed.length}/${times}  ${say}`,
  );
  for (const why of missed) console.log(`     ${why}`);
}
// The bar for jobs: no quick one becomes a job, and nine of the ten long ones do.
for (const [name, group] of Object.entries({ quick, long })) {
  const missed = asked.flatMap((one, n) => (group.includes(one) ? [misses[n]?.length ?? 0] : []));
  if (missed.length)
    console.log(
      `${name}: ${missed.filter((count) => !count).length} of ${missed.length} right each time`,
    );
}
const all = asked.length * Number(times);
console.log(`${all - misses.flat().length} of ${all} right, on ${[...models].join(", ")}`);
process.exit(misses.flat().length ? 1 : 0);
