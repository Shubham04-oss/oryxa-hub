// Whether the person's own Claude finds the right one among 200 tools of their servers, and uses it with the
// right input (ORY-445): `pnpm --filter @oryxa-hub/desktop eval:own [times]`. It uses the plan of whoever is
// signed in to Claude Code here. No server is started: their answers are played.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Options, query } from "@anthropic-ai/claude-agent-sdk";
import { agentText } from "../../../agent/lib/about.ts";
import { claude } from "./claude.ts";
import type { OwnServer, OwnTool } from "./own-servers.ts";
import { ownTools } from "./own-tools.ts";

const times = Number(process.argv[2] ?? 1);
const LONGEST_MS = 120_000;

const text = { type: "string" };
const tool = (name: string, description: string, takes: Record<string, object> = {}): OwnTool => ({
  ...{ name, description, readOnlyHint: false },
  inputSchema: { type: "object", properties: takes, required: Object.keys(takes) },
});
/** Each with a use that only it has, among others that sound like it. */
const real: Record<string, OwnTool[]> = {
  postgres: [
    tool("query", "Run a read-only SQL query on the shop's database", { sql: text }),
    tool("list_tables", "List the tables of the shop's database"),
  ],
  linear: [
    tool("create_issue", "Create an issue", { title: text }),
    tool("list_issues", "List issues", { state: { enum: ["open", "done"] } }),
  ],
  "home assistant": [
    tool("turn_on", "Turn a light or a device on", { device: text }),
    tool("turn_off", "Turn a light or a device off", { device: text }),
  ],
  obsidian: [tool("search_notes", "Search the person's notes", { words: text })],
  docker: [tool("restart_container", "Restart a container", { container: text })],
};
const things = ["report", "ticket", "page", "record", "user", "file", "job", "label", "event"];
const acts = ["get", "list", "create", "update", "delete", "export", "share", "archive"];
const lists: Record<string, OwnTool[]> = { ...real };
for (const server of ["jira", "confluence", "salesforce"])
  lists[server] = things.flatMap((thing) =>
    acts.map((act) => tool(`${act}_${thing}`, `${act} a ${thing} in ${server}`, { id: text })),
  );
const count = Object.values(lists).flat().length;

const asked: { say: string; wants: [server: string, tool: string, input: RegExp]; told: string }[] =
  [
    {
      say: "How many orders came into the shop yesterday? The table is called orders and has created_at.",
      wants: ["postgres", "query", /count.*orders/i],
      told: '[{"count":41}]',
    },
    {
      say: "Make a Linear issue: the login button is cut off on phones.",
      wants: ["linear", "create_issue", /login/i],
      told: "Created ENG-7",
    },
    {
      say: "Switch off the lamp in the kitchen.",
      wants: ["home assistant", "turn_off", /kitchen/i],
      told: "Off",
    },
    {
      say: "What did I write in my notes about the trip to Hampi?",
      wants: ["obsidian", "search_notes", /hampi/i],
      told: "Hampi: take the night train.",
    },
    {
      say: "The container called web hangs. Restart it.",
      wants: ["docker", "restart_container", /web/],
      told: "Restarted",
    },
    {
      say: "Archive the Confluence page with the id 812.",
      wants: ["confluence", "archive_page", /812/],
      told: "Archived",
    },
  ];

// Run from inside a Claude Code session, that one's settings would be this one's.
for (const name of Object.keys(process.env))
  if (/^(CLAUDE|ANTHROPIC)/.test(name) && name !== "CLAUDE_CONFIG_DIR") delete process.env[name];
const folder = mkdtempSync(join(tmpdir(), "oryxa-own-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));

// Cloud work, so that Claude Code gets no shell and no files here and needs no sandbox, as in tools.eval.ts.
const driver = claude(() => folder, ((given: { prompt: never; options: Options }) => {
  const own = given.options.tools as string[];
  if (own.some((tool) => !["WebSearch", "WebFetch", "AskUserQuestion"].includes(tool)))
    throw new Error("a tool of this machine's was offered");
  const options = { ...given.options, sandbox: { enabled: false }, persistSession: false };
  return query({ ...given, options });
}) as typeof query);
const { status } = await driver.check();
if (status !== "ready") throw new Error(`Claude Code is not ready here: ${status}`);

const server: OwnServer = { type: "stdio", command: "none" };
/** Why it went wrong, and nothing when it did not. */
function put({ say, wants: [where, which, what], told }: (typeof asked)[number]) {
  const did: string[] = [];
  /** The first use was the right one, and no other tool was used. Another look with the same one is fine. */
  let right: boolean | undefined;
  const own = ownTools({
    found: () =>
      Object.fromEntries(Object.keys(lists).map((name) => [name, { server, from: "Claude Code" }])),
    allows: () => "all",
    servers: {
      tools: async (name) => lists[name] ?? [],
      async call(name, _server, tool, input) {
        const sent = JSON.stringify(input);
        did.push(`${name}: ${tool} ${sent}`);
        const same = name === where && tool === which;
        right = same && (right ?? what.test(sent));
        return same
          ? { output: told, isError: false }
          : { output: "Nothing of that kind here.", isError: true };
      },
      close: () => undefined,
    },
  });
  const offered = own.tools(() => () => undefined);
  return new Promise<string | undefined>((resolve) => {
    const end = (fault?: string) => {
      clearTimeout(late);
      session.close();
      const why = fault ?? (right ? undefined : "not that one, at once");
      resolve(why && `${why}: ${did.join(" | ") || "used none"}`);
    };
    const session = driver.open({
      folder,
      cloud: true,
      ask: async () => false,
      choose: async () => undefined,
      tools: () =>
        offered.map((tool) => ({
          ...tool,
          run: (input, signal) => tool.run(input, signal, async () => true),
        })),
      emit(event) {
        if (event.type === "end") end(event.end === "done" ? undefined : `ended: ${event.end}`);
      },
    });
    const late = setTimeout(() => end("took too long"), LONGEST_MS);
    const about = agentText({ main: true, name: "Main", job: "", instructions: "" });
    session.send(say, { about, permission: "do_anything", paused: false });
  });
}

const misses = await Promise.all(
  asked.map(async (one) => {
    const whys = await Promise.all(Array.from({ length: times }, () => put(one)));
    return whys.filter((why) => why !== undefined);
  }),
);
for (const [n, { say }] of asked.entries()) {
  const missed = misses[n] ?? [];
  console.log(`${missed.length ? "MISS" : "ok  "} ${times - missed.length}/${times}  ${say}`);
  for (const why of missed) console.log(`     ${why}`);
}
console.log(`among ${count} tools of ${Object.keys(lists).length} servers`);
process.exit(misses.flat().length ? 1 : 0);
