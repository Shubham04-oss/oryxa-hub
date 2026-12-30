// The part of agent/tools/ask_agent.ts that waits. A module of its own: eve builds it apart from the rest,
// where nothing of Node's may be imported but what a step alone uses.
import type { WorkflowStepToolContext, WorkflowToolContext } from "eve/tools";
import { createHook, FatalError, sleep } from "eve/workflow";
import { ASKED_BY, type AskedEnd, askedChat, PASSED_ON } from "#lib/asked.ts";
import { personOf } from "#lib/auth-person.ts";
import { agentsOf, meantAgent, noSuchAgent } from "#lib/hub-routes.ts";
import { FROM_AGENT } from "#lib/session-view.ts";
import hub from "../channels/hub.ts";

/** Which of their agents, by its id and the name the person is shown, and what it is to do. */
export type Work = { id: string; agent: string; task: string };

/** Begins the other agent's own chat with the task, as this very person, and gives its name. */
async function give(ctx: WorkflowStepToolContext, input: Work, token: string) {
  "use step";
  const caller = ctx.session.auth.current;
  const person = personOf(caller);
  if (!person || !caller) throw new FatalError("Only a signed-in person's agent can do this.");
  const agents = await agentsOf(person);
  const one = meantAgent(agents, input);
  // Whether it may be given work at all is the tool's policy, which eve asks again after a yes.
  if (!one) throw new FatalError(noSuchAgent(agents));
  const auth = {
    ...caller,
    attributes: { ...caller.attributes, agent_id: one.id, [ASKED_BY]: token },
  };
  await ctx
    .to(hub, { chat: askedChat(token), agent: one.id, title: input.task })
    .send(`${FROM_AGENT}\n\n${input.task}`, {
      auth,
      context: [PASSED_ON],
      idempotencyKey: token,
      metadata: { [ASKED_BY]: token },
    });
  return one.name;
}

/** The person stopped this reply, so what it had asked for stops too. */
async function stop(ctx: WorkflowStepToolContext, token: string) {
  "use step";
  await ctx
    .to(hub, { chat: askedChat(token), stop: true })
    .send("", { auth: ctx.session.auth.current });
}

/** Gives the work, and waits for what it comes to. */
export async function giveWork(input: Work, ctx: WorkflowToolContext) {
  "use workflow";
  // Waits without holding one of the hub's few places for a step, which the other agent needs too.
  const token = `asked:${ctx.session.id}:${ctx.callId}`;
  using end = createHook<AskedEnd>({ token });
  await end.getConflict();
  const agent = await give(ctx, input, token);
  const stopped = new Promise<"stopped">((resolve) => {
    // It can have come while that chat was still beginning.
    if (ctx.abortSignal.aborted) resolve("stopped");
    else ctx.abortSignal.addEventListener("abort", () => resolve("stopped"), { once: true });
  });
  const late = sleep("30m").then(() => "late" as const);
  const how = await Promise.race([end, stopped, late]);
  if (how === "stopped") {
    await stop(ctx, token);
    return { agent, problem: "It was stopped." };
  }
  if (how === "late") {
    return { agent, problem: "It is still at it. Its answer will be in its own chat." };
  }
  return { agent, ...how };
}
