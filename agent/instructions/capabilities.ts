import { defineDynamic, defineInstructions } from "eve/instructions";
import { capabilitiesText } from "#lib/about.ts";
import { agentIn, agentOf, mainAlone, sharedIn } from "#lib/agents.ts";
import { APP_NAMES, APPS, type AppName } from "#lib/apps.ts";
import { personOf } from "#lib/auth-person.ts";
import { composioFromEnv } from "#lib/composio.ts";
import { connectedApps } from "#lib/connections.ts";
import { type AgentRow, agentsOf } from "#lib/hub-routes.ts";
import { drawsIn, seatOf, worksInCloud } from "#lib/mac-model.ts";
import { onlyPrepares } from "#lib/permission.ts";
import type { Skill } from "#lib/skill-file.ts";
import { skillsOf } from "#lib/skills.ts";
import { toolsFor } from "#lib/tools.ts";

// Read once per turn, for the person the session verified, as agent/connections/apps.ts is, so what
// the model is told it can use is what it has.
export default defineDynamic(async (ctx) => {
  const auth = ctx.session.auth.current;
  const person = personOf(auth);
  if (!person) return null;
  const app = seatOf(auth);
  const { mac_browser, no_browser, in_job } = auth?.attributes ?? {};
  // Where the tool itself would refuse (agent/tools/jobs.ts), it is not told of either.
  const hasJobs = !in_job && !sharedIn(auth) && ctx.session.schedule === undefined;
  let managesAgents = false;
  let others: AgentRow[] = [];
  let offered: readonly AppName[] = [];
  let live: AppName[] = [];
  try {
    // Read once with agent/instructions/agent.ts, and by the same rule as the tool itself.
    const id = agentIn(auth);
    const agent = await ctx.memo(["agent", ctx.turn?.id ?? null, id], () => agentOf(person, id));
    managesAgents = mainAlone(auth, agent);
    if (managesAgents && (!app || hasJobs)) {
      others = await ctx.memo(["agents", ctx.turn?.id ?? null], async () =>
        (await agentsOf(person)).filter(({ kind }) => kind !== "main"),
      );
    }
    // Without Composio's key the hub offers no apps, whatever was connected before.
    if (composioFromEnv()) {
      live = await ctx.memo(["capabilities", person.personId, ctx.turn?.id ?? null], async () =>
        (await connectedApps(person)).map(({ app }) => app),
      );
      offered = APP_NAMES;
    }
  } catch (error) {
    // As in agent/connections/apps.ts: without their apps the turn goes on. Ids only.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("connections not loaded", {
      session: ctx.session.id,
      turn: ctx.turn?.id,
      error: name,
    });
  }
  const lines = (connected: boolean) =>
    offered.filter((app) => live.includes(app) === connected).map((app) => APPS[app]);
  const cloud = worksInCloud(auth);
  const prepares = onlyPrepares(auth);
  const seat = {
    ...{ app, cloud, prepares },
    ...{ browses: Boolean(mac_browser), noBrowser: Boolean(no_browser) },
  };
  const tools = toolsFor(seat).filter(
    (tool) =>
      (tool !== "manage_agents" || managesAgents) &&
      (tool !== "jobs" || hasJobs) &&
      (tool !== "document" || !sharedIn(auth)),
  );
  let skills: Skill[] = [];
  try {
    if (tools.includes("skill")) {
      skills = await ctx.memo(["skills", person.personId, ctx.turn?.id ?? null], () =>
        skillsOf(person, sharedIn(auth) !== null),
      );
    }
  } catch (error) {
    // The turn goes on without them, as above.
    const name = error instanceof Error ? error.name : typeof error;
    console.error("skills not loaded", {
      session: ctx.session.id,
      turn: ctx.turn?.id,
      error: name,
    });
  }
  return defineInstructions({
    content: capabilitiesText({
      tools,
      skills,
      connected: lines(true),
      connectable: lines(false),
      others,
      onMac: app !== undefined && !cloud && !prepares,
      // On a schedule it has nobody to ask.
      isClaude: app === "claude" && ctx.session.schedule === undefined && !prepares,
      // Teammates read a shared chat in windows of their own, which may be older ones.
      draws: drawsIn(auth).filter((block) => block !== "mail" || !sharedIn(auth)),
    }),
  });
});
