import { localDev } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { workosAuth } from "#lib/auth.ts";

// The web app's signed-in people first. localDev() stays last, so `eve dev` works without WorkOS;
// everywhere else it skips, and a request no entry accepts is refused.
export default eveChannel({ auth: [workosAuth(), localDev()] });
