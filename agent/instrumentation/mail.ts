import { defineInstrumentation, disableInstrumentation } from "eve/instrumentation";
import { workosFromEnv } from "#lib/auth.ts";
import { mailQueuesFromEnv, startMailPollers } from "#lib/mail-queue.ts";

/** Sends the emails that the hub's events ask for: runs only where the hub sends its own email. */
export function mailPollers(env: NodeJS.ProcessEnv = process.env) {
  const queues = mailQueuesFromEnv(env);
  const settings = queues && workosFromEnv(env);
  if (!queues || !settings) return disableInstrumentation();
  let handle: ReturnType<typeof startMailPollers> | undefined;
  return defineInstrumentation({
    setup() {
      handle = startMailPollers(queues, settings);
    },
    async shutdown() {
      await handle?.stop();
      handle = undefined;
    },
  });
}

export default mailPollers(process.env);
