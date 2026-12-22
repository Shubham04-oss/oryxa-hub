import { DELETE, defineChannel, GET, PATCH, PUT } from "eve/channels";
import { workosFromEnv } from "#lib/auth.ts";
import { hubHandlers } from "#lib/hub-routes.ts";

// The data behind the web app's pages (docs/design.md, section 8). Each route checks the session.
const hub = hubHandlers(workosFromEnv());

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
    GET("/eve/v1/hub/browser/:id", hub.browser),
    PUT("/eve/v1/hub/browser/:id", hub.handBrowser),
  ],
});
