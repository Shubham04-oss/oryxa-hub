import { DELETE, defineChannel, GET, PATCH, POST, PUT, type RouteHandlerArgs } from "eve/channels";
import type { AskedTarget } from "#lib/asked.ts";
import { workosFromEnv } from "#lib/auth.ts";
import { personOf } from "#lib/auth-person.ts";
import { cleanText, type HubReceiveTarget, recordBriefConversation } from "#lib/brief.ts";
import { composioFromEnv } from "#lib/composio.ts";
import { publish } from "#lib/events.ts";
import { hubHandlers, saveSession, touchChat } from "#lib/hub-routes.ts";
import { lettersOff } from "#lib/letters-off.ts";
import { memoryFromEnv } from "#lib/memory.ts";
import { memoryHandlers } from "#lib/memory-routes.ts";
import { isValidWarmRequest, keepChannel } from "#lib/scheduler.ts";
import { openToFrom, sharedChatHandlers } from "#lib/shared-chat-routes.ts";
import { teamHandlers } from "#lib/team-routes.ts";

// The data behind the web app's pages (docs/design.md, section 8). Each route checks the session.
const settings = workosFromEnv();
const composio = composioFromEnv();
const memory = memoryFromEnv();
const openTo = openToFrom(process.env.HUB_SHARED_CHAT_ORGS);
const hub = hubHandlers(settings, composio, openTo);
const memories = memoryHandlers(settings, memory);
const team = teamHandlers(settings, composio, memory);
const shared = sharedChatHandlers(settings, openTo);
const letters = lettersOff(settings);

/**
 * Loopback-only cold-start warm-up handler that binds `target.deliver` via eve's public API, and hands the
 * schedules this channel.
 */
