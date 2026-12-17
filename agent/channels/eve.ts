import { localDev } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";

// Fails closed: outside `eve dev` nobody reaches the session routes until operator auth exists.
export default eveChannel({ auth: [localDev()] });
