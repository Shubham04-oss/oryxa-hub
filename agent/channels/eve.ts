import { localDev } from "eve/channels/auth";
import { defaultEveAuth, eveChannel } from "eve/channels/eve";
import { workosAuth } from "#lib/auth.ts";
import { personOf } from "#lib/auth-person.ts";
import { refuseWhenOff } from "#lib/hub-routes.ts";

// The web app's signed-in people first. localDev() stays last, so `eve dev` works without WorkOS;
// everywhere else it skips, and a request no entry accepts is refused.
export default eveChannel({
  auth: [workosAuth(), localDev()],
  // Every new message comes through here. Reading a conversation, stopping a turn and answering what
  // one asked do not, so they still work while the agent is off.
  async onMessage(ctx) {
    const auth = defaultEveAuth(ctx);
    await refuseWhenOff(personOf(auth));
    return { auth };
  },
});
