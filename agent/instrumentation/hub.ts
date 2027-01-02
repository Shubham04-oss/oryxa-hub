import { defineInstrumentation, disableInstrumentation } from "eve/instrumentation";
import { isAlone, join, leave } from "#lib/bus.ts";

// One of the hub's processes from its start until it stops (agent/lib/bus.ts).
export default isAlone()
  ? disableInstrumentation()
  : defineInstrumentation({
      // One that finds no database yet tries again by itself.
      setup: () => void join().catch(() => {}),
      shutdown: leave,
    });
