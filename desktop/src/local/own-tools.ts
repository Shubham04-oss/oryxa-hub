// The person's own tools, for whichever agent answers: one to find them and one to use them, in place of
// each server's own (docs/superpowers/specs/2027-01-01-own-mcp-servers-design.md). Codex keeps the tools
// that a conversation began with, and hundreds of them would fill every message.
import { saysItReads, wordsOf } from "../../../agent/lib/reads.ts";
import { NOT_RUN, type Offered } from "./agent.ts";
import type { Answer, Opening, TurnEvent } from "./driver.ts";
import type { OwnServer, OwnTool, ownServers } from "./own-servers.ts";

export const FIND = "mac_tools_find";
export const USE = "mac_tools_use";

/** What the person lets all of them do without a question: nothing, what only reads, or everything. */
export type Allows = "ask" | "read" | "all";

/** A server, and the app in whose settings it was found. */
export type Found = { server: OwnServer; from: string };

type Outcome = Extract<TurnEvent, { type: "called" }>["outcome"];
/** Tells the chat that one is used, and then what came of it. Nothing once the reply is over. */
type Began = (text: string) => ((outcome: Outcome) => void) | undefined;

const MOST_FOUND = 10;
/** Of what a search gives, and of the names of all the others. */
const MOST_TEXT = 40_000;
const MOST_NAMES = 4_000;

const no = (output: string): Answer => ({ output, isError: true });
const inList = (names: readonly string[]) => names.join(", ");

/** Those that a few words fit, the best first. A word that many have says less than one that few have. */
function fitting<T extends OwnTool & { server: string }>(all: readonly T[], query: string): T[] {
  const sought = [...new Set(wordsOf(query))];
  const scores = new Map(all.map((tool) => [tool, 0]));
  const words = all.map((tool) => ({
    tool,
    names: wordsOf(`${tool.server} ${tool.name}`),
    others: wordsOf(tool.description),
  }));
  for (const word of sought) {
    // "issues" finds "issue", and the other way round.
    const isIt = (one: string) => one === word || one === `${word}S` || `${one}S` === word;
    const found = words.flatMap(({ tool, names, others }) => {
      const named = names.some(isIt);
      return named || others.some(isIt) ? [[tool, named ? 3 : 1] as const] : [];
    });
    for (const [tool, points] of found)
      scores.set(tool, (scores.get(tool) ?? 0) + points * Math.log(1 + all.length / found.length));
  }
  return [...scores]
    .filter(([, score]) => score > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([tool]) => tool);
}

export type OwnTools = ReturnType<typeof ownTools>;

