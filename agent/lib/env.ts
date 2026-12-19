/** Every setting the deployed service needs. `scripts/check-env.ts` checks them before eve starts. */
export const REQUIRED_ENV = [
  "HUB_MODEL",
  "HUB_MODEL_CONTEXT_TOKENS",
  "HUB_AI_GATEWAY_URL",
  "HUB_AI_GATEWAY_KEY",
  "WORKFLOW_POSTGRES_URL",
  "WORKFLOW_POSTGRES_ENCRYPTION_KEYS",
  "HUB_DATABASE_URL",
  "WORKOS_CLIENT_ID",
  "WORKOS_API_KEY",
  "HUB_SESSION_SECRET",
  "HUB_WEB_ORIGIN",
  // Deployed, every event goes to the bus; only `eve dev` falls back to a local log.
  "HUB_EVENT_BUS_ARN",
] as const;

/** Slack is postponed: all three, or none. Without them the channel refuses every request. */
export const SLACK_ENV = ["SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET", "SLACK_TEAM_ID"] as const;

/** The settings the service cannot start without, by name. */
export function missingSettings(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing: string[] = REQUIRED_ENV.filter((name) => !env[name]);
  const slack = SLACK_ENV.filter((name) => !env[name]);
  return slack.length < SLACK_ENV.length ? [...missing, ...slack] : missing;
}

export function requireEnv(name: (typeof REQUIRED_ENV)[number]): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
