// What every eval needs to reach the hub's real model.
const MODEL_SETTINGS = [
  "HUB_MODEL",
  "HUB_MODEL_CONTEXT_TOKENS",
  "HUB_AI_GATEWAY_URL",
  "HUB_AI_GATEWAY_KEY",
] as const;
export const missing = MODEL_SETTINGS.filter((name) => !process.env[name]);
export const NO_MODEL = `no model: set ${missing.join(", ")}`;
