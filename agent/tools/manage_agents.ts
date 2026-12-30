import { HttpError } from "eve/channels/auth";
import { defineTool } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { agentIn, agentOf, mainAlone } from "#lib/agents.ts";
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
    id: z.string().optional().describe("Which one, from list. change and remove need it."),
    agent: z
      .string()
      .optional()
      .describe("The name it has now, which the person is shown. change and remove need it."),
    name: z.string().optional().describe("A name for a new one, or a new name for this one."),
    job: z.string().optional().describe("What it is for, in a few words."),
    instructions: z
      .string()
      .max(MOST_INSTRUCTIONS)
      .optional()
      .describe("How it should work. They replace all it had, so keep what still holds."),
    permission: z
      .enum(["ask", "do_anything"])
      .optional()
      .describe("ask: it asks before it changes anything, as every new one does. For change only."),
    on: z.boolean().optional().describe("false turns it off, true on again. For change only."),
  })
  // The app's own checks, before anyone is asked to approve a change that would fail.
  .superRefine((input, ctx) => {
    const { action, id, agent, ...given } = input;
    const wrong = (message: string) => ctx.addIssue({ code: "custom", message });
    const has = (key: keyof typeof given) => given[key] !== undefined;
    const any = Object.values(given).some((value) => value !== undefined);
    const one = action === "change" || action === "remove";
    if ([id, agent].some((value) => one !== (value !== undefined))) {
      wrong("id and agent are for change and remove, which need both.");
    }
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

/** One of them as the model reads it. Instructions that a chat cannot change would only fill it. */
const told = ({ id, kind, name, job, instructions, permission, paused }: AgentRow) => ({
  ...(kind === "main" && { main: true }),
  ...{ id, name, job },
  instructions:
    instructions.length > MOST_INSTRUCTIONS
      ? `(${instructions.length} characters, too long for a chat. They are on that agent's page.)`
      : instructions,
  ...{ permission, on: !paused },
});

const plain = (name = "") => name.trim().toLowerCase();
/**
 * The one that is meant, by its id and by the name on the card. A card can wait for days, and another
 * may have that name by then: the yes was not to that one.
 */
const meant = (agents: AgentRow[], { id, agent }: Input) =>
  agents.find((one) => one.id === id && plain(one.name) === plain(agent));
const unknown = (agents: AgentRow[]) =>
  `They have no such agent. List them again: they have ${agents.map(({ name }) => JSON.stringify(name)).join(", ")}.`;

/** Why this would fail, before anyone is asked for a yes to it. */
async function problem(person: Person, input: Input): Promise<string | null> {
  const { action, name } = input;
  const agents = await agentsOf(person);
  const one = meant(agents, input);
  if (action !== "create" && !one) return unknown(agents);
  if (action === "remove" && one?.kind === "main") return "The main agent cannot be removed.";
  if (action === "create" && agents.length >= MOST_AGENTS) {
    return `They have ${MOST_AGENTS} agents, which is the most.`;
  }
  if (input.instructions !== undefined && (one?.instructions.length ?? 0) > MOST_INSTRUCTIONS) {
    return "Its instructions are too long to change from a chat. They can do it on that agent's page.";
  }
  // ponytail: a few letters outside English are one to the database and two here: then the change fails
  // after its yes. Or the other way round: then a name that the app's page would take is refused.
  const taken = agents.some((other) => other !== one && plain(other.name) === plain(name));
  return name !== undefined && taken ? "Another of their agents has that name already." : null;
}

/** Every change waits for a yes, on `do_anything` too: it sets what an agent may do alone. */
const request: ApprovalPolicy<Input> = async ({ session, toolInput }) => {
  const denied = (reason: string) => ({ type: "denied" as const, reason });
  const { current } = session.auth;
  const person = personOf(current);
  if (!person) return denied("Only a signed-in person's agent can do this.");
  if (!mainAlone(current, await agentOf(person, agentIn(current)))) {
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
    "(create) one, change, rename or turn one off or on, or remove one. Only their main agent can, " +
    "in a chat of their own with it, and only when they ask. They are shown each change, and it waits " +
    "for their yes.",
  inputSchema,
  label: {
    start: ({ action }) => (action === "list" ? "Looking at your agents" : "Changing your agents"),
    complete: ({ action }) => (action === "list" ? "Looked at your agents" : "Changed your agents"),
  },
  approval: {
    request,
    response: onlyTheRequester,
    // Every change in full, so nobody approves blind, and what it may do alone before all that can be
    // long: a card shows a few lines, then scrolls. No name in the heading, which ends at the first "?".
    prompt: ({ input: { action, agent, name, job, instructions, permission, on } }) => {
      const line = (label: string, value?: string) =>
        value === undefined ? [] : [`${label}: ${inside(value.trim()) || "cleared"}`];
      const isNew = action === "create";
      const alone =
        permission === "ask" ? "asks you first" : "may change things without asking you";
      return [
        `${isNew ? "Make a new agent" : `${action === "remove" ? "Remove" : "Change"} one of your agents`}?`,
        // On one line, so that a name full of line breaks cannot push the next ones out of sight.
        ...line("Agent", agent?.replace(/[\s\u0085]+/g, " ")),
        ...line("Permission", permission && alone),
        ...line("Switched", on === undefined ? undefined : on ? "on" : "off"),
        ...line(isNew ? "Name" : "New name", name),
        ...line("Job", job),
        ...line(isNew ? "Instructions" : "New instructions, in place of all it had", instructions),
        ...(action === "remove" ? ["Your main agent goes on with its chats."] : []),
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
    const one = meant(agents, input);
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
