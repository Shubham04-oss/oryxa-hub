import { traces } from "#lib/telemetry.ts";

export default traces(process.env.HUB_POSTHOG_KEY);
