import { defineChannel, GET, POST } from "eve/channels";
import { workosFromEnv } from "#lib/auth.ts";
import { authHandlers } from "#lib/auth-routes.ts";

// The web app's sign-in and sign-up (docs/auth.md, section 3.2). Each route makes its own checks.
const auth = authHandlers(workosFromEnv());

export default defineChannel({
  routes: [
    POST("/eve/v1/auth/code/start", auth.codeStart),
    POST("/eve/v1/auth/code/verify", auth.codeVerify),
    POST("/eve/v1/auth/invite/lookup", auth.inviteLookup),
    POST("/eve/v1/auth/invite/accept", auth.inviteAccept),
    POST("/eve/v1/auth/team", auth.team),
    POST("/eve/v1/auth/organization", auth.organization),
    GET("/eve/v1/auth/me", auth.me),
    POST("/eve/v1/auth/refresh", auth.refresh),
    POST("/eve/v1/auth/sign-out", auth.signOut),
  ],
});