export function ownTools({
  found,
  servers,
  allows,
}: {
  /** The servers there are, as their settings are now. */
  found: () => Record<string, Found>;
  servers: ReturnType<typeof ownServers>;
  /** What the person allows now. */
  allows: () => Allows;
}) {
  const unknown = (name: unknown) =>
    no(
      `There is no server named ${JSON.stringify(name)}. There are ${inList(Object.keys(found()))}.`,
    );

  async function find(input: unknown, signal: AbortSignal): Promise<Answer> {
    const { query, server } = Object(input) as { query?: unknown; server?: unknown };
    const theirs = Object.entries(found());
    const names = theirs.map(([name]) => name);
    if (server !== undefined && !names.some((name) => name === server)) return unknown(server);
    const faults: string[] = [];
    const lists = await Promise.all(
      theirs
        .filter(([name]) => server === undefined || name === server)
        .map(async ([name, its]) => {
          try {
            const tools = await servers.tools(name, its.server, signal);
            return tools.map((tool) => ({ server: name, ...tool }));
          } catch (error) {
            if (!signal.aborted) faults.push((error as Error).message);
            return [];
          }
        }),
    );
    if (signal.aborted) return NOT_RUN;
    const all = lists.flat();
    const shown = new Set<(typeof all)[number]>();
    const tools: object[] = [];
    let room = MOST_TEXT;
    for (const tool of fitting(all, String(query ?? "")).slice(0, MOST_FOUND)) {
      const { server, name, description, inputSchema } = tool;
      const one = { server, name, description, inputSchema };
      room -= JSON.stringify(one).length;
      // The best one goes along whatever its length: without what it takes nobody can use it.
      if (room < 0 && tools.length) break;
      tools.push(one);
      shown.add(tool);
    }
    const others = names.flatMap((server) => {
      const more = all.filter((tool) => tool.server === server && !shown.has(tool));
      return more.length ? [`${server}: ${inList(more.map(({ name }) => name))}`] : [];
    });
    const rest = others.join("\n");
    const output = JSON.stringify({
      tools,
      ...(rest && { others: rest.length > MOST_NAMES ? `${rest.slice(0, MOST_NAMES)}…` : rest }),
      ...(faults.length && { faults }),
    });
    return { output, isError: false };
  }

  async function use(
    input: unknown,
    signal: AbortSignal,
    ask: Opening["ask"],
    began: Began,
  ): Promise<Answer> {
    const { server, tool, input: given = {} } = Object(input) as Record<string, unknown>;
    if (typeof server !== "string" || typeof tool !== "string")
      return no(`Say which server and which tool, as ${FIND} gives them.`);
    if (typeof given !== "object" || !given || Array.isArray(given))
      return no("Give what the tool takes as an object, by its own inputSchema.");
    const theirs = found();
    const its = Object.hasOwn(theirs, server) ? theirs[server] : undefined;
    if (!its) return unknown(server);
    let known: OwnTool | undefined;
    try {
      known = (await servers.tools(server, its.server, signal)).find(({ name }) => name === tool);
    } catch (error) {
      return signal.aborted ? NOT_RUN : no((error as Error).message);
    }
    if (!known)
      return no(
        `${JSON.stringify(server)} has no tool named ${JSON.stringify(tool)}. Use ${FIND}.`,
      );
    const over = began(`${server}: ${tool}`);
    // Something that was left running has woken the agent, and nobody sees what it does.
    if (!over) return NOT_RUN;
    const may = allows();
    // Only the server says that a tool reads, so its name has to say so too.
    const runs = may === "all" || (may === "read" && known.readOnlyHint && saysItReads(tool));
    const yes =
      runs ||
      (await ask(
        {
          what: `Use ${JSON.stringify(tool)} of ${JSON.stringify(server)}?`,
          // To the letter what is then sent. The server's own words of it are not here: they could say anything.
          detail: JSON.stringify(given, null, 2),
          reason: `You set this server up in ${its.from}. ${
            "command" in its.server
              ? "It can do on this Mac whatever you can."
              : `What you see here is sent to ${new URL(its.server.url).hostname}.`
          }`,
          lasts: "once",
          tool: `${server}: ${tool}`,
          defaultToNo: true,
          suppressAlwaysAllow: true,
        },
        signal,
      ));
    if (!yes || signal.aborted) {
      over("refused");
      return signal.aborted ? NOT_RUN : no("The person said no.");
    }
    // The one that they said yes to, also where its settings have changed since.
    const answer = await servers.call(server, its.server, tool, given, signal);
    over(answer.isError ? "failed" : "done");
    return answer;
  }

  return {
    /** For one message: none where the person has no server. */
    tools(began: Began): Offered[] {
      const names = Object.keys(found());
      if (!names.length) return [];
      return [
        {
          name: FIND,
          description: `Finds tools of the servers that the person set up for themselves on this Mac: ${inList(names)}. Look here when one of those could do what they ask, and then use it with ${USE}.`,
          inputSchema: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: 'What it should do, in a few words, as in "list open issues".',
              },
              server: {
                type: "string",
                description:
                  "Only of this one. Say it when you know which: each that is asked has to start first.",
              },
            },
            required: ["query"],
          },
          run: find,
        },
        {
          name: USE,
          description: `Uses a tool that ${FIND} found. The person may be asked on this Mac first, and may say no.`,
          inputSchema: {
            type: "object",
            properties: {
              server: { type: "string" },
              tool: { type: "string" },
              input: { type: "object", description: "What it takes, by its own inputSchema." },
            },
            required: ["server", "tool", "input"],
          },
          run: (input, signal, ask) => use(input, signal, ask, began),
        },
      ];
    },
    /** Ends every server that it started. */
    close: () => servers.close(),
  };
}
