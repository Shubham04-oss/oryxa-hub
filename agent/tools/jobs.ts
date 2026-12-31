import { defineDynamic, defineTool } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as z from "zod";
import { agentIn, agentOf, mainAlone, sharedIn } from "#lib/agents.ts";
import { inside } from "#lib/apps.ts";
import { personOf } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import { agentsOf, meantAgent, noSuchAgent } from "#lib/hub-routes.ts";
import { JobRefused, startJob } from "#lib/job.ts";
import { seatOf, worksInCloud } from "#lib/mac-model.ts";
import { onlyTheRequester } from "#lib/permission.ts";

const words = (most: number) => z.string().trim().min(1).max(most).optional();
const inputSchema = z
  .strictObject({
    action: z.enum(["start"]),
    title: words(80).describe("For start: what the job is, in a few words. The person sees it."),
    brief: words(4_000).describe(
      "For start: what to do, and what to come back with. It sees nothing of this chat but the " +
        "person's newest message, which goes along by itself, so say all else that it needs.",
    ),
    browser: z
      .literal(true)
      .optional()
      .describe(
        "For start: it is to open pages for the person to see, or to click, type or sign in there. " +
          "Only one job has the browser at a time. Not for searching and reading.",
      ),
    agent: z
      .strictObject({
        id: z.string().describe("Which one, as you were told of them."),
        name: z.string().describe("Its name, which the person is shown."),
      })
      .optional()
      .describe("For start: another of their agents, whose work this is. Leave out for your own."),
  })
  .superRefine(({ action, title, brief }, ctx) => {
    const wrong = (message: string) => ctx.addIssue({ code: "custom", message });
    if (action === "start" && !(title && brief)) wrong("start needs title and brief.");
  });
type Input = z.infer<typeof inputSchema>;

/**
 * A job is the agent's own work with its own permission, so to begin one asks nothing. Another agent of
 * theirs that may do more alone than this one gets work only by the person's yes, as with ask_agent.
 */
const request: ApprovalPolicy<Input> = async ({ session, toolInput }) => {
  const denied = (reason: string) => ({ type: "denied" as const, reason });
  const { current } = session.auth;
  const person = personOf(current);
  if (!person || !seatOf(current)) return denied("Only their own Claude or Codex can use jobs.");
  if (session.schedule !== undefined)
    return denied("A scheduled run has no jobs: do the work here, in this run.");
  if (current?.attributes.in_job)
    return denied("This is a job itself, and a job has none of its own: do the work here.");
  if (sharedIn(current))
    return denied("Not in a chat that works for a shared one: do the work here.");
  if (!toolInput?.agent) return "not-applicable";
  if (!mainAlone(current, await agentOf(person, agentIn(current))))
    return denied("Only their main agent gives work to another one.");
  const agents = await agentsOf(person);
  const { id, name } = toolInput.agent;
  const one = meantAgent(agents, { id, agent: name });
  if (!one) return denied(noSuchAgent(agents));
  if (one.kind === "main") return denied("That is you: leave agent out.");
  if (one.paused) return denied(`${JSON.stringify(one.name)} is off, so it takes no work.`);
  const mine = agents.find(({ kind }) => kind === "main")?.permission;
  return one.permission === "do_anything" && mine !== "do_anything"
    ? "user-approval"
    : "not-applicable";
};

const jobs = defineTool({
  description:
    "Work that goes on beside this chat, in a chat of its own, while you and the person talk on. " +
    "start: anything they would have to wait for. It answers at once; say in one line that you are on " +
    "it, and end your reply. You are told here by yourself when it has ended, so never wait or look again and again.",
  inputSchema,
  label: {
    start: () => "Starting a job",
    complete: () => "Started a job",
  },
  approval: {
    request,
    response: onlyTheRequester,
    prompt: ({ input: { agent, title = "", brief = "" } }) =>
      [
        "Give one of your agents this work?",
        `Agent: ${cleanText(agent?.name ?? "", 100)}`,
        "Permission: may change things without asking you",
        `Work: ${inside(`${title}\n${brief}`)}`,
      ].join("\n"),
  },
  async execute({ title = "", brief = "", browser = false, agent }, ctx) {
    const { current } = ctx.session.auth;
    const [person, seat] = [personOf(current), seatOf(current)];
    if (!person || !seat) throw new Error("Only a signed-in person's own plan has jobs.");
    const asking = { session: ctx.session.id, turn: ctx.session.turn.id, call: ctx.callId };
    try {
      const whose = agent?.id ?? agentIn(current);
      const work = { title: cleanText(title, 80), brief, browser, agent: whose };
      return await startJob(person, asking, { seat, cloud: worksInCloud(current) }, work);
    } catch (error) {
      if (error instanceof JobRefused) return { status: "refused", reason: error.message };
      throw error;
    }
  },
});

/**
 * Only for whoever answers on the person's own plan: a job runs on that alone, and our cloud's model, which
 * costs money, would have nothing to begin one with.
 */
export default defineDynamic(({ session }) => (seatOf(session.auth.current) ? jobs : null));
