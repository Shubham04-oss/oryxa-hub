import { defineWorkflowTool } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { agentIn, agentOf, mainAlone } from "#lib/agents.ts";
import { inside } from "#lib/apps.ts";
import { personOf } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import { giveWork, type Work } from "#lib/give-work.ts";
import { agentsOf, meantAgent, noSuchAgent } from "#lib/hub-routes.ts";
import { seatOf } from "#lib/mac-model.ts";
import { onlyTheRequester } from "#lib/permission.ts";

const inputSchema = z.strictObject({
  id: z.string().describe("Which one, as you were told of them or from manage_agents."),
  agent: z.string().describe("Its name, which the person is shown."),
  task: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe("What to do, with all it needs to know: it sees nothing of this chat."),
});

/**
 * The other agent keeps its own permission, and asks for its own changes. So a yes is needed here only
 * where it may do alone what this one may not: giving it work would be the way around that.
 */
const request: ApprovalPolicy<Work> = async ({ session, toolInput }) => {
  const denied = (reason: string) => ({ type: "denied" as const, reason });
  const { current } = session.auth;
  const person = personOf(current);
  if (!person || !mainAlone(current, await agentOf(person, agentIn(current)))) {
    return denied("Only their main agent can do this, in a chat of their own with it.");
  }
  if (session.schedule !== undefined) {
    return denied("A scheduled run cannot give another agent work; say so in your answer.");
  }
  if (seatOf(current)) {
    return denied("On their own Claude or Codex this goes through `jobs`: `start`, with `agent`.");
  }
  const agents = await agentsOf(person);
  const one = meantAgent(agents, toolInput ?? {});
  if (!one) return denied(noSuchAgent(agents));
  if (one.kind === "main") return denied("That is you.");
  if (one.paused) return denied(`${JSON.stringify(one.name)} is off, so it takes no work.`);
  const mine = agents.find(({ kind }) => kind === "main")?.permission;
  return one.permission === "do_anything" && mine !== "do_anything"
    ? "user-approval"
    : "not-applicable";
};

export default defineWorkflowTool({
  // Rarely needed: what the main agent is told of their other agents names it.
  deferred: true,
  description:
    "Give one of the person's other agents some work, and get its answer back here. It works in a " +
    "chat of its own, with its own job, instructions and permission.",
  inputSchema,
  label: {
    start: ({ agent }) => `Asking ${agent}`,
    complete: ({ agent }) => `Asked ${agent}`,
  },
  approval: {
    request,
    response: onlyTheRequester,
    prompt: ({ input: { agent, task } }) =>
      [
        "Give one of your agents this work?",
        `Agent: ${cleanText(agent, 100)}`,
        "Permission: may change things without asking you",
        `Work: ${inside(task.trim())}`,
      ].join("\n"),
  },
  execute: giveWork,
});
