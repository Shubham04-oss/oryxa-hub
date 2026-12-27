import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { wrapLanguageModel } from "ai";
import { withPicture } from "#lib/computer.ts";
import { requireEnv } from "#lib/env.ts";
import { withoutMacSteps, withStopped } from "#lib/mac-model.ts";

/** A whole number of tokens. Anything else is refused: a wrong size would silently break compaction. */
export function contextTokens(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error("HUB_MODEL_CONTEXT_TOKENS is not a whole number of tokens");
  }
  return Number(value);
}

/**
 * The model behind Cloudflare AI Gateway, for one conversation. Its name, size and the gateway come
 * from configuration.
 */
export function gatewayModel(session: string) {
  const gateway = createOpenAICompatible({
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
  const model = wrapLanguageModel({
    model: gateway,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => ({
        ...params,
        prompt: withPicture(withoutMacSteps(withStopped(params.prompt)), session),
      }),
    },
  });
  // eve looks sizes up in Vercel's model catalog, which lists none of our gateway's names.
  return { model, modelContextWindowTokens: contextTokens(requireEnv("HUB_MODEL_CONTEXT_TOKENS")) };
}
