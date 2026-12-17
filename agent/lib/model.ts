import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { requireEnv } from "#lib/env.ts";

/** The model behind Cloudflare AI Gateway. Its name and the gateway come from configuration. */
export function gatewayModel() {
  return createOpenAICompatible({
    name: "gateway",
    baseURL: requireEnv("HUB_AI_GATEWAY_URL"),
    // No apiKey, so no Authorization header: the gateway holds the provider keys.
    headers: {
      "cf-aig-authorization": `Bearer ${requireEnv("HUB_AI_GATEWAY_KEY")}`,
      // The gateway keeps metadata only, never prompts or replies.
      "cf-aig-collect-log-payload": "false",
      // Every turn needs a fresh answer; the gateway would otherwise replay an identical request's.
      "cf-aig-skip-cache": "true",
    },
    // Streamed usage feeds eve's session limits and compaction.
    includeUsage: true,
  })(requireEnv("HUB_MODEL"));
}
