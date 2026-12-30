import { HttpError } from "eve/channels/auth";
import { defineTool } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { agentIn, agentOf, sharedIn } from "#lib/agents.ts";
import { inside } from "#lib/apps.ts";
import { type Person, personOf } from "#lib/auth-person.ts";
import { publish } from "#lib/events.ts";
import {
  type AgentRow,
  agentChange,
  agentsOf,
  changeAgent,
  MOST_AGENTS,
  makeAgent,
  removeAgent,
} from "#lib/hub-routes.ts";
import { onlyTheRequester, SCHEDULED_APPROVAL_DENIED } from "#lib/permission.ts";

/** ponytail: the app takes 20,000. More than this no one reads on a card before a yes. */
const MOST_INSTRUCTIONS = 4000;

const inputSchema = z
  .strictObject({
    action: z.enum(["list", "create", "change", "remove"]),
    agent: z.string().optional().describe("Whose name it has now. change and remove need it."),
    name: z.string().optional().describe("Its name, or its new one. create needs it."),
    job: z.string().optional().describe("What it is for, in a few words."),
    instructions: z
      .string()
      .max(MOST_INSTRUCTIONS)
      .optional()
      .describe("How it should work. They replace all it had, so list them first."),
    permission: z
      .enum(["ask", "do_anything"])
      .optional()
      .describe("ask: it asks before it changes anything, as every new one does. For change only."),
    on: z.boolean().optional().describe("false turns it off, true on again. For change only."),
  })
  // The app's own checks, before anyone is asked to approve a change that would fail.
  .superRefine((input, ctx) => {
    const { action, agent, ...given } = input;
    const wrong = (message: string) => ctx.addIssue({ code: "custom", message });
    const has = (key: keyof typeof given) => given[key] !== undefined;
    const any = Object.values(given).some((value) => value !== undefined);
    const names = action === "change" || action === "remove";
    if (names !== (agent !== undefined)) wrong("agent is for change and remove, which need it.");
    if (any && (action === "list" || action === "remove")) wrong(`${action} takes no such thing.`);
    if (action === "change" && !any) wrong("Name at least one thing to change.");
    if (action === "create" && !has("name")) wrong("A new agent needs a name.");
    if (action === "create" && (has("permission") || has("on"))) {
      wrong("A new agent is on, and asks first. Change it once it is made, if they want that.");
    }
    try {
      if (any) changeIn(input);
    } catch (error) {
      if (!HttpError.is(error)) throw error;
      wrong(error.message);
    }
  });
type Input = z.infer<typeof inputSchema>;

/** What to set, through the checks of the app's own page. */
const changeIn = ({ name, job, instructions, permission, on }: Input) =>
  agentChange(
    Object.fromEntries(
      Object.entries({
        ...{ name, job, instructions, permission },
        state: on === undefined ? undefined : on ? "idle" : "paused",
      }).filter(([, value]) => value !== undefined),
    ),
  );

/** One of them as the model reads it, without its id. */
const told = ({ kind, name, job, instructions, permission, paused }: AgentRow) => ({
  ...(kind === "main" && { main: true }),
  ...{ name, job, instructions, permission, on: !paused },
});

const plain = (name = "") => name.trim().toLowerCase();
const called = (agents: AgentRow[], name?: string) =>
  agents.find((one) => plain(one.name) === plain(name));
const unknown = (agents: AgentRow[]) =>
  `They have no agent of that name, only ${agents.map(({ name }) => JSON.stringify(name)).join(", ")}.`;

/** Why this would fail, before anyone is asked for a yes to it. */
async function problem(person: Person, { action, agent, name }: Input): Promise<string | null> {
  const agents = await agentsOf(person);
  const one = called(agents, agent);
  if (action !== "create" && !one) return unknown(agents);
  if (action === "remove" && one?.kind === "main") return "The main agent cannot be removed.";
  if (action === "create" && agents.length >= MOST_AGENTS) {
    return `They have ${MOST_AGENTS} agents, which is the most.`;
  }
  const other = name === undefined ? undefined : called(agents, name);
  return other && other !== one ? "Another of their agents has that name already." : null;
}

/** Every change waits for a yes, on `do_anything` too: it sets what an agent may do alone. */
const request: ApprovalPolicy<Input> = async ({ session, toolInput }) => {
  const denied = (reason: string) => ({ type: "denied" as const, reason });
  const { current } = session.auth;
  const person = personOf(current);
  if (!person) return denied("Only a signed-in person's agent can do this.");
  // In a shared chat others read the answer, and had a hand in what was asked.
  if (sharedIn(current) || !(await agentOf(person, agentIn(current)))?.main) {
    return denied("Only their main agent can do this, in a chat of their own with it.");
  }
  const input = toolInput as Input;
  if (input.action === "list") return "not-applicable";
  if (session.schedule !== undefined) return SCHEDULED_APPROVAL_DENIED;
  const reason = await problem(person, input);
  return reason === null ? "user-approval" : denied(reason);
};

export default defineTool({
  // Rarely needed: found with eve__search, and called through eve__tool.
  deferred: true,
  description:
    "The person's own agents, each with its own name, job, instructions and chats: list them, make " +
    "(create) one, change, rename or turn one off or on, or remove one. You are the main one. Only " +
    "when they ask for it; they are shown each change, and it waits for their yes.",
  inputSchema,
  label: {
    start: ({ action }) => (action === "list" ? "Looking at your agents" : "Changing your agents"),
    complete: ({ action }) => (action === "list" ? "Looked at your agents" : "Changed your agents"),
  },
  approval: {
    request,
    response: onlyTheRequester,
    // Every change in full, so nobody approves blind.
    prompt: ({ input: { action, agent, name, job, instructions, permission, on } }) => {
      const quoted = `"${inside((action === "create" ? name : agent)?.trim() ?? "")}"`;
      if (action === "remove") {
        return `Remove your agent ${quoted}?\nYour main agent goes on with its chats.`;
      }
      const line = (label: string, value?: string) =>
        value === undefined ? [] : [`${label}: ${inside(value.trim()) || "cleared"}`];
      return [
        action === "create" ? `Make a new agent called ${quoted}?` : `Change your agent ${quoted}?`,
        ...line("Name", action === "create" ? undefined : name),
        ...line("Job", job),
        ...line(
          "Permission",
          permission &&
            (permission === "ask" ? "asks you first" : "may change things without asking you"),
        ),
        ...line("Switched", on === undefined ? undefined : on ? "on" : "off"),
        ...line("Instructions", instructions),
      ].join("\n");
    },
  },
  async execute(input, ctx) {
    const person = personOf(ctx.session.auth.current);
    if (!person) throw new Error("Only a signed-in person's agent can do this.");
    const agents = await agentsOf(person);
    if (input.action === "list") return { agents: agents.map(told) };
    // The same code and the same events as the app's own page.
    if (input.action === "create") {
      const { row, event } = await makeAgent(person, changeIn(input));
      await publish(event);
      return { made: told(row) };
    }
    const one = called(agents, input.agent);
    if (!one) throw new Error(unknown(agents));
    if (input.action === "remove") {
      await publish(await removeAgent(person, one.id));
      return { removed: one.name };
    }
    const { row, event } = await changeAgent(person, one.id, changeIn(input));
    if (event) await publish(event);
    return { changed: told(row) };
  },
});
