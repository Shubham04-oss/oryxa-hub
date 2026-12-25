import { DELETE, defineChannel, GET, PATCH, POST, PUT } from "eve/channels";
import { workosFromEnv } from "#lib/auth.ts";
import { composioFromEnv } from "#lib/composio.ts";
import { hubHandlers } from "#lib/hub-routes.ts";
import { memoryFromEnv } from "#lib/memory.ts";
import { memoryHandlers } from "#lib/memory-routes.ts";
import { teamHandlers } from "#lib/team-routes.ts";

// The data behind the web app's pages (docs/design.md, section 8). Each route checks the session.
const settings = workosFromEnv();
const composio = composioFromEnv();
const memory = memoryFromEnv();
const hub = hubHandlers(settings, composio);
const memories = memoryHandlers(settings, memory);
const team = teamHandlers(settings, composio, memory);

export default defineChannel({
  routes: [
    GET("/eve/v1/hub/frame", hub.frame),
    GET("/eve/v1/hub/agents", hub.agents),
    GET("/eve/v1/hub/agents/:id", hub.agent),
    PATCH("/eve/v1/hub/agents/:id", hub.changeAgent),
    DELETE("/eve/v1/hub/agents/:id", hub.removeAgent),
    GET("/eve/v1/hub/profile", hub.profile),
    PUT("/eve/v1/hub/profile", hub.saveProfile),
    GET("/eve/v1/hub/conversations", hub.conversations),
    GET("/eve/v1/hub/conversations/:id", hub.conversation),
    PUT("/eve/v1/hub/conversations/:id", hub.touchConversation),
    PATCH("/eve/v1/hub/conversations/:id", hub.recordSession),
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
    GET("/eve/v1/hub/mac/link", hub.openMacLink),
    POST("/eve/v1/hub/mac/events", hub.macEvents),
    GET("/eve/v1/hub/team/members", team.members),
    PATCH("/eve/v1/hub/team/members/:id", team.changeMemberRole),
    DELETE("/eve/v1/hub/team/members/:id", team.removeMember),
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
  ],
});
