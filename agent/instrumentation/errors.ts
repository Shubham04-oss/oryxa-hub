import { errors } from "#lib/telemetry.ts";

export default errors(process.env.HUB_POSTHOG_KEY);