export async function warmScheduleDeliver(
  request: Request,
  context: Pick<
    RouteHandlerArgs,
    "requestIp" | "invokeTool" | "from" | "attachSession" | "resolveSession"
  >,
): Promise<Response> {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (!isValidWarmRequest(request, context.requestIp)) {
    return new Response(JSON.stringify({ ok: false, code: "forbidden", error: "Forbidden." }), {
      status: 403,
      headers,
    });
  }
  keepChannel(context);
  const auth = {
    authenticator: "hub-scheduler-warm",
    principalType: "service" as const,
    principalId: "scheduler-warm",
    attributes: {},
  };
  // One tool for each kind of schedule: each binds its own.
  const results = await Promise.all([
    context.invokeTool("morning_brief", { action: "get" }, { auth }),
    context.invokeTool("schedules", { action: "list" }, { auth }),
  ]);
  if (results.some(({ outcome }) => outcome !== "completed")) {
    return new Response(
      JSON.stringify({ ok: false, code: "warm_failed", error: "Warm-up failed." }),
      { status: 500, headers },
    );
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}

export default defineChannel<undefined, void, HubReceiveTarget | AskedTarget>({
  async receive({ message, target, ...send }, { from }) {
    const person = personOf(send.auth);
    if ("chat" in target) {
      if (!person) throw new Error("Only a signed-in person's agents are asked.");
      const there = from(`asked:${target.chat}`);
      if ("stop" in target) return there.cancel();
      // Listed first, so a fast turn finds its row.
      const started = await touchChat(
        person,
        target.chat,
        cleanText(target.title, 80),
        target.agent,
      );
      if (started) await publish(started);
      // And found by its session, as its end is kept (agent/hooks/asked.ts).
      const { session } = await there.create({ auth: send.auth });
      await saveSession(person, target.chat, session.id, (work) => void work);
      return there.send(message, send);
    }
    if (!person || person.orgId !== target.orgId || person.personId !== target.personId) {
      throw new Error("Brief delivery target does not match verified session auth.");
    }
    // Insert the conversation row before dispatch so fast turns can always locate it.
    await recordBriefConversation(person, target);
    const delivery = await from(`brief:${target.conversationId}`).send(message, send);
    await recordBriefConversation(person, target, delivery.sessionId);
    return delivery;
  },
  routes: [
    GET("/eve/v1/hub/frame", hub.frame),
    GET("/eve/v1/hub/agents", hub.agents),
    GET("/eve/v1/hub/agents/:id", hub.agent),
    POST("/eve/v1/hub/agents", hub.createAgent),
    PATCH("/eve/v1/hub/agents/:id", hub.changeAgent),
    DELETE("/eve/v1/hub/agents/:id", hub.removeAgent),
    GET("/eve/v1/hub/profile", hub.profile),
    PUT("/eve/v1/hub/profile", hub.saveProfile),
    POST("/eve/v1/hub/main", hub.main),
    GET("/eve/v1/hub/conversations", hub.conversations),
    GET("/eve/v1/hub/conversations/:id", hub.conversation),
    PUT("/eve/v1/hub/conversations/:id", hub.touchConversation),
    PATCH("/eve/v1/hub/conversations/:id", hub.recordSession),
    PUT("/eve/v1/hub/conversations/:id/seen", hub.seeConversation),
    GET("/eve/v1/hub/conversations/:id/jobs", hub.jobs),
    POST("/eve/v1/hub/jobs/stop", hub.stopJobs),
    GET("/eve/v1/hub/search", hub.search),
    GET("/eve/v1/hub/tools", hub.tools),
    GET("/eve/v1/hub/connections", hub.connections),
    POST("/eve/v1/hub/connections/complete", hub.completeConnection),
    PUT("/eve/v1/hub/connections/:app", hub.connect),
    DELETE("/eve/v1/hub/connections/:app", hub.disconnect),
    GET("/eve/v1/hub/memories", memories.list),
    POST("/eve/v1/hub/memories", memories.create),
    PATCH("/eve/v1/hub/memories/:id", memories.update),
    DELETE("/eve/v1/hub/memories", memories.clear),
    DELETE("/eve/v1/hub/memories/:id", memories.remove),
    GET("/eve/v1/hub/browser/:id", hub.browser),
    PUT("/eve/v1/hub/browser/:id", hub.handBrowser),
    PUT("/eve/v1/hub/computer", hub.turnComputer),
    POST("/eve/v1/hub/files", hub.downloadFile),
    POST("/eve/v1/hub/pictures", hub.picture),
    GET("/eve/v1/hub/documents", hub.documents),
    GET("/eve/v1/hub/documents/:id", hub.document),
    GET("/eve/v1/hub/skills", hub.skills),
    PUT("/eve/v1/hub/skills/:id", hub.saveSkill),
    DELETE("/eve/v1/hub/skills/:id", hub.removeSkill),
    GET("/eve/v1/hub/inbox", hub.inbox),
    POST("/eve/v1/hub/inbox/:id", hub.answerItem),
    GET("/eve/v1/hub/today", hub.today),
    GET("/eve/v1/hub/usage", hub.usage),
    PUT("/eve/v1/hub/brief", hub.saveBrief),
    GET("/eve/v1/hub/schedules", hub.schedules),
    POST("/eve/v1/hub/schedules", hub.addSchedule),
    PATCH("/eve/v1/hub/schedules/:id", hub.changeSchedule),
    DELETE("/eve/v1/hub/schedules/:id", hub.removeSchedule),
    GET("/eve/v1/hub/mac/link", hub.openMacLink),
    POST("/eve/v1/hub/mac/events", hub.macEvents),
    POST("/eve/v1/hub/mac/page", hub.macPage),
    POST("/eve/v1/hub/mac/file", hub.macFile),
    POST("/eve/v1/hub/mac/prompt", hub.macPromptClosed),
    // From an email, so with no session: each checks the link's own signature.
    GET("/eve/v1/hub/letters/off", letters.ask),
    POST("/eve/v1/hub/letters/off", letters.off),
    GET("/eve/v1/hub/shared", shared.list),
    POST("/eve/v1/hub/shared", shared.begin),
    // Not under shared/: eve takes no fixed name where there is an `:id`.
    GET("/eve/v1/hub/live", shared.live),
    GET("/eve/v1/hub/shared/:id", shared.read),
    POST("/eve/v1/hub/shared/:id/messages", shared.say),
    GET("/eve/v1/hub/shared/:id/agent", shared.agent),
    PUT("/eve/v1/hub/shared/:id/agent", shared.work),
    POST("/eve/v1/hub/shared/:id/answers", shared.send),
    PUT("/eve/v1/hub/shared/:id/people/:person", shared.letIn),
    DELETE("/eve/v1/hub/shared/:id/people/:person", shared.takeOut),
    GET("/eve/v1/hub/team/members", team.members),
    PATCH("/eve/v1/hub/team/members/:id", team.changeMemberRole),
    DELETE("/eve/v1/hub/team/members/:id", team.removeMember),
    POST("/eve/v1/hub/team/members/:id/erase", team.eraseMember),
    POST("/eve/v1/hub/team/members/:id/reactivate", team.reactivateMember),
    GET("/eve/v1/hub/team/invitations", team.invitations),
    POST("/eve/v1/hub/team/invitations", team.createInvitation),
    POST("/eve/v1/hub/team/invitations/:id/resend", team.resendInvitation),
    DELETE("/eve/v1/hub/team/invitations/:id", team.revokeInvitation),
    GET("/eve/v1/hub/org", team.org),
    PATCH("/eve/v1/hub/org", team.updateOrg),
    POST("/eve/v1/hub/org/transfer-ownership", team.transferOwnership),
    GET("/eve/v1/hub/org/usage", team.usage),
    GET("/eve/v1/hub/org/audit", team.audit),
    // Never forwarded by Cloudflare Tunnel; loopback + ephemeral RAM nonce only.
    POST("/eve/v1/internal/schedules/warm", warmScheduleDeliver),
  ],
});
