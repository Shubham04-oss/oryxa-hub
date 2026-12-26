import { defineInstrumentation, disableInstrumentation } from "eve/instrumentation";
import {
  type SchedulePollerHandle,
  schedulerQueueFromEnv,
  startSchedulePoller,
} from "#lib/scheduler.ts";

/** SQS FIFO poller instrumentation: runs only when HUB_SCHEDULER_QUEUE_URL is set. */
export function schedulePoller(env: NodeJS.ProcessEnv = process.env) {
  const queue = schedulerQueueFromEnv(env);
  if (!queue) return disableInstrumentation();
  let handle: SchedulePollerHandle | undefined;
  return defineInstrumentation({
    setup() {
      handle = startSchedulePoller(queue);
    },
    async shutdown() {
      await handle?.stop();
      handle = undefined;
    },
  });
}

export default schedulePoller(process.env);
